import assert from 'node:assert/strict';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import { before, after, beforeEach, test } from 'node:test';
import { Client } from 'pg';
import { RunStatus } from '@orbit/shared';
import {
  AgentProvider,
  SESSION_CLAUDE_STEER_WITHDRAW_V1,
  SESSION_CODEX_STEER_V1,
  SESSION_CURRENT_WORK_ROUTING_V1,
} from '@orbit/shared';
import { RunnerApiController } from './runner-api.controller';
import '../test-support/dequeue-under-lease';

/**
 * What the inbox predicate actually selects, run as SQL against a real Postgres.
 *
 * The stubbed specs beside this one can only report the SQL they were handed; a predicate
 * that let everything through would satisfy every one of them. This runs the real statement
 * against real rows, which is the only way "the ordinary message is still gated" is a fact
 * rather than a regex.
 *
 * Needs a database: set ORBIT_TEST_PG_URL (any empty Postgres — the two tables the predicate
 * touches are created here, not the application schema). Without it the file reports that it
 * did not run, rather than passing quietly.
 */

const PG_URL = process.env.ORBIT_TEST_PG_URL;
const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const RUNNER_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = '33333333-3333-4333-8333-333333333333';
/** What a runner that implements codex `turn/steer` declares; irrelevant to a claude session. */
const DECLARES_CODEX_STEER = [SESSION_CODEX_STEER_V1];
const DECLARES_ROUTING = [SESSION_CURRENT_WORK_ROUTING_V1, SESSION_CODEX_STEER_V1];

type Dequeue = (
  sessionId: string,
  runnerId: string,
  leaseGeneration: string | null,
  acceptsSteer: boolean,
  declaredCapabilities: readonly string[],
) => Promise<{
  turnId: string;
  kind: string;
  content?: string;
  steerRequeue?: boolean;
  targetTurnId?: string;
} | null>;

let client: Client;

