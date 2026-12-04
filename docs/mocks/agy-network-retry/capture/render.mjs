import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
const dir = resolve(process.argv[2]);
const TYPES = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.css': 'text/css' };
const server = createServer((req, res) => {
  const file = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ env: { ...process.env, FONTCONFIG_FILE: '/var/tmp/nwf-cap/fonts.conf' } });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
await page.goto(`http://127.0.0.1:${server.address().port}/01-board.html`);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(500);
for (const el of await page.locator('section.b-part').all()) {
  const id = await el.getAttribute('id');
  await el.screenshot({ path: join(dir, `board-${id.replace('part-', '')}.png`) });
  console.log('wrote', id);
}
await browser.close(); server.close();
