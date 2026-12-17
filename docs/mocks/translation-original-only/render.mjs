// Renders 01-board.html to 01-board.png: PW=<playwright module dir> [CHROME=<chromium>] node render.mjs
const pw = await import(process.env.PW); const { chromium } = pw.default ?? pw;
const dir = new URL('.', import.meta.url).pathname;
const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const p = await b.newPage({ viewport: { width: 1660, height: 1200 }, deviceScaleFactor: 2 });
await p.goto('file://' + dir + '01-board.html');
await p.evaluate(() => document.fonts.ready);
await p.locator('.board').screenshot({ path: dir + '01-board.png', timeout: 60000 });
await b.close();
