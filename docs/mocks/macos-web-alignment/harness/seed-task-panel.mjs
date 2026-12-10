// The task-panel states no board page shows (task 358ZIbjt7KJ6egGjeboqt): a running task of the Checkout v2
// project with two runs — an older finished one and a live one, claimed and never completed — and a failed task
// with one run and its disagreeing acceptance round. Run after the board's own pages are shot (run.sh), so their
// pictures and their baseline stay as they are; only the `task-panel-*` pages of pages.mjs (TASK_PANEL_PAGES) are
// shot after it.
//
//   DATABASE_URL=… API=http://127.0.0.1:<port> OUT=<dir with seed.json> node seed-task-panel.mjs
//
// Tasks and the comment go through the owner's own HTTP doors. The runs go through the server's own services, as
// seed.mjs writes them: the claim, the inbox, /events and /turn-complete. The acceptance round and the backdating
// are the two writes past a door: nobody can run a check here, and nobody can make a day pass.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APISERVER = join(HERE, '../../../../src/apiserver');
const require = createRequire(join(APISERVER, 'package.json'));
const dist = (p) => require(join(APISERVER, 'dist', p));

const API = process.env.API;
const OUT = process.env.OUT;
const DATABASE_URL = process.env.DATABASE_URL;
if (!API || !OUT || !DATABASE_URL) throw new Error('API, OUT and DATABASE_URL are required');
const seed = JSON.parse(readFileSync(join(OUT, 'seed.json'), 'utf8'));

let token = '';
async function http(method, path, body) {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
}
token = (await http('POST', '/auth/login', { email: seed.owner.email, password: seed.owner.password })).accessToken;

const { toUuid, uuidToBase62 } = require('@orbit/shared');
const pubOf = (id) => uuidToBase62(id);
const ownerId = seed.owner.id;
const DAY = 24 * 3600_000;
const ago = (ms) => new Date(Date.now() - ms);

const { prismaClientFor } = dist('prisma/prisma-client.js');
const { QueueService } = dist('queue/queue.service.js');
const { SessionsService } = dist('sessions/sessions.service.js');
const { RunnerApiController } = dist('runner-api/runner-api.controller.js');
const db = prismaClientFor(DATABASE_URL);
const quiet = new Proxy({}, { get: () => () => undefined });
const queue = new QueueService(db, quiet);
const sessions = new SessionsService(db, queue, quiet);
const runnerApi = new RunnerApiController(
  db, queue, quiet,
  new Proxy({}, { get: () => async () => undefined }),
  { assert: async (_r, calling) => calling ?? randomUUID(), issue: async () => 'orchestration-credential' },
  { expand: async (_o, content) => content },
  undefined, undefined, undefined, undefined, undefined,
  sessions,
);

const studio = { id: seed.runners.studio };
const webWs = { id: seed.workspaces.web };

