// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { meQuery, type Me, type UserPreferences } from '../../lib/queries';

/**
 * Settings › General › Updates (docs/runner-beta-updates-design.md): one Beta updates switch for the account,
 * the last row of the page. Absent = off; only `true` turns it on.
 */

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
}));
const { api } = await import('../../api');
const apiMock = vi.mocked(api);
const { GeneralSettingsPage } = await import('./GeneralPage');

const me = (preferences: UserPreferences): Me => ({
  id: 'u1',
  email: 'a@b.c',
  name: 'A',
  createdAt: '2026-01-01T00:00:00Z',
  preferences,
  translationAvailable: true,
});

let container: HTMLDivElement;
let root: Root | null = null;
let client: QueryClient | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function mount(account: Me): Promise<void> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryData(meQuery().queryKey, account);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const qc = client;
  await act(async () => {
    root!.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <GeneralSettingsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

const betaSwitch = (): HTMLElement =>
  document.querySelector<HTMLElement>('[role="switch"][aria-label="Beta updates"]')!;

const patches = () =>
  apiMock.mock.calls
    .filter(([path, options]) => path === '/users/me/preferences' && options?.method === 'PATCH')
    .map(([, options]) => options?.body);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  apiMock.mockReset();
  apiMock.mockImplementation(((_path: string, options?: { method?: string; body?: UserPreferences }) =>
    options?.method === 'PATCH'
      ? Promise.resolve(me({ ...options.body }))
      : new Promise(() => {})) as never);
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  client?.clear();
  container?.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  apiMock.mockReset();
  apiMock.mockImplementation(((_path: string, options?: { method?: string; body?: UserPreferences }) =>
    options?.method === 'PATCH'
      ? Promise.resolve(me({ ...options.body }))
      : new Promise(() => {})) as never);
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  client?.clear();
  container?.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('Settings › General › Updates', () => {
  it('ends the page with an Updates section holding the Beta updates row', async () => {
    await mount(me({}));
    const headings = [...document.querySelectorAll<HTMLElement>('h2, h3')].map((h) => h.textContent);
    expect(headings.at(-1)).toBe('Updates');
    const labels = [...document.querySelectorAll<HTMLElement>('[role="switch"]')].map((s) => s.getAttribute('aria-label'));
    expect(labels.at(-1)).toBe('Beta updates');
    expect(document.body.textContent).toContain(
      'Your runners, Orbit Cloud included, and the Mac app install beta releases as they ship. Off: each stays on its release until a stable release is out.',
    );
  });

  it('is off for an account that never said otherwise', async () => {
    await mount(me({}));
    expect(betaSwitch().getAttribute('aria-checked')).toBe('false');
  });

  it('turning it on and off saves acceptBetaUpdates', async () => {
    await mount(me({}));
    await act(async () => betaSwitch().click());
    await settle();
    expect(patches()).toEqual([{ acceptBetaUpdates: true }]);
    expect(betaSwitch().getAttribute('aria-checked')).toBe('true');
    await act(async () => betaSwitch().click());
    await settle();
    expect(patches()).toEqual([{ acceptBetaUpdates: true }, { acceptBetaUpdates: false }]);
  });

  it('reads it on only when the account saved true', async () => {
    await mount(me({ acceptBetaUpdates: true }));
    expect(betaSwitch().getAttribute('aria-checked')).toBe('true');
  });
});
