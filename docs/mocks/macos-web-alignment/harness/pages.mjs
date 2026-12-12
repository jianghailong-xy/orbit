// The board's pages and window sizes: one list for the web shooter (web-shots.mjs), the board
// builder (board.mjs) and, by key, the Mac harness (mac/BoardShots.swift reads `-board.page <key>`).
// `web` gives the page's address from seed.json (public ids under `pub`).
export const SIZES = [
  { key: '1100x720', width: 1100, height: 720 },
  { key: '1600x1000', width: 1600, height: 1000 },
];

export const PAGES = [
  { key: 'shell', title: 'Shell and sidebar', web: () => '/' },
  { key: 'session', title: 'Session console and composer (with cards)', web: (s) => `/sessions/${s.pub.sessions.checkout}` },
  { key: 'projects', title: 'Projects', web: () => '/projects' },
  { key: 'project', title: 'Project page', web: (s) => `/projects/${s.pub.project}` },
  { key: 'tasks', title: 'Tasks', web: () => '/tasks' },
  { key: 'wiki', title: 'Wiki', web: (s) => `/wiki/${s.wiki.slug}` },
  { key: 'drive', title: 'Drive', web: () => '/drive' },
  { key: 'scheduled', title: 'Scheduled', web: () => '/scheduled' },
  { key: 'following', title: 'Following', web: () => '/following' },
  { key: 'settings', title: 'Settings', web: () => '/settings/general' },
  { key: 'machines', title: 'Machines and models', web: (s) => `/settings/machines/${s.pub.runners.studio}` },
];

// Settings' own pages (task 357IEEfGVGpReQ3DaE6ob): every entry of the web's Settings sidebar, plus the Mac's two
// extras (Updates, the machines overview). Not board rows: shot only when named (`PAGES=settings-…` in run.sh).
// `mac` is the Mac sidebar row the harness opens by searching for this title and clicking the row (mac/BoardShotsApp.swift); none = the web's alone.
export const SETTINGS_PAGES = [
  { key: 'settings-general', title: 'Settings: General', mac: 'General', web: () => '/settings/general' },
  { key: 'settings-notifications', title: 'Settings: Notifications', mac: 'Notifications', web: () => '/settings/notifications' },
  { key: 'settings-appearance', title: 'Settings: Appearance', mac: 'Appearance', web: () => '/settings/appearance' },
  { key: 'settings-profile', title: 'Settings: Profile', mac: 'Profile', web: () => '/settings/profile' },
  { key: 'settings-shared-links', title: 'Settings: Shared links', mac: 'Shared links', web: () => '/settings/shared-links' },
  { key: 'settings-access-tokens', title: 'Settings: Access tokens', mac: 'Access tokens', web: () => '/settings/access-tokens' },
  { key: 'settings-secrets', title: 'Settings: Secrets', mac: 'Secrets', web: () => '/settings/secrets' },
  { key: 'settings-feishu', title: 'Settings: Feishu', mac: 'Feishu', web: () => '/settings/integrations/feishu' },
  { key: 'settings-github', title: 'Settings: GitHub', mac: 'GitHub', web: () => '/settings/integrations/github' },
  { key: 'settings-api-keys', title: 'Settings: API keys', mac: 'API keys', web: () => '/settings/providers' },
  { key: 'settings-pools', title: 'Settings: Account pools', mac: 'Account pools', web: () => '/settings/providers/pools' },
  { key: 'settings-routing', title: 'Settings: Model routing', mac: 'Model routing', web: () => '/settings/providers/routing' },
  { key: 'settings-workspace', title: 'Settings: a workspace', mac: 'storefront-web', web: (s) => `/settings/workspaces/${s.pub.workspaces.web}` },
  { key: 'settings-updates', title: 'Settings: Updates (Mac only)', mac: 'Updates' },
  { key: 'settings-machines', title: 'Settings: Machines & models (Mac only)', mac: 'Machines & models' },
];

// Pages outside the board, shot only when named (`PAGES=markdown`): the Markdown renderer on one reply with a fenced
// code block and a table (seed.mjs MARKDOWN_SAMPLE, the docs session's last message).
export const EXTRA_PAGES = [
  { key: 'markdown', title: 'Markdown: code block and table', web: (s) => `/sessions/${s.pub.sessions.docs}` },
  // A full runner holding storefront-web's sessions (seed.mjs SEED_RUNNER_FULL=1): the list head's `5 waiting`.
  { key: 'waiting', title: 'Workspace list: N waiting', web: (s) => `/workspaces/${s.pub.workspaces.web}` },
];
