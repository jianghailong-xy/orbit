import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { WIKI_EXECUTOR_READ, type WikiDocsDirectory, type WikiPlanJob, type WikiPlanProposal, type WikiPlanState, type WikiPlanVersion } from '@orbit/shared';
import { ThemeProvider } from '../lib/theme';
import type { WikiChangeset, WikiEntry, WikiSpaceRow, WikiSpaceWithUsage, WikiTimeline } from '../lib/wiki';
import { wikiSeenKey } from '../lib/wiki';
import { wikiPlanPending } from '../lib/wikiPlan';
import { wikiWaiting, wikiWaitingIn } from '../lib/wikiSpace';
import { WikiPage } from '../pages/WikiPage';
import { TasksSidePanel } from './TasksSidePanel';

// The sidebar and the page read the browser as they render — the theme's media query, the sidebar's
// width, the "last looked" stamp — so the browser is stubbed before the imports are evaluated.
const browser = vi.hoisted(() => {
  const noop = (): void => undefined;
  const local = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => void local.set(key, value),
    removeItem: (key: string) => void local.delete(key),
  });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: noop, removeItem: noop });
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    addEventListener: noop,
    removeEventListener: noop,
    location: { host: 'localhost', origin: 'http://localhost', pathname: '/' },
  });
  return { local };
});

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: () => new Promise(() => undefined),
}));

/**
 * Activity (design §12.3.2–§12.3.3, mocks 31 ② ⑤ and 33 ④), over two spaces whose plans both wait on
 * the owner: orbit has a proposal and a plan draft to confirm, wikova two proposals and two plan
 * changes, wikids nothing.
 *
 * WHAT IT HOLDS: the home's blocks in the home's order — the status row, Review's banner or card, the
 * plan's, Recent decisions (read by kind, never out of the newest 200), Recently changed with what is new
 * since the reader last looked, Agents used the wiki.
 *
 * AND ONE NUMBER IN FOUR PLACES: the sidebar's Wiki row, the head's Activity badge and the sum of
 * Activity's amber banners are every space's proposals and plan things waiting; Activity's first banner
 * and Review's head are the proposals alone, the other spaces' share said on the banner's line.
 */

function planFixture(): { versions: { v1: WikiPlanVersion; v2: WikiPlanVersion }; proposals: WikiPlanProposal[]; jobs: Record<string, WikiPlanJob> } {
  const candidates = [
    resolve(process.cwd(), '../shared/src/wiki-docs.fixture.json'),
    resolve(process.cwd(), 'src/shared/src/wiki-docs.fixture.json'),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`wiki-docs.fixture.json not found from ${process.cwd()}`);
  return JSON.parse(readFileSync(path, 'utf8')).plan;
}

const PLAN = planFixture();

