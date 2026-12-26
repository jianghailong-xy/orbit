// Real-build shots of the guide's first-run page (/guide) beside board docs/mocks/guide-in-ask/05:
// step 1 with sign-ins and the free model, step 1 with Skip for now, step 1 while Orbit Cloud is
// still starting, and step 2, each in light and dark at desktop and phone width. The `controls`
// scene shoots the pieces the page shares and must not move — the Connect a model dialog, the
// guide's side panel and the help home — so a before/after pair can be read.
//
// Not a test: run by hand against `npm run preview` of a fresh `npm run build`, with the
// UI-migration fixtures answering every API call and the managed-runner routes answered from the
// shared state fixture:
//   node src/web/ui-migration/first-run-guide.capture.mjs [baseURL] [outDir] [scenes]
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FIXTURE_IDS, installFixtures, installFixedDate } from './fixtures.mjs';
import { RUNNER } from './session-fixtures.mjs';

const baseURL = process.argv[2] ?? 'http://127.0.0.1:4173';
const out = process.argv[3] ?? fileURLToPath(new URL('../../../docs/evidence/guide-in-ask/web/', import.meta.url));
const scenes = (process.argv[4] ?? 'step1-free,step1-skip,step1-starting,step2').split(',');
mkdirSync(out, { recursive: true });

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const fixture = JSON.parse(readFileSync(`${repo}src/shared/src/managed-runner-states.fixture.json`, 'utf8'));
const state = (name) => fixture.states.find((s) => s.name === name).status;

const MANAGED_ID = state('available').runnerId;
const ENGINES = [
  { engine: 'claude', installed: true, auth: 'no' },
  { engine: 'codex', installed: true, auth: 'no' },
  { engine: 'kimi', installed: false },
];
const CLOUD_UP = {
  ...RUNNER, id: MANAGED_ID, name: 'managed', managed: true, online: true, activeSessions: 0,
  engines: ENGINES, version: '0.1.260', capabilities: ['dir-probe/v1', 'create-workdir/v1'], reposRoot: '/home/orbit',
};
const CLOUD_STARTING = { ...CLOUD_UP, online: false, engines: [] };
const TRIAL_DAY_ONE = { eligible: false, reason: 'MANAGED_RUNNER', consented: false, models: [], defaultModel: null };
const TRIAL_FREE = {
  eligible: true, reason: null, consented: false,
  models: [{ id: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek V4.1 Flash', dataPolicy: 'NONE', isDefault: true }],
  defaultModel: 'opencode/deepseek-v4.1-flash-free',
};

const SCENARIOS = {
  'step1-free': { status: 'available', runner: CLOUD_UP, trial: TRIAL_FREE, choice: null, wait: 'Use a free model for now' },
  'step1-skip': { status: 'available', runner: CLOUD_UP, trial: TRIAL_DAY_ONE, choice: null, wait: 'Skip for now' },
  'step1-starting': { status: 'preparing: starting', runner: CLOUD_STARTING, trial: TRIAL_DAY_ONE, choice: null, wait: 'Orbit Cloud is starting' },
  step2: { status: 'available', runner: CLOUD_UP, trial: TRIAL_DAY_ONE, choice: 'skipped', wait: 'Create workspace' },
};

/** The stubbed account: no workspaces, no sessions, Orbit Cloud offered, the guide available. */
async function account(page, theme, scenario) {
  await installFixedDate(page);
  await installFixtures(page, { theme });
  if (scenario.choice) {
    await page.addInitScript(([key, choice]) => localStorage.setItem(key, choice), [
      `orbit.firstRun.modelStep.${FIXTURE_IDS.user}`, scenario.choice,
    ]);
  }
  // Registered after installFixtures, so these answer first.
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname: path } = new URL(request.url());
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (method === 'GET' && path === '/api/auth/capabilities') {
      return json({ managedRunners: { enabled: true, contractVersion: 1 }, helpAsk: { enabled: true } });
    }
    if (method === 'GET' && path === '/api/managed-runner') return json(state(scenario.status));
    if (method === 'POST' && path === '/api/managed-runner/wake') return json(state(scenario.status));
    if (method === 'GET' && path === '/api/runners') return json([scenario.runner]);
    if (method === 'GET' && path === '/api/workspaces') return json([]);
    // An account that has had sessions before: the old rule asked these, the new one does not.
    if (method === 'GET' && path === '/api/sessions') return json([]);
    if (method === 'GET' && path === '/api/users/me') {
      return json({
        id: FIXTURE_IDS.user, name: 'Mia Chen', email: 'mia@example.test', createdAt: '2026-12-20T09:00:00.000Z',
        avatarUpdatedAt: null, role: 'MEMBER',
        preferences: { theme, defaultPermissionMode: 'default', notifySessionFinished: true, notifyAgentMessage: true, enableOrchestration: true },
      });
    }
    if (method === 'GET' && path.startsWith('/api/free-model-trial')) return json(scenario.trial);
    if (method === 'GET' && path === '/api/integrations/github') return json({ available: false, connected: false, installations: [] });
    if (method === 'GET' && path === '/api/help') return json({ articles: [], categories: [] });
    if (method === 'GET' && path === '/api/help/ask/conversations') return json({ questions: [] });
    // The empty account the board draws: nothing in the sidebar's lists either.
    if (method === 'GET' && path === '/api/projects/sidebar') return json([]);
    if (method === 'GET' && path === '/api/tasks/page') return json({ items: [], nextCursor: null, total: 0 });
    return route.fallback();
  });
}

