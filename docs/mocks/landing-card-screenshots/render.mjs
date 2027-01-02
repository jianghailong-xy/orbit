// Renders the board in light and dark, after checking the drawn sizes against the ones it states.
//   PW=<path to playwright-core/index.mjs> CHROME=<chromium> node render.mjs <out dir>
import { fileURLToPath, pathToFileURL } from 'node:url';
const { chromium } = await import(process.env.PW);
const out = process.argv[2];
const html = fileURLToPath(new URL('board.html', import.meta.url));
const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
let bad = 0;
for (const theme of ['light', 'dark']) {
  const p = await b.newPage({ viewport: { width: 1800, height: 1200 }, deviceScaleFactor: 1.5 });
  p.on('pageerror', (e) => { bad++; console.log('page error', e.message); });
  await p.goto(`${pathToFileURL(html)}${theme === 'dark' ? '#dark' : ''}`);
  await p.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  const wrong = await p.evaluate(() => {
    const found = [];
    for (const el of document.querySelectorAll('.s-pics')) {
      const wide = !!el.closest('.wide'), one = el.classList.contains('one'), want = one ? (wide ? 220 : 160) : wide ? 148 : 112;
      if (el.offsetHeight !== want) found.push(`places ${el.offsetHeight}, stated ${want}`);
    }
    for (const el of document.querySelectorAll('.s-row, .v, .b-t, .s-fail, .v-dock, .v-macbox'))
      if (el.scrollWidth > el.clientWidth + 1 || el.closest('.board').getBoundingClientRect().right < el.getBoundingClientRect().right) found.push(`${el.className} overflows`);
    for (const el of document.querySelectorAll('.s-fail')) if (el.scrollHeight > el.clientHeight) found.push('failed place text is cut');
    return found;
  });
  const widths = await p.evaluate(() => ['.narrow', '.wide'].map((c) => [...document.querySelectorAll(`${c} .s-pics`)].map((e) => [e.offsetWidth, ...[...e.children].map((k) => Math.round(k.getBoundingClientRect().width))].join('/')).filter((v, i, a) => a.indexOf(v) === i)));
  bad += wrong.length;
  console.log(theme, wrong.length ? wrong : 'sizes match', JSON.stringify(widths));
  await p.locator('.board').screenshot({ path: `${out}/board-${theme}.png` });
  const heads = await p.locator('h2').evaluateAll((h) => h.map((e) => e.getBoundingClientRect().top + scrollY));
  const end = await p.evaluate(() => document.documentElement.scrollHeight);
  heads.unshift(0);
  for (let i = 0; i < heads.length; i++)
    await p.screenshot({ path: `${out}/${theme}-${i}.png`, fullPage: true, clip: { x: 0, y: heads[i], width: 1800, height: (heads[i + 1] ?? end) - heads[i] } });
}
await b.close();
process.exit(bad ? 1 : 0);
