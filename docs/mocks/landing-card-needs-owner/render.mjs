const K = '/mnt/tmp/band-glass-mock';
const { chromium } = await import('/root/.orbit/worktrees/01a26995-094d-7734-b62d-2d244a8499dd/node_modules/playwright-core/index.mjs');
const [html, out, w = '1600'] = process.argv.slice(2);
const b = await chromium.launch({ args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: Number(w), height: 1200 }, deviceScaleFactor: 2 });
await p.goto('file://' + html);
await p.addStyleTag({ content: `
@font-face{font-family:Inter;src:url(file://${K}/fonts/Inter.ttf);font-weight:100 900}
@font-face{font-family:BlinkMacSystemFont;src:url(file://${K}/fonts/Inter.ttf);font-weight:100 900}
@font-face{font-family:'PingFang SC';src:url(file://${K}/fonts/NotoSansSC.ttf);font-weight:100 900}
@font-face{font-family:'Noto Sans SC';src:url(file://${K}/fonts/NotoSansSC.ttf);font-weight:100 900}
@font-face{font-family:'JetBrains Mono';src:url(file://${K}/fonts/JetBrainsMono.ttf);font-weight:100 900}` });
await p.evaluate(async () => { await Promise.all([...document.fonts].map(f => f.load())); await document.fonts.ready; });
console.log(await p.evaluate(() => [...new Set([...document.fonts].map(f => f.family + ':' + f.status))].join(' ')));
await p.evaluate(() => window.drawMarks && window.drawMarks());
await p.on('console', m => console.log(m.text()));
await p.locator('.board').screenshot({ path: out });
await b.close();
