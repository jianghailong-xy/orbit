// The board's words: what differs on each page, the shared foundation, the open decisions.
// harness/board.mjs builds index.html from this file and the shots in ./shots.
//
// Web values are the computed CSS of the built web at 1100x720 (Chromium); Mac values are measured
// on the Mac shots (1x, so one pixel is one point) and read from the Swift source. "S" below is
// `src/macos/OrbitApp/Sources/OrbitApp/` — every file path in a row is relative to it.

export const INTRO = `
<p>Every main page of the native Mac app (<code>src/macos/OrbitApp</code>) beside the same page on the web, at the Mac's default
window (1100×720) and at a wide one (1600×1000), from <b>one seeded dataset on a real apiserver</b>: three machines, three
workspaces, seven sessions with transcripts and cards, a project with five tasks, six other tasks, a wiki space with five
entries, Drive folders and files, three schedules and four watches (<code>harness/seed.mjs</code>). The web is the reference.</p>
<p>Both clients were shot in the same GitHub macos-15 run against the same server, so the data, the clock and the system font
(SF Pro) are the same on both sides. The Mac pictures are the app drawing its own window (title bar and toolbar included);
the web pictures are the browser viewport. Re-run with <code>harness/run.sh</code> (see <code>harness/README.md</code>).</p>
<p>Each row names the Swift file(s) that would change, relative to <code>src/macos/OrbitApp/Sources/OrbitApp/</code>, and whether the
change is <span class="scope scope-f">shared foundation</span> (moves many pages; done first) or
<span class="scope scope-p">page-specific</span>. Every Mac change is scoped to macOS (<code>#if os(macOS)</code> or a Mac-only view or
modifier): the iPhone app compiles the same views.</p>`;

export const RUN = 'Shots: GitHub Actions run <a href="https://github.com/jianghailong-xy/orbit/actions/runs/46570713036">46570713036</a> (macos-15), harness at 64451ddea9 on main 0537efee94, 2026-12-01.';
export const AFTER_RUN = 'After the shared foundation (task 354BJR9zldoJJdJKivNmA): the Mac shots in the third column, GitHub Actions run <a href="https://github.com/jianghailong-xy/orbit/actions/runs/46611077116">46611077116</a> (macos-15), same harness and seed, 2026-12-01.';
// Where a page's "Mac after" column came from, when a page task re-shot it after the shared foundation.
export const AFTER_RUNS = {
  shell: 'Mac after: the session console task (354BJRAm80Bfre1omSanI), GitHub Actions run <a href="https://github.com/jianghailong-xy/orbit/actions/runs/46666227833">46666227833</a> (macos-15), same harness and seed, 2026-12-01.',
  session: 'Mac after: the session console task (354BJRAm80Bfre1omSanI), GitHub Actions run <a href="https://github.com/jianghailong-xy/orbit/actions/runs/46666227833">46666227833</a> (macos-15), same harness and seed, 2026-12-01.',
  wiki: 'Mac after: the wiki and Drive task (354BJRC2eqzYN4qSzi0iF), GitHub Actions run <a href="https://github.com/jianghailong-xy/orbit/actions/runs/46634810856">46634810856</a> (macos-15).',
  drive: 'Mac after: the wiki and Drive task (354BJRC2eqzYN4qSzi0iF), GitHub Actions run <a href="https://github.com/jianghailong-xy/orbit/actions/runs/46634810856">46634810856</a> (macos-15).',
};

const F = 'foundation';
const P = 'page';

