// Real-build shots for board docs/mocks/coordinator-replace-model: a coordinator whose model ran out of quota,
// and what "Start a new coordinator" offers before and after the replacement's model can be picked.
//
// Not a test: run by hand against two built dists, with the UI-migration fixtures answering every API call:
//   (cd src/web && npx vite build --outDir <after>)   # and the same from a tree of the commit before
//   node src/web/ui-migration/coordinator-replace-model.capture.mjs <before> <after> <outDir>
// It needs src/shared/dist (`npx tsc -p src/shared/tsconfig.json`), which the fixtures import.
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { uuidToBase62 } from '@orbit/shared';
import { FIXED_NOW, FIXTURE_IDS, installFixedDate, installFixtures } from './fixtures.mjs';

const [beforeDist, afterDist] = [resolve(process.argv[2]), resolve(process.argv[3])];
const out = resolve(process.argv[4] ?? 'coordinator-replace-model-shots');
mkdirSync(out, { recursive: true });

const NOW = Date.parse(FIXED_NOW);
const iso = (ms) => new Date(ms).toISOString();
const ago = (minutes) => iso(NOW - minutes * 60_000);
const uid = (n) => uuidToBase62(`0196e000-0000-7000-8000-0000000008${String(n).padStart(2, '0')}`);
const PROJECT = FIXTURE_IDS.project;

const runner = {
  id: uid(1), name: 'workstation-gpu', online: true, maxConcurrent: 4, activeSessions: 0,
  engines: [
    { engine: 'claude', installed: true, auth: 'yes' },
    { engine: 'codex', installed: true, auth: 'yes' },
    { engine: 'antigravity', installed: true, auth: 'yes' },
    { engine: 'kimi', installed: true, auth: 'no' },
  ],
  modelCatalog: {
    claude: [{ value: 'claude-opus-5-5', label: 'Opus 5.5' }],
    antigravity: [{ value: 'gemini-4-neon', label: 'Gemini 4 Neon' }],
  },
};
const workspace = {
  id: uid(2), name: 'orbit', runnerId: runner.id, createdAt: ago(6000),
  lastEngine: 'antigravity', lastProvider: 'antigravity', provider: 'antigravity', lastModel: 'gemini-4-neon', model: null, effort: null,
};
const QUOTA = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 30h54m41s.';
/** The replacement coordinator, failed on its first turn on the model the one before it ran out on. */
function coordinator({ retryAt }) {
  return {
    id: uid(10), workspaceId: workspace.id, workspace, runnerId: runner.id, assignedRunnerId: runner.id,
    title: 'Checkout redesign', status: 'FAILED', runState: 'FAILED', runStatus: 'FAILED', lifecycleState: 'OPEN',
    phase: 'IDLE', released: true, lastTurnOutcome: 'FAILED', endReason: null, error: QUOTA,
    retryAt, retryAttempts: 0,
    provider: 'antigravity', engine: 'antigravity', model: 'gemini-4-neon', permissionMode: 'auto', numTurns: 1,
    projectId: PROJECT,
    projectMembership: { projectId: PROJECT, projectTitle: 'Orbit UI migration', projectStatus: 'OPEN', role: 'COORDINATOR' },
    createdAt: ago(3), updatedAt: ago(3), startedAt: ago(3), lastTurnAt: ago(3), finishedAt: ago(3), shareToken: null,
    events: [
      { seq: 1, type: 'user', ts: ago(3), payload: { text: 'You coordinate project “Orbit UI migration”: this is its coordinator session. Start with a short report of where things stand.' } },
      { seq: 2, type: 'error', ts: ago(3), payload: { message: QUOTA } },
      { seq: 3, type: 'turn_end', ts: ago(3), payload: {} },
    ],
  };
}
const RETRY_AT = iso(NOW + (30 * 60 + 54) * 60_000);

const SCENES = [
  { name: '1-today-retry-armed', dist: beforeDist, session: coordinator({ retryAt: RETRY_AT }) },
  { name: '2-today-confirm', dist: beforeDist, session: coordinator({ retryAt: null }), open: 'confirm' },
  { name: '3-after-retry-armed', dist: afterDist, session: coordinator({ retryAt: RETRY_AT }) },
  { name: '4-after-confirm', dist: afterDist, session: coordinator({ retryAt: RETRY_AT }), open: 'confirm' },
  { name: '5-after-picker-open', dist: afterDist, session: coordinator({ retryAt: RETRY_AT }), open: 'picker' },
  { name: '6-after-picked', dist: afterDist, session: coordinator({ retryAt: RETRY_AT }), open: 'picked' },
  // The proposal, drawn on the real page (DOM edited after the press): no default when the last turn failed
  // on its model, "Same as this one" names what it is and why it can't run, and the select keeps a field width.
  { name: '7-proposal-confirm', dist: afterDist, session: coordinator({ retryAt: RETRY_AT }), open: 'confirm', propose: true },
  { name: '8-proposal-picker-open', dist: afterDist, session: coordinator({ retryAt: RETRY_AT }), open: 'picker', propose: true },
  { name: '9-proposal-picked', dist: afterDist, session: coordinator({ retryAt: RETRY_AT }), open: 'picked', propose: true },
];
const SAME = 'Antigravity CLI (this one) · Quota used up';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
async function serve(dist) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = join(dist, path);
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  return { server, baseURL: `http://127.0.0.1:${server.address().port}` };
}
const servers = new Map();
for (const dist of [beforeDist, afterDist]) servers.set(dist, await serve(dist));