// ── sessions with transcripts, as seed.mjs writes them ───────────────────────────────────────────
let seq = 1;
const evt = (type, payload) => ({ seq: seq++, type, ts: new Date().toISOString(), payload });
async function makeSession(ws, r, { title, prompt, turns, model = 'claude-opus-5-5', taskId = null, finish = true }) {
  const created = await sessions.create(ownerId, { workspaceId: ws.id, prompt, engine: 'claude', model, title, ...(taskId ? { taskId } : {}) });
  const id = created.id;
  const job = await queue.claimSessionForRunner({ id: r.id });
  if (job?.sessionId !== id) throw new Error(`claimed ${job?.sessionId} instead of ${id}`);
  let turnIds = [];
  for (let i = 0; i < turns.length; i++) {
    turnIds.push(await runTurn(id, r, turns[i], { first: i === 0, prompt, done: finish || i < turns.length - 1 }));
  }
  return { id, turnIds };
}
async function runTurn(id, r, spec, { first = false, prompt = '', done = true, complete = 'SUCCEEDED', result = 'done' } = {}) {
  if (!first) {
    await http('POST', `/sessions/${id}/turns`, { content: spec.user, clientTurnId: randomUUID() });
    const again = await queue.claimSessionForRunner({ id: r.id });
    if (again?.sessionId !== id) throw new Error(`re-claimed ${again?.sessionId} instead of ${id}`);
  }
  const turn = await runnerApi.inbox({ id: r.id }, id, await sessionLease(id));
  if (!turn?.turnId) throw new Error(`no turn for ${id}: ${JSON.stringify(turn)?.slice(0, 400)}`);
  seq = 1 + ((await db.runEvent.aggregate({ where: { sessionId: id }, _max: { seq: true } }))._max.seq ?? 0);
  const events = [['user', { text: turn.content ?? spec.user ?? prompt }], ...spec.events];
  if (done) events.push(['turn_end', { subtype: complete === 'SUCCEEDED' ? 'success' : 'error', numTurns: 1, durationMs: 42_000 }]);
  await runnerApi.events({ id: r.id }, id, {
    events: events.map(([t, p]) => ({ ...evt(t, { ...p }), turnId: turn.turnId })),
  });
  if (done) await runnerApi.turnComplete({ id: r.id }, id, { turnId: turn.turnId, status: complete, result });
  return turn.turnId;
}
async function sessionLease(sessionId) {
  return db.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw`
      SELECT s."inbox_lease_generation" AS "generation", s."inbox_lease_owner"::text AS "owner",
             EXISTS (SELECT 1 FROM "inbox_lease_generation" g
                      WHERE g."generation" = s."inbox_lease_generation" AND g."session_id" = s.id
                        AND g."lease_owner" IS NOT DISTINCT FROM s."inbox_lease_owner" AND g."retired_at" IS NULL) AS "live"
        FROM "session" s WHERE s.id = ${sessionId}::uuid FOR UPDATE OF s`;
    if (row.generation && row.live) return row.generation;
    const generation = randomUUID();
    await tx.$executeRaw`SELECT set_config('orbit.runner_supports_opencode', '1', true), set_config('orbit.runner_supports_antigravity', '1', true), set_config('orbit.runner_supports_dsh', '1', true), set_config('orbit.runner_supports_cursor', '1', true), set_config('orbit.claim_reads_session_engine', '1', true)`;
    await tx.$executeRaw`UPDATE "session" SET "inbox_lease_generation" = ${generation}::uuid WHERE id = ${sessionId}::uuid`;
    await tx.$executeRaw`INSERT INTO "inbox_lease_generation" ("generation", "session_id", "lease_owner") VALUES (${generation}::uuid, ${sessionId}::uuid, ${row.owner}::uuid)`;
    return generation;
  });
}

// ── a running task of the Checkout v2 project, with two runs ─────────────────────────────────────
const running = await http('POST', '/tasks', {
  title: 'Retry the ledger v2 cutover',
  description: 'The read path is dual-read now; switch the writes over and watch the nightly comparison.',
  projectId: seed.pub.project,
  assigneeId: seed.pub.workspaces.web,
  acceptanceCriteria: '- Write path reads from the v2 ledger\n- The nightly comparison reports no difference',
  completionCriterion: 'EVIDENCE_JUDGMENT',
});
const runningId = toUuid(running.id);
await db.task.update({ where: { id: runningId }, data: { status: 'IN_PROGRESS', createdAt: ago(2 * DAY) } });
// Run 1, finished yesterday; Run 2, going now — the conversation `task-panel-run-card` opens beside.
const older = await makeSession(webWs, studio, {
  title: 'Dual-read the ledger v2 tables',
  prompt: 'Read balances from the v2 tables beside the v1 ones and compare.',
  taskId: runningId,
  turns: [{
    events: [
      ['assistant', { text: 'Both reads agree on every account I sampled. I will leave the dual-read on overnight.' }],
    ],
  }],
});
// Run 1 ended a day ago. Its `finished_at` releases the task's one execution claim
// (session_task_execution_claim_idx_finished_at) BEFORE Run 2's INSERT: turnComplete ends a turn,
// not the run, and the index is read from the release column.
await db.session.update({ where: { id: older.id }, data: { createdAt: ago(DAY), finishedAt: ago(23 * 3600_000) } });
await db.runEvent.updateMany({ where: { sessionId: older.id }, data: { createdAt: ago(DAY) } });
const live = await makeSession(webWs, studio, {
  title: 'Switch the write path to ledger v2',
  prompt: 'Point the write path at the v2 ledger and keep the dual-read comparison green.',
  taskId: runningId,
  finish: false,
  turns: [{
    events: [
      ['assistant', { text: 'The write path is half switched; I am running the comparison before I flip the rest.' }],
      ['tool_use', { id: 'tu-1', name: 'Bash', input: { command: 'go test ./ledger/...', description: 'Run the ledger tests' } }],
      ['tool_result', { toolUseId: 'tu-1', content: 'ok  \tpayments/ledger\t0.412s', isError: false }],
    ],
  }],
});
// Run 2 started minutes ago — the shots read "Run 2 · Dec 2 · this conversation".

