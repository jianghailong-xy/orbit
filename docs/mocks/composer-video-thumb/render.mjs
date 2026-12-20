// Renders 01-board.html to 01-board.png. PW_CORE: a playwright-core checkout; MOCK_CHROME: a Chromium binary.
const { chromium } = await import(`${process.env.PW_CORE ?? '/home/orbit/orbit/node_modules/playwright-core'}/index.mjs`);
const [html, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.MOCK_CHROME ?? '/usr/bin/chromium' });
const p = await b.newPage({ viewport: { width: 1880, height: 1400 }, deviceScaleFactor: 2 });
await p.goto('file://' + html);
await p.evaluate(async () => { await document.fonts.ready; });
await p.locator('.board').screenshot({ path: out });
await b.close();
