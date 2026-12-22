// Web shots for the macOS sandbox board: the real web build with prototype.patch applied, fed the Windows capture
// (src/web/src/test/sandboxWindowsPayloads.json) with its rows turned into macOS ones, since no server writes MACOS yet.
//   node web.mjs <prototype tree> <dist> <outDir>      (the tree holds node_modules, src/shared/dist and the fixtures)
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [tree, dist, out] = process.argv.slice(2).map((p) => resolve(p));
const { chromium } = await import(pathToFileURL(join(tree, 'node_modules/@playwright/test/index.mjs')));
const { FIXTURE_IDS, PATHS, installFixtures } = await import(pathToFileURL(join(tree, 'src/web/ui-migration/fixtures.mjs')));
mkdirSync(out, { recursive: true });
const raw = JSON.parse(readFileSync(join(tree, 'src/web/src/test/sandboxWindowsPayloads.json'), 'utf8'));

export const LOCKED = 'The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again.';
const NAMES = {
  'Reproduce the installer crash on Windows 11': 'Reproduce the launchd restart loop on macOS 26',
  'Run the runner-go tests on Windows': 'Build OrbitKit on macOS 26',
  'Check the Edge WebView2 login page': 'Check the Safari login page',
  'Build the installer on Windows': 'Run the runner-go tests on macOS',
};
const SIZE = { cpuMillis: 4000, memoryMiB: 6144 };
const mac = (row) => ({
  ...row, ...SIZE, kind: 'MACOS', profile: 'macos26-dev', purpose: NAMES[row.purpose] ?? row.purpose,
  imageRef: 'registry.example/macos26', runsForSessionId: FIXTURE_IDS.session, runsForSessionPublicId: FIXTURE_IDS.session,
  // Twice the cores of the Windows capture, so twice its core-hours.
  ...(typeof row.coreHours === 'number' ? { coreHours: row.coreHours * 2 } : {}),
});
const swapId = (row, id) => ({ ...row, id, publicId: id });
const twice = (value) => JSON.parse(JSON.stringify(value), (key, v) => (key === 'coreHours' ? v * 2 : v));
/** One discarded row with no recorded reason ("Stopped · Files deleted"), after the capture's two with one. */
const noReason = (rows) => {
  const last = rows.findLast((row) => row.state === 'PURGED');
  if (!last) return rows;
  const earlier = (iso) => new Date(Date.parse(iso) - 3600_000).toISOString();
  return [...rows, { ...swapId(last, '2ggqNQJ1i0bEDxwvU4Qwya'), purpose: 'Try the pkg postinstall script', stopReason: null,
    createdAt: earlier(last.createdAt), purgedAt: earlier(last.purgedAt), ...(typeof last.coreHours === 'number' ? { coreHours: 1 } : {}) }];
};
/** The queued row's restore was refused because the Mac's console was locked. */
const failed = (rows) => rows.filter((row) => row.state !== 'PURGED' || row.stopReason === 'OWNER').map((row) => (row.state === 'QUEUED'
  ? { ...row, state: 'FAILED', failure: `CONSOLE_LOCKED: ${LOCKED}`, queuePosition: null, queuedAt: null } : row));
const scene = (name, edit) => {
  const s = raw[name];
  const items = (rows) => edit(rows.map(mac));
  const all = items(s.all.items);
  const active = items(s.active.items).filter((row) => !['PURGED', 'FAILED'].includes(row.state));
  return { asOf: Date.parse(s.usage.asOf), session: items(s.session), active: { ...s.active, items: active }, all: { ...s.all, items: all, total: all.length }, usage: twice(s.usage) };
};
const DATA = { running: scene('runningAndQueued', noReason), resetting: scene('resettingAndStopping', (r) => r), locked: scene('runningAndQueued', failed) };

