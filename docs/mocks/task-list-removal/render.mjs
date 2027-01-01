// Renders board.html to board.png: cp into src/web/ui-migration (for playwright), then node <copy>.
import { chromium } from '@playwright/test';
const dir = new URL('../../../docs/mocks/task-list-removal/', import.meta.url);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1760, height: 1000 }, deviceScaleFactor: 1.25 });
await page.goto(new URL('board.html', dir).href, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);
await page.locator('.board').screenshot({ path: new URL('board.png', dir).pathname });
await browser.close();
