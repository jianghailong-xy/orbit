import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import {
  MutationObserver,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { TaskIntegrationView } from '@orbit/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../api';
import { SITUATIONS } from '../lib/sessionPhaseFields.fixture';
import { newRunRequestToken } from '../lib/runRequestToken';
import { encodeId } from '../lib/idCodec';
import { TASK_RUN_HELD_TITLE, TASK_RUN_PIN_TITLE } from '../lib/taskRunHandoff';
import type { TaskRunConflictToast } from './TaskRunHandoffNotice';
import type { WriteToast } from './TaskScheduleEditor';
import {
  PROJECT_CANCELLED_NOTE,
  TaskDetailPanel,
  elapsedLabel,
  planSentence,
  runNowHint,
  runNowMutationOptions,
} from './TaskDetailPanel';
import { evidenceCheckText, evidenceMeta, evidenceOutcome, TaskEvidenceDetails } from './TaskEvidence';

// A static (effect-free) render never invokes a queryFn, so the cache is seeded instead. Partial,
// because the module also exports the attachment resolver Transcript reads at load time.
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(() => new Promise(() => {})),
}));

// The panel restores its drag-resized width on mount; Node has no localStorage to restore from.
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });

// The panel binds its two schedule-aware pieces to the SERVER's answer rather than the list-row
// summary, which a static render cannot show (a project id reaches no markup) and a mutation
// cannot either. That binding, and where the check card's entry leads, are the source-level
// assertions in this file.
const source = readFileSync(fileURLToPath(new URL('./TaskDetailPanel.tsx', import.meta.url)), 'utf8');

/** A pair of spies in place of the real toast, which needs a router and a portal. */
function toast() {
  return {
    success: vi.fn(),
    error: vi.fn(),
    sessionNotice: vi.fn(),
  } as unknown as WriteToast & TaskRunConflictToast & {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    sessionNotice: ReturnType<typeof vi.fn>;
  };
}

/** A cache holding every view a started run touches, plus one that must be left alone. */
function seededCache() {
  const qc = new QueryClient();
  qc.setQueryData(['task', TASK_ID], { id: TASK_ID, runAt: '2026-09-01T01:00:00.000Z' });
  qc.setQueryData(['tasks', 'page', null], { items: [] });
  qc.setQueryData(['project', PROJECT_ID, 'tasks', 'root'], { items: [] });
  qc.setQueryData(['project', PROJECT_ID, 'tasks', 'children', 'parent62'], { items: [] });
  qc.setQueryData(['project', OTHER_PROJECT_ID, 'tasks', 'root'], { items: [] });
  return qc;
}

const invalidatedIn = (qc: QueryClient) => (key: unknown[]) =>
  qc.getQueryCache().find({ queryKey: key })!.state.isInvalidated;

/** One turn of the microtask/macrotask queue — enough for a settled promise chain to run. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function inTimeZone<T>(tz: string, fn: () => T): T {
  const before = process.env.TZ;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

const SHANGHAI = 'Asia/Shanghai';
// The short public id the panel is handed and puts straight into every path it builds.
const TASK_ID = '3kL9pQr2';
const PROJECT_ID = '7bV4mNc1';
const OTHER_PROJECT_ID = '2wX8dHt5';
/** A run of the task, as the public id the panel links by. */
const LIVE_RUN = '34MOJw69NzKSq2X0exxf9';
const SECOND_RUN = '34MOJw69NzKSq2X0exxf8';

/** A runnable task: assigned, unblocked, nothing in flight. */
function task(over: Record<string, unknown> = {}) {
  return {
    id: TASK_ID,
    title: 'Run the nightly ingest',
    status: 'OPEN',
    assignee: { id: 'w-codex', name: 'Builder' },
    sessions: [],
    comments: [],
    dependsOn: [],
    dependedOnBy: [],
    ...over,
  };
}

function renderPanel(data: Record<string, unknown>, deleting = false, client?: QueryClient): string {
  const qc = client ?? new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnMount: false, retryOnMount: false } },
  });
  qc.setQueryData(['task', TASK_ID], data);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <TaskDetailPanel
          taskId={TASK_ID}
          onOpenTask={() => {}}
          onClose={() => {}}
          onDelete={() => {}}
          deleting={deleting}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('offers a check-only rerun and an editor when a pending task needs help with its check', () => {
  const html = renderPanel(task({
    completionCriterion: 'EXECUTABLE', acceptanceCommand: 'npm test', acceptanceExpectedExitCode: 0,
    sessions: [{ id: LIVE_RUN, status: 'AWAITING_INPUT', createdAt: '2026-12-17T09:00:00.000Z',
      acceptanceRounds: [{ id: 'round', endReason: 'budget', needsAction: true, exitCode: -1,
        expectedExitCode: 0, finishedAt: '2026-12-17T10:00:00.000Z', outputTail: '' }] }],
  }));
  expect(html).toContain('The check could not run');
  expect(html).toContain('Edit check');
  expect(html).toContain('Run check again');
});

