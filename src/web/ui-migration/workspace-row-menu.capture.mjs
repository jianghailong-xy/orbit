// Real-build shots of the sidebar workspace row's menu (docs/mocks/workspace-row-menu), one per state.
//
// Not a test: run by hand against `npm run dev` (or `npm run preview`), with the UI-migration fixtures
// answering every API call and the workspaces, runners and managed runner answered here:
//   node src/web/ui-migration/workspace-row-menu.capture.mjs [baseURL] [outDir]
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { uuidToBase62 } from '@orbit/shared';
import { installFixtures, installFixedDate } from './fixtures.mjs';
import { RUNNER, WORKSPACE } from './session-fixtures.mjs';

const baseURL = process.argv[2] ?? 'http://127.0.0.1:4173';
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const out = (process.argv[3] ?? `${repo}.workspace-row-menu-shots`).replace(/\/?$/, '/');
mkdirSync(out, { recursive: true });

const fixture = JSON.parse(readFileSync(`${repo}src/shared/src/managed-runner-states.fixture.json`, 'utf8'));
const sleeping = fixture.states.find((s) => s.name === 'sleeping').status;

const id = (n) => uuidToBase62(`0196e000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`);
const CLOUD = { ...RUNNER, id: sleeping.runnerId, name: 'Orbit Cloud', online: false, activeSessions: 0, managed: true };
const WORKSTATION = { ...RUNNER, name: 'wikova' };
const MAC = { ...RUNNER, id: id(1), name: 'mac-mini', activeSessions: 0 };
const ws = (n, name, extra) => ({ ...WORKSPACE, id: id(10 + n), name, position: n, ...extra });
const WORKSPACES = [
  ws(0, 'orbit-ws01', { runnerId: CLOUD.id }),
  ws(1, 'orbit-site', { runnerId: WORKSTATION.id }),
  ws(2, 'orbit', {
    runnerId: null, source: 'GITHUB',
    machines: [
      { runnerId: WORKSTATION.id, schedulingMode: 'AUTO', cloneState: 'READY', runner: { id: WORKSTATION.id, name: 'wikova', online: true } },
      { runnerId: MAC.id, schedulingMode: 'AUTO', cloneState: 'READY', runner: { id: MAC.id, name: 'mac-mini', online: true } },
    ],
  }),
  ws(3, 'new-repo', { runnerId: null, source: 'GITHUB', machines: [] }),
  ws(4, 'shared-config', { runnerId: null }),
];

async function account(page, theme) {
  await installFixedDate(page);
  await installFixtures(page, { theme });
  // Registered after installFixtures, so these answer first.
  await page.route('**/api/**', async (route) => {
    const { pathname: path } = new URL(route.request().url());
    const method = route.request().method();
    const json = (body) => route.fulfill({ status: 200, json: body });
    if (method === 'GET' && path === '/api/auth/capabilities') return json({ managedRunners: { enabled: true, contractVersion: 1 } });
    if (method === 'GET' && path === '/api/managed-runner') return json(sleeping);
    if (method === 'GET' && path === '/api/runners') return json([CLOUD, WORKSTATION, MAC]);
    if (method === 'GET' && path === '/api/workspaces') return json(WORKSPACES);
    return route.fallback();
  });
}

const browser = await chromium.launch(existsSync('/usr/bin/chromium') ? { executablePath: '/usr/bin/chromium' } : {});
for (const theme of ['light', 'dark']) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2, baseURL, locale: 'en-US', timezoneId: 'UTC' });
  await account(page, theme);
  await page.goto(`/workspaces/${WORKSPACES[1].id}`);
  await page.locator('#boot').waitFor({ state: 'detached' }).catch(() => page.locator('#boot').waitFor({ state: 'hidden' }));
  await page.locator('.tp-workspace-name', { hasText: 'shared-config' }).waitFor();
  await page.waitForTimeout(800);
  const nav = page.locator('.app-nav');
  for (const [name, shot, via] of [
    ['orbit-site', 'folder', 'more'],
    ['orbit', 'github', 'more'],
    ['new-repo', 'github-no-machine', 'more'],
    ['orbit-ws01', 'cloud-asleep', 'more'],
    ['shared-config', 'no-machine', 'more'],
    ['orbit-site', 'right-click', 'context'],
  ]) {
    if (theme === 'dark' && shot !== 'folder') continue;
    const row = page.locator('.tp-item', { has: page.locator('.tp-workspace-name', { hasText: new RegExp(`^${name}$`) }) });
    if (via === 'more') {
      await row.hover();
      await row.locator('.tp-workspace-more').click();
    } else {
      await row.locator('.tp-workspace-name').click({ button: 'right' });
    }
    await page.getByRole('menu').waitFor();
    await page.waitForTimeout(300);
    const box = await nav.boundingBox();
    const menu = await page.getByRole('menu').boundingBox();
    const width = Math.max(box.width, menu.x + menu.width - box.x) + 24;
    await page.screenshot({ path: `${out}web-${shot}-${theme}.png`, clip: { x: box.x, y: box.y, width, height: Math.min(box.height, 620) } });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  }
  await page.close();
}
await browser.close();
console.log(`wrote ${out}`);
