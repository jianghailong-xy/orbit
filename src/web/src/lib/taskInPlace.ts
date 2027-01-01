import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { matchPath, useLocation, useNavigate, type Location } from 'react-router-dom';
import { otherAccountHolding, useSwitchAccount } from './accountLinks';
import { currentAccount, splitAccountPath } from './accounts';
import { routeId } from './idCodec';

/**
 * A task link opens where it was pressed (owner 2026-11-12).
 *
 * A link to a task — a chat reference, a card in a conversation, a watch line, a notification — is
 * `/tasks/<id>`, and that address sends a project's task to its project's page (TaskRoute). Pressed
 * inside a conversation, that took the reader out of the conversation, and ✕ left them on the
 * project page. Now a press on such a link anywhere but a task's own homes opens the task over the
 * page it was pressed on, as `?task=<id>` on that page's address: ✕ and Back return to the page as
 * it was, and the panel's project line is the way to the project.
 *
 * The homes keep their own rule: the Tasks page's routes open a task over their list, and a
 * project's page opens its tasks over itself. A pasted `/tasks/<id>` has no page under it, so it
 * still goes to TaskRoute.
 */
export const TASK_PARAM = 'task';

/**
 * Beside a conversation the open task is held here, not in the address (owner 2026-11-27): pressing
 * Task ›, or a task link in the conversation, opens it in the column without the URL changing. It
 * belongs to the conversation it was opened on, and leaving that conversation forgets it. ✕, Esc and
 * Task › close it; Back leaves the conversation, as it does with nothing open. A pasted address with
 * `?task=` still opens its task, as on every page.
 */
interface HeldTask {
  pathname: string;
  taskId: string;
  /** The reader opened it, with no task open before: it slides into the project column. */
  pressed?: boolean;
}
let held: HeldTask | null = null;
const heldListeners = new Set<() => void>();
function hold(next: HeldTask | null): void {
  held = next;
  for (const listener of heldListeners) listener();
}
function subscribeHeld(listener: () => void): () => void {
  heldListeners.add(listener);
  return () => heldListeners.delete(listener);
}
const readHeld = (): HeldTask | null => held;
const useHeldTask = (): HeldTask | null => useSyncExternalStore(subscribeHeld, readHeld, readHeld);

/** Whether the task beside this conversation was opened by a press, rather than shown by the page itself. */
export function useTaskPressedOpen(): boolean {
  const { pathname } = useLocation();
  const kept = useHeldTask();
  return kept?.pathname === pathname && kept.pressed === true;
}

/** A conversation's own page, where a task opens beside it without touching the address. */
export function isSessionPage(pathname: string): boolean {
  return matchPath('/sessions/:id', pathname) != null;
}

const HOMES = ['/tasks', '/tasks/:id', '/projects/:id', '/projects/:id/tasks/:taskId'];

/** Whether `pathname` is a page that already opens tasks over itself by its own route. */
export function isTaskHome(pathname: string): boolean {
  return HOMES.some((pattern) => matchPath(pattern, pathname) != null);
}

/** The task a same-origin `/tasks/<id>` link names, or null for any other link. A link carrying a
 *  query (`?createdIn=` names the conversation whose tasks it opens over) or a fragment means more than "this task". */
export function linkedTaskId(href: string, origin: string): string | null {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin || url.search || url.hash) return null;
  // The page's own links carry the team it is in; one that names another team is not this page's to open over itself.
  const { slug, path } = splitAccountPath(url.pathname);
  const here = currentAccount();
  if (slug && !(here?.kind === 'TEAM' && here.slug === slug)) return null;
  const match = /^\/tasks\/([^/]+)\/?$/.exec(path);
  return match ? decodeURIComponent(match[1]) : null;
}

/** The history state a task opened over a page carries: the entry under it is that page. */
interface TaskOverPageState {
  taskOverPage: true;
}

function openedOverPage(state: unknown): boolean {
  return (state as Partial<TaskOverPageState> | null)?.taskOverPage === true;
}

