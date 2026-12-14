// After a parity run that found new drift, file one Orbit task for an agent to align the Mac side, so a web UI change
// reaches the Mac without the owner aligning the page by hand (project "macOS client matches the web", criterion 6).
//
//   node file-task.mjs --report <dir> [--dry-run | --probe]
//
// Reads <dir>/report.json (compare.mjs), uploads report.md and each drifted page's pictures (web | Mac now, and the
// accepted | now diffs) as attachments, and files the task under ORBIT_PROJECT_ID, assigned to ORBIT_ASSIGNEE_ID,
// with the report's findings, the web change that set it off (the push event's commits) and the Swift files each page
// is drawn by (harness/pages.mjs). Only drift where the web side changed is filed ("web changed, Mac did not follow"
// or "both changed"): a page whose Mac alone changed is what a landed Mac alignment leaves until its shots are
// accepted, so it is listed in the job summary and in report.md, and filed for nobody. A page that an open parity task already covers (label `parity:<page>`) is left to
// that task. --dry-run sends nothing and prints, in order, every request it would send (the token left out).
// --probe files it for real but held from running (autoRunWhenReady false), titled and labelled as a probe of this
// filer (`parity-probe`, never `parity-drift`), for a probe branch to show the whole path; cancel it afterwards.
//
// Environment: ORBIT_PARITY_TOKEN (a personal access token with tasks:read and tasks:write), ORBIT_SERVER_URL
// (default https://orbitd.io), ORBIT_PROJECT_ID, ORBIT_ASSIGNEE_ID; GITHUB_* and GITHUB_EVENT_PATH from Actions.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const { PAGES, SETTINGS_PAGES, FOLLOWING_CARD_PAGES, FOLLOWING_STATE_PAGES, STORAGE_PAGES, SHARED_SWIFT } = await import(pathToFileURL(join(HERE, '../harness/pages.mjs')).href);
const SWIFT_ROOT = 'src/macos/OrbitApp/Sources/OrbitApp';
const MAX_PICTURES = 24;
// The task's description names at most this many regions per page, size and side, and elements per region, and past
// MAX_DETAIL characters a page keeps only its verdicts and Swift files: report.md, attached, has everything.
const MAX_REGIONS = 3;
const MAX_ELEMENTS = 3;
const MAX_DETAIL = 20000;

const argv = process.argv.slice(2);
const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const DRY = argv.includes('--dry-run');
const PROBE = argv.includes('--probe');
const REPORT = opt('--report');
if (!REPORT) {
  console.error('usage: node file-task.mjs --report <dir> [--dry-run | --probe]');
  process.exit(2);
}
const env = (name, fallback) => {
  const v = process.env[name] || fallback;
  if (!v && !DRY) { console.error(`${name} is not set`); process.exit(2); }
  return v;
};
const SERVER = env('ORBIT_SERVER_URL', 'https://orbitd.io').replace(/\/$/, '');
const TOKEN = env('ORBIT_PARITY_TOKEN');
const PROJECT = env('ORBIT_PROJECT_ID');
const ASSIGNEE = env('ORBIT_ASSIGNEE_ID');

const report = JSON.parse(readFileSync(join(REPORT, 'report.json'), 'utf8'));
const byKey = Object.fromEntries([...PAGES, ...SETTINGS_PAGES, ...FOLLOWING_CARD_PAGES, ...FOLLOWING_STATE_PAGES, ...STORAGE_PAGES].map((p) => [p.key, p]));
// Drift is filed only where the web moved; a Mac that moved alone is reported, not filed.
const webMoved = (p) => p.sizes.some((e) => e.drift && e.verdict !== 'Mac changed, web did not');
const macOnly = report.pages.filter((p) => p.drift && !webMoved(p));
if (macOnly.length) {
  const line = `Mac changed, web did not, on ${macOnly.map((p) => p.key).join(', ')}: not filed. Accept those Mac shots if the change was intended (parity/README.md), otherwise restore the Mac.`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n\n**${line}**\n`);
}
const drifted = report.pages.filter(webMoved);
if (!drifted.length) { console.log('no new web-side differences: nothing to file'); process.exit(0); }

// One request to the Orbit API. A dry run prints it instead and answers as the server would, with placeholders.
async function api(method, path, body) {
  if (DRY) {
    const shown = body instanceof FormData
      ? `multipart/form-data: ${[...body.entries()].map(([k, v]) => `${k}=${v.name} (${v.type}, ${v.size} bytes)`).join(', ')}`
      : body ? JSON.stringify(body, null, 2) : '';
    console.log(`\n${method} ${SERVER}/api${path}\nAuthorization: Bearer <ORBIT_PARITY_TOKEN>${shown ? `\n${shown}` : ''}`);
    if (path.startsWith('/tasks/page')) return { items: [], nextCursor: null };
    if (path === '/attachments') return { id: `<id of ${[...body.values()][0].name}>` };
    return { publicId: '<new task id>' };
  }
  const res = await fetch(`${SERVER}/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : null;
}

