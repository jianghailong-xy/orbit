// Real web frames of the Billing prototype (prototype.patch), over the ui-migration fixtures and sample sandboxes.
//   from src/web, after applying the patch:  npx vite build --outDir <dist>
//   node ../../docs/mocks/account-billing/capture/capture.mjs <dist> <framesDir> [name,name]
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const web = process.cwd();
const { chromium } = createRequire(join(web, 'package.json'))('@playwright/test');
const { FIXTURE_IDS, installFixtures } = await import(join(web, 'ui-migration/fixtures.mjs'));
const [dist, out, only] = [resolve(process.argv[2]), resolve(process.argv[3]), process.argv[4]?.split(',')];
const cap = JSON.parse(readFileSync(join(web, 'src/test/sandboxMacosPayloads.json'), 'utf8')).runningAndQueued;
const asOf = Date.parse(cap.usage.asOf);
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const srv = createServer((q, r) => {
  let f = join(dist, decodeURIComponent(new URL(q.url, 'http://x').pathname));
  if (!existsSync(f) || statSync(f).isDirectory()) f = join(dist, 'index.html');
  r.writeHead(200, { 'content-type': T[extname(f)] ?? 'application/octet-stream' });
  r.end(readFileSync(f));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const B = '/settings/billing', S = '/settings/sandboxes';
const SHOTS = [
  ['main', `${B}?s=main`, { h: 1010 }], ['main-dark', `${B}?s=main`, { h: 1010, theme: 'dark' }],
  ['main-phone', `${B}?s=main`, { w: 390, h: 1180 }],
  ...['card', 'renew', 'late', 'empty', 'free', 'team', 'member'].map((s) => [s, `${B}?s=${s}`, { page: true }]),
  ['add', `${B}?s=main&d=add`, { w: 800, h: 560 }], ['other', `${B}?s=renew&d=other`, { w: 800, h: 560 }],
  ['start', `${B}?s=free&d=start`, { w: 800, h: 560 }],
  ['sandboxes-low', `${S}?s=low`, { h: 640 }], ['sandboxes-empty', `${S}?s=empty`, { h: 640 }],
];
async function shot([name, url, { w = 1280, h = 1500, theme = 'light', page = false }]) {
  const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2, baseURL: `http://127.0.0.1:${srv.address().port}`, locale: 'en-US', timezoneId: 'UTC' });
  await installFixtures(p, { theme });
  await p.route('**/api/{users/me,providers/mine,terminals/requests}', (r) => r.fulfill({ json: new URL(r.request().url()).pathname !== '/api/users/me' ? [] : {
    id: FIXTURE_IDS.user, name: 'Reviewer', email: 'reviewer@example.test', createdAt: '2026-01-02T00:00:00Z', avatarUpdatedAt: null, role: 'MEMBER',
    preferences: { theme, defaultPermissionMode: 'default' }, sandboxesAvailable: true, servicesAvailable: true } }));
  await p.route('**/api/sandboxes**', (r) => {
    const u = new URL(r.request().url());
    if (u.pathname.endsWith('/usage')) return r.fulfill({ json: cap.usage });
    return r.fulfill({ json: u.pathname.endsWith('/account/page') ? cap.all : [] });
  });
  await p.goto(url);
  await p.locator('.settings-header-title').waitFor({ timeout: 20000 });
  await p.getByText('Loading your workspace').waitFor({ state: 'hidden', timeout: 20000 });
  await p.waitForTimeout(400);
  const box = page && await p.locator('.settings-page').boundingBox();
  await p.screenshot({ path: join(out, `${name}.png`), ...(box && { clip: { x: box.x - 24, y: box.y - 20, width: box.width + 48, height: box.height + 40 } }) });
  const wide = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  console.log(name, wide ? 'OVERFLOWS' : 'ok');
  await p.close();
}
const todo = SHOTS.filter(([name]) => !only || only.includes(name));
await Promise.all([0, 1, 2, 3].map(async () => { while (todo.length) await shot(todo.shift()); }));
await b.close();
srv.close();