// ── shared foundation: the rows every page below repeats ─────────────────────────────────────────
export const FOUNDATION = [
  { area: 'Window frame', web: 'The page is one white panel (`--bg-base` #FFFFFF) inset 8 px from the window on a grey canvas, corner radius 12 px; the sidebar sits on the canvas.', mac: 'Flat full-height columns separated by 1 px dividers (#DEDEDE); no inset panel, no rounded corners.', change: 'Draw the content and detail columns as one inset rounded panel on the sidebar\'s canvas.', files: ['Views/MainView.swift', 'Platform.swift'], scope: F,
    after: "Done: the canvas (#F4F4F4) behind the sidebar and one white panel 8 pt from the window's top, right and bottom, 12 pt corners, a 1 pt #ECEEF1 edge (`MacPagePanel`). The split view's own divider (AppKit's `NSVibrantSplitDividerView`) is transparent, so no line runs the window's height; it still drags." },
  { area: 'Title bar and toolbar', web: 'No title bar: each page draws its own header inside the panel (page title 20 px semibold, session title 17 px semibold).', mac: 'A unified toolbar over all columns: section name as a grey 13 pt window title ("Projects", "All tasks", "Scheduled"), toolbar icons on the right, traffic lights on the left.', change: 'Hide the toolbar title, keep the traffic lights, move each page\'s title into the page header at the web\'s size; keep only the toolbar items the web header has.', files: ['Views/MainView.swift', 'Platform.swift'], scope: F,
    after: "Done: no window title (`toolbar(removing: .title)`, macOS 15); the page heads itself in the panel: `orbitPageTitle` 20 pt semibold (Projects, All tasks, Following, Settings, Drive), a workspace's name `orbitHeader` 17 pt semibold with its online dot. Traffic lights and sidebar toggle kept (owner ruling 4). Left for the page tasks: each page's own toolbar buttons sit at the panel's top left until its task moves them into its header." },
  { area: 'Sidebar width and colour', web: '280 px; background #F4F4F5 (`--bg-sunken` family); brand row "Orbit" with logo at the top; collapse button.', mac: '320 px (ideal of 260–360); system sidebar material #ECECEC; no brand row (traffic lights, sidebar toggle and search there instead).', change: 'Ideal width 280, fixed sidebar fill #F4F4F5, add the brand row.', files: ['Views/MainView.swift'], scope: F,
    after: "Done: ideal width 280 on the canvas; the brand row (app mark, \"Orbit\" 18 pt semibold) in the top band beside the traffic lights and the toggle. The band's search button is gone (⌘K and Go ▸ Search Sessions stay)." },
  { area: 'Sidebar rows', web: '36 px rows, 14 px regular #1F2329 labels, 16 px line icons; selected row brand tint #EAF1FF with brand-blue text, radius 6 px; shortcut hints (⌘P, ⌘1…) on the right.', mac: '28 px rows, 13 pt system sidebar labels; section icons tinted system blue (web: grey #646A73); selected row grey system highlight (#DCDCDC) with black text; no shortcut hints; Drive has Trash and Storage child rows.', change: 'Row height 36, 14 pt labels, brand-tint selection, shortcut hints; Drive\'s children go to its page.', files: ['Views/MainView.swift', 'Views/Typography.swift'], scope: F,
    after: "Done: 36 pt rows, 14 pt labels, 16 pt grey (#646A73) icons, brand-tint selection (#EAF1FF, brand text) on 6 pt corners, a grey hover; ↑/↓ walk the rows once a row is clicked, as the source list did; ⌘1…⌘9 on the workspaces always shown (the Mac's real shortcuts; Projects has none, so no ⌘P). Left: Drive's Trash and Storage rows stay until the Drive page task gives them a place in its page." },
  { area: 'Sidebar group headers', web: '"Workspaces 3", "Wiki 1", "Projects 1": 13 px semibold #646A73 with a count; no add button.', mac: 'Same groups at 11 pt system section headers with a count; "+" on Workspaces; no Wiki group.', change: 'Header type to 13 pt semibold grey; add the Wiki group (spaces with their badge).', files: ['Views/MainView.swift'], scope: F,
    after: "Done: 13 pt semibold grey heads with a grey count and a caret on hover; a Wiki group lists the spaces with their waiting count. The + on Workspaces stays (owner's new-workspace board, A)." },
  { area: 'Account row', web: 'Avatar (32 px brand circle) + name at the foot of the sidebar, no gear.', mac: 'Avatar initial + name + gear button at the foot.', change: 'Drop the gear (Settings is reached from the account menu and ⌘,) or keep it as a Mac convention (open decision).', files: ['Views/MainView.swift'], scope: F,
    after: "Done: no gear (owner ruling 3); the 44 pt row opens the account menu (Settings, Admin, Following, Sign out), and ⌘, opens Settings." },
  { area: 'Brand colour', web: 'Brand #3370FF for links, primary buttons, selection text, focus.', mac: 'System accent (#007AFF): the app has no AccentColor asset, so links, selection and toggles follow the user\'s system accent.', change: 'Add an AccentColor asset at #3370FF (light) / #5B8CFF (dark) and a brand token for explicit uses.', files: ['../../../Assets.xcassets (new AccentColor)', 'Platform.swift'], scope: F,
    after: "Done: AccentColor #3370FF / dark #5B8CFF in src/macos/Assets.xcassets, compiled into the app by build-dmg.sh (actool) and by the harness, and the brand as the shell's tint: links, selection, the avatar and every accent mark." },
  { area: 'Type ramp', web: 'Base 14/22 px; list titles 14 px, list second lines 13 px #646A73; page titles 20 px semibold; composer input 15 px; meta 12–13 px.', mac: 'Prose 14 pt (matches); list subtitles 10 pt (`orbitListSubtitle` = .caption); meta 10 pt; page titles live in the toolbar at 13 pt.', change: 'Raise `orbitListSubtitle` to 13, `orbitMeta` to 12, add a 20 pt semibold page-title token and a 17 pt header token (macOS branch only).', files: ['Views/Typography.swift'], scope: F,
    after: "Done in the macOS branch of Typography.swift (sizes from `OrbitTokens.TypeSize`): `orbitListSubtitle` 13, `orbitMeta` 12, `orbitListTitle` 14, `orbitPageTitle` 20 semibold, `orbitHeader` 17 semibold." },
  { area: 'List rows', web: 'Session row 64 px with 6×8 px padding, 14 px title + 13 px grey preview, 6 px radius brand-tint selection; task rows 44 px in a table; project rows 67 px.', mac: 'Session row ≈46 px, 13 pt title + 10 pt preview, grey system selection; task rows ≈46 px two-line cards; project rows ≈44 px.', change: 'One shared list-row style (height, padding, type, brand-tint selection) used by the session, task, project, watch and schedule lists.', files: ['Views/SessionListRow.swift', 'Views/TaskListParts.swift', 'Views/ProjectsView.swift', 'Views/FollowingView.swift'], scope: F,
    after: "Done: `orbitListRow` on the session, task, project and watch lists: session rows 64 pt, task rows at least 44, project rows 67; 14 pt titles, 13 pt grey second lines; the selected row in the brand tint on 6 pt corners instead of the table's grey." },
  { area: 'Empty detail columns', web: 'A section with nothing selected shows its list full width (no third column).', mac: 'A third column with a placeholder card ("Select a session", "Select a task", "Projects", "Select a watch", "Settings") takes ~45% of the window.', change: 'Collapse the detail column while nothing is selected, so the list uses the width as on the web.', files: ['Views/MainView.swift'], scope: F,
    after: "Done: with nothing selected the list takes the panel's whole width (sessions, tasks, projects, following, scheduled, settings); a selection opens the detail beside it, past a draggable 1 pt divider." },
];

