import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiSpaceHealth } from '@orbit/shared';
import { WikiPage } from '../pages/WikiPage';

// The app Tooltip draws its words only while open: this file reads them off the trigger, as `data-tip`.
vi.mock('./ui/Tooltip', async () => {
  const { cloneElement } = await import('react');
  return {
    CONTROL_TOOLTIP_DELAY_MS: 100,
    TEXT_TOOLTIP_DELAY_MS: 600,
    Tooltip: ({ children, content }: { children: import('react').ReactElement; content?: import('react').ReactNode }) =>
      cloneElement(children, (content ? { 'data-tip': content } : {}) as object),
  };
});

vi.hoisted(() => {
  const noop = (): void => undefined;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: noop, removeItem: noop });
});

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: () => new Promise(() => undefined),
}));

/**
 * The status line as the Wiki draws it — under Activity's title since the home became its content (design
 * §12.3.2) — for every case of `src/shared/src/wiki-health.fixture.json`:
 * the whole line in the fixture's words (the phone's line — the desktop's adds the review count, which
 * the phone hides), coloured the look's way, and its two links going where the mocks say. OrbitKit's
 * `WikiHealthCopyParityTests` holds iOS to the same `line`.
 */

interface Fixture {
  now: string;
  space: { id: string; slug: string; title: string; rootCommitSha: string; pendingOps: number };
  cases: Array<{ name: string; health: WikiSpaceHealth; text: string; line: string }>;
}

function fixture(): Fixture {
  const candidates = [
    resolve(process.cwd(), '../shared/src/wiki-health.fixture.json'),
    resolve(process.cwd(), 'src/shared/src/wiki-health.fixture.json'),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`wiki-health.fixture.json not found from ${process.cwd()}`);
  return JSON.parse(readFileSync(path, 'utf8')) as Fixture;
}

const shared = fixture();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(shared.now));
});

afterEach(() => {
  vi.useRealTimers();
});

