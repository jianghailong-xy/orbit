import { SidePanel } from './ui/SidePanel';
import { PANEL_BREAKPOINT, useSideFit } from '../lib/panelLayout';
import { createContext, lazy, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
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
import { useHelpDrawer } from '../lib/helpDrawer';
import {
  closeHtmlFile,
  registerShellHtmlFilePanel,
  useOpenHtmlFile,
  useShellHtmlFilePanelActive,
} from '../lib/htmlFilePanel';
import { useIsMobile } from '../lib/useMediaQuery';

// A task open over the page its link was pressed on (lib/taskInPlace). Lazy, like the project
// page's panel: the transcript and editors it carries stay off every page's import path.
const LazyTaskOverPagePanel = lazy(async () => {
  const module = await import('./TaskOverPagePanel');
  return { default: module.TaskOverPagePanel };
});

// Fallback right-hand file preview panel for pages that do not mount their own column (such as
// ProjectDetailPage, where coordinator questions and project briefs link attachments). Lazy so
// highlight.js stays off routes until a file is actually previewed.
const LazyHtmlFilePanel = lazy(async () => {
  const module = await import('./HtmlFileView');
  return { default: module.HtmlFilePanel };
});

// The app shell: a persistent side nav plus a content region (the routed <Outlet/>).
// The nav stays mounted across every route; only the region's view changes. On narrow
// viewports the nav collapses into an off-canvas drawer (CSS, below the 768px breakpoint)
// toggled by the top bar's hamburger; the top bar and backdrop are hidden on desktop.
export function AppShell() {
  const shell = useRef<HTMLDivElement>(null);
  const htmlMode = useSideFit(shell, { width: 560, keepMain: 400, dockAt: PANEL_BREAKPOINT.desktop });
  const loc = useLocation();
  const isMobile = useIsMobile();
  const help = useHelpDrawer();
  const [navOpen, setNavOpen] = useState(false);
  const [htmlExpanded, setHtmlExpanded] = useState(false);
  const openNav = useCallback(() => setNavOpen(true), []);
  // Any navigation (nav item, session row, deep link) closes the drawer so the chosen
  // view isn't left sitting under the overlay.
  useEffect(() => setNavOpen(false), [loc.pathname]);
  useEffect(() => (isMobile ? undefined : registerShellHtmlFilePanel()), [isMobile]);
  const shellPanelActive = useShellHtmlFilePanelActive();
  const htmlFile = useOpenHtmlFile();
  const shellHtmlShown = shellPanelActive && htmlFile != null && !isMobile;
  useEffect(() => {
    if (shellPanelActive) closeHtmlFile();
  }, [loc.pathname, shellPanelActive]);
  useEffect(() => {
    if (!htmlFile) setHtmlExpanded(false);
  }, [htmlFile]);
  const shellHtmlFileKey = shellHtmlShown ? htmlFile.key : null;
  useEffect(() => {
    if (shellHtmlFileKey && help.open) help.closeHelp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shellHtmlFileKey]);
  useEffect(() => {
    if (help.open && shellPanelActive) closeHtmlFile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [help.open]);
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
    <div ref={shell} className={`app-shell${shellHtmlShown && htmlExpanded ? ' html-expanded' : ''}`}>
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
      {shellHtmlShown && htmlFile && (
        <SidePanel mode={htmlExpanded ? 'docked' : htmlMode} onClose={closeHtmlFile}
          className={`app-html-column${htmlExpanded ? ' is-expanded' : ''}`}
          label={htmlFile.name}
        >
          <LazyBoundary fallback={null}>
            <LazyHtmlFilePanel
              file={htmlFile}
              back={null}
              onClose={closeHtmlFile}
              expanded={htmlExpanded}
              onExpandedChange={setHtmlExpanded}
            />
          </LazyBoundary>
        </SidePanel>
      )}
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
// FlushView is full-bleed inside one panel, and BareView leaves the view un-styled so
// multi-panel pages (Workspace, Drive, Scheduled, Wiki) render their own `.panel` children. The task
// list is the exception — it renders its own <main> so its detail panel can sit as a
// third column beside it — so it uses none of these wrappers.
export function DocView({ children }: { children: ReactNode }) {
  return (
    <main className="app-main">
      <div className="app-view app-view--doc panel">{children}</div>
    </main>
  );
}

export function FlushView({ children }: { children: ReactNode }) {
  return (
    <main className="app-main">
      <div className="app-view panel">{children}</div>
    </main>
  );
}

export function BareView({ children }: { children: ReactNode }) {
  return (
    <main className="app-main">
      <div className="app-view">{children}</div>
    </main>
  );
}
