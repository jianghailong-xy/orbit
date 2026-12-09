// Live trials of the Mode capsule and the mode-change lines on an open page at 1440x900, no reload (task 35BZH8GUDSWqhzFScvKQF):
// this checkout's built web against the stack's real apiserver (stack.sh, seed.mjs), with the runner's side played through the
// production controller and a production RealtimeService (lib.mjs services({ live: true })), so every batch reaches the page as
// the apiserver's own live events: the conversation's stream and the control plane's session.updated.
//   node scripts/permission-mode-actual-stack/live-trials.mjs <dist> <outDir> [trials=3]
// Owner picks: a fresh Opus 5.5 session in Auto, answered; the owner picks Default, then Auto, from the capsule. The runner takes
// each setconfig, Claude's status frame lands as its report (ENGINE_REPORT) and the acknowledgement makes it the pick (OWNER_PICK).
// Every state the page draws is recorded (a MutationObserver, and a 100 ms timer). Passes when no mode line other than exactly
// "Mode set to Default by you, on the web" / "Mode set to Auto by you, on the web" is ever drawn, and the capsule never a gap.
// Lasting gap: a fresh session in Auto whose Claude settles in Default (a folder with disableAutoMode): its report, then the
// runner's refused correction. Passes when the capsule turns "Default" with the amber dot within 5 s of the report, before any
// read of the session that follows it.
import { chromium } from '@playwright/test';
import { createServer, request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, resolve } from 'node:path';
import { API, WT, agentToolsReport, call, heartbeat, iso, readState, services, sessionLease, sleep, until } from './lib.mjs';

const dist = resolve(process.argv[2] ?? 'dist');
const out = resolve(process.argv[3] ?? 'live-trials');
const TRIALS = Number(process.argv[4] ?? 3);
mkdirSync(out, { recursive: true });
const { toUuid } = createRequire(`${WT}/src/apiserver/dist/main.js`)('@orbit/shared');
const state = readState();
const { prisma, queue, api } = services({ live: true });
const { accessToken: owner } = await call('POST', '/auth/login', undefined, { email: state.owner.email, password: state.owner.password });
const log = (line) => console.log(`${iso()} ${line}`);
const REFUSAL = 'Cannot set permission mode to auto: auto mode disabled by settings';

// ── the web, with /api passed through to the stack (as capture.mjs) ───────────────────────────────────────────────────────────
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
// A runner of the trials' own, with room for every session they open (the seed's runners hold its sessions).
const randomId = () => crypto.randomUUID();
const enroll = await call('POST', '/runners/enrollment-tokens', owner, { label: 'trials-gpu' });
const version = JSON.parse(readFileSync(`${WT}/package.json`, 'utf8')).version;
const reg = await call('POST', '/runner/register', undefined, { enrollmentToken: enroll.token, name: `trials-gpu-${Date.now()}`, hostname: 'trials-gpu-host', version, maxConcurrent: 16 });
const runner = { runnerId: reg.runnerId, runnerToken: reg.runnerToken, leaseOwner: randomId(), runsAsRoot: false, version };
await heartbeat(api, runner);
const runnerRow = (await call('GET', '/runners', owner)).find((row) => toUuid(row.id) === reg.runnerId || row.id === reg.runnerId);
const workspace = await call('POST', '/workspaces', owner, {
  name: `walk-disableauto-${Date.now()}`, description: 'Live trials (no engine runs here)', runnerId: runnerRow.id,
  workDir: '/srv/trials-gpu/orbit', enableWorktree: false, defaultMergeTarget: 'main',
});
const beat = () => heartbeat(api, runner).catch((e) => log(`heartbeat: ${e.message}`));
await beat();
const beating = setInterval(beat, 10_000);

// ── the runner's side (seed.mjs) ──────────────────────────────────────────────────────────────────────────────────────────
async function fetchTurn(s, kind) {
  return until(`a${kind ? ` ${kind}` : ''} turn`, async () => {
    try {
      const turn = await api.inbox({ id: s.runnerId }, s.uuid, await sessionLease(prisma, s.uuid));
      return turn?.turnId && (!kind || turn.kind === kind) ? turn : null;
    } catch (error) {
      if (error?.code === 'P2028') return null;
      throw error;
    }
  }, { everyMs: 100 });
}
const events = (s, ...items) => api.events({ id: s.runnerId }, s.uuid, {
  events: items.map(([type, payload, turnId]) => ({ seq: ++s.seq, type, ts: iso(), ...(turnId ? { turnId } : {}), payload })),
});
const report = (s, mode, turnId) => events(s, ['system', { subtype: 'agent_tools', agentTools: agentToolsReport(mode) }, turnId]);

