// The iPad start-card shots' dataset (copied from docs/evidence/start-card-iphone/harness/seed.mjs, with `pw`), written into a real apiserver (stack.sh starts one).
//
//   DATABASE_URL=… API=http://127.0.0.1:<port> OUT=<dir> node seed.mjs
//
// Three unstarted projects, each with its coordinator conversation and a start request the server
// filed through its own door (`ProjectOpenItemService.requestStart`, what `project_request_start`
// calls), so the start card the iPhone draws reads only what the server built:
//
//   p7     "Runner disconnects keep their work" — 7 criteria, the board's 7-task plan (T1 and T6
//          ready, two side by side on four levels), a merge check suggested: it fits a phone and is
//          drawn whole.
//   p21    "Orbit Cloud sandboxes v1" — 10 criteria, the board's 21-task plan (T0 ready, up to four
//          side by side, eleven levels): too wide for a phone, so it is the fixed-height preview.
//   pw     "Runner fleet health checks" — 4 criteria, 9 tasks: W0 ready, then W1–W7 side by side,
//          then W8. Seven side by side (1276 pt) are wider than either iPad plan column can draw at
//          0.7: the pannable graph in the wide layout, the fixed-height preview in the regular one.
//   stale  "Spool retention follow-up" — 3 criteria, 3 tasks; the UI test adds a task while the card
//          is on screen, so the request stops standing under it.
//
// What a person could make goes through the owner's HTTP doors (projects, tasks, dependencies).
// What only a runner or an agent writes goes through the server's own services from
// `src/apiserver/dist` (the coordinator's claim and turn, the start request), or, where there is
// no door but an agent's, the table those write (the runner, a task's criterion). Adapted from
// docs/mocks/macos-web-alignment/harness/seed.mjs. Writes `$OUT/seed.json`.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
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

const OWNER = { email: 'alex@example.com', name: 'Alex Morgan', password: 'start-card-seed-password-1' };
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ago = (ms) => new Date(Date.now() - ms);

