import { useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useMatch } from 'react-router-dom';
import { useI18n } from '../lib/locale';
import { getToken } from '../api';
import { loadsWorkspace } from '../lib/bootScope';
import { routeId } from '../lib/idCodec';
import { servesPublicHome } from '../lib/publicHome';
import {
  avatarQuery,
  wikiSpacesQuery,
  workspaceSessionCountsQuery,
  workspacesQuery,
  meQuery,
  openProjectsQuery,
  providersQuery,
  runnersQuery,
  SESSION_PAGE_SIZE,
  sessionFoldersQuery,
  sessionListingQuery,
  sessionQuery,
  sessionsQuery,
  setupStatusQuery,
} from '../lib/queries';
import { placedByOwnFiling } from '../lib/sessionFolders';
import { conversationListPage, readOpenFolders } from '../lib/sessionFolderPreview';
import { recordAtOf } from '../lib/transcriptDeepLink';
import { prefetchSessionSeed } from '../lib/useSessionStream';
import { workspaceRunnerId, firstOpenableWorkspace } from '../lib/workspaceOrder';
import { ErrorBoundary } from './ErrorBoundary';
import { Button } from './ui/Button';
import { Result } from './ui/Result';

// Routes that open at once: they render their own loaders and wait on nothing, not even the setup check. A page left off
// this list still loads no workspace (lib/bootScope.ts); its splash, the logo alone, holds until its own first reads land. The privacy policy,
// the account deletion page and the client download page open on any deployment — even one still waiting for its first-run setup.
// The preview handoff (/preview/open) only trades the sign-in for a grant and leaves for the preview.
const BYPASS = ['/login', '/enroll', '/setup', '/team-invite', '/join', '/privacy', '/delete-account', '/delete-data', '/download', '/preview/open'];
// The public share page (/s/<token>) is signed-out and self-loading — never gate it behind
// the splash or the setup-status check.
// The help center reads signed out too, and loads its own pages.
const isBypass = (pathname: string) =>
  BYPASS.includes(pathname) || pathname.startsWith('/s/') || pathname === '/help' || pathname.startsWith('/help/');

// Drive / dismiss the first-paint splash defined in index.html. The bar only ever moves forward as
// the app reports real milestones; finishing snaps it to 100% and fades the splash out.
let bootShown = 8;
const setBootProgress = (pct: number) => {
  if (pct > bootShown) bootShown = pct; // monotonic — never step backwards
  const fill = document.getElementById('boot-fill');
  if (fill) fill.style.width = `${bootShown}%`;
};
export const finishBoot = () => {
  setBootProgress(100);
  const boot = document.getElementById('boot');
  if (document.documentElement.getAttribute('data-boot') === 'app') boot?.classList.add('bar');
  document.documentElement.removeAttribute('data-boot');
  if (!boot) return;
  boot.classList.add('hide');
  setTimeout(() => boot.remove(), 320);
};

// The console deep-links the splash must cover before revealing: opening one of these
// straight from a reload lands in WorkspaceView, whose first screen needs the runner-scoped
// session data — not the global lists the home view waits on.
type DeepLink = { kind: 'session' | 'agent'; id: string };

// The chat of a /sessions/<id> reload reports here once its messages are on screen: the last thing
// the splash waits on there. Anywhere else nothing listens, so reporting is free.
const ChatOnScreenContext = createContext<(() => void) | null>(null);

/** The open session's chat says its first messages (or its empty state) are on screen. BootGate
 *  holds the splash over a /sessions/<id> reload until it does, so the chat never paints behind a
 *  lifted splash as a skeleton. */
export function useReportChatOnScreen(onScreen: boolean) {
  const report = useContext(ChatOnScreenContext);
  useEffect(() => {
    if (onScreen) report?.();
  }, [onScreen, report]);
}

// How long the page has to stay without a first read in flight before the splash lifts: a read that only starts
// once another lands (a page that reads a list, then its rows) starts within this, so the splash does not lift
// in the gap between the two.
const FIRST_READS_QUIET_MS = 150;

/** A query the page draws from that has nothing to draw yet: read for the first time, with someone watching it.
 *  A refresh of a read already on screen does not count, nor does a prefetch no component watches. */
const drawsNothingYet = (client: QueryClient) =>
  client.getQueryCache().getAll().some((query) =>
    query.state.status === 'pending' && query.state.fetchStatus === 'fetching' && query.getObserversCount() > 0);