describe('the landing of a DONE task, apart from its status (§2.7a)', () => {
  const QUEUED_AT = '2026-10-04T01:00:00.000Z';
  const STARTED_AT = '2026-10-04T01:02:00.000Z';
  const HEARTBEAT_AT = '2026-10-04T01:03:00.000Z';
  const FINISHED_AT = '2026-10-04T01:04:00.000Z';
  type JobState = NonNullable<TaskIntegrationView['landTask']>['state'];

  /** What the server's read model says about a task whose newest landing is in `state`. */
  function integration(state: JobState): TaskIntegrationView {
    const stopped = state === 'CHECK_FAILED' || state === 'CONFLICT';
    return {
      state: state === 'LANDED' ? 'ON_INTEGRATION_LINE' : state as TaskIntegrationView['state'],
      since: QUEUED_AT,
      handler: stopped ? 'COORDINATOR' : null,
      openItemId: stopped ? 'item19' : null,
      jobId: 'landing19',
      checksRunningForMs: state === 'RUNNING' ? 60_000 : null,
      landTask: {
        jobId: 'landing19',
        state,
        phase: state === 'RUNNING' || state === 'CHECK_FAILED' ? 'CHECK' : state === 'CONFLICT' ? 'MAIN_SYNC' : null,
        generation: '19',
        queuedAt: QUEUED_AT,
        startedAt: state === 'QUEUED' ? null : STARTED_AT,
        heartbeatAt: state === 'QUEUED' ? null : HEARTBEAT_AT,
        finishedAt: state === 'QUEUED' || state === 'RUNNING' ? null : FINISHED_AT,
        targetRef: 'refs/heads/project/landing-visibility',
        waitMs: 120_000,
        blockingReason: state === 'QUEUED'
          ? { code: 'WAITING_MAIN_SYNC', summary: 'Waiting for the project line to sync: an earlier landing could not merge upstream into this branch, and its conflict is still open' }
          : state === 'CHECK_FAILED'
            ? { code: 'CHECK_FAILED', summary: 'Checks failed on the combined tree: the merge check exited 1 (expected 0)' }
            : state === 'CONFLICT'
              ? { code: 'CONFLICT', summary: 'Stopped at a conflict: upstream could not be merged into the target branch (2 conflicting files)' }
              : null,
      },
    };
  }

  const section = (html: string) =>
    /<section class="tdp-section" aria-label="Task landing">([\s\S]*?)<\/section>/.exec(html)?.[1];
  const meta = (html: string) => /<div class="tdp-meta">([\s\S]*?)<\/div>/.exec(html)?.[1];

  it('does not render pruned v1 task landingCheckExempt controls even when legacy fields are present', () => {
    const PROJECT_ID = '34WvwUS8YMXfOfWbMqVuu';
    const reason = 'Only moves cron entries; the landing check needs a database this task cannot reach.';
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnMount: false, retryOnMount: false } } });
    const html = renderPanel(task({
      status: 'DONE', projectId: PROJECT_ID, landingCheckExempt: true, landingCheckExemptReason: reason,
      integration: integration('LANDED'),
    }), false, qc);
    const block = section(html)!;
    expect(block).not.toContain('data-task-exempt');
    expect(block).not.toContain('Remove exemption');
    expect(section(renderPanel(task({ status: 'OPEN', landingCheckExempt: true, landingCheckExemptReason: reason })))).toBeUndefined();
  });

  it.each([
    ['QUEUED', 'Waiting to land', 'tone-amber'],
    ['RUNNING', 'Landing', 'tone-blue'],
    ['LANDED', 'Landed', 'tone-green'],
    ['CHECK_FAILED', 'Landing checks failed', 'tone-red'],
    ['CONFLICT', 'Landing conflict', 'tone-red'],
  ] as const)('a DONE task whose landing is %s says both, apart, with the server’s facts and no new action', (state, label, tone) => {
    const html = renderPanel(task({ status: 'DONE', integration: integration(state) }));
    // The header: the task's status, and the landing beside it — never folded into it.
    const head = meta(html)!;
    expect(head).toContain('>Done</span>');
    expect(head).toContain(`<span class="tdp-badge ${tone}" data-landing-badge="">${label}</span>`);

    const block = section(html);
    expect(block).toBeDefined();
    expect(block).toContain(`data-land-task-state="${state}"`);
    expect(block).toContain('<span class="land-task-task-state">Task DONE</span>');
    expect(block).toContain(`<span class="tdp-badge ${tone}">${label}</span>`);
    expect(block).toContain('generation 19');
    // The full ref is the app tooltip's now (ProjectIntegrationLine.test asserts it); the markup shows the branch.
    expect(block).toMatch(/<code[^>]*>project\/landing-visibility<\/code>/);
    expect(block).toContain('<dt>Queue wait</dt><dd>2m</dd>');
    expect(block).toContain(`dateTime="${QUEUED_AT}"`);
    expect(block).not.toMatch(/<button|<a /);
    if (state === 'QUEUED') {
      expect(block).toContain('data-blocking-reason="WAITING_MAIN_SYNC"');
      expect(block).toContain('Waiting for the project line to sync');
      expect(block).toContain('<dt>Started</dt><dd>—</dd>');
    } else {
      expect(block).toContain(`dateTime="${STARTED_AT}"`);
      expect(block).toContain(`dateTime="${HEARTBEAT_AT}"`);
    }
    if (state === 'RUNNING') {
      expect(block).toContain('<span class="land-task-step">checking</span>');
      expect(block).toContain('<dt>Finished</dt><dd>—</dd>');
      expect(block).not.toContain('data-blocking-reason');
    }
    if (state === 'LANDED') expect(block).not.toContain('data-blocking-reason');
    if (state === 'CHECK_FAILED') {
      expect(block).toContain('stopped while checking');
      expect(block).toContain('the merge check exited 1 (expected 0)');
    }
    if (state === 'CONFLICT') {
      expect(block).toContain('stopped while syncing main');
      expect(block).toContain('upstream could not be merged into the target branch');
    }
    if (state !== 'QUEUED' && state !== 'RUNNING') expect(block).toContain(`dateTime="${FINISHED_AT}"`);
  });

  it('shows the landing facts without linking to the landing session', () => {
    const LANDING = '0195c0de-0000-7000-8000-00000000d001';
    const base = integration('CHECK_FAILED');
    const withLanding: TaskIntegrationView = {
      ...base, landTask: { ...base.landTask!, landingSessionId: LANDING },
    };
    const block = section(renderPanel(task({ status: 'DONE', integration: withLanding })))!;
    expect(block).not.toMatch(/<button|<a /);
    // A server that names no session draws no link at all.
    expect(section(renderPanel(task({ status: 'DONE', integration: base })))).not.toMatch(/<button|<a /);
  });

  it('a newer attempt after a receipt keeps saying where the work already is', () => {
    const view = integration('QUEUED');
    view.state = 'ON_UPSTREAM';
    const block = section(renderPanel(task({ status: 'DONE', integration: view })))!;
    expect(block).toContain('Waiting to land');
    expect(block).toContain('Its work is on main by an existing receipt.');
  });

  it('a DONE task whose landing is not queued yet still reads as waiting to land', () => {
    const html = renderPanel(task({ status: 'DONE', integration: { ...integration('QUEUED'), landTask: null } }));
    expect(meta(html)).toContain('data-landing-badge="">Waiting to land</span>');
    expect(section(html)).toContain('the landing has not been queued yet');
  });

  it('names the main branch the task read carries, where the work is and where a sync stopped', () => {
    const onUpstream = (mainBranch: string | null | undefined): TaskIntegrationView =>
      ({ ...integration('QUEUED'), state: 'ON_UPSTREAM', landTask: null, mainBranch });
    const afterReceipt = (mainBranch: string | null | undefined): TaskIntegrationView =>
      ({ ...integration('QUEUED'), state: 'ON_UPSTREAM', mainBranch });
    const stopped = (mainBranch: string | null | undefined): TaskIntegrationView =>
      ({ ...integration('CONFLICT'), mainBranch });

    expect(meta(renderPanel(task({ status: 'DONE', integration: onUpstream('master') }))))
      .toContain('data-landing-badge="">On master</span>');
    expect(section(renderPanel(task({ status: 'DONE', integration: afterReceipt('master') }))))
      .toContain('Its work is on master by an existing receipt.');
    expect(section(renderPanel(task({ status: 'DONE', integration: stopped('master') }))))
      .toContain('stopped while syncing master');

    // Main by name, no repository bound (null) and an older server (absent) read as they always did.
    for (const mainBranch of ['main', null, undefined]) {
      expect(meta(renderPanel(task({ status: 'DONE', integration: onUpstream(mainBranch) }))), String(mainBranch))
        .toContain('data-landing-badge="">On main</span>');
      expect(section(renderPanel(task({ status: 'DONE', integration: afterReceipt(mainBranch) }))), String(mainBranch))
        .toContain('Its work is on main by an existing receipt.');
      expect(section(renderPanel(task({ status: 'DONE', integration: stopped(mainBranch) }))), String(mainBranch))
        .toContain('stopped while syncing main');
    }
  });

  it.each([
    ['QUEUED', 15_000],
    ['RUNNING', 4000],
    ['LANDED', false],
    ['CHECK_FAILED', false],
    ['CONFLICT', false],
  ] as const)('reads a %s landing again on its own clock with no busy session (%s)', (state, expected) => {
    const qc = new QueryClient();
    renderPanel(task({ status: 'DONE', sessions: [], integration: integration(state) }), false, qc);
    const query = qc.getQueryCache().find({ queryKey: ['task', TASK_ID] })!;
    // An observer's option, carried on the query it observes; QueryOptions does not declare it.
    const interval = (query.options as { refetchInterval?: (q: typeof query) => number | false }).refetchInterval;
    if (typeof interval !== 'function') throw new Error('Task detail must select its refresh interval');
    expect(interval(query)).toBe(expected);
  });

  it('draws nothing for a task with no landing, or from a server that predates the read model', () => {
    for (const data of [
      task({ status: 'DONE' }),
      task({ status: 'DONE', integration: { state: 'NOT_APPLICABLE', since: null, handler: null,
        openItemId: null, jobId: null, checksRunningForMs: null, landTask: null } }),
    ]) {
      const html = renderPanel(data);
      expect(html).not.toContain('aria-label="Task landing"');
      expect(html).not.toContain('data-landing-badge');
    }
  });
});

/** The header's primary action, as its label and whether it can be pressed. */
function primaryAction(html: string): { label: string; disabled: boolean } | null {
  const head = /<div class="tdp-head-actions">([\s\S]*?)<\/div>/.exec(html);
  const m = /<button\s+([^>]*orbit-button-primary[^>]*)>([\s\S]*?)<\/button>/.exec(head?.[1] ?? html);
  if (!m) return null;
  return {
    label: /<span>([^<]*)<\/span>\s*$/.exec(m[2])?.[1] ?? '',
    disabled: /\bdisabled(?:=|\s|$)/i.test(m[1]),
  };
}

/**
 * OWNER_CONFIRMED in the panel: one place to confirm at a time. A task no run is waiting on — above
 * all one that never ran and is only a record — gets Confirm done beside Run now. While a run is
 * waiting on its owner, the answer is the card in that run's session, so the panel only points there
 * and offers no button of its own.
 */