// Pages an open parity task is already aligning.
const covered = new Set();
let cursor;
do {
  const q = new URLSearchParams({ projectId: PROJECT, status: 'ONGOING', labels: 'parity-drift', limit: '100', ...(cursor ? { cursor } : {}) });
  const page = await api('GET', `/tasks/page?${q}`);
  for (const t of page.items) for (const l of t.labels ?? []) if (l.startsWith('parity:')) covered.add(l.slice('parity:'.length));
  cursor = page.nextCursor;
} while (cursor);
const pages = drifted.filter((p) => !covered.has(p.key));
for (const p of drifted) if (covered.has(p.key)) console.log(`${p.key}: an open parity task already covers it`);
if (!pages.length) { console.log('every drifted page is covered by an open parity task: nothing to file'); process.exit(0); }

// The web change that set this run off: the push's commits and the web files they touched.
const event = process.env.GITHUB_EVENT_PATH && existsSync(process.env.GITHUB_EVENT_PATH) ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
const commits = event.commits ?? [];
const webFiles = [...new Set(commits.flatMap((c) => [...(c.added ?? []), ...(c.modified ?? []), ...(c.removed ?? [])]).filter((f) => f.startsWith('src/web/src/')))];
const sha = report.sha ?? process.env.GITHUB_SHA ?? 'local';
const ref = process.env.GITHUB_REF_NAME ?? '';
const run = report.run;
const repo = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}` : null;

// Attachments: the report, then each page's pictures, pairs first, up to MAX_PICTURES.
const pictures = pages.flatMap((p) => p.sizes.filter((e) => e.drift).flatMap((e) => [e.pair, ...Object.values(e.sides).map((s) => s.diff)])).filter(Boolean);
const files = ['report.md', ...pictures.slice(0, MAX_PICTURES)].filter((f) => existsSync(join(REPORT, f)));
const attachmentIds = [];
for (const f of files) {
  const form = new FormData();
  const type = f.endsWith('.png') ? 'image/png' : 'text/markdown';
  form.append('file', new Blob([readFileSync(join(REPORT, f))], { type }), f.replaceAll('/', '-'));
  attachmentIds.push((await api('POST', '/attachments', form)).id);
}

const keys = pages.map((p) => p.key);
const names = pages.map((p) => p.title).join(', ');
const lines = [
  ...(PROBE ? ['**A probe of the parity filer, filed from a probe branch with an injected drift. Do not run it: cancel it.**', ''] : []),
  `The web-vs-Mac parity check found new differences on ${pages.length === 1 ? 'one page' : `${pages.length} pages`}${ref ? ` on \`${ref}\`` : ''}. Align the Mac (SwiftUI) side to the web.`,
  '',
  `- Run: ${run ?? '(local run)'}${run ? ` (artifact \`macos-web-parity\`: shots, diffs, report; \`gh run download ${run.split('/').pop()} -n macos-web-parity\`)` : ''}`,
  `- Commit: ${repo ? `${repo}/commit/${sha}` : sha}`,
  `- Attached: ${files.map((f) => `\`${f}\``).join(', ')}${pictures.length > MAX_PICTURES ? ` (the first ${MAX_PICTURES} pictures; the rest are in the artifact)` : ''}`,
  '',
  '## The web change',
  '',
  ...(commits.length ? commits.map((c) => `- ${c.id.slice(0, 10)} ${c.message.split('\n')[0]}`)
    : process.env.GITHUB_EVENT_NAME === 'schedule' ? [`- The daily run: the commits to \`${ref}\` in the day before ${sha.slice(0, 10)}${repo ? ` (${repo}/commits/${sha})` : ''}.`]
    : ['- (no push event: see the commit above)']),
  ...(webFiles.length ? ['', 'Web files it touched:', '', ...webFiles.map((f) => `- \`${f}\``)] : []),
  '',
];
let leftOut = 0;
for (const p of pages) {
  const page = byKey[p.key];
  lines.push(`## ${p.title} (\`${p.key}\`)`, '');
  const detail = lines.join('\n').length < MAX_DETAIL;
  if (!detail) leftOut++;
  for (const e of p.sizes.filter((s) => s.drift)) {
    lines.push(`${e.size}: **${e.verdict}**${detail ? '' : ' (details in report.md)'}`, '');
    if (!detail) continue;
    for (const [side, s] of Object.entries(e.sides)) {
      for (const f of s.findings) lines.push(`- ${f}`);
      for (const r of s.regions.slice(0, MAX_REGIONS)) {
        const more = r.elements.length - MAX_ELEMENTS + (r.moreElements ?? 0);
        const els = [...r.elements.slice(0, MAX_ELEMENTS), ...(more > 0 ? [`and ${more} more`] : [])];
        lines.push(`- ${side === 'web' ? 'Web' : 'Mac'}, ${r.zone}, x ${r.x}–${r.x + r.w} y ${r.y}–${r.y + r.h} pt${els.length ? `: ${els.join('; ')}` : ''}`);
      }
      if (s.regions.length > MAX_REGIONS) lines.push(`- and ${s.regions.length - MAX_REGIONS} more ${side === 'web' ? 'web' : 'Mac'} regions (report.md)`);
    }
    lines.push('');
  }
  lines.push(`Swift files that draw it (under \`${SWIFT_ROOT}/\`): ${(page?.swift ?? []).map((f) => `\`${f}\``).join(', ') || '(none listed)'}; shared by every page: ${SHARED_SWIFT.map((f) => `\`${f}\``).join(', ')}.`, '');
}
if (leftOut) lines.push(`**${leftOut} of ${pages.length} pages are listed without their regions, to keep this description short: the attached \`report.md\` has every page's regions in full.**`, '');
lines.push(
  '## How to do it',
  '',
  '1. Read the report and the pictures. Verdicts: "web changed, Mac did not follow" means the Mac has to follow the web\'s change; "both changed" means compare the two and make the Mac match the web; "Mac changed, web did not" means the Mac moved away from the accepted state, so put it back unless the change was intended.',
  '2. Follow the project\'s instructions (project_get), including the Before/After screenshot rule. This run\'s Mac shots are the "Before" for these pages.',
  '3. Change the Swift views above, scoped to macOS (`#if os(macOS)` or a Mac-only view), never an iPhone layout. Leave OrbitKit alone unless the coordinator agrees.',
  `4. Run the parity check on your branch: \`git push origin HEAD:refs/heads/probe/macos-web-parity-<short-name>\` (docs/mocks/macos-web-alignment/parity/README.md). Once the Mac matches the web, accept that run\'s shots for these pages: \`node docs/mocks/macos-web-alignment/parity/compare.mjs --accept --shots <run's shots dir> --pages ${keys.join(',')}\`, then commit \`parity/baseline/\`.`,
  '5. Run the check again on your branch: it must report no new difference for these pages. Cite both runs, the Swift change and the baseline commit in your evidence.',
);

