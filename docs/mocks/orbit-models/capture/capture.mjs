// Real web frames of the Orbit models prototype (prototype.patch) over the ui-migration fixtures and sample figures.
//   from src/web, after applying the patch and building @orbit/shared:  npx vite build --outDir <dist>
//   node ../../docs/mocks/orbit-models/capture/capture.mjs <dist> <framesDir> [name,name]
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const web = process.cwd();
const { answerListing } = await import(join(web, 'ui-migration/session-listing-fixtures.mjs'));
const { chromium } = createRequire(join(web, 'package.json'))('@playwright/test');
const { FIXTURE_IDS, installFixtures } = await import(join(web, 'ui-migration/fixtures.mjs'));
const { RUNNER, WORKSPACE, SESSION, SESSION_PATH, sessionApi, installSessionStream } = await import(join(web, 'ui-migration/session-fixtures.mjs'));
const [dist, out, only] = [resolve(process.argv[2]), resolve(process.argv[3]), process.argv[4]?.split(',')];
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const srv = createServer((q, r) => {
  let f = join(dist, decodeURIComponent(new URL(q.url, 'http://x').pathname));
  if (!existsSync(f) || statSync(f).isDirectory()) f = join(dist, 'index.html');
  r.writeHead(200, { 'content-type': T[extname(f)] ?? 'application/octet-stream' });
  r.end(readFileSync(f));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});

const WORDS = 'Add a dark mode toggle to the settings page';
const FREE = 'opencode/deepseek-v4.1-flash-free';
const ts = '2027-01-26T10:00:00.000Z', turnId = SESSION.id;
const engines = [{ engine: 'claude', installed: true, auth: 'no' }, { engine: 'codex', installed: true, auth: 'no' }, { engine: 'opencode', installed: true }];
const runner = { ...RUNNER, name: 'Orbit Cloud', engines };
const workspace = { ...WORKSPACE, name: 'my-app', lastProvider: 'opencode', provider: 'opencode', createdAt: ts };
const session = { ...SESSION, workspace, title: 'Dark mode toggle', provider: 'opencode', engine: 'opencode', providerBuiltin: true, model: FREE, freeTrial: true, createdAt: ts, updatedAt: ts, startedAt: ts, engineStartedAt: ts, lastTurnAt: ts };
const says = (seq, type, payload) => ({ seq, type, payload, turnId, ts });
const work = [says(1, 'user', { text: WORDS }),
  says(2, 'assistant', { text: "I'll put the toggle in **Appearance**, next to the font size. The page already reads its colours from CSS variables, so the toggle only has to set the theme and remember it." })];