describe('an OWNER_CONFIRMED task in the panel', () => {
  const OWNER_CONFIRMED = { completionCriterion: 'OWNER_CONFIRMED', completionPolicy: 'MANUAL' };
  const RUN_SESSION = '34MOJw69NzKSq2X0exxf9';

  /** The panel over a task and, when given, the confirmation read the server returned for it. */
  function renderWithConfirmation(
    data: Record<string, unknown>,
    confirmation?: Record<string, unknown>,
  ): string {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnMount: false, retryOnMount: false } },
    });
    qc.setQueryData(['task', TASK_ID], data);
    if (confirmation) qc.setQueryData(['task', TASK_ID, 'owner-confirmation'], confirmation);
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <TaskDetailPanel
            taskId={TASK_ID}
            onOpenTask={() => {}}
            onClose={() => {}}
            onDelete={() => {}}
            deleting={false}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  // The actions row alone — the panel's two window buttons (🗑 ✕) are its siblings, not its
  // contents, so a slice that ran past its close would read them as actions.
  const head = (html: string): string =>
    /<div class="tdp-head-actions">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
  const buttonLabels = (html: string): string[] =>
    [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gu)].map((m) => m[1].replace(/<[^>]*>/gu, ''));
  const confirmation = (over: Record<string, unknown> = {}) => ({
    taskId: TASK_ID,
    title: 'Run the nightly ingest',
    status: 'OPEN',
    projectId: null,
    completionCriterion: 'OWNER_CONFIRMED',
    acceptanceCriteria: null,
    waiting: null,
    decisions: [],
    ...over,
  });

  it('offers Confirm done beside Run now on a task that never ran', () => {
    const actions = head(renderWithConfirmation(task(OWNER_CONFIRMED)));
    expect(buttonLabels(actions)).toContain('Confirm done');
    // Beside, not instead: the task can still be run.
    expect(buttonLabels(actions)).toContain('Run now');
  });

  it('only points at the card while a run of the task is waiting on its owner', () => {
    const html = renderWithConfirmation(
      task({ ...OWNER_CONFIRMED, sessions: [{ id: RUN_SESSION, status: 'AWAITING_INPUT' }] }),
      confirmation({
        waiting: {
          requestId: '01920000-0000-7000-8000-0000000000f1',
          sessionId: RUN_SESSION,
          requestedAt: '2026-09-13T10:39:00.000Z',
          report: { text: 'Done.', reportedAt: '2026-09-13T10:39:00.000Z' },
        },
      }),
    );
    const actions = head(html);
    expect(buttonLabels(actions)).not.toContain('Confirm done');
    expect(buttonLabels(actions)).not.toContain('Chat about this');
    expect(actions).toMatch(
      new RegExp(`<a[^>]*href="/sessions/${RUN_SESSION}"[^>]*>Waiting for your confirmation</a>`, 'u'),
    );
  });

  it('offers Confirm done again once nothing is waiting, as the read says', () => {
    const actions = head(renderWithConfirmation(
      task({ ...OWNER_CONFIRMED, sessions: [{ id: RUN_SESSION, status: 'AWAITING_INPUT' }] }),
      confirmation(),
    ));
    expect(buttonLabels(actions)).toContain('Confirm done');
    expect(actions).not.toContain('Waiting for your confirmation');
  });

  it('offers nothing it cannot stand behind', () => {
    // A task that has run, before the read says whether a run is waiting: a button here could be
    // a second place to answer the card.
    expect(buttonLabels(head(renderWithConfirmation(
      task({ ...OWNER_CONFIRMED, sessions: [{ id: RUN_SESSION, status: 'AWAITING_INPUT' }] }),
    )))).not.toContain('Confirm done');
    // A settled task.
    expect(buttonLabels(head(renderWithConfirmation(task({ ...OWNER_CONFIRMED, status: 'DONE' })))))
      .not.toContain('Confirm done');
    // Another criterion: the owner's confirmation settles nothing there.
    expect(buttonLabels(head(renderWithConfirmation(task({ completionCriterion: 'EXECUTABLE' })))))
      .not.toContain('Confirm done');
  });
});

describe('the task panel’s delete', () => {
  /** The header's delete button's opening tag, or null when the header has none. */
  const deleteButton = (html: string) =>
    /<button[^>]*aria-label="Delete task"[^>]*>/.exec(html)?.[0] ?? null;

  it('is in ⋯ rather than in the header, which keeps one press for what the task needs next', () => {
    // ⋯ → Delete task… is reachable without hovering the row (TaskDetailPanel.share.test.tsx).
    expect(deleteButton(renderPanel(task()))).toBeNull();
  });

  it('leaves ⋯ and Close beside the actions rather than in them, at the end of the header’s first row', () => {
    // A long action label wraps the actions inside their own box; the panel's own two window
    // buttons are the toolbar's last children, so they stay at its right end.
    expect(renderPanel(task())).toMatch(
      /<div class="tdp-head-actions">[\s\S]*?<\/div><button[^>]*aria-label="More actions"[\s\S]*?<button[^>]*aria-label="Close"[^>]*><[\s\S]*?<\/button><\/div><div class="tdp-head-main">/,
    );
  });

  it('gives the title its own row under the presses (docs/mocks/task-panel-header, A)', () => {
    const html = renderPanel(task());
    expect(html).toContain('<div class="tdp-head has-toolbar"><div class="tdp-toolbar">');
    expect(html.indexOf('aria-label="Close"')).toBeLessThan(html.indexOf('class="tdp-title"'));
  });
});

describe('the task panel’s header action', () => {
  it('is called Run now, not Run', () => {
    // "Run" reads like a mode this task is put into. "Run now" is what the button actually does,
    // and the distinction is load-bearing on a task that has a start scheduled for later.
    const out = renderPanel(task());
    expect(primaryAction(out)!.label).toBe('Run now');
    expect(out).not.toMatch(/<span>Run<\/span>/);
  });

  it('points at the run in flight, where it used to say Running and refuse to be pressed', () => {
    // What it replaced: a disabled button naming a state. True, and the one thing a reader who
    // wants to SEE that run cannot act on — and on a row whose status still reads FAILED the same
    // gap drew a Retry whose only possible answer was a 409. The live run decides, not `status`
    // (`lib/taskRunHandoff.ts#taskRunEntry`), and this panel holds the sessions so it can say
    // which one.
    const out = renderPanel(task({ sessions: [{ id: LIVE_RUN, status: 'RUNNING' }] }));
    expect(primaryAction(out)).toEqual({ label: 'Open the run', disabled: false });
    expect(out).toMatch(new RegExp(`<a[^>]*href="/sessions/${encodeId(LIVE_RUN)}"`, 'u'));
    // The reported case: this copy still says FAILED because the platform re-dispatched the task
    // seconds ago. The entry follows the run, not the label.
    expect(
      primaryAction(
        renderPanel(task({ status: 'FAILED', sessions: [{ id: LIVE_RUN, status: 'RUNNING' }] })),
      )!.label,
    ).toBe('Open the run');
    // A run still waiting for a slot holds the task's claim just as a running one does.
    expect(
      primaryAction(
        renderPanel(task({ status: 'FAILED', sessions: [{ id: LIVE_RUN, status: 'PENDING' }] })),
      )!.label,
    ).toBe('Open the run');
  });

  it('points at a run that is between turns while its background job goes on', () => {
    const parked = { id: LIVE_RUN, status: 'AWAITING_INPUT', released: false, runningBgCount: 1 };
    const out = renderPanel(task({ sessions: [{ ...parked, phase: 'RUNNING', activity: 'BACKGROUND_JOB' }] }));
    expect(primaryAction(out)).toEqual({ label: 'Open the run', disabled: false });
    expect(out).toContain('Builder is working');
    // Parked with nothing going: the task can be run.
    expect(primaryAction(renderPanel(task({ sessions: [{ ...parked, phase: 'IDLE' }] })))!.label).toBe('Run now');
  });

  it('is still a retry once nothing of the task is going', () => {
    const out = renderPanel(task({ status: 'FAILED', sessions: [{ id: LIVE_RUN, status: 'FAILED' }] }));
    expect(primaryAction(out)).toEqual({ label: 'Retry', disabled: false });
    expect(out).not.toMatch(new RegExp(`<a[^>]*href="/sessions/${encodeId(LIVE_RUN)}"[^>]*>Open`, 'u'));
  });

  it('keeps every gate that decided whether it could be pressed at all', () => {
    // Unassigned: there is no workspace to trigger.
    expect(primaryAction(renderPanel(task({ assignee: null })))!.disabled).toBe(true);
    // Blocked on a prerequisite: mirrors the backend's own execute gate.
    expect(
      primaryAction(
        renderPanel(
          task({
            dependencyState: 'BLOCKED',
            dependsOn: [{ dependsOnTask: { id: 'p1', title: 'first', status: 'OPEN' } }],
          }),
        ),
      )!.disabled,
    ).toBe(true);
    // And a runnable task is still runnable.
    expect(primaryAction(renderPanel(task()))!.disabled).toBe(false);
  });

  it('runs a work row that declares it is judged by an independent review', () => {
    // The shape the split axis exists for: work to do AND a verdict that settles it. The button is
    // an ordinary Run now — the row can be started, and starting it is what the reader wants.
    // (The criterion alone used to replace this button; the work-row half of that gate is gone.)
    const out = renderPanel(task({
      completionCriterion: 'VERIFICATION',
      completionPolicy: 'MANUAL',
      verifiesTaskId: null,
    }));
    expect(primaryAction(out)).toEqual({ label: 'Run now', disabled: false });
    expect(out).toContain('Judged by · an independent check');
    expect(out).not.toContain('Missing verifier');
  });

  it('replaces Run now with the gate on a row that has no work of its own', () => {
    const out = renderPanel(task({
      completionCriterion: 'VERIFICATION',
      completionPolicy: 'VERIFICATION_PASSED',
      verifiesTaskId: null,
    }));
    expect(primaryAction(out)).toEqual({ label: 'Decided by its verification task', disabled: true });
    expect(out).not.toContain('>Run now</span>');
  });

  it('takes the gate from the policy, not from the criterion', () => {
    // The row nothing can dispatch is the one with no verifier of its own, whatever criterion it
    // declares. This is the pair the write doors refuse today and rows written before that rule
    // still hold: the server's own Ready predicate kills it by policy, so the panel must too — and
    // the gate chip wins over the criterion's own chip.
    const out = renderPanel(task({
      completionCriterion: 'EVIDENCE_JUDGMENT',
      completionPolicy: 'VERIFICATION_PASSED',
      verifiesTaskId: null,
    }));
    expect(primaryAction(out)).toEqual({ label: 'Decided by its verification task', disabled: true });
    expect(out).toContain('Gate · no work of its own');
    expect(out).not.toContain('Judged by · submitted evidence');
    // ...and its verifier is an ordinary runnable row, not a gate.
    expect(renderPanel(task({ completionCriterion: 'VERIFICATION', completionPolicy: 'MANUAL', verifiesTaskId: 'subj' })))
      .toContain('>Run now</span>');
  });

  /** The declaration that makes a task a gate row, as the detail read carries it. */
  const subject = (over: Record<string, unknown> = {}) =>
    task({
      completionCriterion: 'VERIFICATION',
      completionPolicy: 'VERIFICATION_PASSED',
      verifiesTaskId: null,
      ...over,
    });

  it.each(['MISSING', 'PENDING', 'RUNNING', 'BLOCKED', 'FAILED', 'PASSED'])(
    'says one honest thing on a %s gate row, and still cannot be pressed',
    (verificationState) => {
      // The label is what the button cannot do — nothing here starts a run. Which check, and how
      // far it has got, is said by the chip and by the card under the header, not by the button.
      // None of these states may put a "Missing verifier" the reader is told to go create back on
      // the button: no client in this repo can write a verification task.
      const out = renderPanel(subject({ verificationState }));
      expect(primaryAction(out)).toEqual({ label: 'Decided by its verification task', disabled: true });
      expect(out).not.toContain('Missing verifier');
      expect(out).not.toContain('create a verification task');
    },
  );

  it('never says a done gate row is still waiting on a verdict', () => {
    // A passed verifier, a newer one that has not reported yet, or an API too old to say.
    for (const verificationState of ['PASSED', 'PENDING', undefined]) {
      const out = renderPanel(subject({ status: 'DONE', verificationState }));
      expect(primaryAction(out)).toEqual({ label: 'Decided by its verification task', disabled: true });
      expect(out).not.toContain('Awaiting verification');
      expect(out).not.toContain('Missing verifier');
    }
  });

  it('leaves an ordinary task at Run now when the detail reports no verifier state', () => {
    expect(primaryAction(renderPanel(task({ verificationState: null })))).toEqual({
      label: 'Run now',
      disabled: false,
    });
  });

  it('says the server’s own schedule in Runs with, and keeps the Start at editor behind Edit', () => {
    const out = inTimeZone(SHANGHAI, () =>
      renderPanel(task({ runAt: '2026-09-01T01:00:00.000Z', projectId: PROJECT_ID })),
    );
    // At rest the envelope is one line, and the schedule is in it.
    expect(out).toContain('Starts Sep 1, 9:00');
    // The editor itself opens with Runs with → Edit; the source pins what it is handed.
    expect(out).not.toContain('>Start at</label>');
    expect(readFileSync(fileURLToPath(new URL('./TaskDetailPanel.tsx', import.meta.url)), 'utf8'))
      .toContain('<TaskScheduleEditor taskId={taskId} runAt={q.data?.runAt} projectId={q.data?.projectId} />');
  });
});

