import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useLocation, useMatch, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api';
import { encodeId, routeId } from '../lib/idCodec';
import { machineDraftPath } from '../lib/machineSetup';
import { useFollowFirstSessionProvider, useManagedRunner } from '../lib/managedRunner';
import { GuestSessionView, guestSessionQuery } from '../pages/GuestSessionPage';
import { sessionQuery } from '../lib/queries';
import { firstOpenableWorkspace } from '../lib/workspaceOrder';
import { BareView, FlushView } from './AppShell';
import { Button } from './ui/Button';
import { Result } from './ui/Result';
import { Spinner } from './ui/Spinner';
import { EmptyMachineWorkspace } from './EmptyMachineWorkspace';
import { WorkspaceView } from './WorkspaceView';

// The workspace console, mounted as the layout route shared by /workspaces/:id(/new), a machine's own
// /runners/:id/new, /sessions/:id. Being their parent route, it stays mounted as the child match changes
// between those paths — so WorkspaceView never unmounts (and never loses its SSE stream /
// transcript or reloads the session list) on an in-console navigation.
export function WorkspaceConsole() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const workspaces = useQuery({
    queryKey: ['workspaces'],
    meta: { entities: ['workspace', 'checkout'] },
    queryFn: () => api<any[]>('/workspaces'),
  });
  // Poll while the console is open so the composer's plan-usage gauge stays current
  // (the runner refreshes its usage roughly every 2 min while busy).
  const runners = useQuery({
    queryKey: ['runners'],
    queryFn: () => api<any[]>('/runners'),
    refetchInterval: 60_000,
    // No stream event says a runner came online, and the poll skips hidden tabs: a tab back in front
    // reads again, so a machine that woke meanwhile is not shown (and refused) as offline until a reload.
    refetchOnWindowFocus: true,
  });

  // /workspaces/<workspace> names the workspace (its runner is derived below); /sessions/<id>
  // resolves the runner from the session behind it.
  // Two patterns, one meaning: `agents` is the pre-rename URL people still have bookmarked.
  const workspacesMatch = useMatch('/workspaces/:id/*');
  const agentsMatch = useMatch('/agents/:id/*');
  const workspaceMatch = workspacesMatch ?? agentsMatch;
  const sessionMatch = useMatch('/sessions/:id');
  const selectedSessionId = sessionMatch ? routeId(sessionMatch.params.id) : null;
  // A /sessions/:id deep link carries no runner — fetch the session to find it.
  const sessionQ = useQuery(sessionQuery(selectedSessionId));
  const openWorkspaceId = workspaceMatch ? routeId(workspaceMatch.params.id) : null;
  const openWorkspace = (workspaces.data ?? []).find((a: any) => a.id === openWorkspaceId) ?? null;
  // A machine's new session page names the machine, so nothing below has to guess. `?add=1` opens
  // the same setup card to add another workspace on a machine that already has one.
  const machineMatch = useMatch('/runners/:id/new');
  const draftRunnerId = machineMatch ? routeId(machineMatch.params.id) : null;
  const addsWorkspace = !!draftRunnerId && new URLSearchParams(search).get('add') === '1';
  // Prefer the workspace's runner; fall back to treating the id as a runner so older
  // /workspaces/<runner> links still resolve, then to the open session's runner.
  const runnerId =
    openWorkspace?.runnerId ??
    openWorkspaceId ??
    draftRunnerId ??
    sessionQ.data?.assignedRunnerId ??
    null;
  const selectedRunner = (runners.data ?? []).find((r: any) => r.id === runnerId) ?? null;
  // Navigating /workspaces/<id>/new -> /sessions/<newId> drops the workspace from the URL, so
  // the runner can only come from getSession — undefined until that request returns.
  // The runner doesn't change across an in-console navigation, so hold the last resolved
  // one as a fallback while getSession is in flight.
  const lastRunner = useRef<any>(null);
  if (selectedRunner) lastRunner.current = selectedRunner;
  const viewRunner = selectedRunner ?? lastRunner.current;
  // Addresses that name a machine, sent where that machine's sessions start. An older /workspaces/<runner>
  // link goes to its new session page; that page, once the machine has a workspace (made there a moment
  // ago, or from an entry that says Start a session for every machine), goes to that workspace's; and a
  // machine that is gone from the list has no page, rather than a spinner for good.
  const movedTo = !workspaces.isSuccess || !runners.isSuccess
    ? null
    : openWorkspaceId && !openWorkspace && selectedRunner
      ? machineDraftPath(selectedRunner.id)
      : draftRunnerId && !selectedRunner
        ? '/'
        : draftRunnerId && !addsWorkspace
          ? (() => {
              const first = firstOpenableWorkspace(
                (workspaces.data ?? []).filter((a: any) => a.runnerId === draftRunnerId),
              );
              return first ? `/workspaces/${encodeId(first.id)}/new` : null;
            })()
          : null;
  // An effect rather than a <Navigate>: the view stays mounted, and with it a send still on its way.
  // The router's location trails the browser's by a render (<BrowserRouter> commits navigations in a
  // transition), and the first send is exactly that case: it leaves for its session as the list starts
  // saying the machine has a workspace. So an address already left is not moved from: replacing it
  // would throw away the session the send just went to.
  useEffect(() => {
    if (movedTo && window.location.pathname === pathname) navigate(movedTo, { replace: true });
  }, [movedTo, navigate, pathname]);
  // A /sessions/:id deep link to a session that doesn't exist (or was deleted) can never
  // resolve a runner, so getSession 404s. Without this we'd sit on the loading spinner
  // below forever; instead surface a clear not-found state with a way out. Gated on a
  // failed session fetch so a genuinely in-flight load still shows the spinner.
  const retiredLanding = sessionQ.data?.sessionKind === 'LANDING';
  const sessionNotFound = !!selectedSessionId && !viewRunner && sessionQ.isError;
  // A session that is not yours may be one someone invited you to reply in: the same address then draws the guest
  // view, in this pane (board docs/mocks/share-links/11-guest-one-link, D8/D9). Asked only once the owner's read has
  // answered 404 (not on a 502/503 outage, and not when the owner's read already succeeded earlier), so your own
  // sessions and transient server outages never hit the guest door or unmount WorkspaceView.
  const ownerNotFound =
    !!selectedSessionId &&
    !sessionQ.data &&
    sessionQ.isError &&
    sessionQ.error instanceof ApiError &&
    sessionQ.error.status === 404;
  // Latch the guest-door check per session id while we stay on it: if WorkspaceView mounts after a guest 404, its
  // own `sessionQuery` observer refetches `sessionQ`, which briefly clears `sessionQ.isError`. Toggling `enabled`
  // off and back on would re-fetch an errored `guestQ` (putting it back to pending) and unmount/remount
  // WorkspaceView in a tight loop.
  const guestAskedFor = useRef<string | null>(null);
  if (!selectedSessionId || sessionQ.isSuccess) guestAskedFor.current = null;
  else if (ownerNotFound) guestAskedFor.current = selectedSessionId;
  const guestQ = useQuery({
    ...guestSessionQuery(selectedSessionId ?? ''),
    enabled: !!selectedSessionId && guestAskedFor.current === selectedSessionId,
  });
  // The guest view stays while the owner's read is asked again: a read that never answered goes back to
  // pending on every refetch (each time the conversation moves), and in that moment the pane would draw
  // your own workspace in its place.
  const asGuest = !!selectedSessionId && !sessionQ.isSuccess && guestQ.isSuccess;
  // Only hold the pane on a spinner while waiting for the guest door's first answer for this session.
  const askingGuestDoor =
    ownerNotFound && guestQ.isPending && guestQ.errorUpdateCount === 0 && guestQ.dataUpdatedAt === 0;
  // The owner's managed runner, handed to the console only when it is this console's runner: its
  // state stands above the composer. Nothing waits on it — the console draws as before while it
  // loads, and with the capability missing or off there is none.
  const { managed } = useManagedRunner();
  useFollowFirstSessionProvider(managed);
  const consoleManaged =
    managed?.status.runnerId && viewRunner && routeId(managed.status.runnerId) === routeId(viewRunner.id)
      ? managed
      : null;

  if (asGuest && selectedSessionId) {
    return (
      <FlushView>
        <GuestSessionView sessionId={selectedSessionId} />
      </FlushView>
    );
  }
  if (askingGuestDoor) {
    return (
      <FlushView>
        <div style={{ padding: 48, textAlign: 'center' }}>
          <Spinner />
        </div>
      </FlushView>
    );
  }
  if (sessionNotFound || retiredLanding) {
    return (
      <FlushView>
        <Result
          status="404"
          title="Session not found"
          subTitle={retiredLanding ? "This landing view has been retired." : "This session doesn't exist or has been deleted."}
          extra={
            <Button variant="primary" onClick={() => navigate('/')}>
              Go home
            </Button>
          }
        />
      </FlushView>
    );
  }
  const currentWorkspace = openWorkspace ?? (selectedSessionId &&
    workspaces.data?.find(w => w.id === sessionQ.data?.workspace?.id));
  if (currentWorkspace?.source === 'GITHUB' && currentWorkspace.machines?.length === 0) {
    return <FlushView><EmptyMachineWorkspace workspace={currentWorkspace} session={selectedSessionId ? sessionQ.data : null} /></FlushView>;
  }
  if (viewRunner) {
    return (
      <BareView>
        <WorkspaceView runner={viewRunner} managed={consoleManaged} fleet={runners.data} />
      </BareView>
    );
  }
  return (
    <FlushView>
      <div style={{ padding: 48, textAlign: 'center' }}>
        <Spinner />
      </div>
    </FlushView>
  );
}
