// Renders a board HTML to a PNG of its .board element with a local Chrome, over the DevTools protocol (no Playwright):
//   node capture/render.mjs <board.html> <out.png>
// CHROME overrides the browser path (default: Google Chrome on macOS).
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [file, out] = process.argv.slice(2);
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = mkdtempSync(path.join(tmpdir(), 'board-render-'));
const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--hide-scrollbars', 'about:blank']);
const wsUrl = await new Promise((resolve, reject) => {
  let buf = '';
  proc.stderr.on('data', (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\S+)/); if (m) resolve(m[1]); });
  proc.on('exit', () => reject(new Error('Chrome exited:\n' + buf)));
});
const port = new URL(wsUrl).port;
const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const waiting = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } });
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const n = ++id; waiting.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: n, method, params }));
});
await send('Emulation.setDeviceMetricsOverride', { width: 1760, height: 1000, deviceScaleFactor: 1.5, mobile: false });
await send('Page.enable');
await send('Page.navigate', { url: 'file://' + path.resolve(file) });
await new Promise((r) => setTimeout(r, 1500));
await send('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => 1)', awaitPromise: true });
const { result } = await send('Runtime.evaluate', {
  expression: 'JSON.stringify((() => { const r = document.querySelector(".board").getBoundingClientRect(); return { x: r.x, y: r.y + scrollY, width: r.width, height: r.height }; })())',
  returnByValue: true,
});
const clip = { ...JSON.parse(result.value), scale: 1 };
const shot = await send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true });
writeFileSync(out, Buffer.from(shot.data, 'base64'));
ws.close(); proc.kill();
console.log(`${out}: ${Math.round(clip.width)}x${Math.round(clip.height)} css px`);