// ── a failed task with one run and its disagreeing acceptance round ──────────────────────────────
const failed = await http('POST', '/tasks', {
  title: 'Add the ledger v2 smoke test',
  description: 'A smoke test that proves the v2 write path lands every record.',
  projectId: seed.pub.project,
  assigneeId: seed.pub.workspaces.web,
  acceptanceCriteria: '- The smoke test runs green in CI',
  completionCriterion: 'EXECUTABLE',
  acceptanceCommand: 'go test ./ledger/smoke',
  acceptanceExpectedExitCode: 0,
});
const failedId = toUuid(failed.id);
// The brief's turn, then the acceptance shell turn, queued by the server's own resume door exactly as
// a run's check is, and completed with exit 1 against the expected 0 — the turn-complete door writes
// the FAILED task, the FAILED session, the acceptance round and its output tail, as a real round's.
const failedRun = await makeSession(webWs, studio, {
  title: 'Smoke-test the ledger v2 write path',
  prompt: 'Write the smoke test for the v2 write path and run it.',
  taskId: failedId,
  turns: [{
    events: [
      ['assistant', { text: 'The smoke test fails: the v2 writer drops the second record of a batch.' }],
    ],
  }],
});
// A server that queues the check itself when the brief's turn completes has written it already (run
// 48219448999); an older one waits for the resume door. Either way the check is the acceptance door's shell turn.
const acceptanceTurns = () => db.conversationTurn.findMany({
  where: { sessionId: failedRun.id, kind: 'shell', clientTurnId: { startsWith: 'system:task-acceptance:v1:' } } });
let [shell] = await acceptanceTurns();
for (let i = 0; !shell && i < 10; i++) { await new Promise((r) => setTimeout(r, 300)); [shell] = await acceptanceTurns(); }
if (!shell) {
  const checkKey = `system:task-acceptance:v1:rerun:${randomUUID()}:0`;
  await sessions.resume(ownerId, failedRun.id,
    { clientTurnId: checkKey, kind: 'shell', content: 'go test ./ledger/smoke' });
  [shell] = await db.conversationTurn.findMany({ where: { sessionId: failedRun.id, clientTurnId: checkKey } });
}
if (!shell) throw new Error('the check turn was not written');
const delivered = await runnerApi.inbox({ id: studio.id }, failedRun.id, await sessionLease(failedRun.id));
if (delivered?.turnId !== shell.id) {
  const turns = await db.conversationTurn.findMany({ where: { sessionId: failedRun.id }, orderBy: { seq: 'asc' } });
  throw new Error(`inbox handed ${delivered?.turnId}; turns are ${JSON.stringify(turns.map((t) => ({ id: t.id, kind: t.kind, status: t.status, client: t.clientTurnId })))}`);
}
await runnerApi.turnComplete({ id: studio.id }, failedRun.id, {
  turnId: shell.id, status: 'SUCCEEDED', shellExitCode: 1,
  shellOutput: 'FAIL\tgithub.com/example/payments/ledger/smoke\t0.210s\n',
});
// Filed three days ago; the run ran forty minutes ago. The settle wrote FAILED itself.
await db.task.update({ where: { id: failedId }, data: { createdAt: ago(3 * DAY) } });
await db.session.update({ where: { id: failedRun.id }, data: { createdAt: ago(40 * 60_000) } });
await http('POST', `/tasks/${failed.id}/comments`, {
  body: 'The batch writer drops every record after the first — fix that before re-running the check.',
});

// ── a live watch on the running task, so Followed by has something to show ───────────────────────
await http('POST', '/watches', {
  predicateVersion: 1,
  predicate: { kind: 'ALL', over: 'ALL_TARGETS', leaf: 'TASK_DONE' },
  targets: [{ kind: 'TASK', id: running.id }],
  action: 'NOTIFY_USER',
  ttlSeconds: 7 * 24 * 3600,
}).catch((e) => console.log('watch:', e.message));

seed.pub.taskPanel = { running: running.id, failed: failed.id, runs: { older: pubOf(older.id), live: pubOf(live.id) } };
writeFileSync(join(OUT, 'seed.json'), JSON.stringify(seed, null, 2));
await db.$disconnect();
console.log('task panel seed done', seed.pub.taskPanel);
