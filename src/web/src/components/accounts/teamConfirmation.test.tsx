// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acme, button, clear, drawIn, ME, MEI, OWN, PEOPLE, press, settle, text } from '../../test/teamAccount';
import type { Account } from '../../lib/accounts';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  openTaskListConsole: () => new Promise(() => {}),
  tokenUserId: () => ME,
}));
const { api } = await import('../../api');
const { TaskDetailPanel } = await import('../TaskDetailPanel');
const { OwnerConfirmationCard } = await import('../OwnerConfirmationCard');
const { AnsweredBy } = await import('./WorkInCharge');
const { TaskListView } = await import('../../pages/TaskListView');

/** A task that waits to be confirmed, whose person is `responsibleId`. A personal account's says nobody. */
const waiting = (id: string, title: string, access: object = {}) => ({
  id, title, status: 'OPEN', running: false, queued: false, blocked: false, dependencyState: 'NONE', assignee: null,
  completionCriterion: 'OWNER_CONFIRMED', completionPolicy: 'MANUAL', awaitingOwnerConfirmation: true, ...access,
});
const shared = (responsibleId: string | null, more: object = {}) => ({ visibility: 'TEAM', requestedById: responsibleId ?? MEI, responsibleId, ...more });
const counts = { total: 1, open: 1, inProgress: 0, done: 0, failed: 0, cancelled: 0, running: 0, queued: 0, runnable: 0 };
let rows: ReturnType<typeof waiting>[];
let active: ReturnType<typeof waiting>[];
let review: object | undefined;

beforeEach(() => {
  localStorage.clear();
  rows = [];
  active = [];
  review = undefined;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.mocked(api).mockReset().mockImplementation((async (path: string) => {
    if (path === '/account/members') return { members: PEOPLE, invites: [] };
    if (path === '/task-lists') return [];
    if (path.startsWith('/owner-requests')) return { requests: [] };
    if (path.endsWith('/owner-confirmation')) {
      return { waiting: { requestId: 'r1', sessionId: 's1', requestedAt: '2026-12-29T00:00:00Z', report: null, ...(review && { review }) }, decisions: [] };
    }
    if (/^\/tasks\/(counts|summary)/.test(path)) return counts;
    if (path.startsWith('/tasks/active')) return { items: active, total: active.length };
    if (/^\/tasks(\/page)?\?/.test(path)) return { items: rows, nextCursor: null, total: rows.length, counts };
    const one = rows.find((row) => path === `/tasks/${row.id}`);
    if (one) return { ...one, comments: [], sessions: [{ id: 's1', status: 'AWAITING_INPUT' }], attachments: [], dependsOn: [], dependedOnBy: [] };
    return new Promise(() => {});
  }) as never);
});
afterEach(async () => {
  await clear();
  vi.unstubAllGlobals();
});

describe('a task that waits to be confirmed, in the panel', () => {
  const open = async (account: Account, access: object, hereSessionId?: string) => {
    rows = [waiting('t1', 'Billing page', access)];
    await drawIn(account, [OWN, account.kind === 'TEAM' ? account : acme()], (
      <TaskDetailPanel taskId="t1" onOpenTask={() => {}} onClose={() => {}} onDelete={() => {}} deleting={false}
        {...(hereSessionId && { docked: true, compact: true, hereSessionId })} />
    ));
    await settle();
  };
  const pointer = () => document.querySelector('.tdp-owner-confirmation-pointer')?.textContent;

  it('names whom it waits on to a reader who is not the one to confirm it', async () => {
    await open(acme('ADMIN'), shared(MEI));
    expect(pointer()).toBe('Waiting on Mei');
    expect(text()).not.toContain('Waiting for your confirmation');
    await clear();
    // Its person left: the owners answer for it together.
    await open(acme('ADMIN'), shared(null, { handedOverToOwners: true }));
    expect(pointer()).toBe('Waiting on the owners');
  });

  it('asks the one it does wait on, in a team and in a personal account', async () => {
    await open(acme(), shared(ME));
    expect(pointer()).toBe('Waiting for your confirmation');
    await clear();
    await open(acme('OWNER'), shared(null, { handedOverToOwners: true }));
    expect(pointer()).toBe('Waiting for your confirmation');
    await clear();
    await open(OWN, {});
    expect(pointer()).toBe('Waiting for your confirmation');
  });

  it('still says it is under review while its reviewer has it', async () => {
    review = { state: 'UNDER_REVIEW' };
    await open(acme(), shared(MEI));
    expect(pointer()).toBe('Under review');
  });

  it('beside the conversation, offers the answer only to the one who gives it', async () => {
    await open(acme(), shared(MEI), 's1');
    expect(document.querySelector('.tdp-state-title')?.textContent).toBe('Waiting on Mei');
    expect(button('Accept')).toBeUndefined();
    await clear();
    await open(acme(), shared(ME), 's1');
    expect(document.querySelector('.tdp-state-title')?.textContent).not.toContain('Waiting on');
    expect(button('Accept')).toBeDefined();
  });
});