const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

async function openGuide(browser, theme, size, scenario) {
  const page = await browser.newPage({
    viewport: size === 'phone' ? { width: 390, height: 844 } : { width: 1280, height: 1000 },
    isMobile: size === 'phone', hasTouch: size === 'phone',
    baseURL, locale: 'en-US', timezoneId: 'UTC',
  });
  await account(page, theme, scenario);
  await page.goto('/');
  await page.locator('#boot').waitFor({ state: 'detached' }).catch(() => page.locator('#boot').waitFor({ state: 'hidden' }));
  await page.getByText(scenario.wait, { exact: false }).first().waitFor();
  await page.waitForTimeout(400);
  await settle(page);
  return page;
}

const browser = await chromium.launch();

// Each scene's board frame (05's PNG is 2640 device px wide, 1.5× the css band): the crop the page
// shot sits beside in the side-by-side composites.
const BOARD_PNG = `${repo}docs/mocks/guide-in-ask/05-first-run-in-the-guide.png`;
const BOARD_PART = { 'step1-free': 4, 'step1-skip': 1, 'step1-starting': 1, step2: 2 };
const BOARD_FRAME = { 1: [0, 420, 1850, 1426], 2: [0, 1682, 1850, 2854], 4: [0, 3764, 1850, 4516] };

async function beside(pageShot, part, outFile) {
  const [x0, y0, x1, y1] = BOARD_FRAME[part];
  const img = (file) => `data:image/png;base64,${readFileSync(file).toString('base64')}`;
  const page = await browser.newPage({ viewport: { width: 2500, height: 1200 } });
  await page.setContent(`<!doctype html><body style="margin:0;font:13px system-ui,sans-serif;background:#eceef1">
    <div style="display:flex;gap:20px;padding:20px;align-items:flex-start">
      <figure style="margin:0"><figcaption style="margin-bottom:6px;color:#555">board 05, part ${part} (design)</figcaption>
        <div style="overflow:hidden;width:${(x1 - x0) / 2}px;height:${(y1 - y0) / 2}px;border:1px solid #ccc;background:#fff">
          <img src="${img(BOARD_PNG)}" style="width:1320px;margin-left:${-x0 / 2}px;margin-top:${-y0 / 2}px;display:block">
        </div></figure>
      <figure style="margin:0"><figcaption style="margin-bottom:6px;color:#555">the page, this branch</figcaption>
        <img src="${img(pageShot)}" style="border:1px solid #ccc;display:block"></figure>
    </div></body>`);
  await page.screenshot({ path: outFile, fullPage: true });
  await page.close();
}

if (scenes.includes('controls')) {
  for (const theme of ['light', 'dark']) {
    // The Connect a model dialog, opened from step 2's folded model row.
    let page = await openGuide(browser, theme, 'desktop', SCENARIOS.step2);
    await page.getByRole('button', { name: 'Connect a model' }).click();
    await page.getByRole('dialog').waitFor();
    // Past the dialog's fade-in.
    await page.waitForTimeout(500);
    await settle(page);
    await page.screenshot({ path: `${out}dialog-${theme}.png` });
    // The guide's own side panel.
    page = await openGuide(browser, theme, 'desktop', SCENARIOS['step1-skip']);
    await page.locator('.tp-guide').click();
    await page.locator('.guide-panel, [class*="guide-panel"]').first().waitFor();
    await page.waitForTimeout(400);
    await settle(page);
    await page.screenshot({ path: `${out}guide-panel-${theme}.png` });
    // The help center.
    page = await openGuide(browser, theme, 'desktop', SCENARIOS['step1-skip']);
    await page.goto('/help');
    await page.waitForTimeout(600);
    await settle(page);
    await page.screenshot({ path: `${out}help-${theme}.png` });
    await page.close();
  }
} else {
  for (const name of scenes) {
    const scenario = SCENARIOS[name];
    for (const theme of ['light', 'dark']) {
      for (const size of ['desktop', 'phone']) {
        const page = await openGuide(browser, theme, size, scenario);
        await page.screenshot({ path: `${out}${name}-${theme}-${size}.png` });
        await beside(`${out}${name}-${theme}-${size}.png`, BOARD_PART[name], `${out}side-${name}-${theme}-${size}.png`);
        if (size === 'phone') {
          await page.locator('.first-run-guide').evaluate((el) => el.scrollTo(0, el.scrollHeight));
          await settle(page);
          await page.screenshot({ path: `${out}${name}-${theme}-${size}-scrolled.png` });
        }
        await page.close();
      }
    }
  }
}

await browser.close();
console.log(`wrote ${scenes.includes('controls') ? 'controls' : scenes.join(',')} to ${out}`);
