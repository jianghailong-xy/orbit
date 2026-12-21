// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useMatch, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * One address per session (board docs/mocks/share-links/11-guest-one-link, D8/D9): `/sessions/<id>` draws the
 * owner's console for a session of yours; for one someone invited you to reply in — the owner's read 404s — it asks
 * the guest door and draws the guest view in the same pane; and for one that is neither, it still says the session
 * was not found. Your own sessions never ask the guest door.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  getSession: vi.fn(),
  getGuestSession: vi.fn(),
  listGuestSessions: vi.fn(),
}));
// Every pane the console drew, in order: a guest session must never pass through the owner's console.
const drawn: string[] = [];
let workspaceMounts = 0;
let navTo: ((path: string) => void) | null = null;
vi.mock('./WorkspaceView', async () => {
  const { sessionQuery } = await import('../lib/queries');
  const { routeId } = await import('../lib/idCodec');
  return {
    WorkspaceView: () => {
      const navigate = useNavigate();
      navTo = navigate;
      const match = useMatch('/sessions/:id');
      const selectedId = match ? routeId(match.params.id) : null;
      // Mirror the real WorkspaceView's sessionDetailQ observer on the shared session query key.
      useQuery(sessionQuery(selectedId));
      useEffect(() => {
        workspaceMounts += 1;
      }, []);
      drawn.push('owner console');
      return <p>the owner console</p>;
    },
  };
});
vi.mock('../pages/GuestSessionPage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../pages/GuestSessionPage')>()),
  GuestSessionView: ({ sessionId }: { sessionId: string }) => <p>the guest view of {sessionId}</p>,
}));
vi.mock('../lib/managedRunner', () => ({
  useManagedRunner: () => ({ managed: null, settled: true }),
  useFollowFirstSessionProvider: () => {},
}));

const { api, ApiError, getSession, getGuestSession, listGuestSessions } = await import('../api');
const { WorkspaceConsole } = await import('./WorkspaceConsole');
const { encodeId } = await import('../lib/idCodec');

const ID = encodeId('0196f8a2-7c1e-7b3a-9d4e-5f6a7b8c9d0e');
const OTHER_ID = encodeId('0196f8a2-7c1e-7b3a-9d4e-5f6a7b8c9d0f');
const RUNNER = { id: encodeId('0196f8a2-7c1e-7b3a-9d4e-5f6a7b8c9d01'), name: 'wikova', online: true };
const WORKSPACE = { id: encodeId('0196f8a2-7c1e-7b3a-9d4e-5f6a7b8c9d02'), name: 'orbit-ws01', runnerId: RUNNER.id };

const SHARED = encodeId('0196f8a2-7c1e-7b3a-9d4e-5f6a7b8c9d0f');

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

