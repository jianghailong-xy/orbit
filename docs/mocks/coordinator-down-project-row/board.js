// Draws the Apple and Android frames of board.html from the clients' view code: sizes, colours and glyph
// order are SessionProjectPage.swift / AgentsView.swift (iOS compact row, Mac row) and Android's
// SessionProjectPage.kt / SessionListPage.kt / OrbitTheme.kt. The web frames are screenshots (capture/).
// The sample titles, lines and times are those of capture/data.mjs.

const ROWS = [
  { id: 'healthy', title: 'Billing export', time: '1m', done: 3, total: 8, run: 1, ind: 'running',
    today: ['Running Bash…', 'running'] },
  { id: 'failed', title: 'Search index migration', time: '4m', done: 7, total: 12,
    today: ['T6 is on the project line; waiting for the T7 replay.', 'preview'],
    next: ['Coordinator failed', 'failed'], mark: 'failed' },
  { id: 'retrying', title: 'Android parity with iOS', time: '6m', done: 46, total: 56,
    today: ['E3 push channel is in review; E4 starts next.', 'preview'],
    next: ['Coordinator retrying', 'preview'], mark: 'retrying' },
  { id: 'ended', title: 'Open sign-up with Google', time: '2h', done: 18, total: 22, paused: true,
    today: ['Paused · 2h', 'preview', 'pause'], next: ['Coordinator ended', 'warning', 'pause'] },
  { id: 'overlap', title: 'Runner disk cleanup', time: '12m', done: 2, total: 6, ind: 'needs',
    today: ['Waiting for approval · T2 Prune old worktrees', 'approval'], mark: 'failed' },
  // A plain session row, for reference: what the same two facts draw today.
  { id: 'plain', title: 'Rotate certificates', time: '20m', plain: true, mark: 'failed', markToday: true,
    today: ['The script is ready; running the dry run.', 'preview'] },
];

const PATHS = {
  failed: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
  retrying: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.8v2.6h-2.6"/>',
};
const mark = (kind, px) => `<svg class="g-mark g-${kind}" width="${px}" height="${px}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${kind === 'failed' ? 2 : 1.7}" stroke-linecap="round" stroke-linejoin="round">${PATHS[kind]}</svg>`;
const spinner = (px) => `<svg class="g-spin" width="${px}" height="${px}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 2a6 6 0 1 1-6 6"/></svg>`;
const pauseIos = '<svg class="g-pause" width="9" height="10" viewBox="0 0 9 10" fill="currentColor"><rect x="0.5" y="0.5" width="2.8" height="9" rx="0.8"/><rect x="5.7" y="0.5" width="2.8" height="9" rx="0.8"/></svg>';
const pauseDroid = '<svg class="g-pause" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M10 8.5v7M14 8.5v7"/></svg>';
const grid = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="1.5" width="5" height="5" rx="1.2"/><rect x="9.5" y="1.5" width="5" height="5" rx="1.2"/><rect x="1.5" y="9.5" width="5" height="5" rx="1.2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1.2"/></svg>';
const bubble = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2 3.5h12v8H7l-3 2.5v-2.5H2z"/></svg>';

const chip = (r) => {
  const w = (n) => `${(n / r.total) * 100}%`;
  const bars = r.paused ? `<i class="p-grey" style="width:${w(r.done)}"></i>`
    : `<i class="p-done" style="width:${w(r.done)}"></i><i class="p-run" style="width:${w(r.run || 0)}"></i>`;
  return `<span class="p-chip"><span class="p-bar">${bars}</span>${r.done}/${r.total}</span>`;
};

function row(platform, r, proposed) {
  const [text, tone, glyph] = (proposed && r.next) || r.today;
  const marked = r.mark && (proposed || r.markToday);
  const size = platform === 'droid' ? 14 : platform === 'mac' ? 11 : 12;
  const icon = marked ? mark(r.mark, size) : '';
  const live = platform === 'mac' ? ''
    : r.ind === 'needs' ? '<span class="p-dot"></span>' : r.ind === 'running' ? `<span class="p-live">${spinner(platform === 'droid' ? 12 : 14)}</span>` : '';
  const time = platform === 'droid' ? `${r.time} ago` : r.time;
  const pause = glyph === 'pause' ? (platform === 'droid' ? pauseDroid : pauseIos) : '';
  const lead = platform !== 'mac' ? '' : `<span class="p-glyph">${r.plain ? bubble : r.ind === 'running' ? spinner(15) : grid}${r.ind === 'needs' ? '<b></b>' : ''}</span>`;
  return `<div class="p-row${r.plain ? ' p-plain' : ''}" data-id="${r.id}">${lead}<div class="p-main">
    <div class="p-1"><span class="p-title">${r.title}</span>${icon}${live}<span class="p-time">${time}</span></div>
    <div class="p-2">${r.plain ? '' : chip(r)}${pause ? `<span class="t-${tone} p-pg">${pause}</span>` : ''}<span class="p-line t-${tone}">${text}</span></div>
  </div></div>`;
}

const TAGS = { healthy: 'unchanged', failed: '1 · down', retrying: '2 · retrying', ended: '3 · ended, paused', overlap: 'down + a member waiting', plain: 'plain session row' };

function frame(platform, theme, proposed) {
  return `<figure class="p-fig"><figcaption>${proposed ? 'Proposed' : 'Today'} · ${theme}</figcaption>
    <div class="p-frame ${platform} ${theme}">${ROWS.map((r) => row(platform, r, proposed)).join('')}</div></figure>`;
}

document.querySelectorAll('[data-platform]').forEach((el) => {
  const platform = el.dataset.platform;
  const theme = el.dataset.theme;
  el.innerHTML = `<div class="p-tags"><figcaption>&nbsp;</figcaption><div class="p-tagcol ${platform}">${ROWS.map((r) => `<div>${TAGS[r.id]}</div>`).join('')}</div></div>${frame(platform, theme, false)}${frame(platform, theme, true)}`;
});
