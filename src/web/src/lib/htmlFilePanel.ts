import { useSyncExternalStore } from 'react';

/**
 * A file a reply's chip opened in the right panel (docs/mocks/html-preview-panel, owner 2026-11-29).
 *
 * The chip is deep in the transcript and the right column is the conversation's (WorkspaceView), so the two
 * meet here, as a docked task and its project column do (lib/taskColumnProject). WorkspaceView says it can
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
  panels: number;
}

let state: State = { open: null, panels: 0 };
const listeners = new Set<() => void>();

function set(next: State): void {
  state = next;
  for (const listener of listeners) listener();
}

export function openHtmlFile(request: HtmlFileRequest): void {
  set({ ...state, open: request });
}

export function closeHtmlFile(): void {
  if (state.open) set({ ...state, open: null });
}

/** WorkspaceView draws the panel while this is held; the release closes any file it was showing. */
export function registerHtmlFilePanel(): () => void {
  set({ ...state, panels: state.panels + 1 });
  return () => set({ open: null, panels: state.panels - 1 });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const read = (): State => state;

/** The file open in the panel, or null. */
export const useOpenHtmlFile = (): HtmlFileRequest | null => useSyncExternalStore(subscribe, read, read).open;

/** Whether a right panel is there to open a file in. */
export const useHtmlFilePanelAvailable = (): boolean => useSyncExternalStore(subscribe, read, read).panels > 0;
