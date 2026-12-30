/**
 * Screenshots of the shipped AppPanel (vite preview + app CSS) with a recovering App stubbed via Playwright.
 * Uses ui-migration/installFixtures for workspace bootstrap, then overrides /api/services*.
 *
 *   node scripts/capture-app-restore-recovering-panel.mjs
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { installFixtures } from '../src/web/ui-migration/fixtures.mjs';

const require = createRequire(import.meta.url);
const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)));
const webDir = path.join(root, 'src/web');
const outDir = path.join(root, 'evidence');
const payloads = require(path.join(webDir, 'src/test/servicePayloads.json'));
const port = 4175;
const base = `http://127.0.0.1:${port}`;

const recovering = {
  ...structuredClone(payloads.services[0]),
  id: 'wikids',
  name: 'wikids',
  state: 'DEPLOYING',
  health: 'UNHEALTHY',
  healthDetail: 'The hosted service volume is missing.',
  nextRelease: null,
  recovering: true,
  canRestore: true,
  backup: {
    state: 'OK',
    lastGoodAt: new Date(Date.now() - 38 * 60_000).toISOString(),
    lastFailure: null,
    database: { state: 'OK', completeUntil: new Date(Date.now() - 2 * 60_000).toISOString(), lastFailure: null },
    restore: null,
    restoreTest: {
      id: 't', kind: 'TEST', state: 'DONE', backupId: 'b1', targetAt: null, undoBackupId: null, failure: null,
      startedAt: '2026-12-27T00:00:00.000Z', endedAt: '2026-12-27T00:01:00.000Z',
    },
  },
};

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const preview = spawn('npm', ['run', 'preview', '--', '--host', '127.0.0.1', `--port`, String(port), '--strictPort', '--bypass-lock'], {
    cwd: webDir, stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const onData = (chunk) => {
      if (String(chunk).includes('Local:')) { preview.stdout.off('data', onData); resolve(); }
    };
    preview.stdout.on('data', onData);
    preview.on('exit', (code) => reject(new Error(`preview exited ${code}`)));
    setTimeout(() => reject(new Error('preview timeout')), 60_000);
  });

  const browser = await chromium.launch();
  try {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
      await installFixtures(page, { theme });
      await page.route('**/api/users/me', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const me = { ...payloads.meWithServices, preferences: { ...payloads.meWithServices.preferences, servicesEnabled: true, theme } };
        return json(route, me);
      });
      await page.route('**/api/services**', async (route) => {
        const url = new URL(route.request().url());
        const p = url.pathname.replace(/^\/api/, '');
        if (p === '/services/usage') return json(route, payloads.usage);
        if (p === '/services') return json(route, [recovering]);
        if (p.endsWith('/logs')) return json(route, { ...payloads.logs, data: 'web says hello\n' });
        if (p.endsWith('/backups')) return json(route, { moments: [], backups: [], restoreUndoOffer: 'withholds' });
        if (p.startsWith('/services/')) return json(route, recovering);
        return route.fallback();
      });
      await page.goto(`${base}/settings/apps`, { waitUntil: 'networkidle' });
      await page.locator('.service-list-row', { hasText: 'wikids' }).click();
      const panel = page.locator('.app-panel [data-section="backups"]');
      const restoreBtn = panel.locator('button', { hasText: 'Restore…' });
      await restoreBtn.waitFor({ state: 'visible' });
      await restoreBtn.waitFor({ state: 'attached' });
      if (await restoreBtn.isDisabled()) throw new Error('Restore… is disabled in the screenshot setup');
      await panel.screenshot({ path: path.join(outDir, `app-restore-recovering-${theme}.png`) });
      await page.close();
    }
  } finally {
    await browser.close();
    preview.kill('SIGTERM');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});