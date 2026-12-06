// Renders 01-board.html to 01-board.png with Inter / Noto Sans SC / JetBrains Mono from the kit (MOCK_KIT).
// Usage: node docs/mocks/drive-list-download/render.mjs $PWD/docs/mocks/drive-list-download/01-board.html $PWD/docs/mocks/drive-list-download/01-board.png
const K = process.env.MOCK_KIT ?? '/mnt/tmp/band-glass-mock';
const { chromium } = await import(`${K}/node_modules/playwright-core/index.mjs`);
const [html, out] = process.argv.slice(2);
const b = await chromium.launch({
  executablePath: process.env.MOCK_CHROME ?? '/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  args: ['--allow-file-access-from-files', '--no-sandbox'],
});
const p = await b.newPage({ viewport: { width: 1760, height: 1200 }, deviceScaleFactor: 2 });
await p.goto('file://' + html);
await p.addStyleTag({
  content: `
@font-face{font-family:Inter;src:url(file://${K}/fonts/Inter.ttf);font-weight:100 900}
@font-face{font-family:'Noto Sans SC';src:url(file://${K}/fonts/NotoSansSC.ttf);font-weight:100 900}
@font-face{font-family:'JetBrains Mono';src:url(file://${K}/fonts/JetBrainsMono.ttf);font-weight:100 900}`,
});
await p.evaluate(async () => {
  await Promise.all([...document.fonts].map((f) => f.load()));
  await document.fonts.ready;
});
await p.locator('.board').screenshot({ path: out });
await b.close();
