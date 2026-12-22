// Renders 01-board.html to one PNG per part, and checks that no drawn text is clipped or runs out of its frame.
//   node render.mjs <board dir> <tree with node_modules> <dir with unpacked @fontsource-variable/{roboto,jetbrains-mono}>
import http from 'node:http';
import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const [dir, tree, fonts] = process.argv.slice(2).map((p) => resolve(p));
const { chromium } = await import(pathToFileURL(join(tree, 'node_modules/@playwright/test/index.mjs')));
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', png: 'image/png' };
const server = http.createServer((req, res) => {
  const p = join(dir, decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(dir) || !existsSync(p)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[p.split('.').pop()] ?? 'application/octet-stream' });
  createReadStream(p).pipe(res);
}).listen(0);
const face = (family, pkg) => {
  const files = join(fonts, pkg, 'files');
  const file = readdirSync(files).find((f) => f.endsWith('-latin-wght-normal.woff2'));
  return `@font-face{font-family:"${family}";font-weight:100 900;src:url(data:font/woff2;base64,${readFileSync(join(files, file)).toString('base64')})}`;
};
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1.5 });
const missing = [];
page.on('response', (r) => r.status() >= 400 && !r.url().endsWith('favicon.ico') && missing.push(r.url()));
await page.goto(`http://127.0.0.1:${server.address().port}/01-board.html`, { waitUntil: 'networkidle' });
await page.addStyleTag({ content: face('Roboto', 'roboto') + face('JetBrains Mono', 'jetbrains-mono') });
await page.evaluate(async () => { await Promise.all(['Roboto', 'JetBrains Mono'].flatMap((f) => [400, 500, 600].map((w) => document.fonts.load(`${w} 13px "${f}"`)))); await document.fonts.ready; });
const faults = await page.evaluate(() => [...document.querySelectorAll('.n')].flatMap((n) => {
  const f = n.getBoundingClientRect();
  return [...n.querySelectorAll('*')].filter((el) => !el.closest('svg')).flatMap((el) => {
    const b = el.getBoundingClientRect();
    const out = b.right > f.right + 0.5 || b.left < f.left - 0.5 || b.bottom > f.bottom + 0.5 || b.top < f.top - 0.5;
    return out ? [`${n.dataset.frame}: ${el.className} "${el.textContent.slice(0, 40)}"`] : [];
  });
}));
let i = 0;
for (const part of await page.$$('section.b-part')) await part.screenshot({ path: join(dir, `01-board-part${++i}.png`) });
const frames = await page.$$eval('.n', (all) => all.map((n) => n.dataset.frame));
await browser.close(); server.close();
console.log(JSON.stringify({ parts: i, frames: frames.length, missing, faults }, null, 1));
if (missing.length || faults.length) process.exitCode = 1;