const EVENTS = {
  done: [...work, says(3, 'assistant', { text: 'Done. The toggle is in `src/pages/Settings.tsx`, and the choice is kept for the next visit.' }), says(4, 'turn_end', {})],
  credit: [...work, says(3, 'error', { code: 'FREE_MODEL_UNAVAILABLE', model: FREE, message: 'credit' }), says(4, 'turn_end', {})],
  limit: [...work, says(3, 'error', { code: 'FREE_MODEL_UNAVAILABLE', model: FREE, message: 'limit' }), says(4, 'turn_end', {})],
};
const B = '/settings/billing';
const SHOTS = [
  ['page', { send: true, full: true }], ['card', { send: true }], ['card-connect', { send: true, connect: true }], ['card-dark', { send: true, theme: 'dark' }], ['card-phone', { send: true, w: 390, h: 760 }],
  ['running', { events: 'done' }], ['credit', { events: 'credit' }], ['credit-phone', { events: 'credit', w: 390, h: 760 }], ['limit', { events: 'limit' }],
  ['billing', { url: `${B}?s=m1`, h: 1240 }], ['billing-dark', { url: `${B}?s=m1`, h: 1240, theme: 'dark' }], ['billing-phone', { url: `${B}?s=m1`, w: 390, h: 1500 }],
  ...['mfree', 'mpaid', 'mlimit', 'mown'].map((s) => [`billing-${s.slice(1)}`, { url: `${B}?s=${s}`, h: 1700, page: true }]),
  ['dialog-keep', { url: `${B}?s=mfree&d=keep`, w: 800, h: 600 }], ['dialog-on', { url: `${B}?s=main&d=on`, w: 800, h: 480 }],
];
async function shot([name, o]) {
  const { w = 1160, h = 640, theme = 'light' } = o;
  const p = await b.newPage({ viewport: { width: o.url && !o.w ? 1280 : w, height: h }, deviceScaleFactor: 2, baseURL: `http://127.0.0.1:${srv.address().port}`, locale: 'en-US', timezoneId: 'UTC' });
  await p.clock.setFixedTime(new Date(ts));
  await installFixtures(p, { theme });
  if (!o.url) await installSessionStream(p);
  await p.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname.replace(/^\/api/, '');
    const json = (body) => r.fulfill({ json: body });
    if (path === '/users/me') return json({ id: FIXTURE_IDS.user, name: 'Mia Chen', email: 'mia@example.test', createdAt: '2026-01-02T00:00:00Z', avatarUpdatedAt: null, role: 'MEMBER',
      preferences: { theme, defaultPermissionMode: 'default' }, sandboxesAvailable: true, servicesAvailable: true });
    if (path === '/providers/mine' || path === '/terminals/requests') return json([]);
    if (o.url) return r.fallback();
    if (path === '/runners') return json([runner]);
    if (path === '/workspaces') return json([workspace]);
    if (path === '/free-model-trial') return json({ eligible: true, reason: null, consented: false, defaultModel: FREE, models: [{ id: FREE, label: 'DeepSeek V4.1 Flash', dataPolicy: 'NONE', isDefault: true }] });
    if (path === SESSION_PATH) return json(session);
    if (path === '/sessions') return json(o.events ? [session] : []);
    if (path === '/sessions/listing') return json(answerListing(o.events ? [session] : [], [], new URL(r.request().url()).searchParams));
    if (path === `${SESSION_PATH}/events/page`) return json({ events: EVENTS[o.events] ?? [], hasMore: false });
    if (await sessionApi(r)) return;
    return r.fallback();
  });
  try {
    await p.goto(o.url ?? (o.events ? SESSION_PATH : `/workspaces/${WORKSPACE.id}/new`));
    if (o.url) {
      await p.locator('.settings-header-title').waitFor({ timeout: 15000 });
      await p.getByText('Loading your workspace').waitFor({ state: 'hidden', timeout: 15000 });
    } else if (o.send) {
      await p.locator('.composer-field textarea').fill(WORDS, { timeout: 15000 });
      await p.keyboard.press('Enter');
      if (o.w) await p.locator('.composer-send, [aria-label="Send"]').first().click({ timeout: 2000 }).catch(() => {});
      await p.locator('.fmc').waitFor({ timeout: 8000 });
      if (o.connect) await p.getByRole('button', { name: 'Connect your own' }).click();
    } else await p.getByText(WORDS).last().waitFor({ timeout: 15000 });
    await p.locator('#boot').waitFor({ state: 'hidden', timeout: 15000 });
    await p.waitForTimeout(500);
  } catch (e) { console.log(name, 'FAILED', e.message.split('\n')[0]); }
  const box = o.page && await p.locator('.settings-page').boundingBox();
  // The flow's frames are the conversation column alone, so its words can be read on the board.
  const column = !o.url && !o.w && !o.full && { clip: { x: 602, y: 0, width: w - 602, height: h } };
  await p.screenshot({ path: join(out, `${name}.png`), ...column, ...(box && { clip: { x: box.x - 24, y: box.y - 20, width: box.width + 48, height: box.height + 40 } }) });
  console.log(name, await p.evaluate(() => document.documentElement.scrollWidth > innerWidth) ? 'OVERFLOWS' : 'ok');
  await p.close();
}
const todo = SHOTS.filter(([name]) => !only || only.includes(name));
await Promise.all([0, 1, 2, 3].map(async () => { while (todo.length) await shot(todo.shift()); }));
await b.close();
srv.close();