/**
 * What the panel says about how a row is decided, and where the check itself is shown.
 *
 * The row's status badge says where the task stands; neither it nor anything else on the page said
 * WHO settles it — and the one thing the page did say about that, on a row nobody had checked yet,
 * was an instruction no client can carry out.
 */
describe('how the panel says a row is decided, and what checks it', () => {
  /** The chip under the title, as its text. */
  const chipOf = (html: string): string | null =>
    /<div class="tdp-judgment[^"]*">([\s\S]*?)<\/div>/.exec(html)?.[1]?.replace(/<[^>]*>/g, '') ?? null;

  const CHECK = {
    id: 'c1',
    title: '独立复核:导入收尾假失败的根因与修复',
    status: 'OPEN',
    verdict: null,
  };

  it.each([
    ['EXECUTABLE', 'Judged by · its acceptance command'],
    ['VERIFICATION', 'Judged by · an independent check'],
    ['EVIDENCE_JUDGMENT', 'Judged by · submitted evidence'],
    ['OWNER_CONFIRMED', 'Judged by · the account owner'],
  ])('names the judgment method a %s row declares', (completionCriterion, text) => {
    expect(chipOf(renderPanel(task({ completionCriterion })))).toBe(text);
  });

  it('says a gate row has no work of its own, in the place a missing verifier used to be named', () => {
    const out = renderPanel(task({
      completionCriterion: 'VERIFICATION',
      completionPolicy: 'VERIFICATION_PASSED',
      verifiesTaskId: null,
      verificationState: 'MISSING',
    }));
    expect(chipOf(out)).toBe('Gate · no work of its own');
    // The old copy for this state, and the instruction behind it, are both gone from the panel.
    expect(out).not.toContain('Missing verifier');
    expect(out).not.toContain('create a verification task');
    expect(out).toContain('No verification task yet');
  });

  it('says nothing about judgment on a row that declares no method', () => {
    const out = renderPanel(task({ completionCriterion: null, completionPolicy: 'MANUAL' }));
    expect(chipOf(out)).toBeNull();
    // ...and no check card either: this row is decided by nothing in particular.
    expect(out).not.toContain('Verification task');
  });

  /** The card under the header, as its own text — tags out, and runs of whitespace collapsed to
   *  one space so a two-line sentence still reads as one string. */
  const cardOf = (html: string): string =>
    (/<section class="tdp-verifier">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '')
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ');

  it.each([
    ['a passed', 'PASS', 'PASS', 'tone-green'],
    ['a failed', 'FAIL', 'FAIL', 'tone-red'],
    ['an unanswered', null, 'Open', 'tone-muted'],
  ])('shows the check that decides the row: its title, %s verdict and the way in', (
    _case,
    verdict,
    label,
    tone,
  ) => {
    const out = renderPanel(task({
      completionCriterion: 'VERIFICATION',
      completionPolicy: 'MANUAL',
      verifier: { ...CHECK, verdict },
    }));
    expect(out).toMatch(new RegExp(`<span class="tdp-badge ${tone}">${label}</span>`));
    // Title, state and the way in, all three in the card.
    expect(cardOf(out)).toContain('Verification task');
    expect(cardOf(out)).toContain(CHECK.title);
    expect(cardOf(out)).toContain(label);
    expect(cardOf(out)).toContain('View');
  });

  it('shows the empty state on a gate row nothing checks, and not an impossible instruction', () => {
    const out = renderPanel(task({
      completionCriterion: 'VERIFICATION',
      completionPolicy: 'VERIFICATION_PASSED',
      verifiesTaskId: null,
      verificationState: 'MISSING',
    }));
    expect(out).toContain('Verification task');
    expect(out).toContain('No verification task yet — this row has no work of its own');
    expect(out).not.toMatch(/verifiesTaskId|create a verification task/);
  });

  it('leads the entry to the check, not back to the row it checks', () => {
    // A static render cannot press the button, so the destination is asserted where it is written:
    // the entry hands the opener the check's own id. `onOpenTask(taskId)` is how this panel swaps
    // what it shows, so this is the difference between a door and a decoration.
    expect(source).toContain('onOpenTask(verifier.id)');
  });
});

