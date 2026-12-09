import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const F = process.env.FONTS ?? '/mnt/tmp/acp-mock/fonts';
const PW = process.env.PW ?? '/mnt/tmp/band-glass-mock/node_modules/playwright-core/index.mjs';
const { chromium } = await import(PW);
const html = resolve(process.argv[2] ?? `${here}/01-board.html`);
const out = resolve(process.argv[3] ?? html.replace(/\.html$/, '.png'));
const cache = '/root/.cache/ms-playwright';
const installed = existsSync(cache)
  ? readdirSync(cache).filter(d => d.startsWith('chromium_headless_shell-')).sort().reverse()
      .map(d => join(cache, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell')).find(existsSync)
  : undefined;
const b = await chromium.launch({ executablePath: process.env.CHROMIUM ?? installed, args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 1760, height: 1800 }, deviceScaleFactor: 2 });
await p.goto('file://' + html);
await p.addStyleTag({ content: ['Inter', 'Roboto', 'JetBrains Mono'].map(f =>
  `@font-face{font-family:'${f}';src:url(file://${F}/${f.replace(/ /g, '')}.ttf);font-weight:100 900}`).join('\n') });
await p.evaluate(async () => { await Promise.all([...document.fonts].map(f => f.load())); await document.fonts.ready; });
await p.locator('.board').screenshot({ path: out });
await b.close();
console.log('rendered', out);
