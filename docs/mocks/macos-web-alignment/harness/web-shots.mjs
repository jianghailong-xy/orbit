// The web half of the board: sign in as the seeded owner, open every board page, and photograph
// it at the Mac's default window (1100x720) and at a wide one (1600x1000).
//
//   WEB=http://127.0.0.1:<web port> SEED=<out>/seed.json SHOTS=<dir> node web-shots.mjs [page…]
//
// Pages and their addresses come from pages.mjs, shared with the Mac harness's page list.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXTRA_PAGES, FOLLOWING_CARD_PAGES, FOLLOWING_STATE_PAGES, PAGES, SETTINGS_PAGES, SIZES, DEFAULT_SIZE_KEYS, STORAGE_PAGES, TASK_PANEL_PAGES } from './pages.mjs';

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

// Runs in the page: every visible element that has words of its own or is a control, with its box (CSS px from the
// viewport's top left), the colours and type it is drawn with, and whether its words are a time that changes from
// run to run ("2m ago", "8:19 AM"), which the parity check masks.
function layoutBoxes() {
  // "2m ago" and "8:19 AM" change from run to run; so does the elapsed time of a run going now ("Running · 8m",
  // "1h 12m", "<1m") — a live run's age is never the same twice.
  const TIME = /\b(just now|(<)?\d+\s?(s|m|h|d|w|mo|y)\s+ago|\d+\s+(second|minute|hour|day|week|month|year)s?\s+ago|in\s+\d+\s?(s|m|h|d|min|mins|minutes?|hours?|days?)\b|\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?|<1m|\d+\s?m\b|\d+\s?h\s?(\d+\s?m)?\b)/i;
  const CONTROLS = new Set(['button', 'a', 'input', 'textarea', 'select', 'svg', 'img']);
  const out = [];
  for (const el of document.body.querySelectorAll('*')) {
    const tag = el.tagName.toLowerCase();
    if (tag !== 'svg' && el.closest('svg')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
    if (!own && !CONTROLS.has(tag) && !el.getAttribute('role')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const text = (own || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || '').slice(0, 2000);
    out.push({
      tag, text,
      x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
      style: {
        color: cs.color, background: cs.backgroundColor, fontSize: cs.fontSize, fontWeight: cs.fontWeight,
        borderRadius: cs.borderRadius, border: parseFloat(cs.borderTopWidth) ? `${cs.borderTopWidth} ${cs.borderTopColor}` : '', opacity: cs.opacity,
      },
      ...(TIME.test(own) ? { volatile: true } : {}),
    });
  }
  return out;
}

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
// Settings' own pages, the Following pages, the extra pages and the task-panel pages only when named; a Mac-only page has no
// web address. A page marked `dark` is shot in a browser that prefers dark (the owner's theme is the system's), the rest in
// a light one.
const named = [...SETTINGS_PAGES, ...FOLLOWING_CARD_PAGES, ...FOLLOWING_STATE_PAGES, ...STORAGE_PAGES, ...EXTRA_PAGES, ...TASK_PANEL_PAGES].filter((s) => s.web && only.includes(s.key));
const shot = [...PAGES, ...named].filter((p) => !only.length || only.includes(p.key));
// A page's `sizes` names the size keys it is shot at (pages.mjs); the rest take the board's two.
const pageSizes = (p) => p.sizes ?? DEFAULT_SIZE_KEYS;
for (const [size, scheme] of SIZES.filter((s) => !process.env.SIZES || process.env.SIZES.split(',').includes(s.key))
  .flatMap((s) => [[s, 'light'], [s, 'dark']])) {
  const pages = shot.filter((p) => (p.dark ? 'dark' : 'light') === scheme && pageSizes(p).includes(size.key));
  if (!pages.length) continue;
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: Number(process.env.DSF ?? 1),
    colorScheme: scheme,
    timezoneId: 'UTC',
    locale: 'en-US',
  });
  await context.addInitScript(([access, refresh]) => {
    localStorage.setItem('orbit_token', access);
    localStorage.setItem('orbit_refresh', refresh);
  }, [login.accessToken, login.refreshToken]);
  const page = await context.newPage();
  for (const p of pages) {
    const url = `${WEB}${p.web(seed)}`;
    await page.goto(url, { waitUntil: 'networkidle' }).catch(() => undefined);
    await page.waitForTimeout(p.settleMs ?? 2500);
    if (p.webAct) await p.webAct(page, seed).catch((e) => console.log(`  ${p.key}: act failed: ${e.message}`));
    const file = join(SHOTS, `${p.key}-${size.key}-web.png`);
    await page.screenshot({ path: file });
    // The page's layout boxes beside its picture, for the parity check (../parity/compare.mjs).
    writeFileSync(join(SHOTS, `${p.key}-${size.key}-web.boxes.json`), JSON.stringify(await page.evaluate(layoutBoxes)));
    console.log(`${p.key} ${size.key}: ${url} -> ${file}`);
  }
  await context.close();
}
await browser.close();
