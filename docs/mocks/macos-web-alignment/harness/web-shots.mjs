// The web half of the board: sign in as the seeded owner, open every board page, and photograph
// it at the Mac's default window (1100x720) and at a wide one (1600x1000).
//
//   WEB=http://127.0.0.1:<web port> SEED=<out>/seed.json SHOTS=<dir> node web-shots.mjs [page…]
//
// Pages and their addresses come from pages.mjs, shared with the Mac harness's page list.
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXTRA_PAGES, PAGES, SETTINGS_PAGES, SIZES } from './pages.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(HERE, '../../../../src/web/package.json'));
const { chromium } = require('playwright');

const WEB = process.env.WEB ?? 'http://127.0.0.1:5180';
const seed = JSON.parse(readFileSync(process.env.SEED, 'utf8'));
const SHOTS = process.env.SHOTS;
mkdirSync(SHOTS, { recursive: true });
const only = process.argv.slice(2);

const login = await fetch(`${WEB}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: seed.owner.email, password: seed.owner.password }),
}).then((r) => r.json());
if (!login.accessToken) throw new Error(`login failed: ${JSON.stringify(login)}`);

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
for (const size of SIZES.filter((s) => !process.env.SIZES || process.env.SIZES.split(',').includes(s.key))) {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: Number(process.env.DSF ?? 1),
    colorScheme: 'light',
    timezoneId: 'UTC',
    locale: 'en-US',
  });
  await context.addInitScript(([access, refresh]) => {
    localStorage.setItem('orbit_token', access);
    localStorage.setItem('orbit_refresh', refresh);
  }, [login.accessToken, login.refreshToken]);
  const page = await context.newPage();
  // Settings' own pages and the extra pages only when named; a Mac-only page has no web address.
  for (const p of [...PAGES, ...[...SETTINGS_PAGES, ...EXTRA_PAGES].filter((s) => s.web && only.includes(s.key))]) {
    if (only.length && !only.includes(p.key)) continue;
    const url = `${WEB}${p.web(seed)}`;
    await page.goto(url, { waitUntil: 'networkidle' }).catch(() => undefined);
    await page.waitForTimeout(p.settleMs ?? 2500);
    if (p.webAct) await p.webAct(page, seed).catch((e) => console.log(`  ${p.key}: act failed: ${e.message}`));
    const file = join(SHOTS, `${p.key}-${size.key}-web.png`);
    await page.screenshot({ path: file });
    console.log(`${p.key} ${size.key}: ${url} -> ${file}`);
  }
  await context.close();
}
await browser.close();