let token = '';
async function http(method, path, body) {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 800)}`);
  return text ? JSON.parse(text) : null;
}

// ── the owner ────────────────────────────────────────────────────────────────────────────────────
const boot = await http('POST', '/auth/bootstrap', OWNER);
token = boot.accessToken;
const me = await http('GET', '/users/me');
const { toUuid, uuidToBase62 } = require('@orbit/shared');
const pub = (uuid) => uuidToBase62(uuid);
const ownerId = toUuid(me.id);
console.log('owner', ownerId);

// ── the server's own services, as the pg specs build them ────────────────────────────────────────
const { prismaClientFor } = dist('prisma/prisma-client.js');
const { QueueService } = dist('queue/queue.service.js');
const { SessionsService } = dist('sessions/sessions.service.js');
const { RunnerApiController } = dist('runner-api/runner-api.controller.js');
const { ProjectOpenItemService } = dist('projects/project-open-item.service.js');
const db = prismaClientFor(DATABASE_URL);
const quiet = new Proxy({}, { get: () => () => undefined });
const queue = new QueueService(db, quiet);
const sessions = new SessionsService(db, queue, quiet);
const openItems = new ProjectOpenItemService(db, sessions);
const runnerApi = new RunnerApiController(
  db, queue, quiet,
  new Proxy({}, { get: () => async () => undefined }),
  { assert: async (_r, calling) => calling ?? randomUUID(), issue: async () => 'orchestration-credential' },
  { expand: async (_o, content) => content },
  undefined, undefined, undefined, undefined, undefined,
  sessions,
);

// ── one machine, one agent with a repository ─────────────────────────────────────────────────────
const studio = await db.runner.create({
  data: {
    ownerId, name: 'mac-studio', hostname: 'Alexs-Mac-Studio.local', labels: ['os:darwin'], status: 'ONLINE',
    maxConcurrent: 6, version: '0.1.261-beta.124', tokenHash: `seed-${randomUUID()}`,
    lastHeartbeatAt: ago(5_000), enrolledAt: ago(20 * DAY), capabilities: [], capabilitiesReportedAt: ago(5_000),
    engines: [{ engine: 'claude', installed: true, version: '2.1.340', auth: 'yes',
      accounts: [{ id: 'default', home: '/Users/alex/.claude', auth: 'yes', account: 'alex@example.com' }] }],
    modelCatalog: { claude: [{ value: 'claude-opus-5-5', label: 'Opus 5.5',
      permissionModes: ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions', 'auto'] }] },
  },
});
const ws = await db.workspace.create({
  data: { ownerId, runnerId: studio.id, name: 'orbit', workDir: '/Users/alex/code/orbit', description: 'The Orbit monorepo',
    enabled: true, position: 0, createdAt: ago(18 * DAY), model: 'claude-opus-5-5', workDirExists: true,
    workDirIsGit: true, canCreateTasks: true, canDelegate: true, repoUrl: 'https://github.com/example/orbit.git' },
});

// ── a coordinator's turn, through the claim, the inbox, /events and /turn-complete ───────────────
let seq = 1;
const evt = (type, payload) => ({ seq: seq++, type, ts: new Date().toISOString(), payload });
async function coordinatorTurn(id, text) {
  const job = await queue.claimSessionForRunner({ id: studio.id });
  if (job?.sessionId !== id) throw new Error(`claimed ${job?.sessionId} instead of ${id}`);
  const turn = await runnerApi.inbox({ id: studio.id }, id, await sessionLease(id));
  if (!turn?.turnId) throw new Error(`no turn for ${id}: ${JSON.stringify(turn)?.slice(0, 400)}`);
  seq = 1 + ((await db.runEvent.aggregate({ where: { sessionId: id }, _max: { seq: true } }))._max.seq ?? 0);
  const events = [['user', { text: turn.content ?? '' }], ['assistant', { text }],
    ['turn_end', { subtype: 'success', numTurns: 1, durationMs: 42_000 }]];
  await runnerApi.events({ id: studio.id }, id, {
    events: events.map(([t, p]) => ({ ...evt(t, { ...p }), turnId: turn.turnId })),
  });
  await runnerApi.turnComplete({ id: studio.id }, id, { turnId: turn.turnId, status: 'SUCCEEDED', result: 'done' });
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

// ── a project: criteria, its coordinator, the plan, and the start request ───────────────────────
/**
 * `levels` is the plan by level, each task `[label, title]`; `edges` names prerequisite → dependent
 * by label. Task i serves criterion i modulo the criteria, so every criterion is served.
 */
async function project({ key, title, goal, criteria, levels, edges, request }) {
  const made = await http('POST', '/projects', {
    title, goal,
    acceptanceCriteriaItems: criteria.map((text) => ({ text, verificationMethod: 'The task’s evidence, judged by the coordinator.' })),
    workspaceId: pub(ws.id),
  });
  const projectId = toUuid(made.id);
  const row = await db.project.findUnique({ where: { id: projectId }, select: { coordinatorSessionId: true } });
  const coordinator = row?.coordinatorSessionId;
  if (!coordinator) throw new Error(`${key}: the project opened no coordinator conversation`);
  await coordinatorTurn(coordinator, `I read the goal and wrote ${criteria.length} criteria. Filing the plan now.`);

  const definitions = await db.projectAcceptanceCriterionDefinition.findMany({
    where: { projectId }, orderBy: { ordinal: 'asc' }, select: { id: true },
  });
  const ids = {};
  let n = 0;
  for (const level of levels) {
    for (const [label, rest] of level) {
      const task = await http('POST', '/tasks', {
        title: `${label} · ${rest}`,
        description: `${rest}. See the project's design.`,
        projectId: made.id,
        assigneeId: pub(ws.id),
        acceptanceCriteria: 'The change is merged with a test.',
        completionCriterion: label === 'T19' || label === 'T20' ? 'OWNER_CONFIRMED' : 'EVIDENCE_JUDGMENT',
      });
      ids[label] = toUuid(task.id);
      // Which criterion the task serves: what `criterionKey` on task_create resolves to.
      await db.task.update({ where: { id: ids[label] }, data: { criterionDefinitionId: definitions[n % definitions.length].id } });
      n += 1;
    }
  }
  for (const [from, to] of edges) {
    await http('POST', `/tasks/${pub(ids[to])}/dependencies`, { dependsOnTaskId: pub(ids[from]) });
  }
  const filed = await openItems.requestStart(ownerId, projectId, coordinator, request);
  console.log(key, 'request', filed.itemId, 'findings', JSON.stringify(filed.warnings.map((w) => w.code)));
  await coordinatorTurn2(coordinator, 'The plan is filed and passed the ready check. I asked you to start it.');
  return { project: pub(projectId), session: pub(coordinator), request: pub(filed.itemId) };
}

/** A later turn of the coordinator: the owner's message first, then the runner's events. */
async function coordinatorTurn2(id, text) {
  await http('POST', `/sessions/${pub(id)}/turns`, { content: 'Is the plan ready?', clientTurnId: randomUUID() });
  await coordinatorTurn(id, text);
}

const CRIT = (n, about) => Array.from({ length: n }, (_, i) =>
  `Criterion ${i + 1}: ${about}`);

const small = await project({
  key: 'p7',
  title: 'Runner disconnects keep their work',
  goal: 'A runner that loses its link and comes back keeps every session it was running, with nothing lost or doubled.',
  criteria: CRIT(7, 'a runner that reconnects after its session was reaped keeps its spool, and the revived session stores every event exactly once.'),
  levels: [
    [['T1', "Pin today's reap-then-reconnect behaviour"], ['T6', 'Document why managed runners keep reclaim']],
    [['T2', 'Keep the spool on a revived session'], ['T3', 'Conversations survive runner silence']],
    [['T4', 'Retry on the same session'], ['T5', 'Released signal and WIP commit']],
    [['T7', "End-to-end walk: cut a real runner's link"]],
  ],
  // The board's shape: two side by side on every level, and no edge that skips one.
  edges: [['T1', 'T2'], ['T1', 'T3'], ['T6', 'T3'], ['T2', 'T4'], ['T3', 'T5'], ['T4', 'T7'], ['T5', 'T7']],
  request: {
    line: 'PROJECT_BRANCH', automatic: true, maxConcurrentTasks: 3,
    mergeCheckCommand: 'bash scripts/merge-check.sh', mergeCheckTimeoutSeconds: 5400,
    why: 'All 7 criteria have tasks, and their order is set (tests first). They land on one project branch, '
      + 'checked before main, with Automatic on so the merge into main runs once the merge check passes. '
      + 'T1 pins today’s behaviour before anything changes it; T6 is documentation and can run beside it.',
  },
});

