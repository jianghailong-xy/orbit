/**
 * "NEEDS YOU" HAS TO COUNT A DECISION NOBODY WROTE AN APPROVAL ROW FOR — AND MAY NOT HAND OUT A KEY.
 *
 * The session list's badge was `approval.count({ status: 'PENDING' })` and nothing else. The
 * decision door deliberately writes no `Approval` row (this project's instructions §3: that table
 * has no project, action or digest column and its `input` is copied from the agent's own call, so
 * it can witness a click on a tool call and never an approval of an action), which left the account
 * owner with a real criteria decision waiting and a left-hand list that knew nothing about it.
 *
 * WHAT THIS FILE WITNESSES, AND WHY EACH PART IS HERE
 * ---------------------------------------------------
 *   (1) A project with a held proposal and NO approval row anywhere lights both counting reads —
 *       the per-session `pendingApprovals` and the per-workspace `needsYou` — and each says where
 *       to go: the row that carries the count is the project's coordinator conversation, and it
 *       names the project. The conversation is PARKED, not generating, which is the state the badge
 *       used to be dark in and is the whole reason it was dark.
 *
 *       Its paired negative is in the same fixture and comes FIRST: the same two reads answer zero
 *       over the same project before the proposal exists. Without that, "greater than zero" would
 *       also be true of a read that counted every session.
 *
 *   (2) Deciding it puts both counts back to zero — through a committed row, with the session and
 *       the approval table untouched between the two reads, so what fell is the decision and not
 *       the fixture.
 *
 *   (3) The counting path carries no `commitToken`. Scanned BY FIELD NAME over the whole returned
 *       graph rather than read by eye, and paired with a positive control: the same scanner over
 *       the owner's own read (`pendingCriteriaDecisions`, the one read that is allowed to hand out
 *       keys) must FIND one. A scanner that finds nothing anywhere proves nothing.
 *
 *   (4) The count is not authority. The decision door refuses a caller holding the count and no
 *       key exactly as it refused before — the count changed what the badge says and no gate.
 *
 *   (5) A badge is a "go here now", so it stops pointing at a conversation the owner filed away —
 *       and the question is not lost with it, which the project's own read is asserted to still
 *       answer in the same breath.
 *
 *   (6) Its own fixture: evidence waiting on a CONFIRM or SEND_BACK is the second kind of owner
 *       decision, and it lights the coordinator row for exactly the rows that conversation's
 *       evidence card draws. A revision the door would refuse from anyone — its task's standard
 *       reworded after it was submitted, since the server binds the standard at submit and a
 *       submitter's quote is no longer read — comes FIRST and lights nothing; the answerable one lights the coordinator and not the run that submitted it; a
 *       CONFIRM puts it back. Each write also asks for the coordinator's row to be re-drawn,
 *       because `task.changed` refreshes no session row.
 *
 *       In a project whose coordinator's spend fuse has tripped, which is where every revision is the
 *       owner's card at once. Otherwise a revision handed to its coordinator is not counted while
 *       that coordinator holds it, with no deadline — the same reads, witnessed by
 *       `projects/automatic-evidence-to-coordinator.pg.spec.ts`.
 *
 *       That re-draw is the one signal the evidence service addresses to a session, and its census
 *       (`task-completion-evidence.spec.ts`) lets it out on what (6d) and (6e) pin: it names the
 *       coordinator whichever run submitted or answered, it is asked for once a write has
 *       committed and never for a refused one, and a send that throws takes nothing back.
 *
 *   (7) Its own fixture: a project waiting on its owner's word about its criteria is counted exactly
 *       while its card is drawn. Before the project is started that card is "Start this project?",
 *       drawn only once the coordinator has ASKED (`project_request_start`) — so the paired
 *       negatives are the same project before a single task is filed under it, and then with a task
 *       and no request, which is the state the card used to be inferred from. The request lights the
 *       row as `START_REQUEST` ("Ready to start") and NOT the workspace tally: nothing is blocked on
 *       a start, so it is not a session that needs you. Starting it at the door puts the row back; an
 *       edit that moves the digest of the started project asks again, as a project decision, and that
 *       one does light the tally; and a press the door refuses leaves the count standing, because a
 *       count is not a credential.
 *
 *   (8) Its own fixture: a project that LOOKS finished — every criterion met, every task settled,
 *       nothing open or landing — whose coordinator was handed it (project closing, D5) and did
 *       not ask to have it recorded done. The row stays dark inside the project's
 *       `exceptionEscalationSeconds`, lights as `RECORD_AS_DONE` ("Record as done…") once they have
 *       run out, and goes dark again by itself the moment new work is filed. The delivery itself,
 *       over the real producer, is `projects/project-looks-finished.pg.spec.ts`.
 *
 *   Each card that lights a row here also pushes the owner, once, opening the row it lights
 *   (`PushService.notifyDecisionCards`, task 354adqnR5U6CZFIfyR5df): the held proposal (1), the evidence
 *   of a project whose coordinator's fuse has tripped (6b) — and not while a paused coordinator keeps
 *   it, until the fuse trips (6f) — the moved standard set (7c) and Record as done… (8b). A start request
 *   (7a) lights its row and pushes nothing, as it lights no tally.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/sessions/needs-you-owner-decision.pg.spec.ts
 *
 * Not destructive: every id is freshly generated and every assertion is scoped to this owner.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  CreatorType,
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { readOpenListVersion } from './open-list-version';
import { SessionsService } from './sessions.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { readOwnerDecisionSignals } from '../projects/owner-decision-signal';
import { ownerItemNeed } from '../projects/project-open-item';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import { ProjectAcceptanceService } from '../projects/project-acceptance.service';
import { ProjectsService } from '../projects/projects.service';
import { readPendingEvidenceJudgments } from '../tasks/pending-evidence-judgments';
import { TaskCompletionEvidenceService } from '../tasks/task-completion-evidence.service';
import { recordedPush } from '../push/test-support/recorded-push';
import { seedToolCalls } from '../test-support/tool-call-events';
import { assertOwnerDecisionLongListMatchesShort } from '../test-support/owner-decision-scope';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

const METHOD = 'A person reads the criterion and says whether it holds';
const FIRST = 'the badge is lit by a question, not by a row in the approval table';
const SECOND = 'the criterion this fixture drops, to make an edit a loosening';

test('owner-item signal copy names the raw exception kind', () => {
  // The database reader already selects `kind`; this assertion pins the no-extra-read projection
  // used by readOwnerItemSignals and keeps the session sentence from regressing to "Escalated".
  assert.equal(ownerItemNeed('INTEGRATION_CHECK_FAILED'), 'Checks failed');
});

/** The write path's answer when it held an edit instead of applying it. */
interface Held {
  applied: false;
  intentId: string;
  actionDigest: string;
  baselineSeal: string;
  supersededIntentId: string | null;
  notice: string;
}

