// Real-build shots for board.html: today's pages, and the same pages with the Task List controls taken out.
// By hand, against `npm run preview` of a fresh web build:
//   cp docs/mocks/task-list-removal/capture.mjs src/web/ui-migration/tlr.capture.mjs && node src/web/ui-migration/tlr.capture.mjs [baseURL] [tasks|detail|ready]
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { installFixedDate, installFixtures } from './fixtures.mjs';
import { installPilotFixtures } from './pilot-fixtures.mjs';
import { P43A_PATHS, installP43aFixtures } from './p43a-fixtures.mjs';

const baseURL = process.argv[2] ?? 'http://127.0.0.1:4173';
const out = fileURLToPath(new URL('../../../docs/mocks/task-list-removal/shots/', import.meta.url));
const only = process.argv[3];
const browser = await chromium.launch();

async function open(path, { phone = false, pilot = false } = {}) {
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 860 }, isMobile: phone,
    hasTouch: phone, deviceScaleFactor: 2, baseURL, locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  await installFixedDate(page);
  await installFixtures(page, { theme: 'light' });
  if (pilot) await installPilotFixtures(page, { theme: 'light' });
  const { state } = await installP43aFixtures(page);
  state.pilot = pilot;
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  // The boot screen fades over the page it covered.
  await page.getByText('Loading your workspace…').waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  return page;
}
const shot = (target, name) => target.screenshot({ path: `${out}${name}.png` });
/** The title with no menu behind it, and no Tasks / Batches switch under it. */
const plainTitle = async (page) => {
  await page.locator('h1.page-title').evaluate((h1) => { h1.textContent = 'Tasks'; });
  await page.locator('.orbit-segmented').filter({ hasText: 'Batches' }).evaluate((el) => {
    let node = el;
    while (node.parentElement.children.length === 1) node = node.parentElement;
    node.remove();
  });
};

if (!only || only === 'tasks') for (const phone of [false, true]) {
  const size = phone ? 'phone' : 'web';
  const page = await open(P43A_PATHS.tasks, { phone });
  await page.locator('.tasks-scope-trigger').click();
  await page.getByRole('menu').filter({ visible: true }).last().waitFor();
  await page.waitForTimeout(300);
  await shot(page, `tasks-${size}-before`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await plainTitle(page);
  await page.evaluate(() => document.activeElement?.blur());
  await shot(page, `tasks-${size}-after`);
  await page.close();
}
if (!only || only === 'detail') {
  const page = await open(P43A_PATHS.task, { pilot: true });
  // At rest: the note under the chips. Open: the List field.
  const box = page.locator('.tdp-envelope').first().locator('xpath=ancestor::*[self::section or contains(@class,"tdp-section")][1]');
  const note = page.locator('.tdp-envelope-note').first();
  await note.waitFor();
  console.log('note:', await note.textContent());
  await shot(box, 'detail-rest-before');
  const said = await note.textContent();
  await note.evaluate((el) => { el.textContent = el.textContent.replace(/^(List: [^·]*|No list) · /, ''); });
  await shot(box, 'detail-rest-after');
  await note.evaluate((el, text) => { el.textContent = text; }, said);
  await page.locator('button.tdp-link-button[aria-expanded]').filter({ hasText: 'Edit' }).first().click();
  const field = page.locator('.tdp-field').filter({ has: page.locator('.tdp-field-label', { hasText: /^List$/ }) }).first();
  await field.waitFor();
  const open_ = page.locator('section.tdp-section').filter({ has: page.locator('.tdp-section-title', { hasText: /^Runs with$/ }) }).first();
  await shot(open_, 'detail-before');
  await field.evaluate((el) => el.remove());
  await shot(open_, 'detail-after');
  await page.close();
}
if (!only || only === 'ready') {
  const page = await open(P43A_PATHS.project);
  const row = page.getByTestId('ready-task-row').filter({ hasText: 'Record keyboard focus' });
  await row.waitFor();
  const list = row.locator('xpath=ancestor::section[1] | ancestor::*[contains(@class,"orbit-card")][1]').last();
  await list.scrollIntoViewIfNeeded();
  await shot(list, 'ready-before');
  await row.evaluate((el) => {
    const ready = [...document.querySelectorAll('[data-testid="ready-task-row"]')].find((r) => r.textContent.includes('Restyle the toast stack'));
    const next = ready.cloneNode(true);
    next.querySelector('div > div').textContent = 'Record keyboard focus';
    next.querySelector('.project-ready-impact').textContent = 'Ready now';
    el.replaceWith(next);
    const walk = document.createTreeWalker(next.closest('section'), NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) n.data = n.data.replace('1 ready · 1 ready in paused lists', '2 ready').replace(/ Paused candidates.*$/, '');
  });
  await shot(list, 'ready-after');
  await page.close();
}
await browser.close();
