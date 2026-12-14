// The board's pages and window sizes: one list for the web shooter (web-shots.mjs), the board
// builder (board.mjs) and, by key, the Mac harness (mac/BoardShots.swift reads `-board.page <key>`).
// `web` gives the page's address from seed.json (public ids under `pub`). `swift` lists the Mac views that draw the
// page, under src/macos/OrbitApp/Sources/OrbitApp/, beside SHARED_SWIFT (the frame, sidebar and type every page uses):
// the files a parity task to align that page starts from (parity/file-task.mjs).
export const SIZES = [
  { key: '1100x720', width: 1100, height: 720 },
  { key: '1600x1000', width: 1600, height: 1000 },
  // The task run card beside a conversation docks from 1640 px (web TASK_COLUMN_QUERY), so its page
  // adds this size to the board's two (`sizes` on the page). Every other page keeps the two.
  { key: '1800x1000', width: 1800, height: 1000 },
];

// The sizes a page takes when its `sizes` names none: the board's two.
export const DEFAULT_SIZE_KEYS = ['1100x720', '1600x1000'];

export const SHARED_SWIFT = ['Views/MainView.swift', 'Views/MacPageControls.swift', 'Views/Typography.swift', 'Platform.swift'];

export const PAGES = [
  { key: 'shell', title: 'Shell and sidebar', web: () => '/', swift: ['Views/AgentsView.swift', 'Views/SessionListRow.swift', 'AppModel.swift'] },
  { key: 'session', title: 'Session console and composer (with cards)', web: (s) => `/sessions/${s.pub.sessions.checkout}`, swift: ['Views/AgentsView.swift', 'Views/Console/ConsoleView.swift', 'Views/Console/MessageBubbles.swift', 'Views/Console/ToolCards.swift', 'Views/ComposerView.swift', 'Views/MarkdownView.swift', 'Views/OrbitTurnCardViews.swift'] },
  { key: 'projects', title: 'Projects', web: () => '/projects', swift: ['Views/MacProjectsPage.swift', 'Views/ProjectsView.swift'] },
  { key: 'project', title: 'Project page', web: (s) => `/projects/${s.pub.project}`, swift: ['Views/ProjectsView.swift', 'Views/ProjectLandingCard.swift', 'Views/ProjectGraphView.swift'] },
  { key: 'tasks', title: 'Tasks', web: () => '/tasks', swift: ['Views/MacTasksTable.swift', 'Views/TasksView.swift', 'Views/TaskListParts.swift'] },
  // The Tasks page with a task open beside its rows, and its Batches view (task 357cgCLFGGIRATNqKEUgC).
  { key: 'tasks-open', title: 'Tasks: a task open', web: (s) => `/tasks/${s.pub.loose.open}`, swift: ['Views/MacTasksTable.swift', 'Views/TasksView.swift', 'Views/TaskListParts.swift'] },
  { key: 'tasks-batches', title: 'Tasks: Batches', web: () => '/tasks?view=batches', swift: ['Views/MacTasksTable.swift', 'Views/TasksView.swift', 'Views/TaskListParts.swift'] },
  { key: 'wiki', title: 'Wiki', web: (s) => `/wiki/${s.wiki.slug}`, swift: ['Views/WikiContentsColumn.swift', 'Views/WikiScreens.swift', 'Views/WikiArticleView.swift', 'Views/WikiChatViews.swift'] },
  { key: 'drive', title: 'Drive', web: () => '/drive', swift: ['Views/DriveViews.swift', 'Views/DriveChatViews.swift'] },
  { key: 'scheduled', title: 'Scheduled', web: () => '/scheduled', swift: ['Views/ScheduledMacPage.swift', 'Views/ScheduleCards.swift'] },
  { key: 'following', title: 'Following', web: () => '/following', swift: ['Views/FollowingMacPage.swift', 'Views/FollowingView.swift', 'Views/WatchViews.swift'] },
  { key: 'settings', title: 'Settings', web: () => '/settings/general', swift: ['Views/SettingsMacShell.swift', 'Views/SettingsMacPages.swift', 'Views/SettingsMacPage.swift'] },
  { key: 'machines', title: 'Machines and models', web: (s) => `/settings/machines/${s.pub.runners.studio}`, swift: ['Views/SkillsRunnersView.swift', 'Views/MachinesAndModelsSections.swift', 'Views/RunnerPageParts.swift', 'Views/RunnerEnginePage.swift', 'Views/RunnerEngineTable.swift'] },
];

