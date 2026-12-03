// Real web console frames for docs/mocks/coordinator-down-project-row: today's build of this tree and
// the same tree with ../prototype.patch, over the repo's ui-migration fixtures plus data.mjs, in both
// themes. The variant frames are the prototype with the named element changed in the live DOM.
//   TREE=<built tree> BUILDS=<dir with dist-today, dist-proto> node capture.mjs <outDir>
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { NOW, makeData } from './data.mjs';

const { TREE, BUILDS } = process.env;
const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });
const { chromium } = await import(`${TREE}/node_modules/playwright/index.mjs`);
const { installFixtures } = await import(`${TREE}/src/web/ui-migration/fixtures.mjs`);
const { uuidToBase62 } = await import(`${TREE}/src/shared/dist/index.js`);
const { answerListing } = await import(`${TREE}/src/web/ui-migration/session-listing-fixtures.mjs`);
const { runner, ws, P, rows, sidebarDoc } = makeData(uuidToBase62);

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
async function serve(dist) {
  const server = http.createServer((req, res) => {
    let file = path.join(dist, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = path.join(dist, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
const SITES = { today: await serve(`${BUILDS}/dist-today`), proto: await serve(`${BUILDS}/dist-proto`) };

async function routes(page) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const q = url.searchParams;
    const json = (body) => route.fulfill({ status: 200, json: body });
    if (route.request().method() !== 'GET') return route.fallback();
    const view = q.get('view') ?? 'open';
    const inView = rows.filter((r) => r.lifecycleState === (view === 'completed' ? 'COMPLETED' : view === 'trash' ? 'TRASH' : 'OPEN'));
    if (p === '/api/runners') return json([runner]);
    if (p === '/api/workspaces') return json([ws]);
    if (p === '/api/sessions/counts') return json([{ workspaceId: ws.id, active: 2, running: 2, jobs: 0, needsYou: 1 }]);
    if (p === '/api/sessions/listing') return json(answerListing(rows, [], q));
    if (p === '/api/session-folders') return json([]);
    if (p === '/api/sessions') {
      const id = q.get('projectId');
      return json(id ? inView.filter((r) => r.projectMembership?.projectId === id) : inView);
    }
    if (p === '/api/sessions/project-placement') {
      return json({ projects: (q.get('projectIds') ?? '').split(',').map((id) => {
        const of = rows.filter((r) => r.projectMembership?.projectId === id);
        return { projectId: id, coordinator: of.find((r) => r.projectMembership.role === 'COORDINATOR') ?? null,
          waiting: inView.filter((r) => r.projectMembership?.projectId === id && r.pendingApprovals > 0),
          sessionCount: inView.filter((r) => r.projectMembership?.projectId === id).length };
      }) });
    }
    if (p === '/api/projects/sidebar' || p === '/api/projects') return json(Object.values(P).map(sidebarDoc));
    const row = rows.find((r) => p === `/api/sessions/${r.id}`);
    if (row) return json(row);
    if (p.endsWith('/events/page')) return json({ events: [], hasMore: false });
    return route.fallback();
  });
}

const open = rows.find((r) => r.title === 'Check backup disk headroom');
const browser = await chromium.launch();

// Edits made in the live prototype page for the open choices' other options.
const VARIANTS = {
  'v-line-grey': () => document.querySelectorAll('.session-preview.tone-failed').forEach((el) => el.classList.replace('tone-failed', 'tone-paused')),
  'v-marker-only': ({ recaps }) => document.querySelectorAll('.session-project-row').forEach((row) => {
    const recap = recaps[row.querySelector('.session-title').textContent.trim()];
    const line = row.querySelector('.session-preview');
    if (recap && /^Coordinator /.test(line.textContent)) { line.textContent = recap; line.className = 'session-preview'; }
  }),
  'v-ended-long': () => document.querySelectorAll('.session-project-row .session-preview').forEach((el) => {
    if (el.textContent === 'Coordinator ended') el.lastChild.textContent = 'Paused · coordinator ended';
  }),
  'v-line-only': () => document.querySelectorAll('.session-project-row .session-row-icon').forEach((el) => el.remove()),
  'v-glyph': () => document.querySelectorAll('.session-project-row .session-row-icon').forEach((el) => {
    const slot = el.closest('.session-row').querySelector('.session-project-icon');
    slot.style.position = 'relative';
    Object.assign(el.style, { position: 'absolute', right: '-5px', bottom: '-5px', background: 'var(--bg-base)', borderRadius: '50%' });
    slot.appendChild(el);
  }),
};
const recaps = Object.fromEntries(rows.filter((r) => r.projectMembership?.role === 'COORDINATOR').map((r) => [r.title, r.lastAssistantText]));

async function shoot(name, build, theme, variant) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 1000 }, deviceScaleFactor: 2, timezoneId: 'Asia/Shanghai' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((timestamp) => {
    window.Date = new Proxy(Date, {
      construct: (D, args) => Reflect.construct(D, args.length ? args : [timestamp]),
      apply: (D) => new D(timestamp).toString(),
      get: (D, key) => key === 'now' ? () => timestamp : Reflect.get(D, key),
    });
  }, NOW);
  await installFixtures(page, { theme });
  await routes(page);
  await page.goto(`${SITES[build].origin}/sessions/${open.id}`);
  await page.waitForFunction(() => !document.getElementById('boot'), null, { timeout: 30_000 });
  await page.waitForSelector('.session-project-row', { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1500);
  if (variant) await page.evaluate(VARIANTS[variant], { recaps });
  await page.mouse.move(1100, 900);
  await page.waitForTimeout(300);
  const clip = await page.evaluate(() => {
    const list = [...document.querySelectorAll('.session-row')];
    const rects = list.map((el) => el.getBoundingClientRect());
    const x = Math.min(...rects.map((r) => r.x));
    const y = Math.min(...rects.map((r) => r.y)) - 30;
    return { x: x - 8, y, width: Math.max(...rects.map((r) => r.right)) - x + 16, height: Math.max(...rects.map((r) => r.bottom)) - y + 8 };
  });
  await page.screenshot({ path: `${OUT}/${name}.png`, clip });
  const read = await page.evaluate(() => [...document.querySelectorAll('.session-row')].map((row) => [
    row.querySelector('.session-title')?.textContent.trim(),
    row.querySelector('.session-preview')?.textContent.trim(),
    [...row.querySelectorAll('.session-row-icon')].map((i) => i.getAttribute('data-icon')).join('+') || '-',
  ].join(' | ')));
  console.log(`== ${name} ${Math.round(clip.width)}x${Math.round(clip.height)}\n${read.join('\n')}`);
  if (errors.length) console.log('page errors:', errors);
  await page.close();
}

for (const theme of ['light', 'dark']) {
  await shoot(`web-today-${theme}`, 'today', theme);
  await shoot(`web-proposed-${theme}`, 'proto', theme);
}
for (const variant of Object.keys(VARIANTS)) await shoot(`web-${variant}`, 'proto', 'light', variant);
await browser.close();
for (const site of Object.values(SITES)) site.server.close();
