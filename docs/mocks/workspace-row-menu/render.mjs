// Renders 01-board.html to one PNG per section.b-part (01-board-1.png …) with the system Chromium over CDP.
//   node render.mjs            (run from anywhere; needs /usr/bin/chromium and Node 22+ for WebSocket)
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = path.dirname(new URL(import.meta.url).pathname);
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn('/usr/bin/chromium', ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'wrm-'))}`, 'about:blank'], { stdio: 'ignore' });

let targets;
for (let i = 0; i < 50 && !targets; i++) {
  await new Promise((r) => setTimeout(r, 200));
  targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => null);
}
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m.result); pending.delete(m.id); });
const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;

await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1200, deviceScaleFactor: 2, mobile: false });
await send('Page.enable');
await send('Page.navigate', { url: `file://${dir}/01-board.html` });
await evaluate('new Promise(r => document.readyState === "complete" ? r() : addEventListener("load", r))');
await evaluate('document.fonts.ready.then(() => 1)');
const h = await evaluate('document.documentElement.scrollHeight');
await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: h, deviceScaleFactor: 2, mobile: false });
const parts = await evaluate('[...document.querySelectorAll("section.b-part")].map(s => { const r = s.getBoundingClientRect(); return { x: r.x, y: r.y + scrollY, width: r.width, height: r.height }; })');
for (const [i, clip] of parts.entries()) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
  writeFileSync(path.join(dir, `01-board-${i + 1}.png`), Buffer.from(data, 'base64'));
}
console.log('parts', parts.length);
ws.close();
chrome.kill();