// ── pages ────────────────────────────────────────────────────────────────────────────────────────
export const DIFFERENCES = {
  shell: [
    { area: 'Landing', web: 'Signing in opens the newest session of the first workspace (transcript and composer showing).', mac: 'Opens the workspace\'s session list with "Select a session" in the detail column.', change: 'Open the newest session on landing, as the web does.', files: ['AppModel.swift'], scope: P,
      after: "Done: a launch opens the newest Open session of the workspace it lands on, once that list is in (and never over a session, page or draft opened first)." },
    { area: 'Frame, sidebar, title bar', web: 'See Shared foundation.', mac: 'See Shared foundation.', change: 'Foundation rows 1–6.', files: ['Views/MainView.swift'], scope: F, after: 'Done with the shared foundation (see its table).' },
    { area: 'Session column header', web: 'Workspace name 17 px semibold with a green online dot and an "Open ⌄" filter; a full-width "New session" brand-tint button; a search field with ⌘K.', mac: 'Open / Completed / Trash segmented control under the toolbar; new-session and folder buttons are toolbar icons; search is the toolbar magnifier.', change: 'Header with name, dot and filter menu; New session button; inline search field.', files: ['Views/AgentsView.swift'], scope: P,
      after: "Done: the list heads itself as the web: name 17 pt semibold with the machine's dot, \"Open ⌄\" at the right (Open / Completed / Trash, New Folder…, Workspace Settings…), a full-width brand-tint New session button and the search field with ⌘K; the window toolbar keeps none of the list's buttons. Left: the field opens the app's session search (⌘K, every workspace) rather than filtering the list in place." },
    { area: 'Date groups', web: 'Sessions grouped under "Today" (12 px grey header).', mac: 'No date groups.', change: 'Group by day as the web does.', files: ['Views/AgentsView.swift', 'Views/SessionListRow.swift'], scope: P,
      after: "Done: \"Today\" (12 pt `--text-4`) heads the first group, as every later group already was." },
  ],
  session: [
    { area: 'Header', web: 'Session title 17 px semibold in the panel, "⋯" and Share on the right.', mac: 'No title in the column: a status line "● Idle · Open · just now" and four toolbar icons (share, folder, settings, worktree).', change: 'Title header with ⋯ and Share; status into the ⋯ menu or under the title.', files: ['Views/AgentsView.swift', 'Views/Console/ConsoleView.swift'], scope: P,
      after: "Done: the title row (17 pt semibold, the Coordinator badge where it applies) with ⋯ (Rename, Pin, Move, Tags, Settings, Agent tools, Open task/project, Complete, Move to Trash; the same menu as the iPhone's) and Share; the status band and the four toolbar icons are gone, as the web's header carries no run state. Left: the title row sits level with the list's name, about 12 pt lower than the web's, under the window's traffic-light band." },
    { area: 'Pinned first question', web: 'Not pinned: the first message scrolls with the transcript.', mac: '"↑ Your question …" line pinned at the top of the transcript.', change: 'Keep or drop (open decision); the web has no equivalent.', files: ['Views/Console/ConsoleView.swift'], scope: P,
      after: "Done: dropped (owner ruling 3)." },
    { area: 'Transcript width', web: 'Transcript column fills the panel minus 20 px gutters; at 1600 it stays one column with bubbles at its right edge.', mac: 'Fills the column edge to edge; user bubbles right-aligned at the window edge.', change: 'Same gutters as the web; same maximum bubble width (≈70%).', files: ['Views/Console/ConsoleView.swift', 'Views/Console/MessageBubbles.swift'], scope: P,
      after: "Done: replies start 32 from the column's edge and bubbles end 20 from the other, the web's gutters. Left: the runner shows AppKit's legacy scroll bar, which takes 15 pt at the right, so there the bubbles end that much short; overlay scroll bars (a trackpad) take none." },
    { area: 'Tool and card rows', web: 'Question and Create task cards: a purple left rule, 13 px monospace label, grey summary, green check; Create task stands as its own card.', mac: 'Question card matches; the Create task card is folded into "Used 1 tool, updated the plan".', change: 'Show orbit task_create / project_create as their own card, as the web does.', files: ['Views/Console/ToolCards.swift', 'Views/OrbitTurnCardViews.swift'], scope: P,
      after: "Done: Create task stands as its own card, through the owner-approved OrbitKit fix that keeps task_create, task_create_batch and project_create out of a steps line as the web's isGroupableTool does (this one also changes the iPhone); steps lines and turn heads 13 / 12 pt in `--text-3`, the caret only on hover. Left: the Create task card's glyph is OrbitKit's (a checklist) where the web draws a ticked square." },
    { area: 'Orbit links', web: 'Task and project links are chips inside the sentence: brand text on 10% brand, radius 6, a 30% brand ring.', mac: 'Plain blue link text.', change: 'Draw orbit-task: / orbit-project: links as the web\'s chips.', files: ['Views/MarkdownView.swift', 'Views/OrbitLinkCardView.swift'], scope: P,
      after: "Done: orbit-task:, orbit-project: … links are chips in the sentence: brand text on 10% brand, a 30% brand ring, 6 pt corners." },
    { area: 'Timestamps and copy', web: 'Each answer ends with a copy icon and its time (12 px grey).', mac: 'No copy/time line under answers.', change: 'Add the copy + time foot.', files: ['Views/Console/MessageBubbles.swift'], scope: P,
      after: "Done: each finished turn's last reply ends with the copy button and the time the turn ended (12 pt `--text-3`)." },
    { area: 'Inline code', web: '`code` spans 12.3 px mono on #F7F8FA with a 1 px #DEE0E3 border, radius 4.', mac: 'Monospace text without a chip.', change: 'Chip background and border for inline code.', files: ['Views/MarkdownView.swift'], scope: P,
      after: "Done: code is a chip: 12.3 pt mono on `--bg-sunken` with a 1 pt `--border` edge and 4 pt corners, the words still selectable (the chip is drawn under them)." },
    { area: 'Composer', web: 'White box, radius 24, 1 px #ECEEF1 border, 0 1 2 px shadow; placeholder "Reply…" 15 px; toolbar: +, permission mode, model chip "Opus 5.5 Default" 13 px semibold grey, context ring, 32 px round send button (grey #DEE0E3 until there is text, then brand).', mac: 'Same parts; placeholder "Message…"; mode and model at 12–13 pt; grey send disc.', change: 'Placeholder copy, field type to 15 pt, send button brand colour when enabled.', files: ['Views/ComposerView.swift'], scope: P,
      after: "Done: \"Reply…\" at 15 pt; the + and the permission mode in the web's greys (no longer the accent blue); the model as \"Opus 5.5\" semibold and the effort in `--text-2`; a 32 pt send disc in `--border` grey until there is something to send, then the brand. The iPhone keeps \"Message…\"." },
  ],
  projects: [
    { area: 'Page layout', web: 'One full-width page: title "Projects" 20 px semibold, History and "+ New project" buttons, a search field, All / Running / Ready segmented filter, then grouped rows.', mac: 'A narrow list column (300 px) with a "Running 1" header and a placeholder detail column; search in the toolbar; no New project button.', change: 'Full-width list page with the web\'s header, search and filter while nothing is selected.', files: ['Views/ProjectsView.swift'], scope: P },
    { area: 'Project row', web: 'Title 14 px + OPEN badge, goal as a grey second line, progress bar with counts, "2m ago" and "5 tasks" on the right.', mac: 'Title, progress bar and counts, "23s"; no badge, no goal line, no task count.', change: 'Add badge, goal line and task count.', files: ['Views/ProjectsView.swift'], scope: P },
  ],
  project: [
    { area: 'Page layout', web: 'The project is a full page (list hidden): "← Back", title 33 px semibold, action row (Record as done, Record as cancelled, Share, Copy link, ⋯, Delete project), then cards.', mac: 'Detail beside the list column; title 17 pt; Open items and ⋯ in the toolbar; no Share / Copy link / Delete buttons on the page.', change: 'iOS is the reference for this page (project instructions), so the Mac change waits on the open decision below.', files: ['Views/ProjectsView.swift', 'Views/ProjectLandingCard.swift'], scope: P },
    { area: 'Work overview', web: 'Bordered card with a 4-column grid of count tiles (28 px figures) and a bar; Coordinator card beside it.', mac: 'Unboxed 3-column grid with 15 pt figures; Coordinator below as label/value rows.', change: 'Card and tile styling as the web (or as iOS: open decision).', files: ['Views/ProjectsView.swift'], scope: P },
  ],
  tasks: [
    { area: 'Page layout', web: 'Full-width table: title "All tasks ⌄" 20 px, progress bar with "Done 0 / 6 · Open 6", a note on tasks in projects, All / Open / Ready / Running / Failed / Done tabs with counts, a search field, an assignee chip, then a table with checkbox, Status and Task columns.', mac: 'List column with three pop-up menus (scope, status, sort) and two-line rows; a "Select a task" placeholder column.', change: 'Full-width table page while nothing is selected; tabs with counts instead of pop-ups; checkbox column for batch actions.', files: ['Views/TasksView.swift', 'Views/TaskListParts.swift'], scope: P },
    { area: 'Status pill', web: '"○ Open" pill 12 px semibold grey on #F1F1F4, radius 10.', mac: '"● Open" pill at 10 pt beside the assignee.', change: 'Pill size and glyph as the web.', files: ['Views/TaskListParts.swift'], scope: P },
  ],
  wiki: [
    { area: 'Columns', web: 'App sidebar stays; a wiki contents column (space switcher, Home, Browse by category, A–Z index, Plan, Activity, categories) and the page; at 1600 the chat column opens on the right.', mac: 'The app sidebar is folded away whenever the chat column shows (MainView.refold), at both sizes; the chat column is always open.', change: 'Keep the app sidebar, open the chat column only when the window is wide, as the web.', files: ['Views/MainView.swift', 'Views/WikiChatViews.swift'], scope: P,
      after: "Done: the app rail stays beside the wiki at both sizes; the chat column opens by itself only in a window 1200 or wider (at 1100 it is folded and the round button shows), as the web." },
    { area: 'Contents column', web: 'Rows 14 px with line icons, Activity row with a red dot and count, Settings and Share buttons at the foot.', mac: 'No Activity row; coloured SF Symbols (Abc for A–Z); no Settings/Share foot (they are toolbar icons).', change: 'Add Activity; monochrome icons; Settings and Share at the foot.', files: ['Views/WikiContentsColumn.swift'], scope: P,
      after: "Done: 36 pt rows with 14 pt labels, grey line icons, brand-tint selection, an Activity row with the red dot and the count, and a Settings / Share foot; the toolbar icons are gone. Left: the category list below Plan keeps its system chevron rows (the web's has none), and the space switcher keeps a bordered capsule." },
    { area: 'Home', web: 'A bordered card listing categories with chevrons, 15 px semibold group title.', mac: 'Plain rows under a search field ("Search the wiki").', change: 'Card around the category list; search stays (web has search elsewhere).', files: ['Views/WikiScreens.swift'], scope: P,
      after: "Done: the category is a bordered card with a 15 pt semibold title, 42 pt rows and chevrons. Left: the search field stays above it (as the board said); the card is narrower at 1100 than the web's by its gutters." },
    { area: 'Chat floating button', web: 'Round brand chat button bottom-right when the chat is closed.', mac: 'None (chat column always open).', change: 'Follows from the Columns row.', files: ['Views/WikiChatViews.swift'], scope: P,
      after: "Done: the round brand button shows bottom right while the chat is folded (1100); at 1600 the chat column is open as the web's. Left: the chat column's own content (\"Turn on worktrees\u2026\") is the seeded workspace's state, not a layout difference." },
  ],
  drive: [
    { area: 'Header', web: 'Title "Drive" 20 px semibold, search field, New folder, Upload, settings gear and a brand "Agents" button in the page header.', mac: 'Back/forward arrows and "Drive" in the toolbar; new folder, share, link, trash as toolbar icons; search in the toolbar.', change: 'Page header with the web\'s buttons; drop toolbar duplicates.', files: ['Views/DriveViews.swift'], scope: P,
      after: "Done: the page head carries \"Drive\" 20 pt semibold, the search field, New folder, Upload, the gear (Trash and Storage) and the brand Agents button; the toolbar duplicates and the sidebar's Trash / Storage rows are gone. Left: the gear's glyph takes the system tint (blue) where the web's is grey." },
    { area: 'Folder tree', web: 'A tree column (Drive › Designs, Reports) left of the file list.', mac: 'No tree; Trash and Storage as sidebar rows instead.', change: 'Add the tree column; move Trash and Storage into the page.', files: ['Views/DriveViews.swift', 'Views/MainView.swift'], scope: P,
      after: "Done: a tree column left of the list (Drive, Designs, Reports), the open folder in the brand tint. Left: the tree's chevrons show only once a folder has children, and the tree is 220 pt wide against the web's 180." },
    { area: 'File list', web: 'Rows 48 px: icon, name 14 px, Size and Modified; folders first.', mac: 'Finder-style table: 22 px zebra rows with a "Last written by" column; folders blue.', change: 'Row height, no zebra stripes, the web\'s columns.', files: ['Views/DriveViews.swift'], scope: P,
      after: "Done: Name, Size and Modified (a search adds Folder), no zebra stripes, 14 pt rows about 48 pt tall, brand-blue folder icons. Left: folders show \"2 items\" where the web shows \"\u2014\", the \"Last written by\" column is gone (it stays in the details), and rows are within a few points of 48." },
    { area: 'Chat column', web: 'Opens on "Agents" (closed at 1100, open at 1600).', mac: 'Always open: "Choose where Drive chats run".', change: 'Closed by default at the default window; opened from the Agents button.', files: ['Views/DriveChatViews.swift'], scope: P,
      after: "Done: a fixed 400 column, closed in a window under 1200 and opened by the Agents button; open by default at 1600. Left: none known at the default and wide sizes." },
  ],
  scheduled: [
    { area: 'Layout', web: 'One full-width timeline in the panel.', mac: 'Timeline column (400–760 px) plus an empty "Select a scheduled task" detail column.', change: 'Timeline full width while nothing is selected (Foundation: empty detail columns).', files: ['Views/ScheduledMacPage.swift'], scope: P,
      after: "Done: the timeline takes the panel's full width while nothing is selected (foundation), with the web's 44 pt side margins." },
    { area: 'Timeline', web: 'Title 30 px bold brand, rows 14 px with a 13 px grey rule line, composer field at the foot with a workspace menu.', mac: 'The same structure and copy at slightly smaller sizes (title 22 pt, rows 13 pt).', change: 'Type sizes only.', files: ['Views/ScheduledMacPage.swift', 'Views/ScheduleCards.swift'], scope: P,
      after: "Done: title and count 30 pt bold (brand and grey), group heads 17 pt bold with a rule under them, hairline row rules, the filter pill's border in the web's grey, selection in the brand tint. Row time 14 pt as the web." },
  ],
  following: [
    { area: 'Layout', web: 'A full-width page: title 20 px, an explanatory line, Active / Needs attention / Triggered history tabs with counts, then a card per watch (Watching badge, what it waits for, the target as a link, progress, updated, then, expires, Pause / Stop / Details).', mac: 'A list column ("Active", "History") with compact rows and a "Select a watch" placeholder.', change: 'Tabs and full cards in the page; the detail column only for Details.', files: ['Views/FollowingView.swift', 'Views/WatchViews.swift'], scope: P,
      after: "Done: the page is the web's: intro line, Active / Needs attention / Triggered history tabs with counts, and a card per watch (Watching badge, what it waits for, the target as a link with its kind, progress, updated, then, expires, Pause / Stop / Details). Details opens the record in the detail column. The PROGRESS row has the bar." },
    { area: 'Watch title', web: '"When the task finishes" (what it waits for), target named.', mac: '"Watching 1 target" with the condition as a grey line.', change: 'Lead with the condition and name the target, as the web.', files: ['Views/FollowingView.swift'], scope: P,
      after: "Done: cards lead with \"When the task finishes\" (the condition) and name the target as a link." },
  ],
  settings: [
    { area: 'Navigation', web: 'Settings replaces the app sidebar with its own: Back to Orbit, Search settings, Personal (General, Notifications, Appearance, Profile, Shared links, Access tokens, Secrets), Integrations, Machines, Providers, Workspaces.', mac: 'Settings is one long scrolling column in the app sidebar\'s section (Account, Machines & models, GitHub, Preferences…) with a placeholder detail column; ⌘, opens a separate native Settings window.', change: 'A settings sidebar with the web\'s groups and one page per entry in the detail column (open decision: native Settings window).', files: ['Views/SettingsAdminView.swift', 'Views/MainView.swift'], scope: P,
      after: "Done: Settings is the web's full page: its own sidebar replaces the app's (Back to Orbit, Settings, Search settings, Personal, Integrations, Machines with each machine and a + to add one), and each entry is a page with a title and sub line. Listed: General, Profile, Access tokens, Updates, GitHub, Machines & models and every machine. The native Settings window (\u2318,) keeps its single column. Not listed (no Mac page yet): Notifications, Appearance, Shared links, Secrets, Feishu, Providers, Workspaces, which belong to task 357IEEfGVGpReQ3DaE6ob." },
    { area: 'General page', web: 'Title "General" 22 px semibold; grouped cards (New sessions, Translation, 15 px semibold group titles) with 14 px labels, 13 px grey descriptions, switches on the right, warnings in an amber box.', mac: 'Account first (photo, name, email, role); the General options sit lower under Preferences.', change: 'Order and grouping as the web\'s General page.', files: ['Views/SettingsAdminView.swift', 'Views/SettingsSheet.swift'], scope: P,
      after: "Done: General opens first with a 22 pt title and sub line, sections as grouped cards, and the unavailable notices in amber boxes. Left: the web's 15 pt card titles and per-label descriptions differ slightly in the form's own styling." },
  ],
  machines: [
    { area: 'Navigation', web: 'A machine is a Settings page (/settings/machines/:id) reached from the Settings sidebar\'s Machines group; no machines list page.', mac: '"Machines & models": a list column (Needs you, Machines, Add Runner, API keys, Model tiers) and the machine in the detail column; reached from Settings.', change: 'Follows Settings (open decision: keep Machines & models as a Mac list page).', files: ['Views/SkillsRunnersView.swift', 'Views/MachinesAndModelsSections.swift'], scope: P,
      after: "Done: each machine is a page inside Settings, reached from the Machines group in the Settings sidebar. The old list page's extras (Needs you, Add a machine, API keys, Model tiers) stay on the Machines & models entry at the top of that group, and a + beside the group's head adds a machine." },
    { area: 'Machine header', web: 'Name 24 px semibold, status pill "Offline · last seen …", host and version line, ⋯ button.', mac: 'Machine icon tile with status dot, name 15 pt, status and host lines.', change: 'Header as the web (no icon tile, status pill).', files: ['Views/RunnerPageParts.swift'], scope: P,
      after: "Done: name 24 pt semibold, a status pill, and the host, version and Last Check-in line." },
    { area: 'Sections', web: 'Resources (CPU, Memory, Disk tiles), Engines table (engine, sign-in, quota, Add account, ⋯), then Capacity.', mac: 'Resources, then Capacity before Engines; engines as disclosure rows.', change: 'Section order and the engines table layout.', files: ['Views/RunnerPageParts.swift', 'Views/RunnerEnginePage.swift'], scope: P,
      after: "Done: Resources, Engines, Capacity (Mac only); Engines is a table with a status pill, quota, Add account and the more menu." },
  ],
};

