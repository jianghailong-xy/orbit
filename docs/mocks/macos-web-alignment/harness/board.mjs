// Build the board (../index.html) from the shots in ../shots and the differences in
// ../differences.mjs, then render each of its sections (a page's shots at both sizes with its
// differences table, the shared foundation, the open decisions) to ../board/<id>.png.
//
//   node board.mjs            # after copying a run's shots into ../shots
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PAGES, SIZES } from './pages.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BOARD = join(HERE, '..');
const require = createRequire(join(HERE, '../../../../src/web/package.json'));
const { chromium } = require('playwright');
const { DIFFERENCES, FOUNDATION, OPEN_DECISIONS, RUN, INTRO, AFTER_RUN, AFTER_RUNS = {} } = await import(pathToFileURL(join(BOARD, 'differences.mjs')).href);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// `code` in the data is written with backticks; everything else is plain text.
const fmt = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
const files = (list) => list.map((f) => `<code>${esc(f)}</code>`).join('<br>');

// A row's `after` is what the task that took it on left: the column shows only on a table where a row has one.
function table(rows) {
  const after = rows.some((r) => r.after);
  return `<table class="diff">
  <thead><tr><th>#</th><th>Area</th><th>Web</th><th>Mac before</th><th>Change on the Mac</th><th>Swift file(s)</th><th>Scope</th>${after ? '<th>After</th>' : ''}</tr></thead>
  <tbody>${rows.map((r, i) => `
    <tr><td>${i + 1}</td><td>${esc(r.area)}</td><td>${fmt(r.web)}</td><td>${fmt(r.mac)}</td><td>${fmt(r.change)}</td>
      <td>${files(r.files)}</td><td><span class="scope scope-${r.scope === 'foundation' ? 'f' : 'p'}">${r.scope === 'foundation' ? 'shared foundation' : 'page-specific'}</span></td>${after ? `<td class="after">${r.after ? fmt(r.after) : ''}</td>` : ''}</tr>`).join('')}
  </tbody></table>`;
}

function shot(page, size, client) {
  const file = `shots/${page.key}-${size.key}-${client}.png`;
  const who = client === 'web' ? 'web' : client === 'mac-after' ? 'Mac after its alignment' : 'Mac';
  return existsSync(join(BOARD, file))
    ? `<a href="${file}"><img src="${file}" alt="${esc(page.title)} on the ${who} at ${size.key}" loading="lazy"></a>`
    : `<div class="missing">no ${client} shot</div>`;
}

// The Mac's after-shots, where a run of the shared-foundation task (or a later one) put them beside the first ones.
const hasAfter = (page, size) => existsSync(join(BOARD, `shots/${page.key}-${size.key}-mac-after.png`));

const sections = PAGES.map((page) => `
<section class="page" id="${page.key}">
  <h2>${esc(page.title)} <span class="key">${page.key}</span></h2>
  ${AFTER_RUNS[page.key] ? `<p class="run">${AFTER_RUNS[page.key]}</p>` : ''}
  ${SIZES.map((size) => `
  <div class="pair${hasAfter(page, size) ? ' three' : ''}">
    <div><h3>Web · ${size.key}</h3>${shot(page, size, 'web')}</div>
    <div><h3>Mac${hasAfter(page, size) ? ' before' : ''} · ${size.key}</h3>${shot(page, size, 'mac')}</div>
    ${hasAfter(page, size) ? `<div><h3>Mac after · ${size.key}</h3>${shot(page, size, 'mac-after')}</div>` : ''}
  </div>`).join('')}
  <h3 class="diff-h">Differences</h3>
  ${table(DIFFERENCES[page.key] ?? [])}
</section>`).join('\n');

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>Mac vs web: gap inventory board</title>
<style>
  :root { --b: #dee0e3; --t: #1f2329; --m: #646a73; --brand: #3370ff; }
  body { font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; color: var(--t); margin: 0; background: #f5f6f7; }
  header, section, .block { background: #fff; margin: 16px auto; max-width: 1840px; padding: 20px 28px; border: 1px solid var(--b); border-radius: 10px; }
  h1 { font-size: 24px; margin: 0 0 6px; } h2 { font-size: 20px; margin: 0 0 12px; } h3 { font-size: 13px; color: var(--m); margin: 0 0 6px; font-weight: 600; }
  .key { font: 12px ui-monospace, Menlo, monospace; color: var(--m); background: #f1f1f4; padding: 2px 6px; border-radius: 4px; vertical-align: middle; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 18px; }
  .pair.three { grid-template-columns: 1fr 1fr 1fr; }
  .after { background: #f3f9f4; }
  .pair img { width: 100%; border: 1px solid var(--b); border-radius: 6px; display: block; }
  .missing { border: 1px dashed var(--b); border-radius: 6px; padding: 60px; text-align: center; color: var(--m); }
  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th, td { border: 1px solid var(--b); padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f7f8fa; font-weight: 600; }
  td:first-child { color: var(--m); width: 24px; }
  code { font: 12px ui-monospace, Menlo, monospace; background: #f1f1f4; padding: 0 3px; border-radius: 3px; }
  .scope { white-space: nowrap; font-size: 12px; padding: 1px 6px; border-radius: 10px; }
  .scope-f { background: #eaf1ff; color: #245ae0; } .scope-p { background: #f1f1f4; color: #47474c; }
  nav a { margin-right: 12px; color: var(--brand); text-decoration: none; }
  ol li, ul li { margin: 4px 0; }
  .diff-h { margin-top: 8px; }
</style></head>
<body>
<p><strong><a href="final.html">Final sign-off: web and Mac shots of every page, with the remaining differences</a></strong></p>
<header>
  <h1>Mac vs web: gap inventory board</h1>
  ${INTRO}
  <p class="run">${RUN}</p>
  ${AFTER_RUN ? `<p class="run">${AFTER_RUN}</p>` : ''}
  <nav>${PAGES.map((p) => `<a href="#${p.key}">${esc(p.title)}</a>`).join('')}<a href="#foundation">Shared foundation</a><a href="#decisions">Open decisions</a></nav>
</header>
<div class="block" id="foundation">
  <h2>Shared foundation (first, before any page)</h2>
  <p>Rows marked <span class="scope scope-f">shared foundation</span> on the pages below, gathered: each moves many pages at once.</p>
  ${table(FOUNDATION)}
</div>
${sections}
<div class="block" id="decisions">
  <h2>Open decisions</h2>
  ${OPEN_DECISIONS}
</div>
</body></html>
`;
writeFileSync(join(BOARD, 'index.html'), html);
console.log('wrote index.html');

if (process.env.NO_RENDER === '1') process.exit(0);
// The PNG renders: each page's section of the board, and each pair on its own.
mkdirSync(join(BOARD, 'board'), { recursive: true });
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await browser.newPage({ viewport: { width: 1900, height: 1200 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(join(BOARD, 'index.html')).href, { waitUntil: 'load' });
await page.waitForTimeout(500);
for (const id of ['foundation', ...PAGES.map((p) => p.key), 'decisions']) {
  await page.locator(`#${id}`).screenshot({ path: join(BOARD, 'board', `${id}.png`) });
  console.log(`board/${id}.png`);
}
await browser.close();
