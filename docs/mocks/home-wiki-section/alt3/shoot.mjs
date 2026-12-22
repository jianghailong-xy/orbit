// CHROMIUM=<chrome binary> node shoot.mjs <playwright node_modules dir> — renders section.html (beside this file) into the live homepage (https://orbitd.io/),
// after #projects, and shoots the new section on desktop and phone, light and dark, into shots/.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(join(process.argv[2], '/'))('playwright');
const section = readFileSync(join(here, 'section.html'), 'utf8');
const shots = join(here, 'shots');
mkdirSync(shots, { recursive: true });

const sizes = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
for (const [size, viewport] of Object.entries(sizes)) {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 2, colorScheme: theme });
    await page.goto('https://orbitd.io/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#projects .home-step, #agents .home-step');
    await page.evaluate(
      ({ html, theme }) => {
        document.documentElement.setAttribute('data-theme', theme);
        const check = document.querySelector('.home-step > .anticon');
        document.querySelector('#projects').insertAdjacentHTML('afterend', html);
        for (const slot of document.querySelectorAll('#wiki [data-check]')) slot.replaceWith(check.cloneNode(true));
        // Engine tiles from the hero's engine strip, by name; the book from the hero picture's Wiki item.
        const tiles = new Map(
          [...document.querySelectorAll('.home-engine')].map((li) => [li.querySelector('b').textContent, li.querySelector('.home-engine-mark > *')]),
        );
        for (const slot of document.querySelectorAll('#wiki [data-engine]')) {
          const tile = tiles.get(slot.dataset.engine).cloneNode(true);
          tile.style.cssText += ';width:22px;height:22px;flex:none';
          for (const inner of tile.querySelectorAll('svg,img')) inner.style.cssText += ';width:100%;height:100%';
          slot.replaceWith(tile);
        }
        const book = [...document.querySelectorAll('.home-item')].find((el) => el.textContent.trim() === 'Wiki')?.querySelector('.anticon');
        for (const slot of document.querySelectorAll('#wiki [data-book]')) slot.replaceWith(book.cloneNode(true));
        // Let the document scroll instead of .home-page, and keep the sticky bar out of the picture.
        document.querySelector('.home-page').style.cssText = 'height:auto;overflow:visible';
        document.querySelector('.home-bar').style.display = 'none';
        // Nothing waits on the scroll-in reveal in a still picture.
        for (const el of document.querySelectorAll(':is(.home-sec, .home-close) > *')) el.classList.add('home-in');
      },
      { html: section, theme },
    );
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);
    const out = join(shots, `${size}-${theme}.png`);
    await page.locator('#wiki').screenshot({ path: out });
    console.log('wrote', out);
    await page.close();
  }
}
await browser.close();