async function visit(path: string): Promise<void> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<WorkspaceConsole />}>
              <Route path="workspaces/:id/*" element={null} />
              <Route path="sessions/:id" element={null} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 6; i += 1) await act(async () => new Promise((r) => setTimeout(r, 0)));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  workspaceMounts = 0;
  navTo = null;
  vi.mocked(api).mockImplementation(async (path: string) =>
    (path === '/runners' ? [RUNNER] : path === '/workspaces' ? [WORKSPACE] : []) as never);
  vi.mocked(getSession).mockReset();
  vi.mocked(getGuestSession).mockReset();
  vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [] });
  drawn.length = 0;
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('/sessions/<id>, one address for its owner and its guests', () => {
  it('a session of yours draws your console and never asks the guest door', async () => {
    vi.mocked(getSession).mockResolvedValue({ id: ID, assignedRunnerId: RUNNER.id } as never);
    await visit(`/sessions/${ID}`);
    expect(container.textContent).toContain('the owner console');
    expect(getGuestSession).not.toHaveBeenCalled();
  });

  it('keeps a legacy landing-session address out of the conversation console', async () => {
    vi.mocked(getSession).mockResolvedValue({ id: ID, sessionKind: 'LANDING', assignedRunnerId: RUNNER.id } as never);
    await visit(`/sessions/${ID}`);
    expect(container.textContent).toContain('This landing view has been retired.');
    expect(container.textContent).not.toContain('the owner console');
  });

  it('a session shared with you draws the guest view in the pane', async () => {
    vi.mocked(getSession).mockRejectedValue(new ApiError('Session not found', 404));
    vi.mocked(getGuestSession).mockResolvedValue({ id: ID, ownerName: 'Lin Wei', events: [] } as never);
    await visit(`/sessions/${ID}`);
    expect(getGuestSession).toHaveBeenCalledWith(ID, 200);
    expect(container.textContent).toBe(`the guest view of ${ID}`);
  });

  it('the guest view stays while the owner\u2019s read is asked again', async () => {
    vi.mocked(getSession).mockRejectedValue(new ApiError('Session not found', 404));
    vi.mocked(getGuestSession).mockResolvedValue({ id: ID, ownerName: 'Lin Wei', events: [] } as never);
    await visit(`/sessions/${ID}`);
    expect(container.textContent).toBe(`the guest view of ${ID}`);
    // The conversation moved: the stream invalidates its reads, and the owner's is asked again and not yet answered.
    vi.mocked(getSession).mockReturnValue(new Promise(() => {}) as never);
    await act(async () => { void client.invalidateQueries(); });
    for (let i = 0; i < 6; i += 1) await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(vi.mocked(getSession).mock.calls.length).toBeGreaterThan(1);
    expect(container.textContent).toBe(`the guest view of ${ID}`);
  });

  it('a session that is neither still says it was not found', async () => {
    vi.mocked(getSession).mockRejectedValue(new ApiError('Session not found', 404));
    vi.mocked(getGuestSession).mockRejectedValue(new ApiError('This conversation is no longer shared with you.', 404));
    await visit(`/sessions/${ID}`);
    expect(container.textContent).toContain('Session not found');
    expect(container.textContent).not.toContain('guest view');
  });

  it('a session listed in Shared with me opens on the guest door, never through your console', async () => {
    vi.mocked(listGuestSessions).mockResolvedValue({ sessions: [{ id: SHARED, ownerName: 'Lin Wei' }] } as never);
    vi.mocked(getSession).mockResolvedValue({ id: ID, assignedRunnerId: RUNNER.id } as never);
    vi.mocked(getGuestSession).mockResolvedValue({ id: SHARED, ownerName: 'Lin Wei', events: [] } as never);
    await visit(`/sessions/${ID}`);
    expect(container.textContent).toContain('the owner console');
    drawn.length = 0;
    await act(async () => navTo!(`/sessions/${SHARED}`));
    for (let i = 0; i < 6; i += 1) await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(container.textContent).toBe(`the guest view of ${SHARED}`);
    expect(drawn).toEqual([]);
    expect(getSession).not.toHaveBeenCalledWith(SHARED);
  });

  it('opening a session during a 502 outage from an open console does not ask the guest door or remount WorkspaceView', async () => {
    vi.mocked(getSession).mockImplementation(async (id: string) => {
      if (id === OTHER_ID) return { id: OTHER_ID, assignedRunnerId: RUNNER.id } as never;
      throw new ApiError('Bad Gateway', 502);
    });
    vi.mocked(getGuestSession).mockRejectedValue(new ApiError('Bad Gateway', 502));
    await visit(`/sessions/${OTHER_ID}`);
    expect(workspaceMounts).toBe(1);

    await act(async () => navTo!(`/sessions/${ID}`));
    for (let i = 0; i < 12; i += 1) await act(async () => new Promise((r) => setTimeout(r, 5)));

    expect(getGuestSession).not.toHaveBeenCalled();
    expect(workspaceMounts).toBe(1);
    expect(container.textContent).toContain('the owner console');
  });

  it('a 404 from both owner and guest doors while a console is open does not unmount and remount WorkspaceView in a loop', async () => {
    vi.mocked(getSession).mockImplementation(async (id: string) => {
      if (id === OTHER_ID) return { id: OTHER_ID, assignedRunnerId: RUNNER.id } as never;
      throw new ApiError('Session not found', 404);
    });
    vi.mocked(getGuestSession).mockRejectedValue(new ApiError('This conversation is no longer shared with you.', 404));
    await visit(`/sessions/${OTHER_ID}`);
    expect(workspaceMounts).toBe(1);

    await act(async () => navTo!(`/sessions/${ID}`));
    for (let i = 0; i < 12; i += 1) await act(async () => new Promise((r) => setTimeout(r, 5)));

    expect(vi.mocked(getGuestSession).mock.calls.length).toBe(1);
    expect(workspaceMounts).toBeLessThanOrEqual(2);
    expect(container.textContent).toContain('the owner console');
  });

  it('a 502 on a background refetch of an already-loaded session keeps WorkspaceView mounted and skips the guest door', async () => {
    vi.mocked(getSession).mockResolvedValueOnce({ id: ID, assignedRunnerId: RUNNER.id } as never);
    await visit(`/sessions/${ID}`);
    expect(workspaceMounts).toBe(1);

    vi.mocked(getSession).mockRejectedValue(new ApiError('Bad Gateway', 502));
    vi.mocked(getGuestSession).mockRejectedValue(new ApiError('Bad Gateway', 502));
    await act(async () => { void client.invalidateQueries({ queryKey: ['session', ID] }); });
    for (let i = 0; i < 8; i += 1) await act(async () => new Promise((r) => setTimeout(r, 5)));

    expect(getGuestSession).not.toHaveBeenCalled();
    expect(workspaceMounts).toBe(1);
    expect(container.textContent).toContain('the owner console');
  });

  it('navigating from an open console to a session shared with you opens the guest view', async () => {
    vi.mocked(getSession).mockImplementation(async (id: string) => {
      if (id === OTHER_ID) return { id: OTHER_ID, assignedRunnerId: RUNNER.id } as never;
      throw new ApiError('Session not found', 404);
    });
    vi.mocked(getGuestSession).mockResolvedValue({ id: ID, ownerName: 'Lin Wei', events: [] } as never);
    await visit(`/sessions/${OTHER_ID}`);
    expect(workspaceMounts).toBe(1);

    await act(async () => navTo!(`/sessions/${ID}`));
    for (let i = 0; i < 8; i += 1) await act(async () => new Promise((r) => setTimeout(r, 5)));

    expect(getGuestSession).toHaveBeenCalledWith(ID, 200);
    expect(container.textContent).toBe(`the guest view of ${ID}`);
  });
});
