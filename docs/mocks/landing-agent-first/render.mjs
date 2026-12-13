// Renders board.html to board.png. Run from this folder after `python3 gen.py`:
//   node render.mjs            (fonts: $FONTS, default /mnt/tmp/band-glass-mock/fonts)
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const fonts = process.env.FONTS ?? '/mnt/tmp/band-glass-mock/fonts';
const { chromium } = await import(path.join(here, '../../../node_modules/playwright-core/index.mjs'));
const b = await chromium.launch({ args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 1880, height: 1200 }, deviceScaleFactor: 2 });
p.on('console', (m) => console.log(m.text()));
await p.goto('file://' + path.join(here, 'board.html'));
await p.addStyleTag({ content: `
@font-face{font-family:Inter;src:url(file://${fonts}/Inter.ttf);font-weight:100 900}
@font-face{font-family:BlinkMacSystemFont;src:url(file://${fonts}/Inter.ttf);font-weight:100 900}
@font-face{font-family:'Noto Sans SC';src:url(file://${fonts}/NotoSansSC.ttf);font-weight:100 900}
@font-face{font-family:'JetBrains Mono';src:url(file://${fonts}/JetBrainsMono.ttf);font-weight:100 900}` });
await p.evaluate(async () => { await Promise.all([...document.fonts].map((f) => f.load())); await document.fonts.ready; });
console.log(await p.evaluate(() => [...new Set([...document.fonts].map((f) => `${f.family}:${f.status}`))].join(' ')));
await p.evaluate(() => window.drawMarks && window.drawMarks());
await p.locator('.board').screenshot({ path: path.join(here, 'board.png') });
await b.close();