describe('runNowHint — what the header button says on hover', () => {
  const runnable = { blocked: false, canExecute: true, running: false };

  it('explains that running now spends the scheduled start', () => {
    // The server consumes `runAt` on the first accepted run, one-shot by construction — so a
    // reader who presses this to "see it work" loses the appointment they set. Saying so is what
    // makes a confirmation dialog unnecessary.
    expect(runNowHint({ ...runnable, scheduledLocal: 'Sep 1, 9:00 AM' })).toBe(
      'Starts immediately and clears the start scheduled for Sep 1, 9:00 AM.',
    );
    // It names the start it would clear, so the reader knows which appointment is at stake.
    expect(runNowHint({ ...runnable, scheduledLocal: 'Sep 1, 9:00 AM' })).toContain('Sep 1, 9:00 AM');
  });

  it('says nothing at all on an unscheduled task that can just run', () => {
    // '' is no tooltip — an empty title draws nothing, which is right when there is
    // neither an obstacle nor anything to lose.
    for (const none of [undefined, null, '']) {
      expect(runNowHint({ ...runnable, scheduledLocal: none })).toBe('');
    }
  });

  it('says that nothing else starts an OPEN task in no project that has no prerequisites', () => {
    // Auto-run never picks one up — the dependency sweep wants a prerequisite, the independent
    // release a project — so it looks ready and waits for this press, which is what the hover says.
    const unfiled = { ...runnable, status: 'OPEN', projectId: null, prerequisites: 0 };
    const nothingStartsIt =
      'Nothing starts this task by itself: auto-run needs a prerequisite or a project, and it has neither.';
    expect(runNowHint(unfiled)).toBe(nothingStartsIt);
    expect(runNowHint({ ...unfiled, projectId: undefined })).toBe(nothingStartsIt);
    // Either one is something that can start it, and a settled task is waiting for nothing.
    expect(runNowHint({ ...unfiled, projectId: 'p1' })).toBe('');
    expect(runNowHint({ ...unfiled, prerequisites: 1 })).toBe('');
    for (const status of ['IN_PROGRESS', 'DONE', 'FAILED', 'CANCELLED']) {
      expect(runNowHint({ ...unfiled, status })).toBe('');
    }
    // A caller that does not say how many prerequisites there are is told nothing new.
    expect(runNowHint({ ...unfiled, prerequisites: undefined })).toBe('');
    // A schedule does start it by itself, so its sentence wins; every gate still outranks both.
    expect(runNowHint({ ...unfiled, scheduledLocal: 'Sep 1, 9:00 AM' })).toBe(
      'Starts immediately and clears the start scheduled for Sep 1, 9:00 AM.',
    );
    expect(runNowHint({ ...unfiled, canExecute: false })).toBe('Assign a workspace first');
    expect(runNowHint({ ...unfiled, running: true })).toBe('Task running…');
  });

  it('puts the reasons the button is disabled ahead of the schedule', () => {
    // Each of these is also a reason the button cannot be pressed, so the tooltip is the only
    // place the reader is told why — a schedule is irrelevant to a task that cannot start.
    const scheduled = { scheduledLocal: 'Sep 1, 9:00 AM' };
    expect(runNowHint({ ...runnable, ...scheduled, completionOwned: true })).toBe(
      'The verification task is filed, and has not concluded yet.',
    );
    expect(runNowHint({ ...runnable, ...scheduled, blocked: true })).toBe('Waiting for prerequisites');
    expect(
      runNowHint({ ...runnable, ...scheduled, blocked: true, dependencyState: 'BLOCKED_FAILED' }),
    ).toBe('Prerequisite cancelled — resolve it first');
    expect(runNowHint({ ...runnable, ...scheduled, canExecute: false })).toBe('Assign a workspace first');
    expect(runNowHint({ ...runnable, ...scheduled, running: true })).toBe('Task running…');
  });

  it('keeps those four answers exactly as they were on an unscheduled task', () => {
    // The rename and the new sentence must not have changed what the existing gates say.
    expect(runNowHint({ blocked: true, canExecute: true, running: false })).toBe(
      'Waiting for prerequisites',
    );
    expect(
      runNowHint({ blocked: true, dependencyState: 'BLOCKED_FAILED', canExecute: true, running: false }),
    ).toBe('Prerequisite cancelled — resolve it first');
    expect(runNowHint({ blocked: false, canExecute: false, running: false })).toBe(
      'Assign a workspace first',
    );
    expect(runNowHint({ blocked: false, canExecute: true, running: true })).toBe('Task running…');
  });

  it('tells a gate row’s reader what its check is doing, and asks for nothing they cannot do', () => {
    const subject = { ...runnable, completionOwned: true };
    expect(runNowHint({ ...subject, verificationState: 'MISSING' })).toBe(
      'No verification task yet — this row has no work of its own, and nothing in the ledger '
      + 'points at one.',
    );
    expect(runNowHint({ ...subject, verificationState: 'PENDING' })).toBe(
      'The verification task is filed, and has not concluded yet.',
    );
    expect(runNowHint({ ...subject, verificationState: 'RUNNING' })).toBe(
      'The verification task is running — its conclusion decides this row.',
    );
    expect(runNowHint({ ...subject, verificationState: 'BLOCKED' })).toBe(
      'The verification task is blocked — clear what is blocking it first.',
    );
    // FAIL and INCONCLUSIVE both arrive as FAILED, and neither is answered by running it again.
    expect(runNowHint({ ...subject, verificationState: 'FAILED' })).toBe(
      'The verification concluded it failed — this row will not settle.',
    );
    expect(runNowHint({ ...subject, verificationState: 'PASSED' })).toBe(
      'The verification passed — applying the result.',
    );
    expect(runNowHint({ ...subject, status: 'DONE', verificationState: 'PASSED' })).toBe(
      'The verification passed — this row is finished.',
    );
    // The check's own sentence still outranks every other gate, as the generic one did.
    expect(
      runNowHint({ ...subject, blocked: true, canExecute: false, verificationState: 'MISSING' }),
    ).toBe('No verification task yet — this row has no work of its own, and nothing in the ledger points at one.');
  });

  it('never sends a reader after a verification task they have no way to create', () => {
    // Every wording of every state, because this is the sentence that made the panel a liar: it
    // told the reader to create a verification task with `verifiesTaskId` set, and no client in
    // this repository — web, macOS or iOS — can write that field.
    const subject = { ...runnable, completionOwned: true };
    for (const verificationState of ['MISSING', 'PENDING', 'RUNNING', 'BLOCKED', 'FAILED', 'PASSED', null, undefined]) {
      const hint = runNowHint({ ...subject, verificationState: verificationState as never });
      expect(hint).not.toMatch(/create a verification task/i);
      expect(hint).not.toMatch(/verifiesTaskId/);
      expect(hint).not.toMatch(/file a new verification task/i);
    }
  });
});

