// node render.mjs <abs html> <out png>. PW_CORE: playwright-core's index.mjs; MOCK_CHROME: a Chromium binary.
const { chromium } = await import(process.env.PW_CORE ?? 'playwright-core');
const [html, out, sel = '.board'] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.MOCK_CHROME, args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 2760, height: 1600 }, deviceScaleFactor: 1.5 });
await p.goto('file://' + html);
await p.evaluate(() => document.fonts.ready);
await p.locator(sel).first().screenshot({ path: out });
await b.close();
