import { useEffect, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import type { ProjectLandingCandidateDto } from '@orbit/shared';
import { encodeId } from './idCodec';
import { rightSlot } from './rightSlot';

/**
 * The landing whose details are open in the right-hand panel (docs/mocks/landing-details-side-panel). A landing
 * card is deep in a transcript, a project's list or its page, and the panel is the shell's, so the two meet here.
 * It is held outside the address, as a task beside a conversation is (lib/taskInPlace), and belongs to the page
 * it was opened on: leaving that page forgets it.
 */
export interface OpenLanding {
  pathname: string;
  projectId: string;
  /** What the pressed card had, drawn until the panel's own read answers. */
  candidate: ProjectLandingCandidateDto;
  onOpenSession?: (sessionId: string) => void;
}

type PanelState = OpenLanding & { watchPath?: string };
let current: PanelState | null = null;

/** Keep the panel mounted on the source page until navigation to the verifier commits. */
export function watchLandingSession(id: string): void {
  if (current) set({ ...current, watchPath: `/sessions/${encodeId(id)}` });
}

const listeners = new Set<() => void>();

function set(next: PanelState | null): void {
  current = next;
  for (const listener of listeners) listener();
}

export function openLandingPanel(landing: OpenLanding): void {
  rightSlot.resume('landing');
  set(landing);
}

export function closeLandingPanel(): void {
  if (current) set(null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const read = (): PanelState | null => current;

/** The landing open over this page, or null. Read by the shell, which forgets it once the page is left. */
export function useOpenLanding(): OpenLanding | null {
  const { pathname } = useLocation();
  const open = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    if (current && current.pathname !== pathname) {
      set(current.watchPath === pathname ? { ...current, pathname, watchPath: undefined } : null);
    }
  }, [pathname]);
  return open?.pathname === pathname || open?.watchPath === pathname ? open : null;
}
