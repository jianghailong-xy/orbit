// node capture.cjs <path to playwright>: draws each board of board.html to board-N.png.
const { chromium } = require(process.argv[2] ?? 'playwright');
(async () => {
  const browser = await chromium.launch({ args: ['--allow-file-access-from-files'] });
  const page = await browser.newPage({ viewport: { width: 1380, height: 900 }, deviceScaleFactor: 1.5 });
  await page.goto(`file://${__dirname}/board.html`);
  for (const n of [1, 2, 3, 4]) await page.locator(`#b${n}`).screenshot({ path: `${__dirname}/board-${n}.png` });
  await browser.close();
})();
