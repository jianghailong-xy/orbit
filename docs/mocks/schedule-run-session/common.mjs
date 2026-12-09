import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
export const WT = '/root/.orbit/worktrees/01a239a9-04e9-764b-8121-2de4dc22c4b9';
export const DIST = '/mnt/tmp/tmp/slr/dist2';
const req = createRequire(path.join(WT, 'src/web/package.json'));
export const { chromium } = req('playwright');
export const fx = await import(path.join(WT, 'src/web/ui-migration/fixtures.mjs'));
export const SF = await import(path.join(WT, 'src/web/ui-migration/session-fixtures.mjs'));
export const S = await import(path.join(WT, 'src/web/src/test/scheduleFixtures.ts'));
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png' };
export function serve(port) {
  return http.createServer(async (rq, rs) => {
    const p = decodeURIComponent(new URL(rq.url, 'http://x').pathname);
    const file = path.join(DIST, p);
    let body, type = types[path.extname(file)] ?? 'application/octet-stream';
    try { body = await readFile(file); } catch { body = await readFile(path.join(DIST, 'index.html')); type = 'text/html'; }
    rs.writeHead(200, { 'content-type': type }); rs.end(body);
  }).listen(port);
}
export async function freeze(page, t) {
  await page.addInitScript((t) => {
    window.Date = new Proxy(Date, {
      construct: (D, a) => Reflect.construct(D, a.length ? a : [t]),
      apply: (D) => new D(t).toString(),
      get: (D, k) => (k === 'now' ? () => t : Reflect.get(D, k)),
    });
  }, t);
}
