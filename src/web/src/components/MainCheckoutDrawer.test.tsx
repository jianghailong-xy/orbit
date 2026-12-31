// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MainCheckoutActionAnswer, MainCheckoutActionPost, MainCheckoutView } from '@orbit/shared';
import { getMainCheckout, postMainCheckoutAction } from '../api';
import { enterAccount, setAccounts } from '../lib/accounts';
import type { MainCheckoutHost, MainCheckoutTarget } from '../lib/mainCheckout';
import { useMainCheckoutController, type MainCheckoutControllerOptions } from './MainCheckoutDrawer';

/**
 * Board 02: the session diff drawer, showing the main checkout. Files are all chosen by default, there is no message
 * box (a commit is named after its files), Discard asks first, a busy session cannot take a Move, and a refusal because the checkout
 * changed reads it again.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getMainCheckout: vi.fn(),
  postMainCheckoutAction: vi.fn(),
  cancelMainCheckoutAction: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('../lib/toast', () => ({ useToast: () => toast }));

const getMock = vi.mocked(getMainCheckout);
const postMock = vi.mocked(postMainCheckoutAction);

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let host: MainCheckoutHost | null = null;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  getMock.mockReset();
  postMock.mockReset();
  for (const fn of Object.values(toast)) fn.mockReset();
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
  host = null;
  document.body.innerHTML = '';
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

const FILES = [
  { path: 'src/api/client.ts', status: 'M' as const, contentHash: 'h1', additions: 12, deletions: 3 },
  { path: 'src/api/retry.ts', status: 'A' as const, contentHash: 'h2', untracked: true, additions: 41, deletions: 0 },
  { path: 'src/api/retry.test.ts', status: 'A' as const, contentHash: 'h3', untracked: true, additions: 58, deletions: 0 },
];

function viewOf(over: Partial<MainCheckoutView['snapshot']> = {}, rest: Partial<MainCheckoutView> = {}): MainCheckoutView {
  return {
    snapshot: {
      root: '/root/orbit',
      branch: 'main',
      head: '62325fb00000000000000000000000000000000',
      state: 'dirty',
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      files: FILES,
      fileCount: FILES.length,
      truncated: false,
      fingerprint: 'mc1:62325fb:a',
      checkedAt: new Date().toISOString(),
      ...over,
    },
    actionsSupported: true,
    managedBranch: null,
    inFlight: null,
    ...rest,
  };
}

/** Serves `current()` as the checkout, with a one-hunk patch for whichever file is asked for. */
function serve(current: () => MainCheckoutView) {
  getMock.mockImplementation(async (_ws, diffPaths = []) => ({
    ...current(),
    ...(diffPaths.length ? { diffs: diffPaths.map((p) => ({ path: p, binary: false, patch: '@@ -1 +1 @@\n-old\n+new\n' })) } : {}),
  }));
}

const TARGETS: MainCheckoutTarget[] = [
  { id: 'sess-2', title: 'Bump eslint to 9', branch: 'orbit/bump-eslint', busy: false },
  { id: 'sess-1', title: 'Fix retry backoff', branch: 'orbit/fix-retry-backoff', busy: false },
  { id: 'sess-3', title: 'Migrate settings table', branch: 'orbit/settings-v2', busy: true },
];

function Harness(props: MainCheckoutControllerOptions) {
  const c = useMainCheckoutController(props);
  host = c.host;
  return <>{c.drawer}</>;
}

async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function openDrawer(over: Partial<MainCheckoutControllerOptions> = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <Harness
          workspaceId="ws-1"
          sessionId="sess-1"
          sessionBranch="orbit/fix-retry-backoff"
          actionsSupported
          health={null}
          targets={TARGETS}
          {...over}
        />
      </QueryClientProvider>,
    );
  });
  await act(async () => host!.openReview());
  await waitFor(() => !!document.querySelector('.mck-choose-toggle'), 'the file list');
  await settle();
}

const byText = (sel: string, text: string) =>
  [...document.querySelectorAll<HTMLElement>(sel)].find((el) => el.textContent?.trim() === text);
const commitButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>('.mck-drawer-actions button')].find((b) => b.textContent?.startsWith('Commit'))!;
const moreButton = () => document.querySelector<HTMLButtonElement>('.mck-drawer-actions button[aria-label="More actions"]')!;
async function openMore() {
  await act(async () => moreButton().click());
  await waitFor(() => !!document.querySelector('[role="menu"]:not([data-closed]) [role="menuitem"]'), 'the ⋯ menu');
}
const menuTexts = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"]:not([data-closed]):not([data-nested]) [role="menuitem"]')].map((i) => i.textContent);
const checkbox = (path: string) => document.querySelector<HTMLElement>(`[aria-label="Commit ${path}"]`)!;