async function open(browser, s) {
  const page = await browser.newPage({ viewport: { width: 1420, height: s.open === 'picker' ? 900 : 760 }, deviceScaleFactor: 2, baseURL: servers.get(s.dist).baseURL, locale: 'en-US', timezoneId: 'UTC' });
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
    return route.fallback();
  });
  await page.goto(`/sessions/${one.id}`);
  await page.locator('.workspace-composer').waitFor({ timeout: 60_000 });
  await page.locator('#boot').waitFor({ state: 'detached', timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1200);
  return page;
}

async function act(page, s) {
  if (!s.open) return;
  if (s.propose) await page.addStyleTag({ content: '.coord-wait-strip .handoff-successor { grid-template-columns: minmax(0, 420px); }' });
  await page.locator('.coord-wait-strip button', { hasText: 'Start a new coordinator' }).click();
  await page.locator('.coord-wait-confirm').waitFor();
  if (s.propose && s.open === 'confirm') {
    await page.evaluate(() => {
      const trigger = document.querySelector('.coord-wait-strip .handoff-successor [role="combobox"]');
      const label = [...trigger.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent.trim() === 'Same as this one');
      if (label) { label.textContent = 'Pick a model…'; label.style.color = '#9aa0a8'; }
      const primary = document.querySelector('.coord-wait-confirm .coord-wait-btn.is-primary');
      primary.disabled = true;
      primary.style.opacity = '0.4';
    });
  }
  if (s.open === 'picker' || s.open === 'picked') {
    await page.locator('.coord-wait-strip .handoff-successor [role="combobox"]').click();
    await page.locator('[role="listbox"] [role="option"]').first().waitFor();
    if (s.propose && s.open === 'picker') {
      await page.evaluate((same) => {
        const first = document.querySelector('[role="listbox"] [role="option"]');
        first.textContent = same;
        first.style.color = '#a3a8b0';
        first.style.background = 'transparent';
        const trigger = document.querySelector('.coord-wait-strip .handoff-successor [role="combobox"]');
        const label = [...trigger.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent.trim() === 'Same as this one');
        if (label) { label.textContent = 'Pick a model…'; label.style.color = '#9aa0a8'; }
        const primary = document.querySelector('.coord-wait-confirm .coord-wait-btn.is-primary');
        primary.disabled = true;
        primary.style.opacity = '0.4';
      }, SAME);
    }
  }
  if (s.open === 'picked') {
    await page.locator('[role="listbox"] [role="option"]', { hasText: /^Claude Code/ }).first().click();
  }
  await page.waitForTimeout(500);
}

async function columnBox(page) {
  return page.evaluate(() => {
    const header = document.querySelector('.workspace-header');
    let el = document.querySelector('.workspace-composer');
    while (el && header && !el.contains(header)) el = el.parentElement;
    const r = (el ?? document.body).getBoundingClientRect();
    const box = (sel) => { const b = document.querySelector(sel)?.getBoundingClientRect(); return b ? { x: b.x - r.x, y: b.y - r.y, w: b.width, h: b.height } : null; };
    return {
      clip: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
      marks: { strip: box('.coord-wait-strip'), picker: box('.coord-wait-strip .handoff-successor'), listbox: box('[role="listbox"]'), confirm: box('.coord-wait-confirm') },
      strip: document.querySelector('.coord-wait-strip')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
      options: [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((o) => o.textContent.trim()),
    };
  });
}

const browser = await chromium.launch();
const log = {};
for (const s of SCENES) {
  const page = await open(browser, s);
  await act(page, s);
  const seen = await columnBox(page);
  await page.screenshot({ path: join(out, `${s.name}.png`), clip: seen.clip });
  await page.close();
  log[s.name] = seen;
  console.log(`${s.name}: strip=${JSON.stringify(seen.strip)} options=${JSON.stringify(seen.options)}`);
}
writeFileSync(join(out, 'boxes.json'), JSON.stringify(log, null, 2));
await browser.close();
for (const { server } of servers.values()) server.close();
