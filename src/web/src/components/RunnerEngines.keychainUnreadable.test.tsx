// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RunnerEngineAccount, RunnerEngineHealth } from '@orbit/shared';
import { EngineRows } from './RunnerEngines.test-rows';
import { openAccountGroups } from './RunnerEngines.test-helpers';
import type { Runner } from './TasksSidePanel';

/**
 * A Claude account on a Mac whose login Keychain the runner could not open (keychainUnreadable): the
 * check is unknown, not a sign-out, and the row says why and how to fix it instead of the generic
 * "didn't answer" note — with no Sign in, which would land in the same Keychain. The sentence is the
 * one the design draws (docs/mocks/claude-keychain-unreadable ②), quoted whole.
 */

vi.mock('../api', () => ({ api: vi.fn() }));
const { api } = await import('../api');
const apiMock = vi.mocked(api);

// = uuidToBase62('019fc086-c7c7-7c92-8215-778ad8a6280a'): the Manage link encodes it.
const RUNNER_ID = '33zx0JhRhJo8rd25d3qAM';
const LOCKED: RunnerEngineAccount = { id: 'default', home: '/Users/long/.claude', auth: 'unknown', keychainUnreadable: true };
const WORK: RunnerEngineAccount = { id: '7c41e0b2', name: 'Work', home: '/Users/long/.orbit/claude-accounts/7c41e0b2', auth: 'unknown' };

const health = (over: Partial<RunnerEngineHealth>): RunnerEngineHealth => ({ engine: 'claude', installed: true, auth: 'yes', ...over });

const runner = (engines: RunnerEngineHealth[]): Runner => ({ id: RUNNER_ID, name: 'long’s Mac mini', online: true, engines });

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  vi.unstubAllGlobals();
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  apiMock.mockReset();
  localStorage.clear();
});

function mount(runners: Runner[]) {
  openAccountGroups(runners);
  apiMock.mockImplementation(async (path: string, options?: { method?: string }) => {
    if (path === '/runners') return runners;
    if (path.endsWith('/login') && (options?.method ?? 'GET') === 'GET') {
      return { status: null, engine: null, url: null, userCode: null, message: null, account: null };
    }
    return { status: 'pending', engine: 'claude', url: null, userCode: null, message: null };
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['runners'], runners);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <MemoryRouter initialEntries={['/providers']}>
        <QueryClientProvider client={qc}>
          <EngineRows />
        </QueryClientProvider>
      </MemoryRouter>,
    ),
  );
  return host;
}

const rows = (el: ParentNode, selector: string) => [...el.querySelectorAll<HTMLElement>(selector)];
const notes = (el: ParentNode) => rows(el, '.re-dup').map((note) => note.textContent?.trim());
const buttons = (el: ParentNode) => rows(el, 'button').map((b) => b.textContent?.trim());

const KEYCHAIN =
  'The runner couldn’t open this Mac’s login Keychain, where Claude Code keeps this sign-in. Log in at the Mac’s screen to unlock it. The runner checks again every 5 minutes.';
const GENERIC = 'The runner didn’t answer the sign-in check this time. It tries again every 5 minutes; sessions can still start.';

describe('a Claude account whose Keychain the runner could not open', () => {
  it("says Couldn't check with the Keychain's reason and no Sign in, as the engine's only account", () => {
    const page = mount([runner([health({ auth: 'unknown', accounts: [LOCKED] })])]);

    expect(page.textContent).toContain('Couldn’t check');
    expect(page.textContent).not.toContain('Signed out');
    expect(notes(page)).toEqual([KEYCHAIN]);
    expect(buttons(page)).not.toContain('Sign in');
  });

  it('says it on its own row, and the generic note only for the account the Keychain does not explain', () => {
    const page = mount([runner([health({ auth: 'unknown', accounts: [LOCKED, WORK] })])]);
    const [lockedRow, workRow] = rows(page, '.re-acct');

    expect(notes(lockedRow)).toEqual([KEYCHAIN]);
    expect(notes(workRow)).toEqual([]);
    expect(notes(page)).toContain(GENERIC);
  });

  it('leaves out the generic note when the Keychain explains every unanswered account', () => {
    const page = mount([runner([health({ auth: 'unknown', accounts: [LOCKED, { ...WORK, keychainUnreadable: true }] })])]);

    expect(notes(page)).toEqual([KEYCHAIN, KEYCHAIN]);
  });
});
