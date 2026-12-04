// node capture.mjs <dist-dir> <out-prefix> [scene...]: Settings → Sandboxes over the sample data.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
const [dist, out, ...scenes] = process.argv.slice(2);
const tree = dist.includes('proto') ? '/var/tmp/sbx-mock/proto' : '/var/tmp/sbx-mock/today';
const { chromium } = await import('/mnt/tmp/band-glass-mock/node_modules/playwright-core/index.mjs');
const { installFixtures } = await import('/var/tmp/sbx-mock/today/src/web/ui-migration/fixtures.mjs');
const { NOW, SANDBOXES, USAGE, HISTORY } = await import('./data.mjs');
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  let file = join(dist, p);
  try { const body = await readFile(file); res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(200, { 'content-type': 'text/html' }); res.end(await readFile(join(dist, 'index.html'))); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const baseURL = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell',
  env: { ...process.env, FONTCONFIG_FILE: '/var/tmp/nwf-cap/fonts.conf' }, ignoreDefaultArgs: ['--hide-scrollbars'] });
const boxes = {};
for (const scene of scenes.length ? scenes : ['page']) {
  const width = scene === 'narrow' ? 420 : 1280;
  const page = await browser.newPage({ viewport: { width, height: 2400 }, deviceScaleFactor: 2, baseURL, locale: 'en-US', timezoneId: 'Asia/Shanghai' });
  await page.addInitScript((t) => {
    const O = Date;
    window.Date = new Proxy(O, { construct: (D, a) => Reflect.construct(D, a.length ? a : [t]), apply: () => new O(t).toString(), get: (D, k) => (k === 'now' ? () => t : Reflect.get(D, k)) });
  }, Date.parse(NOW));
  await installFixtures(page, { theme: 'light' });
  await page.route('**/api/**', async (route) => {
    const r = route.request(); const { pathname: p } = new URL(r.url());
    const json = (b) => route.fulfill({ status: 200, json: b });
    if (r.method() === 'GET' && p === '/api/users/me') {
      return json({ id: 'b4s3l1n3R3v13w3rUs3r01', name: 'Baseline Reviewer', email: 'reviewer@example.test', createdAt: '2026-09-01T00:00:00.000Z',
        avatarUpdatedAt: null, role: 'MEMBER', sandboxesAvailable: true,
        preferences: { theme: 'light', defaultPermissionMode: 'default', notifySessionFinished: true, notifyAgentMessage: true, enableOrchestration: true, sandboxesEnabled: true } });
    }
    if (p === '/api/sandboxes/account') return json(SANDBOXES);
    if (p === '/api/sandboxes/usage') return json(USAGE);
    const h = /^\/api\/sandboxes\/([^/]+)\/history$/.exec(p); if (h) return json(HISTORY(h[1]));
    return route.fallback();
  });
  await page.goto('/settings/sandboxes');
  await page.locator('#boot').waitFor({ state: 'detached' }).catch(() => {});
  await page.locator('.sandbox-account-row').first().waitFor();
  await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(500);
  if (scene === 'deleted') await page.locator('.sandbox-deleted-fold').click();
  if (scene === 'months') {
    await page.locator('.sandbox-fold', { hasText: ' more' }).click();
    await page.locator('.sandbox-month-row').first().click();
  }
  if (scene === 'trouble') {
    await page.getByRole('button', { name: /Every sandbox and its history/ }).click();
    await page.locator('.sandbox-account-row[data-sandbox-state="FAILED"]').getByRole('button', { name: 'History' }).click();
  }
  if (scene === 'menu') {
    const stopped = page.locator('.sandbox-account-row[data-sandbox-state="STOPPED"]').first();
    await stopped.getByRole('button', { name: /More for/ }).click();
    await page.getByRole('menuitem', { name: 'History' }).click();
    await page.waitForTimeout(300);
    await stopped.getByRole('button', { name: /More for/ }).click();
  }
  if (scene === 'today-history') await page.locator('.sandbox-account-row').nth(3).getByRole('button', { name: 'History' }).click();
  await page.waitForTimeout(400);
  const el = page.locator('.sandboxes-page');
  const box = await el.boundingBox();
  const pad = 24;
  const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: Math.min(width, box.width + 2 * pad), height: box.height + 2 * pad + (scene === 'menu' ? 0 : 0) };
  await page.screenshot({ path: `${out}-${scene}.png`, clip });
  boxes[scene] = { clip, rows: await page.$$eval('.sandbox-account-row, .sandbox-usage-month, .sandbox-deleted-fold, .sandbox-hero, .sandbox-fold, .sandbox-bill-total, .settings-section, .settings-card, [role=menu]', (els) => els.map((e) => { const b = e.getBoundingClientRect(); return { c: e.className, s: e.getAttribute('data-sandbox-state'), x: b.x, y: b.y, w: b.width, h: b.height }; })) };
  await page.close();
}
console.log(JSON.stringify(boxes));
await browser.close(); server.close();
