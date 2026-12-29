// The Orbit Cloud runner's browser, as the web reads it (docs/runner-browser-design.md §5; P3 = B shared input,
// P5 = web only). The server answers GET /runners/:id/browser with 404 while its browser switch is off, and for
// any runner that is not the caller's own managed one: both read here as "no browser", so nothing is drawn.

import { queryOptions } from '@tanstack/react-query';
import { t as englishT, type createTranslator, type RunnerBrowserClearResponse, type RunnerBrowserState } from '@orbit/shared';
import { api, ApiError, getToken } from '../api';
import { accountQuery, inAccount } from './accounts';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

export const runnerBrowserCopy = (t: TranslateFn = englishT) => ({
  title: t('projects.runnerBrowserTitle'),
  viewOnly: t('projects.runnerBrowserViewOnly'),
  takeControl: t('projects.runnerBrowserTakeControl'),
  done: t('common.done'),
  controlling: t('projects.runnerBrowserControlling'),
  agentKeepsRunning: t('projects.runnerBrowserAgentKeepsRunning'),
  watching: t('projects.runnerBrowserWatching'),
  usedBy: t('projects.runnerBrowserUsedByLabel'),
  heldByNone: t('projects.runnerBrowserNotInUse'),
  heldBy: (title: string) => t('projects.runnerBrowserUsedBy', { title }),
  heldByUntitled: t('projects.runnerBrowserUsedByOther'),
  untitledSession: t('projects.runnerBrowserAnotherSession'),
  fit: t('projects.runnerBrowserFit'),
  actualSize: '100%',
  size: (percent: number | null) => `1280 × 800${percent ? ` · ${percent}%` : ''}`,
  pasteHint: (mac: boolean) => (mac ? t('projects.runnerBrowserPasteMac') : t('projects.runnerBrowserPasteCtrl')),
  pasting: t('projects.runnerBrowserPasting'),
  pasteTooLarge: t('projects.runnerBrowserPasteTooLarge'),
  pasteNoAnswer: t('projects.runnerBrowserPasteNoAnswer'),
  tabTitle: t('projects.runnerBrowserTabTitle'),
  live: t('projects.runnerBrowserLive'),
  connecting: t('common.menuBarConnecting'),
  disconnected: t('sessions.lineDisconnected'),
  section: t('projects.runnerBrowserTitle'),
  rowTitle: t('projects.runnerBrowserTitle'),
  idle: t('projects.runnerBrowserIdle'),
  running: t('common.running'),
  runningHeldBy: (title: string) => t('projects.runnerBrowserRunningUsedBy', { title }),
  unknown: t('sessions.composerNotReported'),
  openBrowser: t('sessions.ownerRequestOpenBrowser'),
  savedLogins: t('projects.runnerBrowserSavedLogins'),
  savedLoginsLine: t('projects.runnerBrowserSavedLoginsLine'),
  clear: t('projects.runnerBrowserClearLogins'),
  clearTitle: t('projects.runnerBrowserClearLoginsTitle'),
  clearBody: t('projects.runnerBrowserClearLoginsBody'),
  clearConfirm: t('common.clear'),
  clearAsked: t('projects.runnerBrowserClearAsked'),
  clearPending: t('projects.runnerBrowserClearPending'),
  clearFailed: t('projects.runnerBrowserClearFailed'),
  // The sign-in request's banner above the tab's bar (board 03-agent-tools frame ①, notes ④ ⑤).
  signInAsked: (site: string, title: string | null) => (title ? t('projects.runnerBrowserSignInAsked', { site, title }) : t('projects.runnerBrowserSignInTo', { site })),
  signedIn: t('sessions.ownerRequestImSignedIn'),
  signedInFailed: t('projects.runnerBrowserAnswerFailed'),
  // An engine sign-in this tab saw going through the runner's browser, and then fail: the card says so in the tab
  // the owner left, so this one says it too instead of staying on the vendor's last page.
  engineSignInFailed: (engine: string) => t('projects.runnerBrowserEngineSignInFailed', { engine }),
  engineSignInRetry: t('projects.runnerBrowserEngineSignInRetry'),
});
export const RUNNER_BROWSER_COPY = runnerBrowserCopy();