export const OPEN_DECISIONS = `
<h3>1. Page list</h3>
<p>The board covers the eleven pages above (the project page shot on its own beside the projects list). Proposed to <b>leave out</b> of the
basic alignment: Admin (users), Skills, the wiki's review / plan / run sub-pages, Drive Trash and Storage, guest and shared-link
sessions, the login page, and the Local runner window. Confirm or add pages.</p>
<h3>2. Mac-only conventions to keep</h3>
<ul>
  <li><b>Menu commands</b>: ⌘N New Session, ⌘D Complete Session, ⌘K Search Sessions, Go ▸ ⌘1…⌘9 agents and Following, ⌘⇧F full screen,
    Check for Updates…. Proposed: keep all; the web's shortcut hints in the sidebar (⌘P, ⌘1…) then match real Mac shortcuts.</li>
  <li><b>Menu-bar tray</b> (MenuBarExtra with the needs-you badge) and the ⌥Space summon hot key. Proposed: keep.</li>
  <li><b>Native Settings window</b> (⌘,). Proposed: keep it, showing the same pages as the in-window Settings once that follows the web.</li>
  <li><b>Window chrome</b>: traffic lights and the sidebar toggle stay; the toolbar title goes (Foundation row 2).</li>
  <li><b>Account row gear</b>: drop it to match the web, or keep it as the Mac's way into Settings.</li>
  <li><b>Session pinned question</b> ("↑ Your question …"): Mac and iOS have it, the web does not. Keep or drop.</li>
</ul>
<h3>3. Where the web and iOS disagree (the Mac follows the web unless decided otherwise)</h3>
<ul>
  <li><b>Project page</b>: the project instructions make iOS the reference for it; the web's full-page layout differs from iOS's. Which does the Mac follow?</li>
  <li><b>Settings</b>: a sheet on iOS, a full page with its own sidebar on the web.</li>
  <li><b>Machines & models</b>: a list page on iOS and the Mac, per-machine Settings pages on the web.</li>
  <li><b>Following</b>: a compact list on iOS and the Mac, full cards with tabs on the web.</li>
  <li><b>Type ramp</b>: iOS uses Dynamic Type (body 17); the web is 14/22 px. The Mac follows the web, in its own <code>#if os(macOS)</code> branch of Typography.swift.</li>
  <li><b>Drive</b>: iOS uses pushed folder pages; the web a tree column. The Mac follows the web.</li>
</ul>
<h3>4. Order of work after approval</h3>
<p>Shared foundation first (<a href="#foundation">table</a>: frame, toolbar, sidebar, accent colour, type ramp, list rows, empty detail columns), then the page
areas in parallel with disjoint files: session console and composer; projects and tasks; wiki and Drive; scheduled, following, settings and machines.</p>`;
