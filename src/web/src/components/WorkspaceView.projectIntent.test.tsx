// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeId } from '../lib/idCodec';
import type { Runner } from './TasksSidePanel';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: vi.fn() };
});

const { api } = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');

const RUNNER_ID = '0195c0de-0000-7000-8000-000000000011';
const WORKSPACE_ID = '0195c0de-0000-7000-8000-000000000012';
const NEW_SESSION_PATH = `/workspaces/${WORKSPACE_ID}/new`;
const RUNNER = {
  id: RUNNER_ID,
  name: 'mac-01',
  online: true,
  maxConcurrent: 2,
  activeSessions: 0,
  engines: [
    { engine: 'claude', installed: true, auth: 'yes' },
    { engine: 'codex', installed: true, auth: 'yes' },
    { engine: 'kimi', installed: true, auth: 'yes' },
  ],
} satisfies Runner;

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

function mountedContainer(): HTMLDivElement {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
}

async function waitForUi(assertion: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(assertion, { timeout: 8_000, interval: 20 });
  });
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  });
  apiMock.mockReset();
  apiMock.mockImplementation((path: string) => {
    if (path === '/users/me') {
      return Promise.resolve({
        id: 'user-1',
        email: 'reader@example.com',
        name: 'Reader',
        createdAt: '2026-01-01T00:00:00Z',
        preferences: { defaultEffort: 'high' },
      }) as Promise<never>;
    }
    if (path === '/providers' || path === '/providers/pools' || path === '/session-tags' || path === '/session-folders') {
      return Promise.resolve([]) as Promise<never>;
    }
    if (path === '/workspaces') {
      return Promise.resolve([
        {
          // The server's spelling: the web asks for public ids, so the route's id resolves to this one.
          id: encodeId(WORKSPACE_ID),
          name: 'orbit',
          runnerId: RUNNER_ID,
          createdAt: '2026-01-01T00:00:00Z',
          lastProvider: 'claude',
          effort: 'high',
        },
      ]) as Promise<never>;
    }
    if (path.startsWith('/sessions?')) return Promise.resolve([]) as Promise<never>;
    return Promise.reject(new Error(`unstubbed endpoint: ${path}`));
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
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value: () => {},
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: () => {},
  });
});

afterEach(async () => {
  const mountedRoot = root;
  const mountedClient = client;
  const mountedNode = container;
  root = null;
  client = null;
  container = null;
  try {
    if (mountedRoot) await act(async () => mountedRoot.unmount());
  } finally {
    try {
      if (mountedClient) {
        await mountedClient.cancelQueries();
        mountedClient.clear();
      }
    } finally {
      mountedNode?.remove();
      delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      vi.unstubAllGlobals();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    }
  }
});

