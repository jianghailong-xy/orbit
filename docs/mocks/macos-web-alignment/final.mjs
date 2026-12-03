// Builds final.html: the sign-off board. Final web | Mac shots of every page (shots/final/, one harness run on the
// project branch tip fe0588e8ee: runs 46836971049 board pages, 46831187571 Settings pages) and the remaining
// differences, one line each, grouped by page, for the owner to accept or reject row by row.
//   node final.mjs
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const { PAGES, SETTINGS_PAGES, FOLLOWING_CARD_PAGES, SIZES } = await import(pathToFileURL(join(HERE, 'harness/pages.mjs')).href);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// [page key, difference, task that listed it, the owner's ruling when one was given after sign-off]
const T = { found: 'foundation 354BJR9z', console: 'console 354BJRAm', pt: 'projects/tasks 354BJRBS', wd: 'wiki/Drive 354BJRC2', sfm: 'scheduled/settings/machines 354BJRCc', set: 'Settings pages 357IEEfG', tok: 'tokens 354BJRF4', sp: 'second pass 357cgCLF', tp: 'third pass 357xOBtu', fol: 'Following alignment 357y9fs9', fol6: 'Following six 35827u7v', folc: 'Following cards 3589zuCV' };
// The owner's ruling of 2026-12-03 on the six Following rows: fix them. Task 35827u7v did.
const FOLLOWING_FIXED = 'fixed 2026-12-03 after the owner’s ruling (task 35827u7v)';
// The owner's ruling B of 2026-12-03 on the Following cards no shot compared: fix them. Task 3589zuCV did.
const FOLLOWING_CARDS_FIXED = 'fixed 2026-12-03 after the owner’s ruling (task 3589zuCV)';
// The owner's ruling of 2026-12-02 on the second pass's leftovers: items 1–4 fixed by the third pass, items 5–8 accepted.
const NEEDS_ORBITKIT = 'accepted by the owner 2026-12-02, needs OrbitKit';
const AWAITING = 'open: awaiting the owner’s ruling';
// The owner's ruling of 2026-12-03 on what the third pass left: three differences accepted.
const ACCEPTED_1203 = 'accepted by the owner 2026-12-03';
const DIFFS = [
  ['shell', 'The + on Workspaces stays on the Mac.', T.found],
  ['shell', 'Projects has no ⌘P hint; the Mac has no such shortcut.', T.found],
  ['shell', 'The session list search opens the ⌘K session search instead of filtering in place.', T.console],
  ['session', 'The title row sits about 12 pt lower than the web, under the traffic-light band.', T.console],
  ['session', 'The legacy AppKit scroll bar takes 15 pt at the right of the transcript (runner setting).', T.console],
  ['session', 'The Create task glyph is OrbitKit’s checklist, not the web’s ticked square.', T.console],
  ['session', 'Create task cards now stand alone on the iPhone too (the one approved OrbitKit change, TranscriptRows.isGroupable).', T.console],
  ['projects', 'Title and rows sit about 5 pt low.', T.pt],
  ['projects', 'The New project draft lacks the web’s “engine · model · Manage” line.', T.pt],
  ['projects', 'The New project draft’s composer placeholder is “Reply…”; the web says “Send this workspace a task…”.', T.pt],
  ['project', 'Delete project is faded while the project has tasks.', T.pt],
  ['project', 'The ⋯ button is circled; the landing answer is not bold.', T.pt],
  ['project', 'Open items has chevrons and no divider.', T.pt],
  ['project', 'Goal has no icon and keeps a “More” link.', T.pt],
  ['project', 'Start coordinator is the system button under the text.', T.pt],
  ['project', 'No workspace square or pill ring on the tasks.', T.pt],
  ['project', 'The task graph is the Mac’s own drawing; a task opened from it fills the panel.', T.pt],
  ['project', 'Not compared by any shot: the page below its first screen, and states the seed lacks (History, running or failed tasks, batch dialogs, labels, a started coordinator).', T.pt],
  ['tasks', 'With a task open, the narrow list with pop-ups stays.', T.pt],
  ['tasks', 'No Batches view.', T.pt],
  ['tasks', 'Title sits about 5 pt low.', T.pt],
  ['tasks', 'With a task open, the Provider line reads “Runner sign-in” where the web reads “Sign-in on build-linux”. From OrbitKit: TaskRunPin.', T.tp, ACCEPTED_1203],
  ['wiki', 'Wiki category rows below Plan keep system chevrons.', T.wd],
  ['wiki', 'The space switcher is a capsule.', T.wd],
  ['wiki', 'Contents tree is 220 pt wide; the web’s is 180 pt.', T.wd],
  ['drive', 'The gear is tinted.', T.wd],
  ['drive', 'Folders show “N items” where the web shows “—”.', T.wd],
  ['drive', 'The “Last written by” column is dropped.', T.wd],
  ['drive', 'The Drive head has a gear that opens Settings › Storage; the web’s Drive head has none (the web moved Storage under Settings, web 403012acf8).', T.tp, ACCEPTED_1203],
  ['scheduled', 'No difference left was listed for Scheduled (row time is now 14 pt).', T.sfm],
  ['following', 'No difference left was listed for Following (progress bar fixed).', T.sfm],
  ['following', 'Progress read “0 finished”, “0 done” or “0 completed or trashed”; the web reads “0 met”. Now the web’s words (a new OrbitKit reading, WatchProjection.cardProgress).', T.fol, FOLLOWING_FIXED],
  ['following', 'A session watch’s title read “When the session is completed or trashed”; the web says “is moved to Completed or Trash”. Now the web’s sentence (a new OrbitKit reading, WatchProjection.cardCondition).', T.fol, FOLLOWING_FIXED],
  ['following', 'Expires said only how long is left; the web adds the date after it. Now “in 6d · Dec 9, 08:19 AM” (a new OrbitKit reading, WatchProjection.cardExpiry).', T.fol, FOLLOWING_FIXED],
  ['following', 'The Watching badge had no dot before its word, as the web’s has. Now the web’s pill: dot, frame and tone.', T.fol, FOLLOWING_FIXED],
  ['following', 'Stop was a plain bordered button, not the web’s red one. Now red words in a red frame, at the web’s size.', T.fol, FOLLOWING_FIXED],
  ['following', 'At 1100 the header sentence stayed on one line where the web’s wraps to two. Now the page heads itself at the web’s 32 pt side padding and 14 pt type, and the sentence wraps where the web’s does.', T.fol, FOLLOWING_FIXED],
  ['following', 'Title and cards sit about 5 pt low: the Mac’s title bar band is 5 pt taller than the web’s page padding (the shell’s, as on Projects and Tasks).', T.fol6, AWAITING],
  ['following', 'No shot compared the Needs attention and Triggered history cards, a watch over more than three targets, or a condition newer than OrbitKit’s grammar (the Mac called it “a condition this version of Orbit can’t show”). Now three pages shoot them (following-active, following-attention, following-history), the Mac draws the web’s problem banner and frame, Result row, delivery words and “+N more”, and OrbitKit reads the conditions of grammars 2 to 4 (the iPhone too).', T.fol6, FOLLOWING_CARDS_FIXED],
  ['following-active', '“+N more” names the rest of the targets in the Watching row; the web’s also opens the card’s details in place. The Mac’s Details opens the watch’s own page instead of unfolding the card.', T.folc, AWAITING],
  ['following-history', 'Not compared by any shot: a watch that resumes a session (the web links the session’s name in Then; the Mac prints it), and a delivery that is retrying, was withdrawn or was not delivered (the Mac says the web’s words; no seeded watch has one).', T.folc, AWAITING],
  ['settings', 'General: section titles and card grouping differ (“New sessions” and “Translation” cards vs one “Preferences” list).', T.sfm],
  ['settings', 'The Mac caps the content column at 860 pt; the web’s is wider at 1600.', T.set],
  ['settings', 'The ⌘, window keeps one column.', T.sfm],
  ['settings', 'General has no “Tasks a session files without asking” row: OrbitKit has no field for it.', T.sp, NEEDS_ORBITKIT],
  ['machines', 'The Resources tiles lack the web’s card borders.', T.sfm],
  ['machines', 'Engines rows for engines the harness machine lacks (Kimi, DeepSeek Harness, Install) were not compared.', T.sfm],
  ['settings-notifications', 'No “This browser” card (web push).', T.set],
  ['settings-secrets', 'Dialogs are native sheets, not the web’s dialogs.', T.set],
  ['settings-feishu', 'No Mac page: OrbitKit has no Feishu calls (coordinator ruled it out).', T.set],
  ['settings-api-keys', 'API keys is the Mac’s List sections, not the web’s cards.', T.set],
  ['settings-api-keys', 'Connect a provider and the empty “Add a provider” grid have no Mac page: OrbitKit has no create-provider call.', T.set],
  ['settings-api-keys', 'With keys, there is no Add key button: OrbitKit has no create-key call.', T.sp, NEEDS_ORBITKIT],
  ['settings-pools', 'Account pools is the Mac’s List sections, not the web’s cards.', T.set],
  ['settings-pools', 'New pool has no Mac page: OrbitKit has no create-pool call.', T.set, NEEDS_ORBITKIT],
  ['settings-routing', 'Model routing is the shared grouped Form: no “Run pinned tasks elsewhere” row.', T.set],
  ['settings-routing', 'The models table has no SubAgents/Workflows tabs or All agents filter.', T.set],
  ['settings-routing', 'The Mac’s column is 1060 wide where the web’s wide page is 1080.', T.sp, ACCEPTED_1203],
  ['settings-workspace', 'Lacks the Landing card, Compact Claude Code, SubAgents and Always-allowed rows.', T.set],
  ['settings-workspace', 'The head lacks session count and last used, and the ⋯ menu; Repository URL is read-only.', T.set],
  ['settings-workspace', 'Workspaces are not ordered by recent use.', T.set],
  ['settings-workspace', 'The ⋮ menu has no Duplicate: OrbitKit’s create call cannot carry a workspace’s accounts or its worktree setting.', T.sp, NEEDS_ORBITKIT],
  ['settings-workspace', 'No per-engine account pickers.', T.sp, NEEDS_ORBITKIT],
  ['settings-workspace', 'No Import Claude Code history / Imported conversations rows.', T.sp, NEEDS_ORBITKIT],
  ['tokens', 'Session time: Mac 12 pt, web 12.5 (TypeSize.meta).', T.tok],
  ['tokens', 'Session column header: Mac 17 pt, web 15 (TypeSize.header).', T.tok],
  ['tokens', 'Status pill radius: Mac 10, web 999 px (Radius.pill).', T.tok],
  ['tokens', 'Sidebar width: Mac 280, web 264 (Sidebar.width).', T.tok],
  ['all', 'Not shot: dark mode on any page; the iPhone (its own check task 354BJRET).', 'all tasks'],
];

