// Board: a past run's row opens its session beside the list. Real Scheduled page + real session transcript
// (both from the built dist with fixtures); the inspector's content is replaced by the proposed run panel.
import { chromium, fx, SF, S, serve, freeze } from './common.mjs';
const OUT = process.argv[2];
const srv = serve(5794);
const browser = await chromium.launch();
const T = '2026-11-14T02:33:00.000Z';
const tu = (seq, id, name, input) => ({ seq, type: 'tool_use', turnId: 'r1', ts: T, payload: { id, name, input } });
const tr = (seq, id, content) => ({ seq, type: 'tool_result', turnId: 'r1', ts: T, payload: { toolUseId: id, content } });
const EVENTS = [
  { seq: 1, type: 'user', turnId: 'r1', ts: '2026-11-14T02:30:00.000Z', payload: { text: 'Check whether a newer Claude Code CLI than the one pinned in the repo is out. If one is, read its changelog, note anything that affects the runner, and tell me.' } },
  tu(2, 'a', 'Bash', { command: 'npm view @anthropic-ai/claude-code version', description: 'Read the latest published CLI version' }),
  tr(3, 'a', '2.1.310'),
  tu(4, 'b', 'Grep', { pattern: 'CLAUDE_CODE_VERSION', path: 'src/runner-go' }),
  tr(5, 'b', 'src/runner-go/engines/claude.go:14:const CLAUDE_CODE_VERSION = "2.1.309"'),
  tu(6, 'c', 'WebFetch', { url: 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md', prompt: 'What changed in 2.1.310?' }),
  tr(7, 'c', '2.1.310: stream-json now reports cache reads per turn; fixes a resume crash on Linux.'),
  { seq: 8, type: 'assistant', turnId: 'r1', ts: T, payload: { text: '**2.1.310 is out** (the repo pins 2.1.309).\n\n- `stream-json` now reports cache reads on every turn: the runner\'s usage parser already reads that field, so nothing breaks.\n- A resume crash on Linux is fixed.\n\nNothing to change in the runner. You were notified.' } },
  { seq: 9, type: 'turn_end', turnId: 'r1', ts: T, payload: {} },
];

// 1. The session page draws the run's transcript; keep its HTML.
const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const p1 = await ctx1.newPage();
await fx.installFixtures(p1, { theme: 'light' });
await p1.route('**/api/sessions/*/events/page*', (r) => r.fulfill({ json: { events: EVENTS, hasMore: false } }));
await p1.goto('http://127.0.0.1:5794' + SF.SESSION_PATH);
await p1.waitForSelector('.chat-user-wrap', { timeout: 30000 });
await p1.waitForTimeout(800);
const transcript = await p1.evaluate(() => document.querySelector('.chat-user-wrap').parentElement.innerHTML);
await ctx1.close();

// 2. The Scheduled page, the past run clicked.
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, timezoneId: S.SCHEDULE_TZ });
const page = await ctx.newPage();
await fx.installFixtures(page, { theme: 'light' });
await freeze(page, Date.parse(S.SCHEDULE_NOW));
await page.route('**/api/**', async (route) => {
  const u = new URL(route.request().url());
  if (route.request().method() !== 'GET') return route.fallback();
  if (u.pathname === '/api/schedules') return route.fulfill({ json: S.listAnswer() });
  if (u.pathname === '/api/schedules/drafts') return route.fulfill({ json: { drafts: [] } });
  return route.fallback();
});
await page.goto('http://127.0.0.1:5794/scheduled');
await page.waitForSelector('.sched-group[data-group="TODAY"] .sched-row', { timeout: 30000 });
await page.waitForFunction(() => !document.getElementById('boot'));
await page.locator('.sched-group[data-group="TODAY"] .sched-row.is-past', { hasText: 'Claude CLI version check' }).click();
await page.waitForSelector('.sched-inspector');
await page.waitForTimeout(600);
await page.evaluate((html) => {
  const aside = document.querySelector('.sched-inspector');
  const tag = document.querySelector('.sched-row.is-selected .sched-tag')?.outerHTML ?? '';
  const circle = document.querySelector('.sched-row.is-selected .sched-row-circle, .sched-row.is-selected [class*="circle"]')?.outerHTML ?? '';
  aside.innerHTML = `
    <div class="mock-run-head">
      <div class="mock-run-title">Claude CLI version check</div>
      <div class="mock-run-meta">Run · Today 10:30 · took 3 min · apiserver · Check only</div>
      <div class="mock-run-state">${tag}<span>2.1.310 is out · you were notified</span></div>
      <div class="mock-run-doors">
        <button class="mock-btn">Open session ↗</button>
        <button class="mock-btn">Schedule details</button>
      </div>
    </div>
    <div class="mock-run-label">SESSION</div>
    <div class="mock-run-transcript" id="mrt">${html}</div>`;
  const st = document.createElement('style');
  st.textContent = `
    .mock-run-head{padding:4px 2px 14px;border-bottom:1px solid var(--border,#e5e7eb)}
    .mock-run-title{font-size:20px;font-weight:700;color:var(--text,#111)}
    .mock-run-meta{margin-top:4px;font-size:13px;color:var(--text-muted,#6b7280)}
    .mock-run-state{margin-top:12px;display:flex;gap:8px;align-items:center;font-size:14px}
    .mock-run-doors{margin-top:14px;display:flex;gap:8px}
    .mock-btn{font:inherit;font-size:14px;padding:5px 14px;border-radius:8px;border:1px solid var(--border,#d1d5db);background:var(--bg,#fff);color:var(--text,#111)}
    .mock-run-label{margin:16px 2px 6px;font-size:12px;font-weight:600;letter-spacing:.04em;color:var(--text-muted,#6b7280)}
    .mock-run-transcript{overflow:visible!important;height:auto!important;max-width:none!important;padding:0!important;margin:0!important}
    .mock-run-transcript > *{max-width:none!important}`;
  document.head.appendChild(st);
}, transcript);
await page.waitForTimeout(400);
await page.screenshot({ path: OUT, animations: 'disabled' });
await browser.close(); srv.close();
