// The multi-key SECRET card (board docs/mocks/owner-request-multi-secret, task 35Bbfm9zCCsrnqlA8LFJH) on this checkout's
// built web against its real apiserver on PostgreSQL: the running-mode kit's stack (scripts/permission-mode-actual-stack/
// stack.sh up, same PMA_STACK_DIR) on an empty database. See README.md.
//   node scripts/owner-request-multi-secret-stack/capture.mjs <dist> <outDir>
// The owner's side is the stack's HTTP API, the page's own clicks included; the runner's side is the production services
// from dist/ (this server takes a runner's calls only over the runner link), as owner-secrets.pg.spec.ts plays it.
import { chromium } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { API, MODEL_CATALOG, S, WT, call, iso, services } from '../permission-mode-actual-stack/lib.mjs';

const dist = resolve(process.argv[2] ?? 'dist');
const out = resolve(process.argv[3] ?? 'shots');
mkdirSync(`${out}/payloads`, { recursive: true });
// The services below keep and open secrets in this process: they need the stack apiserver's own key (stack.sh secrets.env).
for (const line of readFileSync(`${S}/secrets.env`, 'utf8').split('\n')) {
  const [key, ...rest] = line.split('=');
  if (key === 'PROVIDER_SECRET_KEY' || key === 'JWT_SECRET') process.env[key] = rest.join('=');
}
const require = createRequire(`${WT}/src/apiserver/dist/main.js`);
const { toUuid, uuidToBase62 } = require('@orbit/shared');
const { OwnerSecretsService, OWNER_SECRET_CAPABILITY } = require('./owner-requests/owner-secrets.service.js');
const { OwnerRequestsService } = require('./owner-requests/owner-requests.service.js');
const { prisma, queue, api } = services();
const secrets = new OwnerSecretsService(prisma);
const requests = new OwnerRequestsService(prisma, secrets);
const log = (line) => console.log(`${iso()} ${line}`);

// ── owner, the runner HPC (declaring owner-secret/v1), its workspace ──────────────────────────────────────────────────────
const version = JSON.parse(readFileSync(`${WT}/package.json`, 'utf8')).version;
const OWNER = { email: 'owner@multi-secret-stack.test', name: 'Key Pair Owner', password: randomUUID() };
const boot = await call('POST', '/auth/bootstrap', undefined, OWNER);
const owner = boot.accessToken;
const ownerUuid = toUuid(boot.user.id);
const enroll = await call('POST', '/runners/enrollment-tokens', owner, { label: 'HPC' });
const reg = await call('POST', '/runner/register', undefined, { enrollmentToken: enroll.token, name: 'HPC', hostname: 'hpc-host', version, maxConcurrent: 4 });
const runner = { name: 'HPC', runnerId: reg.runnerId, leaseOwner: randomUUID(), runsAsRoot: false, version };
// lib.mjs's heartbeat, with the capabilities header a runner holding secrets sends (X-Orbit-Runner-Capabilities).
const beat = () => api.heartbeat(
  { id: runner.runnerId, version: runner.version, lastHeartbeatAt: null },
  { status: 'ONLINE', idleCapacity: 4, version: runner.version, runsAsRoot: false, leaseOwner: runner.leaseOwner, draining: false,
    engines: [{ engine: 'claude', installed: true, version: '2.1.325 (Claude Code)', auth: 'yes', accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }] }],
    modelCatalog: MODEL_CATALOG },
  OWNER_SECRET_CAPABILITY, 'claude', 'linux', undefined, undefined, {},
);
await beat();
const { capabilities } = await prisma.runner.findUniqueOrThrow({ where: { id: runner.runnerId }, select: { capabilities: true } });
if (!capabilities.includes(OWNER_SECRET_CAPABILITY)) throw new Error(`HPC's heartbeat left capabilities ${JSON.stringify(capabilities)}`);
const publicRunner = (await call('GET', '/runners', owner)).find((r) => r.name === 'HPC');
const ws = await call('POST', '/workspaces', owner, {
  name: 'orbit', description: 'Multi-key secret stack (no engine runs here)', runnerId: publicRunner.id,
  workDir: '/srv/hpc/orbit', enableWorktree: false, defaultMergeTarget: 'main',
});
const runnerA = { id: runner.runnerId, ownerId: ownerUuid };
// Saved secrets the keys can use, through the owner's own door, as the board draws them.
for (const label of ['r2-backup-id', 'r2-backup-secret', 'openai']) {
  await call('POST', '/account-secrets', owner, { label, value: randomBytes(24).toString('base64url') });
}

