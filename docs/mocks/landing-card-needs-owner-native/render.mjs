// Renders each section.b-part of board.html to part-N.png (2x). Usage: node render.mjs
// Fonts: Inter / Noto Sans SC / JetBrains Mono from K; playwright-core from any worktree whose
// browsers.json matches the chromium in ~/.cache/ms-playwright (1.65.1 ↔ headless shell 1255 on 12-14).
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const K = process.env.FONT_DIR || '/mnt/tmp/band-glass-mock/fonts';
const PW = process.env.PW || '/root/.orbit/worktrees/01a23ef1-6a72-722a-8830-424eb813c3c4/node_modules/playwright-core/index.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const { chromium } = await import(PW);
const b = await chromium.launch({ args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 2400, height: 1400 }, deviceScaleFactor: 2 });
p.on('console', (m) => console.log('console:', m.text()));
p.on('pageerror', (e) => { console.error('pageerror:', e.message); process.exitCode = 1; });
await p.goto('file://' + join(here, 'board.html'));
await p.addStyleTag({ content: `
@font-face{font-family:Inter;src:url(file://${K}/Inter.ttf);font-weight:100 900}
@font-face{font-family:Roboto;src:url(file://${K}/Inter.ttf);font-weight:100 900}
@font-face{font-family:'Noto Sans SC';src:url(file://${K}/NotoSansSC.ttf);font-weight:100 900}
@font-face{font-family:'JetBrains Mono';src:url(file://${K}/JetBrainsMono.ttf);font-weight:100 900}` });
await p.evaluate(async () => { await Promise.all([...document.fonts].map((f) => f.load())); await document.fonts.ready; });
console.log(await p.evaluate(() => [...new Set([...document.fonts].map((f) => f.family + ':' + f.status))].join(' ')));
const parts = await p.locator('section.b-part').all();
for (let i = 0; i < parts.length; i++) {
  const out = join(here, `part-${i + 1}.png`);
  await parts[i].screenshot({ path: out });
  console.log('wrote', out);
}
await b.close();