const task = {
  title: `${PROBE ? 'Probe of the parity filer: ' : ''}Align the Mac to the web: ${names}`.slice(0, 200),
  description: lines.join('\n'),
  acceptanceCriteria: `A parity run of this task's branch reports no new difference for ${keys.map((k) => `\`${k}\``).join(', ')}, with the Mac following the web change (web | Mac pictures cited), after a Swift change scoped to macOS and an accepted baseline for those pages. The runs, the Swift change and the baseline commit are cited.`,
  completionCriterion: 'EVIDENCE_JUDGMENT',
  projectId: PROJECT,
  assigneeId: ASSIGNEE,
  labels: PROBE ? ['parity-probe'] : ['parity-drift', ...keys.map((k) => `parity:${k}`)],
  idempotencyKey: `${PROBE ? 'parity-probe' : 'parity-drift'}:${sha}:${keys.join(',')}`.slice(0, 200),
  attachmentIds,
  ...(PROBE ? { autoRunWhenReady: false } : {}),
};
const created = await api('POST', '/tasks', task);
const id = created?.publicId ?? created?.id ?? created?.entity?.publicId;
if (DRY) {
  console.log(`\ndry run: nothing was sent; a real run would file "${task.title}" for ${keys.join(', ')}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n\n**Dry run:** a run on main or the project line would file "${task.title}" for ${keys.join(', ')}; the requests are in the "File an alignment task" step's log.\n`);
  process.exit(0);
}
console.log(`filed task ${id}: ${task.title}`);
console.log(`${SERVER}/tasks/${id}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n\n**${PROBE ? 'Probe task filed (held)' : 'Alignment task filed'}:** [${task.title}](${SERVER}/tasks/${id}) for ${keys.join(', ')}.\n`);
}
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `task=${id}\n`);