describe('what a successful Run now refreshes', () => {
  it('starts the run, and refreshes the task views and the task’s project', async () => {
    // An accepted run CONSUMES the schedule — the server sets `runAt` back to NULL, one-shot by
    // construction — so a Project row that is not refreshed goes on advertising a start that has
    // already been spent.
    const qc = seededCache();
    const message = toast();
    vi.mocked(api).mockClear();
    vi.mocked(api).mockResolvedValueOnce({});

    const observer = new MutationObserver(qc, {
      ...runNowMutationOptions(qc, message, TASK_ID, PROJECT_ID),
      retry: false,
    });
    // Drawn at the click and handed to the mutation as a variable, so this is exactly what goes
    // out — and exactly what any automatic resend below this line would send again.
    const triggerId = newRunRequestToken();
    await observer.mutate({ triggerId });

    expect(vi.mocked(api)).toHaveBeenCalledWith(`/tasks/${TASK_ID}/execute`, {
      method: 'POST',
      body: { triggerId },
    });
    expect(message.success).toHaveBeenCalledWith('Assignee workspace triggered');
    const invalidated = invalidatedIn(qc);
    expect(invalidated(['task', TASK_ID])).toBe(true);
    expect(invalidated(['tasks', 'page', null])).toBe(true);
    expect(invalidated(['project', PROJECT_ID, 'tasks', 'root'])).toBe(true);
    expect(invalidated(['project', PROJECT_ID, 'tasks', 'children', 'parent62'])).toBe(true);
    // Another project's page never contained this task.
    expect(invalidated(['project', OTHER_PROJECT_ID, 'tasks', 'root'])).toBe(false);
  });

  it('refreshes nothing when the run is refused, so the schedule stays on screen', async () => {
    // Invalidating here would refetch a task whose schedule never moved, and a row redrawn as
    // though it had is the one report that would be wrong.
    const qc = seededCache();
    const message = toast();
    vi.mocked(api).mockClear();
    vi.mocked(api).mockRejectedValueOnce(new Error('no runner available'));

    const observer = new MutationObserver(qc, {
      ...runNowMutationOptions(qc, message, TASK_ID, PROJECT_ID),
      retry: false,
    });
    await observer.mutate({ triggerId: newRunRequestToken() }).catch(() => {});

    expect(observer.getCurrentResult().isError).toBe(true);
    // The schedule is exactly where it was, and nothing was even marked stale.
    expect(qc.getQueryData(['task', TASK_ID])).toEqual({
      id: TASK_ID,
      runAt: '2026-09-01T01:00:00.000Z',
    });
    const invalidated = invalidatedIn(qc);
    expect(invalidated(['task', TASK_ID])).toBe(false);
    expect(invalidated(['project', PROJECT_ID, 'tasks', 'root'])).toBe(false);
    // ...and the reason reaches the reader whole, through the existing toast path.
    expect(message.error).toHaveBeenCalledWith("Couldn't start the task", 'no runner available');
    expect(message.success).not.toHaveBeenCalled();
  });

  // §10.9: J9 refuses a run whose prerequisite is finished but not on the line yet, and says what it
  // waits for — naming the open item when a `LANDING_UNOBSERVED` is behind the wait. The browser says
  // the server's sentence as it is: the quotes and the dash are the item title's own words.
  it('says J9’s refusal in the server’s own words', async () => {
    const qc = seededCache();
    const message = toast();
    const refusal = 'A prerequisite is finished but its work is not on main yet — see “Not on main yet” in open items';
    vi.mocked(api).mockClear();
    vi.mocked(api).mockRejectedValueOnce(new ApiError(refusal, 400));

    const observer = new MutationObserver(qc, {
      ...runNowMutationOptions(qc, message, TASK_ID, PROJECT_ID),
      retry: false,
    });
    await observer.mutate({ triggerId: newRunRequestToken() }).catch(() => {});

    expect(message.error).toHaveBeenCalledWith("Couldn't start the task", refusal);
    expect(message.sessionNotice).not.toHaveBeenCalled();
  });

  it('answers a task that has already moved on with the run, not with the server’s English', async () => {
    // The panel's press meets the same gap the row's does: its copy of the task is from before
    // the re-dispatch. The refusal names the run that has it, so that is what the reader is given.
    const qc = seededCache();
    const message = toast();
    const RUN = '34MOJw69NzKSq2X0exxf9';
    const raw =
      `task ${TASK_ID} could not be started: session ${RUN} (RUNNING) holds its execution claim. `
      + 'Let that run reach a terminal status of its own, then start the task again';
    vi.mocked(api).mockClear();
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(raw, 409, 'TASK_ALREADY_RUNNING', {
        code: 'TASK_ALREADY_RUNNING',
        message: raw,
        taskId: TASK_ID,
        conflictingSessionId: RUN,
        conflictingSessionStatus: 'RUNNING',
        retryable: true,
      }),
    );

    await new MutationObserver(qc, {
      ...runNowMutationOptions(qc, message, TASK_ID, PROJECT_ID),
      retry: false,
    })
      .mutate({ triggerId: newRunRequestToken() })
      .catch(() => {});

    expect(message.error).not.toHaveBeenCalled();
    const card = message.sessionNotice.mock.calls[0][0];
    expect(card.sessionId).toBe(RUN);
    expect(card.headline).toBe(TASK_RUN_HELD_TITLE);
    expect(`${card.headline} ${card.detail}`).not.toContain('execution claim');
    // A pin conflict is a different remedy and says so, rather than sharing one "wait" card.
    const pinRaw = `task ${TASK_ID} is pinned to deepseek, but session ${RUN} holds its claim`;
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(pinRaw, 409, 'TASK_RUN_PIN_CONFLICT', {
        code: 'TASK_RUN_PIN_CONFLICT',
        message: pinRaw,
        taskId: TASK_ID,
        conflictingSessionId: RUN,
        pinnedTo: 'deepseek',
        runningOn: 'claude',
        retryable: true,
      }),
    );
    await new MutationObserver(qc, {
      ...runNowMutationOptions(qc, message, TASK_ID, PROJECT_ID),
      retry: false,
    })
      .mutate({ triggerId: newRunRequestToken() })
      .catch(() => {});
    expect(message.sessionNotice.mock.calls[1][0].headline).toBe(TASK_RUN_PIN_TITLE);
    expect(message.error).not.toHaveBeenCalled();
  });

  it('sends a NEW name when the reader presses Run now again over a failed run', async () => {
    // The press that failed left no run to be idempotent WITH, so a second press is a second
    // request and must say so. Nothing here remembers the failed name — the name is drawn at the
    // CLICK and carried down as a variable, so two clicks cannot agree by construction.
    const qc = seededCache();
    vi.mocked(api).mockClear();
    vi.mocked(api).mockRejectedValueOnce(new Error('no runner available'));
    vi.mocked(api).mockResolvedValueOnce({});

    const options = { ...runNowMutationOptions(qc, toast(), TASK_ID, PROJECT_ID), retry: false };
    await new MutationObserver(qc, options)
      .mutate({ triggerId: newRunRequestToken() })
      .catch(() => {});
    await new MutationObserver(qc, options).mutate({ triggerId: newRunRequestToken() });

    const names = vi
      .mocked(api)
      .mock.calls.map(([, init]) => (init as { body: { triggerId: string } }).body.triggerId);
    expect(names).toHaveLength(2);
    expect(names[0]).not.toBe(names[1]);
  });

  it('draws the name at the CLICK, not inside the request', () => {
    // Not expressible as a type, and invisible to every other test here. Inside `mutationFn` it
    // would be redrawn by react-query's own retry — one press, two names, two runs; remembered
    // across presses it would answer a deliberate second press from the first one's receipt.
    expect(source).toContain('onClick={() => execute.mutate({ triggerId: newRunRequestToken() })}');
    expect(source).not.toMatch(/mutationFn[\s\S]{0,300}newRunRequestToken/);
  });

  it('refreshes no project at all for a task filed under none', async () => {
    const qc = seededCache();
    vi.mocked(api).mockClear();
    vi.mocked(api).mockResolvedValueOnce({});
    const observer = new MutationObserver(qc, {
      ...runNowMutationOptions(qc, toast(), TASK_ID, null),
      retry: false,
    });
    await observer.mutate({ triggerId: newRunRequestToken() });

    const invalidated = invalidatedIn(qc);
    expect(invalidated(['task', TASK_ID])).toBe(true);
    expect(invalidated(['project', PROJECT_ID, 'tasks', 'root'])).toBe(false);
  });

  it('stays pending until those views have actually refetched', async () => {
    // Otherwise the button leaves its loading state the instant the server accepts the run and
    // before a single query has refetched — enabled again, still showing the schedule that run
    // just spent, which is an invitation to trigger it twice.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let release!: () => void;
    const refetching = new Promise<void>((resolve) => {
      release = resolve;
    });
    qc.setQueryData(['task', TASK_ID], { id: TASK_ID });
    // An ACTIVE observer, because an invalidation only refetches queries something is watching —
    // which is exactly the open panel this runs behind.
    const watcher = new QueryObserver(qc, {
      queryKey: ['task', TASK_ID],
      queryFn: async () => {
        await refetching;
        return { id: TASK_ID };
      },
      refetchOnMount: false,
    });
    const unsubscribe = watcher.subscribe(() => {});
    vi.mocked(api).mockClear();
    vi.mocked(api).mockResolvedValueOnce({});

    const observer = new MutationObserver(qc, {
      ...runNowMutationOptions(qc, toast(), TASK_ID),
      retry: false,
    });
    const landed = observer.mutate({ triggerId: newRunRequestToken() });

    // The execute POST is long done; the panel has not caught up.
    await tick();
    await tick();
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
    expect(observer.getCurrentResult().isPending).toBe(true);

    release();
    await landed;
    expect(observer.getCurrentResult().isPending).toBe(false);
    unsubscribe();
  });

  it('is built from the server’s own task, never the list-row summary', () => {
    // The summary carries neither a schedule nor a project, so binding either to it would drop
    // the start for the moment before /tasks/:id resolves and refresh no project at all. Neither
    // binding reaches markup or a mutation, which is why this one is read from the source.
    expect(source).toContain(
      'const execute = useMutation(runNowMutationOptions(qc, message, taskId, q.data?.projectId, t));',
    );
    expect(source).toContain(
      '<TaskScheduleEditor taskId={taskId} runAt={q.data?.runAt} projectId={q.data?.projectId} />',
    );
  });
});

// A project's tasks are not listed on the Tasks page, so a task opened from a link has to say which
// project it is filed under — and whether that project is still going.
describe('the project a task is filed under', () => {
  const PROJECT = { id: '34C0tJjDOprFHYQ38s69w', title: 'FineWeb × Common Crawl → RocksDB', status: 'OPEN' };
  const line = (html: string): string => /<div class="tdp-project-line">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';

  it('names the project above the title and links to its page', () => {
    const html = renderPanel({ id: TASK_ID, title: 'Shard 000', status: 'OPEN', project: PROJECT });

    expect(line(html)).toContain(`href="/projects/${PROJECT.id}"`);
    expect(line(html)).toContain('FineWeb × Common Crawl → RocksDB');
    expect(line(html)).not.toContain('Cancelled');
    expect(html.indexOf('tdp-project-line')).toBeLessThan(html.indexOf('tdp-title'));
  });

  it('says Cancelled beside a project that was cancelled, and that the task won’t start', () => {
    const html = renderPanel({ id: TASK_ID, title: 'Shard 000', status: 'OPEN', project: { ...PROJECT, status: 'CANCELLED' } });

    expect(line(html)).toContain('Cancelled');
    expect(html).toContain(`<div class="tdp-project-note">${PROJECT_CANCELLED_NOTE}</div>`);
  });

  // NEGATIVE CONTROL: an open project's task is startable, so there is nothing to warn about.
  it('says nothing about starting under a project that is still going', () => {
    const html = renderPanel({ id: TASK_ID, title: 'Shard 000', status: 'OPEN', project: PROJECT });

    expect(html).not.toContain('tdp-project-note');
  });

  // NEGATIVE CONTROL: a task in no project has nothing to name.
  it('draws no project line for a task filed under no project', () => {
    const html = renderPanel({ id: TASK_ID, title: 'Mine', status: 'OPEN', project: null });

    expect(html).not.toContain('tdp-project-line');
  });
});

