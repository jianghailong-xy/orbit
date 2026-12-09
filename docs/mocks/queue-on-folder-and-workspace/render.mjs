const { chromium } = await import('/mnt/tmp/band-glass-mock/node_modules/playwright-core/index.mjs');
const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 1240, height: 900 }, deviceScaleFactor: 2 });
await p.goto('file://' + process.argv[2]);
await p.evaluate(async () => { for (const f of document.fonts) await f.load(); await document.fonts.ready; });
await p.locator('.board').screenshot({ path: process.argv[3] });
await b.close();