async function session(title) {
  const made = await call('POST', '/sessions', owner, { workspaceId: ws.id, title, prompt: 'Set up the nightly R2 backup.', provider: 'claude', engine: 'claude', model: 'claude-opus-5-5' });
  await beat();
  const job = await queue.claimSessionForRunner({ id: runner.runnerId });
  if (job?.sessionId !== toUuid(made.id)) throw new Error(`HPC claimed ${JSON.stringify(job?.title)}, made "${title}"`);
  return { id: made.id, uuid: job.sessionId };
}
const R2 = [{ name: 'Access key ID', envVar: 'R2_ACCESS_KEY_ID' }, { name: 'Secret access key', envVar: 'R2_SECRET_ACCESS_KEY' }];
const filePair = (s) => requests.file(ownerUuid, s.uuid, {
  kind: 'SECRET', title: 'Cloudflare R2 keys', why: 'The nightly backup uploads to R2; both keys sign each upload.', secretSpecs: R2,
});
// The values provided, each a fresh canary: none of them may appear in anything the page or the server's log shows.
const values = [];
const canary = () => { const v = `orbit-canary-${randomBytes(12).toString('hex')}`; values.push(v); return v; };
const grantsOf = (requestUuid) => prisma.ownerRequestSecret.findMany({ where: { requestId: requestUuid }, orderBy: { keyIndex: 'asc' } });
const provide = (id) => call('POST', `/owner-requests/${id}/secret`, owner, { keys: [{ name: R2[0].name, value: canary() }, { name: R2[1].name, value: canary() }] });

// ── the states the runner's side leaves ───────────────────────────────────────────────────────────────────────────────────
const failed = await session('R2 backup: a key does not reach the runner');
const failedReq = await filePair(failed);
await provide(failedReq.id);
let [g0, g1] = await grantsOf(toUuid(failedReq.id));
await secrets.fetch(runnerA, g0.id); await secrets.fetch(runnerA, g1.id);
await secrets.ack(runnerA, g0.id, 'DELIVERED', undefined, undefined).catch((e) => log(`first ack waits: ${e.getResponse?.().code}`));
await secrets.ack(runnerA, g1.id, 'FAILED', 'WRITE_FAILED', 'The runner could not hold the key.');
log(`failed: ${(await grantsOf(toUuid(failedReq.id))).map((g) => `${g.keyIndex}=${g.state}`).join(', ')}`);

const delivered = await session('R2 backup: both keys delivered');
const deliveredReq = await filePair(delivered);
await provide(deliveredReq.id);
[g0, g1] = await grantsOf(toUuid(deliveredReq.id));
await secrets.fetch(runnerA, g0.id); await secrets.fetch(runnerA, g1.id);
await secrets.ack(runnerA, g0.id, 'DELIVERED', undefined, undefined).catch((e) => log(`first ack waits: ${e.getResponse?.().code}`));
await secrets.ack(runnerA, g1.id, 'DELIVERED', undefined, undefined);
log(`delivered: ${(await grantsOf(toUuid(deliveredReq.id))).map((g) => `${g.keyIndex}=${g.state}`).join(', ')}`);

const asked = await session('R2 backup: the owner provides both keys');
const askedReq = await filePair(asked);

