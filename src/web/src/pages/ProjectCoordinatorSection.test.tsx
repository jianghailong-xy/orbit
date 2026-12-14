// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { SessionLifecycleState, SessionRunState } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoordinatorStatus } from '../components/ProjectCoordinatorCard';
import { encodeId } from '../lib/idCodec';
import { ProjectCoordinatorSection } from './ProjectsPage';
import { ToastViewport } from '../components/ToastViewport';
import { clearToasts } from '../lib/toastStore';

/**
 * What each press on the coordinator card COSTS — the half of this surface the card itself cannot
 * have.
 *
 * `ProjectCoordinatorCard.test.tsx` asserts what the four states put on screen from a payload
 * handed straight in; that file mocks nothing and presses nothing, on purpose. Everything below is
 * the part a static render cannot reach: the request a press makes, where it navigates to, and the
 * two answers that change what the reader is offered next.
 *
 * A real DOM rather than `react-dom/server`, for the reason the assembly suite uses one: a button
 * has to actually be pressed for what it does to mean anything.
 */
vi.mock('../api', async (importOriginal) => {
  const api = vi.fn();
  return {
    // `ApiError` real, because the refusal branch turns on `instanceof` plus a status and a code:
    // a stand-in class here would let it pass against a shape the client never throws.
    ...(await importOriginal<typeof import('../api')>()),
    api,
    restoreSession: vi.fn(),
    // Change's two session doors, through the same mock so a case sees every request in one place.
    getSessionMoveTargets: (sessionId: string) => api(`/sessions/${sessionId}/move-targets`),
    moveSession: (sessionId: string, body: { folderId: string | null; workspaceId?: string }) =>
      api(`/sessions/${sessionId}/move`, { method: 'POST', body: { folderId: body.folderId, ...(body.workspaceId ? { workspaceId: body.workspaceId } : {}) } }),
  };
});
const { api, ApiError } = await import('../api');
const apiMock = vi.mocked(api);

const PROJECT = encodeId('0195c0de-0000-7000-8000-000000000001');
/** The session the project document POINTS at — stale by construction in the trashed case. */
const POINTER = encodeId('0195c0de-0000-7000-8000-0000000000b1');
/** The session the SERVER hands back. A different id, which is the whole point of the POST. */
const SERVED = encodeId('0195c0de-0000-7000-8000-0000000000b2');

const READ_AT = '2026-08-24T07:00:00.000Z';

/** A LIVE payload waiting on the reader: the pointer resolves and the card offers a direct reply. */
function liveStatus(): CoordinatorStatus {
  return {
    projectId: PROJECT,
    readAt: READ_AT,
    state: 'LIVE',
    coordination: {
      sessionId: POINTER,
      sessionIdAbsentReason: null,
      session: {
        id: POINTER,
        title: 'Coordinating Website Revamp',
        runStatus: 'AWAITING_INPUT',
        runState: SessionRunState.AWAITING_INPUT,
        lifecycleState: SessionLifecycleState.OPEN,
        filingState: 'OPEN',
        endReason: null,
        startedAt: '2026-08-24T06:48:00.000Z',
        finishedAt: null,
        completedAt: null,
        deletedAt: null,
        engineTurnActive: false,
        pendingApprovals: 0,
      },
      sessionAbsentReason: null,
      coordinatorGeneration: '1',
      workspaceId: '3CuIHiSJZBQ7nLVUwc7ekz',
      workspaceIdAbsentReason: null,
      workspaceName: 'orbit-main',
      workspaceNameAbsentReason: null,
      agentId: '3CuIHiSJZBQ7nLVUwc7ekz',
      agentIdAbsentReason: null,
      agentName: 'orbit',
      agentNameAbsentReason: null,
    },
    openability: {
      canOpen: true,
      willCreate: false,
      refusalCode: null,
      refusalDetail: null,
      refusalCodeAbsentReason: 'NOTHING_REFUSES',
      requiredAction: null,
      requiredActionAbsentReason: 'NOTHING_REFUSES',
      landing: {
        workspaceId: null,
        workspaceIdAbsentReason: 'COORDINATOR_ALREADY_LIVE',
        workspaceName: null,
        workspaceNameAbsentReason: 'COORDINATOR_ALREADY_LIVE',
        agentId: null,
        agentName: null,
        fixed: true,
      },
    },
  };
}