interface Stack {
  db: PrismaClient;
  sessions: SessionsService;
  projects: ProjectsService;
}

/** The production wiring, over one client and with no seam. */
function connect(url: string): Stack {
  const db = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const acceptance = new ProjectAcceptanceService(prisma);
  return { db, sessions, projects: new ProjectsService(prisma, acceptance, sessions) };
}

interface Fixture {
  ownerId: string;
  workspaceId: string;
  projectId: string;
  coordinatorSessionId: string;
}

/**
 * One owner, one workspace, one project, and the PARKED conversation it is coordinated from.
 *
 * Parked (AWAITING_INPUT, no live turn) on purpose: `pendingApprovals` skips the approval query
 * entirely for a conversation that is not generating, so a fixture that was RUNNING would let a
 * count that still only knew about approvals look as though it had learned something.
 */
async function fixture(db: PrismaClient, label: string): Promise<Fixture> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  await db.user.create({
    data: {
      id: ownerId,
      email: `${label}-${ownerId}@needs-you.invalid`,
      name: 'The account owner',
      passwordHash: 'x',
    },
  });
  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `${label}-runner`,
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true },
  });
  await db.session.create({
    data: {
      id: coordinatorSessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runnerId,
      title: `协调：${label}`,
      prompt: `协调：${label}`,
      provider: 'claude',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      titleManagedByProject: true,
      startedAt: new Date(),
      runtimeSessionId: randomUUID(),
    },
  });
  await db.conversationTurn.create({
    data: {
      sessionId: coordinatorSessionId,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(coordinatorSessionId),
      kind: 'message',
      content: `协调：${label}`,
      status: 'ANSWERED',
    },
  });
  await db.project.create({
    data: {
      id: projectId,
      ownerId,
      title: `${label} 的尺子`,
      coordinatorWorkspaceId: workspaceId,
      coordinatorSessionId,
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  return { ownerId, workspaceId, projectId, coordinatorSessionId };
}

/** The owner's one iPhone, and a PushService over this database whose deliveries are recorded. */
async function pushesTo(db: PrismaClient, f: Fixture) {
  await db.deviceToken.create({
    data: { userId: f.ownerId, token: `apns-${randomUUID()}`, platform: 'ios', bundleId: 'io.orbitd.app', environment: 'sandbox' },
  });
  const recorded = recordedPush(db);
  /** One sweep's pushes to this owner, as `[cardKind, sessionID]`. */
  return async (readAt?: Date) => (await recorded.sweep(f.ownerId, readAt))
    .map((one) => [one.payload.cardKind, one.payload.sessionID]);
}

/** The owner's confirmation door, over the production wiring. */
function acceptanceOf(stack: Stack): ProjectAcceptanceService {
  return new ProjectAcceptanceService(stack.db as unknown as PrismaService);
}

/**
 * The owner confirms the project's standard set as it stands.
 *
 * Called by the fixtures that are about SOME OTHER question, and never silently: a set nobody has
 * confirmed is a question of its own and is counted as one (the last case in this file), so a
 * fixture that left one open would be counting two things while asserting about one. Confirming it
 * is also what a project's own owner would have done before any of this work began.
 */
async function confirmStandardSet(f: Fixture, stack: Stack) {
  const acceptance = acceptanceOf(stack);
  const standing = await acceptance.standardSetConfirmation(f.ownerId, f.projectId);
  return acceptance.confirmStandardSet(f.ownerId, f.projectId,
    { criteriaDigest: standing.currentVersion.digest });
}

/**
 * Every path through a returned value at which a field carries the given NAME.
 *
 * By name and not by value, because the thing being kept out is the concept: a token that came back
 * under `commitToken` is the door's second key whatever its bytes are. Walks arrays and plain
 * objects and stops at cycles, so a payload that grows a nested shape later is still covered by the
 * check that was written before it.
 */
function pathsToField(value: unknown, field: string, at = '$', seen = new Set<unknown>()): string[] {
  if (value === null || typeof value !== 'object') return [];
  if (seen.has(value)) return [];
  seen.add(value);
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => pathsToField(item, field, `${at}[${index}]`, seen));
  }
  const found: string[] = [];
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (key === field) found.push(`${at}.${key}`);
    found.push(...pathsToField(nested, field, `${at}.${key}`, seen));
  }
  return found;
}