/** Whether the mounted page's first reads have all landed: true once FIRST_READS_QUIET_MS pass with no query
 *  the page watches still waiting for its first data. Latched — later reads (a page the person opens, a refresh) never
 *  take it back. Watching from `active` on, so the warm-up's own reads before the app mounts are not the page's. */
function useFirstReadsLanded(active: boolean): boolean {
  const client = useQueryClient();
  const [landed, setLanded] = useState(false);
  useEffect(() => {
    if (!active || landed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!drawsNothingYet(client)) timer = setTimeout(() => !drawsNothingYet(client) && setLanded(true), FIRST_READS_QUIET_MS);
    };
    const unsubscribe = client.getQueryCache().subscribe(check);
    check();
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [active, landed, client]);
  return landed;
}

/** What is left when the app itself has thrown. The splash goes too: it covers the page, and a throw
 *  behind it would otherwise read as a bar that stopped moving. */
function AppFailed() {
  useEffect(() => finishBoot(), []);
  return (
    <Result
      status="warning"
      title="Something went wrong"
      subTitle="Orbit hit an error and can't show this page. Reload to try again."
      extra={<Button variant="primary" onClick={() => window.location.reload()}>Reload</Button>}
    />
  );
}

/** Around the whole app, so that a render that throws is a page saying so and not an empty one. */
export function AppBoundary({ children }: { children: React.ReactNode }) {
  return <ErrorBoundary fallback={<AppFailed />}>{children}</ErrorBoundary>;
}

/**
 * Holds the app behind the index.html boot splash until the data the *first screen*
 * needs has resolved, so the UI appears in one shot instead of filling in piecemeal.
 * The bar is determinate: the mounted app plus each settled critical query are real
 * milestones that each fill an equal slice. Every query shares its key with the
 * page/sidebar, so those read straight from cache and never refetch.
 *
 * Which queries are critical depends on the landed route. The home route redirects to the first
 * workspace's console, and a reload on /sessions/<id> or /workspaces/<id> lands in WorkspaceView directly:
 * either way, resolve the runner (session detail, or the workspaces list), then warm the runner-scoped
 * Open-session list WorkspaceView reads on load — otherwise the splash dismisses too early and the
 * console flashes a spinner / "Starting…" while that lands.
 *
 * Then every page — whatever the address opens — mounts behind the splash, and the splash lifts once the
 * reads it draws from have landed (useFirstReadsLanded), so Drive, the Wiki or Scheduled appear whole.
 *
 * A /sessions/<id> reload waits for one thing more: the chat's own messages. The chat fetches them
 * itself, so the app mounts behind the splash once the reads above settle, and the splash lifts when
 * the chat reports them on screen (useReportChatOnScreen). Their read starts with the warm-up
 * (prefetchSessionSeed) and the chat takes it when it mounts. The app does not mount any earlier: before
 * the session folders and projects are known, the console could read its list in the wrong shape and
 * then read it again.
 *
 * All of that is for the pages that open the workspace (lib/bootScope.ts). Any other page — Settings, a handoff —
 * pre-warms nothing: it mounts at once, behind a splash that is only the logo, which lifts once its own reads have landed.
 *
 * Only the authenticated app pre-warms. A signed-out visitor on a real route instead
 * waits on a single check — setup-status — so a fresh, zero-user deployment can be routed
 * to first-run /setup before any page renders. The bypass routes (login/enroll/setup)
 * pass straight through. The decision is latched on mount, so the 4s/15s background
 * refetches and later in-app navigations never bring the splash back.
 *
 * `opening` is false when the person has switched account in an open tab (accounts/AccountRoot): the splash is long gone,
 * so the pages fill in as any page does.
 */