// ── the web, with /api passed through to the stack ────────────────────────────────────────────────────────────────────────
const upstream = new URL(API);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = createServer((req, res) => {
  if (req.url.startsWith('/api/') || req.url === '/api') {
    const proxied = httpRequest({ host: upstream.hostname, port: upstream.port, path: req.url, method: req.method,
      headers: { ...req.headers, host: upstream.host } }, (answer) => { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); });
    proxied.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(proxied);
    return;
  }
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = join(dist, path);
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const WEB = `http://127.0.0.1:${server.address().port}`;
let online = true;
const beating = setInterval(() => { if (online) beat().catch((e) => log(`heartbeat: ${e.message}`)); }, 10_000);

const browser = await chromium.launch();
const login = await browser.newContext({ baseURL: WEB });
const lp = await login.newPage();
await lp.goto('/login');
await lp.locator('input[type=email]').fill(OWNER.email);
await lp.locator('label.login-field input:not([type=email])').first().fill(OWNER.password);
await lp.locator('button.login-submit').click();
await lp.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 });
const signedIn = await login.storageState();
await login.close();

const pages = [];
async function open(s, request, { dark = false } = {}) {
  const context = await browser.newContext({ baseURL: WEB, storageState: signedIn, viewport: { width: 1180, height: 1000 },
    deviceScaleFactor: 2, locale: 'en-US', timezoneId: 'UTC', colorScheme: dark ? 'dark' : 'light' });
  const page = await context.newPage();
  const answers = [];
  page.on('response', async (response) => {
    if (!new URL(response.url()).pathname.includes('owner-requests')) return;
    try { answers.push({ method: response.request().method(), url: response.url().replace(WEB, ''), status: response.status(), sent: response.request().postData() ?? null, body: await response.json() }); } catch { /* not JSON */ }
  });
  await page.goto(`/sessions/${s.id}`);
  // The services answer UUIDs; the page names a request by its public id.
  const card = page.locator(`#owner-request-${uuidToBase62(toUuid(request.id))}`);
  await card.waitFor({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1200);
  pages.push(page);
  return { context, page, card, answers };
}
const facts = (card) => card.evaluate((el) => {
  const text = (n) => n?.textContent?.replace(/\s+/g, ' ').trim();
  return {
    inputs: el.querySelectorAll('.owner-request-key').length,
    keys: [...el.querySelectorAll('.owner-request-key-label')].map(text),
    primary: text(el.querySelector('.owner-request-actions button')),
    primaryDisabled: el.querySelector('.owner-request-actions button')?.disabled ?? null,
    alert: text(el.querySelector('.ant-alert')),
    text: text(el),
  };
});
const shots = [];
async function shoot(name, caption, card, answers, extra = {}) {
  await card.page().waitForTimeout(400);
  await card.screenshot({ path: `${out}/${name}.png` });
  const seen = await facts(card);
  shots.push({ name, caption, seen, ...extra });
  writeFileSync(`${out}/payloads/${name}.json`, JSON.stringify(answers, null, 2) + '\n');
  log(`${name}: ${JSON.stringify(seen)}`);
}

// ③ the empty card, ④ filled (key 1 typed, key 2 a saved secret), ⑤ provided while HPC is offline, ⑥ failed, ⑦ delivered.
{
  const { context, card, answers } = await open(asked, askedReq);
  await shoot('3-empty', 'One card, two keys; Provide waits for both', card, answers);
  await card.locator('.owner-request-key').nth(0).locator('input[placeholder="Paste the key"]').fill(canary());
  await shoot('4a-one-filled', 'One key filled: Provide still waits', card, answers);
  await card.locator('.owner-request-key').nth(1).locator('.owner-request-chip', { hasText: 'r2-backup-secret' }).click();
  await shoot('4b-ready', 'Key 1 typed, key 2 a saved secret: Provide 2 keys', card, answers);
  // HPC goes offline (the presence sweep's write), then the owner presses Provide on the page.
  online = false;
  await prisma.runner.update({ where: { id: runner.runnerId }, data: { status: 'OFFLINE', lastHeartbeatAt: new Date(Date.now() - 10 * 60_000) } });
  await card.locator('button', { hasText: 'Provide 2 keys' }).click();
  await card.getByText('2 keys are on their way to HPC.').waitFor({ timeout: 30_000 });
  await shoot('5-on-its-way-offline', 'Provided while HPC is offline: on their way, plural', card, answers,
    { sentByPage: answers.filter((a) => a.method === 'POST').map((a) => a.sent && JSON.parse(a.sent).keys.map((k) => ({ name: k.name, value: k.value ? '<value>' : undefined, savedSecretId: k.savedSecretId }))) });
  await context.close();
}
online = true;
await beat();
await prisma.runner.update({ where: { id: runner.runnerId }, data: { status: 'ONLINE', lastHeartbeatAt: new Date() } });
{
  const { context, page, card, answers } = await open(failed, failedReq);
  await shoot('6a-failed-removing', 'R2_SECRET_ACCESS_KEY did not reach HPC; HPC still drops the key it received', card, answers);
  // The runner confirms the key it fetched is gone (OwnerSecretsService.removed): the card takes both keys again.
  const removing = (await grantsOf(toUuid(failedReq.id))).filter((g) => g.state === 'REMOVING');
  for (const g of removing) await secrets.removed(runnerA, g.id, undefined);
  log(`failed, removal confirmed: ${(await grantsOf(toUuid(failedReq.id))).map((g) => `${g.keyIndex}=${g.state}`).join(', ')}`);
  await page.reload();
  await card.locator('.owner-request-key').first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1200);
  await shoot('6b-failed', 'R2_SECRET_ACCESS_KEY did not reach HPC: neither key delivered; both inputs back', card, answers);
  await context.close();
}
for (const dark of [false, true]) {
  const { context, card, answers } = await open(delivered, deliveredReq, { dark });
  await shoot(dark ? '7-delivered-dark' : '7-delivered', 'Delivered: one line names both env vars', card, answers);
  await context.close();
}

