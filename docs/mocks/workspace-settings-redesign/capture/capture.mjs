// Photographs the real Workspace settings page (src/web on vite, fed by ui-migration's fixtures plus the
// workspace below) for docs/mocks/workspace-settings-redesign/implemented/, light and dark.
//   (in src/web) npx vite --port 4190 &   then, from the repo root:
//   node docs/mocks/workspace-settings-redesign/capture/capture.mjs
import { chromium } from 'playwright';
import path from 'node:path';
import { installFixtures, installFixedDate } from '../../../../src/web/ui-migration/fixtures.mjs';
import { RUNNER, WORKSPACE } from '../../../../src/web/ui-migration/session-fixtures.mjs';

const BASE = process.env.BASE ?? 'http://127.0.0.1:4190';
const out = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'implemented');
const providers = ['claude', 'codex', 'opencode', 'antigravity', 'dsh', 'cursor', 'grok'].map((p) => `provider:${p}`);
const cloud = { ...RUNNER, name: 'Orbit Cloud', capabilities: ['codex-rate-limit-reset-v2', ...providers, 'os:linux'] };
const mac = { ...RUNNER, id: 'MacMiniRunner000000001', name: "long's Mac mini", online: true,
  capabilities: ['codex-rate-limit-reset-v2', ...providers.filter((p) => p !== 'provider:cursor'), 'os:darwin'] };
const attach = (runner, id, extra = {}) => ({ id, runnerId: runner.id, runner, workDir: '/home/orbit/orbit',
  schedulingMode: 'AUTO', cloneState: 'READY', cloneError: null, ...extra });
const scenes = {
  ready: [attach(cloud, 'att1'), attach(mac, 'att2')],
  states: [attach(cloud, 'att1'), attach({ ...mac, online: false }, 'att2'),
    attach({ ...mac, id: 'Ws05Runner000000000001', name: 'orbit-ws05' }, 'att3', { cloneState: 'CLONING' }),
    attach({ ...cloud, id: 'Ws03Runner000000000001', name: 'orbit-ws03' }, 'att4', { cloneState: 'FAILED', cloneError: 'permission denied' }),
    attach({ ...cloud, id: 'GpuRunner0000000000001', name: 'GPU box' }, 'att5', { schedulingMode: 'MANUAL' })],
};
const workspace = (machines) => ({ ...WORKSPACE, name: 'orbit-ws01', source: 'GITHUB', machines, runnerId: cloud.id,
  repoUrl: 'https://github.com/acme/orbit', workDir: '/home/orbit/orbit', enableWorktree: true, env: {},
  subagentsEnabled: true, workflowsEnabled: true, enabled: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/chromium', args: ['--no-sandbox'] });
for (const [scene, machines] of Object.entries(scenes)) {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: scene === 'ready' ? 2600 : 900 }, deviceScaleFactor: 2, colorScheme: theme,
      locale: 'en-US', timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce', serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    await installFixedDate(page);
    await installFixtures(page, { theme });
    const ws = workspace(machines);
    await page.route('**/api/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      if (route.request().method() !== 'GET') return route.fulfill({ status: 200, json: {} });
      if (pathname === '/api/workspaces') return route.fulfill({ json: [ws] });
      if (pathname === `/api/workspaces/${ws.id}`) return route.fulfill({ json: { ...ws, sessionCount: 26,
        lastActiveAt: new Date(Date.now() - 6 * 3600e3).toISOString(), landing: { mode: 'PUSH_AS_ME', pushAsMe: { available: true }, lastRefusal: null } } });
      if (pathname === '/api/runners') return route.fulfill({ json: [cloud, mac] });
      return route.fallback();
    });
    await page.goto(`${BASE}/settings/workspaces/${ws.id}`);
    await page.locator('.settings-header-title').waitFor();
    await page.waitForFunction(() => !document.querySelector('.boot-cap')?.checkVisibility?.());
    await page.waitForTimeout(800);
    const pageEl = page.locator('.workspace-page');
    if (scene === 'ready') await pageEl.screenshot({ path: `${out}/page-${theme}.png` });
    else await page.locator('.workspace-section-machines').screenshot({ path: `${out}/machines-states-${theme}.png` });
    await context.close();
  }
}
await browser.close();
console.log('done');
