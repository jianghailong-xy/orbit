// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionLifecycleState, SessionRunState } from '@orbit/shared';
import { encodeId } from '../lib/idCodec';
import {
  RUN_AT_MOST,
  RUN_AUTOMATIC_HINT_PROJECT_BRANCH,
  RUN_COORDINATOR,
  RUN_NOT_SAVED,
  RUN_SAVE,
} from '../lib/projectStart';
import { ProjectDetailPage } from './ProjectsPage';

/**
 * How it runs on the project page, now that every project is Automatic: the coordinator's row is a
 * sentence with no switch (docs/mocks/all-projects-automatic ①), and the page draws a project read
 * that carries no `coordinatorEnabled` — the server may stop sending it — as well as one from a
 * server that still does, whatever it says.
 *
 * `fetch` is stubbed rather than the `api` module, exactly as ProjectsPage.status.test.tsx does it,
 * so what these assert is the REQUEST that leaves the client: the method, the path and the JSON
 * body. Two facts about that body are load-bearing and neither is visible from "the mutation was
 * called". `expectedConfigRevision`, without which two editors silently overwrite each other — and
 * the absence of anything else: neither `automatic` nor `coordinatorEnabled` is ever written.
 */
vi.mock('../components/ProjectDependencyGraph', async () => {
  const { createElement } = await import('react');
  return {
    ProjectDependencyGraph: () =>
      createElement('div', { 'data-testid': 'project-dependency-graph' }),
  };
});
const toast = { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));

const P1 = '0195c0de-0000-7000-8000-000000000001';
const PROJECT = encodeId(P1);
const WORKSPACE = encodeId('0195c0de-0000-7000-8000-0000000000a1');
const SESSION = encodeId('0195c0de-0000-7000-8000-0000000000b1');

/** The revision the block is drawn at, and therefore the one the write has to fence against. */
const REVISION = '7';

/** `GET /projects/:id`, with no `coordinatorEnabled`. `configRevision` is not an addition to the
 *  payload — the endpoint reads the row with `include`, so the column has always been on the wire. */
const detail = (over: Record<string, unknown> = {}) => ({
  id: P1,
  title: 'Website Revamp',
  status: 'OPEN',
  goal: 'Ship the new marketing site',
  instructions: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  _count: { tasks: 8 },
  tasksByStatus: { OPEN: 2, DONE: 3 },
  acceptanceCriteriaItems: [],
  maxConcurrentTasks: 3,
  configRevision: REVISION,
  // Started: How it runs is a started project's block — the start card sets it before then.
  startedAt: '2026-09-07T06:00:00.000Z',
  pausedAt: null,
  ...over,
});

/** A LIVE coordinator, so the card draws its body rather than a spinner or an alert. Nothing below
 *  turns on WHICH of the four states it is: How it runs is the project's, not the conversation's. */
