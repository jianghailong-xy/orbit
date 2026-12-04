// node render.mjs <board dir> <board.html> : writes <board>-N.png for each section.b-part.
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
const [dirArg, html] = process.argv.slice(2);
const dir = resolve(dirArg);
const types = { '.html': 'text/html', '.png': 'image/png', '.json': 'application/json' };
const server = createServer((req, res) => {
  const file = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1760, height: 1200 }, deviceScaleFactor: 2 });
await page.goto(`http://127.0.0.1:${server.address().port}/${html}`);
await page.evaluate(() => window.drawMarks?.());
await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
const parts = await page.locator('section.b-part').all();
for (let i = 0; i < parts.length; i++) {
  const out = join(dir, html.replace(/\.html$/, `-${i + 1}.png`));
  await parts[i].screenshot({ path: out });
  console.log(out);
}
await browser.close(); server.close();
