// Renders docs/mocks/ios-settings-sandboxes/01-board.html to 2x PNGs:
//   01-board.png (full board), 01-board-part-1.png, 01-board-part-2.png, 01-board-part-3.png.
// Usage: node docs/mocks/ios-settings-sandboxes/render.mjs
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const candidates = [
  process.env.CHROME,
  `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
  `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`,
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].filter(Boolean);
const CHROME = candidates.find((p) => existsSync(p));
if (!CHROME) {
  console.error('No Chromium binary found. Set CHROME=/path/to/chrome');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9600 + Math.floor(Math.random() * 300);
const profile = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ios-sb-mock-'));
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    `--remote-debugging-port=${port}`,
    '--allow-file-access-from-files',
    `--user-data-dir=${profile}`,
    '--hide-scrollbars',
    '--lang=en-US',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let target;
for (let i = 0; i < 80 && !target; i++) {
  await sleep(200);
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((t) => t.type === 'page');
  } catch {}
}
if (!target) {
  console.error('Chrome did not start');
  chrome.kill();
  process.exit(1);
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) =>
  (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 2040, height: 1400, deviceScaleFactor: 2, mobile: false });
await send('Page.navigate', { url: `file://${join(here, '01-board.html')}` });
await sleep(700);
await evaluate('document.fonts.ready');
await sleep(200);

async function capture(selector, outFile, pad = 20) {
  const rect = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.max(0, r.left - ${pad}), y: Math.max(0, r.top - ${pad}), width: r.width + ${pad * 2}, height: r.height + ${pad * 2} };
  })()`);
  if (!rect) throw new Error(`Missing selector: ${selector}`);
  const { result } = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { ...rect, scale: 2 },
  });
  writeFileSync(join(here, outFile), Buffer.from(result.data, 'base64'));
  console.log(`wrote ${outFile} (${Math.round(rect.width)}x${Math.round(rect.height)} @2x)`);
}

await capture('.board', '01-board.png', 0);
await capture('#part-1', '01-board-part-1.png', 24);
await capture('#part-2', '01-board-part-2.png', 24);
await capture('#part-3', '01-board-part-3.png', 24);

ws.close();
chrome.kill();
