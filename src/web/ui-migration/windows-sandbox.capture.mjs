// Real-build shots of Windows sandboxes in the session panel's Sandboxes row and in Settings → Sandboxes (board
// docs/mocks/windows-sandbox), each scene answered with what a real apiserver said: src/web/src/test/
// sandboxWindowsPayloads.json, written by src/apiserver/src/managed-runners/windows-sandbox-wire.pg.spec.ts.
//
// Not a test: run by hand against a built dist, once for the build before the change and once after it:
//   (cd src/web && npx vite build --outDir <dist>)
//   node src/web/ui-migration/windows-sandbox.capture.mjs <dist> <outDir>
// It needs src/shared/dist (`npx tsc -p src/shared/tsconfig.json`), which the fixtures import.
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_IDS, PATHS, installFixtures } from './fixtures.mjs';

const dist = resolve(process.argv[2] ?? 'dist');
const out = resolve(process.argv[3] ?? 'windows-sandbox-shots');
mkdirSync(out, { recursive: true });
const here = dirname(fileURLToPath(import.meta.url));
const captured = JSON.parse(readFileSync(join(here, '../src/test/sandboxWindowsPayloads.json'), 'utf8'));

/** The capture's rows, as running for the fixtures' open session. */
const forSession = (rows) => rows.map((row) => ({ ...row, runsForSessionId: FIXTURE_IDS.session, runsForSessionPublicId: FIXTURE_IDS.session }));
const sceneData = (name) => {
  const s = captured[name];
  return {
    asOf: Date.parse(s.usage.asOf),
    session: forSession(s.session),
    active: { ...s.active, items: forSession(s.active.items) },
    all: { ...s.all, items: forSession(s.all.items) },
    usage: s.usage,
  };
};

const SCENES = [
  { name: 'panel-running-queued', data: 'runningAndQueued', page: 'panel', caption: 'Session panel: running (win2025-dev), queued at position 2 (win11-dev), two discarded' },
  { name: 'panel-stop-confirm', data: 'runningAndQueued', page: 'panel', act: 'stop', caption: 'Session panel: Stop on the running Windows sandbox' },
  { name: 'panel-resetting-stopping', data: 'resettingAndStopping', page: 'panel', caption: 'Session panel: resetting (win11-dev) and stopping (win2025-dev)' },
  { name: 'settings-running-queued', data: 'runningAndQueued', page: 'settings', caption: 'Settings → Sandboxes: running and pending' },
  { name: 'settings-stop-confirm', data: 'runningAndQueued', page: 'settings', act: 'stop', caption: 'Settings → Sandboxes: Stop on the running Windows sandbox' },
  { name: 'settings-turn-off', data: 'runningAndQueued', page: 'settings', act: 'turn-off', caption: 'Settings → Sandboxes: turning sandboxes off with Windows running' },
  { name: 'settings-resetting-stopping', data: 'resettingAndStopping', page: 'settings', caption: 'Settings → Sandboxes: resetting and stopping' },
  { name: 'settings-history', data: 'runningAndQueued', page: 'settings', act: 'history', caption: 'Settings → Sandboxes: History → All sandboxes' },
];

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = join(dist, path);
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const baseURL = `http://127.0.0.1:${server.address().port}`;

async function open(browser, s) {
  const data = sceneData(s.data);
  const page = await browser.newPage({ viewport: { width: 1420, height: s.page === 'settings' ? 1500 : 900 }, deviceScaleFactor: 2, baseURL, locale: 'en-US', timezoneId: 'UTC' });
  // The capture's own clock, a moment after the server answered: times left and ago read as they did then.
  await page.addInitScript((timestamp) => {
    window.Date = new Proxy(Date, {
      construct: (OriginalDate, args) => Reflect.construct(OriginalDate, args.length ? args : [timestamp]),
      apply: (OriginalDate) => new OriginalDate(timestamp).toString(),
      get: (OriginalDate, key) => (key === 'now' ? () => timestamp : Reflect.get(OriginalDate, key)),
    });
  }, data.asOf + 30_000);
  const fixtures = await installFixtures(page, { theme: 'light' });
  // The account's /users/me with sandboxes available on this deployment (App.tsx SandboxesGate), and the two reads
  // the Settings layout makes that the shared fixtures leave unanswered.
  await page.route('**/api/{users/me,providers/mine,terminals/requests}', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') return route.fallback();
    if (path === '/api/providers/mine') return route.fulfill({ status: 200, json: [] });
    if (path === '/api/terminals/requests') return route.fulfill({ status: 200, json: [] });
    return route.fulfill({ status: 200, json: {
      id: FIXTURE_IDS.user, name: 'Baseline Reviewer', email: 'reviewer@example.test', createdAt: '2026-09-27T10:00:00.000Z', avatarUpdatedAt: null, role: 'MEMBER',
      preferences: { theme: 'light', defaultPermissionMode: 'default', notifySessionFinished: true, notifyAgentMessage: true, enableOrchestration: true },
      sandboxesAvailable: true,
    } });
  });
  await page.route('**/api/sandboxes**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (body) => route.fulfill({ status: 200, json: body });
    if (request.method() !== 'GET') return json(data.session[0]);
    if (url.pathname === '/api/sandboxes') return json(data.session);
    if (url.pathname === '/api/sandboxes/usage') return json(data.usage);
    if (url.pathname === '/api/sandboxes/account/page') return json(url.searchParams.get('scope') === 'active' ? data.active : data.all);
    return route.fallback();
  });
  await page.goto(s.page === 'panel' ? PATHS.session : '/settings/sandboxes');
  await page.locator('#boot').waitFor({ state: 'detached', timeout: 60_000 }).catch(() => undefined);
  if (s.page === 'panel') {
    await page.locator('.sandbox-strip .bg-tray-row').waitFor({ timeout: 60_000 });
    await page.locator('.sandbox-strip .bg-tray-row').click();
    await page.locator('.sandbox-strip .sandbox-row').first().waitFor();
  } else {
    await page.locator('.sandboxes-page .sandbox-bill-row').first().waitFor({ timeout: 60_000 }).catch(async (error) => {
      console.error(fixtures.unhandled, (await page.locator('body').innerText()).slice(0, 1500));
      throw error;
    });
  }
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  return page;
}