/** `location` with `taskId` open over it. */
function withTask(location: Location, taskId: string | null) {
  const search = new URLSearchParams(location.search);
  if (taskId) search.set(TASK_PARAM, routeId(taskId) ?? taskId);
  else search.delete(TASK_PARAM);
  const query = search.toString();
  return { pathname: location.pathname, search: query ? `?${query}` : '', hash: location.hash };
}

/** The task open over this page, if any. */
export function useTaskOverPage(): string | null {
  const location = useLocation();
  const kept = useHeldTask();
  if (kept && kept.pathname === location.pathname) return kept.taskId;
  const raw = new URLSearchParams(location.search).get(TASK_PARAM);
  return raw ? (routeId(raw) ?? raw) : null;
}

/**
 * Open a task over this page. From the page itself it is a new history entry, so Back closes it;
 * from a task already open it replaces that one, so Back never walks through every task looked at.
 */
export function useOpenTaskOverPage() {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(
    (taskId: string) => {
      const already = new URLSearchParams(location.search).has(TASK_PARAM);
      if (isSessionPage(location.pathname)) {
        const pressed = held?.pathname === location.pathname ? held.pressed : !already;
        hold({ pathname: location.pathname, taskId: routeId(taskId) ?? taskId, pressed });
        // A task the address opened gives way to this one, so closing it leaves nothing behind.
        if (already) navigate(withTask(location, null), { replace: true, state: location.state });
        return;
      }
      navigate(withTask(location, taskId), {
        replace: already,
        state: already ? location.state : ({ taskOverPage: true } satisfies TaskOverPageState),
      });
    },
    [location, navigate],
  );
}

/**
 * Show a task over this page in place of the address it has, adding no history entry: what a page
 * opens by itself (a task's own run conversation opens its task beside it, lib/taskRunSidebar), so
 * Back still leaves the page and ✕ takes the parameter off again. On a conversation's own page it is held
 * beside it, as a pressed Task › is, and the address is left alone.
 */
export function useShowTaskOverPage() {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(
    (taskId: string) => {
      if (isSessionPage(location.pathname)) {
        hold({ pathname: location.pathname, taskId: routeId(taskId) ?? taskId });
        return;
      }
      navigate(withTask(location, taskId), { replace: true, state: location.state });
    },
    [location, navigate],
  );
}

/** Close the task open over this page: back to the entry under it, or — opened by an address — the
 *  page's own address in its place. */
export function useCloseTaskOverPage() {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(() => {
    if (held && held.pathname === location.pathname) {
      hold(null);
      return;
    }
    if (openedOverPage(location.state)) navigate(-1);
    else navigate(withTask(location, null), { replace: true });
  }, [location, navigate]);
}

/**
 * Turn every plain press on a `/tasks/<id>` link outside the task homes into "open it over this
 * page". One listener on the document, in the capture phase, so every way a link is drawn — a
 * router `<Link>`, an `AppLink`, a Markdown reference, a plain `<a>` — gets the same rule without
 * each one being taught it. A modified press (⌘, Ctrl, Shift, middle button) is left to the browser:
 * a new tab is still the task's own address.
 */
export function useTaskLinksOpenInPlace() {
  const location = useLocation();
  const open = useOpenTaskOverPage();
  const switchTo = useSwitchAccount();
  // Leaving the conversation forgets the task held beside it.
  useEffect(() => {
    if (held && held.pathname !== location.pathname) hold(null);
  }, [location.pathname]);
  useEffect(() => {
    if (isTaskHome(location.pathname)) return;
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || (anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return;
      const taskId = linkedTaskId(anchor.getAttribute('href')!, window.location.origin);
      if (!taskId) return;
      event.preventDefault();
      event.stopPropagation();
      // A link somebody wrote may be to a task of another account of theirs (components/SameOriginLink).
      if (anchor.dataset.writtenLink !== undefined) {
        const path = `/tasks/${encodeURIComponent(taskId)}`;
        void otherAccountHolding(path).then((other) => {
          if (other) switchTo(other, path, { say: true });
          else open(taskId);
        });
        return;
      }
      open(taskId);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [location.pathname, open, switchTo]);
}