/** The server-execution fixture (P9): the Plan card's line while the server executes this account's wiki. */
function serverFixture(): { plan: { note: string } } {
  const candidates = [
    resolve(process.cwd(), '../shared/src/wiki-server-execution.fixture.json'),
    resolve(process.cwd(), 'src/shared/src/wiki-server-execution.fixture.json'),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`wiki-server-execution.fixture.json not found from ${process.cwd()}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

const SERVER = serverFixture();
const ORBIT = '0196e100-0000-7000-8000-000000000001';
const WIKOVA = '0196e100-0000-7000-8000-000000000002';
const WIKIDS = '0196e100-0000-7000-8000-000000000003';
const HOUR = 3_600_000;
const NOW = Date.now();
/** The reader last looked at orbit five hours ago: the run three hours ago is new, the change a day ago is not. */
const SEEN = NOW - 5 * HOUR;

/** orbit's plan waits on a draft to confirm; wikova's on its two changes — what each space's planWaiting says. */
const ORBIT_PLAN: WikiPlanState = { spaceId: ORBIT, confirmed: PLAN.versions.v1, draft: PLAN.versions.v2, proposals: [], job: PLAN.jobs.revised };
const WIKOVA_PLAN: WikiPlanState = { spaceId: WIKOVA, confirmed: PLAN.versions.v1, draft: null, proposals: PLAN.proposals, job: PLAN.jobs.built };

function row(id: string, repo: string, pendingOps: number, planWaiting: number, written: number): WikiSpaceRow {
  const slug = repo.split('/').pop()!;
  return {
    id,
    slug,
    title: `github-com-jianghailong-xy-${slug}`,
    repoUrlNorm: repo,
    rootCommitSha: 'b'.repeat(40),
    settings: { push: true, autoAcceptReinforce: true },
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    pendingOps,
    planWaiting,
    workspaceIds: [],
    docs: { written, total: 35 },
  };
}

const SPACES: WikiSpaceRow[] = [
  row(ORBIT, 'github.com/jianghailong-xy/orbit', 1, 1, 5),
  row(WIKOVA, 'github.com/jianghailong-xy/wikova', 2, 2, 12),
  row(WIKIDS, 'github.com/jianghailong-xy/wikids', 0, 0, 0),
];

const DECISION = {
  id: '0196e100-0000-7000-8000-0000000000d1',
  spaceId: ORBIT,
  kind: 'decision',
  status: 'active',
  trust: 'owner',
  currentRevision: 1,
  title: 'Remove wiki auto-push rather than reshape it',
  summary: 'The whole auto-attach feature is gone.',
  fields: {},
  topics: ['wiki'],
  aliases: [],
  anchors: [],
  anchorState: 'unchecked',
  anchorCheckedRef: null,
  anchorCheckedAt: null,
  tainted: false,
  challenged: false,
  unsupported: false,
  pinned: false,
  supersedesId: null,
  supersededById: null,
  validFrom: '2026-10-06T00:00:00.000Z',
  validTo: null,
  recordedAt: '2026-10-06T00:00:00.000Z',
  retiredAt: null,
} as unknown as WikiEntry;

const TIMELINE: WikiTimeline = {
  items: [
    {
      opId: 'op-run',
      op: 'add',
      decision: 'accepted',
      origin: 'maintenance',
      at: new Date(NOW - 3 * HOUR).toISOString(),
      entryId: null,
      title: 'ScheduleWakeup is lost on engine recycle',
      kind: 'pitfall',
      status: 'active',
      trust: 'auto',
      supersededById: null,
      supersededByTitle: null,
      reason: null,
      appliedByMode: 'automatic',
      changesetId: '0196e100-0000-7000-8000-0000000000c1',
      changesetAppliedByMode: 'automatic',
    },
    {
      opId: 'op-old',
      op: 'add',
      decision: 'accepted',
      origin: 'agent',
      at: new Date(NOW - 24 * HOUR).toISOString(),
      entryId: null,
      title: 'Cut a release with release.sh from the main checkout',
      kind: 'recipe',
      status: 'active',
      trust: 'confirmed',
      supersededById: null,
      supersededByTitle: null,
      reason: null,
    },
  ],
};

let serial = 0;
/** A changeset of one session, its ops all waiting for the owner. */
function changeset(spaceId: string, titles: string[]): WikiChangeset {
  serial += 1;
  return {
    id: `cs-${serial}`,
    spaceId,
    origin: 'agent',
    sessionId: `0196e100-0000-7000-8000-0000000005${String(serial).padStart(2, '0')}`,
    toolCallId: null,
    rationale: 'a session',
    status: 'pending',
    createdAt: new Date(NOW - 2 * HOUR).toISOString(),
    decidedAt: null,
    expiresAt: null,
    ops: titles.map((title, index) => ({
      id: `op-${serial}-${index}`,
      changesetId: `cs-${serial}`,
      seq: index,
      op: 'add',
      entryId: null,
      baseRevision: null,
      payload: { entry: { kind: 'pitfall', title } },
      similar: [],
      tainted: false,
      decision: 'pending',
      decisionReason: null,
      decisionNote: null,
      resultEntryId: null,
      resultRevision: null,
      decidedAt: null,
    })),
  } as unknown as WikiChangeset;
}

const ORBIT_REVIEW = [changeset(ORBIT, ['Secret redaction lets ENV_VAR=value secrets through'])];
const WIKOVA_REVIEW = [changeset(WIKOVA, ['A wikova pitfall', 'A wikova recipe'])];

function client(spaces: WikiSpaceRow[] = SPACES): QueryClient {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cache.setQueryData(['wiki', 'spaces'], spaces);
  cache.setQueryData(['wiki', 'space', ORBIT], { ...spaces[0], usage: { days: 7, sessionsPushed: 692, searches: 0, gets: 0, entries: [{ entryId: '0196e100-0000-7000-8000-0000000000e1', title: 'ScheduleWakeup is lost on engine recycle', total: 1753, pushed: 1753, searched: 0, fetched: 0 }] } } satisfies WikiSpaceWithUsage);
  // The newest 200 entries of every kind hold no decision: Recent decisions has to read its own kind.
  cache.setQueryData(['wiki', 'space', ORBIT, 'entries'], []);
  cache.setQueryData(['wiki', 'space', ORBIT, 'entries', 'decision', 4], [DECISION]);
  cache.setQueryData(['wiki', 'space', ORBIT, 'timeline'], TIMELINE);
  cache.setQueryData(['wiki', 'space', ORBIT, 'plan'], ORBIT_PLAN);
  cache.setQueryData(['wiki', 'space', WIKOVA, 'plan'], WIKOVA_PLAN);
  cache.setQueryData(['wiki', 'review', ORBIT], ORBIT_REVIEW);
  cache.setQueryData(['wiki', 'review', WIKOVA], WIKOVA_REVIEW);
  // The sidebar's own reads.
  cache.setQueryData(['user', 'me'], { id: 'user', email: 'a@b.c', name: 'wikova', createdAt: '', role: 'MEMBER' });
  cache.setQueryData(['workspaces'], []);
  cache.setQueryData(['runners'], []);
  cache.setQueryData(['session-counts'], []);
  cache.setQueryData(['tasklists'], []);
  return cache;
}

function wiki(path: string, cache: QueryClient = client()): string {
  browser.local.set(wikiSeenKey('orbit', 'home'), String(SEEN));
  return renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/wiki/:space" element={<WikiPage route="home" />} />
          <Route path="/wiki/:space/review" element={<WikiPage route="review" />} />
          <Route path="/wiki/:space/activity" element={<WikiPage route="activity" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function sidebar(cache: QueryClient = client()): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <ThemeProvider>
        <MemoryRouter initialEntries={['/wiki/orbit/activity']}>
          <TasksSidePanel />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

/** Every amber banner's part of the number: `data-waiting` on the banner. Blue ones carry none. */
function amberBanners(html: string): Array<{ text: string; waiting: number }> {
  return [...html.matchAll(/<a [^>]*class="wk-banner[^"]*"[^>]*data-waiting="(\d+)"[^>]*>[\s\S]*?<span class="t">([^<]*)<\/span>/g)].map(
    (match) => ({ waiting: Number(match[1]), text: match[2] }),
  );
}

const at = (html: string, needle: string): number => {
  const index = html.indexOf(needle);
  expect(index, needle).toBeGreaterThan(-1);
  return index;
};

describe('Activity', () => {
  it('draws the home’s blocks in the home’s order, under Review’s head', () => {
    const html = wiki('/wiki/orbit/activity');
    const order = [
      'class="wk-crumb wk-crumb--back"',
      '<h1 class="page-title">Activity</h1>',
      '<span class="wk-space-tag">orbit</span>',
      'class="project-integration wk-status-row"',
      '>1 proposal to review<',
      '>Plan draft ready to confirm<',
      'wk-review-card',
      'wk-plan-card',
      '>Recent decisions<',
      '>Recently changed<',
      '>Agents used the wiki<',
    ].map((needle) => at(html, needle));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Another space's plan changes do not appear on orbit's Activity page.
    expect(html).not.toContain('in wikova');
    // The status row moved under the title: the frame draws none of its own here.
    expect(html.match(/class="project-integration wk-status-row"/g)).toHaveLength(1);
    // `← Wiki` goes back to the space's home; the page is its own, not a reading page.
    expect(html).toContain('href="/wiki/orbit"');
    expect(html).toContain('class="wk-page wk-page--activity wk-page--railed"');
    // The directory stands beside it with its own Activity row lit, and no other (board docs/mocks/wiki-rail ③).
    expect(html).toContain('class="wk-dir-col autohide-scrollbar"');
    expect(html.match(/class="wk-toc-item[^"]* active"[^>]*>(?:(?!<\/a>).)*/g)?.map((row) => row.includes('>Activity<'))).toEqual([true]);
    // Principles are content: they stay on the home.
    expect(html).not.toContain('>Principles<');
  });

  it('draws the server’s runs after Review and Plan while the server runs the wiki, and no card before the read says so (mock 35 ④)', () => {
    const cache = client();
    const maintenance = {
      look: 'off', enabled: false, lastOkAt: null, lastRunAt: null, consecutiveFailures: 0, backlog: 0, oldestPendingAt: null,
      lagSeconds: 0, dailyLimitReached: false, held: null, running: null, lastRun: null, lastFailure: null,
    };
    cache.setQueryData(['wiki', 'space', ORBIT, 'health'], {
      spaceId: ORBIT, entries: 3, maintenance,
      executor: WIKI_EXECUTOR_READ,
      systemModel: { state: 'up', model: 'qwen3.8-27b-fp8', since: null, checkedAt: null, workerSeenAt: null },
    });
    cache.setQueryData(['wiki', 'space', ORBIT, 'jobs'], {
      spaceId: ORBIT,
      jobs: [{
        id: 'job-1', kind: 'verify', state: 'succeeded', waitingFor: null, priority: 1, attempts: 0, createdAt: new Date(NOW - HOUR).toISOString(),
        updatedAt: new Date(NOW - HOUR).toISOString(), startedAt: new Date(NOW - HOUR).toISOString(), endedAt: new Date(NOW - HOUR + 48_000).toISOString(),
        nextAttemptAt: null, failureKind: null, error: null, ahead: null, progress: null,
        calls: { total: 4, queued: 0, running: 0, succeeded: 4, failed: 0, cancelled: 0, inputTokens: 5000, outputTokens: 1120 }, nextCall: null, requests: [],
      }],
    });
    const html = wiki('/wiki/orbit/activity', cache);
    const order = ['wk-review-card', 'wk-plan-card', 'wk-jobs-card', '>Runs<', '>Verification<', '>Recent decisions<', '>Recently changed<']
      .map((needle) => at(html, needle));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain('<b>Done</b> · 4 calls · 6,120 tokens · took 48s');
    // No health read yet: no card at all.
    expect(wiki('/wiki/orbit/activity')).not.toContain('wk-jobs-card');
  });

  it('names the System model under Draft plan, whatever provider the space named before server execution (mock 35’s Plan card)', () => {
    const spaces = [row(ORBIT, 'github.com/jianghailong-xy/orbit', 0, 0, 0)];
    spaces[0].settings = { ...spaces[0].settings, maintenance: { provider: 'local-vllm', workspaceId: null } };
    const cache = client(spaces);
    cache.setQueryData(['wiki', 'space', ORBIT, 'plan'], { spaceId: ORBIT, confirmed: null, draft: null, proposals: [], job: null } satisfies WikiPlanState);
    const note = (html: string): string => card(html, 'wk-plan-card').match(/<span class="hint">([^<]*)<\/span>/)![1];
    // The shared fixture's line, before the health read answers and after.
    expect(note(wiki('/wiki/orbit/activity', cache))).toBe(SERVER.plan.note);
    cache.setQueryData(['wiki', 'space', ORBIT, 'health'], {
      spaceId: ORBIT, entries: 0,
      maintenance: {
        look: 'off', enabled: false, lastOkAt: null, lastRunAt: null, consecutiveFailures: 0, backlog: 0, oldestPendingAt: null,
        lagSeconds: 0, dailyLimitReached: false, held: null, running: null, lastRun: null, lastFailure: null,
      },
      executor: WIKI_EXECUTOR_READ,
    });
    expect(note(wiki('/wiki/orbit/activity', cache))).toBe(SERVER.plan.note);
  });

  it('stands under the home’s head on a desktop: the title, the line saying what the space holds, the search (mock 33 ④)', () => {
    const cache = client();
    cache.setQueryData(['wiki', 'space', ORBIT, 'docs'], {
      spaceId: ORBIT,
      plan: { version: 13, confirmedAt: '2026-10-06T00:00:00.000Z' },
      docs: { total: 35, written: 5 },
      categories: [],
    } satisfies WikiDocsDirectory);
    const html = wiki('/wiki/orbit/activity', cache);
    const order = ['<h1 class="page-title wk-name-title">', '<div class="wk-home-state">35 documents · 5 written</div>', 'class="wk-search"', 'class="wk-crumb wk-crumb--back"'].map(
      (needle) => at(html, needle),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('reads Recent decisions by kind, not out of the newest 200 entries', () => {
    const html = wiki('/wiki/orbit/activity');
    expect(html).toContain('Remove wiki auto-push rather than reshape it');
    expect(html).toContain('All decisions ›');
  });

  it('marks what changed since the reader last looked, and says how many', () => {
    const html = wiki('/wiki/orbit/activity');
    expect(html).toContain('<span class="wk-new-hint"><span class="wk-new"></span>1 new since you last looked</span>');
    // The run three hours ago: a blue dot. The change a day ago: grey.
    expect(html).toMatch(/<li class="wk-tl-run"><span class="wk-dot confirmed"/);
    expect(html).toMatch(/<li class=""><span class="wk-dot proposed"/);
  });

  it('says nothing of what is new when nothing is', () => {
    browser.local.set(wikiSeenKey('orbit', 'home'), String(NOW));
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client()}>
        <MemoryRouter initialEntries={['/wiki/orbit/activity']}>
          <Routes>
            <Route path="/wiki/:space/activity" element={<WikiPage route="activity" />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(html).not.toContain('new since you last looked');
    expect(html).not.toMatch(/<li class="wk-tl-run"><span class="wk-dot confirmed"/);
  });

  it('says what the agents used: the usage card', () => {
    const html = wiki('/wiki/orbit/activity');
    expect(html).toContain('>692<');
    expect(html).toContain('>1753×<');
    expect(html).toContain('sessions received wiki context');
  });
});

describe('this space’s waiting count on Activity, and all spaces’ on the sidebar', () => {
  it('sidebar counts every space; Activity’s badge, directory row and amber banners count only the space on screen', () => {
    const cache = client();
    const page = wiki('/wiki/orbit/activity', cache);
    const side = sidebar(cache);
    const allWaiting = wikiWaiting(SPACES);
    const orbitWaiting = wikiWaitingIn(SPACES[0]);
    // 1 + 2 proposals, and 1 + 2 things the plans wait on across all spaces; 1 + 1 in orbit alone.
    expect(allWaiting).toBe(6);
    expect(orbitWaiting).toBe(2);
    expect(wikiPlanPending(ORBIT_PLAN, null) + wikiPlanPending(WIKOVA_PLAN, null)).toBe(3);

    expect(side).toMatch(new RegExp(`class="tp-rail-badge needs-you" aria-label="${allWaiting} waiting on you"[^>]*>${allWaiting}</span>`));
    const badge = page.match(/class="orbit-button[^"]*wk-activity-btn[^"]*"[\s\S]*?class="tp-rail-badge needs-you" aria-label="(\d+) waiting on you"[^>]*>(\d+)</);
    expect(badge?.[1]).toBe(String(orbitWaiting));
    expect(badge?.[2]).toBe(String(orbitWaiting));
    // The desktop directory column's Activity row carries this space's count too, not the global total.
    const activityRow = page.match(/<a class="wk-toc-item active"[^>]*href="\/wiki\/orbit\/activity"[^>]*>(?:(?!<\/a>).)*<\/a>/)?.[0] ?? '';
    expect(activityRow.match(/class="tp-count needs-you"[^>]*>(\d+)<\/span>/)?.[1]).toBe(String(orbitWaiting));

    const banners = amberBanners(page);
    expect(banners.map((banner) => banner.text)).toEqual([
      '1 proposal to review',
      'Plan draft ready to confirm',
    ]);
    expect(banners.reduce((sum, banner) => sum + banner.waiting, 0)).toBe(orbitWaiting);
  });

  it('Activity’s first banner = this space’s Review head = this space’s proposals, and it opens this space’s Review', () => {
    const page = wiki('/wiki/orbit/activity');
    const first = amberBanners(page)[0];
    expect(first).toEqual({ waiting: 1, text: '1 proposal to review' });
    expect(page).toMatch(/<a class="wk-banner" data-waiting="1" href="\/wiki\/orbit\/review"/);

    expect(wiki('/wiki/orbit/review')).toContain('<div class="rv-sub">1 proposal from 1 session · oldest');
    expect(wiki('/wiki/wikova/review')).toContain('<div class="rv-sub">2 proposals from 1 session · oldest');
  });

  it('draws no first banner when the proposals are all another space’s, and hides the Activity badge when nothing waits here', () => {
    const spaces = [row(ORBIT, 'github.com/jianghailong-xy/orbit', 0, 1, 5), row(WIKOVA, 'github.com/jianghailong-xy/wikova', 2, 2, 12)];
    const page = wiki('/wiki/orbit/activity', client(spaces));
    expect(amberBanners(page).map((banner) => banner.text)).toEqual(['Plan draft ready to confirm']);

    const quietHere = [row(ORBIT, 'github.com/jianghailong-xy/orbit', 0, 0, 5), row(WIKOVA, 'github.com/jianghailong-xy/wikova', 2, 2, 12)];
    const quietCache = client(quietHere);
    quietCache.setQueryData(['wiki', 'space', ORBIT, 'plan'], { ...ORBIT_PLAN, draft: null });
    quietCache.setQueryData(['wiki', 'review', ORBIT], []);
    const quietPage = wiki('/wiki/orbit/activity', quietCache);
    expect(amberBanners(quietPage)).toEqual([]);
    expect(quietPage).not.toContain('tp-rail-badge');
    const quietRow = quietPage.match(/<a class="wk-toc-item active"[^>]*href="\/wiki\/orbit\/activity"[^>]*>(?:(?!<\/a>).)*<\/a>/)?.[0] ?? '';
    expect(quietRow).not.toContain('tp-count');
    // The app sidebar still counts wikova's waiting items across all spaces.
    expect(sidebar(quietCache)).toMatch(/class="tp-rail-badge needs-you" aria-label="4 waiting on you"[^>]*>4<\/span>/);
  });

  it('says only the count when every proposal is the current space’s', () => {
    const spaces = [row(ORBIT, 'github.com/jianghailong-xy/orbit', 1, 1, 5), row(WIKOVA, 'github.com/jianghailong-xy/wikova', 0, 0, 12)];
    const page = wiki('/wiki/orbit/activity', client(spaces));
    expect(amberBanners(page).map((banner) => banner.text)).toEqual(['1 proposal to review', 'Plan draft ready to confirm']);
  });

  it('draws no banner, and no badge, when nothing waits anywhere', () => {
    const spaces = [row(ORBIT, 'github.com/jianghailong-xy/orbit', 0, 0, 5), row(WIKOVA, 'github.com/jianghailong-xy/wikova', 0, 0, 12)];
    const cache = client(spaces);
    cache.setQueryData(['wiki', 'space', ORBIT, 'plan'], { ...ORBIT_PLAN, draft: null });
    cache.setQueryData(['wiki', 'space', WIKOVA, 'plan'], { ...WIKOVA_PLAN, proposals: [] });
    cache.setQueryData(['wiki', 'review', ORBIT], []);
    const page = wiki('/wiki/orbit/activity', cache);
    expect(amberBanners(page)).toEqual([]);
    expect(page).not.toContain('tp-rail-badge');
    expect(sidebar(cache)).not.toContain('waiting on you');
  });
});

/** A card of Activity's, by its class: everything inside its `<section>`. */
function card(html: string, className: string): string {
  const match = html.match(new RegExp(`<section class="project-open-items wk-card ${className}[^"]*">([\\s\\S]*?)</section>`));
  expect(match, className).not.toBeNull();
  return match![1];
}