// Settings' own pages (task 357IEEfGVGpReQ3DaE6ob): every entry of the web's Settings sidebar, plus the Mac's
// extra (Updates). Not board rows: shot only when named (`PAGES=settings-…` in run.sh).
// `mac` is the Mac sidebar row the harness opens by searching for this title and clicking the row (mac/BoardShotsApp.swift); none = the web's alone.
const SETTINGS_SWIFT = ['Views/SettingsMacShell.swift', 'Views/SettingsMacPages.swift', 'Views/SettingsMacPage.swift'];
export const SETTINGS_PAGES = [
  { key: 'settings-general', title: 'Settings: General', mac: 'General', web: () => '/settings/general' },
  { key: 'settings-notifications', title: 'Settings: Notifications', mac: 'Notifications', web: () => '/settings/notifications' },
  { key: 'settings-appearance', title: 'Settings: Appearance', mac: 'Appearance', web: () => '/settings/appearance' },
  { key: 'settings-profile', title: 'Settings: Profile', mac: 'Profile', web: () => '/settings/profile' },
  { key: 'settings-shared-links', title: 'Settings: Shared links', mac: 'Shared links', web: () => '/settings/shared-links' },
  { key: 'settings-access-tokens', title: 'Settings: Access tokens', mac: 'Access tokens', web: () => '/settings/access-tokens' },
  { key: 'settings-secrets', title: 'Settings: Secrets', mac: 'Secrets', web: () => '/settings/secrets' },
  // No Mac page (accepted on the board: OrbitKit has no Feishu calls), so the Mac harness presses no row for it.
  { key: 'settings-feishu', title: 'Settings: Feishu', web: () => '/settings/integrations/feishu' },
  { key: 'settings-github', title: 'Settings: GitHub', mac: 'GitHub', web: () => '/settings/integrations/github' },
  { key: 'settings-api-keys', title: 'Settings: API keys', mac: 'API keys', web: () => '/settings/providers' },
  { key: 'settings-pools', title: 'Settings: Account pools', mac: 'Account pools', web: () => '/settings/providers/pools' },
  { key: 'settings-routing', title: 'Settings: Model routing', mac: 'Model routing', web: () => '/settings/providers/routing' },
  { key: 'settings-workspace', title: 'Settings: a workspace', mac: 'storefront-web', web: (s) => `/settings/workspaces/${s.pub.workspaces.web}` },
  // The workspace page with its Environment variables or Instructions drawer open, as its row's Edit opens it (task
  // 357xOBtua4T5wbmoYku54). The Mac harness opens the drawer through AppModel.workspaceDrawer.
  { key: 'settings-workspace-env', title: 'Settings: a workspace, Environment variables', mac: 'storefront-web',
    web: (s) => `/settings/workspaces/${s.pub.workspaces.web}`, webAct: (page) => openRowEdit(page, 'Environment variables') },
  { key: 'settings-workspace-instructions', title: 'Settings: a workspace, Instructions', mac: 'storefront-web',
    web: (s) => `/settings/workspaces/${s.pub.workspaces.web}`, webAct: (page) => openRowEdit(page, 'Instructions') },
  { key: 'settings-updates', title: 'Settings: Updates (Mac only)', mac: 'Updates' },
  // settings-machines (the Mac's own Machines & models overview) is retired (task 35CVXGwWy5LL0ibVIGL3O): main
  // 92dbaa018a removed that page and its sidebar row. Its successor, This Mac, has no web page to align to, and it
  // draws the host's own runner, logs and system proxy, so a picture of it would compare one CI Mac with another.
  // Each machine's page is still on the board (`machines`). The board's row on Settings says so.
].map((p) => ({ ...p, swift: SETTINGS_SWIFT }));

