// node capture.mjs <web dir> <out> <port>
import { readFileSync } from 'node:fs';
const [WEB, OUT, PORT] = process.argv.slice(2);
const { chromium } = await import(`${WEB}/../../node_modules/playwright-core/index.mjs`);
const { installFixtures, installFixedDate } = await import(`${WEB}/ui-migration/fixtures.mjs`);
const { SESSION, WORKSPACE, RUNNER } = await import(`${WEB}/ui-migration/session-fixtures.mjs`);
const { answerListing } = await import(`${WEB}/ui-migration/session-listing-fixtures.mjs`);
const { uuidToBase62 } = await import(`${WEB}/../shared/dist/index.js`);
const fonts = '/mnt/tmp/band-glass-mock/fonts';
const T = (h) => new Date(Date.parse('2026-09-28T12:00:00Z') - h * 3600e3).toISOString();
const titles = ['Fix login redirect loop', 'Add CSV export to reports', 'Upgrade Prisma to 6.2', 'Draft release notes 0.1.261',
  'Investigate flaky runner test', 'Rename workspace settings', 'Clean up unused icons', 'Profile slow listing query'];
const mk = (i, life) => ({ ...SESSION, id: uuidToBase62(`0196e000-0000-7000-8000-0000000001${String(i).padStart(2, '0')}`),
  title: titles[i], lifecycleState: life, status: life === 'TRASH' ? 'COMPLETED' : 'AWAITING_INPUT', runState: 'AWAITING_INPUT',
  updatedAt: T(i * 5 + 1), lastTurnAt: T(i * 5 + 1), createdAt: T(i * 5 + 2), deletedAt: life === 'TRASH' ? T(i * 7 + 1) : null });
const open = titles.map((_, i) => mk(i, 'OPEN'));
const trash = titles.slice(0, 6).map((_, i) => mk(i, 'TRASH'));
const browser = await chromium.launch();
async function shot(name, { view = 'open', theme = 'light', width = 1280, prep } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 760 }, baseURL: `http://127.0.0.1:${PORT}`, locale: 'en-US', timezoneId: 'Asia/Shanghai', deviceScaleFactor: 2 });
  await page.route('**/__mockfonts/**', (r) => r.fulfill({ body: readFileSync(`${fonts}/${r.request().url().split('/').pop()}`), contentType: 'font/ttf' }));
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }); const s = document.createElement('style'); s.textContent = "@font-face{font-family:BlinkMacSystemFont;src:url(/__mockfonts/Inter.ttf);font-weight:100 900}@font-face{font-family:'PingFang SC';src:url(/__mockfonts/NotoSansSC.ttf);font-weight:100 900}"; document.addEventListener('DOMContentLoaded', () => document.head.appendChild(s)); });
  await installFixedDate(page);
  await installFixtures(page, { theme });
  await page.route('**/api/**', async (route) => {
    const u = new URL(route.request().url()); const path = u.pathname.replace(/^\/api/, '');
    if (route.request().method() !== 'GET') return route.fallback();
    if (path === '/sessions') { const v = u.searchParams.get('view'); return route.fulfill({ json: v === 'trash' ? trash : open }); }
    if (path === '/sessions/listing') return route.fulfill({ json: answerListing([...open], [], u.searchParams) });
    return route.fallback();
  });
  await page.goto(`/workspaces/${WORKSPACE.id}`);
  await page.waitForSelector('.session-row', { timeout: 60000 });
  if (view === 'trash') {
    await page.getByRole('button', { name: /^Open/ }).first().click();
    await page.getByRole('menuitem', { name: /Trash/ }).click();
    await page.waitForTimeout(800);
  }
  if (prep) await prep(page);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  await page.close();
}

const CSS = `.session-row.m-sel{background:var(--brand-tint)}
.m-bar{display:flex;align-items:center;gap:6px;height:40px;padding:0 5px 0 10px;margin:0 0 4px;border-radius:10px;background:var(--brand-tint);color:var(--text-1);font-size:14px}
.m-bar b{font-weight:600;flex:1;white-space:nowrap}
.m-bar .orbit-button{height:28px;padding:0 8px;font-size:13px}
.m-trashline{display:flex;align-items:center;justify-content:space-between;padding:2px 4px 6px;font-size:13px;color:var(--text-3)}
.m-trashline a{color:var(--danger, #e5484d);cursor:pointer}`;
const btn = (label, kind = 'default') => `<button type="button" class="orbit-button orbit-button-${kind === 'danger' ? 'primary' : 'default'} orbit-button-middle${kind === 'danger' ? ' orbit-button-danger' : ''}"><span>${label}</span></button>`;
async function select(p, idx, bar) {
  await p.addStyleTag({ content: CSS });
  await p.evaluate(({ idx, bar }) => {
    const rows = [...document.querySelectorAll('.session-row')];
    idx.forEach((i) => rows[i].classList.add('m-sel'));
    const s = document.querySelector('.session-search');
    if (bar) s.outerHTML = bar;
  }, { idx, bar });
}
const MODAL = (title, body, ok) => async (p) => {
  await p.locator('.session-row').first().click({ button: 'right' }); await p.waitForTimeout(400);
  await p.getByRole('menuitem', { name: /Delete Permanently/ }).click(); await p.waitForTimeout(700);
  await p.evaluate(({ title, body, ok }) => {
    const d = document.querySelector('.orbit-confirm');
    const t = d.querySelector('.orbit-overlay-title'); t.lastChild.textContent = title;
    d.querySelector('.orbit-overlay-description').innerHTML = body;
    d.querySelector('.orbit-button-danger span').textContent = ok;
  }, { title, body, ok });
};
try {
  if (process.env.STEP === 'before') {
    await shot('before-open');
    await shot('before-trash', { view: 'trash' });
  } else {
    // ② Open: rows 1..3 picked with a click then shift-click
    await shot('p1-open-selected', { prep: (p) => select(p, [1, 2, 3], `<div class="m-bar"><b>3 selected</b>${btn('Move to Trash', 'danger')}${btn('Done')}</div>`) });
    // ③ Trash: two picked
    const trashLine = `<div class="m-trashline"><span>6 sessions in Trash</span><a>Empty Trash…</a></div>`;
    await shot('p2-trash-empty-entry', { view: 'trash', prep: async (p) => { await select(p, [], null); await p.evaluate((h) => document.querySelector('.session-search').insertAdjacentHTML('afterend', h), trashLine); } });
    await shot('p3-trash-selected', { view: 'trash', prep: (p) => select(p, [0, 2, 3], `<div class="m-bar"><b>3 selected</b>${btn('Move to Open')}${btn('Delete…', 'danger')}</div>`) });
    await shot('p4-trash-purge-confirm', { view: 'trash', prep: async (p) => { await MODAL('Delete 3 sessions permanently?', 'These 3 sessions and their full transcripts will be permanently deleted. This cannot be undone.', 'Delete permanently')(p); await select(p, [0, 2, 3], `<div class="m-bar"><b>3 selected</b>${btn('Move to Open')}${btn('Delete…', 'danger')}</div>`); } });
    await shot('p5-empty-confirm', { view: 'trash', prep: async (p) => { await MODAL('Empty Trash?', 'All 6 sessions in Trash in <b>Orbit baseline</b> and their full transcripts will be permanently deleted. <b>They cannot be recovered.</b>', 'Empty Trash')(p); await p.addStyleTag({ content: CSS }); await p.evaluate((h) => document.querySelector('.session-search').insertAdjacentHTML('afterend', h), trashLine); } });
  }
} finally { await browser.close(); }
