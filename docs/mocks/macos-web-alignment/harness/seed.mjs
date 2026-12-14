// The alignment board's one dataset, written into a real apiserver (stack.sh starts one).
//
//   DATABASE_URL=… API=http://127.0.0.1:<port> OUT=<dir> node seed.mjs
//
// Everything a person could make goes through the server's own HTTP doors with the owner's token
// (projects, tasks, Drive files, watches, folders). What only a runner or an agent writes goes
// through the server's own services from `src/apiserver/dist` (a session's claim, its runner
// events and turn ends — the same doors runner-api serves), or, where there is no door but an
// agent's, straight into the tables those doors write (runners, schedules, wiki entries).
// Writes `$OUT/seed.json`: the owner's credentials and the ids the shooters open.
import { createRequire } from 'node:module';
import { randomUUID, createHash } from 'node:crypto';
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

const OWNER = { email: 'alex@example.com', name: 'Alex Morgan', password: 'board-seed-password-1' };
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(Date.now() - ms);

let token = '';
async function http(method, path, body, headers = {}) {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
}

// ── the owner ────────────────────────────────────────────────────────────────────────────────────
const boot = await http('POST', '/auth/bootstrap', OWNER);
token = boot.accessToken;
const me = await http('GET', '/users/me');
const { toUuid, uuidToBase62 } = require('@orbit/shared');
const ownerId = toUuid(me.id);
console.log('owner', ownerId);

// ── the server's own services, as the pg specs build them ────────────────────────────────────────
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