const bigLevels = [['T0'], ['T3', 'T2', 'T1'], ['T8', 'T7', 'T9', 'T4'], ['T10', 'T6', 'T5'], ['T12', 'T11'],
  ['T15', 'T13', 'T17'], ['T14'], ['T16'], ['T18'], ['T19'], ['T20']];
const bigTitles = { T0: 'Bring the sandbox design onto the project line', T1: 'gVisor spike', T2: 'Sandbox manager skeleton',
  T3: 'Collect the operator and owner inputs', T4: 'Snapshot and restore of /work', T7: 'Isolation: per-account routes',
  T8: 'Caps, deadlines and failure rules', T9: 'Copy-out of hostile tars', T5: 'Wake keeps packages and data',
  T6: 'Session header checks', T10: 'Plan-mode create refused', T11: 'Lifecycle and sweep', T12: 'Runner sleep and switch',
  T13: 'Sandbox routes in the apiserver', T15: 'Web sandbox panel', T17: 'macOS and Windows clients', T14: 'orbit sandbox CLI',
  T16: 'bg_run in a sandbox', T18: 'Lab acceptance of all of §12', T19: 'Roll sandboxes out on .3', T20: 'Owner sign-off on sandboxes' };
const bigEdges = [];
bigLevels.forEach((level, i) => {
  if (i) level.forEach((id, n) => bigEdges.push([bigLevels[i - 1][n % bigLevels[i - 1].length], id]));
});
const big = await project({
  key: 'p21',
  title: 'Orbit Cloud sandboxes v1',
  goal: 'A session can run in a cloud sandbox that keeps its packages and data between wakes, isolated per account.',
  criteria: CRIT(10, 'a sandbox woken after 30 days still has its packages and /work, and no account can reach another’s.'),
  levels: bigLevels.map((level) => level.map((id) => [id, bigTitles[id]])),
  edges: bigEdges,
  request: {
    line: 'PROJECT_BRANCH', automatic: true, maxConcurrentTasks: 3,
    why: 'Every criterion has a task. T0 brings the design onto the project line first; the rest follow '
      + 'the build plan in the design, and the roll-out and sign-off come to you.',
  },
});

const wideMiddle = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7'];
const wideTitles = { W0: 'Pin the health check contract', W1: 'Disk pressure check', W2: 'Memory pressure check',
  W3: 'Clock skew check', W4: 'Engine login check', W5: 'Repository reachability check', W6: 'Network egress check',
  W7: 'Spool size check', W8: 'Machine page shows every check' };
const wide = await project({
  key: 'pw',
  title: 'Runner fleet health checks',
  goal: 'Every machine reports seven health checks, and the machine page says which ones fail.',
  criteria: CRIT(4, 'a machine whose disk, memory, clock, login, repository, network or spool check fails says so on its page within a minute.'),
  levels: [[['W0', wideTitles.W0]], wideMiddle.map((id) => [id, wideTitles[id]]), [['W8', wideTitles.W8]]],
  edges: [...wideMiddle.map((id) => ['W0', id]), ...wideMiddle.map((id) => [id, 'W8'])],
  request: {
    line: 'PROJECT_BRANCH', automatic: true, maxConcurrentTasks: 3,
    why: 'W0 pins the contract; the seven checks are independent of each other and run side by side; '
      + 'W8 draws them on the machine page once they all report.',
  },
});

const stale = await project({
  key: 'stale',
  title: 'Spool retention follow-up',
  goal: 'Spools of reaped sessions are kept for a week and then swept.',
  criteria: CRIT(3, 'a reaped session’s spool is kept for seven days and swept on the eighth.'),
  levels: [[['T1', 'Keep reaped spools for a week']], [['T2', 'Sweep spools older than a week']], [['T3', 'Say the retention on the machine page']]],
  edges: [['T1', 'T2'], ['T2', 'T3']],
  request: {
    line: 'PROJECT_BRANCH', automatic: true, maxConcurrentTasks: 2,
    why: 'Three small tasks in a row: keep, sweep, then say it. Each one is checked on the project branch.',
  },
});

const seed = {
  api: API,
  owner: { email: OWNER.email, password: OWNER.password, token },
  workspace: pub(ws.id),
  p7: small,
  p21: big,
  pw: wide,
  stale,
};
writeFileSync(join(OUT, 'seed.json'), JSON.stringify(seed, null, 2));
console.log(JSON.stringify(seed, null, 2));
await db.$disconnect();