/** The conversation the pointer resolves to is over — somebody Completed it. Still LIVE, because
 *  the four states describe the POINTER and this one leads somewhere reachable. */
function completedStatus(): CoordinatorStatus {
  const s = liveStatus();
  return {
    ...s,
    coordination: {
      ...s.coordination,
      session: {
        ...s.coordination.session!,
        lifecycleState: SessionLifecycleState.COMPLETED,
        filingState: 'ARCHIVED',
        completedAt: '2026-08-24T06:52:00.000Z',
      },
    },
  };
}

/** The workspace this project is tied to is disabled: the read already says no press can win. */
function unavailableStatus(): CoordinatorStatus {
  const s = liveStatus();
  return {
    ...s,
    state: 'UNAVAILABLE',
    openability: {
      ...s.openability,
      canOpen: false,
      refusalCode: 'COORDINATOR_UNAVAILABLE',
      refusalDetail: 'WORKSPACE_DISABLED',
      refusalCodeAbsentReason: null,
      requiredAction:
        "Enable workspace orbit-main, or rebind this project's coordination workspace, then open the coordinator again.",
      requiredActionAbsentReason: null,
    },
  };
}

/** Never opened, and nothing to borrow: no task in this project has an assignee, so the read
 *  already knows an empty-bodied press would 400. */
function nowhereToOpenStatus(): CoordinatorStatus {
  const s = liveStatus();
  return {
    ...s,
    state: 'NEVER_OPENED',
    coordination: {
      ...s.coordination,
      sessionId: null,
      sessionIdAbsentReason: 'COORDINATOR_NEVER_OPENED',
      session: null,
      sessionAbsentReason: 'COORDINATOR_NEVER_OPENED',
      coordinatorGeneration: '0',
      workspaceId: null,
      workspaceIdAbsentReason: 'NO_COORDINATION_WORKSPACE',
      workspaceName: null,
      workspaceNameAbsentReason: 'NO_COORDINATION_WORKSPACE',
      agentId: null,
      agentIdAbsentReason: 'NO_COORDINATOR_AGENT',
      agentName: null,
      agentNameAbsentReason: 'NO_COORDINATOR_AGENT',
    },
    openability: {
      canOpen: false,
      willCreate: true,
      refusalCode: 'NO_LANDING_WORKSPACE',
      refusalDetail: 'NO_TASK_ASSIGNEE',
      refusalCodeAbsentReason: null,
      requiredAction:
        'no workspace to open the coordinator in — none of this project\u2019s tasks has an assignee to borrow one from. Assign a task, or pass workspaceId.',
      requiredActionAbsentReason: null,
      landing: {
        workspaceId: null,
        workspaceIdAbsentReason: 'LANDING_REFUSED',
        workspaceName: null,
        workspaceNameAbsentReason: 'LANDING_REFUSED',
        agentId: null,
        agentName: null,
        fixed: false,
      },
    },
  };
}

/** The same status with no workspace bound to the coordination: Start has no New Session page to
 *  open, so it falls back to the replace dialog. */
function unbound(s: CoordinatorStatus): CoordinatorStatus {
  return {
    ...s,
    coordination: { ...s.coordination, workspaceId: null, workspaceIdAbsentReason: 'NO_COORDINATION_WORKSPACE' },
  };
}

let container: HTMLDivElement;
let root: Root;
/** The route the section navigated to, read off the router rather than off a spy: what matters is
 *  where a reader ENDS UP, not which function was called with what. */
let landedOn = '';
let landedSearch = '';

