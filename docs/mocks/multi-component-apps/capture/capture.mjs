// Real web frames of the prototype. From src/web, after applying ../prototype.patch: npx vite build --outDir <dist>
// then: node ../../docs/mocks/multi-component-apps/capture/capture.mjs <dist> ../../docs/mocks/multi-component-apps/frames
// The built page instead, in light, dark and phone: the same, from an unpatched build, with `built` as a third argument.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const web = process.cwd();
const { chromium } = createRequire(join(web, 'package.json'))('@playwright/test');
const { FIXTURE_IDS, PATHS, installFixtures } = await import(join(web, 'ui-migration/fixtures.mjs'));
const [dist, out] = [resolve(process.argv[2]), resolve(process.argv[3])];
const built = process.argv[4] === 'built' ? await import('./built.mjs') : null;
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const srv = createServer((q, r) => {
  let f = join(dist, decodeURIComponent(new URL(q.url, 'http://x').pathname));
  if (!existsSync(f) || statSync(f).isDirectory()) f = join(dist, 'index.html');
  r.writeHead(200, { 'content-type': T[extname(f)] ?? 'application/octet-stream' }); r.end(readFileSync(f));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const days = Array.from({ length: 27 }, (_, i) => ({ day: `2026-12-${String(i + 1).padStart(2, '0')}`, coreHours: i < 19 ? 0 : [6, 6, 6, 8, 10, 12, 12, 12][i - 19], sandboxes: 0, services: 3 }));
const usage = { asOf: '2026-12-27T15:54:00.000Z', months: [{ month: '2026-12', coreHours: 72, sandboxes: [], services: built ? [['wikids', 41.5], ['status-page', 18.2], ['webhook-relay', 12.3]].map(([serviceId, coreHours]) => ({ serviceId, coreHours })) : [], days }], sandboxes: [], services: [], days };
const services = [500, 250, 250].map((cpuMillis, i) => ({ id: `s${i}`, name: `s${i}`, state: 'RUNNING', cpuMillis, memoryMiB: cpuMillis * 4, diskGiB: 4, visibility: 'owner', secrets: [], requiredSecrets: [] }));
const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const B = '/settings/services';
const frames = built ? built.FRAMES(PATHS.session).map(([name, o]) => [name, o.url ?? B, o]) : [
  ['list', `${B}?s=list`, { h: 1130 }], ['list-phone', `${B}?s=list`, { w: 390, h: 1330 }],
  ['app', `${B}?s=app`, { h: 1240 }], ['app-dark', `${B}?s=app`, { h: 1240, theme: 'dark' }],
  ['rollback', `${B}?s=rollback`, { h: 1240 }],
  ['restore', `${B}?s=list&d=restore`, { w: 800, h: 780 }], ['delete', `${B}?s=list&d=delete`, { w: 800, h: 780 }],
  ['card', `${B}?s=card`, { card: true }],
];
const frame = async ([name, url, o = {}]) => {

  const { w = 1280, h = 900, theme = 'light', card, act, phone } = o;
  const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2, baseURL: `http://127.0.0.1:${srv.address().port}`, locale: 'en-US', timezoneId: 'UTC', ...(phone && { isMobile: true, hasTouch: true }) });
  if (built) await p.clock.setFixedTime(built.NOW);
  p.on('pageerror', (e) => console.log(name, 'PAGEERROR', e.message));
  await installFixtures(p, { theme });
  await p.route('**/api/{users/me,providers/mine,terminals/requests}', (r) => r.fulfill({ json: new URL(r.request().url()).pathname !== '/api/users/me' ? [] : {
    id: FIXTURE_IDS.user, name: 'Reviewer', email: 'reviewer@example.test', createdAt: '2026-01-02T00:00:00Z', avatarUpdatedAt: null, role: 'MEMBER',
    preferences: { theme, defaultPermissionMode: 'default', servicesEnabled: true }, sandboxesAvailable: true, servicesAvailable: true } }));
  await p.route('**/api/services**', (r) => r.fulfill({ json: new URL(r.request().url()).pathname.endsWith('/usage') ? usage : services }));
  if (built) {
    await built.routes(p, o);
    await p.route('**/api/services/usage**', (r) => r.fulfill({ json: usage }));
  }
  await p.goto(url);
  await p.locator(built && card ? '.approval-card' : '.settings-header-title').first().waitFor({ timeout: 20000 });
  await p.getByText('Loading your workspace').waitFor({ state: 'hidden', timeout: 20000 });
  if (act) await act(p);
  await p.waitForTimeout(700);
  const target = card ? p.locator(built ? '.approval-card' : '.app-approval').first() : p;
  await target.screenshot({ path: join(out, `${name}.png`) });
  console.log(name, await p.evaluate(() => document.documentElement.scrollWidth > innerWidth) ? 'OVERFLOWS' : 'ok');
  await p.close();
};
// A few pages at a time: one after another they take minutes.
await Promise.all(Array.from({ length: 6 }, async () => { while (frames.length) await frame(frames.shift()); }));
await b.close(); srv.close();
