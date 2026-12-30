#!/usr/bin/env node
/** Screenshots of the real SessionSandboxesStrip and Settings active-preview row (preview-rows-evidence harness). */
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';

const repo = fileURLToPath(new URL('..', import.meta.url));
const web = `${repo}/src/web`;
const out = `${repo}/.orbit-evidence/preview-rows-evidence`;
const baseURL = 'http://127.0.0.1:5198';

const stripScenes = ['runner-asleep', 'connecting-files', 'live', 'failure-try-again'];
const viewports = [
  { tag: 'desktop', width: 1280, height: 900 },
  { tag: 'phone', width: devices['iPhone 13'].viewport.width, height: devices['iPhone 13'].viewport.height },
];

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(baseURL);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('preview-rows-evidence server did not start');
}

await new Promise((resolve, reject) => {
  const build = spawn('npx', ['vite', 'build', '--config', 'preview-rows-evidence/vite.config.ts'], { cwd: web, stdio: 'inherit' });
  build.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`vite build exited ${code}`))));
});

const preview = spawn(
  'npx',
  ['vite', 'preview', '--config', 'preview-rows-evidence/vite.config.ts', '--host', '127.0.0.1', '--bypass-lock'],
  {
  cwd: web,
  stdio: 'pipe',
});
preview.stderr?.on('data', () => {});

try {
  await waitForServer();
  await mkdir(out, { recursive: true });
  const browser = await chromium.launch();

  async function shot(name, query, vp) {
    const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
    const theme = name.endsWith('-dark') ? 'dark' : 'light';
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(`${baseURL}/?${query}`, { waitUntil: 'networkidle' });
    if (!query.includes('target=settings')) {
      await page.locator('.sandbox-strip .bg-tray-row').waitFor({ timeout: 60_000 });
      await page.locator('.sandbox-strip .bg-tray-row').click();
      await page.locator('.sandbox-preview-row').waitFor({ timeout: 60_000 });
    } else {
      await page.locator('.sandbox-account-preview-row').waitFor();
    }
    await page.evaluate(() => document.fonts.ready);
    const root = page.locator('[data-evidence-root]');
    await root.screenshot({ path: `${out}/${name}.png`, animations: 'disabled' });
    await page.close();
  }

  for (const scene of stripScenes) {
    for (const theme of ['light', 'dark']) {
      for (const vp of viewports) {
        await shot(`${scene}-${vp.tag}-${theme}`, `target=strip&scene=${scene}&theme=${theme}`, vp);
      }
    }
  }
  for (const theme of ['light', 'dark']) {
    for (const vp of viewports) {
      await shot(`settings-failure-${vp.tag}-${theme}`, `target=settings&theme=${theme}`, vp);
    }
  }

  await browser.close();
  console.log('wrote', out);
} finally {
  preview.kill('SIGTERM');
}