function Probe() {
  const location = useLocation();
  landedOn = location.pathname;
  landedSearch = location.search;
  return null;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  apiMock.mockReset();
  landedOn = '';
  landedSearch = '';
  // The dialogs and the select subscribe to breakpoints on mount, and jsdom ships no matchMedia.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  // The Select's dropdown measures itself before it will paint a single option, and jsdom ships
  // no ResizeObserver. Inert: nothing here is about where the list lands, only what is in it.
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(async () => {
  await act(async () => {
    clearToasts();
    root.unmount();
  });
  container.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function mount(node: ReactElement): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/projects/x']}>
          <Routes>
            <Route path="*" element={node} />
          </Routes>
          <Probe />
          {/* The toast surface: without it the one sentence a replaced conversation has to
              produce would go nowhere — silently. */}
          <ToastViewport />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

/** React Query answers on a macrotask, and the toast layer paints on another. */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** The read half: the section's one read is the coordinator status. */
const read = (_path: string, status: CoordinatorStatus) => Promise.resolve(status) as Promise<never>;

/** Answer each read with the payload its own endpoint serves, and every write with `write`. */
function serve(status: CoordinatorStatus, write?: (path: string) => Promise<unknown>) {
  apiMock.mockImplementation((path: string, init?: unknown) => {
    if (!init) return read(path, status);
    return (write?.(path) ?? Promise.reject(new Error(`unstubbed write: ${path}`))) as Promise<never>;
  });
}

const section = (): ReactElement => (
  <ProjectCoordinatorSection projectId={PROJECT} layout="desktop" openTaskCount={2} />
);

/** Every button on the card and the alerts under it, by the words on it. */
const buttonLabels = (): string[] =>
  [...container.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim());

/** The same press, over the WHOLE document: a menu and a confirm dialog are portals, and a
 *  container-scoped query cannot see either. `container` is inside `document.body`, so this finds
 *  the card's own buttons too. */
async function pressAny(label: RegExp): Promise<void> {
  // Buttons AND menu items: a menu row is a `[role=menuitem]`, not a button, so a query for
  // `button` alone reports "no such control" about something plainly on screen.
  const target = [...document.body.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
    (el) => label.test((el.textContent ?? '').trim()),
  );
  expect(target, `a control matching ${label} anywhere on the page`).toBeTruthy();
  await act(async () => {
    target!.click();
  });
  await settle();
}

/** The caret beside the lead press. Found by its label rather than its glyph, which is an icon. */
async function openCoordinatorMenu(): Promise<void> {
  const caret = container.querySelector<HTMLButtonElement>('[aria-label="More coordinator actions"]');
  expect(caret, 'the card draws a caret beside its lead press').toBeTruthy();
  await act(async () => {
    caret!.click();
  });
  await settle();
}

/** A mouse press as a browser delivers it — pointer and mouse down and up, then the click — which a
 *  list option needs before it takes a click as a choice rather than a keyboard activation. */
async function pressLikeAMouse(el: HTMLElement): Promise<void> {
  await act(async () => {
    const init = { bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', init));
    el.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
  });
  await settle();
}

/** Open the open dialog's workspace picker and pick the workspace by name. */
async function pickWorkspace(name: string, what: string): Promise<void> {
  const picker = document.querySelector<HTMLElement>('[role="dialog"] [role="combobox"]');
  expect(picker, 'the dialog draws a workspace picker').toBeTruthy();
  await act(async () => {
    picker!.click();
  });
  await settle();
  const option = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((o) =>
    (o.textContent ?? '').includes(name),
  );
  expect(option, what).toBeTruthy();
  await pressLikeAMouse(option!);
}

async function press(label: RegExp): Promise<void> {
  const button = [...container.querySelectorAll('button')].find((b) =>
    label.test((b.textContent ?? '').trim()),
  );
  expect(button, `a button matching ${label}`).toBeTruthy();
  await act(async () => {
    button!.click();
  });
  await settle();
}

describe('ProjectCoordinatorSection — what a press costs', () => {
  it('opens through the SERVER and follows the id it answers with, not the pointer it was drawn from', async () => {
    const posts: Array<[string, unknown]> = [];
    serve(liveStatus(), (path) => {
      posts.push([path, apiMock.mock.calls.at(-1)?.[1]]);
      return Promise.resolve({ sessionId: SERVED, created: false, workspaceId: 'w1' });
    });
    await mount(section());

    // The card was drawn from a payload that names POINTER, and the card says so.
    expect(container.innerHTML).toContain('Coordinating Website Revamp');

    await press(/^Open coordinator$/);

    // One write, to the resolve-or-create door, with the empty body that lets the server pick.
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toBe(`/projects/${PROJECT}/coordinator`);
    expect(posts[0][1]).toEqual({ method: 'POST', body: {} });

    // ...and the reader lands on what the SERVER answered. Following the pointer instead is how a
    // press used to land inside Trash: the server is the half of this that repairs a stale one.
    expect(landedOn).toBe(`/sessions/${SERVED}`);
    expect(landedOn).not.toBe(`/sessions/${POINTER}`);
  });

  it.each([
    ['completed', completedStatus],
    ['still open', liveStatus],
  ])('Start on a %s coordinator opens the New Session page as the project\'s next one, and sends nothing', async (_, status) => {
    // Board coordinator-replace-model ⑦: what the new one runs on, and what it hears first, are
    // picked on the New Session page; the replace is sent from there.
    const posts: string[] = [];
    serve(status(), (path) => {
      posts.push(path);
      return Promise.resolve({ sessionId: SERVED, created: true, workspaceId: 'w1' });
    });
    await mount(section());

    await openCoordinatorMenu();
    await pressAny(/Start a new coordinator/);

    expect(posts).toEqual([]);
    // No question first, even for an open conversation: the page's banner says the send completes it.
    expect(document.body.textContent).not.toMatch(/Complete this conversation/i);
    expect(landedOn).toBe('/workspaces/3CuIHiSJZBQ7nLVUwc7ekz/new');
    expect(new URLSearchParams(landedSearch).get('intent')).toBe('coordinator');
    expect(new URLSearchParams(landedSearch).get('coordinatorFor')).toBe(PROJECT);
  });

  it('replaces a completed coordinator through the door that replaces, never the one that resolves', async () => {
    const posts: Array<[string, unknown]> = [];
    serve(unbound(completedStatus()), (path) => {
      posts.push([path, apiMock.mock.calls.at(-1)?.[1]]);
      return Promise.resolve({ sessionId: SERVED, created: true, workspaceId: 'w1' });
    });
    await mount(section());

    // Behind the caret, and only there: the card's lead press is Open in every state.
    expect(buttonLabels()).not.toContain('Start a new coordinator');
    await openCoordinatorMenu();
    await pressAny(/Start a new coordinator/);

    // A dialog first, but not the one that ENDS something: this conversation was already over. It
    // asks what the new one runs on (board coordinator-replace-model), and sends nothing yet.
    expect(document.body.textContent).not.toMatch(/Complete this conversation/i);
    expect(posts).toEqual([]);
    await pressAny(/^Start a new coordinator$/);

    // The distinction this endpoint exists for: `/coordinator` would have RESOLVED, handing back
    // the completed conversation the reader is trying to leave, and reported `created: false`.
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toBe(`/projects/${PROJECT}/coordinator/replace`);
    expect(posts[0][1]).toEqual({ method: 'POST', body: {} });

    expect(landedOn).toBe(`/sessions/${SERVED}`);
    // No warning: an empty conversation is what this press asked for, and the card said so first.
    expect(document.body.textContent ?? '').not.toMatch(/did not come with it/i);
  });

  it('opens the completed conversation without replacing it', async () => {
    const posts: string[] = [];
    serve(completedStatus(), (path) => {
      posts.push(path);
      return Promise.resolve({ sessionId: POINTER, created: false, workspaceId: 'w1' });
    });
    await mount(section());

    await press(/^Open coordinator$/);

    // Reading what was decided is still one press, and it goes to the resolve-or-create door.
    expect(posts).toEqual([`/projects/${PROJECT}/coordinator`]);
    expect(landedOn).toBe(`/sessions/${POINTER}`);
  });

  it('says which press failed, and a second press retries THAT one', async () => {
    const posts: string[] = [];
    serve(unbound(completedStatus()), (path) => {
      posts.push(path);
      return Promise.reject(
        new ApiError(
          'this project’s coordinator changed while one was being opened for it — try again',
          409,
        ),
      );
    });
    await mount(section());

    await openCoordinatorMenu();
    await pressAny(/Start a new coordinator/);
    await pressAny(/^Start a new coordinator$/);

    // Named for the press that was made, in the dialog that made it. "Coordinator could not be
    // opened" would send the reader looking for a problem with a conversation that opens perfectly well.
    expect(document.body.textContent).toContain('A new coordinator could not be started');
    expect(document.body.textContent).toContain('try again');
    // Not the landing repair: nothing is wrong with the workspace here.
    expect(buttonLabels()).not.toContain('Rebind workspace…');

    // ...and pressing again re-presses the REPLACEMENT. Sending it to the resolve-or-create door
    // would answer a failed replacement by opening the conversation it was trying to leave.
    await pressAny(/^Start a new coordinator$/);
    expect(posts).toEqual([
      `/projects/${PROJECT}/coordinator/replace`,
      `/projects/${PROJECT}/coordinator/replace`,
    ]);
  });

  it('asks before it ends a conversation that is still open, and says what the press does', async () => {
    const posts: string[] = [];
    serve(unbound(liveStatus()), (path) => {
      posts.push(path);
      return Promise.resolve({ sessionId: SERVED, created: true, workspaceId: 'w1' });
    });
    await mount(section());

    await openCoordinatorMenu();
    await pressAny(/Start a new coordinator/);

    // Nothing has been sent yet: the press that ends a live conversation is a question first.
    expect(posts).toEqual([]);
    expect(document.body.textContent).toMatch(/Complete this conversation and start a new coordinator/i);
    // The dialog says what happens rather than asking whether the reader is sure, and its safe
    // answer is the one that keeps the conversation.
    expect(document.body.textContent).toMatch(/stays readable/i);

    await pressAny(/Complete and start a new one/);
    expect(posts).toEqual([`/projects/${PROJECT}/coordinator/replace`]);
    expect(landedOn).toBe(`/sessions/${SERVED}`);
  });

  it('keeps the coordinator when the question is answered the other way', async () => {
    const posts: string[] = [];
    serve(unbound(liveStatus()), (path) => {
      posts.push(path);
      return Promise.resolve({ sessionId: SERVED, created: true, workspaceId: 'w1' });
    });
    await mount(section());

    await openCoordinatorMenu();
    await pressAny(/Start a new coordinator/);
    await pressAny(/Keep this coordinator/);

    // The negative control the confirm exists for: a dialog that sent the request anyway would
    // pass every assertion in the case above.
    expect(posts).toEqual([]);
    expect(landedOn).toBe('/projects/x');
  });

  it('says a replaced conversation did not come with it — and only when one was replaced', async () => {
    // Bound before the press (`sessionId` is set) and `created` true after it: the server did not
    // reuse the conversation the card was showing, it opened a different one.
    serve(liveStatus(), () =>
      Promise.resolve({ sessionId: SERVED, created: true, workspaceId: 'w1' }),
    );
    await mount(section());
    await press(/^Open coordinator$/);

    expect(landedOn).toBe(`/sessions/${SERVED}`);
    // Said somewhere that survives the navigation — the page it was pressed on is gone.
    const notice = document.body.textContent ?? '';
    expect(notice).toMatch(/NEW coordinator conversation/i);
    expect(notice).toMatch(/history did not come with it/i);
  });

  it('stays quiet when the same conversation was handed back', async () => {
    serve(liveStatus(), () =>
      Promise.resolve({ sessionId: SERVED, created: false, workspaceId: 'w1' }),
    );
    await mount(section());
    await press(/^Open coordinator$/);

    expect(landedOn).toBe(`/sessions/${SERVED}`);
    expect(document.body.textContent ?? '').not.toMatch(/did not come with it/i);
  });

  it('says nothing about a replacement on a FIRST coordinator, which replaced nothing', async () => {
    // `created` is true here too — and it is the only thing that is. Nothing was bound, so nothing
    // was lost, and the sentence would be a lie about a conversation that never existed.
    const first = liveStatus();
    first.state = 'NEVER_OPENED';
    first.coordination.sessionId = null;
    first.coordination.sessionIdAbsentReason = 'COORDINATOR_NEVER_OPENED';
    first.coordination.session = null;
    first.coordination.sessionAbsentReason = 'COORDINATOR_NEVER_OPENED';
    first.openability.landing = {
      workspaceId: '3CuIHiSJZBQ7nLVUwc7ekz',
      workspaceIdAbsentReason: null,
      workspaceName: 'orbit-main',
      workspaceNameAbsentReason: null,
      agentId: null,
      agentName: null,
      fixed: false,
    };
    serve(first, () => Promise.resolve({ sessionId: SERVED, created: true, workspaceId: 'w1' }));
    await mount(section());
    await press(/Start coordinator/);

    expect(landedOn).toBe(`/sessions/${SERVED}`);
    expect(document.body.textContent ?? '').not.toMatch(/did not come with it/i);
  });

  it('offers a repair, never a Retry, when the press is refused with COORDINATOR_UNAVAILABLE', async () => {
    serve(liveStatus(), () =>
      Promise.reject(
        new ApiError(
          "Rebind this project's coordination workspace, then open the coordinator again.",
          409,
          'COORDINATOR_UNAVAILABLE',
        ),
      ),
    );
    await mount(section());
    await press(/^Open coordinator$/);

    // The server's own sentence, and the write it names...
    expect(container.textContent).toMatch(/rebind this project/i);
    expect(buttonLabels()).toContain('Change workspace…');
    // ...and NOT a Retry. The refusal is a property of committed rows: the same press returns the
    // same 409 forever, so an affordance that only repeats it is an affordance that cannot work.
    expect(buttonLabels().some((l) => /^Retry$/i.test(l))).toBe(false);
    // Nowhere near the destination either — a refused press navigates to nothing.
    expect(landedOn).toBe('/projects/x');
  });

  it('keeps Retry for a failure that a second press really could answer', async () => {
    // 503, no code: the server did not refuse this request, it failed to answer it. Pressing again
    // is exactly the right thing to offer — which is what makes the case above a decision.
    serve(liveStatus(), () => Promise.reject(new ApiError('Service Unavailable', 503)));
    await mount(section());
    await press(/^Open coordinator$/);

    expect(container.textContent).toContain('Service Unavailable');
    expect(buttonLabels().some((l) => /^Retry$/i.test(l))).toBe(true);
    expect(buttonLabels().some((l) => /Rebind/i.test(l))).toBe(false);
  });

  // The move-targets answer Change reads for the standing conversation: one workspace the conversation
  // can go to, one only a new coordinator can open in, one nothing can.
  const changeTargets = {
    workspaceId: '3CuIHiSJZBQ7nLVUwc7ekz', folderId: null, folders: [], reason: null, needsEnd: false,
    branch: null, changedFiles: 0, unmergedFiles: 0, mergeTarget: null,
    coordinates: { projectId: PROJECT, title: 'Website Revamp' },
    targets: [
      { workspaceId: 'w-move', name: 'orbit-prod', provider: 'claude', runnerId: 'r-1', runnerName: 'workstation-gpu',
        runnerOnline: true, workDir: '/srv/prod', reason: null, conversation: 'continues', folders: [], startsCoordinator: true },
      { workspaceId: 'w-other', name: 'orbit-spare', provider: 'codex', runnerId: 'r-2', runnerName: 'wikova',
        runnerOnline: true, workDir: '/srv/spare', reason: 'Codex keeps this conversation on workstation-gpu',
        conversation: 'rebuilt', folders: [], startsCoordinator: true },
      { workspaceId: 'w-off', name: 'orbit-off', provider: 'claude', runnerId: 'r-1', runnerName: 'workstation-gpu',
        runnerOnline: true, workDir: '/srv/off', reason: 'This workspace is disabled.', conversation: 'continues',
        folders: [], startsCoordinator: false },
    ],
  };

  /** Mounts the section over `status`, opens Change and picks the row named `name`. */
  async function changeTo(status: CoordinatorStatus, press: RegExp, name: string, writes: Array<[string, unknown]>) {
    serve(status);
    await mount(section());
    apiMock.mockImplementation((path: string, init?: unknown) => {
      if (path === `/sessions/${POINTER}/move-targets`) return Promise.resolve(changeTargets) as Promise<never>;
      if (!init) return read(path, status);
      writes.push([path, init]);
      if (path.endsWith('/move')) return Promise.resolve({ id: POINTER, workspaceId: 'w-move', folderId: null }) as Promise<never>;
      return Promise.resolve({ sessionId: SERVED, created: true, workspaceId: 'w-other' }) as Promise<never>;
    });
    await pressAny(press);
    await settle();
    const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button.move-dialog-option')];
    const off = rows.find((b) => (b.textContent ?? '').includes('orbit-off'));
    expect(off?.disabled, 'a workspace nothing can open in is greyed').toBe(true);
    expect(off?.textContent).toContain('This workspace is disabled.');
    const row = rows.find((b) => (b.textContent ?? '').includes(name));
    expect(row, `${name} is offered`).toBeTruthy();
    await act(async () => {
      row!.click();
    });
    await settle();
  }

  const dialogButton = (label: RegExp): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('[role="dialog"] button, [role="alertdialog"] button')].find((b) =>
      label.test((b.textContent ?? '').trim()),
    );

  it('starts the next coordinator elsewhere rather than retrying, from a read that already says no press can win', async () => {
    const writes: Array<[string, unknown]> = [];
    await changeTo(unavailableStatus(), /^Change workspace…$/, 'orbit-spare', writes);

    // The conversation cannot come along, and the question says why before anything else.
    expect(document.body.textContent).toContain('Coordinate This project from orbit-spare?');
    expect(document.body.textContent).toContain('This conversation can’t come along: Codex keeps this conversation on workstation-gpu.');
    expect(dialogButton(/^Move conversation$/), 'nothing offers to move what cannot go').toBeUndefined();
    const ok = dialogButton(/^Complete and start in orbit-spare$/);
    expect(ok, 'the only way there is a new start').toBeTruthy();
    await act(async () => {
      ok!.click();
    });
    await settle();

    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe(`/projects/${PROJECT}/coordinator/replace`);
    expect(writes[0][1]).toEqual({ method: 'POST', body: { workspaceId: 'w-other' } });
    expect(landedOn).toBe(`/sessions/${SERVED}`);
  });

  it('moves the conversation itself where it can come along, into no folder', async () => {
    const writes: Array<[string, unknown]> = [];
    await changeTo(liveStatus(), /^Change$/, 'orbit-prod', writes);

    expect(document.body.textContent).toContain('Coordinate This project from orbit-prod?');
    expect(dialogButton(/^Start a new one there$/), 'a new start is still offered').toBeTruthy();
    const move = dialogButton(/^Move conversation$/);
    expect(move).toBeTruthy();
    await act(async () => {
      move!.click();
    });
    await settle();

    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe(`/sessions/${POINTER}/move`);
    expect(writes[0][1]).toEqual({ method: 'POST', body: { folderId: null, workspaceId: 'w-move' } });
  });

  // The mirror of the test above, and the one place the two doors onto the landing column must not
  // be confused: a project that has never opened a coordinator is not repaired by RECORDING a
  // landing — that leaves it naming a workspace with no conversation in it. The choice rides along
  // with the open instead.
  it('opens a FIRST coordinator in the workspace the reader names, rather than recording a landing first', async () => {
    const writes: Array<[string, unknown]> = [];
    apiMock.mockImplementation((path: string, init?: unknown) => {
      if (path === '/workspaces') {
        return Promise.resolve([
          { id: 'w-other', name: 'orbit-spare' },
          { id: '3CuIHiSJZBQ7nLVUwc7ekz', name: 'orbit-main' },
        ]) as Promise<never>;
      }
      if (!init) return read(path, nowhereToOpenStatus());
      writes.push([path, init]);
      return Promise.resolve({ sessionId: SERVED, created: true, workspaceId: 'w-other' }) as Promise<never>;
    });
    await mount(section());

    // Nothing to press that would 400, and nothing that sends the reader away to assign a task.
    expect(buttonLabels().some((l) => /Choose a workspace/.test(l))).toBe(true);
    expect(buttonLabels().some((l) => /^Start coordinator$/.test(l))).toBe(false);

    await press(/Choose a workspace/);
    expect(document.body.textContent).toContain('Choose the coordination workspace');
    // Said where the decision is made: it is not final, the coordinator can be moved later.
    expect(document.body.textContent).toMatch(/You can move it to another workspace later/);

    await pickWorkspace('orbit-spare', 'the workspaces this owner has are offered');

    const ok = [...document.querySelectorAll('[role="dialog"] button')].find((b) =>
      /Start coordinator here/.test((b.textContent ?? '').trim()),
    );
    expect(ok, 'the dialog confirms by opening the coordinator').toBeTruthy();
    await act(async () => {
      (ok as HTMLElement).click();
    });
    await settle();

    // ONE write, and it is the open — carrying the name, so the landing and the conversation are
    // bound by the same statement. A rebind here would be a second write and a worse state.
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe(`/projects/${PROJECT}/coordinator`);
    expect(writes[0][1]).toEqual({ method: 'POST', body: { workspaceId: 'w-other' } });
    expect(landedOn).toBe(`/sessions/${SERVED}`);
    // It replaced nothing — this project never had a coordinator to lose.
    expect(document.body.textContent ?? '').not.toMatch(/did not come with it/i);
  });
});
