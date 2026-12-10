// Builds final.html: the sign-off board. Final web | Mac shots of every page (shots/final/, one harness run on the
// project branch tip fe0588e8ee: runs 46836971049 board pages, 46831187571 Settings pages) and the remaining
// differences, one line each, grouped by page, for the owner to accept or reject row by row.
//   node final.mjs
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const { PAGES, SETTINGS_PAGES, FOLLOWING_CARD_PAGES, FOLLOWING_STATE_PAGES, STORAGE_PAGES, TASK_PANEL_PAGES, DEFAULT_SIZE_KEYS } = await import(pathToFileURL(join(HERE, 'harness/pages.mjs')).href);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// [page key, difference, task that listed it, the owner's ruling when one was given after sign-off]
const T = { files: 'files drive 358hsWIs', found: 'foundation 354BJR9z', console: 'console 354BJRAm', pt: 'projects/tasks 354BJRBS', wd: 'wiki/Drive 354BJRC2', sfm: 'scheduled/settings/machines 354BJRCc', set: 'Settings pages 357IEEfG', tok: 'tokens 354BJRF4', sp: 'second pass 357cgCLF', tp: 'third pass 357xOBtu', fol: 'Following alignment 357y9fs9', fol6: 'Following six 35827u7v', folc: 'Following cards 3589zuCV', folu: 'Following unfold 358Gy5Qk', tb: 'title bar offset 3589zy4O', tbl: 'title bar leftovers 358Op81Y', after: 'after main 7d464f5 35BVkVcg', tpn: 'task panel 358ZIbjt', ra: 're-align 35BppJGi' };
// The owner's ruling of 2026-12-03 on the six Following rows: fix them. Task 35827u7v did.
const FOLLOWING_FIXED = 'fixed 2026-12-03 after the owner’s ruling (task 35827u7v)';
// The owner's ruling B of 2026-12-03 on the Following cards no shot compared: fix them. Task 3589zuCV did.
const FOLLOWING_CARDS_FIXED = 'fixed 2026-12-03 after the owner’s ruling (task 3589zuCV)';
// The owner's rulings C and D of 2026-12-03 on the Following card's details and the states no shot compared: fix them. Task 358Gy5Qk did.
const FOLLOWING_UNFOLD_FIXED = 'fixed 2026-12-03 after the owner’s ruling (task 358Gy5Qk)';
// The owner's ruling of 2026-12-02 on the second pass's leftovers: items 1–4 fixed by the third pass, items 5–8 accepted.
const NEEDS_ORBITKIT = 'accepted by the owner 2026-12-02, needs OrbitKit';
// The owner's ruling A of 2026-12-03 on the title bar offset: fix it. Task 3589zy4O did, on every page that sat low.
const TOP_FIXED = 'fixed 2026-12-03 after the owner’s ruling (task 3589zy4O)';
const AWAITING = 'open: awaiting the owner’s ruling';
// The owner's ruling of 2026-12-04 on the task panel (G–J, found by task 358RibZ1): fix them. Task 358ZIbjt did.
const TASK_PANEL_FIXED = 'fixed 2026-12-09 after the owner’s ruling G–J of 2026-12-04 (task 358ZIbjt)';
// The owner's rulings E and F of 2026-12-03 on what the title bar fix left: fix both. Task 358Op81Y did; the first rows
// it moved down sit a few points lower than the web's, which ruling E accepted.
const LEFTOVERS_FIXED = 'fixed 2026-12-04 after the owner’s ruling E+F (task 358Op81Y)';
const FIRST_ROW_ACCEPTED = 'accepted by the owner 2026-12-03 (ruling E: the first rows sit a few points lower than the web’s)';
// The owner's ruling of 2026-12-03 on what the third pass left: three differences accepted.
const ACCEPTED_1203 = 'accepted by the owner 2026-12-03';
// The owner's ruling of 2026-12-04 on the Files-style Drive (board drive-mac-android-files-native): no gear, a storage
// pill from 90%, Finder's status bar, and Storage and Trash in Settings. Task 358hsWIs brought the board up to it.
const FILES_1204 = 'accepted by the owner 2026-12-04 (Files-style Drive ruling, docs/mocks/drive-mac-android-files-native)';
// The owner's ruling of 2026-12-09 on main's two-row sidebar header (e142a2cff4): keep it.
const HEADER_1209 = 'accepted by the owner 2026-12-09 (keep main’s two-row sidebar header)';
// The owner's ruling of 2026-12-09 08:52Z on the five groups main's merge left: accept all five.
const ALL_FIVE_1209 = 'accepted by the owner 2026-12-09 (“Accept all five”, rulings on what main’s merge left)';
const AFTER_FIXED = 'fixed 2026-12-09 (task 35BVkVcg)';
// Task 35BppJGi put every page back on the web's lines under main's 44pt band (parity run 48508706781 at e41d0d6780).
const REALIGN_FIXED = 'fixed 2026-12-10 (task 35BppJGi)';
const DIFFS = [
  ['shell', 'The + on Workspaces stays on the Mac.', T.found],
  ['shell', 'Projects has no ⌘P hint; the Mac has no such shortcut.', T.found],
  ['shell', 'The session list search opens the ⌘K session search instead of filtering in place.', T.console],
  ['shell', 'Main’s two-row windowed sidebar header (main e142a2cff4): the traffic lights, search and the sidebar toggle on row 1, the brand on row 2, where the web has one row. So the sidebar’s rows sit lower than the web’s. At 1100×720, measured on parity run 48240745584 (text middles, pt down the window): the nav rows 26–28 pt lower (Projects 97 against 70, Drive 241.5 against 214), the Workspaces group 35 pt (Workspaces 300 against 265), the Wiki group 25–27 pt, the Projects group 16 pt (Checkout v2 556.5 against 541); the account row within 2 pt. 1600×1000 reads the same. The Mac pictures of the pages whose only change was this offset were re-accepted under the ruling.', T.after, HEADER_1209],
  ['session', 'The title row sat about 12 pt lower than the web, under the traffic-light band. Now on the web’s line: “Fix the checkout total rounding” drawn 34–49 pt down the window against the web’s 33–49, at 1100×720 and 1600×1000 (parity run 48508706781).', `${T.console}, ${T.ra}`, REALIGN_FIXED],
  ['session', 'The legacy AppKit scroll bar takes 15 pt at the right of the transcript (runner setting).', T.console],
  ['session', 'The Create task glyph is OrbitKit’s checklist, not the web’s ticked square.', T.console],
  ['session', 'Create task cards now stand alone on the iPhone too (the one approved OrbitKit change, TranscriptRows.isGroupable).', T.console],
  ['session', 'After main’s merge the Mac transcript sits 2–5 pt higher than on the accepted picture (“Checking the tax line now.” 92 against 97 at 1100×720), its scroll anchored at the bottom; the sidebar moved by the accepted header offset. The shell page shows the same.', T.after, ALL_FIVE_1209],
  ['projects', 'Title and rows sat about 5 pt low. Now the page starts where the web’s does: the title is 40 pt down the window on both.', T.pt, TOP_FIXED],
  ['projects', 'The head row (title, History, New project) sits 5 pt below the web’s, so its buttons clear the title bar band: their frames are 38–69 pt down the window, the title’s ink 45 against the web’s 40. The lines under it are on the web’s.', T.tbl, FIRST_ROW_ACCEPTED],
  ['projects', 'Under the title the Mac’s page was spaced tighter than the web’s (its lines 1 to 10 pt above the web’s). Now every line under the head row is within 2 pt of the web’s at both sizes: the search field (+1), the tabs (0 to +1), the group head (−2 to 0) and the first project’s row (−1 to 0).', `${T.tb}, ${T.tbl}`, LEFTOVERS_FIXED],
  ['projects', 'The New project draft lacks the web’s “engine · model · Manage” line.', T.pt],
  ['projects', 'The New project draft’s composer placeholder is “Reply…”; the web says “Send this workspace a task…”.', T.pt],
  ['project', '“← Back” and the page under it sat 4 pt low. Now within 1 pt of the web’s (37 against 38 pt down the window).', T.tb, TOP_FIXED],
  ['project', '“← Back” sits 4 pt below the web’s (its ink 42 against 38 pt down the window), so the whole button lies under the title bar band; the page under it did not move.', T.tbl, FIRST_ROW_ACCEPTED],
  ['project', 'Delete project is faded while the project has tasks.', T.pt],
  ['project', 'The ⋯ button is circled; the landing answer is not bold.', T.pt],
  ['project', 'Open items has chevrons and no divider.', T.pt],
  ['project', 'Goal has no icon and keeps a “More” link.', T.pt],
  ['project', 'Start coordinator is the system button under the text.', T.pt],
  ['project', 'No workspace square or pill ring on the tasks.', T.pt],
  ['project', 'The task graph is the Mac’s own drawing; a task opened from it fills the panel.', T.pt],
  ['project', 'Not compared by any shot: the page below its first screen, and states the seed lacks (History, running or failed tasks, batch dialogs, labels, a started coordinator).', T.pt],
  ['project', 'Main’s OrbitMenu draws the head’s ⋯ and Copy link without the old glyphs (a 20×13 pt region).', T.after, ALL_FIVE_1209],
  ['tasks', 'With a task open, the narrow list with pop-ups stays.', T.pt],
  ['tasks', 'No Batches view.', T.pt],
  ['tasks', 'Title sat about 5 pt low. No longer: measured on 2026-12-03, before the title bar fix, “All tasks” was within 1 pt of the web’s (42 against 43 pt down the window), and the fix did not move it.', T.pt, TOP_FIXED],
  ['tasks', 'With a task open, the Provider line reads “Runner sign-in” where the web reads “Sign-in on build-linux”. From OrbitKit: TaskRunPin.', T.tp, ACCEPTED_1203],
  ['wiki', 'The contents column sat 12 pt low. Now the space’s name is on the web’s line (33 pt down the window); the article beside it did not move.', T.tb, TOP_FIXED],
  ['wiki', 'The space switcher sits 5 pt below the web’s (its box drawn 38–59 pt down the window, the name’s ink 38 against 33), so it clears the title bar band; the rows under it are on the web’s. It is AppKit’s pull-down, which opens on a press anywhere inside its box’s 1 pt edge lines (39 to 58.5 pt) but not on the lines themselves (38 and 59), as every pull-down does anywhere in a window.', T.tbl, FIRST_ROW_ACCEPTED],
  ['wiki', 'Under the space’s name the contents column was spaced unlike the web’s (Plan 10 pt below, the category rows 5 to 16 pt above). Now its rows are the web’s 32 pt rows and every line under the switcher is within 1 pt of the web’s at both sizes: Home −1, Browse +1, A–Z 0, Plan −1, Activity −1, Other 0, its topics +1.', `${T.tb}, ${T.tbl}`, LEFTOVERS_FIXED],
  ['wiki', 'Wiki category rows below Plan keep system chevrons.', T.wd],
  ['wiki', 'The space switcher is a capsule.', T.wd],
  ['wiki', 'Contents tree is 220 pt wide; the web’s is 180 pt.', T.wd],
  ['wiki', 'Main’s rebuilt Mac Wiki put the home’s line and cards 21–31 pt and the contents column’s rows 7–17 pt under the web’s. Now the home is on the web’s (“3 articles” 48, “Other” 85, rows 128 / 170 / 212 on both) and every contents row within 1.5 pt (Home 83 against 82.5, Payments 353 against 351.5); 1100×720, parity run 48253583401.', T.after, AFTER_FIXED],
  ['drive', 'The head row (title, search and buttons) sat 8 pt low. Now on the web’s line (41 pt down the window); the tree and the list did not move.', T.tb, TOP_FIXED],
  ['drive', 'The head row sits 4 pt below the web’s (the search field’s and the buttons’ frames 38–69 pt down the window, Drive’s ink 46 against 42), so it clears the title bar band; the tree and the list did not move.', T.tbl, FIRST_ROW_ACCEPTED],
  ['drive', 'Folders show “N items” where the web shows “—”.', T.wd],
  ['drive', 'The “Last written by” column is dropped.', T.wd],
  ['drive', 'Finder’s status bar under the list reads “4 items • 302 B used” (items in the folder and the Drive’s size, in binary units); the web’s Drive has none.', T.files, FILES_1204],
  ['drive', 'Main’s web moves the Size and Modified columns 32 pt left (Size 779 against 811 at 1100×720); the Mac’s Files-style list is unchanged but for the sidebar. The same on Drive: nearly full.', T.after, ALL_FIVE_1209],
  ['drive-full', 'From 90% full a “Drive 92% full” pill beside the title opens Settings › Storage, in place of the gear, on both clients (the nearly full seed: 92%). The Mac’s is 24 pt tall in the system orange; the web’s is 26 pt in its warning colour (#c2710c) on a warm fill with a warm border. The status bar reads “4 items • 2 KiB used” here.', T.files, FILES_1204],
  ['scheduled', 'No difference left was listed for Scheduled (row time is now 14 pt).', T.sfm],
  ['scheduled', 'The title sat 11 pt low. Now on the web’s line (48 pt down the window); the filter and the rows did not move.', T.tb, TOP_FIXED],
  ['scheduled', 'Main’s web adds a Chat button at the right of the page head, which opens the page’s docked chat; main’s Mac has its Chat button in the title bar, beside the traffic lights. The Mac’s workspace chips are 2–3 pt narrower (All workspaces 100 against 103 pt).', T.after, ALL_FIVE_1209],
  ['following', 'No difference left was listed for Following (progress bar fixed).', T.sfm],
  ['following', 'Progress read “0 finished”, “0 done” or “0 completed or trashed”; the web reads “0 met”. Now the web’s words (a new OrbitKit reading, WatchProjection.cardProgress).', T.fol, FOLLOWING_FIXED],
  ['following', 'A session watch’s title read “When the session is completed or trashed”; the web says “is moved to Completed or Trash”. Now the web’s sentence (a new OrbitKit reading, WatchProjection.cardCondition).', T.fol, FOLLOWING_FIXED],
  ['following', 'Expires said only how long is left; the web adds the date after it. Now “in 6d · Dec 9, 08:19 AM” (a new OrbitKit reading, WatchProjection.cardExpiry).', T.fol, FOLLOWING_FIXED],
  ['following', 'The Watching badge had no dot before its word, as the web’s has. Now the web’s pill: dot, frame and tone.', T.fol, FOLLOWING_FIXED],
  ['following', 'Stop was a plain bordered button, not the web’s red one. Now red words in a red frame, at the web’s size.', T.fol, FOLLOWING_FIXED],
  ['following', 'At 1100 the header sentence stayed on one line where the web’s wraps to two. Now the page heads itself at the web’s 32 pt side padding and 14 pt type, and the sentence wraps where the web’s does.', T.fol, FOLLOWING_FIXED],
  ['following', 'Title and cards sat about 5 pt low: the Mac’s title bar band is 5 pt taller than the web’s page padding (the shell’s, as on Projects). Now the page starts where the web’s does, and the title and the cards are within 2 pt of the web’s.', T.fol6, TOP_FIXED],
  ['following', 'No shot compared the Needs attention and Triggered history cards, a watch over more than three targets, or a condition newer than OrbitKit’s grammar (the Mac called it “a condition this version of Orbit can’t show”). Now three pages shoot them (following-active, following-attention, following-history), the Mac draws the web’s problem banner and frame, Result row, delivery words and “+N more”, and OrbitKit reads the conditions of grammars 2 to 4 (the iPhone too).', T.fol6, FOLLOWING_CARDS_FIXED],
  ['following-active', '“+N more” names the rest of the targets in the Watching row; the web’s also opens the card’s details in place. The Mac’s Details opens the watch’s own page instead of unfolding the card. Now both unfold the card in place under its footer, with the web’s sections (Targets with “now” and “changed”, each trigger with its snapshot, Deliveries, the id line) and its “Hide details” (page following-more; following-deliveries-open and following-withdrawn press Details).', T.folc, FOLLOWING_UNFOLD_FIXED],
  ['following-history', 'Not compared by any shot: a watch that resumes a session (the web links the session’s name in Then; the Mac prints it), and a delivery that is retrying, was withdrawn or was not delivered (the Mac says the web’s words; no seeded watch has one). Now pages following-resume, following-deliveries, following-deliveries-open and following-withdrawn shoot them, and the Mac links the resumed session’s name, read from its own row (a session moved to Completed is named too).', T.folc, FOLLOWING_UNFOLD_FIXED],
  ['settings', 'General: section titles and card grouping differ (“New sessions” and “Translation” cards vs one “Preferences” list).', T.sfm],
  ['settings', 'The Mac caps the content column at 860 pt; the web’s is wider at 1600.', T.set],
  ['settings', 'The ⌘, window keeps one column.', T.sfm],
  ['settings', 'General has no “Tasks a session files without asking” row: OrbitKit has no field for it.', T.sp, NEEDS_ORBITKIT],
  ['settings', 'Main’s Settings sidebar ignores the top safe area: its head sits higher than on the line tip and its rows within 5 pt of the web’s. At 1100×720 (parity run 48253583401): Back to Orbit 57 against 32, Settings 89 against 68, the search field 123 against 109, Personal 160 on both, General 190.5 against 194 (228 on the line tip), Secrets 441.5 against 446. Below Secrets the groups differ by the accepted Updates row and the missing Feishu row. The same sidebar is on every Settings page, Storage and the machine page.', T.after, ALL_FIVE_1209],
  ['machines', 'The machine’s name sat 15 pt low. Now on the web’s line (58 pt down the window): the whole page moved up 15 pt.', T.tb, TOP_FIXED],
  ['machines', 'Under its head the Mac’s form was spaced tighter than the web’s cards (its lines 6 to 25 pt above the web’s). Now every line in the top 330 pt is within 1 pt of the web’s at both sizes: the host line 0, Resources +1 and its note −1, the tiles’ names 0, Update runner −1, the two lines under it 0.', `${T.tb}, ${T.tbl}`, LEFTOVERS_FIXED],
  ['machines', 'The Resources tiles lack the web’s card borders.', T.sfm],
  ['machines', 'Engines rows for engines the harness machine lacks (Kimi, DeepSeek Harness, Install) were not compared.', T.sfm],
  ['machines', 'Main’s web lists the engines a machine lacks, each with Install (Kimi Code, Grok Build), and DeepSeek Harness with Update runner; the Mac lists only the engines the runner reports. The Mac’s quota text now truncates a word earlier beside Add account (“No quota rep…”).', T.after, ALL_FIVE_1209],
  ['settings-notifications', 'No “This browser” card (web push).', T.set],
  ['settings-secrets', 'Dialogs are native sheets, not the web’s dialogs.', T.set],
  ['settings-feishu', 'No Mac page: OrbitKit has no Feishu calls (coordinator ruled it out).', T.set],
  ['settings-feishu', 'Main rebuilt the web’s Feishu page (agent-first setup, a progress stepper); the Mac still has no Feishu page (row above). Only the web picture changed.', T.after, ALL_FIVE_1209],
  ['settings-api-keys', 'API keys is the Mac’s List sections, not the web’s cards.', T.set],
  ['settings-api-keys', 'Connect a provider and the empty “Add a provider” grid have no Mac page: OrbitKit has no create-provider call.', T.set],
  ['settings-api-keys', 'With keys, there is no Add key button: OrbitKit has no create-key call.', T.sp, NEEDS_ORBITKIT],
  ['settings-api-keys', 'Main’s web adds xAI to the provider picker; the Mac’s API keys page has no picker (row above, needs OrbitKit). Only the web picture changed.', T.after, ALL_FIVE_1209],
  ['settings-shared-links', 'Main’s OrbitMenu draws each link row’s trailing ⋯ and › differently (a 47×15 pt region at the row’s right end, 1100×720, parity run 48253583401).', T.after, ALL_FIVE_1209],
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
  ['settings-storage', 'Neither Drive has a gear: Storage is a Settings page after Appearance on both. Open Trash stays inside Settings › Storage on the Mac (the Settings sidebar stays and “Storage /” goes back); the web goes to /drive/trash, a Drive page under the app’s sidebar. The contents are the same.', T.files, `${FILES_1204}, ⑨: Trash opens inside Settings`],
  ['settings-storage', 'The Mac’s column sits on its other Settings pages’ padding: about 4 pt left of the web’s and 7 pt narrower at 1100 (the shell’s narrower sidebar).', T.files, AWAITING],
  ['settings-storage-trash', 'The head row (“Storage / Trash”, Empty Trash…) sits 5 pt below the web’s, so its button clears the title bar band, as ruling E’s first rows do; the lines under it are on the web’s.', T.files, AWAITING],
  ['settings-storage-trash', 'The folder, agent-session and trash glyphs are SF Symbols, not the web’s; a folder’s “N items” tag sits closer to its name.', T.files, AWAITING],
  ['tokens', 'Session time: Mac 12 pt, web 12.5 (TypeSize.meta).', T.tok],
  ['tokens', 'Session column header: Mac 17 pt, web 15 (TypeSize.header).', T.tok],
  ['tokens', 'Status pill radius: Mac 10, web 999 px (Radius.pill).', T.tok],
  ['all', 'Main’s 44 pt header band (1daa2c41a2 / 7961ab59d5, taken by sync 35BinDNa) put every page head on the traffic-light line, 30 pt down the window, and moved every Mac page 10–38 pt above the web’s (projects −22 to −25, Following −19, Tasks −18 to −21, Drive −24, Scheduled −27 to −34, Wiki −11 to −30, Settings −38; parity run 48482277262). Now each page starts at the web’s page top inside main’s band (one constant, MacChromeLayout.webPageTop = 25, 33 pt down the window, with the band kept 44 tall): on every board page the head and the first rows are within 1 pt of the pictures accepted before main’s band, at both sizes (the 44-page table on task 35BppJGi).', T.ra, REALIGN_FIXED],
  ['all', 'Rulings A, E and F under main’s band. A (each page starts where the web’s does) holds through webPageTop. E’s and F’s first rows keep their offsets: Projects, Tasks, Drive, the Wiki’s space switcher and ← Back start 5 pt under the web’s page top (Drive’s and Projects’ head frames 38 pt down the window, as accepted), Scheduled 8, Settings 5 and Storage › Trash 5, so their pictures match the accepted ones within 1 pt. Not re-checked: the press probe that showed every such control answers a press at 38.25 pt. Main’s window may now give its toolbar a different band. Recommendation: run the press probe on the next Mac build; if a control no longer answers there, lower its row by the least that clears the band, as F did.', T.ra, AWAITING],
  ['shell', 'Main 59acdc1847 tightened the web’s session rows from 64 to 52 px (54 pt apart with their two 1.35 lines and the 1 px border). The Mac rows follow: the 52 pt minimum, the web’s line heights (19 and 17.5) and its border, so the rows sit 54 pt apart (hairlines 294 / 348 against the web’s 295 / 349 at both sizes), and the list’s head (New session 76–113, search 121–155, first row 188 down the window) is on the web’s to the point. The web’s pictures were re-accepted for this change of main’s alone.', T.ra, REALIGN_FIXED],
  ['shell', 'When the conversation scrolled, its lines showed through the conversation header (at 1100×720 the blue bubble over “Fix the checkout total rounding”, at 1600×1000 “Worked for 1s” over the title; parity run 48482277262). Now the header is opaque and above the transcript, which is clipped to its own frame: nothing shows through at either size (parity run 48508706781). The same on session.', T.ra, REALIGN_FIXED],
  ['session', 'Main’s SelectableText (eb054a0f69, f552873a46: MarkdownView onto TextKit 1) spaced the Mac’s markdown blocks 12 and its list items 9 apart, so a reply’s list sat 6–8 pt looser than the web’s .md (6 between blocks, 2 between items). Now the Mac takes the web’s gaps: around the reply’s two-item list the lines are 29 / 25 / 29 pt apart on both clients (1600×1000, parity run 48508706781). Heading gaps keep main’s.', T.ra, REALIGN_FIXED],
  ['session', 'Main’s composer (taken by sync 35BinDNa, already on the line tip 3a95eb2ac3 before task 35BppJGi) draws the Reply… placeholder 5 pt lower than on the accepted picture (644 against 639 pt down the window at 1100×720, 922.5 against 919 at 1600×1000), so the bottom-anchored transcript above it sits 4–8 pt lower too (“Checking the tax line now.” 104 against 100 at 1100×720). The controls row under it did not move (Auto, Opus 5.5 677 against the web’s 671, as accepted). The shell page shows the same. Recommendation: accept; the transcript’s own spacing is on the web’s (row above).', T.ra, AWAITING],
  ['task-panel-run-card', 'Main’s SelectableText (eb054a0f69, f552873a46) moved the card’s Done means list and everything under it 5–8 pt down; with the web’s markdown gaps back (row on session) it sits 2–3 pt above the picture accepted under G–J. Against the web at 1100×720 (text middles, pt down the window): Done means 302 against 307.5, Acceptance criteria 328 against 339.5, the criteria 349.5 / 375.5 against 365.5 / 388.5 (the Mac’s list is 14 pt text in a Form row; the web’s 13 px), Brief for the agent 419 against 422.5, Runs with 524 against 519.5. Recommendation: accept, as the panel’s Form layout was under G–J; the remaining spread is the Form’s, not main’s.', T.ra, AWAITING],
  ['drive', 'Main’s Mac Drive (taken by sync 35BinDNa) opens the docked Drive chat beside the list at 1100×720 (“New chat”, “Drive chat is not available on this server”), drops the folder tree, and draws New folder, Upload and Agents as icon-only buttons; the web shows the tree, labelled buttons and no chat column. The head and the list are on the accepted pictures’ lines (within 1 pt). Recommendation: have main’s Mac open the Drive chat only when Agents is pressed, as the web does; the tree and the labels are main’s Files-style choice (see the Files-style rows).', T.ra, AWAITING],
  ['tokens', 'Sidebar width: Mac 280, web 264 (Sidebar.width).', T.tok],
  ['task-panel-run-card', 'G. Beside a run’s conversation the Mac laid the full task panel over the page. Now from a 1640 pt window (the web’s TASK_COLUMN_QUERY) it docks the compact run card in a 420 pt column, as the web does at 1800; under 1640 (1600, 1100) the panel floats over the page on both.', T.tpn, TASK_PANEL_FIXED],
  ['task-panel-run-card', 'The docked card’s head has ⤢ (open the full page) before ⋯ and ✕; the web’s has ⋮ and ✕.', T.tpn, AWAITING],
  ['task-panel-run-card', 'With the project column open the web docks the card inside that column (is-in-column); the Mac always docks it as its own 420 pt column.', T.tpn, AWAITING],
  ['task-panel-over', 'H. The Mac had its own Close strip, a full-width “Open the run” bar and “Runs with” as one line. Now the panel is the web’s floating card (clamp(460, 52% of the window, 780) wide, 8 pt from the top and the right) with one top row: project · Open the run · ⋮ · ✕, and Runs with as chips.', T.tpn, TASK_PANEL_FIXED],
  ['task-panel-over', 'I. The Now block was a plain row with a relative time. Now the web’s tinted box (brand tint, brand border, 10 pt corners; 61 pt tall against the web’s 62 to 63) reading “Started Dec 9, 5:54 AM · Opus 5.5”; Followed by (N) is the web’s watch card with Follow task at its right, and Activity leads each row with the web’s clock time (“Dec 7, 5:54 AM”).', T.tpn, TASK_PANEL_FIXED],
  ['task-panel-over', 'The panel’s composer is the Mac’s pill (“To the run ⌄” in the field, a send arrow); the web’s is a To the run | Comment switch, a field and a Send button.', T.tpn, AWAITING],
  ['task-panel-failed', 'H. A failed task’s Retry is the web’s button in the top row, and its failed run sits on the error tint, as the web’s.', T.tpn, TASK_PANEL_FIXED],
  ['task-panel-project', 'J. A task’s own address replaced the project page with the task’s full page. Now it opens the project page with the panel over it, as the web does; ✕ takes the panel down and leaves the project page, and Back on the page returns where the web’s does.', T.tpn, TASK_PANEL_FIXED],
  ['all', 'Not shot: dark mode on any page but Following’s three tabs (following-active-dark, following-attention-dark, following-history-dark, task 358Gy5Qk); the iPhone (its own check task 354BJRET).', 'all tasks'],
  ['all', 'The window’s title bar band stays 38 pt tall (the traffic lights and the sidebar button are in it) and takes every press inside it, so the top 4 to 5 pt of some first-row controls did not answer a press: New project and History on Projects, the buttons of Drive’s head, the Wiki’s space switcher and ← Back. Now each of those rows starts lower, by the least that clears the band (Projects, Wiki and ← Back 5 pt, Drive 4 pt), and every one of those controls lies wholly at or below 38 pt: a press at 38.25 pt lands on the page and one at 37.5 on the title bar. A press probe pressed each control at 38.25 pt, and each one answered: History, New project, ← Back, and Drive’s New folder, Upload, the gear (since removed by main’s Files-style Drive) and Agents. The Wiki’s switcher answers from 39 pt (see its row). Drive’s search field takes the caret from its box’s left end and middle; over the text field’s own width the box’s top and bottom rows (38.25 and 69.5 pt) take no press, as the field’s AppKit host drops it there, at the bottom as at the top.', `${T.tb}, ${T.tbl}`, LEFTOVERS_FIXED],
  ['following-deliveries-open', 'The harness unfolded one of the two cards only, a different one at each size, as Vision misread the runner’s 1x picture; it now reads a 2x copy and opens both, as on the web (parity run 48253583401).', T.after, AFTER_FIXED],
  ['tasks-open', 'At 1600×1000 a task title in the list truncates one letter later (“Document the webhook retry po…”); the rest moved by the accepted header offset.', T.after, ALL_FIVE_1209],
];