const status = () => ({
  projectId: PROJECT,
  readAt: '2026-09-07T07:00:00.000Z',
  state: 'LIVE',
  coordination: {
    sessionId: SESSION,
    sessionIdAbsentReason: null,
    session: {
      id: SESSION,
      title: 'Coordinating Website Revamp',
      runStatus: 'AWAITING_INPUT',
      runState: SessionRunState.AWAITING_INPUT,
      lifecycleState: SessionLifecycleState.OPEN,
      filingState: 'OPEN',
      endReason: null,
      startedAt: '2026-09-07T06:48:00.000Z',
      finishedAt: null,
      completedAt: null,
      deletedAt: null,
      engineTurnActive: false,
      pendingApprovals: 0,
    },
    sessionAbsentReason: null,
    coordinatorGeneration: '1',
    workspaceId: WORKSPACE,
    workspaceIdAbsentReason: null,
    workspaceName: 'orbit-main',
    workspaceNameAbsentReason: null,
    agentId: WORKSPACE,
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
});

/** `GET /projects/:id/integration` — the other half of How it runs: where the tasks land. */
const integration = () => ({
  line: 'PROJECT_BRANCH',
  lineAbsentReason: null,
  ref: `project/${PROJECT}`,
  upstreamRef: 'main',
  source: 'EXPLICIT',
  locked: true,
  startedAt: '2026-09-07T05:00:00.000Z',
  mergeCheckCommand: 'npm test',
  mergeCheckCommandAbsentReason: null,
  mergeCheckTimeoutSeconds: null,
  escalationSeconds: 7200,
  commitsAheadOfUpstream: 2,
  commitsAheadOfUpstreamAbsentReason: null,
  lastUpstreamSyncAt: null,
  lastUpstreamSyncAbsentReason: 'NEVER_SYNCED',
  integratingCount: 0,
  queuedCount: 0,
  mergeCheckOnTip: 'PASSING',
  inFlight: null,
});

/** `GET /projects/:id/panorama` — the work overview beside it. */
const panorama = (ready: number) => ({
  buckets: {
    running: 0,
    ready,
    blocked: 0,
    awaitingVerification: 0,
    done: 1,
    failed: 0,
    cancelled: 0,
  },
  shape: { taskCount: ready + 1, edgeCount: 0, ratio: 0, maxDepth: 0, form: 'chain' },
});

const okJson = (body: unknown) =>
  ({ ok: true, status: 200, text: async () => JSON.stringify(body) }) as Response;
const failJson = (statusCode: number, body: unknown) =>
  ({ ok: false, status: statusCode, statusText: 'Error', json: async () => body }) as unknown as Response;

let fetchMock: ReturnType<typeof vi.fn>;

/** The reads How it runs depends on, and the project's own PATCH. Every other card on this page gets
 *  a 500 and says so where it stands — the state the panorama suite already pins. */
function serve(document: Record<string, unknown>, ready = 0) {
  fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    if (url === `/api/projects/${PROJECT}`) {
      return method === 'PATCH'
        ? okJson({ id: P1, ...(JSON.parse(String(init.body)) as object) })
        : okJson(document);
    }
    if (url === `/api/projects/${PROJECT}/coordinator/status`) return okJson(status());
    if (url === `/api/projects/${PROJECT}/integration`) return okJson(integration());
    if (url === `/api/projects/${PROJECT}/panorama`) return okJson(panorama(ready));
    return failJson(500, { message: `unstubbed endpoint: ${method} ${url}` });
  });
  vi.stubGlobal('fetch', fetchMock);
}

/** Only the writes — reading the project is not a change to it. */
const writes = (): Array<{ method: string; url: string; body: unknown }> =>
  fetchMock.mock.calls
    .map(([url, init]) => {
      const options = init as RequestInit | undefined;
      return {
        method: options?.method ?? 'GET',
        url: String(url),
        body: options?.body === undefined ? undefined : JSON.parse(String(options.body)),
      };
    })
    .filter((call) => call.method !== 'GET');

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // Node ≥24 defines its own `localStorage` on globalThis, and vitest's jsdom environment leaves
  // that one in place — where it is `undefined`, so the token read every request begins with
  // throws and the page renders as a load failure. Stubbed here for the same reason
  // `matchMedia` is: the runtime is missing something this page reads on every request.
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  });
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
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

async function tick(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Tick until `ready` holds, for up to twenty seconds rather than a fixed number of ticks. The
 *  project document, the coordinator status and the panorama each land on their own macrotask, and
 *  a loaded host does not deliver them on a schedule this file can count — so the bound is time,
 *  and it sits well inside the cases' timeout below: a block that never draws fails HERE, by name,
 *  rather than as a case vitest gave up on. */
async function waitFor(ready: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await tick();
  }
}