/** Activity with the fixture's space and a health read, as the page's own route tree draws it. */
function paint(health: WikiSpaceHealth | undefined): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { space } = shared;
  client.setQueryData(['wiki', 'spaces'], [space]);
  client.setQueryData(['wiki', 'space', space.id], { ...space, repoUrlNorm: null, settings: {}, bindings: [], topics: [] });
  if (health) client.setQueryData(['wiki', 'space', space.id, 'health'], health);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/wiki/${space.slug}/activity`]}>
        <Routes>
          <Route path="/wiki/:space/activity" element={<WikiPage route="activity" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The status row's markup. */
function statusRow(html: string): string {
  const start = html.indexOf('<div class="project-integration wk-status-row">');
  expect(start, 'the page draws its status row').toBeGreaterThan(-1);
  const end = html.indexOf('</div></div>', start);
  return html.slice(start, end);
}

/** The row without Run now, which stands after the line at the row's end and is no part of its words. */
function statusLine(row: string): string {
  return row.replace(/<[a-z]+[^>]*wk-status-run[\s\S]*$/u, '');
}

/** A row's words as a reader sees them, with the review count the phone hides left out. */
function phoneText(row: string): string {
  return row
    .replace(/<span class="wk-status-review">[\s\S]*?to review<\/span><\/span>/u, '')
    // The wide line's copy of the maintenance part, which a phone does not show (`.wk-maint-wide`).
    .replace(/<span class="wk-maint-wide">[\s\S]*?(?=<span class="wk-maint-narrow">)/u, '')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** A row's words on a wide screen: the review count kept, the phone's copy of the maintenance part left out. */
function wideText(row: string): string {
  return row
    .replace(/<span class="wk-maint-narrow">[\s\S]*$/u, '')
    .replace(/<[^>]+>/gu, ' ')
    .replaceAll('&#x27;', "'")
    .replace(/\s+/gu, ' ')
    .trim();
}

describe('Activity’s status line', () => {
  for (const one of shared.cases) {
    it(`says the fixture’s line: ${one.name}`, () => {
      const whole = statusRow(paint(one.health));
      const row = statusLine(whole);
      // Run now ends the row while maintenance is on, and only then.
      expect(whole.includes('>Run now<')).toBe(one.health.maintenance.enabled);
      // The dot is drawn, not written: each `● ` of the line is the coloured dot before the look's words, or before
      // the server's reason (P9).
      expect(phoneText(row)).toBe(one.line.replaceAll('● ', ''));
      // The desktop's line: the review count after the entries, then the whole sentences.
      expect(row).toContain(`<b>${shared.space.pendingOps}</b> to review`);
      expect(wideText(row).endsWith(one.text.replaceAll('● ', ''))).toBe(true);
    });
  }

  it('colours a run that waits amber and one that broke red, with the dot before it', () => {
    const behind = shared.cases.find((one) => one.health.maintenance.look === 'behind')!;
    const failing = shared.cases.find((one) => one.health.maintenance.look === 'failing')!;
    const amber = statusRow(paint(behind.health));
    expect(amber).toContain('<span class="wk-maint wk-maint--warn"><span class="wk-maint-dot" aria-hidden="true"></span><b>Maintenance behind</b></span>');
    const red = statusRow(paint(failing.health));
    expect(red).toMatch(/<span class="wk-maint wk-maint--error"><span class="wk-maint-dot" aria-hidden="true"><\/span><b>Maintenance failed( \d+ times)?<\/b><\/span>/u);
    const ok = statusRow(paint(shared.cases.find((one) => /^Maintained /u.test(one.text))!.health));
    expect(ok).toContain('<span class="wk-maint-ok">✓</span>');
    const running = statusRow(paint(shared.cases.find((one) => one.health.maintenance.look === 'running')!.health));
    expect(running).toContain('<span class="wk-maint-spin" aria-hidden="true"></span>');
  });

  it('leads Set up to the space’s Wiki settings and View run to the session of the run that failed', () => {
    const off = statusRow(paint(shared.cases.find((one) => one.health.maintenance.look === 'off')!.health));
    expect(off).toMatch(new RegExp(`<a class="wk-maint-link" href="/settings/wikis/${shared.space.slug}"[^>]*>Set up</a>`, 'u'));
    const failing = shared.cases.find((one) => one.health.maintenance.lastRun?.sessionId && one.health.maintenance.look === 'failing')!;
    const row = statusRow(paint(failing.health));
    expect(row).toMatch(new RegExp(`<a class="wk-maint-link" href="/sessions/${failing.health.maintenance.lastRun!.sessionId}"[^>]*>View run</a>`, 'u'));
  });

  it('says the server\'s reason with its own dot, amber while it comes back by itself and red when somebody has to act', () => {
    const reasons = shared.cases.filter((one) => one.health.executor?.serverExecutes && /System model|worker|runner/u.test(one.text));
    expect(reasons.length).toBeGreaterThanOrEqual(6);
    const unreachable = statusRow(paint(shared.cases.find((one) => one.text.includes('System model unreachable'))!.health));
    expect(unreachable).toContain('<span class="wk-maint wk-maint--warn"><span class="wk-maint-dot" aria-hidden="true"></span><b>System model unreachable</b></span>');
    const refused = statusRow(paint(shared.cases.find((one) => one.text.includes('System model refused the key'))!.health));
    expect(refused).toContain('<span class="wk-maint wk-maint--error"><span class="wk-maint-dot" aria-hidden="true"></span><b>System model refused the key</b></span>');
    // A read that does not say the server executes the account's wiki says no server reason, whatever the runner is doing.
    const offline = shared.cases.find((one) => one.health.repo?.look === 'runner_offline' && one.health.maintenance.enabled)!;
    expect(statusRow(paint({ ...offline.health, executor: undefined }))).not.toMatch(/System model|runner to come online|Upgrade the runner/u);
  });

  it('leads View run of a run the server\'s job made to its row on Activity, which has no session to open', () => {
    const failing = shared.cases.find((one) => one.health.maintenance.lastRun?.jobId && one.health.maintenance.look === 'failing')!;
    const row = statusRow(paint(failing.health));
    expect(row).toMatch(new RegExp(`<a class="wk-maint-link" href="/wiki/${shared.space.slug}/activity\\?run=${failing.health.maintenance.lastRun!.jobId}"[^>]*>View run</a>`, 'u'));
    expect(row).not.toContain('/sessions/');
  });

  it('draws the repository’s part: the folder grey with its hint, a reason with its dot, Fix in Settings to Settings', () => {
    const folder = statusRow(paint(shared.cases.find((one) => one.health.repo?.tier === 'folder')!.health));
    expect(folder).toMatch(new RegExp(`<a class="wk-maint-link wk-maint-link--muted" data-tip="Commit anchors are not checked: ~/work/app is not a git checkout\\." href="/settings/wikis/${shared.space.slug}"[^>]*>Reading the folder, not git</a>`, 'u'));
    const wrong = statusRow(paint(shared.cases.find((one) => one.health.repo?.tier === 'wrong_repository')!.health));
    expect(wrong).toContain('<span class="wk-maint wk-maint--error"><span class="wk-maint-dot" aria-hidden="true"></span><b>~/work/app is a clone of github.com/x/y, not this wiki&#x27;s repository</b></span>');
    expect(wrong).toMatch(new RegExp(`<a class="wk-maint-link" href="/settings/wikis/${shared.space.slug}"[^>]*>Fix in Settings</a>`, 'u'));
    expect(wrong).toContain('<span class="wk-maint-narrow">');
    const git = statusRow(paint(shared.cases.find((one) => one.health.repo?.tier === 'git')!.health));
    expect(git).not.toContain('wk-maint-narrow');
  });

  it('counts every active entry the health read says, and says nothing of maintenance before it is in', () => {
    const one = shared.cases[0]!;
    expect(statusRow(paint(one.health))).toContain('<b>11,689</b> entries');
    const before = statusRow(paint(undefined));
    expect(before).not.toContain('wk-maint');
    expect(before).toContain('Anchors verified at 1588c3b');
  });
});
