/**
 * The wiki's citations of a tool call name the run_event they read (project 356v5h8LCV5f0GRibgpOd, "Remove the
 * tool_call table"; task 356v8M8yaMYOqz3S1lvWB), against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from
 * empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/wiki/wiki-tool-call-citations.pg.spec.ts
 *
 *   1. migration 1971, run as the file is: sources, an op's sources, a document footnote and a kept version's footnote
 *      that name a tool_call row by its id — a call with a result, one without, one whose result came twice, an error
 *      result whose content is an object, and a call with no tool_use id — become `event` citations of the call's latest
 *      result (its tool_use when it has none); each reads through the event door exactly the text the tool_call row gave
 *      it, so its quote verdict is the same, and a new submission citing it with its quote gets that verdict from the
 *      wiki's own check. The call with no tool_use id cannot be mapped and is left as it was, and the notices count both.
 *      The two wiki columns that could name a tool_call row are gone;
 *   2. nothing resolves a tool_call row's id any more: a `tool_call` source naming one resolves to nothing, and no wiki
 *      reader outside the specs names the tool_call table;
 *   3. a `tool_call` source a session submits is stored as the event of the call it resolved to: with a tool_use id two
 *      sessions of the owner's carry, the stored citation still names the calling session's call for a reader with no
 *      calling session (a maintenance run, the documents), which the bare tool_use id cannot.
 *
 * Not destructive: every row belongs to accounts this run creates. The migration's UPDATEs reach every owner's rows, so
 * the counts its notices give are this run's only on a database no other spec has written UUID tool_call citations to:
 * the one run-pg-spec.sh makes.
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
import { recordToolCall, recordToolResult, type RecordedToolCall } from './wiki-tool-call-fixture';
import { toolCallText } from './wiki-verify-evidence';
import { normalizeForQuote, WikiService, type WikiPrincipal } from './wiki.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

const API = join(__dirname, '..', '..');
const MIGRATION = '1971_wiki_tool_call_citations_to_events';
const MIGRATION_SQL = readFileSync(join(API, 'prisma', 'migrations', MIGRATION, 'migration.sql'), 'utf8');

interface Harness {
  sql: Client;
  prisma: PrismaClient;
  service: WikiService;
  notices: string[];
}

let harness: Promise<Harness> | undefined;

function boot(): Promise<Harness> {
  harness ??= (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const notices: string[] = [];
    sql.on('notice', (notice) => notices.push(notice.message ?? ''));
    const prisma = prismaClientFor(URL!);
    const hub = { publishWikiChanged: () => undefined } as unknown as RealtimeService;
    const push = {
      notifyWikiVerificationTripped: async () => undefined,
      notifyWikiReviewModeTripped: async () => undefined,
    } as unknown as PushService;
    return { sql, prisma, service: new WikiService(prisma as unknown as PrismaService, hub, push), notices };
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

/** The owner's add, applied at once: the entry a revision of which the seeded citations hang on. */
async function ownerAdd(h: Harness, ownerId: string, spaceId: string, title: string, sources: unknown[] = []): Promise<{ answer: Record<string, unknown>; op: OpOutcome }> {
  const owner: WikiPrincipal = { origin: 'owner', ownerId, userId: ownerId, sessionId: null };
  const answer = await h.service.submitChangeset(owner, spaceId, { rationale: title, ops: [{ op: 'add', entry: pitfall(title), sources }], idempotencyKey: `cites-${randomUUID()}` });
  return { answer, op: (answer.ops as OpOutcome[])[0] };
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

/** The text the removed UUID branch read for a tool_call row: its name, input and output (`toolCallText`). */
async function rowText(h: Harness, toolCallId: string): Promise<string | null> {
  const row = (await h.sql.query<{ name: string; input: unknown; output: unknown }>(
    `SELECT "name", "input", "output" FROM "tool_call" WHERE "id" = $1`, [toolCallId])).rows[0];
  return toolCallText(row);
}

const tx = (h: Harness) => h.prisma as unknown as Prisma.TransactionClient;

// ── 1 and 2. migration 1971 ─────────────────────────────────────────────────────────────────────

test('1971 · tool_call row citations become event citations of the call\'s result (or tool_use), read the same text and keep their verdicts; the two wiki columns go', { skip, concurrency: 1, timeout: 600_000 }, async () => {
  const h = await boot();
  const owner = await account(h, 'cites-1971');
  const ws = await workspace(h, owner);
  const ran = await session(h, owner, ws);
  const spaceId = await space(h, owner, ws);

  // The calls, as ingest recorded them while it still wrote tool_call rows.
  const withResult = await recordToolCall(h.sql, { sessionId: ran, name: 'Bash', input: { command: 'grep -rn lease_seconds src' }, output: 'src/lease.ts:3: lease_seconds = 120' });
  const noResult = await recordToolCall(h.sql, { sessionId: ran, name: 'Bash', input: { command: 'sleep 600 && echo late' }, result: false });
  const twice = await recordToolCall(h.sql, { sessionId: ran, name: 'Read', input: { file_path: '/srv/notes.md' }, output: 'first read: draft' });
  // Its second result, a batch later: the row ends with it, as ingest lets the later of two results win.
  const secondResult = await recordToolResult(h.sql, { sessionId: ran, toolUseId: twice.toolUseId!, output: 'second read: final' });
  // An MCP tool's error, its content an object that carries its blocks.
  const mcpError = await recordToolCall(h.sql, {
    sessionId: ran, name: 'orbit__bg_run', input: { cwd: '/tmp/elsewhere', command: 'make' }, isError: true,
    output: { _meta: null, content: [{ type: 'text', text: 'bg_run failed: cwd must be inside the checkout' }], structuredContent: null },
  });
  // An old runtime's call, with no tool_use id: no event can be found for it.
  const noId = await recordToolCall(h.sql, { sessionId: ran, name: 'Bash', input: { command: 'ls -la' }, toolUseId: null, result: false });

  const { op: made } = await ownerAdd(h, owner, spaceId, 'Leases run out under long builds');
  assert.equal(made.status, 'applied', JSON.stringify(made));
  const revisionId = (await h.prisma.wikiEntryRevision.findFirstOrThrow({ where: { entryId: toUuid(made.entryId!), ownerId: owner }, select: { id: true } })).id;

  // The citations, as the wiki stored them before: kind tool_call, ref the tool_call row's id, the verdict of the time.
  const cited: Array<{ call: RecordedToolCall; quote: string | null; event: string | null; eventType: string | null }> = [
    { call: withResult, quote: 'grep -rn lease_seconds', event: withResult.resultEventId, eventType: 'tool_result' },
    { call: withResult, quote: 'lease_seconds = 120', event: withResult.resultEventId, eventType: 'tool_result' },
    { call: withResult, quote: null, event: withResult.resultEventId, eventType: 'tool_result' },
    { call: noResult, quote: 'sleep 600', event: noResult.useEventId, eventType: 'tool_use' },
    { call: noResult, quote: null, event: noResult.useEventId, eventType: 'tool_use' },
    { call: twice, quote: 'second read: final', event: secondResult, eventType: 'tool_result' },
    // Not in the row (its output is the second result) and not in the latest result either: not found before and after.
    { call: twice, quote: 'first read: draft', event: secondResult, eventType: 'tool_result' },
    { call: mcpError, quote: 'cwd must be inside the checkout', event: mcpError.resultEventId, eventType: 'tool_result' },
    { call: mcpError, quote: 'cwd: /tmp/elsewhere', event: mcpError.resultEventId, eventType: 'tool_result' },
    { call: noId, quote: 'ls -la', event: null, eventType: null },
  ];
  const seeded: Array<(typeof cited)[number] & { id: string; before: string; text: string | null }> = [];
  for (const row of cited) {
    const text = await rowText(h, row.call.id!);
    const before = verdictOf(text, row.quote);
    const id = randomUUID();
    await h.sql.query(
      `INSERT INTO "wiki_source"("id","revision_id","owner_id","kind","ref","quote","quote_sha256","quote_verified","state")
       VALUES ($1,$2,$3,'tool_call',$4,$5,CASE WHEN $5::text IS NULL THEN NULL ELSE encode(sha256(convert_to($5::text, 'UTF8')), 'hex') END,$6,'live')`,
      [id, revisionId, owner, row.call.id, row.quote, before === 'verified'],
    );
    seeded.push({ ...row, id, before, text });
  }
  assert.deepEqual(seeded.map((row) => row.before),
    ['verified', 'verified', 'no_quote', 'verified', 'no_quote', 'verified', 'not_found', 'verified', 'verified', 'verified'],
    'the verdicts of the time, from the tool_call row');

  // An op's sources: two rows' ids, a tool_use id (already the new shape, left alone) and the unmappable row's id.
  const { op: other } = await ownerAdd(h, owner, spaceId, 'Reads of a file see its latest write');
  const opSources = [
    { kind: 'tool_call', ref: twice.id, quote: 'second read: final' },
    { kind: 'tool_call', ref: withResult.toolUseId, quote: 'lease_seconds = 120' },
    { kind: 'tool_call', ref: noResult.id },
    { kind: 'tool_call', ref: noId.id, quote: 'ls -la' },
  ];
  await h.sql.query(`UPDATE "wiki_changeset_op" SET "payload" = jsonb_set("payload", '{sources}', $2::jsonb) WHERE "id" = $1`, [toUuid(other.opId!), JSON.stringify(opSources)]);

  // A document's footnote on a call, and a kept version of its section with one more beside a footnote on code.
  const doc = randomUUID();
  await h.sql.query(`INSERT INTO "wiki_doc"("id","space_id","owner_id","slug","plan_id","plan_version","plan_doc_id","repo_sha") VALUES ($1,$2,$3,'runbook',$4,1,$5,'cccccccccccccccccccccccccccccccccccccccc')`,
    [doc, spaceId, owner, randomUUID(), randomUUID()]);
  const section = randomUUID();
  await h.sql.query(`INSERT INTO "wiki_doc_section"("id","doc_id","owner_id","key","plan_section_id","material_sha256","blocks","repo_sha") VALUES ($1,$2,$3,'leases',$4,$5,'[]','cccccccccccccccccccccccccccccccccccccccc')`,
    [section, doc, owner, randomUUID(), 'a'.repeat(64)]);
  const sentence = randomUUID();
  await h.sql.query(`INSERT INTO "wiki_doc_sentence"("id","section_id","owner_id","position","block","text","status") VALUES ($1,$2,$3,0,0,'A lease is two minutes.','sourced')`,
    [sentence, section, owner]);
  const footnote = randomUUID();
  await h.sql.query(
    `INSERT INTO "wiki_doc_footnote"("id","sentence_id","owner_id","position","kind","ref","char_start","char_end","locator","quote","verdict","checked_by")
     VALUES ($1,$2,$3,0,'tool_call',$4,10,29,$5,'lease_seconds = 120','verified','server')`,
    [footnote, sentence, owner, withResult.id, JSON.stringify({ sessionId: ran, label: 'Bash', at: new Date().toISOString() })],
  );
  const codeNote = { kind: 'code', ref: 'src/lease.ts', sha: 'cccccccccccccccccccccccccccccccccccccccc', lineStart: 3, lineEnd: 3, charStart: null, charEnd: null, locator: {}, quote: 'lease_seconds', excerpt: null, verdict: 'verified', checkedBy: 'runner', viaEntryId: null };
  const callNote = { kind: 'tool_call', ref: noResult.id, sha: null, lineStart: null, lineEnd: null, charStart: 0, charEnd: 9, locator: { sessionId: ran, label: 'Bash' }, quote: 'sleep 600', excerpt: null, verdict: 'verified', checkedBy: 'server', viaEntryId: null };
  const version = randomUUID();
  await h.sql.query(
    `INSERT INTO "wiki_doc_section_version"("id","space_id","owner_id","doc_slug","section_key","blocks","sentences","footnotes","repo_sha","material_sha256","generated_at","reason","job_id")
     VALUES ($1,$2,$3,'runbook','leases','[]','[]',$4,'cccccccccccccccccccccccccccccccccccccccc',$5,now(),'maintenance',$6)`,
    [version, spaceId, owner, JSON.stringify([codeNote, callNote]), 'b'.repeat(64), randomUUID()],
  );

  // The database 1971 ran on still had the two columns, each empty (on production, 0 rows each on 2026-12-01).
  await h.sql.query(`ALTER TABLE "wiki_entry_revision" ADD COLUMN "author_tool_call_id" uuid`);
  await h.sql.query(`ALTER TABLE "wiki_changeset" ADD COLUMN "tool_call_id" uuid`);
  h.notices.length = 0;
  await h.sql.query(MIGRATION_SQL);

  const notices = h.notices.filter((notice) => notice.startsWith('1971:'));
  assert.deepEqual(notices, [
    '1971: rewrote 9 of 10 wiki_source rows citing a tool_call row to event citations; 1 could not be mapped',
    '1971: rewrote 1 doc footnotes (0 unmapped), 1 section-version footnotes (0 unmapped), 2 changeset op sources (1 unmapped)',
  ], 'the migration says what it rewrote and what it could not map');
  const columns = (await h.sql.query<{ column: string }>(
    `SELECT table_name || '.' || column_name AS "column" FROM information_schema.columns
      WHERE table_schema = current_schema() AND ((table_name = 'wiki_entry_revision' AND column_name = 'author_tool_call_id')
         OR (table_name = 'wiki_changeset' AND column_name = 'tool_call_id'))`)).rows;
  assert.deepEqual(columns, [], 'the two columns are gone');

  const reader = headless(owner);
  for (const row of seeded) {
    const stored = await h.prisma.wikiSource.findUniqueOrThrow({ where: { id: row.id }, select: { kind: true, ref: true, quote: true, quoteVerified: true } });
    const what = `${row.call.toolUseId ?? 'no id'} · ${row.quote ?? 'no quote'}`;
    if (row.event === null) {
      assert.deepEqual(stored, { kind: 'tool_call', ref: row.call.id, quote: row.quote, quoteVerified: true }, `${what}: left as it was`);
      continue;
    }
    assert.deepEqual([stored.kind, stored.ref], ['event', row.event], `${what}: names the ${row.eventType} event`);
    assert.equal(stored.quoteVerified, row.before === 'verified', `${what}: its stored verdict is untouched`);
    // Through the event door, with no calling session: the same text, so the same verdict.
    const found = await h.service.sourceText(tx(h), reader, { kind: 'event', ref: stored.ref });
    assert.ok(found, `${what}: resolves through the event door`);
    assert.equal(found.eventType, row.eventType, what);
    assert.equal(found.text, row.text, `${what}: reads the text the tool_call row gave it`);
    assert.equal(verdictOf(found.text, stored.quote), row.before, `${what}: the same verdict`);
    assert.equal(found.sessionId, ran, what);
  }
  // The error result is read as one, with its call's facts beside it.
  const errorRead = await h.service.sourceText(tx(h), reader, { kind: 'event', ref: mcpError.resultEventId! });
  assert.equal(errorRead?.call?.isError, true);
  assert.equal(errorRead?.call?.name, 'orbit__bg_run');

  // The wiki's own check, on a new submission of each rewritten citation: a verified quote is verified, the one that was
  // not found is refused, and a citation with no quote resolves.
  for (const row of seeded.filter((cite) => cite.event !== null)) {
    const what = `${row.call.toolUseId} · ${row.quote ?? 'no quote'}`;
    const source = { kind: 'event', ref: row.event, ...(row.quote === null ? {} : { quote: row.quote }) };
    const { op } = await ownerAdd(h, owner, spaceId, `Cited again ${randomUUID().slice(-8)}`, [source]);
    if (row.before === 'not_found') {
      assert.equal(op.status, 'refused', `${what}: ${JSON.stringify(op)}`);
      assert.deepEqual(op.reasons?.map((reason) => reason.code), ['WIKI_QUOTE_NOT_FOUND'], what);
      continue;
    }
    assert.equal(op.status, 'applied', `${what}: ${JSON.stringify(op)}`);
    const kept = await h.prisma.wikiSource.findMany({ where: { ownerId: owner, revision: { entryId: toUuid(op.entryId!) } }, select: { kind: true, ref: true, quoteVerified: true } });
    assert.deepEqual(kept, [{ kind: 'event', ref: row.event, quoteVerified: row.before === 'verified' }], `${what}: the verdict the check gives`);
  }

  // The op's sources: rewritten in place and in order; the tool_use id and the unmappable row as they were.
  const payload = (await h.prisma.wikiChangesetOp.findUniqueOrThrow({ where: { id: toUuid(other.opId!) }, select: { payload: true } })).payload as { sources: unknown[] };
  assert.deepEqual(payload.sources, [
    { kind: 'event', ref: secondResult, quote: 'second read: final' },
    { kind: 'tool_call', ref: withResult.toolUseId, quote: 'lease_seconds = 120' },
    { kind: 'event', ref: noResult.useEventId },
    { kind: 'tool_call', ref: noId.id, quote: 'ls -la' },
  ]);

  // The footnote: the result event, linked as a write links an event (wiki-docs.ts `recordLink`).
  const resultEvent = await h.prisma.runEvent.findUniqueOrThrow({ where: { id: withResult.resultEventId! }, select: { seq: true, createdAt: true } });
  const note = await h.prisma.wikiDocFootnote.findUniqueOrThrow({ where: { id: footnote }, select: { kind: true, ref: true, locator: true, charStart: true, charEnd: true, quote: true, verdict: true } });
  assert.deepEqual(note, {
    kind: 'event', ref: withResult.resultEventId, charStart: 10, charEnd: 29, quote: 'lease_seconds = 120', verdict: 'verified',
    locator: { sessionId: ran, seq: resultEvent.seq, at: resultEvent.createdAt.toISOString(), label: 'tool_result' },
  });
  // The kept version: its call's footnote names the tool_use event, the code footnote beside it is untouched.
  const useEvent = await h.prisma.runEvent.findUniqueOrThrow({ where: { id: noResult.useEventId }, select: { seq: true, createdAt: true } });
  const kept = await h.prisma.wikiDocSectionVersion.findUniqueOrThrow({ where: { id: version }, select: { footnotes: true } });
  assert.deepEqual(kept.footnotes, [
    codeNote,
    { ...callNote, kind: 'event', ref: noResult.useEventId, locator: { sessionId: ran, seq: useEvent.seq, at: useEvent.createdAt.toISOString(), label: 'tool_use' } },
  ]);

  // 2. Nothing reads a tool_call row by its id: a `tool_call` source that names one names no call.
  for (const call of [withResult, noResult, twice, mcpError]) {
    assert.equal(await h.service.sourceText(tx(h), reader, { kind: 'tool_call', ref: call.id! }), null, 'a tool_call row id is no tool_call source');
    assert.equal(await h.service.sourceText(tx(h), { origin: 'agent', ownerId: owner, userId: null, sessionId: ran }, { kind: 'tool_call', ref: call.id! }), null,
      'not from the calling session either');
  }
  const wikiSources = readdirSync(join(API, 'src', 'wiki')).filter((name) => name.endsWith('.ts') && !name.includes('.spec.') && name !== 'wiki-tool-call-fixture.ts');
  for (const name of wikiSources) {
    const text = readFileSync(join(API, 'src', 'wiki', name), 'utf8');
    assert.doesNotMatch(text, /\.toolCall\.|\b(FROM|JOIN)\s+"?tool_call"?(\s|$)|LEGACY_TOOL_CALL_SESSION|UUID CITATION BRANCH/u, `${name} reads no tool_call row`);
  }
});

// ── 3. a new tool_call source names one call ───────────────────────────────────────────────────

test('a submitted tool_call source is stored as its call\'s event: a tool_use id two sessions carry still names the cited call for a reader with no calling session', { skip, concurrency: 1, timeout: 600_000 }, async () => {
  const h = await boot();
  const owner = await account(h, 'cites-shared-id');
  const ws = await workspace(h, owner);
  const mine = await session(h, owner, ws);
  const theirs = await session(h, owner, ws);
  const spaceId = await space(h, owner, ws);

  // The same tool_use id in two sessions of the owner's (production's call_00_ ids after an engine restart).
  const shared = `call_00_${randomUUID().replace(/-/gu, '').slice(0, 24)}`;
  const cited = await recordToolCall(h.sql, { sessionId: mine, name: 'Bash', input: { command: 'cat VERSION' }, output: 'v1.2.3', toolUseId: shared, row: false });
  await recordToolCall(h.sql, { sessionId: theirs, name: 'Bash', input: { command: 'cat CHANGELOG' }, output: 'v9.9.9 is next', toolUseId: shared, row: false });
  const cites = await recordToolCall(h.sql, { sessionId: mine, name: 'Bash', input: { command: 'git describe' }, result: false, row: false });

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
