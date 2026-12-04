// node render.mjs <board.html> <out.png>: renders .board at 2x with Inter / Noto Sans SC / JetBrains Mono.
const K = "/mnt/tmp/band-glass-mock";
const { chromium } = await import(`${K}/node_modules/playwright-core/index.mjs`);
const [html, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: "/root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell", args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 2200, height: 1600 }, deviceScaleFactor: 2 });
await p.goto('file://' + html);
await p.addStyleTag({ content: `
@font-face{font-family:Inter;src:url(file://${K}/fonts/Inter.ttf);font-weight:100 900}
@font-face{font-family:'Noto Sans SC';src:url(file://${K}/fonts/NotoSansSC.ttf);font-weight:100 900}
@font-face{font-family:'JetBrains Mono';src:url(file://${K}/fonts/JetBrainsMono.ttf);font-weight:100 900}` });
await p.evaluate(async () => { await Promise.all([...document.fonts].map(f => f.load())); await document.fonts.ready; await Promise.all([...document.images].map(i => i.decode())); });
await p.locator('.board').screenshot({ path: out });
// One PNG per row as well, easier to read on a phone.
const rows = p.locator('.board > .row');
for (let i = 0; i < await rows.count(); i++) await rows.nth(i).screenshot({ path: out.replace(/\.png$/, `-part${i + 1}.png`) });
await b.close();
