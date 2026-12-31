// Renders board.html to board.png: node docs/mocks/landing-hold/render.mjs
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT ?? path.join(here, '../../../node_modules/playwright-core/index.mjs'));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1640, height: 1200 }, deviceScaleFactor: 1.5 });
await page.goto('file://' + path.join(here, 'board.html'));
await page.locator('.board').screenshot({ path: path.join(here, 'board.png') });
await browser.close();
