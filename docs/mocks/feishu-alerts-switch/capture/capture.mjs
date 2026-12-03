// Real-build shots of Settings → Integrations → Feishu for board docs/mocks/feishu-alerts-switch.
//   node capture.mjs <dist> <out.png> <boxes.json> [alerts:on|off|absent]
// Run from a tree whose node_modules has @playwright/test and whose src/shared/dist is built.
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { FIXED_NOW, installFixedDate, installFixtures } from '../src/web/ui-migration/fixtures.mjs';

const [distArg, outPng, outBoxes, alerts = 'absent'] = process.argv.slice(2);
const dist = resolve(distArg);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = join(dist, path);
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const baseURL = `http://127.0.0.1:${server.address().port}`;

const app = {
  platform: 'LARK', appId: 'cli_a8f2c41e9b3d500d', hasSecret: true, secretUnreadable: false, enabled: true,
  messageDetail: 'FULL', approvalsInFeishu: true, showOrbit: true,
  ...(alerts === 'absent' ? {} : { alertsInFeishu: alerts === 'on' }),
  defaultWorkspaceId: null, ownerOpenId: 'ou_7d1c0f2a', ownerName: 'Sample Owner', botName: 'Orbitd',
  lastConnectedAt: FIXED_NOW, lastEventAt: FIXED_NOW, lastError: null, connectedReplicas: 1,
  access: { mode: 'OWNER_ONLY', workspaceId: null, permissionMode: 'auto', maxRunningPerPerson: 1, sessionsPerDayPerPerson: 10, maxRunningTotal: 3, sessionsPerDayTotal: 50 },
  createdAt: FIXED_NOW, updatedAt: FIXED_NOW,
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 2200 }, deviceScaleFactor: 2, baseURL, locale: 'en-US', timezoneId: 'UTC' });
await installFixedDate(page);
await installFixtures(page, { theme: 'dark' });
await page.route('**/api/**', async (route) => {
  const { pathname } = new URL(route.request().url());
  if (route.request().method() !== 'GET') return route.fallback();
  if (pathname === '/api/integrations/feishu') return route.fulfill({ status: 200, json: { allowed: true, app } });
  if (pathname === '/api/integrations/feishu/chat-routes') return route.fulfill({ status: 200, json: [] });
  return route.fallback();
});
await page.goto('/settings/integrations/feishu');
await page.getByText('Answer approvals in Feishu').waitFor();
await page.locator('#boot').waitFor({ state: 'detached' }).catch(() => {});
await page.waitForTimeout(600);
// The "Your app" card: the ancestor of the switch rows.
const card = page.locator('.admin-signin-row').first().locator('xpath=ancestor::*[contains(@class,"card") or self::section][1]');
const box = await card.boundingBox();
const clip = { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 32 };
console.log('clip', JSON.stringify(clip));
const rows = await page.locator('.admin-signin-row').evaluateAll((els, c) => els.map((e) => {
  const r = e.getBoundingClientRect();
  return { label: e.querySelector('.admin-signin-label')?.textContent?.trim(), x: r.x - c.x, y: r.y - c.y, w: r.width, h: r.height };
}), clip);
await page.screenshot({ path: outPng, clip });
writeFileSync(outBoxes, JSON.stringify({ w: clip.width, h: clip.height, rows }, null, 2));
await browser.close();
server.close();
console.log(outPng, Math.round(clip.width), Math.round(clip.height), rows.map((r) => r.label).join(' | '));
