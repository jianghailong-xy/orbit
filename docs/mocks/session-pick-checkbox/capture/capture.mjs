// node capture.mjs <web dir> <out> <port> — the real console; picks by real clicks, the proposed checkboxes injected.
import { readFileSync } from 'node:fs';
const [WEB, OUT, PORT] = process.argv.slice(2);
const { chromium } = await import(`${WEB}/../../node_modules/playwright-core/index.mjs`);
const { installFixtures, installFixedDate } = await import(`${WEB}/ui-migration/fixtures.mjs`);
const { SESSION, WORKSPACE } = await import(`${WEB}/ui-migration/session-fixtures.mjs`);
const { answerListing } = await import(`${WEB}/ui-migration/session-listing-fixtures.mjs`);
const { uuidToBase62 } = await import(`${WEB}/../shared/dist/index.js`);
const fonts = '/mnt/tmp/band-glass-mock/fonts';
const T = (h) => new Date(Date.parse('2026-09-28T12:00:00Z') - h * 3600e3).toISOString();
const titles = ['Fix login redirect loop', 'Add CSV export to reports', 'Upgrade Prisma to 6.2', 'Draft release notes 0.1.261',
  'Investigate flaky runner test', 'Rename workspace settings', 'Clean up unused icons', 'Profile slow listing query'];
const mk = (i, life, base) => ({ ...SESSION, id: uuidToBase62(`0196e000-0000-7000-8000-0000000${base}${String(i).padStart(2, '0')}`),
  title: titles[i], lifecycleState: life, status: life === 'OPEN' ? 'AWAITING_INPUT' : 'COMPLETED', runState: 'AWAITING_INPUT',
  updatedAt: T(i * 5 + 1), lastTurnAt: T(i * 5 + 1), createdAt: T(i * 5 + 2), completedAt: life === 'OPEN' ? null : T(i * 5 + 1),
  deletedAt: life === 'TRASH' ? T(i * 7 + 1) : null });
const lists = { open: titles.map((_, i) => mk(i, 'OPEN', '001')), completed: titles.slice(0, 5).map((_, i) => mk(i, 'COMPLETED', '002')),
  trash: titles.slice(0, 6).map((_, i) => mk(i, 'TRASH', '003')) };
const all = Object.values(lists).flat();
const browser = await chromium.launch();
async function shot(name, { view = 'open', prep, wide = false } = {}) {
  if (process.env.ONLY && !process.env.ONLY.split(',').includes(name)) return;
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, baseURL: `http://127.0.0.1:${PORT}`, locale: 'en-US', timezoneId: 'Asia/Shanghai', deviceScaleFactor: 2 });
  await page.route('**/__mockfonts/**', (r) => r.fulfill({ body: readFileSync(`${fonts}/${r.request().url().split('/').pop()}`), contentType: 'font/ttf' }));
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }); const s = document.createElement('style'); s.textContent = "@font-face{font-family:BlinkMacSystemFont;src:url(/__mockfonts/Inter.ttf);font-weight:100 900}@font-face{font-family:'PingFang SC';src:url(/__mockfonts/NotoSansSC.ttf);font-weight:100 900}"; document.addEventListener('DOMContentLoaded', () => document.head.appendChild(s)); });
  await installFixedDate(page);
  await installFixtures(page, { theme: 'light' });
  await page.route('**/api/**', async (route) => {
    const u = new URL(route.request().url()); const path = u.pathname.replace(/^\/api/, '');
    if (route.request().method() !== 'GET') return route.fallback();
    if (path === '/sessions') return route.fulfill({ json: lists[u.searchParams.get('view') ?? 'open'] ?? lists.open });
    if (path === '/sessions/listing') return route.fulfill({ json: answerListing([...lists.open, ...lists.completed], [], u.searchParams) });
    const one = all.find((x) => path === `/sessions/${x.id}`);
    if (one) return route.fulfill({ json: one });
    if (/^\/sessions\/[^/]+\/events\/page$/.test(path)) return route.fulfill({ json: { events: [], hasMore: false } });
    return route.fallback();
  });
  await page.goto(`/workspaces/${WORKSPACE.id}`);
  await page.waitForSelector('.session-row', { timeout: 60000 });
  if (view !== 'open') {
    await page.getByRole('button', { name: /^Open/ }).first().click();
    await page.waitForTimeout(600); await page.getByRole('menuitem', { name: view === 'trash' ? /Trash/ : /Completed/ }).click({ timeout: 60000 });
    await page.waitForTimeout(800);
  }
  if (prep) { await page.waitForTimeout(1500); await prep(page); }
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/${name}.png`, clip: { x: 290, y: 30, width: 320, height: 560 } });
  await page.close();
}
const rows = (p) => p.locator('.session-row');
const pick = async (p, a = 1, b = 3) => { await rows(p).nth(a).click({ modifiers: ['Meta'] }); await rows(p).nth(b).click({ modifiers: ['Shift'] }); };
// The proposal: a row's leading icon becomes a checkbox on hover, and on every row while any is picked; the bar
// gains Gmail's tri-state checkbox in front of the count.
const CSS = `.session-icon .m-box,.m-box{width:16px;height:16px;box-sizing:border-box;border:1.5px solid var(--text-3);border-radius:4px;display:flex;align-items:center;justify-content:center;background:var(--bg-1,#fff)}
.m-box.on{background:var(--brand,#3b6cf6);border-color:var(--brand,#3b6cf6)}
.m-box.on::after{content:'';width:8px;height:4px;border:2px solid #fff;border-top:0;border-right:0;transform:translateY(-1px) rotate(-45deg)}
.m-box.some{background:var(--brand,#3b6cf6);border-color:var(--brand,#3b6cf6)}
.m-box.some::after{content:'';width:8px;height:2px;background:#fff;border-radius:1px}
.session-picked-bar .m-box{margin-right:2px}`;
async function boxes(p, { only, bar } = {}) {
  await p.addStyleTag({ content: CSS });
  await p.evaluate(({ only, bar }) => {
    [...document.querySelectorAll('.session-row')].forEach((r, i) => {
      if (only != null && i !== only) return;
      const icon = r.querySelector('.session-icon');
      if (!icon) return;
      icon.innerHTML = `<span class="m-box${r.classList.contains('picked') ? ' on' : ''}"></span>`;
    });
    const b = document.querySelector('.session-picked-bar');
    if (b && bar) b.insertAdjacentHTML('afterbegin', `<span class="m-box ${bar}"></span>`);
  }, { only, bar });
}
try {
  await shot('t1-today-hover', { prep: async (p) => { await rows(p).nth(2).hover(); } });
  await shot('p1-hover-checkbox', { prep: async (p) => { await rows(p).nth(2).hover(); await boxes(p, { only: 2 }); } });
  await shot('p2-picked', { prep: async (p) => { await pick(p); await p.mouse.move(5, 5); await boxes(p, { bar: 'some' }); } });
  await shot('p3-all', { prep: async (p) => { await pick(p, 0, 7); await p.mouse.move(5, 5); await boxes(p, { bar: 'on' }); } });
  await shot('p4-trash-picked', { view: 'trash', prep: async (p) => { await pick(p); await p.mouse.move(5, 5); await boxes(p, { bar: 'some' }); } });
} finally { await browser.close(); }