/**
 * The page led by the run (docs/mocks/task-detail-agent-first): one status, what the agent is doing,
 * what it delivered and on what grounds, the plan in a sentence, the envelope in a line, and one
 * timeline.
 */
describe('the task page led by the run', () => {
  const STARTED = '2026-11-12T09:42:00.000Z';
  const running = (over: Record<string, unknown> = {}) =>
    task({
      sessions: [{ id: LIVE_RUN, status: 'RUNNING', createdAt: STARTED, costUsd: 0.84, model: 'claude-opus-5-5', workspace: { name: 'Builder' } }],
      ...over,
    });
  const titles = (html: string) =>
    [...html.matchAll(/class="tdp-section-title">([^<]+)</g)].map((m) => m[1]);

  it('reads Running in the header while a run of an open task is going, not Open beside it', () => {
    const html = renderPanel(running());
    const badge = /<div class="tdp-meta"><span class="tdp-badge tone-([a-z]+)">([^<]+)</.exec(html);
    expect(badge?.[1]).toBe('blue');
    expect(badge?.[2]).toMatch(/^Running/);
    // The panel shows no money.
    expect(html).not.toContain('$0.84');
  });

  it('says what the agent is doing now, with the position it last reported', () => {
    const html = renderPanel(running({
      progress: { revision: 3, phase: 'One manager per host', current: 3, total: 5, message: 'Editing manager.service.ts', lastProgressAt: STARTED },
    }));
    expect(titles(html)[0]).toBe('Now');
    expect(html).toContain('Builder is working');
    expect(html).toContain('Step 3 of 5');
    expect(html).toContain('One manager per host');
    expect(html).toContain('Editing manager.service.ts');
    expect(html).toContain('aria-valuenow="60"');
    expect(html).not.toContain('so far');
  });

  const nowTitle = (html: string) => /class="tdp-now-title">([^<]+)</.exec(html)?.[1];
  const queuedRun = (situation: string) =>
    task({ sessions: [{ ...SITUATIONS[situation], workFinished: false, endReason: null, id: LIVE_RUN, createdAt: STARTED, workspace: { name: 'Builder' } }] });

  it('the Now card reads "Queued" with the On hold mark for a held queued run, by the run badge\'s own rule', () => {
    const html = renderPanel(queuedRun('on hold'));
    expect(nowTitle(html)).toBe('Queued');
    expect(/class="tdp-now-title">Queued<span class="session-marks"><span class="session-mark tone-grey" data-mark="ON_HOLD"/.test(html)).toBe(true);
  });

  it('the Now card reads "Queued" for a queued run that nothing holds', () => {
    const html = renderPanel(queuedRun('a queued turn'));
    expect(nowTitle(html)).toBe('Queued');
  });

  it('draws no Now and no progress when nothing is running, and none from a revision-0 progress', () => {
    const html = renderPanel(task({ progress: { revision: 0, phase: null, current: null, total: null, message: null } }));
    expect(titles(html)).not.toContain('Now');
    expect(html).not.toContain('tdp-now');
  });

  it('shows the newest evidence and its decision as what was Delivered on a done task', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnMount: false, retryOnMount: false } } });
    qc.setQueryData(['task', TASK_ID, 'evidence'], [
      { revision: '1', submittedAt: STARTED, evidence: { claim: 'Old claim', checks: [], gaps: [] }, decision: { decision: 'SEND_BACK', note: 'Show the tests', decidedAt: STARTED, decidedByType: 'AGENT' } },
      {
        revision: '2',
        submittedAt: STARTED,
        evidence: {
          claim: 'The channel refuses peers outside allowPeers.',
          checks: [{ kind: 'TOOL_CALL', ref: 'toolu_1', command: 'python3 -m unittest', succeeded: true }, { kind: 'COMMIT', ref: '7c41e9a0123456' }],
          gaps: [],
        },
        decision: { decision: 'CONFIRM', note: null, decidedAt: STARTED, decidedByType: 'AGENT' },
      },
    ]);
    const html = renderPanel(task({ status: 'DONE' }), false, qc);
    expect(titles(html)[0]).toBe('Delivered');
    expect(html).toContain('Accepted</strong>');
    expect(html).toContain('The channel refuses peers outside allowPeers.');
    expect(html).toContain('1 cited run · 7c41e9a01');
    expect(html).not.toContain('python3 -m unittest');
    expect(html).not.toContain('Old claim');
    // Both versions and both decisions are on the timeline.
    expect(html).toContain('Evidence r1 sent back');
    expect(html).toContain('Evidence r2 accepted');
  });

  it('leads with the outcome and what is not proven, and keeps the runs for Details', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnMount: false, retryOnMount: false } } });
    const checks = [1, 2, 3].map((n) => ({ kind: 'TOOL_CALL', ref: `bgj_${n}`, ...(n === 3 ? { succeeded: false } : {}) }));
    const row = {
      revision: '3',
      submittedAt: STARTED,
      evidence: { claim: 'Screenshots are whole.\n\nCause: the display is unplugged.', checks: [...checks, { kind: 'FILE', ref: 'f1' }, { kind: 'COMMIT', ref: 'cffa5f8fd1' }],
        gaps: ['Gap one', 'Gap two', 'Gap three', 'Gap four'] },
      citations: [...checks.map((check) => ({ kind: check.kind, label: `Bash · run ${check.ref}` })), { kind: 'FILE', label: '8 files · 2.1 MB' }, { kind: 'COMMIT', label: null }],
      decision: { decision: 'SEND_BACK', note: 'Show the log', decidedAt: STARTED, decidedByType: 'AGENT' },
    };
    qc.setQueryData(['task', TASK_ID, 'evidence'], [row]);
    const html = renderPanel(task({ status: 'OPEN' }), false, qc);
    expect(html).toContain('>Screenshots are whole.<');
    expect(html).not.toContain('Cause: the display');
    expect(html.indexOf('Show the log')).toBeLessThan(html.indexOf('Screenshots are whole.'));
    expect(html).not.toContain('Bash · run bgj_1');
    // A failed check is never held back.
    expect(html).toContain('Bash · run bgj_3<');
    expect(html).toContain('>Gap three<');
    expect(html).not.toContain('Gap four');
    expect(html).toContain('>Show all 4<');
    expect(html).toContain('3 cited runs · 1 attachment · cffa5f8fd');

    const details = renderToStaticMarkup(
      <QueryClientProvider client={qc}><TaskEvidenceDetails taskId={TASK_ID} row={row} when={() => 'now'} /></QueryClientProvider>,
    );
    for (const words of ['Evidence r3 · sent back by a reviewing agent · now', 'Show the log', 'Cause: the display is unplugged.', 'Gap four',
      'Bash · run bgj_1', 'Commit cffa5f8fd', 'FILES']) expect(details).toContain(words);
  });

  it('puts the contract before the brief, the plan in a sentence, then the envelope and the timeline', () => {
    const html = renderPanel(task({
      description: 'Do the thing.',
      dependedOnBy: [{ task: { id: 'b', title: 'Channel-host kit', status: 'OPEN' } }],
    }));
    expect(titles(html)).toEqual(['Done means', 'In the plan', 'Runs with', 'Activity']);
    expect(html).toContain('Brief for the agent');
    expect(html).toContain('Nothing blocks this task. “Channel-host kit” waits on it.');
    // The graph is on demand.
    expect(html).toContain('Show graph');
    expect(html).not.toContain('Add a prerequisite…');
    // The envelope is one line of chips until Edit.
    expect(html).toContain('tdp-envelope-chip-label">Agent</span>Builder');
    expect(html).not.toContain('class="tdp-field-label">Engine');
  });

  it("names Orbit's models as the provider of a task that runs on them, unpinned or pinned", () => {
    const provider = (over: Record<string, unknown>) =>
      /tdp-envelope-chip-label">Provider<\/span>([^<]*)/.exec(renderPanel(task(over)))?.[1];
    const onOrbit = {
      engine: 'opencode', provider: 'orbit-models', providerBuiltin: true, model: 'deepseek-flash', source: 'WORKSPACE', anchorSessionId: null, refusal: null,
    };
    expect(provider({ runsWith: onOrbit })).toBe('Orbit models');
    expect(provider({ engine: 'opencode', provider: 'orbit-models', runsWith: { ...onOrbit, source: 'TASK_PIN' } })).toBe('Orbit models');
    // OpenCode's own sign-in, and an engine pinned on its own, read as before.
    expect(provider({ runsWith: { ...onOrbit, provider: 'opencode' } })).toBe('OpenCode’s own sign-in'.replace('’', '&#x27;'));
    expect(provider({ engine: 'opencode', runsWith: onOrbit })).toBe('OpenCode’s own sign-in'.replace('’', '&#x27;'));
  });

  it('says in Runs with what the server says the next run starts on, not the assignee’s last conversation', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnMount: false, retryOnMount: false } } });
    // The assignee's newest person-opened conversation was on Codex; the project's coordinator is on Claude Code.
    qc.setQueryData(['workspaces'], [{ id: 'w-codex', name: 'Builder', lastEngine: 'codex', lastProvider: 'codex' }]);
    const coordinator = {
      engine: 'claude', provider: 'claude', providerBuiltin: true,
      source: 'PROJECT_COORDINATOR', anchorSessionId: 'c1', refusal: null,
    };
    const html = renderPanel(task({ runsWith: coordinator }), false, qc);
    expect(html).toContain('tdp-envelope-chip-label">Engine</span>Claude Code');
    expect(html).not.toContain('tdp-envelope-chip-label">Engine</span>Codex');

    // On a key: the chip names that credential rather than the engine's own sign-in.
    const keyed = renderPanel(task({
      runsWith: { ...coordinator, provider: 'anthropic-work', providerBuiltin: false },
    }), false, qc);
    expect(keyed).toContain('tdp-envelope-chip-label">Provider</span>anthropic-work');

    // Coordinator's model: with smart selection on, Model still shows Smart selection; with smart selection off,
    // an unpinned task shows the coordinator's model instead of Provider default.
    const withSmartSelection = renderPanel(task({
      runsWith: { ...coordinator, model: 'claude-opus-5-5' },
    }), false, qc);
    expect(withSmartSelection).toContain('tdp-envelope-chip-label">Model</span>✦ Smart selection');

    qc.setQueryData(['user', 'me'], { preferences: { modelRouting: false } });
    const withModel = renderPanel(task({
      runsWith: { ...coordinator, model: 'claude-opus-5-5' },
    }), false, qc);
    expect(withModel).toContain('tdp-envelope-chip-label">Model</span>claude-opus-5-5');
    expect(withModel).not.toContain('tdp-envelope-chip-label">Model</span>Provider default');

    // A pinned model wins over the coordinator's model.
    const pinnedModel = renderPanel(task({
      model: 'claude-sonnet-5-5',
      runsWith: { ...coordinator, model: 'claude-sonnet-5-5' },
    }), false, qc);
    expect(pinnedModel).toContain('tdp-envelope-chip-label">Model</span>claude-sonnet-5-5');

    // An older server sends none: the assignee's lastEngine, as before.
    expect(renderPanel(task(), false, qc)).toContain('tdp-envelope-chip-label">Engine</span>Codex');

    // A pinned task keeps showing its pins.
    const pinned = renderPanel(task({
      engine: 'codex', provider: 'codex',
      runsWith: { ...coordinator, engine: 'codex', provider: 'codex', source: 'TASK_PIN', anchorSessionId: null },
    }), false, qc);
    expect(pinned).toContain('tdp-envelope-chip-label">Engine</span>Codex');
  });

  it('writes to the run while one is going, and comments otherwise', () => {
    expect(renderPanel(running())).toContain('placeholder="Message Builder while it works');
    expect(renderPanel(running())).toContain('>To the run<');
    expect(renderPanel(task())).toContain('placeholder="Add a comment…');
    expect(renderPanel(task())).not.toContain('>To the run<');
  });

  it('keeps the timeline oldest first: filed, then runs and comments as they happened', () => {
    const html = renderPanel(task({
      createdAt: '2026-11-12T09:35:00.000Z',
      sessions: [{ id: LIVE_RUN, status: 'SUCCEEDED', createdAt: '2026-11-12T09:42:00.000Z', workspace: { name: 'Builder' } }],
      comments: [{ id: 'c1', body: 'Looks right', authorName: 'Owner', createdAt: '2026-11-12T10:00:00.000Z' }],
    }));
    const filed = html.indexOf('<strong>Filed</strong>');
    const run = html.indexOf('tdp-session-title');
    const comment = html.indexOf('Looks right');
    expect(filed).toBeGreaterThan(-1);
    expect(filed).toBeLessThan(run);
    expect(run).toBeLessThan(comment);
  });

  it('docked beside a conversation, names that run This conversation and does not link to it', () => {
    // docs/mocks/session-task-column: a fixed 420px column with no drag handle, beside the run it lists.
    const data = task({
      sessions: [
        { id: LIVE_RUN, status: 'SUCCEEDED', createdAt: '2026-11-12T09:42:00.000Z', workspace: { name: 'Builder' } },
        { id: SECOND_RUN, status: 'FAILED', createdAt: '2026-11-12T09:50:00.000Z', workspace: { name: 'Reviewer' } },
      ],
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnMount: false, retryOnMount: false } } });
    qc.setQueryData(['task', TASK_ID], data);
    const html = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <TaskDetailPanel taskId={TASK_ID} onOpenTask={() => {}} onClose={() => {}} onDelete={() => {}} deleting={false}
            docked hereSessionId={LIVE_RUN} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(html).toContain('class="task-detail-panel is-docked panel"');
    expect(html).not.toContain('tdp-resizer');
    expect(html).toContain('<div class="tdp-session-title">This conversation</div>');
    expect(html).not.toContain('<div class="tdp-session-title">Builder</div>');
    expect(html).toContain('<div class="tdp-session-title">Reviewer</div>');
    expect(html).not.toContain(`href="/sessions/${encodeId(LIVE_RUN)}"`);
    expect(html).toContain(`href="/sessions/${encodeId(SECOND_RUN)}"`);

    // Over any other page, as before: every run is a link, and the panel can be dragged wider.
    const plain = renderPanel(data);
    expect(plain).toContain('tdp-resizer');
    expect(plain).not.toContain('This conversation');
    expect(plain).toContain(`href="/sessions/${encodeId(LIVE_RUN)}"`);
  });
});