describe('the main checkout review drawer (board 02)', () => {
  it('names the checkout in its head and chooses every file by default', async () => {
    serve(() => viewOf());
    await openDrawer();
    const head = document.querySelector('.mck-drawer-head')?.textContent ?? '';
    expect(head).toContain('Main checkout');
    expect(head).toContain('/root/orbit');
    expect(head).toContain('main · 62325fb');
    expect(head).toContain('3 uncommitted');
    expect(head).toMatch(/Checked \d+s ago/);
    expect(document.querySelector('.mck-choose-toggle')?.textContent).toBe('Choose files to commit · 3 of 3');
    expect(FILES.every((f) => checkbox(f.path).getAttribute('aria-checked') === 'true')).toBe(true);
    expect(document.querySelector('.mck-drawer-note')?.textContent).toBe(
      'Not shown: files your .gitignore ignores. Untracked files are included.',
    );
    // The first file's patch is on show.
    await waitFor(() => !!document.querySelector('.wt-diff-pane')?.textContent?.includes('new'), 'the patch');
  });

  it('asks for no message, counts the files chosen, and commits only those under one named after them', async () => {
    serve(() => viewOf());
    postMock.mockResolvedValue({ requestId: 'x', status: 'pending' });
    await openDrawer();
    expect(document.querySelector('.mck-drawer-foot input, .mck-drawer-foot textarea')).toBeNull();
    expect(commitButton().textContent).toBe('Commit 3 files to main');
    expect(commitButton().disabled).toBe(false);

    await act(async () => checkbox('src/api/retry.test.ts').click());
    expect(document.querySelector('.mck-choose-toggle')?.textContent).toBe('Choose files to commit · 2 of 3');
    expect(commitButton().textContent).toBe('Commit 2 files to main');

    postMock.mockResolvedValueOnce({
      requestId: 'x',
      status: 'finished',
      result: {
        requestId: 'x', kind: 'commit', root: '/root/orbit', status: 'done', branch: 'main', fileCount: 2,
        head: '8d41e0c0', subject: 'Update client.ts and retry.ts', finishedAt: new Date().toISOString(),
      },
    } satisfies MainCheckoutActionAnswer);
    await act(async () => commitButton().click());
    await settle();
    const body = postMock.mock.calls[0][1] as MainCheckoutActionPost;
    expect(body).toMatchObject({
      kind: 'commit',
      root: '/root/orbit',
      fingerprint: 'mc1:62325fb:a',
      files: ['src/api/client.ts', 'src/api/retry.ts'],
      message: 'Update client.ts and retry.ts',
      initiatedFromSessionId: 'sess-1',
    });
    expect(typeof body.requestId).toBe('string');
    // Done: the drawer closes; the result line is written into the conversation.
    await waitFor(() => !document.querySelector('.mck-choose-toggle'), 'the drawer to close');
  });

  it('discards the chosen files only after the person confirms, and only on a runner that can', async () => {
    serve(() => viewOf({}, { discardSupported: true }));
    postMock.mockResolvedValue({ requestId: 'x', status: 'pending' });
    await openDrawer();
    await act(async () => checkbox('src/api/client.ts').click());
    const discard = byText('.mck-drawer-actions button', 'Discard 2 files')!;
    await act(async () => discard.click());
    await waitFor(() => !!document.body.textContent?.includes('Discard 2 files?'), 'the confirmation');
    expect(document.body.textContent).toContain(
      'They go back to the last commit on main; new files are deleted. A copy of the main checkout is saved on orbit/rescue-… first.',
    );
    expect(postMock).not.toHaveBeenCalled();
    const confirmButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Discard')!;
    await act(async () => confirmButton.click());
    await settle();
    expect(postMock.mock.calls[0][1]).toMatchObject({
      kind: 'discard',
      fingerprint: 'mc1:62325fb:a',
      files: ['src/api/retry.ts', 'src/api/retry.test.ts'],
    });
    expect((postMock.mock.calls[0][1] as MainCheckoutActionPost).message).toBeUndefined();
  });

  it('draws no Discard for a runner without the capability', async () => {
    serve(() => viewOf());
    await openDrawer();
    expect(byText('.mck-drawer-actions button', 'Discard 3 files')).toBeUndefined();
  });

  it('lists the session it was opened from first, and a session running a turn can’t be chosen', async () => {
    serve(() => viewOf());
    postMock.mockResolvedValue({ requestId: 'x', status: 'pending' });
    await openDrawer();
    await openMore();
    const move = byText('[role="menuitem"]', 'Move 3 files to a worktree')!;
    expect(move.getAttribute('aria-haspopup')).toBe('menu');
    await act(async () => move.click());
    await waitFor(() => document.querySelectorAll('[role="menu"][data-nested] [role="menuitem"]').length === 3, 'the targets');
    const items = [...document.querySelectorAll<HTMLElement>('[role="menu"][data-nested] [role="menuitem"]')];
    expect(items.map((i) => i.textContent)).toEqual([
      'Fix retry backoff orbit/fix-retry-backoffThe session you opened this from',
      'Bump eslint to 9 orbit/bump-eslint',
      'Migrate settings table orbit/settings-v2Working now — available when this turn ends',
    ]);
    expect(items[2].getAttribute('aria-disabled')).toBe('true');
    expect(items[0].getAttribute('aria-disabled')).not.toBe('true');
    await act(async () => items[1].click());
    await settle();
    expect(postMock.mock.calls[0][1]).toMatchObject({
      kind: 'move',
      targetSessionId: 'sess-2',
      files: FILES.map((f) => f.path),
    });
  });

  it('puts ⋯ beside Discard, with Move for the chosen files above Save for every file', async () => {
    serve(() => viewOf({}, { discardSupported: true }));
    await openDrawer();
    await act(async () => checkbox('src/api/client.ts').click());
    const more = moreButton();
    expect(more.parentElement!.classList.contains('mck-drawer-actions-row')).toBe(true);
    expect(more.previousElementSibling!.textContent).toBe('Discard 2 files');
    await openMore();
    expect(menuTexts()).toEqual([
      'Move 2 files to a worktree',
      'Save all 3 files to a rescue branch and clean' + 'Keeps everything on orbit/rescue-…, then returns the main checkout to its last commit. Ignored files are left alone.',
    ]);
    expect(document.querySelector('[role="menu"]:not([data-closed]) [role="separator"]')).not.toBeNull();
  });

  it('with nothing chosen keeps ⋯ open to Save, and Move says to choose files first', async () => {
    serve(() => viewOf());
    await openDrawer();
    await act(async () => document.querySelector<HTMLElement>('.mck-choose-toggle')!.click());
    expect(commitButton().disabled).toBe(true);
    expect(moreButton().disabled).toBe(false);
    await openMore();
    const move = byText('[role="menuitem"]', 'Move to a worktreeChoose files first')!;
    expect(move.getAttribute('aria-disabled')).toBe('true');
    expect(move.getAttribute('aria-haspopup')).toBeNull();
    expect(byText('[role="menuitem"]', 'Save all 3 files to a rescue branch and clean' + 'Keeps everything on orbit/rescue-…, then returns the main checkout to its last commit. Ignored files are left alone.')!.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('leaves Move out when there is no other session to move to, and puts ⋯ beside Commit without Discard', async () => {
    serve(() => viewOf());
    await openDrawer({ targets: [], sessionBranch: undefined });
    expect(moreButton().previousElementSibling).toBe(commitButton());
    await openMore();
    expect(menuTexts()).toEqual([
      'Save all 3 files to a rescue branch and clean' + 'Keeps everything on orbit/rescue-…, then returns the main checkout to its last commit. Ignored files are left alone.',
    ]);
  });

  it('warns before Commit when the branch is a project’s landing target', async () => {
    serve(() => viewOf({}, { managedBranch: { projectId: 'p1', projectTitle: 'Orbit', role: 'landing-target' } }));
    await openDrawer();
    const foot = document.querySelector('.mck-drawer-foot')!;
    expect(foot.querySelector('.mck-managed')?.textContent).toBe("This skips project Orbit's landing check.");
    // Before the Commit button, and it informs rather than blocks.
    expect(foot.querySelector('.mck-managed')!.compareDocumentPosition(commitButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('reads the checkout again when an action finds it changed since it was reviewed', async () => {
    let current = viewOf();
    serve(() => current);
    postMock.mockImplementation(async (_ws, body) => {
      // Someone changed the checkout while the drawer was open.
      current = viewOf({
        fingerprint: 'mc1:62325fb:b',
        files: [...FILES, { path: 'src/api/types.ts', status: 'M', contentHash: 'h4', additions: 2, deletions: 1 }],
        fileCount: 4,
      });
      return {
        requestId: body.requestId,
        status: 'finished',
        result: {
          requestId: body.requestId, kind: 'commit', root: '/root/orbit', status: 'refused', code: 'FINGERPRINT_STALE',
          paths: ['src/api/types.ts'], finishedAt: new Date().toISOString(),
        },
      };
    });
    await openDrawer();
    const readsBefore = getMock.mock.calls.filter(([, d]) => !d || d.length === 0).length;
    await act(async () => commitButton().click());
    await waitFor(
      () => document.querySelector('.mck-choose-toggle')?.textContent === 'Choose files to commit · 4 of 4',
      'the refreshed file list',
    );
    expect(getMock.mock.calls.filter(([, d]) => !d || d.length === 0).length).toBeGreaterThan(readsBefore);
    expect(document.querySelector('.mck-drawer-foot .mck-result')?.textContent).toContain(
      'Nothing committed: the main checkout changed since you looked (src/api/types.ts).',
    );
    // The drawer stayed open, so a second look and a press is all it takes.
    expect(commitButton().textContent).toBe('Commit 4 files to main');
  });

  it('a card’s Move on a checkout the runner hasn’t reported yet is answered by the line, not a toast', async () => {
    // The apiserver writes CHECKOUT_NOT_REPORTED into the session the press came from and answers it finished.
    postMock.mockImplementation(async (_ws, body) => ({
      requestId: body.requestId,
      status: 'finished',
      result: {
        requestId: body.requestId, kind: 'move', root: '/root/orbit', status: 'refused', code: 'CHECKOUT_NOT_REPORTED',
        runnerName: 'orbit-hpc', finishedAt: new Date().toISOString(),
      },
    }));
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <Harness workspaceId="ws-1" sessionId="sess-1" sessionBranch="orbit/fix-retry-backoff" actionsSupported health={null} targets={TARGETS} />
        </QueryClientProvider>,
      );
    });
    await act(async () =>
      host!.move({ root: '/root/orbit', fingerprint: 'mc1:62325fb:a', files: ['src/api/retry.ts'], targetSessionId: 'sess-1' }),
    );
    await waitFor(() => postMock.mock.calls.length === 1, 'the action');
    await settle();
    expect(postMock.mock.calls[0][1]).toMatchObject({ kind: 'move', initiatedFromSessionId: 'sess-1' });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('has no Commit, Move or Save without the capability', async () => {
    serve(() => viewOf({}, { actionsSupported: false }));
    await openDrawer({ actionsSupported: false });
    expect(document.querySelector('.mck-drawer-foot')).toBeNull();
  });
});

describe('a push to a held branch', () => {
  const refused = (body: MainCheckoutActionPost): MainCheckoutActionAnswer => ({
    requestId: body.requestId, status: 'finished',
    result: {
      requestId: body.requestId, kind: 'push', root: '/root/orbit', finishedAt: new Date().toISOString(), status: 'refused', code: 'BRANCH_HELD',
      branch: 'main', upstream: 'origin/main', heldFor: { projectId: 'P', candidateId: 'C', title: 'Implement team accounts', private: false },
    } as never,
  });
  const sent = () => postMock.mock.calls.map((c) => c[1] as MainCheckoutActionPost);
  const pressPushAnyway = () => act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Push anyway')!.click());

  it('sends the same push again as a new request over the hold; busy, it shows the server\'s message and can be sent once more', async () => {
    serve(() => viewOf());
    postMock.mockImplementation(async (_ws, body) => {
      if (body.overrideHold) throw new Error('Something is being merged into main right now. Try again in a moment.');
      return refused(body);
    });
    await openDrawer();
    await act(async () => host!.push());
    await waitFor(() => !!document.querySelector('.mck-push-anyway'), 'Push anyway');
    await pressPushAnyway();
    await waitFor(() => sent().length === 2, 'the second push');
    await settle();
    const [first, again] = sent();
    const { requestId: firstId, ...asked } = first!;
    const { requestId: againId, ...insisted } = again!;
    expect(insisted).toEqual({ ...asked, overrideHold: true });
    expect(againId).not.toBe(firstId);
    expect(JSON.stringify(toast.error.mock.calls)).toContain('Something is being merged into main right now.');
    expect(document.querySelector('.mck-push-anyway')).not.toBeNull();
  });

  it('asks in a dialog where there is no conversation to write the line into', async () => {
    serve(() => viewOf());
    postMock.mockImplementation(async (_ws, body) => refused(body));
    await openDrawer({ sessionId: undefined, sessionBranch: undefined });
    await act(async () => host!.push());
    await waitFor(() => !!document.querySelector('.orbit-confirm'), 'the question');
    const asked = document.querySelector('.orbit-confirm')!.textContent!;
    expect(asked).toContain('main is held for “Implement team accounts”.');
    expect(asked).toContain('A push moves main, so “Implement team accounts” may have to start its checks over.');
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('.orbit-confirm button')].find((b) => b.textContent === 'Push anyway')!.click());
    await waitFor(() => sent().length === 2, 'the second push');
    expect(sent()[1]).toMatchObject({ kind: 'push', overrideHold: true });
  });

  it('is offered to a team\'s admins and not to its members', async () => {
    serve(() => viewOf());
    for (const [role, offered] of [['ADMIN', true], ['MEMBER', false]] as const) {
      setAccounts([{ id: 'T', kind: 'TEAM', name: 'Acme', slug: 'acme', role, memberCount: 2, waitingCount: 0 }]);
      enterAccount({ id: 'T', kind: 'TEAM', name: 'Acme', slug: 'acme', role, memberCount: 2, waitingCount: 0 });
      await openDrawer();
      expect(!!host!.pushAnyway).toBe(offered);
    }
    setAccounts(null);
    enterAccount(null);
  });
});

describe('a missing git identity in the drawer', () => {
  it('asks under the refusal, sends set_identity, then the same commit again; a checkout changed meanwhile reads as stale', async () => {
    serve(() => viewOf());
    const finished = (body: MainCheckoutActionPost, result: Record<string, unknown>): MainCheckoutActionAnswer => ({
      requestId: body.requestId,
      status: 'finished',
      result: { requestId: body.requestId, kind: body.kind, root: '/root/orbit', finishedAt: new Date().toISOString(), ...result } as never,
    });
    let commits = 0;
    postMock.mockImplementation(async (_ws, body) => {
      if (body.kind === 'set_identity') return finished(body, { status: 'done', runnerName: 'orbit-hpc' });
      commits += 1;
      return commits === 1
        ? finished(body, { status: 'refused', code: 'GIT_IDENTITY_MISSING', branch: 'main', runnerName: 'orbit-hpc' })
        : finished(body, { status: 'refused', code: 'FINGERPRINT_STALE', branch: 'main', paths: ['src/api/client.ts'] });
    });
    await openDrawer();
    await act(async () => commitButton().click());
    await waitFor(() => !!document.querySelector('.mck-identity'), 'the identity form');
    expect(document.querySelector('.mck-drawer-foot .mck-result')?.textContent).toBe(
      "Nothing committed: git on orbit-hpc has no name or email for /root/orbit, so Orbit couldn't commit. " +
        'Nothing was changed. Add a name and email to continue.',
    );
    const [name, email] = [...document.querySelectorAll<HTMLInputElement>('.mck-identity input')];
    expect([name.value, email.value]).toEqual(['', '']);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(name, 'Ada Lovelace');
      name.dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(email, 'ada@example.com');
      email.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => document.querySelector<HTMLFormElement>('.mck-identity')!.requestSubmit());
    await waitFor(() => postMock.mock.calls.length === 3, 'the retried commit');
    await settle();

    const [first, set, again] = postMock.mock.calls.map((c) => c[1] as MainCheckoutActionPost);
    expect(set).toMatchObject({
      kind: 'set_identity', root: '/root/orbit', fingerprint: 'mc1:62325fb:a', name: 'Ada Lovelace', email: 'ada@example.com',
      initiatedFromSessionId: 'sess-1',
    });
    expect(set.files).toBeUndefined();
    // The same commit, under the fingerprint the person reviewed, as a new request.
    const { requestId: firstId, ...asked } = first;
    const { requestId: againId, ...retried } = again;
    expect(retried).toEqual(asked);
    expect(againId).not.toBe(firstId);
    expect(again.kind).toBe('commit');
    // The runner found the checkout changed since: the drawer's usual stale line (it reads the checkout again), and
    // nothing more to ask.
    await waitFor(() => !document.querySelector('.mck-identity'), 'the form to go');
    expect(document.querySelector('.mck-drawer-foot .mck-result')?.textContent).toBe(
      'Nothing committed: the main checkout changed since you looked (src/api/client.ts).',
    );
  });
});
