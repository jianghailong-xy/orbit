// Real-build shots for the agy network-drop board: today's bare error line vs the existing auto-retry card.
//   node capture.mjs <dist> <outDir> <scene,...>
// Run with cwd = a tree's src/web, so @playwright/test and @orbit/shared resolve from that tree.
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const web = process.cwd();
const { uuidToBase62 } = await import('@orbit/shared');
const { FIXED_NOW, installFixedDate, installFixtures } = await import(pathToFileURL(join(web, 'ui-migration/fixtures.mjs')).href);

const dist = resolve(process.argv[2]);
const out = resolve(process.argv[3]);
const only = (process.argv[4] ?? '').split(',').filter(Boolean);
mkdirSync(out, { recursive: true });

const NOW = Date.parse(FIXED_NOW);
const iso = (ms) => new Date(ms).toISOString();
const before = (min) => iso(NOW - min * 60_000);
const uid = (n) => uuidToBase62(`0196e000-0000-7000-8000-0000000009${String(n).padStart(2, '0')}`);

const runner = {
  id: uid(1), name: 'studio-mac', online: true, maxConcurrent: 4, activeSessions: 1, runsAsRoot: false,
  engines: [{ engine: 'antigravity', installed: true, auth: 'yes' }],
  modelCatalog: { antigravity: [{ value: 'gemini-4-neon', label: 'Gemini 4 Neon', permissionModes: ['default', 'acceptEdits', 'bypassPermissions'] }] },
};
const workspace = {
  id: uid(2), name: 'courseware', runnerId: runner.id, createdAt: before(600),
  lastEngine: 'antigravity', lastProvider: 'antigravity', provider: 'antigravity', lastModel: 'gemini-4-neon', model: null, effort: null,
};
const ERR = 'agent executor error: generating and executing: request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": write tcp 198.18.0.1:51987->198.18.14.125:443: write: broken pipe';
const EVENTS = [
  { seq: 1, type: 'user', ts: before(70), payload: { text: 'Rebuild the four game decks with the fixed footer and check all twelve again.' } },
  { seq: 2, type: 'assistant', ts: before(40), payload: { text: 'Done: the four game decks are rebuilt and all **12 decks** pass the visual check. The contact sheets are attached above.' } },
  { seq: 3, type: 'turn_end', ts: before(40), payload: {} },
  { seq: 4, type: 'user', ts: before(8), payload: { text: 'Zip them for me so I can download them all at once.' } },
  { seq: 5, type: 'system', ts: before(7), payload: { subtype: 'init', provider: 'antigravity' } },
  { seq: 6, type: 'error', ts: iso(NOW - 30_000), payload: { message: ERR } },
  { seq: 7, type: 'turn_end', ts: iso(NOW - 30_000), payload: { subtype: 'error', numTurns: 1, costUsd: 0 } },
];
function sessionOf(n, { retryAt = null, retryAttempts = 0 } = {}) {
  return {
    id: uid(10 + n), workspaceId: workspace.id, workspace, runnerId: runner.id, assignedRunnerId: runner.id,
    title: 'Courseware decks', status: 'FAILED', runState: 'FAILED', lifecycleState: 'OPEN',
    provider: 'antigravity', engine: 'antigravity', model: 'gemini-4-neon', effort: null, numTurns: 2,
    permissionMode: 'bypassPermissions', retryAt, retryAttempts,
    error: ERR, createdAt: before(71), updatedAt: iso(NOW - 30_000), startedAt: before(71), lastTurnAt: iso(NOW - 30_000), shareToken: null,
    events: EVENTS,
  };
}
const SCENES = [
  { name: 'today', session: sessionOf(1) },
  { name: 'armed', session: sessionOf(2, { retryAt: iso(NOW + 28_000), retryAttempts: 0 }) },
  { name: 'second', session: sessionOf(3, { retryAt: iso(NOW + 112_000), retryAttempts: 1 }) },
  { name: 'gaveup', session: sessionOf(4, { retryAt: null, retryAttempts: 3 }) },
].filter((s) => !only.length || only.includes(s.name));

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

const browser = await chromium.launch({ env: { ...process.env, FONTCONFIG_FILE: '/var/tmp/nwf-cap/fonts.conf' } });
const boxes = {};
for (const s of SCENES) {
  const page = await browser.newPage({ viewport: { width: 1420, height: 900 }, deviceScaleFactor: 2, baseURL, locale: 'en-US', timezoneId: 'UTC' });
  await installFixedDate(page);
  await installFixtures(page, { theme: 'light' });
  const one = s.session;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname: path } = new URL(request.url());
    const json = (body) => route.fulfill({ status: 200, json: body });
    if (request.method() !== 'GET') return route.fallback();
    if (path === '/api/runners') return json([runner]);
    if (path === '/api/workspaces') return json([workspace]);
    if (path === '/api/sessions') return json([Object.fromEntries(Object.entries(one).filter(([k]) => k !== 'events'))]);
    const base = `/api/sessions/${one.id}`;
    if (path === base) return json(Object.fromEntries(Object.entries(one).filter(([k]) => k !== 'events')));
    if (path === `${base}/events/page`) return json({ events: one.events, hasMore: false });
    if ([`${base}/turns`, `${base}/approvals`, `${base}/background`].includes(path)) return json([]);
    if (path === `${base}/diff`) return json({ files: [], patches: [] });
    if (path === `${base}/created-tasks`) return json({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
    if (path === `${base}/retry-message`) return json({ text: 'Zip them for me so I can download them all at once.', nothingToResend: false });
    return route.fallback();
  });
  await page.goto(`/sessions/${one.id}`);
  await page.locator('.chat-error, .chat-quota').first().waitFor({ timeout: 60_000 });
  await page.locator('#boot').waitFor({ state: 'detached', timeout: 60_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1500);
  const box = await page.evaluate(() => {
    const header = document.querySelector('.workspace-header');
    let el = document.querySelector('.workspace-composer');
    while (el && header && !el.contains(header)) el = el.parentElement;
    const r = (el ?? document.body).getBoundingClientRect();
    const t = document.querySelector('.chat-quota, .chat-error')?.getBoundingClientRect();
    return { clip: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
      target: t && { x: Math.round(t.x - r.x), y: Math.round(t.y - r.y), width: Math.round(t.width), height: Math.round(t.height) } };
  });
  const text = await page.evaluate(() => document.querySelector('.chat-quota, .chat-error')?.textContent?.replace(/\s+/g, ' ').trim());
  await page.screenshot({ path: join(out, `${s.name}.png`), clip: box.clip });
  boxes[s.name] = { ...box, text };
  console.log(s.name, JSON.stringify(boxes[s.name]));
  await page.close();
}
writeFileSync(join(out, 'boxes.json'), JSON.stringify(boxes, null, 2));
await browser.close();
server.close();