async function mount(): Promise<void> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/projects/${PROJECT}`]}>
          <Routes>
            <Route path="/projects/:id" element={<ProjectDetailPage />} />
            <Route path="/projects" element={<div>Projects</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await waitFor(() => coordinatorRow() !== undefined, 'How it runs to be drawn');
}

/** How it runs' coordinator row, by the label it is drawn with. */
const coordinatorRow = (): HTMLElement | undefined =>
  [...container.querySelectorAll<HTMLElement>('section[aria-label="How it runs"] .project-integration-setting')].find(
    (row) => row.querySelector('.project-integration-setting-label')?.textContent === RUN_COORDINATOR,
  );
const atMost = (): HTMLInputElement =>
  [...container.querySelectorAll<HTMLElement>('section[aria-label="How it runs"] .project-integration-setting')]
    .find((row) => row.querySelector('.project-integration-setting-label')?.textContent === RUN_AT_MOST)!
    .querySelector<HTMLInputElement>('input')!;

/** The block, so what it says is read where it is drawn and not from some other sentence elsewhere
 *  on the page. */
const blockText = (): string =>
  container.querySelector('section[aria-label="How it runs"]')?.textContent ?? '';
const coordinatorText = (): string =>
  container.querySelector('section[aria-label="Coordinator"]')?.textContent ?? '';
const saveButton = (): HTMLButtonElement | undefined =>
  [...container.querySelectorAll<HTMLButtonElement>('section[aria-label="How it runs"] button')].find(
    (button) => (button.textContent ?? '').trim() === RUN_SAVE,
  );

/** Type into At most the way the browser does: a change to the block, not yet a write. */
async function setAtMost(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(atMost(), value);
    atMost().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await tick();
}

/** Save, then wait for the request it makes to have actually left — every Save below is one
 *  write, and asserting its body before the mutation has run would read an empty list. */
async function save(): Promise<void> {
  await act(async () => {
    saveButton()!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await waitFor(() => writes().length > 0, 'the write the Save makes');
  await tick();
}

// Past the 5s default because each case mounts the WHOLE detail page through `act` on real timers,
// and the first mount on a loaded host takes several times that. Running out is not one red: vitest
// gives up on the case with its body still running, that body's `act()` calls overlap the next
// case's, and React's act scope is left unbalanced — later cases then queue renders that are never
// flushed and wait for a block that is never drawn. That is how one slow mount read as six reds.
describe('ProjectsPage — How it runs with no Automatic switch', { timeout: 60_000 }, () => {
  it('draws a project read without coordinatorEnabled: the coordinator’s row, its sentence, no switch', async () => {
    const document = detail();
    expect(document).not.toHaveProperty('coordinatorEnabled');
    serve(document);
    await mount();

    expect(coordinatorRow()!.textContent).toContain(RUN_AUTOMATIC_HINT_PROJECT_BRANCH);
    expect(container.querySelector('section[aria-label="How it runs"] [role="switch"]')).toBeNull();
    const body = blockText();
    expect(body).not.toContain('Automatic');
    // The summary opens with where the work lands.
    expect(container.querySelector('.project-run-settings-summary strong')?.textContent)
      .toBe(`A project branch · project/${PROJECT.slice(0, 5)}…`);
    // …and the coordinator card carries no switch either.
    expect(coordinatorText()).not.toContain('Automatic');
  });

  it('draws a read that still says coordinatorEnabled false the same way: there is nothing to turn on', async () => {
    serve(detail({ coordinatorEnabled: false }));
    await mount();

    expect(coordinatorRow()!.textContent).toContain(RUN_AUTOMATIC_HINT_PROJECT_BRANCH);
    expect(container.querySelector('section[aria-label="How it runs"] [role="switch"]')).toBeNull();
    expect(blockText()).not.toContain('Off');
    expect(container.textContent).not.toContain('Nothing here starts or asks on its own');
  });

  it('writes nothing until Save', async () => {
    serve(detail());
    await mount();
    expect(saveButton()!.disabled).toBe(true);
    await setAtMost('4');

    expect(writes()).toHaveLength(0);
    expect(saveButton()!.disabled).toBe(false);
  });

  it('a Save sends At most and its fence, and never `automatic` or `coordinatorEnabled`', async () => {
    serve(detail({ configRevision: '42' }));
    await mount();
    await setAtMost('4');
    await save();

    expect(writes()).toHaveLength(1);
    const write = writes()[0];
    expect(write.method).toBe('PATCH');
    expect(write.url).toBe(`/api/projects/${PROJECT}`);
    // The whole body, not a subset.
    expect(write.body).toEqual({ maxConcurrentTasks: 4, expectedConfigRevision: '42' });
    expect(write.body).not.toHaveProperty('automatic');
    expect(write.body).not.toHaveProperty('coordinatorEnabled');
  });

  it('shows the server’s own words when the project moved under the reader', async () => {
    serve(detail());
    // The read stays as served; only the write is refused, which is the shape of the race this
    // fence exists for: something else wrote the authorization set after this page read it.
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
      if (url === `/api/projects/${PROJECT}` && init.method === 'PATCH') {
        return failJson(409, {
          code: 'STALE_CONFIG_REVISION',
          message:
            'this project is at configRevision 9, not 7 — its coordination settings changed after you read them, so nothing was written',
        });
      }
      return base(url, init);
    });
    await mount();
    await setAtMost('4');
    await save();

    await waitFor(
      () => (container.textContent ?? '').includes(RUN_NOT_SAVED),
      'the refusal the server answered with',
    );
    const page = container.textContent ?? '';
    expect(page).toContain(RUN_NOT_SAVED);
    expect(page).toContain('its coordination settings changed after you read them');
    // Refused means nothing was written, and the reader's change is still there to send again once
    // they have seen the project as it now stands.
    expect(saveButton()!.disabled).toBe(false);
  });
});