describe('the task page’s words', () => {
  it('says how long and how much', () => {
    const now = Date.parse('2026-11-12T10:54:00.000Z');
    expect(elapsedLabel('2026-11-12T10:53:30.000Z', now)).toBe('<1m');
    expect(elapsedLabel('2026-11-12T10:47:00.000Z', now)).toBe('7m');
    expect(elapsedLabel('2026-11-12T09:42:00.000Z', now)).toBe('1h 12m');
    expect(elapsedLabel('2026-11-12T08:54:00.000Z', now)).toBe('2h');
    expect(elapsedLabel(null, now)).toBeNull();
  });

  it('says the plan: whether anything blocks it, and what waits on it', () => {
    const done = { dependsOnTask: { status: 'DONE' } };
    expect(planSentence({ dependsOn: [], dependedOnBy: [], blocked: false })).toBe('Nothing blocks this task.');
    expect(planSentence({ dependsOn: [done], dependedOnBy: [], blocked: false })).toBe('Its prerequisite is done.');
    expect(planSentence({ dependsOn: [done, done], dependedOnBy: [], blocked: false })).toBe('All 2 prerequisites are done.');
    // Blocked: the notice above it already says so; only what waits on it is added.
    expect(planSentence({
      dependsOn: [{ dependsOnTask: { status: 'OPEN' } }],
      dependedOnBy: [
        { task: { title: 'A', status: 'OPEN' } },
        { task: { title: 'B', status: 'OPEN' } },
        { task: { title: 'C', status: 'DONE' } },
      ],
      blocked: true,
    })).toBe('“A” and 1 more wait on it.');
  });

  it('says what the evidence is and who decided it', () => {
    const when = () => 'Nov 12, 10:31 AM';
    const base = { revision: '2', submittedAt: '2026-11-12T10:20:00.000Z' };
    expect(evidenceOutcome(base)).toEqual({ label: 'Awaiting a decision', tone: 'muted' });
    expect(evidenceMeta(base, when)).toBe('Evidence r2 · submitted Nov 12, 10:31 AM');
    const decided = { ...base, decision: { decision: 'CONFIRM', decidedAt: '2026-11-12T10:31:00.000Z', decidedByType: 'USER' } };
    expect(evidenceOutcome(decided)).toEqual({ label: 'Accepted', tone: 'green' });
    expect(evidenceMeta(decided, when)).toBe('Evidence r2 · accepted by you · Nov 12, 10:31 AM');
    expect(evidenceCheckText({ kind: 'TOOL_CALL', ref: 'toolu_1' })).toBe('Tool call toolu_1');
    expect(evidenceCheckText({ kind: 'FILE', ref: 'report.json' })).toBe('File report.json');
    expect(evidenceCheckText({ kind: 'FILE', ref: '1dlNF8' }, undefined, 'shot.png · 412 KB')).toBe('shot.png · 412 KB');
  });
});