const SCENES = [
  { name: 'panel-running', data: 'running', page: 'panel' },
  { name: 'panel-resetting', data: 'resetting', page: 'panel' },
  { name: 'panel-stop', data: 'running', page: 'panel', act: 'stop' },
  { name: 'panel-locked', data: 'locked', page: 'panel' },
  { name: 'create-refused', data: 'locked', page: 'chat' },
  { name: 'settings-running', data: 'running', page: 'settings' },
  { name: 'settings-resetting', data: 'resetting', page: 'settings' },
  { name: 'settings-stop', data: 'running', page: 'settings', act: 'stop' },
  { name: 'settings-history', data: 'running', page: 'settings', act: 'history' },
  { name: 'settings-locked', data: 'locked', page: 'settings', act: 'history' },
  { name: 'settings-turn-off', data: 'running', page: 'settings', act: 'turn-off' },
];

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = createServer((req, res) => {
  let file = join(dist, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const baseURL = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME });

async function shoot(s, theme) {
  const data = DATA[s.data];
  const page = await browser.newPage({ viewport: { width: 1420, height: s.page === 'settings' ? 1700 : 900 }, deviceScaleFactor: 2, baseURL, locale: 'en-US', timezoneId: 'UTC' });
  await page.addInitScript((timestamp) => {
    window.Date = new Proxy(Date, {
      construct: (D, args) => Reflect.construct(D, args.length ? args : [timestamp]),
      apply: (D) => new D(timestamp).toString(),
      get: (D, key) => (key === 'now' ? () => timestamp : Reflect.get(D, key)),
    });
  }, data.asOf + 30_000);
  await installFixtures(page, { theme });
  await page.route('**/api/{users/me,providers/mine,terminals/requests}', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') return route.fallback();
    if (path !== '/api/users/me') return route.fulfill({ status: 200, json: [] });
    return route.fulfill({ status: 200, json: {
      id: FIXTURE_IDS.user, name: 'Baseline Reviewer', email: 'reviewer@example.test', createdAt: '2026-09-27T10:00:00.000Z', avatarUpdatedAt: null, role: 'MEMBER',
      preferences: { theme, defaultPermissionMode: 'default', notifySessionFinished: true, notifyAgentMessage: true, enableOrchestration: true }, sandboxesAvailable: true,
    } });
  });
  const ts = (min) => new Date(data.asOf - min * 60_000).toISOString();
  await page.route('**/api/sessions/*/events/page**', (route) => route.fulfill({ status: 200, json: { hasMore: false, events: s.page !== 'chat' ? [] : [
    { seq: 1, type: 'user', turnId: FIXTURE_IDS.session, ts: ts(4), payload: { text: 'Build OrbitKit on macOS 26 in a sandbox.' } },
    { seq: 2, type: 'tool_use', turnId: FIXTURE_IDS.session, ts: ts(3), payload: { id: 'toolu_mac_create', name: 'mcp__orbit__sandbox_create', input: { kind: 'macos', profile: 'macos26-dev', purpose: 'Build OrbitKit on macOS 26', seed: 'checkout', ttlMinutes: 60 } } },
    { seq: 3, type: 'tool_result', turnId: FIXTURE_IDS.session, ts: ts(3), payload: { toolUseId: 'toolu_mac_create', isError: true, content: `CONSOLE_LOCKED: ${LOCKED}` } },
    { seq: 4, type: 'assistant', turnId: FIXTURE_IDS.session, ts: ts(2), payload: { text: 'No macOS sandbox was created: the Mac that runs them is locked. Unlock it and tell me, and I will create the sandbox again.' } },
    { seq: 5, type: 'turn_end', turnId: FIXTURE_IDS.session, ts: ts(2), payload: {} },
  ] } }));
  await page.route('**/api/sandboxes**', async (route) => {
    const url = new URL(route.request().url());
    const json = (body) => route.fulfill({ status: 200, json: body });
    if (route.request().method() !== 'GET') return json(data.session[0]);
    if (url.pathname === '/api/sandboxes') return json(s.page === 'chat' ? [] : data.session);
    if (url.pathname === '/api/sandboxes/usage') return json(data.usage);
    if (url.pathname === '/api/sandboxes/account/page') return json(url.searchParams.get('scope') === 'active' ? data.active : data.all);
    return route.fallback();
  });
  await page.goto(s.page === 'settings' ? '/settings/sandboxes' : PATHS.session);
  await page.locator('#boot').waitFor({ state: 'detached', timeout: 20_000 }).catch(() => undefined);
  const at = (sel) => page.locator(sel);
  if (s.page === 'panel') {
    await at('.sandbox-strip .bg-tray-row').click({ timeout: 20_000 });
    await at('.sandbox-strip .sandbox-row').first().waitFor();
  } else if (s.page === 'settings') await at('.sandboxes-page .sandbox-bill-row').first().waitFor({ timeout: 20_000 });
  else {
    // The turn folds its tools ("Used 1 tool · 1 failed"): open the fold, then the call.
    await page.getByText('Used 1 tool').first().click({ timeout: 20_000 });
    await page.waitForTimeout(400);
    const call = page.getByText(/sandbox.create/i).last();
    if (await call.count()) await call.click();
  }
  await page.evaluate(() => document.fonts.ready);
  if (s.act === 'stop') {
    await at(`${s.page === 'panel' ? '.sandbox-strip .sandbox-row' : '.sandbox-bill-row'}[data-sandbox-state="RUNNING"] button`).filter({ hasText: /^Stop$/ }).click();
    await at('.orbit-popconfirm').waitFor();
  } else if (s.act === 'turn-off') {
    await at('[aria-label="Enable sandboxes"]').click();
    await at('.orbit-popconfirm').waitFor();
  } else if (s.act === 'history') {
    await at('.sandbox-fold').click();
    await at('.sandbox-trouble-row').first().waitFor();
  }
  await page.waitForTimeout(500);
  const section = (title) => page.locator('.settings-section', { hasText: title });
  const targets = s.page === 'panel' ? [at('.sandbox-strip')]
    : s.page === 'chat' ? [page.getByText('Build OrbitKit on macOS 26 in a sandbox.').first(), page.getByText('Used 1 tool').first(), page.getByText(/ttlMinutes/).first(), page.getByText('No macOS sandbox was created').first()]
    : s.act === 'history' ? [section('All sandboxes')]
    : s.act === 'turn-off' ? [at('.settings-card').first()] : [section('Running and pending')];
  if (s.act === 'stop' || s.act === 'turn-off') targets.push(at('.orbit-popconfirm'));
  const boxes = await Promise.all(targets.map((t) => t.boundingBox()));
  const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - 16), y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - 16);
  const clip = { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) + 16 - x, height: Math.max(...boxes.map((b) => b.y + b.height)) + 16 - y };
  await page.screenshot({ path: join(out, `${s.name}-${theme}.png`), clip });
  const facts = await page.evaluate(() => {
    const all = (sel) => [...document.querySelectorAll(sel)].map((el) => el.textContent.replace(/\s+/g, ' ').trim());
    return { panel: all('.sandbox-strip .sandbox-row'), bill: all('.sandbox-bill-row'), history: all('.sandbox-trouble-row'), confirm: all('.orbit-popconfirm') };
  });
  await page.close();
  return { scene: s.name, theme, width: Math.round(clip.width), height: Math.round(clip.height), ...facts };
}

// Four pages at a time.
const jobs = SCENES.filter((s) => !process.env.ONLY || process.env.ONLY.split(',').includes(s.name)).flatMap((s) => ['light', 'dark'].map((theme) => [s, theme]));
const log = [];
await Promise.all(Array.from({ length: 4 }, async () => { for (let job; (job = jobs.shift());) log.push(await shoot(...job).catch((e) => ({ scene: job[0].name, theme: job[1], error: e.message }))); }));
log.sort((a, b) => a.scene.localeCompare(b.scene) || a.theme.localeCompare(b.theme));
if (!process.env.ONLY) writeFileSync(join(out, 'scenes.json'), `${JSON.stringify(log, null, 1)}\n`);
await browser.close(); server.close();
console.log(JSON.stringify(log.filter((l) => l.theme === 'light' || l.error), null, 1));
if (log.some((l) => l.error)) process.exitCode = 1;