async function act(page, s) {
  if (s.act === 'stop') {
    const scope = s.page === 'panel' ? '.sandbox-strip .sandbox-row[data-sandbox-state="RUNNING"]' : '.sandbox-bill-row[data-sandbox-state="RUNNING"]';
    await page.locator(`${scope} button`, { hasText: /^Stop$/ }).click();
    await page.locator('.orbit-popconfirm').waitFor();
  } else if (s.act === 'turn-off') {
    await page.locator('[aria-label="Enable sandboxes"]').click();
    await page.locator('.orbit-popconfirm').waitFor();
  } else if (s.act === 'history') {
    await page.locator('.sandbox-fold').click();
    await page.locator('.sandbox-trouble-row').first().waitFor();
  }
  await page.waitForTimeout(400);
}

const union = (boxes) => {
  const list = boxes.filter(Boolean);
  const x = Math.min(...list.map((b) => b.x));
  const y = Math.min(...list.map((b) => b.y));
  return { x, y, width: Math.max(...list.map((b) => b.x + b.width)) - x, height: Math.max(...list.map((b) => b.y + b.height)) - y };
};
const pad = (b, n, page) => {
  const vp = page.viewportSize();
  const x = Math.max(0, Math.floor(b.x - n));
  const y = Math.max(0, Math.floor(b.y - n));
  return { x, y, width: Math.min(vp.width - x, Math.ceil(b.width + 2 * n)), height: Math.min(vp.height - y, Math.ceil(b.height + 2 * n)) };
};

async function clipOf(page, s) {
  const popup = s.act === 'stop' || s.act === 'turn-off' ? await page.locator('.orbit-popconfirm').boundingBox() : null;
  if (s.page === 'panel') return pad(union([await page.locator('.sandbox-strip').boundingBox(), popup]), 16, page);
  if (s.act === 'history') {
    const section = page.locator('.settings-section', { hasText: 'All sandboxes' });
    return pad(await section.boundingBox(), 16, page);
  }
  if (s.act === 'turn-off') return pad(union([await page.locator('.settings-card').first().boundingBox(), popup]), 16, page);
  const section = page.locator('.settings-section', { hasText: 'Running and pending' });
  return pad(union([await page.locator('.sandbox-hero').boundingBox(), await section.boundingBox(), popup]), 16, page);
}

/** What the scene shows, read off the page: the log a reader checks the shot against. */
async function facts(page) {
  return page.evaluate(() => {
    const text = (el) => el?.textContent?.replace(/\s+/g, ' ').trim();
    return {
      panelRows: [...document.querySelectorAll('.sandbox-strip .sandbox-row')].map(text),
      billRows: [...document.querySelectorAll('.sandbox-bill-row')].map(text),
      historyRows: [...document.querySelectorAll('.sandbox-trouble-row')].map(text),
      popconfirm: text(document.querySelector('.orbit-popconfirm')),
    };
  });
}

const browser = await chromium.launch();
const log = [];
for (const s of SCENES) {
  const page = await open(browser, s);
  await act(page, s);
  const clip = await clipOf(page, s);
  const shot = join(out, `${s.name}.png`);
  await page.screenshot({ path: shot, clip });
  log.push({ scene: s.name, caption: s.caption, shot, width: clip.width, height: clip.height, ...(await facts(page)) });
  await page.close();
}
writeFileSync(join(out, 'scenes.json'), `${JSON.stringify(log, null, 2)}\n`);
await browser.close();
server.close();
console.log(JSON.stringify(log.map(({ scene, width, height }) => ({ scene, width, height }))));
