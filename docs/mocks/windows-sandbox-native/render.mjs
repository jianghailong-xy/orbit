import { chromium } from '/root/.orbit/worktrees/01a1b526-5a6e-749f-8602-e9a88d10a688/node_modules/playwright/index.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const [dir, board, prefix] = process.argv.slice(2);
const files = [];
(function walk(d, rel) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p, rel + f + '/') : files.push(rel + f); } })(dir, '');
const server = http.createServer((req, res) => {
  const p = path.join(dir, decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(dir) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': p.endsWith('.html') ? 'text/html; charset=utf-8' : p.endsWith('.png') ? 'image/png' : 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}).listen(0);
const port = server.address().port;
const browser = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell', env: { ...process.env, FONTCONFIG_FILE: '/var/tmp/nwf-cap/fonts.conf' } });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1.5 });
await page.addInitScript((f) => { window.BOARD_FILES = f; }, files);
await page.goto(`http://127.0.0.1:${port}/${board}`, { waitUntil: 'networkidle' });
await page.evaluate(() => Promise.all([...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));
const parts = await page.$$('section.b-part');
let n = 0;
for (const p of parts) { n++; await p.screenshot({ path: path.join(dir, `${prefix}-part${n}.png`) }); }
console.log('parts', n);
await browser.close(); server.close();
