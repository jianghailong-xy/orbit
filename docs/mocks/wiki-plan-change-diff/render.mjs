// node render.mjs <board.html> <out.png>   (CHROMIUM=/path/to/chrome to override the browser)
const pw = process.env.PW || 'playwright-core';
const { chromium } = await import(pw);
const b = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2 });
await p.goto('file://' + process.argv[2]);
await p.evaluate(async () => { await document.fonts.ready; });
await p.locator('.board').screenshot({ path: process.argv[3] });
await b.close();