before(async () => {
  if (!PG_URL) return;
  client = new Client({ connectionString: PG_URL });
  await client.connect();
  await client.query(`CREATE SCHEMA IF NOT EXISTS steer_dequeue_test`);
  await client.query(`SET search_path TO steer_dequeue_test, public`);
  // Mirror migration 1671's session_legacy_status in the scratch schema so this spec stays
  // self-contained against an empty ORBIT_TEST_PG_URL database (full-api passes an unmigrated DB).
  await client.query(`
    CREATE OR REPLACE FUNCTION steer_dequeue_test.session_legacy_status(
      finished_at timestamp, turn_state text, end_reason text, last_turn_outcome text, started_at timestamp,
      import_source_cwd text, kind text, landing_settled_as text
    ) RETURNS text
      LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
      SELECT CASE
               WHEN finished_at IS NULL THEN
                 CASE turn_state
                   WHEN 'QUEUED' THEN 'PENDING'
                   WHEN 'IN_FLIGHT' THEN 'RUNNING'
                   WHEN 'ABANDONED' THEN 'INTERRUPTED'
                   ELSE 'AWAITING_INPUT'
                 END
               WHEN end_reason IS NULL AND last_turn_outcome IS NOT DISTINCT FROM 'FAILED' THEN 'FAILED'
               WHEN end_reason IS NULL AND last_turn_outcome IS NULL AND import_source_cwd IS NOT NULL THEN 'FAILED'
               WHEN end_reason IS NULL AND kind IS NOT DISTINCT FROM 'LANDING' THEN
                 CASE WHEN landing_settled_as IN ('LANDED', 'ALREADY_LANDED', 'NOTHING_TO_LAND', 'MERGED') THEN 'SUCCEEDED'
                      ELSE 'CANCELLED' END
               WHEN end_reason IS NOT DISTINCT FROM 'task_done' AND started_at IS NOT NULL THEN 'SUCCEEDED'
               ELSE 'CANCELLED'
             END
    $$;
  `);
  // Only the columns the predicate reads. Deliberately not the application schema: this is a
  // test of one WHERE clause, and pulling in migrations would make it a test of those too.
  // `engine` is the recorded engine (migration 0414): the claim reads it to decide whether this
  // poller may be handed a steer, and a NULL one is derived from the provider slug exactly as
  // before the split (providers/session-engine.ts) — which is what every case below sets.
  // `inbox_request_id` and `inbox_request_turn_id` are the link hand-out a resend is answered with
  // (migration 0448): read with the session lock, NULL on every case here, which polls as HTTPS does.
  // `wiki_context` is the page and selection a wiki chat message carried (migration 0476): the claim
  // returns it with the turn it hands out, NULL on every case here, as on every turn outside a chat.
  // `external_sender_{source,id,name}` are who outside Orbit sent a turn (migration 0502, a Feishu group
  // member): the claim and the resend read return source and name with the turn, NULL on every case here,
  // as on every turn the owner or a session sent.
  // `finished_at` is the release column (migrations 1261, 1401): the lock reads it to refuse a released session,
  // NULL on every case here, as on every session still held.
  // `sender_client` is the app a turn came from (migration 0595): the claim returns it, and a reload it hands out
  // records the mode it carries as the session's actual mode (migration 1805: `actual_permission_mode{,_at}` and one
  // `session_permission_mode_change` row, sessions/actual-permission-mode.ts, whose insert also names 1807's nullable
  // `requested_mode` and `reason`), so those are mirrored too.
  // `drive_context` is the folder and selection a Drive chat message carried (migration 1680): the claim returns it
  // with the turn it hands out, NULL on every case here, as on every turn outside a Drive chat.
  // `schedule_context` is the view a Scheduled page chat message carried (migration 2248): the claim and the resend
  // read return it with the turn, NULL on every case here, as on every turn outside the Scheduled page's chat.
  // `quoted_message` is the start of the message a Feishu reply was made to (migration 2378): the claim and the resend
  // read return it with the turn so delivery can name it after the words. It is NULL on every case here.
  // `by_person` says a person sent the turn (migration 1490): the claim returns it, so that delivery expands the
  // sessions and projects the owner names in their own words (tasks/reference-expansion.ts), false on every case here.
  // `sent_by_id` is the member who sent the turn, `requested_by_id` and `responsible_id` the session's people (migration
  // 2360): a message joins a starting turn only when it is of the one that turn answers (sessions/join-starting-turn.ts).
  // The requester is the owner, as the database has it on a personal account's row, and the rest NULL on every case here.
  // The runner's `owner_id` is compared with the session's: a runner takes its own account's work, and a team's only once
  // it is added there (`added_runner`, runners/added-runner.ts). One account on every case here but the last, so no row in it.
  // `turn_state` is where the session's turn stands for the runner (migration 1611): the lock and the inbox predicate
  // read it in place of `status` (task T8), IN_FLIGHT on every case here. The lock reads the word through the
  // projector's SQL twin (session_legacy_status, migration 1671, from the migrated public schema), so the row carries
  // the facts it reads, with the application's types: the times are timestamps without a time zone. It has no
  // `status`: since deploy D3 nothing here reads or writes it (task T14).
  await client.query(`
    DROP TABLE IF EXISTS steer_dequeue_test."runner";
    DROP TABLE IF EXISTS steer_dequeue_test."added_runner";
    DROP TABLE IF EXISTS steer_dequeue_test."dispatch_pause";
    DROP TABLE IF EXISTS steer_dequeue_test."session_permission_mode_change";
    DROP TABLE IF EXISTS steer_dequeue_test."conversation_turn";
    DROP TABLE IF EXISTS steer_dequeue_test."inbox_lease_generation";
    DROP TABLE IF EXISTS steer_dequeue_test."session";
    CREATE TABLE steer_dequeue_test."runner" (
      id uuid PRIMARY KEY,
      owner_id uuid,
      claude_account_swap_status text,
      account_pauses jsonb,
      default_removed text[] NOT NULL DEFAULT '{}'
    );
    CREATE TABLE steer_dequeue_test."added_runner" (
      runner_id uuid NOT NULL,
      account_id uuid NOT NULL,
      person_id uuid NOT NULL,
      opened boolean NOT NULL
    );
    CREATE TABLE steer_dequeue_test."dispatch_pause" (
      id integer PRIMARY KEY,
      paused boolean NOT NULL DEFAULT false
    );
    CREATE TABLE steer_dequeue_test."session" (
      id uuid PRIMARY KEY,
      owner_id uuid,
      requested_by_id uuid,
      responsible_id uuid,
      assigned_runner_id uuid,
      inbox_lease_generation uuid,
      inbox_lease_owner uuid,
      inbox_request_id text,
      inbox_request_turn_id uuid,
      provider text NOT NULL DEFAULT 'claude',
      provider_builtin boolean NOT NULL DEFAULT true,
      engine text,
      task_id uuid,
      turn_state text,
      cancel_requested_at timestamptz,
      finished_at timestamp(3),
      end_reason text,
      last_turn_outcome text,
      started_at timestamp(3),
      import_source_cwd text,
      kind text NOT NULL DEFAULT 'CONVERSATION',
      actual_permission_mode text,
      actual_permission_mode_at timestamp(3)
    );
    CREATE TABLE steer_dequeue_test."session_permission_mode_change" (
      id uuid PRIMARY KEY,
      session_id uuid NOT NULL,
      from_mode text,
      to_mode text NOT NULL,
      cause text NOT NULL,
      client text,
      requested_mode text,
      reason text,
      created_at timestamp(3) NOT NULL
    );
    CREATE TABLE steer_dequeue_test."project_landing" (
      session_id uuid PRIMARY KEY,
      settled_as text
    );
    CREATE TABLE steer_dequeue_test."inbox_lease_generation" (
      generation uuid PRIMARY KEY,
      session_id uuid NOT NULL,
      lease_owner uuid,
      retired_at timestamptz
    );
    CREATE TABLE steer_dequeue_test."conversation_turn" (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id uuid NOT NULL,
      seq int NOT NULL,
      client_turn_id text NOT NULL DEFAULT gen_random_uuid()::text,
      kind text NOT NULL,
      content text,
      status text NOT NULL,
      delivered_at timestamptz,
      lease_deadline_at timestamptz,
      lease_generation uuid,
      send_intent text,
      target_turn_id uuid,
      coordinator_context_key text,
      sender_session_id uuid,
      wiki_context jsonb,
      drive_context jsonb,
      schedule_context jsonb,
      quoted_message text,
      external_sender_source text,
      external_sender_id text,
      external_sender_name text,
      sender_client text,
      by_person boolean NOT NULL DEFAULT false,
      sent_by_id uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await client.query(`INSERT INTO "runner"(id, owner_id) VALUES ($1::uuid, $2::uuid)`, [RUNNER_ID, OWNER_ID]);
});

after(async () => {
  if (client) {
    await client.query(`DROP SCHEMA IF EXISTS steer_dequeue_test CASCADE`);
  }
  await client?.end();
});

beforeEach(async () => {
  if (!PG_URL) return;
  await client.query(`
    TRUNCATE "conversation_turn";
    TRUNCATE "inbox_lease_generation";
    DELETE FROM "session";
  `);
  await session(AgentProvider.CLAUDE);
});

/** (Re)create the session under test on a given runtime. */
async function session(provider: string) {
  await client.query(`DELETE FROM "session"`);
  await client.query(
    `INSERT INTO "session"(id, owner_id, requested_by_id, assigned_runner_id, provider, turn_state)
     VALUES ($1::uuid, $2::uuid, $2::uuid, $3::uuid, $4, (CASE ($5)::text WHEN 'PENDING' THEN 'QUEUED' WHEN 'RUNNING' THEN 'IN_FLIGHT' WHEN 'INTERRUPTED' THEN 'ABANDONED' END))`,
    [SESSION_ID, OWNER_ID, RUNNER_ID, provider, RunStatus.RUNNING],
  );
}

/** Prisma's tagged-template $queryRaw, forwarded to a real connection as $1,$2,… */
function pgTx() {
  return {
    $queryRaw: async (...args: unknown[]) => {
      // Prisma sometimes calls a transaction client as a tag and sometimes hands it a
      // pre-built `Prisma.sql` object. Both production call shapes reach the real database
      // here, through the one splitter that is tested against both; treating the latter as a
      // template array made capability-gated cases fail before their predicate could run.
      const { strings, values } = renderRawQuery(args);
      const text = strings.reduce(
        (sql, part, i) => sql + part + (i < values.length ? `$${i + 1}` : ''),
        '',
      );
      return (await client.query(text, values as never[])).rows;
    },
    // test-support/dequeue-under-lease.ts gives the session a live lease generation through these.
    $executeRaw: async (...args: unknown[]) => {
      const { strings, values } = renderRawQuery(args);
      const text = strings.reduce(
        (sql, part, i) => sql + part + (i < values.length ? `$${i + 1}` : ''),
        '',
      );
      return (await client.query(text, values as never[])).rowCount ?? 0;
    },
    // Everything past the predicate is stubbed: this file is about which row is chosen.
    runEvent: { findFirst: async () => null },
    attachment: { findMany: async () => [] },
    // No machine to read for the login the next message would run on: nothing on these cases waits for one.
    session: { findUnique: async () => null, findUniqueOrThrow: async () => ({ assignedRunner: null }), update: async () => ({}) },
    conversationTurn: {
      findMany: async () => [],
      updateMany: async () => ({ count: 1 }),
    },
    sessionRequest: {
      updateMany: async () => ({ count: 0 }),
      findMany: async () => [],
    },
  };
}

/**
 * `acceptsSteer` is the poller saying it knows the kind — what every current runner sends —
 * and `declared` is what it says it can actually deliver for. The two are separate on the wire
 * and separate here: a runner can know the word and still have no way to write a message into
 * this session's engine.
 */
function dequeue(
  acceptsSteer = true,
  declared: readonly string[] = DECLARES_ROUTING,
): Promise<{
  turnId: string;
  kind: string;
  content?: string;
  steerRequeue?: boolean;
  targetTurnId?: string;
} | null> {
  const tx = pgTx();
  const prisma = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } as never;
  const controller = new RunnerApiController(
    prisma,
    { notifySessionQueued: () => undefined } as never,
    // A reload that records its mode announces the session (b2d4327304); nobody here listens.
    { publishSessionUpdated: () => undefined } as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  return (controller as unknown as { dequeueTurn: Dequeue }).dequeueTurn.call(
    controller,
    SESSION_ID,
    RUNNER_ID,
    null,
    acceptsSteer,
    declared,
  );
}

/** What the row looks like now, so a re-file can be checked as a state and not only as a call. */
async function readTurn(content: string) {
  const { rows } = await client.query(
    `SELECT seq, kind, status, delivered_at AS "deliveredAt", lease_deadline_at AS "leaseDeadlineAt",
            lease_generation AS "leaseGeneration"
     FROM "conversation_turn" WHERE content = $1`,
    [content],
  );
  return rows[0];
}

async function addTurn(
  seq: number,
  kind: string,
  status: string,
  content: string,
  leaseMs?: number,
  intent?: 'CURRENT_WORK' | 'NEXT_TURN',
  targetTurnId?: string,
) {
  const lease = leaseMs === undefined ? null : new Date(Date.now() + leaseMs);
  await client.query(
    `INSERT INTO "conversation_turn"(
       session_id, seq, kind, status, content, lease_deadline_at, send_intent, target_turn_id
     ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::uuid)`,
    [SESSION_ID, seq, kind, status, content, lease, intent ?? null, targetTurnId ?? null],
  );
}

const pgTest = (name: string, body: () => Promise<void>) =>
  test(name, { skip: PG_URL ? false : 'set ORBIT_TEST_PG_URL to run the inbox predicate against Postgres' }, body);

pgTest('a steer is handed over mid-turn while the message behind it keeps waiting', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'rename the widget', 60_000);
  await addTurn(2, 'steer', 'PENDING', 'actually, call it gadget');
  await addTurn(3, 'message', 'PENDING', 'and now revert it');

  const first = await dequeue();
  assert.equal(first?.kind, 'steer');
  assert.equal(first?.content, 'actually, call it gadget');

  // The queued message is still gated: the running turn holds the slot, and the steer that
  // just went past it took nothing.
  assert.equal(await dequeue(), null);
});

pgTest('explicit CURRENT_WORK is exact-targeted and may still be filed back if never read', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'rename the widget', 60_000);
  const target = await client.query(
    `SELECT id FROM "conversation_turn" WHERE content = 'rename the widget'`,
  );
  await addTurn(
    2,
    'steer',
    'PENDING',
    'actually, call it gadget',
    undefined,
    'CURRENT_WORK',
    target.rows[0].id,
  );

  const currentWork = await dequeue();
  assert.equal(currentWork?.kind, 'steer');
  // Exact-targeted AND re-filable: the target binding is what makes the delivery precise, and
  // the requeue permission is what happens when that precise delivery provably did not land.
  assert.equal(currentWork?.steerRequeue, true);
  assert.equal(currentWork?.targetTurnId, target.rows[0].id);
});

pgTest('old poller still dequeues legacy Claude steer but withholds explicit CURRENT_WORK', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'target', 60_000);
  const target = await client.query(`SELECT id FROM "conversation_turn" WHERE content = 'target'`);
  await addTurn(2, 'steer', 'PENDING', 'legacy steer');
  await addTurn(3, 'steer', 'PENDING', 'explicit current', undefined, 'CURRENT_WORK', target.rows[0].id);

  assert.equal((await dequeue(true, []))?.content, 'legacy steer');
  assert.equal(await dequeue(true, []), null);
  assert.equal((await dequeue(true, [SESSION_CURRENT_WORK_ROUTING_V1]))?.content, 'explicit current');
});

pgTest('a steer waits while nothing is running, and the ordinary message goes first', async () => {
  await addTurn(1, 'steer', 'PENDING', 'nothing to steer');
  await addTurn(2, 'message', 'PENDING', 'the real turn');

  const first = await dequeue();
  assert.equal(first?.kind, 'message');
  assert.equal(first?.content, 'the real turn');
});

pgTest('an expired lease is not a running turn, so a steer stays put', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'abandoned by a dead runner', -60_000);
  await addTurn(2, 'steer', 'PENDING', 'nobody is listening');

  // The abandoned turn is re-delivered to whoever took over; the steer is not, because
  // there is no live engine turn to fold it into.
  const first = await dequeue();
  assert.equal(first?.kind, 'message');
  assert.equal(first?.content, 'abandoned by a dead runner');
});

pgTest('a `!cmd` shell turn is not an engine turn, so a steer does not ride along with it', async () => {
  await addTurn(1, 'shell', 'IN_FLIGHT', 'ls -la', 60_000);
  await addTurn(2, 'steer', 'PENDING', 'there is no turn to steer');

  assert.equal(await dequeue(), null);
});

pgTest('a delivered steer is never leased a second time', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'rename the widget', 60_000);
  await addTurn(2, 'steer', 'IN_FLIGHT', 'already written', -60_000);

  // Its lease expired with the runner that held it. Re-writing a message the engine may
  // already have acted on is the one thing mid-turn delivery must not do.
  assert.equal(await dequeue(), null);
});

pgTest('an interrupt still overtakes a steer', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'rename the widget', 60_000);
  await addTurn(2, 'steer', 'PENDING', 'change course');
  await addTurn(3, 'interrupt', 'PENDING', '');

  const first = await dequeue();
  assert.equal(first?.kind, 'interrupt');
});

// ── interrupt-and-send ──────────────────────────────────────────────────────────────
//
// The two rows the interrupt endpoint writes, seen from the runner's side. What makes
// "interrupt, then do this instead" safe is not a promise in the runner but the predicate
// below: the interrupt goes through immediately, and the follow-up — an ordinary message,
// deliberately not a steer — is gated behind the very turn it is meant to replace. So the
// new frame cannot be folded into that turn, whether the interrupt lands or not.

pgTest('the interrupt goes first and its follow-up waits for the turn it is replacing', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'refactor everything', 60_000);
  await addTurn(2, 'interrupt', 'PENDING', '');
  await addTurn(3, 'message', 'PENDING', 'stop — just rename the one file');

  const first = await dequeue();
  assert.equal(first?.kind, 'interrupt');

  // Still nothing: the turn being stopped holds the slot. The redirection reaches the
  // engine as its own turn, after that one is over — never written into it.
  assert.equal(await dequeue(), null);
});

pgTest('the follow-up is handed over once the interrupted turn is out of flight', async () => {
  await addTurn(1, 'message', 'ANSWERED', 'refactor everything');
  await addTurn(2, 'interrupt', 'ANSWERED', '');
  await addTurn(3, 'message', 'PENDING', 'stop — just rename the one file');

  const next = await dequeue();
  assert.equal(next?.kind, 'message');
  assert.equal(next?.content, 'stop — just rename the one file');
});

pgTest('a follow-up filed as an ordinary message can never ride into the running turn', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'refactor everything', 60_000);
  await addTurn(2, 'interrupt', 'ANSWERED', '');
  await addTurn(3, 'message', 'PENDING', 'stop — just rename the one file');

  // The same three rows with the follow-up filed as a steer WOULD be handed over here.
  // That difference is the whole reason interrupt files a message rather than letting
  // createTurn decide the kind.
  assert.equal(await dequeue(), null);
});

pgTest('a poller that does not know the kind is handed no steer, and the queue is not stuck on it', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'rename the widget', 60_000);
  await addTurn(2, 'steer', 'PENDING', 'actually, call it gadget');

  // A runner older than the control plane has no case for a steer in its inbox switch, so
  // leasing it to that poller would drop the message for good — a steer's lease is never
  // reclaimed. Withheld, it stays PENDING, which turn-complete turns back into an ordinary
  // message when the running turn ends: a turn later, not lost.
  assert.equal(await dequeue(false), null);

  // Still there, and still a steer, for a poller that can act on it.
  const forACurrentRunner = await dequeue(true);
  assert.equal(forACurrentRunner?.kind, 'steer');
});

// ── which engine the poller can steer, not merely whether it knows the word ──────────────
//
// Every runner in the field sends acceptsSteer. Only some of them can write a message into a
// codex turn (`turn/steer`), and the ones that cannot answer it by failing the message in
// front of the user. So the gate is per runtime, re-asked of the poller on every poll, and
// what it withholds is never lost: the row stays PENDING and turn-complete re-files it as an
// ordinary message when the running turn ends.

pgTest('a codex steer waits for a poller that can deliver one, and is not lost meanwhile', async () => {
  await session(AgentProvider.CODEX);
  await addTurn(1, 'message', 'IN_FLIGHT', 'rename the widget', 60_000);
  await addTurn(2, 'steer', 'PENDING', 'actually, call it gadget');

  // Knows the kind, cannot deliver it for this engine: this is every runner shipped before
  // `turn/steer`, and handing it the steer would fail the message instead of queueing it.
  assert.equal(await dequeue(true, []), null);
  assert.equal(await dequeue(true, ['session-worktree-ops-v1']), null);

  // The row is untouched by having been withheld — the runner that can steer codex still gets it.
  const forACapableRunner = await dequeue(true, DECLARES_CODEX_STEER);
  assert.equal(forACapableRunner?.kind, 'steer');
  assert.equal(forACapableRunner?.content, 'actually, call it gadget');
});

pgTest('a claude steer is never gated on the codex declaration', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'rename the widget', 60_000);
  await addTurn(2, 'steer', 'PENDING', 'actually, call it gadget');

  // Claude's mid-turn delivery shipped with the kind itself. A runner that declares nothing
  // beyond knowing the word still steers claude, exactly as it does in production today.
  assert.equal((await dequeue(true, []))?.kind, 'steer');
});

pgTest('withholding a codex steer withholds nothing else on that session', async () => {
  await session(AgentProvider.CODEX);
  await addTurn(1, 'message', 'PENDING', 'the real turn');
  await addTurn(2, 'interrupt', 'PENDING', '');

  // The gate covers one kind for one runtime. A poller that cannot steer codex still gets its
  // interrupts and its ordinary turns at exactly the priority it always did.
  assert.equal((await dequeue(true, []))?.kind, 'interrupt');
  assert.equal((await dequeue(true, []))?.content, 'the real turn');
});

pgTest('withholding a steer does not withhold anything else', async () => {
  await addTurn(1, 'message', 'PENDING', 'the real turn');
  await addTurn(2, 'interrupt', 'PENDING', '');

  // The capability covers one kind. An old poller still gets its interrupts, its messages
  // and everything else at exactly the priority it always did.
  assert.equal((await dequeue(false))?.kind, 'interrupt');
  assert.equal((await dequeue(false))?.content, 'the real turn');
});

// ── the round trip: a steer the engine never read, coming back as an ordinary message ────────
//
// turn-complete does the re-filing (steer-requeue.spec.ts asserts the write). What only a real
// database can answer is whether the row it leaves behind is one the inbox will actually hand
// over — a re-file into a state the predicate never selects is a message just as lost as one
// that was acked away, and no stubbed test can tell the difference.

pgTest('a re-filed steer is handed over as an ordinary message once its turn ends', async () => {
  await session(AgentProvider.CODEX);
  await addTurn(1, 'message', 'IN_FLIGHT', 'rename the widget', 60_000);
  await addTurn(2, 'steer', 'PENDING', 'actually, call it gadget');

  // Delivered mid-turn, as a steer.
  assert.equal((await dequeue())?.kind, 'steer');
  assert.equal((await readTurn('actually, call it gadget')).status, 'IN_FLIGHT');

  // Codex refused it before reading the input, so the runner reports it back — exactly the
  // write turn-complete makes.
  await client.query(
    `UPDATE "conversation_turn"
        SET kind = 'message', status = 'PENDING', delivered_at = NULL,
            lease_deadline_at = NULL, lease_generation = NULL
      WHERE kind = 'steer' AND status = 'IN_FLIGHT'`,
  );
  const refiled = await readTurn('actually, call it gadget');
  assert.equal(refiled.kind, 'message');
  // Its place in the conversation is unchanged: it runs after the turn it could not join, and
  // before anything sent since — which is what re-using the row rather than making a new one buys.
  assert.equal(refiled.seq, 2);

  // While that turn is still running it waits, exactly like any other queued message…
  assert.equal(await dequeue(), null);

  // …and when the turn ends it is handed over, which is the whole promise of not failing it.
  await client.query(`UPDATE "conversation_turn" SET status = 'ANSWERED' WHERE kind = 'message' AND seq = 1`);
  const next = await dequeue();
  assert.equal(next?.kind, 'message');
  assert.equal(next?.content, 'actually, call it gadget');
});

pgTest('a steer stranded by a dead runner is never handed to the next one', async () => {
  await session(AgentProvider.CODEX);
  await addTurn(1, 'message', 'IN_FLIGHT', 'rename the widget', 60_000);
  // Leased by a process that died holding it, with the lease long expired.
  await addTurn(2, 'steer', 'IN_FLIGHT', 'actually, call it gadget', -60_000);

  // An expired lease re-delivers a message turn. It must NOT re-deliver a steer: whether codex
  // read it before the process died is unknowable, and writing it again would put the person's
  // message into the conversation twice. It is answered out of band instead (abandoned-steer.spec).
  assert.equal(await dequeue(), null);
  assert.equal((await readTurn('actually, call it gadget')).status, 'IN_FLIGHT');
});

// ── setconfig vs reload ─────────────────────────────────────────────────────────────
//
// A config PATCH used to queue one kind for four fields, so a model change made mid-turn
// waited for the turn to end exactly as a provider switch did. The split is not a relaxed
// gate: a provider is spawn-only — it IS the process's environment — and holding a `reload`
// until the slot is empty is the correct treatment for it. What follows asserts both
// directions, because either one alone would be satisfied by a predicate that simply let
// everything through.

pgTest('a setconfig lands mid-turn, while the reload of the same session waits', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'refactor everything', 60_000);
  await addTurn(2, 'setconfig', 'PENDING', '{"model":"claude-haiku-4-5","permissionMode":"auto"}');

  const first = await dequeue();
  assert.equal(first?.kind, 'setconfig');
  assert.equal((await readTurn('{"model":"claude-haiku-4-5","permissionMode":"auto"}')).status, 'IN_FLIGHT');
});

pgTest('an effort change is handed over in the same poll, mid-turn, like the rest of its kind', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'refactor everything', 60_000);
  // What a PATCH that moved only the effort of a claude session leaves behind. It used to be a
  // reload, held by the test below until the running turn ended; it is a setconfig because the
  // engine can be told, mid-turn, and every API call the turn goes on to make carries the new
  // level (runner-go/claude_effort_requestbody_test.go measures exactly that).
  await addTurn(2, 'setconfig', 'PENDING', '{"model":"claude-opus-5","permissionMode":"default","effort":"xhigh"}');

  const first = await dequeue();
  assert.equal(first?.kind, 'setconfig');
  // The level has to survive the hand-over: the runner reads it out of this content, and a
  // delivery that dropped it would apply nothing while reporting a turn it had carried out.
  assert.equal(JSON.parse(first?.content ?? '{}').effort, 'xhigh');
});

pgTest('a reload sent during the same running turn stays queued until that turn is over', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'refactor everything', 60_000);
  // A provider switch, which is what a reload carries now that the other three fields are
  // said to the running engine. The control case for the two tests above: re-spawning the
  // process the running turn executes in is the abort this gate exists to prevent, so nothing
  // is handed over yet.
  await addTurn(2, 'reload', 'PENDING', '{"model":"claude-opus-5","permissionMode":"default","provider":"byok"}');

  assert.equal(await dequeue(), null);

  await client.query(`UPDATE "conversation_turn" SET status = 'ANSWERED' WHERE kind = 'message'`);
  assert.equal((await dequeue())?.kind, 'reload');
});

pgTest('a setconfig takes no slot: the message queued behind it still goes next', async () => {
  await addTurn(1, 'setconfig', 'PENDING', '{"model":"claude-haiku-4-5","permissionMode":"auto"}');
  await addTurn(2, 'message', 'PENDING', 'now do the thing under the new config');

  // Ranked ahead of the message even though a message is deliverable right now…
  assert.equal((await dequeue())?.kind, 'setconfig');
  // …and the message follows on the very next poll, because the NOT EXISTS that gates it
  // counts message/shell only. If setconfig occupied the slot, changing config would stall
  // the turn it was changed for.
  const second = await dequeue();
  assert.equal(second?.kind, 'message');
  assert.equal(second?.content, 'now do the thing under the new config');
});

pgTest('one patch that moved both halves is handed over setconfig first, reload after', async () => {
  await addTurn(1, 'setconfig', 'PENDING', '{"model":"claude-haiku-4-5","permissionMode":"auto"}');
  await addTurn(2, 'reload', 'PENDING', '{"model":"claude-haiku-4-5","permissionMode":"auto","provider":"byok"}');

  assert.equal((await dequeue())?.kind, 'setconfig');
  assert.equal((await dequeue())?.kind, 'reload');
});

pgTest('a setconfig abandoned by a dead runner is re-delivered, unlike a steer', async () => {
  await addTurn(1, 'setconfig', 'IN_FLIGHT', '{"model":"claude-haiku-4-5"}', -60_000);

  // Nothing was written into a turn by handing it over, so replaying it costs nothing and
  // leaving it stranded would leave the engine on config the session no longer has.
  assert.equal((await dequeue())?.kind, 'setconfig');
});

pgTest('an interrupt still overtakes a setconfig', async () => {
  await addTurn(1, 'message', 'IN_FLIGHT', 'refactor everything', 60_000);
  await addTurn(2, 'setconfig', 'PENDING', '{"model":"claude-haiku-4-5"}');
  await addTurn(3, 'interrupt', 'PENDING', '');

  assert.equal((await dequeue())?.kind, 'interrupt');
});

/** A runner whose claude loop has the arm a withdraw needs (runner-go/claude_withdraw.go). */
const DECLARES_WITHDRAW = [...DECLARES_ROUTING, SESSION_CLAUDE_STEER_WITHDRAW_V1];

/** The running message, the steer the runner holds inside it, and a withdraw filed for that steer
 *  `ageMs` ago. */
async function steerAwaitingWithdrawal(ageMs = 0) {
  await addTurn(1, 'message', 'IN_FLIGHT', 'build it', 60_000);
  await addTurn(2, 'steer', 'IN_FLIGHT', 'then push it to main', 60_000);
  const steer = await client.query(`SELECT id FROM "conversation_turn" WHERE content = 'then push it to main'`);
  await client.query(
    `INSERT INTO "conversation_turn"(session_id, seq, kind, status, content, created_at)
     VALUES ($1::uuid, 3, 'withdraw', 'PENDING', $2, now() - ($3::int * interval '1 millisecond'))`,
    [SESSION_ID, JSON.stringify({ turnId: steer.rows[0].id }), ageMs],
  );
  return steer.rows[0].id as string;
}

pgTest('a withdraw lands mid-turn, at once, for a poller that has the arm for it', async () => {
  const steerId = await steerAwaitingWithdrawal();

  const handed = await dequeue(true, DECLARES_WITHDRAW);
  assert.equal(handed?.kind, 'withdraw');
  assert.deepEqual(JSON.parse(String(handed?.content)), { turnId: steerId });
});

pgTest('a withdraw is never handed to a poller without that arm, nor for codex', async () => {
  await steerAwaitingWithdrawal();
  assert.equal(await dequeue(true, DECLARES_ROUTING), null, 'a runner that predates withdraw');

  await session(AgentProvider.CODEX);
  assert.equal(await dequeue(true, DECLARES_WITHDRAW), null, 'a codex session');
});

pgTest('a withdraw past its window is never handed over: nobody is waiting on it any more', async () => {
  await steerAwaitingWithdrawal(9_000);

  assert.equal(await dequeue(true, DECLARES_WITHDRAW), null);
});

pgTest('a session its runner does not work for any more is handed its interrupt, and nothing that is somebody\'s to say', async () => {
  // The runner is a member's own and was taken back while a turn runs on it (runners/added-runner.ts).
  await client.query(`UPDATE "session" SET owner_id = gen_random_uuid()`);
  await addTurn(1, 'message', 'IN_FLIGHT', 'refactor everything', 60_000);
  await addTurn(2, 'steer', 'PENDING', 'and the tests');
  await addTurn(3, 'message', 'PENDING', 'then deploy');
  await addTurn(4, 'reload', 'PENDING', '{"model":"claude-haiku-4-5"}');
  await addTurn(5, 'interrupt', 'PENDING', '');
  assert.equal((await dequeue())?.kind, 'interrupt', 'what runs there can still be stopped');
  assert.equal(await dequeue(), null);

  await client.query(`UPDATE "conversation_turn" SET status = 'ANSWERED' WHERE status = 'IN_FLIGHT'`);
  await assert.rejects(dequeue(), /this runner does not take the next turn/, 'nor once the turn is over');
  await client.query(`UPDATE "session" SET owner_id = $1::uuid`, [OWNER_ID]);
  assert.equal((await dequeue())?.kind, 'reload', 'and it waits for the runner to take the session again');
});