test('the badge counts an owner decision, points at it, and hands out no key', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const stack = connect(url);
  t.after(async () => {
    await stack.db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const db = stack.db;
  const f = await fixture(db, 'badge');
  const sweep = await pushesTo(db, f);

  /** State the whole collection through the owner's path — the only writer of a definition. */
  async function state(items: Array<{ id?: string; text: string }>): Promise<Held | null> {
    const response = await stack.projects.update(f.ownerId, f.projectId, {
      acceptanceCriteriaItems: items.map((item) => ({
        ...(item.id ? { id: item.id } : {}),
        text: item.text,
        verificationMethod: METHOD,
      })),
    } as never) as unknown as { acceptanceCriteriaHold?: Held };
    return response.acceptanceCriteriaHold ?? null;
  }

  /** The coordinator conversation's row as the session list serves it. */
  async function listedCoordinator() {
    const rows = await stack.sessions.list(f.ownerId, {});
    const row = rows.find((s: { id: string }) => s.id === f.coordinatorSessionId);
    assert.ok(row, 'the coordinator conversation is in this owner’s Open list');
    return row as { id: string; pendingApprovals: number; projectId: string | null; status: string };
  }

  /** The per-workspace tally for the workspace this project is coordinated in. */
  async function workspaceTally() {
    const rows = await stack.sessions.workspaceSessionCounts(f.ownerId);
    return rows.find((r) => r.workspaceId === f.workspaceId) ?? null;
  }

  /** How many `Approval` rows exist for this owner — the table this path must never write. */
  function approvalRows() {
    return db.approval.count({ where: { session: { ownerId: f.ownerId } } });
  }

  assert.equal(await state([{ text: FIRST }, { text: SECOND }]), null,
    'stating a project’s first criteria is ADDITIVE and is never held');
  const before = await db.projectAcceptanceCriterionDefinition.findMany({
    where: { projectId: f.projectId }, orderBy: { ordinal: 'asc' }, select: { id: true },
  });
  // The owner confirms this set first, so the only question waiting in this fixture is the one it
  // is about: an unconfirmed set is a question of its own and is counted as one (the last case).
  assert.equal((await confirmStandardSet(f, stack)).state, 'CONFIRMED');

  // ── the paired negative, first: the same reads over the same project, with nothing waiting ────
  const darkRow = await listedCoordinator();
  assert.equal(darkRow.pendingApprovals, 0,
    'nothing is waiting yet, so the row is dark — the count is not simply always positive');
  assert.equal(darkRow.status, RunStatus.AWAITING_INPUT,
    'and it is PARKED: this is the state the old count could not see anything in');
  assert.equal((await workspaceTally())?.needsYou ?? 0, 0,
    'and the workspace tally agrees there is nothing to answer');

  let intentId = '';
  await t.test('(1) a held proposal lights both reads, and each names where to go', async () => {
    const held = await state([{ id: before[0]!.id, text: FIRST }]);
    assert.ok(held, 'dropping a criterion is a loosening, so it is held rather than applied');
    intentId = held.intentId;
    assert.equal(await approvalRows(), 0,
      'and it wrote NO approval row — that table is not how this is recorded, by design');

    const row = await listedCoordinator();
    assert.ok(row.pendingApprovals > 0,
      'the session list now says somebody is waiting on this conversation');
    assert.equal(row.pendingApprovals, 1, 'exactly the one question that is waiting');
    assert.equal(row.id, f.coordinatorSessionId,
      'the row carrying the count IS the destination: the conversation the card is asked on');
    assert.equal(row.projectId, f.projectId,
      'and it names the project whose ruler is being decided, so the reader knows what about');

    const tally = await workspaceTally();
    assert.ok((tally?.needsYou ?? 0) > 0, 'the per-workspace tally lights too');
    assert.equal(tally!.needsYou, 1, 'one conversation needs you, in this workspace');

    // The signal read itself, which is what both of the above are folded from.
    const signals = await readOwnerDecisionSignals(db as never, f.ownerId);
    assert.deepEqual(signals,
      [{ sessionId: f.coordinatorSessionId, projectId: f.projectId, count: 1, kind: 'PROJECT_DECISION' }],
      'a count, an address and its kind, and nothing else in the row');
    await assertOwnerDecisionLongListMatchesShort(db, f.ownerId, [f.coordinatorSessionId], ['PROJECT_DECISION']);

    // And the owner is pushed about it, once, opening the conversation the card is drawn in.
    assert.deepEqual(await sweep(), [['CRITERIA_DECISION', f.coordinatorSessionId]]);
    assert.deepEqual(await sweep(), [], 'a second sweep pushes nothing');
  });

  await t.test('(2) deciding it puts both counts back, and only the decision changed', async () => {
    const approvalsBefore = await approvalRows();
    const intent = await db.projectRatifiedActionIntent.findUniqueOrThrow({
      where: { id: intentId },
      select: { projectId: true, ownerId: true, contractDigest: true },
    });
    await db.projectRatifiedActionCommit.create({
      data: {
        intentId,
        projectId: intent.projectId,
        ownerId: intent.ownerId,
        contractDigest: intent.contractDigest,
        budgetCharge: 0,
      },
    });

    assert.equal(await approvalRows(), approvalsBefore,
      'nothing touched the approval table between the two reads');
    assert.equal((await listedCoordinator()).pendingApprovals, 0,
      'an answered question stops being a question for the badge too');
    assert.equal((await workspaceTally())?.needsYou ?? 0, 0,
      'and the workspace tally falls with it');
  });

  await t.test('(3) the counting path carries no commitToken — scanned by field name', async () => {
    // Put a question back so there is something for a key to have ridden out on. A DIFFERENT
    // loosening from (1)'s: that one is answered, and re-sending it byte for byte asks nothing new.
    const held = await state([{ id: before[1]!.id, text: SECOND }]);
    assert.ok(held, 'the fixture is holding a proposal again');

    const counting = {
      signals: await readOwnerDecisionSignals(db as never, f.ownerId),
      sessionRow: await listedCoordinator(),
      workspaceTally: await workspaceTally(),
    };
    assert.ok(counting.signals.length > 0 && counting.sessionRow.pendingApprovals > 0,
      'the scan below is over a payload that IS reporting the question, not over an empty one');
    assert.deepEqual(pathsToField(counting, 'commitToken'), [],
      'the count says how many and where — never the key that answers them');

    // The positive control, over the same scanner: the owner's own read is the one place the key
    // leaves the database, and it must be found there. Without this, an empty result above would
    // be consistent with a scanner that cannot see anything at all.
    const ownerRead = await stack.projects.pendingCriteriaDecisions(f.ownerId, f.projectId);
    assert.deepEqual(pathsToField(ownerRead, 'commitToken'), ['$.pending[0].commitToken'],
      'the owner’s read DOES carry the key — so the empty result above is about the payload');
  });

  await t.test('(4) counting granted nothing: the door refuses the same way it did before',
    async () => {
      const queue = await stack.projects.pendingCriteriaDecisions(f.ownerId, f.projectId);
      const waiting = queue.pending[0]!;
      // Everything a reader of the badge could possibly have — the address it pointed at — and no
      // key. The door's own spec owns all five of its typed refusals; this asserts only that the
      // count did not become one of the ways through it.
      await assert.rejects(
        () => stack.projects.decideCriteriaChange(
          f.ownerId, f.projectId, waiting.intentId, { decision: 'APPROVE' } as never,
        ),
        (error: unknown) => {
          const body = (error as { response?: { code?: string } })?.response;
          assert.equal(body?.code, 'PROJECT_CRITERIA_DECISION_KEY_MISSING',
            'the door still names the missing key, in its own vocabulary');
          return true;
        },
        'holding the count and no commitToken is refused, exactly as it was before the count existed',
      );
      const definitions = await db.projectAcceptanceCriterionDefinition.count({
        where: { projectId: f.projectId },
      });
      assert.equal(definitions, 2, 'and no criterion moved: a refused decision writes nothing');
    });

  await t.test('(5) a badge points somewhere: a filed-away conversation stops carrying the count',
    async () => {
      assert.equal((await readOwnerDecisionSignals(db as never, f.ownerId)).length, 1,
        'the question from (3) is still waiting — the fixture for this case');
      await db.session.update({
        where: { id: f.coordinatorSessionId },
        data: { completedAt: new Date() },
      });
      assert.deepEqual(await readOwnerDecisionSignals(db as never, f.ownerId), [],
        'a conversation the owner filed away is not a place to be sent, so it carries no count');
      // And the question is not lost with it — which is the whole reason the badge is allowed to
      // be this conservative. The ledger read is the floor and answers regardless.
      const queue = await stack.projects.pendingCriteriaDecisions(f.ownerId, f.projectId);
      assert.equal(queue.count, 1,
        'the proposal is still waiting on the project’s own read; only the badge stopped pointing');
      await db.session.update({
        where: { id: f.coordinatorSessionId }, data: { completedAt: null },
      });
      assert.equal((await readOwnerDecisionSignals(db as never, f.ownerId)).length, 1,
        'and reopening the conversation makes it a destination again');
    });
});

/** The criterion the evidence case's revisions are measured against. */
const JUDGED = 'the submitted evidence names the artifact its command produced';

test('the badge counts evidence waiting on the coordinator’s card, and only what that card draws', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const stack = connect(url);
  t.after(async () => {
    await stack.db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const db = stack.db;
  const f = await fixture(db, 'evidence');
  const sweep = await pushesTo(db, f);

  // Which session rows the evidence door asked clients to re-draw. Everything else here reads the
  // counts directly, so without this a count that is right but never pushed would pass.
  const nudged: string[] = [];
  const realtime = new Proxy({}, {
    get: (_target, name) => (name === 'publishSessionUpdated'
      ? (sessionId: string) => { nudged.push(sessionId); }
      : () => undefined),
  }) as unknown as RealtimeService;
  const evidence = new TaskCompletionEvidenceService(
    db as unknown as PrismaService, undefined, undefined, realtime,
  );

  const stated = await stack.projects.update(f.ownerId, f.projectId, {
    acceptanceCriteriaItems: [{ text: JUDGED, verificationMethod: METHOD }],
  } as never) as unknown as { acceptanceCriteriaHold?: unknown };
  assert.equal(stated.acceptanceCriteriaHold, undefined,
    'stating a project’s first criteria is ADDITIVE and is never held');
  const judged = await db.projectAcceptanceCriterionDefinition.findFirstOrThrow({
    where: { projectId: f.projectId },
    select: { id: true, revision: true },
  });
  // Confirmed before any of the work below is filed: this fixture is about the evidence question,
  // and a plan nobody has confirmed would be counted here as a question of its own (last case).
  assert.equal((await confirmStandardSet(f, stack)).state, 'CONFIRMED');
  // And with the coordinator's spend fuse tripped: otherwise an answerable revision is handed to the
  // coordinator and held off this count while it holds it (the header), and what is counted here is
  // the owner's card as it is drawn at once.
  const tripFuse = (generation: number) => db.projectFuseEpisode.create({
    data: {
      projectId: f.projectId, ownerId: f.ownerId, generation, dimension: 'SELF_STARTED_TURNS',
      observed: 31, limitValue: 30, windowStart: new Date(Date.now() - 3_600_000),
      spend: { selfStartedTurns: 31, sessionsOpened: 0, successorRetries: 0 },
      crossingFact: { kind: 'SELF_STARTED_TURN' },
    },
    select: { id: true },
  });
  const fuse = await tripFuse(1);
  const { runnerId } = await db.workspace.findUniqueOrThrow({
    where: { id: f.workspaceId },
    select: { runnerId: true },
  });

  /**
   * An EVIDENCE_JUDGMENT task in this project, the run that works it, and a check it can cite.
   * `declares` false files it without declaring `judged`, so it is held to its own
   * acceptanceCriteria — a standard (6a) can reword without moving the one the other tasks serve.
   */
  async function judgedTask(label: string, declares = true) {
    const taskId = randomUUID();
    const sourceSessionId = randomUUID();
    const cited = `toolu_needs_you_${label}`;
    await db.task.create({
      data: {
        id: taskId,
        ownerId: f.ownerId,
        projectId: f.projectId,
        title: `${label} 要交证据的活`,
        creatorType: CreatorType.USER,
        creatorId: f.ownerId,
        assigneeId: f.workspaceId,
        status: TaskStatus.IN_PROGRESS,
        completionCriterion: 'EVIDENCE_JUDGMENT',
        acceptanceCriteria: JUDGED,
        criterionDefinitionId: declares ? judged.id : null,
        criterionRevision: declares ? judged.revision : null,
      },
    });
    await db.session.create({
      data: {
        id: sourceSessionId,
        ownerId: f.ownerId,
        creatorId: f.ownerId,
        taskId,
        workspaceId: f.workspaceId,
        assignedRunnerId: runnerId,
        title: `${label} 执行会话`,
        prompt: `${label} 执行会话`,
        provider: 'claude',
        turnState: null,
        dispatchOrigin: SessionDispatchOrigin.USER,
        startsTaskWork: true,
      },
    });
    await seedToolCalls(db, {
        sessionId: sourceSessionId,
        name: 'Bash',
        toolUseId: cited,
        input: { command: 'npm test', description: 'the command this evidence is about' },
        isError: false,
      });
    return { taskId, sourceSessionId, cited };
  }

  /** Submit revision 1 for a task through `service`. The server binds the standard it is held to. */
  function submit(
    task: { taskId: string; sourceSessionId: string; cited: string },
    service = evidence,
  ) {
    return service.submit(f.ownerId, task.taskId, { type: CreatorType.AGENT, id: f.workspaceId }, {
      sourceSessionId: task.sourceSessionId,
      idempotencyKey: `needs-you-${task.taskId}`,
      evidence: {
        claim: 'the declared command ran and its output names dist/server.js',
        checks: [{ kind: 'TOOL_CALL', ref: task.cited, command: 'npm test', succeeded: true }],
        gaps: [],
      },
    });
  }

  /** A row's count as the session list serves it. */
  async function countOn(sessionId: string): Promise<number> {
    const rows = await stack.sessions.list(f.ownerId, {}) as unknown as Array<{
      id: string;
      pendingApprovals: number;
    }>;
    const row = rows.find((s) => s.id === sessionId);
    assert.ok(row, 'the conversation is in this owner’s Open list');
    return row.pendingApprovals;
  }

  /** The per-workspace tally for the workspace this project is coordinated in. */
  async function needsYou(): Promise<number> {
    const rows = await stack.sessions.workspaceSessionCounts(f.ownerId);
    return rows.find((r) => r.workspaceId === f.workspaceId)?.needsYou ?? 0;
  }

  /** The tasks the coordinator's evidence card is drawn for: its own pending read, this project. */
  async function cardRows(): Promise<string[]> {
    const queue = await readPendingEvidenceJudgments(db as never, f.ownerId, {
      id: f.coordinatorSessionId,
      taskId: null,
    });
    return queue.pending.filter((row) => row.projectId === f.projectId).map((row) => row.taskId);
  }

  const moved = await judgedTask('moved', false);
  const answerable = await judgedTask('answerable');

  // ── the paired negative, first: both tasks exist and neither has submitted anything ────────────
  assert.equal(await countOn(f.coordinatorSessionId), 0, 'nothing is waiting, so the row is dark');
  assert.equal(await needsYou(), 0, 'and so is the workspace tally');

  await t.test('(6a) a revision the door would refuse from anyone lights nothing', async () => {
    nudged.length = 0;
    await submit(moved);
    // The revision bound the task's criteria as they read at submit; rewording them afterwards is
    // the one way left for a revision to become one nobody can decide.
    await db.task.update({
      where: { id: moved.taskId },
      data: { acceptanceCriteria: `${JUDGED}, as it reads after somebody reworded it` },
    });
    assert.deepEqual(await cardRows(), [],
      'the standard it was bound to is not the live one, so the coordinator is drawn no card for it');
    assert.equal(await countOn(f.coordinatorSessionId), 0,
      'and the badge agrees with the card: a lit row that opens onto nothing is worse than a dark one');
    assert.deepEqual(await readOwnerDecisionSignals(db as never, f.ownerId), []);
    assert.deepEqual(await sweep(), [], 'and nothing pushes the owner about a card nobody can answer');
    assert.deepEqual(nudged, [f.coordinatorSessionId],
      'the row is still re-drawn: whether it lights is the count’s call, not the nudge’s');
  });

  await t.test('(6b) an answerable revision lights the coordinator, and only the coordinator',
    async () => {
      nudged.length = 0;
      await submit(answerable);
      assert.deepEqual(await cardRows(), [answerable.taskId], 'the card has one question to draw');
      assert.equal(await countOn(f.coordinatorSessionId), 1,
        'the PARKED coordinator row says somebody is waiting on it — the state the badge was dark in');
      assert.equal(await countOn(answerable.sourceSessionId), 0,
        'the run that submitted is not where the question is asked, so its row stays dark');
      assert.equal(await needsYou(), 1, 'one conversation needs you, in this workspace');
      assert.deepEqual(await readOwnerDecisionSignals(db as never, f.ownerId),
        [{ sessionId: f.coordinatorSessionId, projectId: f.projectId, count: 1, kind: 'PROJECT_DECISION' }]);
      assert.deepEqual(nudged, [f.coordinatorSessionId],
        'and the submission asked for that row to be re-drawn, so it lights without a reload');
      // The coordinator's fuse has tripped, so the card is the owner's at once: one push, in its conversation.
      assert.deepEqual(await sweep(), [['EVIDENCE', f.coordinatorSessionId]]);
      assert.deepEqual(await sweep(), [], 'once');
    });

  await t.test('(6c) confirming it puts the count back, and re-draws the row again', async () => {
    nudged.length = 0;
    await evidence.decide(f.ownerId, answerable.taskId, { type: CreatorType.USER, id: f.ownerId }, {
      decidingSessionId: f.coordinatorSessionId,
      evidenceRevision: '1',
      decision: 'CONFIRM',
    });
    assert.deepEqual(await cardRows(), [], 'an answered revision leaves the card’s read');
    assert.equal(await countOn(f.coordinatorSessionId), 0, 'and the badge falls with it');
    assert.equal(await needsYou(), 0, 'and so does the workspace tally');
    assert.deepEqual(nudged, [f.coordinatorSessionId], 'the decision re-drew the row it darkened');
  });

  // ── the re-draw itself: whom it names, when it is asked for, and what a failed send costs ──────
  // `nudged` says a row was asked for. It cannot say that the ask came after the write it describes
  // had COMMITTED — before that, the re-read it prompts draws the old count and nothing draws the
  // row again — nor that an ask which throws takes nothing back. So a second service over the same
  // database, whose client logs each commit as it lands and whose re-draw throws on demand, writes
  // both into one ordered log.
  const log: string[] = [];
  let sendThrows = false;
  const committing = new Proxy(db, {
    get: (target, name) => {
      if (name === '$transaction') {
        const run = target.$transaction.bind(target) as unknown as
          (...args: unknown[]) => Promise<unknown>;
        return async (...args: unknown[]) => {
          const result = await run(...args);
          log.push('commit');
          return result;
        };
      }
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const observed = new TaskCompletionEvidenceService(
    committing as unknown as PrismaService,
    undefined,
    undefined,
    new Proxy({}, {
      get: (_target, name) => (name === 'publishSessionUpdated'
        ? (sessionId: string) => {
          log.push(`re-draw ${sessionId}`);
          if (sendThrows) throw new Error('the realtime hub refused the frame');
        }
        : () => undefined),
    }) as unknown as RealtimeService,
  );
  const redrawn = ['commit', `re-draw ${f.coordinatorSessionId}`];

  await t.test('(6d) the re-draw names the coordinator, once a write has committed, never for a refused one',
    async () => {
      const later = await judgedTask('later');
      log.length = 0;
      await submit(later, observed);
      assert.deepEqual(log, redrawn,
        'the submission asked for the coordinator’s row after its revision committed');

      log.length = 0;
      await assert.rejects(
        () => observed.decide(f.ownerId, later.taskId, { type: CreatorType.USER, id: f.ownerId }, {
          decidingSessionId: later.sourceSessionId,
          evidenceRevision: '1',
          decision: 'CONFIRM',
        }),
        (error: unknown) => {
          const body = (error as { response?: { code?: string } })?.response;
          assert.equal(body?.code, 'EVIDENCE_JUDGMENT_REQUIRES_INDEPENDENT_SESSION',
            'the run that did the work may not answer for it');
          return true;
        },
      );
      assert.deepEqual(log, [],
        'refused inside its transaction: nothing committed, and no row was asked to re-draw');

      // Answered by the owner naming a third run, neither the coordinator nor the one that submitted:
      // the row asked for is still the coordinator's, because that is the row counting the question.
      await observed.decide(f.ownerId, later.taskId, { type: CreatorType.USER, id: f.ownerId }, {
        decidingSessionId: moved.sourceSessionId,
        evidenceRevision: '1',
        decision: 'SEND_BACK',
        note: 'cite the run that produced dist/server.js',
      }, { door: 'USER', userId: f.ownerId });
      assert.deepEqual(log, redrawn,
        'the accepted answer asks once, after it committed, for the coordinator and not the run that gave it');
    });

  await t.test('(6e) a re-draw that fails to send takes nothing back from the write it follows', async () => {
    const unsent = await judgedTask('unsent');
    sendThrows = true;
    try {
      log.length = 0;
      const receipt = await submit(unsent, observed);
      assert.equal(receipt.revision, '1', 'the submission still answers with the revision it recorded');
      assert.deepEqual(log, redrawn, 'and the send that threw really was attempted, after the commit');
      assert.deepEqual(await cardRows(), [unsent.taskId], 'the revision is a question on the card');
      assert.equal(await countOn(f.coordinatorSessionId), 1, 'and the row a reload draws counts it');

      log.length = 0;
      const decided = await observed.decide(
        f.ownerId, unsent.taskId, { type: CreatorType.USER, id: f.ownerId }, {
          decidingSessionId: f.coordinatorSessionId,
          evidenceRevision: '1',
          decision: 'CONFIRM',
        },
      );
      assert.equal(decided.decision, 'CONFIRM', 'the decision still answers with the row it recorded');
      assert.deepEqual(log, redrawn, 'after its own commit, and through its own failed send');
      const settled = await db.task.findUniqueOrThrow({
        where: { id: unsent.taskId },
        select: { status: true },
      });
      assert.equal(settled.status, TaskStatus.DONE, 'the CONFIRM it recorded still settled the task');
      assert.equal(await countOn(f.coordinatorSessionId), 0, 'and the row a reload draws is dark again');
    } finally {
      sendThrows = false;
    }
  });

  await t.test('(6f) a paused coordinator keeps the revision and nobody is pushed; once the fuse trips, the owner is', async () => {
    // The owner resumed the fuse, with the conversation parked on a retry it armed (a usage limit):
    // PAUSED (`conversationIsPaused`). The revision waits for it rather than becoming the owner's card.
    await db.projectFuseEpisode.update({
      where: { id: fuse.id }, data: { resumedAt: new Date(), resumedByUserId: f.ownerId },
    });
    await db.session.update({
      where: { id: f.coordinatorSessionId }, data: { retryAt: new Date(Date.now() + 3_600_000) },
    });
    const waiting = await judgedTask('paused');
    await submit(waiting);
    assert.deepEqual(await cardRows(), [], 'it waits for the coordinator: no owner card');
    assert.deepEqual(await sweep(new Date(Date.now() + 86_400_000)), [],
      'and no push, however long the pause lasts: the coordinator decides it once it is back');

    // The fuse trips again: the revision is the owner's now, and one push says so.
    await tripFuse(2);
    assert.deepEqual(await cardRows(), [waiting.taskId]);
    assert.deepEqual(await sweep(), [['EVIDENCE', f.coordinatorSessionId]]);
    assert.deepEqual(await sweep(), [], 'once');
    await db.session.update({ where: { id: f.coordinatorSessionId }, data: { retryAt: null } });
  });
});

/**
 * The criterion the confirmation case drops, to make an edit a loosening, and the one it adds,
 * to move the digest of a set nobody has decided anything about.
 */
const RULER = 'the badge is lit by a question the owner has not answered';
const ADDED = 'and the plan says what the work has to leave behind';

test('the badge counts the standard set waiting to be confirmed, and falls when it is', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const stack = connect(url);
  t.after(async () => {
    await stack.db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const db = stack.db;
  const f = await fixture(db, 'confirmation');
  const acceptance = acceptanceOf(stack);
  const sweep = await pushesTo(db, f);

  /** State the whole collection through the owner's path — the only writer of a definition. */
  async function state(items: Array<{ id?: string; text: string }>): Promise<Held | null> {
    const response = await stack.projects.update(f.ownerId, f.projectId, {
      acceptanceCriteriaItems: items.map((item) => ({
        ...(item.id ? { id: item.id } : {}),
        text: item.text,
        verificationMethod: METHOD,
      })),
    } as never) as unknown as { acceptanceCriteriaHold?: Held };
    return response.acceptanceCriteriaHold ?? null;
  }

  /** One task filed under the project, serving `criterionDefinitionId` — work a start could hand
   *  out, and a plan the coordinator's start request passes the readiness check on. */
  function fileTask(label: string, criterionDefinitionId: string) {
    return db.task.create({
      data: {
        ownerId: f.ownerId,
        projectId: f.projectId,
        title: `${label} 要干的活`,
        creatorType: CreatorType.USER,
        creatorId: f.ownerId,
        assigneeId: f.workspaceId,
        status: TaskStatus.OPEN,
        criterionDefinitionId,
        // The narrowed work is not what this case is about: it is here so the project holds
        // something a press on `Start the project` could hand out.
        completionCriterion: 'OWNER_CONFIRMED',
      },
    });
  }

  /** The coordinator asks its owner to start the project, through the request door itself. */
  function requestStart() {
    return new ProjectOpenItemService(db as unknown as PrismaService, stack.sessions).requestStart(
      f.ownerId,
      f.projectId,
      f.coordinatorSessionId,
      { line: 'MAIN', automatic: true, maxConcurrentTasks: 3, mergeCheckCommand: null, why: 'the plan is filed' },
    );
  }

  /** The coordinator conversation's row, whole: what it lights off and the word it says. */
  async function rowOf(sessionId: string) {
    const rows = await stack.sessions.list(f.ownerId, {}) as unknown as Array<{
      id: string; pendingApprovals: number; status: string; waitingKind?: string | null;
    }>;
    const row = rows.find((s) => s.id === sessionId);
    assert.ok(row, 'the conversation is in this owner’s Open list');
    return row;
  }

  /** The coordinator conversation's row as the session list serves it: what the row lights off. */
  async function countOn(sessionId: string): Promise<number> {
    const rows = await stack.sessions.list(f.ownerId, {}) as unknown as Array<{
      id: string;
      pendingApprovals: number;
      status: string;
    }>;
    const row = rows.find((s) => s.id === sessionId);
    assert.ok(row, 'the conversation is in this owner’s Open list');
    return row.pendingApprovals;
  }

  /** The per-workspace tally for the workspace this project is coordinated in. */
  async function needsYou(): Promise<number> {
    const rows = await stack.sessions.workspaceSessionCounts(f.ownerId);
    return rows.find((r) => r.workspaceId === f.workspaceId)?.needsYou ?? 0;
  }

  /** Confirm the set standing now, at the door — the one press that is also the start. */
  async function confirm() {
    const standing = await acceptance.standardSetConfirmation(f.ownerId, f.projectId);
    return acceptance.confirmStandardSet(f.ownerId, f.projectId,
      { criteriaDigest: standing.currentVersion.digest });
  }

  assert.equal(await state([{ text: RULER }]), null,
    'stating a project’s first criteria is ADDITIVE and is never held');
  const [first] = await db.projectAcceptanceCriterionDefinition.findMany({
    where: { projectId: f.projectId }, orderBy: { ordinal: 'asc' }, select: { id: true },
  });

  // ── the paired negatives, first: the card is drawn on a request, and on nothing less ──────────
  // A plan with nothing filed under it is one nobody can start, so no card is drawn and the row is
  // dark.
  assert.equal(await countOn(f.coordinatorSessionId), 0,
    'a plan nothing is filed under is not a question anybody can answer, so nothing is waiting');
  await fileTask('first', first!.id);
  // …and a plan with work filed under it is still not a question until the coordinator says it is
  // ready: the start card is drawn on a request and never inferred from a task count, so the row
  // stays dark with it.
  assert.equal(await countOn(f.coordinatorSessionId), 0,
    'a plan nobody asked to start lit the row — the card is drawn only on a start request');
  assert.deepEqual(await readOwnerDecisionSignals(db as never, f.ownerId), []);

  await t.test('(7a) the coordinator asking to start it lights the row, as Ready to start', async () => {
    const filed = await requestStart();
    assert.equal(filed.state, 'OPEN', 'the request was filed');
    const row = await rowOf(f.coordinatorSessionId);
    // The count is the whole of what the row lights off: a positive `pendingApprovals` is the amber
    // "needs you" tone on the session list and the disc on a coordinator card
    // (`ProjectCoordinatorCard.tsx`), and a zero is a row that reads as an ordinary idle reply.
    assert.equal(row.pendingApprovals, 1,
      'the PARKED coordinator row says somebody is waiting on it — the state this card left dark');
    assert.equal(row.status, RunStatus.AWAITING_INPUT, 'and it is parked, not generating');
    assert.equal(row.waitingKind, 'START_REQUEST', 'and it names what is waiting: a start');
    // …and that is all it is. The owner starts it when they choose and nothing is blocked until
    // they do, so it is not one of the sessions that need you (the account owner's report,
    // 2026-10-02). (7c) lights this same tally off this same row once a real question is asked.
    assert.equal(await needsYou(), 0, 'a project ready to start lit the workspace tally');

    assert.deepEqual(await readOwnerDecisionSignals(db as never, f.ownerId), [{
      sessionId: f.coordinatorSessionId, projectId: f.projectId, count: 1, kind: 'START_REQUEST',
    }], 'and it lands on the conversation the card is drawn in, as a start');
    assert.deepEqual(await sweep(), [], 'a start is the owner’s to make when they choose: nothing pushes');
  });

  await t.test('(7b) starting the project puts the count back', async () => {
    // The older door starts a project nobody has started, with the default settings, and answers
    // the request as the start does.
    const recorded = await confirm();
    assert.equal(recorded.state, 'CONFIRMED', 'the door recorded the version that stood');
    assert.equal(await countOn(f.coordinatorSessionId), 0, 'and the question the row was lit for is answered');
    assert.equal(await needsYou(), 0, 'and the workspace tally is still dark');
    assert.deepEqual(await readOwnerDecisionSignals(db as never, f.ownerId), []);
  });

  await t.test('(7c) an edit after the start asks again — the change card, the same row', async () => {
    // Adding a criterion is ADDITIVE, so it takes effect at once and moves the digest of the set
    // the confirmation named. The confirmation stops counting by that alone: neither the row nor
    // the card is told anything, and both re-derive it from the same two tables. The project is
    // started now, so what asks is "Confirm the new criteria?" — a project decision.
    assert.equal(await state([{ id: first!.id, text: RULER }, { text: ADDED }]), null,
      'adding a criterion is not a loosening, so it is applied rather than held');
    assert.equal(await countOn(f.coordinatorSessionId), 1,
      'the set moved under the confirmation, so the owner is asked again');
    assert.equal(await needsYou(), 1, 'and this one is a question, so the workspace tally lights');
    assert.deepEqual(await readOwnerDecisionSignals(db as never, f.ownerId), [{
      sessionId: f.coordinatorSessionId, projectId: f.projectId, count: 1, kind: 'PROJECT_DECISION',
    }]);
    assert.deepEqual(await sweep(), [['STANDARD_SET', f.coordinatorSessionId]], 'one push, for the set that moved');
    assert.deepEqual(await sweep(), [], 'once');
  });

  await t.test('(7d) the count is not the door: a refused press leaves it standing', async () => {
    // The badge points at the question and grants nothing. A request that carries an acting session
    // is refused by the door itself, lit badge or not (`project-acceptance.service.ts`), and what
    // is waiting is what the reads say afterwards.
    const standing = await acceptance.standardSetConfirmation(f.ownerId, f.projectId);
    await assert.rejects(
      () => acceptance.confirmStandardSet(f.ownerId, f.projectId,
        { criteriaDigest: standing.currentVersion.digest }, f.coordinatorSessionId),
      (error: unknown) => {
        assert.equal((error as { getStatus?: () => number })?.getStatus?.(), 403,
          'a session-authored confirmation is refused');
        return true;
      },
    );
    assert.equal(await countOn(f.coordinatorSessionId), 1,
      'and the refused press changed nothing about what is waiting');

    await confirm();
    assert.equal(await countOn(f.coordinatorSessionId), 0,
      'the owner’s own press is what answers it, and the row falls with the answer');
  });
});

test('the badge says Record as done… once a finished-looking project has waited out its window', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const stack = connect(url);
  t.after(async () => {
    await stack.db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const db = stack.db;
  const f = await fixture(db, 'looks-finished');
  const sweep = await pushesTo(db, f);

  // One criterion, confirmed, and the one task serving it DONE through the DONE fence — with no
  // receipt anywhere, so the projection withholds DONE while every criterion is met. Its work ran
  // a worktree branch and reported files: since revision 42 (§12.15 P-M3) landing follows the
  // delivered commit, and work that ran no branch and reported nothing has nothing to land.
  await stack.projects.update(f.ownerId, f.projectId, {
    acceptanceCriteriaItems: [{ text: RULER, verificationMethod: METHOD }],
  } as never);
  assert.equal((await confirmStandardSet(f, stack)).state, 'CONFIRMED');
  const [criterion] = await db.projectAcceptanceCriterionDefinition.findMany({
    where: { projectId: f.projectId }, select: { id: true, revision: true },
  });
  const served = await db.task.create({
    data: {
      ownerId: f.ownerId,
      projectId: f.projectId,
      title: 'the work the ruler asks for',
      creatorType: CreatorType.USER,
      creatorId: f.ownerId,
      status: TaskStatus.OPEN,
      criterionDefinitionId: criterion!.id,
      criterionRevision: criterion!.revision,
      completionCriterion: 'EXECUTABLE',
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
    },
  });
  await db.session.create({
    data: {
      ownerId: f.ownerId,
      creatorId: f.ownerId,
      workspaceId: f.workspaceId,
      taskId: served.id,
      title: 'The work the ruler asks for',
      prompt: 'Do the work',
      turnState: null,
      startsTaskWork: true,
      finishedAt: new Date(),
      changedFiles: ['work.md'],
    },
  });
  const settled = await sql.query(
    `UPDATE "task" SET "status" = 'DONE' WHERE "id" = $1::uuid AND "status" = 'OPEN'`, [served.id],
  );
  assert.equal(settled.rowCount, 1, 'the task reached DONE through the DONE fence');
  // The session the task's work ran in: on its own branch, with a commit reported, and finished, so
  // the criterion has a landing nobody recorded rather than nothing to land (§12.15 P-M3).
  const { runnerId } = await db.workspace.findUniqueOrThrow({
    where: { id: f.workspaceId }, select: { runnerId: true },
  });
  await db.session.create({
    data: {
      id: randomUUID(),
      ownerId: f.ownerId,
      creatorId: f.ownerId,
      taskId: served.id,
      workspaceId: f.workspaceId,
      assignedRunnerId: runnerId,
      title: 'the work the ruler asks for',
      prompt: 'the work the ruler asks for',
      provider: 'claude',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: true,
      isolationStatus: 'worktree',
      branch: `orbit/${served.id.slice(0, 8)}`,
      changedFiles: ['src/work.ts'],
      startedAt: new Date(),
      // Released, so with its cause beside finished_at (session_release_fact_chk, 1401/1402).
      finishedAt: new Date(),
    },
  });

  // The settled fact, as the producer leaves it when it hands a finished-looking project to the
  // conversation coordinating it: DELIVERED there, instead of a judgment.
  const wakeId = randomUUID();
  const clientTurnId = randomUUID();
  await db.conversationTurn.create({
    data: {
      sessionId: f.coordinatorSessionId, clientTurnId, seq: 2,
      kind: 'message', content: 'The project looks finished.', status: 'ANSWERED', deliveredAt: new Date(),
    },
  });
  await db.projectCoordinatorWake.create({
    data: {
      id: wakeId,
      projectId: f.projectId,
      event: 'PROJECT_TASKS_SETTLED',
      subjectType: 'PROJECT',
      subjectId: f.projectId,
      subjectVersion: 'settled',
      idempotencyKey: `cw:v1:PROJECT_TASKS_SETTLED:PROJECT:${f.projectId}:settled`,
      status: 'DELIVERED',
      sessionId: f.coordinatorSessionId,
      delivery: { clientTurnId },
    },
  });

  async function rowOf() {
    const rows = await stack.sessions.list(f.ownerId, {}) as unknown as Array<{
      id: string; pendingApprovals: number; waitingKind?: string | null;
    }>;
    const row = rows.find((s) => s.id === f.coordinatorSessionId);
    assert.ok(row, 'the coordinator conversation is in this owner’s Open list');
    return row;
  }
  async function needsYou(): Promise<number> {
    const rows = await stack.sessions.workspaceSessionCounts(f.ownerId);
    return rows.find((r) => r.workspaceId === f.workspaceId)?.needsYou ?? 0;
  }

  await t.test('(8a) inside the window the coordinator has it, and the row is dark', async () => {
    assert.deepEqual(await readOwnerDecisionSignals(db as never, f.ownerId), []);
    assert.equal((await rowOf()).pendingApprovals, 0);
    assert.equal(await needsYou(), 0);
    assert.deepEqual(await sweep(), [], 'and the owner is not pushed while the coordinator has it');
  });

  await t.test('(8a-clock) the window running out lights the row and moves the Open list\'s version, with no write', async () => {
    // Taken up long after it was sent: the window is counted from here, not from the wake's own clock.
    await sql.query(
      `UPDATE "conversation_turn" SET "delivered_at" = (now() AT TIME ZONE 'UTC') - interval '7198 seconds'
        WHERE "session_id" = $1::uuid AND "client_turn_id" = $2`,
      [f.coordinatorSessionId, clientTurnId],
    );
    assert.equal((await rowOf()).pendingApprovals, 0, 'still the coordinator\'s');
    const version = await readOpenListVersion(db as never, f.ownerId);
    await sleep(2_500);
    assert.equal((await rowOf()).waitingKind, 'RECORD_AS_DONE', 'the owner\'s now');
    assert.notEqual(await readOpenListVersion(db as never, f.ownerId), version, 'and a list held at the old version is not answered 304');
  });

  await t.test('(8b) once the window has run out with no request, the row lights as Record as done…', async () => {
    await sql.query(
      `UPDATE "conversation_turn" SET "delivered_at" = "delivered_at" - interval '7201 seconds'
        WHERE "session_id" = $1::uuid AND "client_turn_id" = $2`,
      [f.coordinatorSessionId, clientTurnId],
    );
    assert.deepEqual(await readOwnerDecisionSignals(db as never, f.ownerId), [{
      sessionId: f.coordinatorSessionId, projectId: f.projectId, count: 1, kind: 'RECORD_AS_DONE',
    }], 'it lands on the conversation the card is drawn in');
    await assertOwnerDecisionLongListMatchesShort(db, f.ownerId, [f.coordinatorSessionId], ['RECORD_AS_DONE']);
    const row = await rowOf();
    assert.equal(row.pendingApprovals, 1);
    assert.equal(row.waitingKind, 'RECORD_AS_DONE', 'and the row names it in words of its own');
    assert.equal(await needsYou(), 1);
    // The window ran out with no write at all: the sweep is the only thing that can say so.
    assert.deepEqual(await sweep(), [['RECORD_AS_DONE', f.coordinatorSessionId]]);
    assert.deepEqual(await sweep(), [], 'once');
  });

  await t.test('(8c) new work takes it back off the owner by itself', async () => {
    await db.task.create({
      data: {
        ownerId: f.ownerId,
        projectId: f.projectId,
        title: 'more work the coordinator went and filed',
        creatorType: CreatorType.USER,
        creatorId: f.ownerId,
        status: TaskStatus.OPEN,
        criterionDefinitionId: criterion!.id,
        criterionRevision: criterion!.revision,
        completionCriterion: 'EXECUTABLE',
        acceptanceCommand: 'true',
        acceptanceExpectedExitCode: 0,
      },
    });
    assert.deepEqual(await readOwnerDecisionSignals(db as never, f.ownerId), [],
      'a project with work open again does not look finished, whatever its delivery says');
    assert.equal(await needsYou(), 0);
  });
});