/** A card's amber count, beside its title. */
const cardCount = (html: string, className: string): number =>
  Number(card(html, className).match(/<span class="tp-count needs-you">(\d+)<\/span>/)?.[1] ?? 0);

/**
 * A desktop draws this space's Review and Plan as cards and hides the phone's banners (mock 33 ④ ⑤).
 * Each space is reviewed in its own Review (owner, 2026-12-17): the Review card is this space's alone,
 * and the other spaces' plan banners stand over the cards. With one space it is mock 33's as it was.
 */
describe('a desktop over two spaces', () => {
  it('counts and lists only this space’s proposals on the Review card', () => {
    const page = wiki('/wiki/orbit/activity');
    const review = card(page, 'wk-review-card');
    expect(cardCount(page, 'wk-review-card')).toBe(1);
    expect(review).toContain('<div class="project-open-items-hint wk-review-sub">1 proposal from 1 session</div>');
    expect(review).toContain('Secret redaction lets ENV_VAR=value secrets through');
    expect(review).not.toContain('A wikova pitfall');
    // Its button is this space's Review, the first banner's door.
    expect(review).toMatch(/<button[^>]*class="orbit-button orbit-button-primary[^"]*"[^>]*><span>Review<\/span><\/button>/);
  });

  it('draws no other space’s plan banners over the cards', () => {
    const page = wiki('/wiki/orbit/activity');
    expect(page).not.toContain('in wikova');
    expect(page).not.toContain('elsewhere');
    // This space's own plan is its card on a desktop: its banner is the phone's alone.
    expect(page).toContain('<a class="wk-banner wk-plan-banner amber" data-waiting="1"');
  });

  it('shows exactly what this space’s Activity badge counts: Review’s count plus this space’s Plan card', () => {
    const page = wiki('/wiki/orbit/activity');
    const shown = cardCount(page, 'wk-review-card') + cardCount(page, 'wk-plan-card');
    expect(shown).toBe(wikiWaitingIn(SPACES[0]));
  });

  it('with nothing to review here, says so calmly though another space waits', () => {
    const spaces = [row(ORBIT, 'github.com/jianghailong-xy/orbit', 0, 1, 5), row(WIKOVA, 'github.com/jianghailong-xy/wikova', 2, 2, 12)];
    const cache = client(spaces);
    cache.setQueryData(['wiki', 'review', ORBIT], []);
    const page = wiki('/wiki/orbit/activity', cache);
    const review = card(page, 'wk-review-card');
    expect(cardCount(page, 'wk-review-card')).toBe(0);
    expect(page).not.toContain('wk-review-card has-waiting');
    expect(page).toContain('wk-plan-card look-draftReady has-waiting');
    expect(review).toContain('<span class="tp-count">0</span>');
    expect(review).not.toContain('wk-rv-row');
    expect(review).not.toContain('in wikova');
    expect(review).toContain('Nothing is waiting for you.');
  });

  it('with one space, is mock 33’s: this space’s count, no share, no banner over the cards', () => {
    const spaces = [row(ORBIT, 'github.com/jianghailong-xy/orbit', 1, 1, 5)];
    const page = wiki('/wiki/orbit/activity', client(spaces));
    expect(cardCount(page, 'wk-review-card')).toBe(1);
    expect(card(page, 'wk-review-card')).toContain('<div class="project-open-items-hint wk-review-sub">1 proposal from 1 session</div>');
    expect(page).not.toMatch(/wk-plan-banner [a-z]+ elsewhere/);
  });

  it('names the cards the desktop grid places, Agents used the wiki right after Recently changed', () => {
    const page = wiki('/wiki/orbit/activity');
    const cards = page.slice(at(page, 'class="wk-act-cards"'));
    expect([...cards.matchAll(/<section class="project-open-items wk-card ?([^"]*)">/g)].map((match) => match[1].split(' ')[0])).toEqual([
      'wk-review-card',
      'wk-plan-card',
      'wk-decisions-card',
      'wk-changed-card',
      'wk-usage-card',
    ]);
    expect(card(page, 'wk-changed-card')).toContain('>Recently changed<');
    expect(cards).toMatch(/<\/section><section class="project-open-items wk-card wk-usage-card"><div class="project-open-items-head"><span class="project-open-items-title">Agents used the wiki</);
  });
});

describe('the head’s Activity button', () => {
  it('comes after Contents and before Settings, with the badge, and is pressed on Activity', () => {
    const home = wiki('/wiki/orbit');
    const order = ['wk-contents-btn', 'wk-activity-btn', 'aria-label="Settings"'].map((needle) => at(home, needle));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(home).toMatch(/<button(?=[^>]*aria-label="Activity")(?=[^>]*aria-describedby="[^"]+")[^>]*class="[^"]*wk-activity-btn">/);
    const activity = wiki('/wiki/orbit/activity');
    expect(activity).toMatch(/<button(?=[^>]*aria-label="Activity")(?=[^>]*aria-current="page")(?=[^>]*aria-describedby="[^"]+")[^>]*class="[^"]*wk-activity-btn on">/);
  });
});
