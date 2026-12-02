// @vitest-environment jsdom
import { act, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GIT_IDENTITY_COPY, gitIdentityTitle, gitIdentityWhy, type GitIdentityPayload } from '@orbit/shared';
import { resetSnoozesForTest, type OwnerRequest } from '../lib/ownerRequests';
import { OwnerRequestCard, OwnerRequestResolved } from './OwnerRequestCard';

/** The GIT_IDENTITY card: what is missing and where, a name and email form, Save and continue, and the ended line. */

vi.mock('../api', () => ({ api: vi.fn() }));
const { api } = await import('../api');
const apiMock = vi.mocked(api);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const NOW = Date.parse('2026-12-01T09:00:00.000Z');
const ROOT = '/root/ClickHouse-on-Ceph';
const PAYLOAD: GitIdentityPayload = {
  runnerId: '0196e300-0000-7000-8000-0000000000e1', runnerName: 'wikova', root: ROOT,
  workspaceId: '0196e300-0000-7000-8000-0000000000e2',
  paused: [
    { kind: 'COMMIT', sessionId: 's1', taskId: null, projectId: null, pausedAt: new Date(NOW - 60_000).toISOString() },
    { kind: 'MERGE', sessionId: 's2', taskId: null, projectId: null, pausedAt: new Date(NOW - 30_000).toISOString() },
  ],
};

function gitIdentity(over: Partial<OwnerRequest> = {}): OwnerRequest {
  return {
    id: 'req-git', kind: 'GIT_IDENTITY', state: 'PENDING',
    title: gitIdentityTitle('wikova', ROOT), why: gitIdentityWhy('wikova', ROOT),
    blocksTaskIds: [], ifUnanswered: null, options: null, recommendedOption: null, steps: null, secretSpec: null,
    secretGrant: null, verifyHint: null, expiresAt: null, askedBySessionId: 's1', projectId: null, resolvedAt: null,
    resolvedByUserId: null, resolvedBySessionId: null, resolutionNote: null, answer: null,
    createdAt: new Date(NOW - 60_000).toISOString(), payload: PAYLOAD,
    ...over,
  };
}

let root: Root | null = null;
let host: HTMLElement;
let writes: Array<{ path: string; body: unknown }> = [];

async function flush() {
  for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
}
async function mount(node: JSX.Element) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root!.render(<QueryClientProvider client={qc}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);
  });
  await flush();
}
const text = () => host.textContent!.replace(/\s+/g, ' ');
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;
const field = (label: string) => host.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
async function type(label: string, value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(field(label), value);
    field(label).dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  writes = [];
  localStorage.clear();
  resetSnoozesForTest();
  apiMock.mockReset();
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (init?.method === 'POST') {
      writes.push({ path, body: init.body });
      return gitIdentity({ state: 'DONE', answer: { name: 'Ada Lovelace', email: 'ada@example.invalid' } }) as never;
    }
    if (path === '/runners') return [] as never;
    if (path.startsWith('/owner-requests?')) return { requests: [] } as never;
    throw new Error(`unexpected ${path}`);
  });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  document.body.innerHTML = '';
});

describe('the GIT_IDENTITY card', () => {
  it('says what is missing, where, what Orbit writes, and that nothing was committed', async () => {
    await mount(<OwnerRequestCard now={NOW} request={gitIdentity()} />);
    expect(text()).toContain('Git on wikova needs a name and email for ClickHouse-on-Ceph');
    expect(text()).toContain(`Git on wikova has no name or email for ${ROOT}`);
    expect(text()).toContain('Nothing was committed yet.');
    expect(text()).toContain(GIT_IDENTITY_COPY.where('wikova', ROOT));
    expect(text()).toContain('2 paused writes will run again.');
    expect(text()).not.toContain('Author identity unknown');
  });

  it('holds Save until both are one non-blank line, then posts them to the git-identity door', async () => {
    await mount(<OwnerRequestCard now={NOW} request={gitIdentity()} />);
    expect(button(GIT_IDENTITY_COPY.primary).disabled).toBe(true);
    await type('Name', '   ');
    await type('Email', 'ada@example.invalid');
    expect(button(GIT_IDENTITY_COPY.primary).disabled).toBe(true);
    await type('Name', ' Ada Lovelace ');
    expect(button(GIT_IDENTITY_COPY.primary).disabled).toBe(false);
    await act(async () => button(GIT_IDENTITY_COPY.primary).click());
    await flush();
    expect(writes).toEqual([{ path: '/owner-requests/req-git/git-identity', body: { name: 'Ada Lovelace', email: 'ada@example.invalid' } }]);
    expect(text()).toContain(GIT_IDENTITY_COPY.saved('Ada Lovelace', 'ada@example.invalid'));
  });

  it('reads as saved once answered', async () => {
    await mount(<OwnerRequestResolved now={NOW} request={gitIdentity({
      state: 'DONE', resolvedAt: new Date(NOW).toISOString(), resolvedByUserId: 'u1',
      answer: { name: 'Ada Lovelace', email: 'ada@example.invalid' },
    })} />);
    expect(text()).toContain('Saved Ada Lovelace <ada@example.invalid>; the paused work is running again.');
  });
});
