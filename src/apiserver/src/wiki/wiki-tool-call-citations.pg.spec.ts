/**
 * The wiki's citations of a tool call name the run_event they read (project 356v5h8LCV5f0GRibgpOd, "Remove the
 * tool_call table"; task 356v8M8yaMYOqz3S1lvWB), against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from
 * empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/wiki/wiki-tool-call-citations.pg.spec.ts
 *
 *   1. nothing resolves a tool_call row's id: a `tool_call` source naming a uuid resolves to nothing, and no wiki
 *      reader outside the specs names the tool_call table;
 *   2. a `tool_call` source a session submits is stored as the event of the call it resolved to: with a tool_use id two
 *      sessions of the owner's carry, the stored citation still names the calling session's call for a reader with no
 *      calling session (a maintenance run, the documents), which the bare tool_use id cannot.
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

import type { Prisma, PrismaClient } from '@prisma/client';
import { toUuid, type WikiKind } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { PushService } from '../push/push.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { recordToolCall } from './wiki-tool-call-fixture';
import { toolCallText } from './wiki-verify-evidence';
import { normalizeForQuote, WikiService, type WikiPrincipal } from './wiki.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

const API = join(__dirname, '..', '..');

interface Harness {
  sql: Client;
  prisma: PrismaClient;
  service: WikiService;
}

let harness: Promise<Harness> | undefined;

function boot(): Promise<Harness> {
  harness ??= (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const prisma = prismaClientFor(URL!);
    const hub = { publishWikiChanged: () => undefined } as unknown as RealtimeService;
    const push = {
      notifyWikiVerificationTripped: async () => undefined,
      notifyWikiReviewModeTripped: async () => undefined,
    } as unknown as PushService;
    return { sql, prisma, service: new WikiService(prisma as unknown as PrismaService, hub, push) };
  })();
  return harness;
}

after(async () => {
  if (!harness) return;
  const { prisma, sql } = await harness;
  await prisma.$disconnect().catch(() => undefined);
  await sql.end().catch(() => undefined);
});

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────

async function account(h: Harness, name: string): Promise<string> {
  const id = randomUUID();
  await h.sql.query(`INSERT INTO "user"("id","email","name","password_hash") VALUES ($1,$2,$3,'x')`, [id, `wiki-cites-${id}@wiki.invalid`, name]);
  return id;
}

async function workspace(h: Harness, ownerId: string): Promise<string> {
  const id = randomUUID();
  await h.sql.query(`INSERT INTO "workspace"("id","name","owner_id","repo_url") VALUES ($1,'spec',$2,$3)`, [id, ownerId, `https://github.com/example/cites-${id}`]);
  return id;
}

async function session(h: Harness, ownerId: string, workspaceId: string): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "session"("id","title","prompt","owner_id","creator_id","workspace_id","dispatch_origin","updated_at")
     VALUES ($1,'a session that ran tools','p',$2,$2,$3,'USER',now())`,
    [id, ownerId, workspaceId],
  );
  return id;
}

async function space(h: Harness, ownerId: string, workspaceId: string): Promise<string> {
  const { repoUrl } = await h.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { repoUrl: true } });
  const made = await h.service.createSpace(ownerId, { title: `Cites ${randomUUID().slice(-8)}`, repoUrl: repoUrl! });
  const id = toUuid(String((made as { id: unknown }).id));
  await h.service.updateSpace(ownerId, id, { reviewMode: 'tiered' });
  await h.service.bindWorkspace(ownerId, id, workspaceId);
  return id;
}

function pitfall(title: string): Record<string, unknown> {
  return {
    kind: 'pitfall' satisfies WikiKind,
    title,
    summary: `What the space knows about ${title.toLowerCase()}.`,
    fields: {
      trigger: { paths: ['src/lease.ts'], commands: ['grep -rn lease_seconds src'] },
      symptom: 'A lease runs out under a long build.',
      cause: 'The lease is two minutes.',
      fix: 'Renew it while the build runs.',
    },
  };
}

interface OpOutcome {
  status: string;
  opId?: string | null;
  entryId?: string | null;
  reasons?: Array<{ code: string; message: string }>;
}

/** A reader with no calling session: a maintenance run, the documents' material, a footnote's check. */
function headless(ownerId: string): WikiPrincipal {
  return { origin: 'maintenance', ownerId, userId: null, sessionId: null };
}

/**
 * The quote verdict WikiService.resolveSources gives a source (`quoteHolds`, whitespace-normalized): verified when the
 * quote is in the record's text. The fixtures carry no credential, so its redacted-form branch never applies.
 */
function verdictOf(text: string | null, quote: string | null): 'no_quote' | 'no_text' | 'verified' | 'not_found' {
  if (quote === null) return 'no_quote';
  if (text === null) return 'no_text';
  return normalizeForQuote(text).includes(normalizeForQuote(quote)) ? 'verified' : 'not_found';
}

const tx = (h: Harness) => h.prisma as unknown as Prisma.TransactionClient;

// ── 1. nothing reads the tool_call table ────────────────────────────────────────────────────────