export function BootGate({ children, opening = true }: { children: React.ReactNode; opening?: boolean }) {
  const { ready: localeReady } = useI18n();
  const loc = useLocation();
  const sessionMatch = useMatch('/sessions/:id');
  // Two patterns, one meaning: `agents` is the pre-rename URL people still have bookmarked.
  const workspacesMatch = useMatch('/workspaces/:id/*');
  const agentsMatch = useMatch('/agents/:id/*');
  const workspaceMatch = workspacesMatch ?? agentsMatch;
  const hasToken = !!getToken();
  // The public homepage, where the deployment has it on, is one more page that waits on nothing.
  const onBypass = isBypass(loc.pathname) || (!hasToken && loc.pathname === '/' && servesPublicHome());
  // Signed-out boot on a real route: the deployment may have zero users (fresh install),
  // in which case every path must funnel to /setup. The client can't know that locally,
  // so the splash holds while we ask the server. A token implies users exist, so only the
  // signed-out path runs this check.
  const [needsSetupCheck] = useState(() => !hasToken && !onBypass);
  // Hold the splash for any non-bypass route — signed-in to pre-warm the first screen,
  // signed-out to resolve setup-status before routing.
  const [gated] = useState(() => opening && !onBypass);
  // Whether this page opens the workspace, latched like the rest: only then is there anything to pre-warm, and a bar to show.
  const [workspacePage] = useState(() => gated && hasToken && loadsWorkspace(loc.pathname));
  useLayoutEffect(() => {
    if (workspacePage) document.documentElement.setAttribute('data-boot', 'app');
  }, [workspacePage]);
  // The deep-link the very first paint must cover, latched on mount so later in-app
  // navigations (and the background refetches) never re-gate the splash.
  const [deep] = useState<DeepLink | null>(() => {
    const sid = sessionMatch?.params.id ? routeId(sessionMatch.params.id) : null;
    if (sid) return { kind: 'session', id: sid };
    const aid = workspaceMatch?.params.id ? routeId(workspaceMatch.params.id) : null;
    if (aid) return { kind: 'agent', id: aid };
    return null;
  });
  // `booted` mounts the app (behind the splash, once the warm-up settled); `revealed` lifts the splash.
  // They differ on a /sessions/<id> reload, where the splash also waits for the chat to report its
  // messages on screen — fetched by the mounted app itself, so it can only start after `booted`.
  const [booted, setBooted] = useState(() => !gated);
  const [chatOnScreen, setChatOnScreen] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const reportChat = useRef(() => setChatOnScreen(true)).current;

  // The chat's first read — its newest messages — starts now, beside the warm-up, instead of once the
  // console mounts after it; the chat takes it when it opens. Not for a link to one record (`?at=`),
  // which opens on the page around that record instead.
  useEffect(() => {
    if (gated && hasToken && deep?.kind === 'session' && !recordAtOf(new URLSearchParams(loc.search))) {
      prefetchSessionSeed(deep.id);
    }
    // On mount only: the deep link is latched, and so is this read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Signed-out: the only thing the splash waits on is whether this is a zero-user system.
  const setupStatus = useQuery({ ...setupStatusQuery(), enabled: needsSetupCheck });
  // Business pre-warm is for the signed-in app only; firing these while signed out would
  // 401 (and bounce to /login), so they gate on `warm`, not `gated`. It ends with the splash: the
  // page's own reads take over, and a pre-warm read left on would be refreshed by the control-plane
  // stream on every event. The scoped list below is the page's own read (one page of the Open list, or of
  // its listing), so left on it would be a second read of it per event, each one computing the account's
  // list version.
  const warm = workspacePage && !booted;

  // Every query below reuses the shared factory keys (lib/queries) so the data the splash
  // pre-warms lands under the exact keys the page/console then read from cache.
  const runners = useQuery({ ...runnersQuery(), enabled: warm });
  // Warm the signed-in user so the nav footer's name paints with the first frame.
  // Not a readiness milestone — it must never hold the splash open.
  const me = useQuery({ ...meQuery(), enabled: warm });
  // And their picture, started as soon as `me` names one. Not a milestone either, for the same reason.
  useQuery({ ...avatarQuery(me.data?.avatarUpdatedAt), enabled: warm && !!me.data?.avatarUpdatedAt });
  // Warm the configured-provider catalog so the composer's model pill has a custom workspace's
  // model list on first paint. Non-blocking, like `me` — never a readiness milestone.
  useQuery({ ...providersQuery(), enabled: warm });
  // A /sessions/<id> deep link carries no runner — its session detail resolves one.
  const sessionDetail = useQuery({
    ...sessionQuery(deep?.kind === 'session' ? deep.id : null),
    enabled: warm && deep?.kind === 'session',
  });
  // The workspaces list resolves the runner behind the first screen: for an /workspaces/<id> deep link,
  // that workspace; for the home route (which redirects to the first workspace's console), the first
  // openable workspace. It is also the left drawer's Workspaces group, so a /sessions/<id> deep link, whose
  // runner its session detail resolves, warms it too.
  const workspaces = useQuery({ ...workspacesQuery(), enabled: warm });
  // The rest of what the left drawer draws on every page: its Wiki group, and each workspace row's counts.
  // The drawer reads them as it mounts, behind the splash; left unwarmed, they landed after it lifted and the
  // drawer filled in group by group.
  const wikiSpaces = useQuery({ ...wikiSpacesQuery(), enabled: warm });
  const workspaceCounts = useQuery({ ...workspaceSessionCountsQuery(), enabled: warm });
  const drawerRead = workspaces.isFetched && wikiSpaces.isFetched && workspaceCounts.isFetched;
  const homeFirst = deep || !runners.isFetched
    ? undefined
    : firstOpenableWorkspace(workspaces.data ?? []);
  const runnerId =
    deep?.kind === 'session'
      ? (sessionDetail.data?.assignedRunnerId ?? null)
      : deep?.kind === 'agent'
        ? ((workspaces.data ?? []).find((a) => a.id === deep.id)?.runnerId ?? null)
        : (homeFirst ? workspaceRunnerId(homeFirst) : null);
  // WorkspaceView's list is one workspace's, so the pre-warm has to name the same workspace: the deep-linked
  // one, the open session's own, or the first workspace the home route redirects to.
  const workspaceId =
    deep?.kind === 'session'
      ? (sessionDetail.data?.workspace?.id ?? null)
      : deep?.kind === 'agent'
        ? deep.id
        : (homeFirst?.id ?? null);
  // The scoped Open list WorkspaceView reads on load — same factory, so it lands in cache under the
  // same key and the console paints in one shot instead of flashing "Starting…". Its shape is the
  // console's: one page of the Open list, or, for a workspace that shows folders or projects or for a
  // folder's page (`?folder=`), the first page of its listing (docs/session-list-scale-design.md §3).
  // The folders and projects are the console's own reads, so they decide it first; warming one read while
  // the console then made the other was a second list read on every page load
  // (docs/list-freshness-design.md W5).
  const folders = useQuery({ ...sessionFoldersQuery(), enabled: warm });
  const projects = useQuery({ ...openProjectsQuery(), enabled: warm });
  // The page the list opens on: a list's address names it (`?folder=`); a conversation's does not, so the console
  // puts the list where the session is filed (conversationListPage) — its folder's page, unless that folder is
  // open in place on the workspace's list — and that is the page to warm. Warming the workspace's own list instead left the folder's rows to load after the splash.
  const [urlPage] = useState(() => new URLSearchParams(loc.search).get('folder'));
  const filed = sessionDetail.data;
  const page = urlPage ??
    (deep?.kind === 'session' && filed && placedByOwnFiling(filed) ? conversationListPage(filed, workspaceId) : null);
  const folderPage = page ? (routeId(page) ?? null) : null;
  const listing = !!workspaceId && (folderPage !== null ||
    (folders.data ?? []).some((folder) => folder.workspaceId === workspaceId) || (projects.data?.length ?? 0) > 0);
  // A GitHub workspace's list is read across its machines, so the console's key names none: only the workspaces
  // list says which kind it is.
  const listRunnerId = (workspaces.data ?? []).some((w) => w.id === workspaceId && w.source === 'GITHUB') ? null : runnerId;
  const listDecided = warm && !!runnerId && workspaces.isFetched && folders.isFetched && projects.isFetched;
  const scopedPage = useQuery({
    ...sessionsQuery({ runnerId: listRunnerId, workspaceId, view: 'open', limit: SESSION_PAGE_SIZE }),
    enabled: listDecided && !listing,
  });
  const scopedListing = useInfiniteQuery({
    ...sessionListingQuery({ runnerId: listRunnerId, workspaceId, view: 'open', folderId: folderPage }),
    enabled: listDecided && listing,
  });
  const scopedSessions = listing ? scopedListing : scopedPage;
  // The rows of the folders open in place on that list, read beside it: left to their rows, which mount with the
  // console, they started only once the list had landed, and could still be loading at the 8 s backstop. Not
  // a milestone: the mounted rows take up the read in flight, and useFirstReadsLanded holds the splash for it.
  const client = useQueryClient();
  const warmsOpenFolders = listDecided && listing && folderPage === null;
  useEffect(() => {
    if (!warmsOpenFolders || !workspaceId) return;
    const open = readOpenFolders(workspaceId);
    for (const folder of folders.data ?? []) {
      if (folder.workspaceId !== workspaceId || !open.has(folder.id)) continue;
      void client.prefetchInfiniteQuery(sessionListingQuery({ runnerId: listRunnerId, workspaceId, view: 'open', folderId: folder.id }));
    }
    // Once, as the list's own read starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warmsOpenFolders]);

  // Per-route readiness milestones (besides the mounted app). The signed-out setup check
  // waits on a single query. For a deep link the third milestone waits on the scoped list
  // once the runner resolves, or — if there is no runner to wait on — on the resolver
  // itself, so it can never trap the splash. The signed-in app also waits on the left drawer's reads.
  let checks: boolean[];
  // Whether the splash also waits for the chat: only a signed-in /sessions/<id> reload whose session
  // resolved has one to wait for. Latched when the app mounts — the page reads the same session key
  // afterwards, so its later states are not the boot's.
  const [waitsForChat, setWaitsForChat] = useState(false);
  if (needsSetupCheck) {
    checks = [setupStatus.isFetched];
  } else if (!workspacePage) {
    checks = [];
  } else if (deep?.kind === 'session') {
    const resolved = sessionDetail.isFetched;
    checks = [runners.isFetched, resolved, runnerId ? scopedSessions.isFetched : resolved, drawerRead];
  } else {
    // Workspace deep link OR home: the workspaces list resolves the (first) workspace, then its scoped
    // Open-session list. With no openable workspace to wait on, the workspaces fetch itself is the
    // final milestone, so the splash can never hang.
    const resolved = workspaces.isFetched;
    checks = [runners.isFetched, resolved, runnerId ? scopedSessions.isFetched : resolved, drawerRead];
  }
  const settled = checks.filter(Boolean).length;
  const ready = settled === checks.length;
  // Whatever page the address opens, it mounts behind the splash and reads what it draws; the splash lifts once
  // those reads have landed, so the page appears whole instead of filling in after it lifted.
  // A signed-out visitor's page (the sign-in page) has nothing of the account's to read.
  const pageReads = gated && hasToken;
  const firstReadsLanded = useFirstReadsLanded(booted && pageReads);
  const revealed = localeReady && (timedOut || (booted && (firstReadsLanded || !pageReads) && (!waitsForChat || chatOnScreen)));
  // The page's reads, and on a session reload the chat, are milestones too, so the bar doesn't sit full while they load.
  const pageMilestones = (pageReads ? 1 : 0) + (pageReads && deep?.kind === 'session' ? 1 : 0);
  const reached = settled + (pageReads && firstReadsLanded ? 1 : 0) +
    (pageReads && deep?.kind === 'session' && booted && (chatOnScreen || !waitsForChat) ? 1 : 0);

  // Push real progress to the splash as each milestone completes.
  useEffect(() => {
    if (revealed || !gated) return;
    setBootProgress(Math.round(((1 + reached) / (1 + checks.length + pageMilestones)) * 100));
  }, [reached, checks.length, pageMilestones, revealed, gated]);

  // Mount the app once every critical query settles (success OR error — never trap the user
  // behind the splash).
  useEffect(() => {
    if (booted || !ready) return;
    setWaitsForChat(deep?.kind === 'session' && hasToken && !!sessionDetail.data);
    setBooted(true);
  }, [ready, booted, deep, hasToken, sessionDetail.data]);

  // A hard timeout from the first paint as the final backstop, over the warm-up and the chat alike.
  useEffect(() => {
    if (!gated) return;
    const t = setTimeout(() => {
      setTimedOut(true);
      setBooted(true);
    }, 8000);
    return () => clearTimeout(t);
  }, [gated]);

  const didReveal = useRef(false);
  useEffect(() => {
    if (revealed && !didReveal.current) {
      didReveal.current = true;
      finishBoot();
    }
  }, [revealed]);

  if (!booted) return null;
  // Fresh, zero-user deployment → send the signed-out visitor into first-run setup. Guard
  // on the live path so that, once redirected, we render /setup instead of looping on it.
  if (needsSetupCheck && setupStatus.data?.needsSetup && loc.pathname !== '/setup') {
    return <Navigate to="/setup" replace />;
  }
  return <ChatOnScreenContext.Provider value={reportChat}>{children}</ChatOnScreenContext.Provider>;
}
