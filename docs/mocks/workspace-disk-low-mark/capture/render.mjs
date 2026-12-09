// node render.mjs → ../board.png (needs the board kit at K: playwright-core + fonts)
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const K = '/mnt/tmp/band-glass-mock';
const { chromium } = await import(`${K}/node_modules/playwright-core/index.mjs`);
const dir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1800, height: 1600 }, deviceScaleFactor: 2 });
await p.goto('file://' + path.join(dir, 'board.html'));
await p.addStyleTag({ content: `@font-face{font-family:Inter;src:url(file://${K}/fonts/Inter.ttf);font-weight:100 900}` });
await p.evaluate(async () => { await Promise.all([...document.fonts].map(f => f.load())); await document.fonts.ready; });
await p.locator('.board').screenshot({ path: path.join(dir, 'board.png') });
await b.close();