// ── machines: one online Mac, one Linux build host, one offline laptop ───────────────────────────
const CATALOG = {
  claude: [
    { value: 'claude-opus-5-5', label: 'Opus 5.5', permissionModes: ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions', 'auto'] },
    { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5', permissionModes: ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions', 'auto'] },
    { value: 'claude-haiku-5-5', label: 'Haiku 5.5', permissionModes: ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions'] },
  ],
  codex: [{ value: 'gpt-5.5', label: 'GPT-5.5' }, { value: 'gpt-5.5-mini', label: 'GPT-5.5 mini' }],
};
const ENGINES = [
  { engine: 'claude', installed: true, version: '2.1.340', auth: 'yes', accounts: [{ id: 'default', home: '/Users/alex/.claude', auth: 'yes', account: 'alex@example.com' }] },
  { engine: 'codex', installed: true, version: '0.172.0', auth: 'yes', accounts: [{ id: 'default', home: '/Users/alex/.codex', auth: 'yes' }] },
];
async function runner(name, hostname, status, labels, heartbeatAgo) {
  return db.runner.create({
    data: {
      ownerId, name, hostname, labels, status, maxConcurrent: 6, version: '0.1.261-beta.124',
      tokenHash: `seed-${randomUUID()}`, lastHeartbeatAt: ago(heartbeatAgo), enrolledAt: ago(20 * DAY),
      capabilities: [], capabilitiesReportedAt: ago(heartbeatAgo),
      engines: ENGINES, modelCatalog: CATALOG,
    },
  });
}
const studio = await runner('mac-studio', 'Alexs-Mac-Studio.local', 'ONLINE', ['os:darwin'], 5_000);
const build = await runner('build-linux', 'build-01', 'ONLINE', ['os:linux'], 5_000);
const laptop = await runner('travel-laptop', 'alex-mbp.local', 'OFFLINE', ['os:darwin'], 3 * DAY);

// ── agents (workspaces) ──────────────────────────────────────────────────────────────────────────
// Each workspace's machine is attached through a WorkspaceMachine row (position 0, matching its runnerId), the
// row migration 2276's backfill writes for every workspace that has a runner: both clients count a machine as
// attached only through `workspace.machines`, and offer "Set up <machine>" for every other online runner.
async function workspace(name, r, workDir, description, position) {
  const createdAt = ago(18 * DAY);
  const ws = await db.workspace.create({
    data: { ownerId, runnerId: r.id, name, workDir, description, enabled: true, position, createdAt,
      model: 'claude-opus-5-5', workDirExists: true, workDirIsGit: true, canCreateTasks: true, canDelegate: true },
  });
  await db.workspaceMachine.create({
    data: { workspaceId: ws.id, runnerId: r.id, ownerId, position: 0, schedulingMode: 'AUTO', workDir,
      workDirExists: true, workDirIsGit: true, createdAt },
  });
  return ws;
}
const web = await workspace('storefront-web', studio, '/Users/alex/code/storefront', 'React storefront and checkout', 0);
const apiWs = await workspace('payments-api', build, '/srv/code/payments-api', 'Go payments service', 1);
const docsWs = await workspace('docs-site', laptop, '/Users/alex/code/docs', 'Product documentation', 2);

// ── a personal access token, through the owner's own Settings door ────────────────────────────────
// Settings → Access tokens (task 35D6ZFlVrYL7GsFJXx6DW): one active token confined to a workspace, so both
// clients draw every column of its row. The hint is made deterministic after issuing: the server mints a random
// token, and the last four characters are drawn, so a random hint would make every parity run read as drift.
const pat = await http('POST', '/access-tokens', {
  name: 'Release script',
  scopes: ['tasks:read', 'projects:read', 'sessions:read', 'workspaces:read', 'runners:read', 'wiki:read', 'events:read'],
  workspaceIds: [uuidToBase62(web.id)],
  expiresInDays: 90,
});
await db.personalAccessToken.update({ where: { id: toUuid(pat.id) }, data: { tokenHint: 'K3Fq' } });

// ── sessions with transcripts, through the claim, the inbox, /events and /turn-complete ─────────
let seq = 1;
const evt = (type, payload) => ({ seq: seq++, type, ts: new Date().toISOString(), payload });
async function runSession(ws, r, { title, prompt, turns, model = 'claude-opus-5-5', finish = true }) {
  const created = await sessions.create(ownerId, { workspaceId: ws.id, prompt, engine: 'claude', model, title });
  const id = created.id;
  const job = await queue.claimSessionForRunner({ id: r.id });
  if (job?.sessionId !== id) throw new Error(`claimed ${job?.sessionId} instead of ${id}`);
  for (let i = 0; i < turns.length; i++) {
    await runTurn(id, r, turns[i], { first: i === 0, prompt, done: finish || i < turns.length - 1 });
  }
  return id;
}
/** One turn of a session the runner holds: the owner's message (after the first), then the runner's events. */
async function runTurn(id, r, spec, { first = false, prompt = '', done = true } = {}) {
  if (!first) {
    await http('POST', `/sessions/${id}/turns`, { content: spec.user, clientTurnId: randomUUID() });
    // The parked session goes back to the queue with its next turn; the runner claims it again.
    const again = await queue.claimSessionForRunner({ id: r.id });
    if (again?.sessionId !== id) throw new Error(`re-claimed ${again?.sessionId} instead of ${id}`);
  }
  const turn = await runnerApi.inbox({ id: r.id }, id, await sessionLease(id));
  if (!turn?.turnId) throw new Error(`no turn for ${id}: ${JSON.stringify(turn)?.slice(0, 400)}`);
  seq = 1 + ((await db.runEvent.aggregate({ where: { sessionId: id }, _max: { seq: true } }))._max.seq ?? 0);
  // As runner-go writes a turn: the person's words, what the engine did, the turn's end.
  const events = [['user', { text: turn.content ?? spec.user ?? prompt }], ...spec.events];
  if (done) events.push(['turn_end', { subtype: 'success', numTurns: 1, durationMs: 42_000 }]);
  await runnerApi.events({ id: r.id }, id, {
    events: events.map(([t, p]) => ({ ...evt(t, { ...p }), turnId: turn.turnId })),
  });
  if (done) await runnerApi.turnComplete({ id: r.id }, id, { turnId: turn.turnId, status: 'SUCCEEDED', result: 'done' });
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

const checkout = await runSession(web, studio, {
  title: 'Fix the checkout total rounding',
  prompt: 'The cart total is off by a cent when a discount applies. Find the cause and fix it, with a test.',
  turns: [{
    events: [
      ['assistant', { text: "I'll start by finding where the cart total is computed." }],
      ['tool_use', { id: 'tu-1', name: 'Grep', input: { pattern: 'applyDiscount', path: 'src' } }],
      ['tool_result', { toolUseId: 'tu-1', content: 'src/cart/total.ts:42\nsrc/cart/total.test.ts:10', isError: false }],
      ['tool_use', { id: 'tu-2', name: 'Read', input: { file_path: 'src/cart/total.ts' } }],
      ['tool_result', { toolUseId: 'tu-2', content: 'export function applyDiscount(cents: number, pct: number) {\n  return cents * (1 - pct / 100);\n}', isError: false }],
      ['assistant', { text: 'The discount is applied to a float and never rounded, so `1999 * 0.85` leaves `1699.15` cents. I will round half-even at the end and add a test for it.' }],
      ['tool_use', { id: 'tu-3', name: 'Edit', input: { file_path: 'src/cart/total.ts', old_string: 'return cents * (1 - pct / 100);', new_string: 'return roundHalfEven(cents * (1 - pct / 100));' } }],
      ['tool_result', { toolUseId: 'tu-3', content: 'The file src/cart/total.ts has been updated.', isError: false }],
      ['tool_use', { id: 'tu-4', name: 'Bash', input: { command: 'npm test -- src/cart', description: 'Run the cart tests' } }],
      ['tool_result', { toolUseId: 'tu-4', content: ' PASS  src/cart/total.test.ts\n  ✓ rounds a discounted total half-even (3 ms)\n\nTests: 14 passed, 14 total', isError: false }],
      ['assistant', { text: '**Fixed.** `applyDiscount` now rounds half-even, so a 15% discount on $19.99 gives $16.99.\n\n- `src/cart/total.ts`: round at the end of the discount\n- `src/cart/total.test.ts`: a test for the one-cent case\n\nAll 14 cart tests pass.' }],
    ],
  }, {
    user: 'Can you also check the tax line uses the same rounding?',
    events: [
      ['assistant', { text: 'Checking the tax line now.' }],
      ['tool_use', { id: 'tu-5', name: 'Grep', input: { pattern: 'taxFor', path: 'src' } }],
      ['tool_result', { toolUseId: 'tu-5', content: 'src/cart/tax.ts:8', isError: false }],
      ['assistant', { text: 'The tax line already rounds through `roundHalfEven` (src/cart/tax.ts:8), so the two now agree. Nothing else to change.' }],
    ],
  }],
});

const migrate = await runSession(apiWs, build, {
  title: 'Migrate payouts to the v2 ledger',
  prompt: 'Plan the move of payouts onto the v2 ledger tables and start with the read path.',
  turns: [{
    events: [
      ['assistant', { text: 'I read the ledger package. Here is the plan before I change anything:' }],
      ['assistant', { text: '1. Add a `LedgerV2Reader` behind the existing interface\n2. Dual-read for a week and compare\n3. Switch writes\n4. Drop the v1 tables' }],
      ['tool_use', { id: 'tu-1', name: 'Bash', input: { command: 'go test ./ledger/...', description: 'Run the ledger tests' } }],
      ['tool_result', { toolUseId: 'tu-1', content: 'ok  \tpayments/ledger\t0.412s', isError: false }],
      ['assistant', { text: 'Step 1 is in: `LedgerV2Reader` reads balances from the v2 tables, behind a flag that is off. Shall I turn on the dual-read in staging?' }],
    ],
  }],
});

const MARKDOWN_SAMPLE = [
  '## 二、历史读数（月度中位数，T 行/日）',
  '',
  '```',
  '2024 年均 1.060  →  2025 年均 1.513 (+42.7%)  →  2026E 2.237 (+47.8%)',
  '近 13 个月:',
  '25-10 1.74  11 1.87  12 2.05',
  '26-01 2.32  02 2.04  03 2.07  04 1.95  05 2.08  06 2.00',
  '26-07 2.05  08 2.11  09 2.19  10 2.54 (截至 10-27，峰值日 10-25 = 2.715)',
  '```',
  '',
  '⚠️ 8 年序列有多次**埋点断点**（2020-05 单月 -50%、2021-08 -34%、2026-02-06 单日 -22%、2026-03-23 -11%）。因此事件量不能直接当作业务增长，这也是不能简单外推的原因。',
  '',
  '---',
  '',
  '## 三、2026 年增长拆解（关键）',
  '',
  '事件量 = 用户 × 人均事件：',
  '',
  '| 指标 | 2025-10 | 2026-10 | YoY |',
  '| --- | --- | --- | --- |',
  '| 用户代理（profile 日活） | 1.0404B | 1.1870B | **+14.1%** |',
  '| 人均事件/日 | 1,672 | 2,141 | **+28.0%** |',
  '| 合计 | 1.740T | 2.541T | **+46.1%**（与实测一致） |',
  '',
  '- 人均 +28% 主要来自**新增埋点**：`video_title_show` 一个事件约 2,100 亿行/日（占 8.3%，09-01 注册、10-04 到顶）。',
  '- **但 2026 年内人均实际持平**：1 月 2,141 → 9 月 1,856 → 10 月 2,141。',
].join('\n');

const docsSession = await runSession(docsWs, laptop, {
  title: 'Write the webhooks guide',
  prompt: 'Write a guide for receiving and verifying webhooks.',
  turns: [{
    events: [
      ['assistant', { text: 'Drafted `guides/webhooks.md`: signing secret, verifying the signature, retries and idempotency keys.' }],
      // The `markdown` page (pages.mjs EXTRA_PAGES): a fenced code block and a table with bold cells, as an owner's
      // screenshot of a real reply showed them (the Mac cut the code block after two lines and dropped the bold).
      ['assistant', { text: MARKDOWN_SAMPLE }],
    ],
  }],
});

const extraTitles = [
  ['Upgrade React Router to 7.9', web, studio],
  ['Flaky test: refunds_test.go', apiWs, build],
  ['Add Apple Pay to checkout', web, studio],
  ['Rotate the Stripe webhook secret', apiWs, build],
];
const extra = [];
for (const [title, ws, r] of extraTitles) {
  extra.push(await runSession(ws, r, {
    title, prompt: title,
    turns: [{ events: [['assistant', { text: `Done: ${title.toLowerCase()}.` }]] }],
  }));
}

console.log('sessions', { checkout, migrate, docsSession, extra });

// ── a project with tasks, through the owner's own doors ──────────────────────────────────────────
const project = await http('POST', '/projects', {
  title: 'Checkout v2',
  goal: 'Customers can pay with Apple Pay and saved cards, and the checkout total is always right to the cent.',
  instructions: '- Keep the old checkout behind a flag until v2 has run a week without a rounding report.\n- Every money change ships with a test.',
  acceptanceCriteriaItems: [
    { text: 'Apple Pay works on Safari and iOS in production.', verificationMethod: 'A real purchase on each, with its receipt.' },
    { text: 'No checkout total differs from the ledger by a cent for a week.', verificationMethod: 'The nightly ledger comparison report.' },
  ],
});
const projectId = toUuid(project.id);
const TASKS = [
  { title: 'Round discounted totals half-even', status: 'DONE' },
  { title: 'Add Apple Pay to the payment sheet', status: 'IN_PROGRESS' },
  { title: 'Save cards with the vault token', status: 'OPEN' },
  { title: 'Nightly ledger comparison report', status: 'OPEN' },
  { title: 'Remove the v1 checkout flag', status: 'OPEN' },
];
const taskIds = [];
for (const t of TASKS) {
  const made = await http('POST', '/tasks', {
    title: t.title,
    description: `${t.title}. See the project instructions.`,
    projectId: project.id,
    assigneeId: web.id,
    acceptanceCriteria: 'The change is merged with a test.',
    completionCriterion: 'EVIDENCE_JUDGMENT',
  });
  taskIds.push(toUuid(made.id));
}
// What runs is a run's to say, not a person's (DONE is refused at every door but its criterion's).
await db.task.update({ where: { id: taskIds[1] }, data: { status: 'IN_PROGRESS' } });
const looseTasks = [];
for (const title of ['Renew the TLS certificate for status.example.com', 'Write the Q1 incident review', 'Bump Go to 1.26 in payments-api', 'Archive the 2025 order exports', 'Add a staging smoke test for refunds', 'Document the webhook retry policy']) {
  looseTasks.push(toUuid((await http('POST', '/tasks', { title, description: title, assigneeId: apiWs.id, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0 })).id));
}
// Labels, so the Tasks page has batches to show (its Tasks | Batches switch and the Batches view); the label an
// agent gives the tasks it files together.
const looseLabels = ['ops', 'docs', 'payments', 'ops', 'payments', 'docs'];
for (const [i, id] of looseTasks.entries()) await db.task.update({ where: { id }, data: { labels: [looseLabels[i]] } });

// Three task runs sent to a subscription behind pace, so Settings → Model routing counts some on both clients. Only the
// dispatcher writes a Route Decision; these name no session, and a task no page opens, so nothing else draws them.
for (let i = 0; i < 3; i++) {
  await db.taskRouteDecision.create({
    data: { ownerId, taskId: looseTasks[0], requestToken: randomUUID(), applied: true, policyVersion: 9, level: 'M',
      provider: 'codex', baseline: {}, features: { quotaPace: {} }, reasons: [], createdAt: ago((i + 1) * DAY) },
  });
}

// ── the checkout session's last turn: the cards a run leaves (a question it asked, a task it filed,
// the plan it kept, and links to Orbit objects, which both clients draw as cards) ───────────────
const pubTask = (i) => uuidToBase62(taskIds[i]);
await runTurn(checkout, studio, {
  user: 'Good. File the Apple Pay work under Checkout v2 and tell me what is next.',
  events: [
    ['tool_use', { id: 'tu-q1', name: 'AskUserQuestion', input: { questions: [{
      question: 'Which payment sheet should Apple Pay go into first?', header: 'Sheet', multiSelect: false,
      options: [{ label: 'Checkout page', description: 'The full checkout, desktop and mobile' }, { label: 'Express buy', description: 'The one-tap button on product pages' }],
    }] } }],
    ['tool_result', { toolUseId: 'tu-q1', content: 'User has answered your questions: "Which payment sheet should Apple Pay go into first?"="Checkout page". You can now continue with the user\'s answers in mind.', isError: false }],
    ['tool_use', { id: 'tu-t1', name: 'mcp__orbit__task_create', input: { title: 'Add Apple Pay to the payment sheet', description: 'Apple Pay on the checkout page first, through the payments API session endpoint.', projectId: uuidToBase62(projectId) } }],
    ['tool_result', { toolUseId: 'tu-t1', content: JSON.stringify({ receiptVersion: 1, ok: true, outcome: 'written', operation: 'task_create', entityType: 'task', id: pubTask(1), link: `orbit-task:${pubTask(1)}` }), isError: false }],
    ['tool_use', { id: 'tu-p1', name: 'TodoWrite', input: { todos: [
      { content: 'Round discounted totals half-even', status: 'completed', activeForm: 'Rounding totals' },
      { content: 'Apple Pay on the checkout page', status: 'in_progress', activeForm: 'Adding Apple Pay' },
      { content: 'Saved cards with the vault token', status: 'pending', activeForm: 'Saving cards' },
    ] } }],
    ['tool_result', { toolUseId: 'tu-p1', content: 'Todos have been modified successfully.', isError: false }],
    ['assistant', { text: `Filed [Add Apple Pay to the payment sheet](orbit-task:${pubTask(1)}) under [Checkout v2](orbit-project:${uuidToBase62(projectId)}). Next after it is [Save cards with the vault token](orbit-task:${pubTask(2)}).` }],
  ],
});

// ── wiki: a space bound to the storefront agent, three topics, a handful of entries ──────────────
const space = await http('POST', '/wiki/spaces', { title: 'Storefront', slug: 'storefront' });
const spaceId = toUuid(space.id);
await db.wikiSpaceWorkspace.create({ data: { spaceId, ownerId, workspaceId: web.id } }).catch(() => undefined);
const topics = {};
for (const [slug, title, description] of [
  ['checkout', 'Checkout', 'Cart totals, discounts, tax and payment.'],
  ['payments', 'Payments', 'Card vaulting, Apple Pay and the payments API.'],
  ['build', 'Build and release', 'CI, preview deploys and release trains.'],
]) {
  topics[slug] = (await db.wikiTopic.create({ data: { spaceId, ownerId, slug, title, description } })).id;
}
const ENTRIES = [
  ['pitfall', 'checkout', 'Discounts must round half-even', 'Rounding a discounted total any other way drifts a cent from the ledger.', { trigger: 'Editing src/cart/total.ts', remedy: 'Round once, at the end, with roundHalfEven.' }],
  ['convention', 'checkout', 'Money is integer cents', 'Every amount in the storefront is an integer number of cents; never a float.', { rule: 'Store and pass cents as integers.' }],
  ['decision', 'payments', 'Apple Pay through the payments API, not the browser SDK', 'One integration for web and iOS; the API holds the merchant certificate.', { decision: 'Use the payments API session endpoint.', rationale: 'One certificate, one place to rotate it.' }],
  ['recipe', 'build', 'Preview deploy of a branch', 'Push the branch and add the preview label; the deploy link appears on the PR.', { steps: ['Push the branch', 'Add the preview label', 'Open the link on the PR'] }],
  ['concept', 'payments', 'Vault token', 'An opaque reference to a saved card, valid only for this merchant.', { definition: 'The id the vault returns for a saved card.' }],
];
for (const [kind, topic, title, summary, fields] of ENTRIES) {
  const entry = await db.wikiEntry.create({
    data: { ownerId, spaceId, kind, status: 'active', trust: 'confirmed', currentRevision: 1, title, summary, fields, topics: [topic], anchors: [], recordedAt: ago(5 * DAY) },
  });
  await db.wikiEntryRevision.create({
    data: { entryId: entry.id, ownerId, revision: 1, title, summary, fields, topics: [topic], aliases: [], anchors: [], contentSha256: createHash('sha256').update(title).digest('hex'), authorKind: 'system' },
  });
}

// ── Drive: two folders and a few files, through the resumable upload ─────────────────────────────
async function upload(name, text, parentId) {
  const bytes = new TextEncoder().encode(text);
  const open = await http('POST', '/drive/uploads', { name, size: bytes.length, ...(parentId ? { parentId } : {}) });
  await http('PUT', `/drive/uploads/${open.id}/chunks/0`, bytes, {
    'content-type': 'application/octet-stream',
    'x-orbit-chunk-sha256': createHash('sha256').update(bytes).digest('hex'),
  });
  return http('POST', `/drive/uploads/${open.id}/complete`);
}
const designs = await http('POST', '/drive/folders', { name: 'Designs' });
const reports = await http('POST', '/drive/folders', { name: 'Reports' });
await upload('checkout-v2-spec.md', '# Checkout v2\n\nApple Pay, saved cards, exact totals.\n', designs.id);
await upload('payment-sheet.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#4f46e5"/></svg>', designs.id);
await upload('ledger-diff-2026-11-30.csv', 'order,total,ledger,diff\n1001,1699,1699,0\n1002,2450,2450,0\n', reports.id);
await upload('release-notes.md', '# Release notes\n\n- Exact discounted totals\n', null);
await upload('roadmap.txt', 'Q1: checkout v2\nQ2: subscriptions\n', null);

// ── following: two watches over sessions ─────────────────────────────────────────────────────────
const pubOf = (id) => uuidToBase62(id);
const watches = [];
for (const [leaf, kind, target] of [
  ['SESSION_LIFECYCLE_TERMINAL', 'SESSION', migrate],          // stays active: the session is still open
  ['TASK_DONE', 'TASK', taskIds[1]],                           // stays active: Apple Pay is running
  ['TASK_TERMINAL', 'TASK', taskIds[3]],                       // stays active
  ['SESSION_TURN_SETTLED', 'SESSION', extra[1]],               // already true: fires at once, into the history
]) {
  watches.push(await http('POST', '/watches', {
    predicateVersion: 2,
    predicate: { kind: 'ALL', over: 'ALL_TARGETS', leaf },
    targets: [{ kind, id: pubOf(target) }],
    action: 'NOTIFY_USER',
    ttlSeconds: 7 * 24 * 3600,
  }).catch((e) => { console.log('watch:', e.message); return null; }));
}

// ── scheduled: three schedules, as a session's schedule_create writes them ───────────────────────
const SCHEDULES = [
  ['Nightly ledger comparison', 'Compare yesterday\'s checkout totals with the ledger and report any difference.', { kind: 'DAILY', time: '02:00' }, web, 'ACTIVE'],
  ['Weekly dependency updates', 'Open one PR with this week\'s safe dependency updates.', { kind: 'WEEKLY', time: '09:00', weekdays: ['MON'] }, apiWs, 'ACTIVE'],
  ['Docs link check', 'Check every link in the docs site and fix the broken ones.', { kind: 'DAILY', time: '06:30' }, docsWs, 'PAUSED'],
];
// ── Settings: shared links and a saved secret (task 357IEEfGVGpReQ3DaE6ob) ──────────────────────────
// Through the owner's own doors, as Share and Add secret make them: two live links (a session, the project) and one
// the owner turned off, then a saved secret. A secret's value is never read back by any route.
const shareOf = async (path, include) => http('PUT', `/${path}/share`, include ? { include } : {})
  .catch((e) => { console.log('share:', e.message); return null; });
await shareOf(`sessions/${pubOf(checkout)}`, { toolOutput: true });
await shareOf(`projects/${project.id}`, { taskPages: true });
const ended = await shareOf(`sessions/${pubOf(docsSession)}`);
if (ended) await http('DELETE', `/sessions/${pubOf(docsSession)}/share`).catch((e) => console.log('unshare:', e.message));
await http('POST', '/account-secrets', { label: 'Stripe test key', value: `sk_test_${randomUUID()}` })
  .catch((e) => console.log('saved secret:', e.message));

const schedules = [];
for (const [title, prompt, rule, ws, state] of SCHEDULES) {
  const s = await db.schedule.create({
    data: {
      ownerId, workspaceId: ws.id, intent: prompt, title, prompt, rule, timezone: 'UTC', startAt: ago(10 * DAY),
      accessLevel: 'OPEN_PR', envelopeWorkspaceId: ws.id, envelopeAccessLevel: 'OPEN_PR', envelopeRunsPerWeek: 7,
      state, nextDueAt: state === 'ACTIVE' ? new Date(Date.now() + 9 * HOUR) : null, readBack: `${title}: ${prompt}`,
    },
  }).catch((e) => { console.log('schedule:', e.message.split('\n').slice(-3).join(' ')); return null; });
  if (s) schedules.push(s.id);
}

// ── a full runner (SEED_RUNNER_FULL=1, the `waiting` page): mac-studio runs one turn at a limit of 1, and five
// storefront-web sessions wait behind it, so the list head reads `5 waiting`. Last, so no claim above meets the limit.
let runnerFull = null;
if (process.env.SEED_RUNNER_FULL === '1') {
  const running = await runSession(web, studio, {
    title: 'Refactor the cart reducer', prompt: 'Split the cart reducer by action type.', finish: false,
    turns: [{ events: [['assistant', { text: 'Reading the reducer first.' }]] }],
  });
  await db.runner.update({ where: { id: studio.id }, data: { maxConcurrent: 1 } });
  const held = [];
  for (const title of ['Add a gift-card field', 'Lazy-load product images', 'Cache the shipping quote',
    'Fix the coupon banner on mobile', 'Translate the checkout errors']) {
    const created = await sessions.create(ownerId, { workspaceId: web.id, prompt: title, engine: 'claude', model: 'claude-opus-5-5', title });
    held.push(created.id);
  }
  runnerFull = { running, held };
  console.log('runner full', runnerFull);
}

// ── a big Completed list (SEED_BIG_COMPLETED=1, the `big-completed` page): folder "Orbit iOS" in storefront-web
// and 11,000 completed sessions, 24 of them filed in it. Past ~10,922 the flat Completed read once failed with
// Prisma P2029 (the move-request read named every id three times), and the Mac's Completed folder read empty.
let bigCompleted = null;
if (process.env.SEED_BIG_COMPLETED === '1') {
  const folder = await http('POST', '/session-folders', { workspaceId: pubOf(web.id), name: 'Orbit iOS' });
  const folderId = (await db.sessionFolder.findFirst({ where: { ownerId, name: 'Orbit iOS' } })).id;
  const total = Number(process.env.SEED_BIG_COMPLETED_COUNT || 11000);
  await db.$transaction([
    db.$executeRawUnsafe(`CREATE TEMP TABLE big_tpl ON COMMIT DROP AS SELECT * FROM session WHERE id = '${checkout}'::uuid`),
    db.$executeRawUnsafe(`CREATE TEMP TABLE big_rows ON COMMIT DROP AS SELECT big_tpl.*, g AS big_n FROM big_tpl, generate_series(1, ${total}) g`),
    db.$executeRawUnsafe(`UPDATE big_rows SET id = gen_random_uuid(), workspace_id = $1::uuid,
        title = CASE WHEN big_n <= 24 THEN 'iOS fix ' || big_n ELSE 'Older completed session ' || big_n END,
        folder_id = CASE WHEN big_n <= 24 THEN $2::uuid ELSE NULL END,
        completed_at = now() - make_interval(mins => big_n), archived_at = now() - make_interval(mins => big_n),
        deleted_at = NULL, pinned_at = NULL, share_token = NULL, client_request_id = NULL, task_id = NULL,
        parent_session_id = NULL, listed_at = now() - make_interval(mins => big_n)`, web.id, folderId),
    db.$executeRawUnsafe(`ALTER TABLE big_rows DROP COLUMN big_n`),
    db.$executeRawUnsafe(`INSERT INTO session SELECT * FROM big_rows`),
  ]);
  bigCompleted = { folder: folderId, total, filed: 24 };
  console.log('big completed', bigCompleted, folder?.id ?? '');
}

const pub = {
  bigCompletedFolder: bigCompleted ? pubOf(bigCompleted.folder) : null,
  sessions: { checkout: pubOf(checkout), migrate: pubOf(migrate), docs: pubOf(docsSession) },
  project: pubOf(projectId),
  workspaces: { web: pubOf(web.id), api: pubOf(apiWs.id), docs: pubOf(docsWs.id) },
  runners: { studio: pubOf(studio.id), build: pubOf(build.id), laptop: pubOf(laptop.id) },
  tasks: taskIds.map(pubOf),
  // The loose task the Tasks page opens (`tasks-open`): the list's first row.
  loose: { open: pubOf(looseTasks[5]) },
};
writeFileSync(join(OUT, 'seed.json'), JSON.stringify({
  owner: { ...OWNER, id: ownerId },
  runners: { studio: studio.id, build: build.id, laptop: laptop.id },
  workspaces: { web: web.id, api: apiWs.id, docs: docsWs.id },
  sessions: { checkout, migrate, docs: docsSession, extra },
  project: projectId,
  tasks: taskIds,
  looseTasks,
  wiki: { space: spaceId, slug: 'storefront', topics },
  schedules,
  watches: watches.filter(Boolean).map((w) => w.id),
  runnerFull,
  pub,
}, null, 2));
await db.$disconnect();
console.log('seed done');
