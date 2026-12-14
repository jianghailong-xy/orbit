#!/usr/bin/env node
// Renders every sheet (*.html in this directory) to a PNG beside it.
//   UISPEC_KIT=/mnt/tmp/uispec-kit [UISPEC_CHROME=<chrome-headless-shell>] node docs/mocks/ui-spec/render.mjs [slug…]
// The kit holds playwright-core (node_modules/) and fonts/{Inter,NotoSansSC,JetBrainsMono}.ttf.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const K = process.env.UISPEC_KIT ?? '/mnt/tmp/uispec-kit';
const { chromium } = await import(`${K}/node_modules/playwright-core/index.mjs`);
const only = process.argv.slice(2);
const files = readdirSync(here).filter((f) => f.endsWith('.html') && (!only.length || only.some((o) => f.startsWith(o))));

const b = await chromium.launch({ args: ['--allow-file-access-from-files'], executablePath: process.env.UISPEC_CHROME });
const p = await b.newPage({ viewport: { width: 1760, height: 1200 }, deviceScaleFactor: 1.5 });
for (const f of files) {
  await p.goto(`file://${join(here, f)}`);
  await p.addStyleTag({ content: `
@font-face{font-family:Inter;src:url(file://${K}/fonts/Inter.ttf);font-weight:100 900}
@font-face{font-family:'Noto Sans SC';src:url(file://${K}/fonts/NotoSansSC.ttf);font-weight:100 900}
@font-face{font-family:'JetBrains Mono';src:url(file://${K}/fonts/JetBrainsMono.ttf);font-weight:100 900}` });
  await p.evaluate(async () => { await Promise.all([...document.fonts].map((x) => x.load())); await document.fonts.ready; });
  const bad = await p.evaluate(() => [...document.fonts].filter((x) => x.status !== 'loaded').map((x) => x.family));
  if (bad.length) throw new Error(`${f}: fonts not loaded: ${bad.join(', ')}`);
  await p.locator('.board').screenshot({ path: join(here, f.replace(/\.html$/, '.png')) });
  console.log('rendered', f);
}
await b.close();
