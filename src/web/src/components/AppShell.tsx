import { createContext, lazy, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { MenuOutlined } from '@ant-design/icons';
import { Outlet, useLocation } from 'react-router-dom';

/** Opens the phone navigation drawer from a route that hides `.app-topbar` (e.g. a drawer project's
 *  coordinator conversation). Null outside `AppShell`. */
export const MobileNavContext = createContext<(() => void) | null>(null);
export const useOpenMobileNav = (): (() => void) | null => useContext(MobileNavContext);
import { TasksSidePanel } from './TasksSidePanel';
import { ImpersonationBanner } from './ImpersonationBanner';
import { WebPushOffer } from './WebPushOffer';
import { SessionSearch } from './SessionSearch';
import { HelpDrawer } from './HelpDrawer';
import { ControlPlaneProvider } from '../lib/useControlPlane';
import { LazyBoundary } from './ErrorBoundary';
import { isTaskHome, useTaskLinksOpenInPlace, useTaskOverPage } from '../lib/taskInPlace';

// A task open over the page its link was pressed on (lib/taskInPlace). Lazy, like the project
// page's panel: the transcript and editors it carries stay off every page's import path.
const LazyTaskOverPagePanel = lazy(async () => {
  const module = await import('./TaskOverPagePanel');
  return { default: module.TaskOverPagePanel };
});

// The app shell: a persistent side nav plus a content region (the routed <Outlet/>).
// The nav stays mounted across every route; only the region's view changes. On narrow
// viewports the nav collapses into an off-canvas drawer (CSS, below the 768px breakpoint)
// toggled by the top bar's hamburger; the top bar and backdrop are hidden on desktop.
export function AppShell() {
  const loc = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const openNav = useCallback(() => setNavOpen(true), []);
  // Any navigation (nav item, session row, deep link) closes the drawer so the chosen
  // view isn't left sitting under the overlay.
  useEffect(() => setNavOpen(false), [loc.pathname]);
  useTaskLinksOpenInPlace();
  const taskParam = useTaskOverPage();
  const overPage = taskParam && !isTaskHome(loc.pathname) ? taskParam : null;
  return (
    // ControlPlaneProvider opens the one per-tab control-plane SSE and exposes its liveness, so the
    // session lists below can stop polling while it's connected (see useControlPlane). Mounted here,
    // inside the auth gate, so the stream only runs for a signed-in user and spans every route.
    <ControlPlaneProvider>
    {/* Over the shell, which it shortens rather than covers, while an administrator views Orbit as another user. */}
    <ImpersonationBanner />
    <WebPushOffer placement="bar" />
    <div className="app-shell">
      <header className="app-topbar">
        <button
          type="button"
          className="app-nav-toggle"
          aria-label="Open menu"
          onClick={() => setNavOpen(true)}
        >
          <MenuOutlined />
        </button>
        <span className="app-topbar-name">Orbit</span>
      </header>
      <TasksSidePanel open={navOpen} onNavigate={() => setNavOpen(false)} />
      {navOpen && <div className="app-nav-backdrop" onClick={() => setNavOpen(false)} />}
      {/* The ⌘K session palette. Mounted here (not in the workspace console) so the shortcut works
          from every route, including the task list and settings pages. */}
      <SessionSearch />
      <MobileNavContext.Provider value={openNav}>
        <Outlet />
      </MobileNavContext.Provider>
      {/* Help, docked at the right: a column that narrows the page (lib/helpDrawer). */}
      <HelpDrawer />
      {overPage && (
        <LazyBoundary fallback={null}>
          <LazyTaskOverPagePanel taskId={overPage} />
        </LazyBoundary>
      )}
    </div>
    </ControlPlaneProvider>
  );
}

// Layout contract primitives a routed view wraps itself in. A view fills the main
// region; DocView adds the page gutter and owns its scroll (the document-style views),
// while FlushView is full-bleed (the workspace console / runner install guide). The task
// list is the exception — it renders its own <main> so its detail panel can sit as a
// third column beside it — so it uses neither wrapper.
export function DocView({ children }: { children: ReactNode }) {
  return (
    <main className="app-main">
      <div className="app-view app-view--doc">{children}</div>
    </main>
  );
}

export function FlushView({ children }: { children: ReactNode }) {
  return (
    <main className="app-main">
      <div className="app-view">{children}</div>
    </main>
  );
}
