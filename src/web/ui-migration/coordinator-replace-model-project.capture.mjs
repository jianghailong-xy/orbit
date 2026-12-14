// Real-build shots for board docs/mocks/coordinator-replace-model, part C: the project page's
// "Start a new coordinator" (coordinator card menu) with the model picker, for a coordinator whose
// model ran out of quota. Not a test: run by hand against a built dist of this tree:
//   (cd src/web && npx vite build --outDir <dist>)
//   node src/web/ui-migration/coordinator-replace-model-project.capture.mjs <dist> <outDir>
// It needs src/shared/dist (`npx tsc -p src/shared/tsconfig.json`), which the fixtures import.
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { uuidToBase62 } from '@orbit/shared';
import { FIXED_NOW, FIXTURE_IDS, installFixedDate, installFixtures } from './fixtures.mjs';

const dist = resolve(process.argv[2]);
const out = resolve(process.argv[3] ?? 'coordinator-replace-model-project-shots');
mkdirSync(out, { recursive: true });

const NOW = Date.parse(FIXED_NOW);
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const uid = (n) => uuidToBase62(`0196e000-0000-7000-8000-0000000008${String(n).padStart(2, '0')}`);
const PROJECT = FIXTURE_IDS.project;

const runner = {
  id: uid(1), name: 'workstation-gpu', online: true, maxConcurrent: 4, activeSessions: 0,
  engines: [
    { engine: 'claude', installed: true, auth: 'yes' },
    { engine: 'codex', installed: true, auth: 'yes' },
    { engine: 'antigravity', installed: true, auth: 'yes' },
    { engine: 'kimi', installed: true, auth: 'no' },
  ],
  modelCatalog: {
    claude: [{ value: 'claude-opus-5-5', label: 'Opus 5.5' }, { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, { value: 'claude-haiku-5-5', label: 'Haiku 5.5' }],
    antigravity: [{ value: 'gemini-4-neon', label: 'Gemini 4 Neon' }],
  },
};
const workspace = {
  id: uid(2), name: 'orbit', runnerId: runner.id, createdAt: ago(6000),
  lastEngine: 'antigravity', lastProvider: 'antigravity', provider: 'antigravity', lastModel: 'gemini-4-neon', model: null, effort: null,
};
const QUOTA = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 30h54m41s.';
const session = {
  id: uid(10), workspaceId: workspace.id, runnerId: runner.id, title: 'Coordinating Orbit UI migration',
  status: 'FAILED', runState: 'FAILED', runStatus: 'FAILED', lifecycleState: 'OPEN', phase: 'IDLE', released: true,
  lastTurnOutcome: 'FAILED', endReason: null, error: QUOTA, retryAt: null, retryAttempts: 0,
  provider: 'antigravity', engine: 'antigravity', model: 'gemini-4-neon', permissionMode: 'auto', numTurns: 1,
  projectId: PROJECT, createdAt: ago(3), updatedAt: ago(3), startedAt: ago(3), lastTurnAt: ago(3), finishedAt: ago(3), shareToken: null,
};
const status = {
  projectId: PROJECT, readAt: FIXED_NOW, state: 'LIVE',
  coordination: {
    sessionId: session.id, sessionIdAbsentReason: null,
    session: {
      id: session.id, title: session.title, runStatus: 'FAILED', runState: 'FAILED', lifecycleState: 'OPEN', filingState: 'OPEN',
      endReason: null, startedAt: ago(3), finishedAt: ago(3), completedAt: null, deletedAt: null, engineTurnActive: false, pendingApprovals: 0,
    },
    sessionAbsentReason: null, coordinatorGeneration: '2',
    workspaceId: workspace.id, workspaceIdAbsentReason: null, workspaceName: workspace.name, workspaceNameAbsentReason: null,
    agentId: workspace.id, agentIdAbsentReason: null, agentName: 'orbit', agentNameAbsentReason: null,
  },
  openability: {
    canOpen: true, willCreate: false, refusalCode: null, refusalDetail: null, refusalCodeAbsentReason: 'NOTHING_REFUSES',
    requiredAction: null, requiredActionAbsentReason: 'NOTHING_REFUSES',
    landing: { workspaceId: null, workspaceIdAbsentReason: 'COORDINATOR_ALREADY_LIVE', workspaceName: null, workspaceNameAbsentReason: 'COORDINATOR_ALREADY_LIVE', agentId: null, agentName: null, fixed: true },
  },
};

/** An Anthropic API key that runs on Claude Code: a second account under it, so the Account field has a choice. */
const anthropicKey = {
  slug: 'anthropic-work', label: 'Anthropic · work', runtime: 'claude', presetSlug: 'anthropic', engines: ['claude'], modelsFromRuntime: true,
  defaultModel: 'claude-opus-5-5', models: runner.modelCatalog.claude,
};

// 10-13: the first prototype (one dropdown of engines). 14-17: the picker as a new session picks (engine list, account, model).
const SCENES = [
  { name: '10-project-menu', open: 'menu' },
  { name: '11-project-dialog', open: 'dialog' },
  { name: '12-project-picker-open', open: 'picker' },
  { name: '13-project-picked', open: 'picked' },
  { name: '14-aligned-dialog', open: 'dialog' },
  { name: '15-aligned-engines', open: 'engines' },
  { name: '16-aligned-picked', open: 'engine-picked' },
  { name: '17-aligned-models', open: 'models' },
  // 18-21: picked the way the chat picks it: the engine chip opens the New Session list, the model chip the composer's menu.
  { name: '18-chat-dialog', open: 'dialog' },
  { name: '19-chat-engines', open: 'engines' },
  { name: '20-chat-picked', open: 'engine-picked' },
  { name: '21-chat-menu', open: 'chat-menu' },
  { name: '22-chat-provider', open: 'chat-provider' },
  { name: '23-chat-effort', open: 'chat-effort' },
  // 24-26: the press opens the New Session page as the project's next coordinator.
  { name: '24-page', open: 'page' },
  { name: '25-page-engines', open: 'page-engines' },
  { name: '26-page-model', open: 'page-model' },
].filter((s) => !process.env.SCENES || process.env.SCENES.split(',').includes(s.name.split('-')[0]));
// SCENES=14,15 shoots only those.

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = join(dist, path);
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const baseURL = `http://127.0.0.1:${server.address().port}`;

async function shoot(browser, s) {
  const page = await browser.newPage({ viewport: { width: 1420, height: 900 }, deviceScaleFactor: 2, baseURL, locale: 'en-US', timezoneId: 'UTC' });
  await installFixedDate(page);
  await installFixtures(page, { theme: 'light' });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname: path } = new URL(request.url());
    const json = (body) => route.fulfill({ status: 200, json: body });
    if (request.method() !== 'GET') return route.fallback();
    if (path === `/api/projects/${PROJECT}/coordinator/status`) return json(status);
    if (path === '/api/runners') return json([runner]);
    if (path === '/api/workspaces') return json([workspace]);
    if (path === `/api/sessions/${session.id}`) return json(session);
    if (path === '/api/providers') return json([anthropicKey]);
    return route.fallback();
  });
  await page.goto(`/projects/${PROJECT}`);
  await page.locator('.project-coordinator-caret').waitFor({ timeout: 60_000 });
  await page.locator('#boot').waitFor({ state: 'detached', timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1000);
  await page.locator('.project-coordinator-caret').click();
  const item = page.locator('[role="menuitem"]', { hasText: 'Start a new coordinator' });
  await item.waitFor();
  if (s.open.startsWith('page')) {
    await item.click();
    await page.locator('.composer-project-intent').waitFor({ timeout: 30_000 });
    // The hero moves off the failed engine once the outgoing coordinator's read lands.
    await page.locator('.np-card', { hasNotText: 'Antigravity' }).waitFor({ timeout: 15_000 }).catch(() => console.log('hero still on the failed engine'));
    await page.waitForTimeout(800);
    if (s.open === 'page-engines') { await page.locator('.np-card').click(); await page.locator('.np-pop .np-list').waitFor(); }
    if (s.open === 'page-model') { await page.locator('.composer-model-chip').first().click(); await page.locator('.composer-model-menu').waitFor(); }
    await page.waitForTimeout(500);
  } else if (s.open !== 'menu') {
    await item.click();
    await page.locator('.handoff-confirm').first().waitFor();
    await page.waitForTimeout(600);
  }
  if (s.open === 'picker' || s.open === 'picked') {
    await page.locator('.handoff-successor [role="combobox"]').click();
    await page.locator('[role="listbox"] [role="option"]').first().waitFor();
  }
  if (s.open === 'picked') await page.locator('[role="listbox"] [role="option"]', { hasText: /^Claude Code/ }).first().click();
  if (['engines', 'engine-picked', 'models'].includes(s.open)) {
    await page.locator('.handoff-engine-trigger, .handoff-chips .composer-model-chip').first().click();
    await page.locator('.np-pop .np-list').waitFor();
  }
  if (['engines', 'engine-picked', 'models'].includes(s.open) && await page.locator('.handoff-chip').count()) {
    // (the chip layout has no Model field: the engine pick shows the model chip instead)
  }
  if (s.open === 'engine-picked' || s.open === 'models') {
    await page.locator('.np-pop .np-row', { hasText: /^Claude Code/ }).first().click();
    await page.locator('.handoff-successor-field, .handoff-chips .composer-model-chip:nth-child(2)').first().waitFor();
  }
  if (s.open.startsWith('chat-')) {
    await page.locator('.handoff-chips .composer-model-chip').first().click();
    await page.locator('.np-pop .np-row', { hasText: /^Claude Code/ }).first().click();
    await page.locator('.handoff-chips .composer-model-chip').nth(1).click();
    await page.locator('.composer-model-menu').waitFor();
    if (s.open === 'chat-provider') await page.locator('.composer-model-menu [role="menuitem"]', { hasText: /^Provider/ }).click();
    if (s.open === 'chat-effort') await page.locator('.composer-model-menu [role="menuitem"]', { hasText: /^Effort/ }).click();
    await page.waitForTimeout(600);
  }
  if (s.open === 'models' && await page.locator('.handoff-successor-field').count()) {
    await page.locator('.handoff-successor-field', { hasText: 'Model' }).locator('[role="combobox"]').click();
    await page.locator('[role="listbox"] [role="option"]').first().waitFor();
  }
  await page.waitForTimeout(500);
  const seen = await page.evaluate(() => ({
    dialog: document.querySelector('[role="dialog"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    engines: [...document.querySelectorAll('.np-pop .np-row')].map((o) => o.textContent.trim()),
    fields: [...document.querySelectorAll('.handoff-successor-field')].map((o) => o.textContent.trim()),
    options: [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((o) => `${o.textContent.trim()}${o.getAttribute('aria-disabled') === 'true' || o.hasAttribute('data-disabled') ? ' [disabled]' : ''}`),
    confirmDisabled: [...document.querySelectorAll('[role="dialog"] button')].filter((b) => b.disabled).map((b) => b.textContent.trim()),
  }));
  await page.screenshot({ path: join(out, `${s.name}.png`) });
  await page.close();
  return seen;
}

const browser = await chromium.launch();
const log = {};
for (const s of SCENES) {
  log[s.name] = await shoot(browser, s);
  console.log(`${s.name}: ${JSON.stringify(log[s.name])}`);
}
writeFileSync(join(out, 'project-scenes.json'), JSON.stringify(log, null, 2));
await browser.close();
server.close();
