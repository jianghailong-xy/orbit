// Renders each board to one PNG for each part. From src/web: node ../../docs/mocks/orbit-models/capture/render.mjs
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(join(process.cwd(), 'package.json'))('@playwright/test');
const dir = dirname(dirname(fileURLToPath(import.meta.url)));
const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const p = await b.newPage({ viewport: { width: 1600, height: 1200 }, deviceScaleFactor: 1.5 });
for (const board of ['01-first-message', '02-billing']) {
  await p.goto(`file://${dir}/${board}.html`, { waitUntil: 'load' });
  let i = 0;
  for (const part of await p.locator('section.b-part').all()) await part.screenshot({ path: `${dir}/${board}-${++i}.png` });
  console.log(board, i);
}
await b.close();
