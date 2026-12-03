// Real-build shots of a guard's diagnostic commands on the web (docs/condition-triggers-design.md §7): the create card's
// line, the widen card and a run's Refused line.
//
// Not a test: run by hand against `npm run preview` of a fresh `npm run build`, with the UI-migration fixtures
// answering every API call and the condition routes answered from condition-fixtures.mjs:
//   node src/web/ui-migration/diagnostics.capture.mjs [baseURL] [outDir]
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FIXTURE_TASK, PATHS, installFixtures } from './fixtures.mjs';
import { SESSION, SESSION_PATH, WORKSPACE } from './session-fixtures.mjs';
import {
  COMMAND_WIDEN_CARD,
  DIAGNOSTICS_CREATE_CARD,
  DIAGNOSTICS_WIDEN_CARD,
  REFUSED_RUN,
  CONDITIONS,
  CONDITION_NOW,
  CEPH_RUN,
  IDS,
  OSD_TASK_START_WHEN,
  TASK_CREATE_APPROVAL,
  WAITING_ITEMS,
  WHEN_CREATE_CARD,
  WHEN_CREATE_CARD_REPEAT,
  conditionListAnswer,
  conditionScheduleDetail,
} from './condition-fixtures.mjs';

const baseURL = process.argv[2] ?? 'http://127.0.0.1:4173';
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const out = (process.argv[3] ?? `${repo}docs/evidence/condition-triggers/web/`).replace(/\/?$/, '/');
mkdirSync(out, { recursive: true });

const ago = (minutes) => new Date(Date.parse(CONDITION_NOW) - minutes * 60_000).toISOString();

async function freezeClock(page) {
  await page.addInitScript((timestamp) => {
    window.Date = new Proxy(Date, {
      construct: (OriginalDate, args) => Reflect.construct(OriginalDate, args.length ? args : [timestamp]),
      apply: (OriginalDate) => new OriginalDate(timestamp).toString(),
      get: (OriginalDate, key) => (key === 'now' ? () => timestamp : Reflect.get(OriginalDate, key)),
    });
  }, Date.parse(CONDITION_NOW));
}

/**
 * One page with the conditions served: the schedule list and details, the conditions, and per scene the session's
 * title, events, approvals and schedule cards, and Waiting on you.
 */
async function scene(browser, { title = SESSION.title, session = {}, events = [], approvals = [], scheduleCards = null, requests = [], task = null, height = 860 } = {}) {
  const shown = { ...SESSION, title, workspace: { ...WORKSPACE, name: 'HPC' }, ...session };
  const page = await browser.newPage({ viewport: { width: 1360, height }, baseURL, locale: 'en-US', timezoneId: 'UTC' });
  await freezeClock(page);
  await installFixtures(page, { theme: 'light' });
  // Registered after installFixtures, so these answer first.
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname: path } = new URL(request.url());
    const json = (body) => route.fulfill({ status: 200, json: body });
    if (request.method() !== 'GET') return route.fallback();
    if (path === '/api/schedules') return json(conditionListAnswer());
    if (path === '/api/schedules/drafts') return json({ drafts: [] });
    const detail = /^\/api\/schedules\/([^/]+)$/.exec(path);
    if (detail) return json(conditionScheduleDetail(decodeURIComponent(detail[1])));
    const condition = /^\/api\/conditions\/([^/]+)$/.exec(path);
    if (condition) return json(CONDITIONS.find((c) => c.id === decodeURIComponent(condition[1])));
    const scheduleRequest = /^\/api\/schedule-requests\/([^/]+)$/.exec(path);
    if (scheduleRequest) return json(DIAGNOSTICS_WIDEN_CARD);
    if (path === '/api/owner-requests') return json({ requests });
    if (path === '/api/workspaces') return json([{ ...WORKSPACE, name: 'HPC' }]);
    if (path === '/api/sessions') return json([shown]);
    if (path === `/api${SESSION_PATH}`) return json(shown);
    if (path === `/api${SESSION_PATH}/events/page`) return json({ events, hasMore: false });
    if (path === `/api${SESSION_PATH}/approvals`) return json(approvals);
    if (path === `/api${SESSION_PATH}/schedule-cards`) return json(scheduleCards ?? { run: null, cards: [], records: [] });
    if (task && path === `/api/tasks/${task.id}`) return json(task);
    return route.fallback();
  });
  return page;
}

const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
async function ready(page, selector) {
  await page.locator('#boot').waitFor({ state: 'detached' }).catch(() => page.locator('#boot').waitFor({ state: 'hidden' }));
  await page.locator(selector).first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  await settle(page);
}

const turn = (seq, type, text, minutes) => ({ seq, type, payload: { text }, turnId: `turn-${Math.ceil(seq / 3)}`, ts: ago(minutes) });

const browser = await chromium.launch();
const events = (text) => [turn(1, 'user', 'Watch Ceph capacity.', 6), turn(2, 'assistant', text, 5), turn(3, 'turn_end', '', 5)];

{
  const page = await scene(browser, { title: 'Ceph capacity', events: events('I can keep an eye on it.'),
    scheduleCards: { run: null, cards: [DIAGNOSTICS_CREATE_CARD], records: [] } });
  await page.goto(SESSION_PATH);
  await ready(page, '[data-schedule-card="create"]');
  await page.locator('[data-schedule-card="create"]').scrollIntoViewIfNeeded();
  await settle(page);
  await page.screenshot({ path: `${out}web-create-card-diagnostics.png` });
  await page.close();
}
{
  const page = await scene(browser, { title: 'Ceph capacity', events: events('I need two more read-only commands.'),
    scheduleCards: { run: null, cards: [DIAGNOSTICS_WIDEN_CARD], records: [] } });
  await page.goto(SESSION_PATH);
  await ready(page, '[data-schedule-card="envelope"]');
  await page.locator('[data-schedule-card="envelope"]').scrollIntoViewIfNeeded();
  await settle(page);
  await page.screenshot({ path: `${out}web-widen-card-diagnostics.png` });
  await page.close();
}
{
  const page = await scene(browser, { title: 'Ceph capacity guard · run of Nov 21', events: events('Raw use is 90.4%. I was refused two commands.'),
    session: { runSource: 'SCHEDULE', status: 'COMPLETED', runState: 'IDLE' },
    scheduleCards: { run: REFUSED_RUN, cards: [], records: [] } });
  await page.goto(`${SESSION_PATH}?schedule=${IDS.ceph}&run=${REFUSED_RUN.id}`);
  await ready(page, '[data-schedule-strip="condition"]');
  await page.screenshot({ path: `${out}web-run-refused.png` });
  await page.close();
}
await browser.close();