describe('the card that asks for the confirmation', () => {
  it('says who decides, which is the reader only where it is theirs', async () => {
    const card = (decider?: { userId: string; admins: boolean; you: boolean }) => (
      <AnsweredBy decider={decider}>
        <OwnerConfirmationCard view={{ taskId: 't1', title: 'Billing page', acceptanceCriteria: null, ifConfirmed: undefined } as never}
          waiting={{ requestId: 'r1', sessionId: 's1', requestedAt: '2026-12-29T00:00:00Z', report: null } as never} onDecide={() => {}} onSendBack={() => {}} />
      </AnsweredBy>
    );
    const said = () => document.querySelector('.owner-confirmation-yours')?.textContent;
    await drawIn(acme(), [OWN, acme()], card({ userId: MEI, admins: false, you: false }));
    expect(said()).toBe('Waiting on Meit1');
    await clear();
    await drawIn(OWN, [OWN], card());
    expect(said()).toBe('You decide when this is donet1');
  });
});

describe('a task that waits to be confirmed, in the Tasks list', () => {
  const said = () => [...document.querySelectorAll('.work-waits')].map((each) => each.textContent);
  const lines = () => [...document.querySelectorAll('.task-access-line')].map((each) => [...each.children].map((part) => part.textContent));

  it('says that yours needs you, in Mine and in Team, and names whom any other waits on', async () => {
    rows = [waiting('t1', 'Rotate the certificates', shared(ME)), waiting('t2', 'Billing page', shared(MEI))];
    await drawIn(acme(), [OWN, acme()], <TaskListView />);
    expect(said()).toEqual(['Needs your confirmation', 'Waiting on Mei']);
    // One line under the title says it first and who sees the task after: the row is one height.
    expect(lines()[0]).toEqual(['Needs your confirmation', 'Shared with Acme']);
    await press([...document.querySelectorAll('.mine-team [role="radio"]')][1]);
    expect(lines()).toEqual([['Needs your confirmation', 'In charge: you'], ['Waiting on Mei', 'In charge: Mei']]);
  });

  it('says nothing of it where nothing waits', async () => {
    rows = [{ ...waiting('t1', 'Rotate the certificates', shared(ME)), awaitingOwnerConfirmation: false }];
    await drawIn(acme(), [OWN, acme()], <TaskListView />);
    expect(lines()).toEqual([['Shared with Acme']]);
  });

  it('says nobody shared a task only where it shows no shared one', async () => {
    const team = async () => {
      await drawIn(acme(), [OWN, acme()], <TaskListView />);
      await press([...document.querySelectorAll('.mine-team [role="radio"]')][1]);
    };
    active = [{ ...waiting('t1', 'Rotate the certificates', shared(MEI)), running: true }];
    await team();
    expect(document.querySelector('.task-active-strip')?.textContent).toContain('Rotate the certificates');
    expect(text()).toContain('No other tasks.');
    expect(text()).not.toContain('Nobody has shared a task');
    await clear();
    active = [];
    await team();
    expect(text()).toContain('Nobody has shared a task in Acme yet.');
  });

  it('leaves the rows of a person in no team as they were', async () => {
    rows = [waiting('t1', 'Rotate the certificates')];
    await drawIn(OWN, [OWN], <TaskListView />);
    expect(text()).toContain('Rotate the certificates');
    expect(document.querySelector('.work-waits, .task-access-line, .has-hold')).toBeNull();
  });
});