/** `GET /runners/:id/browser`, or null when the server has no browser for it (the switch off answers 404). */
export const runnerBrowserQuery = (runnerId: string) =>
  queryOptions({
    queryKey: ['runner-browser', runnerId],
    queryFn: async (): Promise<RunnerBrowserState | null> => {
      try {
        return await api<RunnerBrowserState>(`/runners/${runnerId}/browser`);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    // The state comes from the runner's heartbeat; reading it more often than that shows nothing new.
    refetchInterval: 15_000,
    retry: false,
    // The browser is the runner's: its heartbeat moves the workspace it serves.
    meta: { entities: ['workspace'] },
  });

/** `POST /runners/:id/browser/clear`: Clear saved logins, carried out at the runner's next heartbeat. */
export const clearRunnerBrowser = (runnerId: string) =>
  api<RunnerBrowserClearResponse>(`/runners/${runnerId}/browser/clear`, { method: 'POST' });

/** The viewer's WebSocket: the web login rides `access_token`, as a browser's WebSocket cannot set a header. */
export function runnerBrowserVncUrl(runnerId: string, origin: Location = window.location): string {
  const scheme = origin.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${origin.host}/api/runners/${runnerId}/browser/vnc?access_token=${encodeURIComponent(getToken() ?? '')}${accountQuery()}`;
}

/** The largest paste the server takes, in bytes of UTF-8 (browser-viewer.ts, MAX_PASTE_BYTES). */
export const MAX_PASTE_BYTES = 64 << 10;

/** The runner browser's tab of its own (board 02-control-view, option C): `/runners/:id/browser`. */
export function runnerBrowserTabPath(runnerId: string, control = false): string {
  return `/runners/${runnerId}/browser${control ? '?control=1' : ''}`;
}

/**
 * Opens the runner's browser in its tab, already in control or view only. One tab per runner (a named window), so
 * pressing twice does not take both of the runner's two streams. Called on the click, so no pop-up blocker stops it.
 */
export function openRunnerBrowserTab(runnerId: string, control: boolean): Window | null {
  return window.open(inAccount(runnerBrowserTabPath(runnerId, control)), `orbit-browser-${runnerId}`);
}

/** Whether the viewer runs on a Mac (or an iPad), whose paste key is ⌘V. */
export const isMacLike = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

/**
 * What the viewer says over its stream besides RFB, as text messages of JSON (browser-viewer.ts): whether it is in
 * control, and a paste; the server answers each paste.
 */
export type ViewerMessage = { type: 'control'; on: boolean } | { type: 'paste'; id: number; text: string };
export type ViewerAnswer = { type: 'pasted'; id: number; error?: string };

/** The part of noVNC's RFB this viewer uses (@novnc/novnc ships no types). */
export interface VncClient {
  viewOnly: boolean;
  scaleViewport: boolean;
  clipViewport: boolean;
  resizeSession: boolean;
  focusOnClick: boolean;
  /** The CSS background around the scaled picture. */
  background: string;
  addEventListener(type: 'connect' | 'disconnect', listener: (event: Event) => void): void;
  /** Text copied in the remote (RFB cut text, Latin-1), as `detail.text`. */
  addEventListener(type: 'clipboard', listener: (event: CustomEvent<{ text: string }>) => void): void;
  disconnect(): void;
  focus(): void;
}
/** noVNC's RFB, given the viewer's own WebSocket: it then carries the viewer's text messages too. */
export type VncClientClass = new (target: HTMLElement, channel: WebSocket, options?: { shared?: boolean }) => VncClient;

/** noVNC, loaded only when a viewer opens: its module probes the browser's codecs at load. */
export async function loadVnc(): Promise<VncClientClass> {
  return (await import('@novnc/novnc')).default as VncClientClass;
}