test('no wiki reader names the tool_call table, and a tool_call row id names no call', { skip, concurrency: 1, timeout: 600_000 }, async () => {
  const h = await boot();
  const owner = await account(h, 'cites-no-table');
  const ws = await workspace(h, owner);
  const ran = await session(h, owner, ws);
  const call = await recordToolCall(h.sql, { sessionId: ran, name: 'Bash', input: { command: 'ls' }, output: 'a b' });
  const rowId = randomUUID();
  assert.equal(await h.service.sourceText(tx(h), headless(owner), { kind: 'tool_call', ref: rowId }), null, 'a uuid is no tool_call source');
  assert.equal(await h.service.sourceText(tx(h), { origin: 'agent', ownerId: owner, userId: null, sessionId: ran }, { kind: 'tool_call', ref: rowId }), null,
    'not from the calling session either');
  assert.ok(await h.service.sourceText(tx(h), headless(owner), { kind: 'event', ref: call.resultEventId! }), 'the call\'s event is');
  const wikiSources = readdirSync(join(API, 'src', 'wiki')).filter((name) => name.endsWith('.ts') && !name.includes('.spec.') && name !== 'wiki-tool-call-fixture.ts');
  for (const name of wikiSources) {
    const text = readFileSync(join(API, 'src', 'wiki', name), 'utf8');
    assert.doesNotMatch(text, /\.toolCall\.|\b(FROM|JOIN)\s+"?tool_call"?(\s|$)|LEGACY_TOOL_CALL_SESSION|UUID CITATION BRANCH/u, `${name} reads no tool_call row`);
  }
});

// ── 2. a new tool_call source names one call ───────────────────────────────────────────────────

test('a submitted tool_call source is stored as its call\'s event: a tool_use id two sessions carry still names the cited call for a reader with no calling session', { skip, concurrency: 1, timeout: 600_000 }, async () => {
  const h = await boot();
  const owner = await account(h, 'cites-shared-id');
  const ws = await workspace(h, owner);
  const mine = await session(h, owner, ws);
  const theirs = await session(h, owner, ws);
  const spaceId = await space(h, owner, ws);

  // The same tool_use id in two sessions of the owner's (production's call_00_ ids after an engine restart).
  const shared = `call_00_${randomUUID().replace(/-/gu, '').slice(0, 24)}`;
  const cited = await recordToolCall(h.sql, { sessionId: mine, name: 'Bash', input: { command: 'cat VERSION' }, output: 'v1.2.3', toolUseId: shared });
  await recordToolCall(h.sql, { sessionId: theirs, name: 'Bash', input: { command: 'cat CHANGELOG' }, output: 'v9.9.9 is next', toolUseId: shared });
  const cites = await recordToolCall(h.sql, { sessionId: mine, name: 'Bash', input: { command: 'git describe' }, result: false });

  const agent: WikiPrincipal = { origin: 'agent', ownerId: owner, userId: null, sessionId: mine };
  const answer = await h.service.submitChangeset(agent, spaceId, {
    rationale: 'what the session read',
    idempotencyKey: `shared-${randomUUID()}`,
    ops: [{
      op: 'add', entry: pitfall('The version file names the release'),
      sources: [{ kind: 'tool_call', ref: shared, quote: 'v1.2.3' }, { kind: 'tool_call', ref: cites.toolUseId, quote: 'git describe' }],
    }],
  });
  let op = (answer.ops as OpOutcome[])[0];
  assert.notEqual(op.status, 'refused', JSON.stringify(op));
  if (op.status === 'pending') {
    // The space's mode holds an agent's add for the owner: the owner's accept settles its sources, from the proposing session.
    const decided = await h.service.decide(owner, owner, toUuid(String(answer.changesetId)), [{ opId: op.opId!, action: 'accept' }], null);
    op = ((decided as { ops?: OpOutcome[] }).ops ?? [])[0] ?? op;
  }
  const entry = await h.prisma.wikiEntry.findFirstOrThrow({ where: { ownerId: owner, spaceId, title: 'The version file names the release' }, select: { id: true } });
  const stored = await h.prisma.wikiSource.findMany({
    where: { ownerId: owner, revision: { entryId: entry.id } },
    orderBy: { quote: 'desc' },
    select: { kind: true, ref: true, quote: true, quoteVerified: true },
  });
  assert.deepEqual(stored, [
    { kind: 'event', ref: cited.resultEventId, quote: 'v1.2.3', quoteVerified: true },
    { kind: 'event', ref: cites.useEventId, quote: 'git describe', quoteVerified: true },
  ], 'each stored as the event of the call it resolved to: the result, or the tool_use of a call with none');

  const reader = headless(owner);
  // The bare tool_use id names no call without a calling session: two sessions carry it.
  assert.equal(await h.service.sourceText(tx(h), reader, { kind: 'tool_call', ref: shared }), null, 'a bare tool_use id two sessions carry is ambiguous');
  // What is stored names the cited call for that reader, with the text the submission checked the quote against.
  const read = await h.service.sourceText(tx(h), reader, { kind: 'event', ref: stored[0].ref });
  assert.equal(read?.sessionId, mine, 'the calling session\'s call, not the other one');
  assert.equal(read?.text, toolCallText({ name: 'Bash', input: { command: 'cat VERSION' }, output: 'v1.2.3' }));
  assert.equal(verdictOf(read?.text ?? null, 'v1.2.3'), 'verified');
  assert.equal(verdictOf(read?.text ?? null, 'v9.9.9'), 'not_found', 'nothing of the other session\'s call');
  const ownRead = await h.service.sourceText(tx(h), agent, { kind: 'tool_call', ref: shared });
  assert.equal(ownRead?.text, read?.text, 'the same text the calling session reads the call by');
});