// ── the values: in no payload the page was answered with, no page text, no stored row's readable column, no server log ───
const leaks = [];
const look = (where, text) => { for (const v of values) if (text.includes(v)) leaks.push(where); };
for (const f of readdirSync(`${out}/payloads`)) {
  // The page's own POST carries the typed value to the server: that request body is the one place it belongs.
  const answers = JSON.parse(readFileSync(`${out}/payloads/${f}`, 'utf8')).map(({ sent: _sent, ...rest }) => rest);
  look(`payloads/${f}`, JSON.stringify(answers));
}
for (const p of pages) if (!p.isClosed()) look('page', await p.content());
look('apiserver.log', readFileSync(`${S}/logs/apiserver.log`, 'utf8'));
const rows = await prisma.$queryRaw`SELECT row_to_json(r)::text AS j FROM "owner_request" r`;
for (const { j } of rows) look('owner_request rows', j);
const shownRead = await call('GET', `/owner-requests/${deliveredReq.id}`, owner).catch(() => null);
if (shownRead) look('GET /owner-requests/:id', JSON.stringify(shownRead));
writeFileSync(`${out}/payloads/read-back-delivered.json`, JSON.stringify(shownRead, null, 2) + '\n');
writeFileSync(`${out}/shots.json`, JSON.stringify({ sha: readFileSync(`${S}/stack.env`, 'utf8').match(/PMA_SHA=(\w+)/)?.[1], values: values.length, leaks, shots }, null, 2) + '\n');
log(`values provided: ${values.length}; found in: ${leaks.length ? leaks.join(', ') : 'nothing'}`);
clearInterval(beating);
await browser.close();
server.close();
await prisma.$disconnect();
process.exit(leaks.length ? 1 : 0);