const ROWS = [
  ...PAGES.map((p) => ({ key: p.key, title: p.title })),
  ...FOLLOWING_CARD_PAGES.map((p) => ({ key: p.key, title: p.title })),
  ...FOLLOWING_STATE_PAGES.map((p) => ({ key: p.key, title: p.title })),
  ...SETTINGS_PAGES.map((p) => ({ key: p.key, title: p.title, macOnly: !p.web, webOnly: false })),
  ...STORAGE_PAGES.map((p) => ({ key: p.key, title: p.title })),
  ...TASK_PANEL_PAGES.map((p) => ({ key: p.key, title: p.title, sizes: p.sizes })),
  { key: 'tokens', title: 'Design-token disagreements (web rule vs Mac value)', noShots: true },
  { key: 'all', title: 'Across all pages', noShots: true },
// The signed-off board's pages: a page added to the harness later (no shots/final picture) is not on it.
].filter((r) => r.noShots || ['mac', 'web'].some((side) => existsSync(join(HERE, 'shots/final', `${r.key}-${DEFAULT_SIZE_KEYS[0]}-${side}.png`))));
const img = (f) => `<a href="shots/final/${f}"><img src="shots/final/${f}" loading="lazy" alt="${esc(f)}"></a>`;
const section = (r) => {
  const rows = DIFFS.filter((d) => d[0] === r.key);
  const shots = r.noShots ? '' : (r.sizes ?? DEFAULT_SIZE_KEYS).map((k) => `<div class="pair"><div><h3>Web · ${k}</h3>${r.macOnly ? '<div class="none">no web page</div>' : img(`${r.key}-${k}-web.png`)}</div><div><h3>Mac · ${k}</h3>${img(`${r.key}-${k}-mac.png`)}</div></div>`).join('');
  return `<section id="${r.key}"><h2>${esc(r.title)} <span class="k">${r.key}</span></h2>${shots}
<table><thead><tr><th>#</th><th>Remaining difference</th><th>Listed by</th><th>Owner</th></tr></thead><tbody>${rows.length ? rows.map((d, i) => `<tr><td>${i + 1}</td><td>${esc(d[1])}</td><td>${esc(d[2])}</td><td class="acc">${d[3] ? esc(d[3]) : 'accept ☐ · reject ☐'}</td></tr>`).join('') : '<tr><td colspan="4">None listed.</td></tr>'}</tbody></table></section>`;
};
writeFileSync(join(HERE, 'final.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>macOS vs web: final sign-off</title>
<style>body{font:14px/1.45 -apple-system,system-ui,sans-serif;margin:24px auto;max-width:1500px;padding:0 20px;color:#1c1f24}h1{font-size:24px}h2{margin-top:44px;border-top:1px solid #ddd;padding-top:16px}h3{font-size:12px;color:#666;margin:8px 0 4px}.k{font:12px monospace;color:#888}.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:8px}img{width:100%;border:1px solid #ddd;border-radius:6px}.none{padding:40px;color:#888;border:1px dashed #ccc;text-align:center}table{border-collapse:collapse;width:100%;margin-top:12px}td,th{border:1px solid #e3e3e3;padding:5px 8px;text-align:left;vertical-align:top}th{background:#f6f6f6}.acc{white-space:nowrap;color:#666}</style></head><body>
<h1>macOS client matches the web: final sign-off</h1>
<p>Final web and Mac shots of every page, at 1100×720 and 1600×1000, from one harness run on the project branch tip <code>fe0588e8ee</code> (macos-15, one real apiserver, the board's seeded data). Board pages: run 46836971049. Settings pages: run 46831187571. The three Following card pages were added on 2026-12-03 (task 3589zuCV): parity run 47071802969. The Following pages with a card unfolded, the states no shot compared and the three tabs in dark mode were added the same day (task 358Gy5Qk): parity run 47210822094 (those pages’ pictures here are that run’s). Drive’s pictures were retaken after main’s Files-style Drive, and Settings → Storage, its Trash and the nearly full Drive added (task 358hsWIs): parity run 47332176337, commit 9340fff3ff (the 1600 Trash picture: run 47348464476, commit ce0e7e39d6). Each remaining difference is one row, grouped by page, for the owner to accept or reject.</p>
<p>Earlier first-and-after columns: <a href="index.html">index.html</a>.</p>
<p>The four task panel pages (owner ruling G–J of 2026-12-04, task 358ZIbjt) were added later, from GitHub Actions run <a href="https://github.com/jianghailong-xy/orbit/actions/runs/48241091880">48241091880</a> (macos-15, the same harness with <code>harness/seed-task-panel.mjs</code>), at 1100×720 and 1600×1000, and 1800×1000 for the run card, where the web docks it.</p>
<p>Owner rulings after sign-off are in each row's Owner cell. On 2026-12-02 the owner accepted, for now, the second pass's leftovers that need new OrbitKit calls (Duplicate in the workspace ⋮ menu; per-engine account pickers and Import Claude Code history; Add key and New pool; the “Tasks a session files without asking” setting): “${esc(NEEDS_ORBITKIT)}”. The rows the third pass fixed (the open task's panel, the Tasks list's wrapping, the routing Tier cells, the workspace page's bold model and drawers) are in the parity baseline (<code>parity/baseline.json</code>), no longer as differences. On 2026-12-03 the owner accepted three of what the third pass left (the Drive head’s gear, the open task’s Provider line and the Model routing column’s width): “${esc(ACCEPTED_1203)}”. The same day the owner ruled that the pages sitting low under the title bar be fixed; task 3589zy4O moved Following, Projects, the project page, Drive’s head, Scheduled’s title, the Wiki’s contents column and the machine page up to the web’s first line, and the Mac pictures the parity check now compares against are that task’s (<code>parity/baseline/</code>, parity run 47115679555); On 2026-12-03 task 358D0MU6 gave the Settings › workspace page the web’s row heights (a row with a description 57 → 69 pt), and on 2026-12-09 its page head, Landing card, SubAgents group and Compact row (every row line within 0–2 pt of the web’s, measured from pixel edges): the Mac pictures of the three workspace pages in <code>parity/baseline/</code> are its (parity run 48243849833, at the line tip 19042e20d1), and the differences it fixed and left are in <code>parity/baseline.json</code>; the pictures on this board are still the signed-off ones.</p>
${ROWS.map(section).join('\n')}</body></html>`);
console.log(DIFFS.length, 'rows');