// The Following cards no board page shows (task 3589zuCVAUraeO1Kouzm8): the page's other two tabs, and its Active tab
// once seed-following-cards.mjs has added a watch over five targets and watches in the newer condition grammars.
// run.sh shoots them last, after that seed, so the board's own pages are pictures of the board's dataset alone.
// `tab` is the tab the Mac harness presses (mac/BoardShotsApp.swift); the web opens it by its address.
const FOLLOWING_SWIFT = ['Views/FollowingMacPage.swift', 'Views/FollowingView.swift', 'Views/WatchViews.swift'];
// `press` is what is pressed once the tab is open (task 358Gy5QkQbp8vRKbtyqSK): `more`, the first card's "+N more";
// `details`, the Details of every card whose footer is on screen, the lowest first. Both unfold a card in place.
export const FOLLOWING_CARD_PAGES = [
  { key: 'following-active', title: 'Following: five targets and a newer condition', tab: 'active' },
  { key: 'following-attention', title: 'Following: Needs attention', tab: 'attention' },
  { key: 'following-history', title: 'Following: Triggered history', tab: 'history' },
  { key: 'following-more', title: 'Following: “+2 more” unfolds the card', tab: 'active', press: 'more' },
].map(following);

// The Following states no picture covered (task 358Gy5QkQbp8vRKbtyqSK, owner ruling D of 2026-12-03), shot after the
// card pages once seed-following-states.mjs has added their watches: a watch that resumes a session, a delivery that
// is retrying, one that was not delivered and one whose wake was withdrawn; then the page's three tabs in dark mode.
// `dark` shoots the page with the system in dark mode: the web's browser prefers dark, the Mac's window is drawn dark.
export const FOLLOWING_STATE_PAGES = [
  { key: 'following-resume', title: 'Following: a watch that resumes a session', tab: 'active' },
  { key: 'following-deliveries', title: 'Following: a delivery not delivered, and one retrying', tab: 'attention' },
  { key: 'following-deliveries-open', title: 'Following: those two deliveries, details open', tab: 'attention', press: 'details' },
  { key: 'following-withdrawn', title: 'Following: a withdrawn wake, details open', tab: 'history', press: 'details' },
  { key: 'following-active-dark', title: 'Following: Active, dark mode', tab: 'active', dark: true },
  { key: 'following-attention-dark', title: 'Following: Needs attention, dark mode', tab: 'attention', dark: true },
  { key: 'following-history-dark', title: 'Following: Triggered history, dark mode', tab: 'history', dark: true },
].map(following);

// Drive's Storage in Settings and what hangs on it (task 358hsWIsWo3Rz4qc4yEs2; the owner's Files ruling of 2026-12-04,
// docs/mocks/drive-mac-android-files-native): Settings → Storage, its Trash a step in, and the Drive with its storage
// pill. Shot last of all, once seed-storage.mjs has filled Trash and given the account a quota the Drive almost fills.
// `mac` is the Mac sidebar row, as in SETTINGS_PAGES; `press: 'trash'` presses the page's Open Trash. The web keeps
// Trash under Drive (/drive/trash), reached from Storage's own Open Trash; the Mac opens it inside Settings → Storage.
export const STORAGE_PAGES = [
  { key: 'settings-storage', title: 'Settings: Storage', mac: 'Storage', web: () => '/settings/storage', swift: [...SETTINGS_SWIFT, 'Views/DriveViews.swift', 'Views/DriveQuotaBlock.swift'] },
  { key: 'settings-storage-trash', title: 'Settings: Storage › Trash', mac: 'Storage', press: 'trash', web: () => '/drive/trash', swift: [...SETTINGS_SWIFT, 'Views/DriveViews.swift'] },
  { key: 'drive-full', title: 'Drive: nearly full', web: () => '/drive', swift: ['Views/DriveViews.swift'] },
];

/** A Following page: its tab's address, and on the web what `press` names, pressed in the page. */
function following(p) {
  return { ...p, swift: FOLLOWING_SWIFT, web: () => `/following?tab=${p.tab}`, ...(p.press ? { webAct: (page) => pressInCards(page, p.press) } : {}) };
}

