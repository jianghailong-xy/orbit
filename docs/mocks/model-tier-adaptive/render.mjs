// Renders board.html to one PNG per part (board-1.png …). From the repository root:
//   node docs/mocks/model-tier-adaptive/render.mjs <path to a node_modules/playwright>
// FONTCONFIG_FILE may point at a fonts.conf that maps the console's font stack to Inter and JetBrains Mono.
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(import.meta.url)(resolve(process.argv[2] ?? 'node_modules/playwright'));
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await browser.newPage({ viewport: { width: 1820, height: 1200 }, deviceScaleFactor: 2 });
const problems = [];
page.on('pageerror', (error) => problems.push(error.message));
page.on('requestfailed', (request) => problems.push(`failed: ${request.url()}`));
await page.goto(pathToFileURL(join(here, 'board.html')).href, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready.then(() => window.drawMarks()));
const parts = await page.$$('section.b-part');
for (const [index, part] of parts.entries()) {
  await part.screenshot({ path: join(here, `board-${index + 1}.png`) });
}
// Anything wider than its frame is cut off in the picture.
const overflow = await page.$$eval('.b-win, .b-card, .orbit-table-frame, .routing-report-scroll, section.b-part', (nodes) =>
  nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => `${n.closest('section').id} .${n.className} ${n.scrollWidth}>${n.clientWidth}`));
const chinese = await page.evaluate(() => (document.body.innerText.match(/[㐀-鿿]/g) ?? []).length);
await browser.close();
console.log(`parts: ${parts.length}`);
console.log(`page errors: ${problems.length ? problems.join('\n') : 'none'}`);
console.log(`overflowing: ${overflow.length ? overflow.join('\n') : 'none'}`);
console.log(`CJK characters: ${chinese}`);
if (problems.length || overflow.length || chinese) process.exit(1);