async function newSession(title, prompt) {
  const created = await call('POST', '/sessions', owner, {
    workspaceId: workspace.id, title, prompt, provider: 'claude', engine: 'claude', model: 'claude-opus-5-5', permissionMode: 'auto',
  });
  await beat();
  const job = await queue.claimSessionForRunner({ id: runner.runnerId });
  if (job?.sessionId !== toUuid(created.id)) throw new Error(`claimed ${job?.sessionId}, made ${created.id}`);
  const s = { id: created.id, uuid: job.sessionId, runnerId: runner.runnerId, seq: 0 };
  s.turnId = (await fetchTurn(s)).turnId;
  log(`${title}: ${s.id} claimed in ${job.agent.permissionMode}`);
  return s;
}

// ── the page ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch();
const login = await browser.newContext({ baseURL: WEB });
const lp = await login.newPage();
await lp.goto('/login');
await lp.locator('input[type=email]').fill(state.owner.email);
await lp.locator('label.login-field input:not([type=email])').first().fill(state.owner.password);
await lp.locator('button.login-submit').click();
await lp.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 });
const signedIn = await login.storageState();
await login.close();

/** Every distinct state the page draws, stamped with the page's clock (this host's): capsule words, gap, dot, lines. */
function record() {
  const w = window;
  w.__drawn = [];
  const look = () => {
    const cap = document.querySelector('.composer-toolbar [data-mode-gap]');
    const now = {
      capsule: (cap?.closest('.orbit-choice-value')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      gap: cap?.dataset.modeGap ?? null,
      dot: !!cap?.querySelector('.composer-mode-dot'),
      lines: [...document.querySelectorAll('.chat-mode-line')].map(
        (el) => `${el.querySelector('.chat-mode-line-text')?.textContent ?? ''}${el.classList.contains('is-gap') ? ' (amber)' : ''}`),
    };
    const last = w.__drawn.at(-1);
    if (!last || JSON.stringify({ ...last, t: 0 }) !== JSON.stringify({ ...now, t: 0 })) w.__drawn.push({ t: Date.now(), ...now });
  };
  look();
  new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  w.__samples = 0;
  setInterval(() => { w.__samples += 1; look(); }, 100);
}

async function open(s) {
  const context = await browser.newContext({ baseURL: WEB, storageState: signedIn, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'en-US', timezoneId: 'UTC' });
  const page = await context.newPage();
  // Every read of this session's detail, by when its answer came back.
  const reads = [];
  page.on('requestfinished', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === `/api/sessions/${s.id}`) reads.push(Date.now());
  });
  await page.goto(`/sessions/${s.id}`);
  await page.locator('.composer-toolbar [data-mode-gap]').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await page.evaluate(record);
  return { context, page, reads };
}

