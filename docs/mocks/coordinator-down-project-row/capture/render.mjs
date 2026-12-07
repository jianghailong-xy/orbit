// One PNG per `section.b-part` of ../board.html, written beside it as board-<n>.png.
//   PLAYWRIGHT=<.../node_modules/playwright/index.mjs> FONTS_DIR=<dir with Inter.ttf, Roboto-*.ttf> node render.mjs
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = await import(process.env.PLAYWRIGHT);
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.ttf': 'font/ttf' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = url.startsWith('/_fonts/') ? path.join(process.env.FONTS_DIR ?? '', path.basename(url)) : path.join(ROOT, url);
  if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1380, height: 900 }, deviceScaleFactor: 2 });
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));
page.on('response', (r) => r.status() >= 400 && !r.url().endsWith('favicon.ico') && problems.push(`${r.status()} ${r.url()}`));
await page.goto(`http://127.0.0.1:${server.address().port}/board.html`);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(500);
const parts = page.locator('section.b-part');
for (let i = 0; i < await parts.count(); i += 1) await parts.nth(i).screenshot({ path: `${ROOT}/board-${i + 1}.png` });
console.log(`${await parts.count()} parts; problems: ${problems.length ? problems.join(' | ') : 'none'}`);
await browser.close();
server.close();