const ROWS = [
  ...PAGES.map((p) => ({ key: p.key, title: p.title })),
  ...FOLLOWING_CARD_PAGES.map((p) => ({ key: p.key, title: p.title })),
  ...SETTINGS_PAGES.map((p) => ({ key: p.key, title: p.title, macOnly: !p.web, webOnly: false })),
  { key: 'tokens', title: 'Design-token disagreements (web rule vs Mac value)', noShots: true },
  { key: 'all', title: 'Across all pages', noShots: true },
// The signed-off board's pages: a page added to the harness later (no shots/final picture) is not on it.
].filter((r) => r.noShots || ['mac', 'web'].some((side) => existsSync(join(HERE, 'shots/final', `${r.key}-${SIZES[0].key}-${side}.png`))));
const img = (f) => `<a href="shots/final/${f}"><img src="shots/final/${f}" loading="lazy" alt="${esc(f)}"></a>`;
const section = (r) => {
  const rows = DIFFS.filter((d) => d[0] === r.key);
  const shots = r.noShots ? '' : SIZES.map((s) => `<div class="pair"><div><h3>Web · ${s.key}</h3>${r.macOnly ? '<div class="none">no web page</div>' : img(`${r.key}-${s.key}-web.png`)}</div><div><h3>Mac · ${s.key}</h3>${img(`${r.key}-${s.key}-mac.png`)}</div></div>`).join('');
  return `<section id="${r.key}"><h2>${esc(r.title)} <span class="k">${r.key}</span></h2>${shots}
<table><thead><tr><th>#</th><th>Remaining difference</th><th>Listed by</th><th>Owner</th></tr></thead><tbody>${rows.length ? rows.map((d, i) => `<tr><td>${i + 1}</td><td>${esc(d[1])}</td><td>${esc(d[2])}</td><td class="acc">${d[3] ? esc(d[3]) : 'accept ☐ · reject ☐'}</td></tr>`).join('') : '<tr><td colspan="4">None listed.</td></tr>'}</tbody></table></section>`;
};
writeFileSync(join(HERE, 'final.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>macOS vs web: final sign-off</title>
<style>body{font:14px/1.45 -apple-system,system-ui,sans-serif;margin:24px auto;max-width:1500px;padding:0 20px;color:#1c1f24}h1{font-size:24px}h2{margin-top:44px;border-top:1px solid #ddd;padding-top:16px}h3{font-size:12px;color:#666;margin:8px 0 4px}.k{font:12px monospace;color:#888}.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:8px}img{width:100%;border:1px solid #ddd;border-radius:6px}.none{padding:40px;color:#888;border:1px dashed #ccc;text-align:center}table{border-collapse:collapse;width:100%;margin-top:12px}td,th{border:1px solid #e3e3e3;padding:5px 8px;text-align:left;vertical-align:top}th{background:#f6f6f6}.acc{white-space:nowrap;color:#666}</style></head><body>
<h1>macOS client matches the web: final sign-off</h1>
<p>Final web and Mac shots of every page, at 1100×720 and 1600×1000, from one harness run on the project branch tip <code>fe0588e8ee</code> (macos-15, one real apiserver, the board's seeded data). Board pages: run 46836971049. Settings pages: run 46831187571. The three Following card pages were added on 2026-12-03 (task 3589zuCV): parity run 47071802969. Each remaining difference is one row, grouped by page, for the owner to accept or reject.</p>
<p>Earlier first-and-after columns: <a href="index.html">index.html</a>.</p>
<p>Owner rulings after sign-off are in each row's Owner cell. On 2026-12-02 the owner accepted, for now, the second pass's leftovers that need new OrbitKit calls (Duplicate in the workspace ⋮ menu; per-engine account pickers and Import Claude Code history; Add key and New pool; the “Tasks a session files without asking” setting): “${esc(NEEDS_ORBITKIT)}”. The rows the third pass fixed (the open task's panel, the Tasks list's wrapping, the routing Tier cells, the workspace page's bold model and drawers) are in the parity baseline (<code>parity/baseline.json</code>), no longer as differences. On 2026-12-03 the owner accepted three of what the third pass left (the Drive head’s gear, the open task’s Provider line and the Model routing column’s width): “${esc(ACCEPTED_1203)}”.</p>
${ROWS.map(section).join('\n')}</body></html>`);
console.log(DIFFS.length, 'rows');
