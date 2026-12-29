// PW=<playwright-core/index.mjs> CHROME=<chrome> node render.mjs
import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.PW);
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 1760, height: 1200 }, deviceScaleFactor: 2 });
p.on('pageerror', (e) => console.log('ERR', e.message));
await p.goto('file://' + at('board.html'));
await p.waitForLoadState('networkidle');
console.log(await p.$$eval('.dlg,.today', (x) => x.map((e) => e.className + ' ' + e.offsetHeight + (e.scrollWidth > e.clientWidth ? ' OVERFLOW' : ''))));
await p.locator('.board').screenshot({ path: at('board.png') });
await p.locator('.dlg').first().screenshot({ path: at('frames/proposed.png') });
await b.close();
