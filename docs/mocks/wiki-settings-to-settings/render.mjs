// Renders a board's .board element to a PNG: node render.mjs <abs html> <abs png>
const { chromium } = await import('/opt/playwright-mcp/node_modules/playwright-core/index.mjs');
const [html, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: '/usr/bin/chromium' });
const p = await b.newPage({ viewport: { width: 2400, height: 1600 }, deviceScaleFactor: 2 });
await p.goto('file://' + html);
await p.evaluate(() => document.fonts.ready);
await p.locator('.board').screenshot({ path: out, timeout: 180000 });
await b.close();