async function mount(entry: string, expectedTitle: string): Promise<void> {
  const nextClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  const nextContainer = document.createElement('div');
  const nextRoot = createRoot(nextContainer);
  client = nextClient;
  container = nextContainer;
  root = nextRoot;
  document.body.appendChild(nextContainer);
  await act(async () => {
    nextRoot.render(
      <QueryClientProvider client={nextClient}>
        <MemoryRouter initialEntries={[entry]}>
          <WorkspaceView runner={RUNNER} />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await waitForUi(() => {
    // An ordinary new session's hero is the engine alone, with no title or instruction line under it.
    if (expectedTitle === 'Start a new session') {
      expect(nextContainer.querySelector('.np-card')).toBeTruthy();
      expect(nextContainer.querySelector('.np-title')).toBeNull();
    } else {
      expect(nextContainer.querySelector('.np-title')?.textContent).toBe(expectedTitle);
    }
  });
}

const one = (selector: string): HTMLElement => {
  const element = mountedContainer().querySelector<HTMLElement>(selector);
  expect(element, selector).toBeTruthy();
  return element!;
};

// No local budget: the case budget is the suite's (vite.config.ts, 30s) and `--testTimeout` moves
// it. The `{ timeout: 12_000 }` that used to sit here was a ceiling no flag could raise, and this
// file's mount alone runs ~6.4s on a modestly loaded host — a busy one red it on wall clock alone.
describe('New Session project intent', () => {
  it('renders the intent strip and project hero when the compose route carries ?intent=project', async () => {
    await mount(`${NEW_SESSION_PATH}?intent=project`, 'Start a new project');

    expect(one('.np-title').textContent).toBe('Start a new project');
    expect(one('.np-sub').textContent).toBe(
      'Describe what you want done — define the goal, acceptance criteria, and task breakdown together.',
    );
    const intent = one('.composer-project-intent');
    expect(intent.querySelector('b')?.textContent).toBe('◧ This will create a new project');
    expect(intent.querySelector('span')?.textContent).toBe(
      '— Describe the outcome you want; Orbit will read the repository before working out the plan with you',
    );
    expect(intent.querySelectorAll('button[aria-label="Dismiss project intent"]')).toHaveLength(1);
    // A project names its workspace and no folder.
    await waitForUi(() => expect(one('.np-place button[aria-label="Runs in: orbit"]')).toBeTruthy());
    expect(container?.querySelector('.np-place-slash')).toBeNull();
  });

  it('uses the empty-state hierarchy when the route has no intent', async () => {
    await mount(NEW_SESSION_PATH, 'Start a new session');

    expect(mountedContainer().textContent).not.toContain('Send a task to get started.');
    // docs/mocks/new-session-top: the model is the composer's to say, where it runs is said under the
    // engine, and a wide window's draft has no header above them.
    expect(container?.querySelector('.np-current-model')).toBeNull();
    await waitForUi(() => expect(one('.np-place button[aria-label="Runs in: orbit"]')).toBeTruthy());
    expect(container?.querySelector('.workspace-header')).toBeNull();
    expect(container?.querySelector('.composer-project-intent')).toBeNull();
    expect(container?.querySelector('.np-title')).toBeNull();
    expect(container?.querySelector('.np-sub')).toBeNull();
  });

  it('dismisses into the ordinary New Session route and framing', async () => {
    await mount(`${NEW_SESSION_PATH}?intent=project`, 'Start a new project');

    await act(async () => one('button[aria-label="Dismiss project intent"]').click());
    await waitForUi(() => {
      expect(one('[data-testid="location"]').textContent).toBe(NEW_SESSION_PATH);
      expect(mountedContainer().querySelector('.composer-project-intent')).toBeNull();
      expect(mountedContainer().querySelector('.np-title')).toBeNull();
    });

    expect(one('[data-testid="location"]').textContent).toBe(NEW_SESSION_PATH);
    expect(mountedContainer().querySelector('.composer-project-intent')).toBeNull();
    expect(mountedContainer().querySelector('.np-title')).toBeNull();
    expect(container?.querySelector('.np-current-model')).toBeNull();
  });
});

describe('the existing composer control inventory', () => {
  it('still defines exactly three toolbar pills and the four fields behind the model control', () => {
    // Visibility is state-dependent (Workspace belongs to an unlocked draft; Provider to a
    // live/resumable session; Speed to a model that has a fast lane), so no honest runtime fixture
    // paints them all at once. Assert the owned source instead: a task may add the one dismiss
    // button above the card, but a config control may not appear in or disappear from the
    // toolbar — or from the model control's menu — without being named here.
    //
    // Three pills since provider, model, effort and fast mode folded into one model control
    // (Workspace, Mode, Model); the menu behind it carries the four fields, and a Cursor CLI model's
    // own context size and fast lane, which it writes into the model value. Deliberately a
    // whole-inventory assertion rather than a ">= N": the point is that adding a control is a
    // decision somebody has to write down, and a count that only grew would let the next one
    // arrive unnamed.
    const source = readFileSync(resolve(process.cwd(), 'src/components/WorkspaceView.tsx'), 'utf8');
    const start = source.indexOf('<div className="composer-toolbar">');
    const end = source.indexOf('{shownPlanUsage &&', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const toolbar = source.slice(start, end);
    // The menu itself lives in composerModelMenu.tsx, which the session page, the wiki chat and the coordinator picker share.
    const menuSource = readFileSync(resolve(process.cwd(), 'src/components/composerModelMenu.tsx'), 'utf8');
    const menuStart = menuSource.indexOf('const modelMenuItems: MenuItem[] = [');
    const menuEnd = menuSource.indexOf('\n  ];\n', menuStart);
    expect(menuStart).toBeGreaterThan(-1);
    expect(menuEnd).toBeGreaterThan(menuStart);
    const menu = menuSource.slice(menuStart, menuEnd);

    expect({
      workspace: toolbar.includes('onValueChange={(v) => setWorkspaceId(v ?? undefined)}'),
      permission: toolbar.includes('configMut.mutate({ permissionMode: MODE_TO_PERMISSION[v] })'),
      model: toolbar.includes('items={modelMenuItems}'),
    }).toEqual({ workspace: true, permission: true, model: true });
    expect(toolbar.match(/<span className="composer-pill(?: [^"]*)?">/g) ?? []).toHaveLength(3);
    expect({
      // The Provider row's credentials are grouped (board 4 ④): its submenu is built beside the menu.
      provider: menu.includes('children: providerMenuGroups') && source.includes('onSelect: () => pickProvider(choice.slug)'),
      model: menu.includes('key: `model:${option.value}`'),
      effort: menu.includes('onSelect: () => pickEffort(option.value)'),
      fastMode: menu.includes('onSelect: () => pickFastMode(option.value)'),
      cursorSettings: menu.includes('onSelect: () => pickCursorSetting(setting.id, option.value)'),
    }).toEqual({ provider: true, model: true, effort: true, fastMode: true, cursorSettings: true });
    expect(menu.match(/key: '(provider|effort|speed)',/g) ?? []).toHaveLength(3);
  });
});
