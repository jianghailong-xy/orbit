import { rightSlot } from './rightSlot';
import { useSyncExternalStore } from 'react';

/**
 * A file a reply's chip opened in the right panel (docs/mocks/html-preview-panel, owner 2026-11-29).
 *
 * The chip is deep in the transcript and the right column is the conversation's (WorkspaceView), so the two
 * meet here. WorkspaceView says it can
 * draw the panel (`registerHtmlFilePanel`); where nothing does (a phone, the public shared page), the chip
 * opens its dialog instead.
 */
export interface HtmlFileRequest {
  /** Which file, so its chip can show it is the one open: `attachment:<id>` or `artifact:<path>`. */
  key: string;
  name: string;
  /** Where it is, for the panel's second line: the path a reply named it by, or null for an attachment. */
  path: string | null;
  /** Optional MIME type when the attachment metadata carried one. */
  mime?: string;
  /** An object URL of the file's bytes (the transcript's resolvers); the caller revokes it. */
  load: () => Promise<string>;
  /** Why a read failed, for a chip that says so itself (an attachment whose bytes have gone). */
  onError?: (error: unknown) => void;
}

interface State {
  open: HtmlFileRequest | null;
  /** Page-owned right panels (e.g. WorkspaceView's right column); take precedence over the shell fallback. */
  panels: number;
  /** Shell-level fallback right panel (AppShell), used on document pages such as ProjectDetailPage. */
  shellPanels: number;
}

let state: State = { open: null, panels: 0, shellPanels: 0 };
const listeners = new Set<() => void>();

function set(next: State): void {
  state = next;
  for (const listener of listeners) listener();
}

export function openHtmlFile(request: HtmlFileRequest): void {
  rightSlot.resume('html');
  set({ ...state, open: request });
}

export function closeHtmlFile(): void {
  if (state.open) set({ ...state, open: null });
}

/** WorkspaceView draws the panel while this is held; the release closes any file it was showing. */
export function registerHtmlFilePanel(): () => void {
  set({ ...state, panels: state.panels + 1 });
  return () => set({ ...state, open: null, panels: Math.max(0, state.panels - 1) });
}

/** AppShell holds the fallback panel while mounted on desktop; yields whenever a page-owned panel is active. */
export function registerShellHtmlFilePanel(): () => void {
  set({ ...state, shellPanels: state.shellPanels + 1 });
  return () => {
    const shellPanels = Math.max(0, state.shellPanels - 1);
    set({ ...state, open: state.panels === 0 && shellPanels === 0 ? null : state.open, shellPanels });
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const read = (): State => state;

/** The file open in the panel, or null. */
export const useOpenHtmlFile = (): HtmlFileRequest | null => useSyncExternalStore(subscribe, read, read).open;

/** Whether a right panel is there to open a file in. */
export const useHtmlFilePanelAvailable = (): boolean => {
  const s = useSyncExternalStore(subscribe, read, read);
  return s.panels + s.shellPanels > 0;
};

/** Whether the shell-level fallback panel should render (no page-owned panel has taken the slot). */
export const useShellHtmlFilePanelActive = (): boolean => {
  const s = useSyncExternalStore(subscribe, read, read);
  return s.panels === 0 && s.shellPanels > 0;
};
