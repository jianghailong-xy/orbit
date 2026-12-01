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
  { key: 'newproject', title: 'New project', web: (s) => `/workspaces/${s.pub.workspaces.web}/new?intent=project` },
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
