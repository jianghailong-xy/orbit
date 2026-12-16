// Renders a board HTML to PNG: node render.mjs <abs html> <out png>.
// PW_CORE: playwright-core's index.mjs; MOCK_CHROME: a Chromium binary.
const core = process.env.PW_CORE ?? '/opt/playwright-mcp/node_modules/playwright-core/index.mjs';
const { chromium } = await import(core);
const [html, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.MOCK_CHROME ?? '/usr/bin/chromium', args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 2440, height: 1600 }, deviceScaleFactor: 1.5 });
await p.goto('file://' + html);
await p.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map(i => i.decode())); });
await p.locator('.board').screenshot({ path: out });
await b.close();