async function pick(page, label) {
  await page.locator('.composer-toolbar [role="combobox"]:has([data-mode-gap])').click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

const results = { web: dist, api: API, startedAt: iso(), ownerPicks: [], lastingGap: [] };
const OWNER_LINES = ['Mode set to Default by you, on the web', 'Mode set to Auto by you, on the web'];

for (let trial = 1; trial <= TRIALS; trial += 1) {
  // ── owner picks ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const s = await newSession(`Owner picks ${trial}`, 'Say hello.');
  await events(s, ['user', { text: 'Say hello.' }, s.turnId], ['system', { subtype: 'agent_tools', agentTools: agentToolsReport('auto') }, s.turnId]);
  await events(s, ['assistant', { text: 'Hello.' }, s.turnId], ['turn_end', {}, s.turnId]);
  await api.turnComplete({ id: s.runnerId }, s.uuid, { turnId: s.turnId, status: 'SUCCEEDED', result: 'Hello.' });
  const { context, page } = await open(s);
  const clicks = [];
  for (const [label, mode] of [['Default', 'default'], ['Auto', 'auto']]) {
    clicks.push({ label, at: Date.now() });
    await pick(page, label);
    // The runner takes the setconfig; Claude's status frame lands first, then the acknowledgement.
    const turn = await fetchTurn(s, 'setconfig');
    await sleep(300);
    await report(s, mode);
    await sleep(250);
    await api.turnComplete({ id: s.runnerId }, s.uuid, {
      turnId: turn.turnId, status: 'SUCCEEDED', subtype: 'setconfig', result: `applied to the running engine: permission mode "${mode}"`,
    });
    await page.waitForTimeout(8000);
  }
  const drawn = await page.evaluate(() => window.__drawn);
  const samples = await page.evaluate(() => window.__samples);
  const seen = [...new Set(drawn.flatMap((d) => d.lines))];
  const wrong = seen.filter((line) => !OWNER_LINES.includes(line));
  const gaps = drawn.filter((d) => d.gap !== 'none');
  const final = drawn.at(-1);
  const pass = wrong.length === 0 && gaps.length === 0 && JSON.stringify(final.lines) === JSON.stringify(OWNER_LINES) && final.capsule === 'Auto';
  results.ownerPicks.push({ trial, session: s.id, clicks, samples, linesSeen: seen, wrongLines: wrong, gapStates: gaps, final, drawn, pass });
  log(`owner picks ${trial}: ${pass ? 'PASS' : 'FAIL'} lines seen ${JSON.stringify(seen)}; gap states ${gaps.length}; ${samples} samples`);
  await context.close();

  // ── lasting gap ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const g = await newSession(`Lasting gap ${trial}`, 'Say hello.');
  await events(g, ['user', { text: 'Say hello.' }, g.turnId]);
  const gp = await open(g);
  const reportAt = Date.now();
  await report(g, 'default', g.turnId);
  await sleep(250);
  const refusalAt = Date.now();
  await events(g, ['system', { subtype: 'permission_mode_correction_failed', mode: 'default', requested: 'auto', reason: REFUSAL }, g.turnId]);
  await gp.page.waitForTimeout(8000);
  const gDrawn = await gp.page.evaluate(() => window.__drawn);
  const turned = gDrawn.find((d) => d.t >= reportAt && d.capsule === 'Default' && d.gap === 'lasting' && d.dot);
  const firstReadAfter = gp.reads.find((t) => t >= reportAt) ?? null;
  const ms = turned ? turned.t - reportAt : null;
  const beforeRead = !!turned && (firstReadAfter === null || turned.t <= firstReadAfter);
  const refusalLine = `Claude stays in Default — the runner couldn’t switch it to Auto: ${REFUSAL} (amber)`;
  const gPass = ms !== null && ms <= 5000 && beforeRead && gDrawn.at(-1).lines.includes(refusalLine);
  results.lastingGap.push({
    trial, session: g.id, reportAt, refusalAt, turnedAt: turned?.t ?? null, reportToCapsuleMs: ms, readsAfterReport: gp.reads.filter((t) => t >= reportAt),
    turnedBeforeAnyRead: beforeRead, final: gDrawn.at(-1), drawn: gDrawn, pass: gPass,
  });
  log(`lasting gap ${trial}: ${gPass ? 'PASS' : 'FAIL'} report → capsule ${ms} ms; first read after the report ${firstReadAfter === null ? 'none' : `${firstReadAfter - reportAt} ms`}`);
  await gp.context.close();
}

results.pass = results.ownerPicks.every((t) => t.pass) && results.lastingGap.every((t) => t.pass);
writeFileSync(`${out}/live-trials.json`, JSON.stringify(results, null, 2) + '\n');
log(`${results.pass ? 'ALL PASS' : 'FAILED'}: ${results.ownerPicks.filter((t) => t.pass).length}/${TRIALS} owner-pick trials, ${results.lastingGap.filter((t) => t.pass).length}/${TRIALS} lasting-gap trials → ${out}/live-trials.json`);
clearInterval(beating);
await browser.close();
server.close();
await prisma.$disconnect();
process.exit(results.pass ? 0 : 1);