// The task panel states the board's pages do not cover (task 358ZIbjt7KJ6egGjeboqt, owner ruling G–J of
// 2026-12-04), shot after seed-task-panel.mjs has added a running task with two runs and a failed task with one,
// so every picture above is of the board's dataset alone. `mac` is how the Mac harness opens the state
// (mac/BoardShotsApp.swift); the web opens the address.
// - task-panel-run-card: the live run's conversation with the task open beside it (G). From 1640 px the web docks
//   the compact run card; below, and on the Mac before the fix, the full panel lies over the page. The page adds
//   the 1800×1000 size to the board's two.
// - task-panel-over: the panel over a page — the Wiki page here, which is not one of the task homes
//   the web keeps its own panel rule for (lib/taskInPlace), so `?task=` floats the full panel over it,
//   as the Mac's over-page panel does (H, I): the top bar with ⋮ and ✕, Open the run as the primary
//   button, Runs with as chips, the Now box with its clock time.
// - task-panel-project: a task's own address (J). The web redirects to the task's project page with the panel over
//   it; the Mac opens it beside the Tasks list before the fix.
// - task-panel-failed: the failed task's panel over the same page (H, I): Retry the task, the Now block absent.
const TASK_PANEL_SWIFT = ['Views/TasksView.swift', 'Views/TaskDetailParts.swift', 'Views/MainView.swift'];
export const TASK_PANEL_PAGES = [
  { key: 'task-panel-run-card', title: 'Task panel: the run card beside a conversation',
    sizes: ['1100x720', '1600x1000', '1800x1000'],
    web: (s) => `/sessions/${s.pub.taskPanel.runs.live}?task=${s.pub.taskPanel.running}` },
  { key: 'task-panel-over', title: 'Task panel: over a page',
    web: (s) => `/wiki/storefront?task=${s.pub.taskPanel.running}` },
  { key: 'task-panel-project', title: 'Task panel: a task’s own address',
    web: (s) => `/tasks/${s.pub.taskPanel.running}` },
  { key: 'task-panel-failed', title: 'Task panel: a failed task over a page',
    web: (s) => `/wiki/storefront?task=${s.pub.taskPanel.failed}` },
].map((p) => ({ ...p, swift: TASK_PANEL_SWIFT }));

/** `more`: the first "+N more"; `details`: every Details whose button is on screen. Pressed as DOM clicks, so no
 *  pointer is left hovering over what unfolded. */
async function pressInCards(page, press) {
  await page.waitForSelector('.watch-card', { timeout: 15000 }).catch(() => undefined);
  const pressed = await page.evaluate((what) => {
    const buttons = [...document.querySelectorAll(what === 'more' ? 'button.watch-more' : 'button.watch-details-toggle')]
      .filter((b) => { const r = b.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; });
    const chosen = what === 'more' ? buttons.slice(0, 1) : buttons.reverse();
    for (const b of chosen) b.click();
    return chosen.length;
  }, press);
  if (!pressed) throw new Error(`nothing to press (${press})`);
  await page.waitForTimeout(800);
}

/** Presses Edit on the settings row titled `title` and waits for its drawer to slide in. */
async function openRowEdit(page, title) {
  const row = page.locator('.settings-row').filter({ has: page.getByText(title, { exact: true }) });
  await row.getByRole('button', { name: 'Edit' }).first().click();
  await page.waitForTimeout(1000);
}

// Pages outside the board, shot only when named (`PAGES=markdown`): the Markdown renderer on one reply with a fenced
// code block and a table (seed.mjs MARKDOWN_SAMPLE, the docs session's last message).
export const EXTRA_PAGES = [
  { key: 'markdown', title: 'Markdown: code block and table', web: (s) => `/sessions/${s.pub.sessions.docs}` },
  // A full runner holding storefront-web's sessions (seed.mjs SEED_RUNNER_FULL=1): the list head's `5 waiting`.
  { key: 'waiting', title: 'Workspace list: N waiting', web: (s) => `/workspaces/${s.pub.workspaces.web}` },
  // 11,000 completed sessions (seed.mjs SEED_BIG_COMPLETED=1): folder "Orbit iOS" opened in Completed, on the Mac only.
  { key: 'big-completed', title: 'Mac: a folder in Completed on an 11,000-session list' },
];
