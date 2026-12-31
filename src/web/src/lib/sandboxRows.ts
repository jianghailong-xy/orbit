import {
  formatUiDate,
  formatUiNumber,
  type AccountSandboxView,
  type SandboxEventView,
  type SandboxPreviewFilesReason,
  type SandboxPreviewFilesStep,
  type SandboxPreviewView,
  type SandboxPurgeReason,
  type SandboxView,
  type UiLanguage,
} from '@orbit/shared';
import { englishTranslator, type Translator } from './locale';

/**
 * What the session panel's Sandboxes row says about one sandbox (docs/sandbox-design.md §9): the pure part of
 * SessionSandboxesStrip, so the words are held by tests over payloads a real apiserver answered. Settings → Sandboxes
 * (pages/settings/SandboxesPage.tsx) says a sandbox the same way and adds its history and its core-hours.
 */

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

const STATE_WORD_KEY = {
  RESOLVING: 'settings.sandboxesStateStarting',
  PROVISIONING: 'settings.sandboxesStateStarting',
  UNPACKING: 'settings.sandboxesStateStarting',
  STARTING: 'settings.sandboxesStateStarting',
  SEEDING: 'settings.sandboxesStateSeeding',
  RUNNING: 'settings.sandboxesStateRunning',
  STOPPING: 'settings.sandboxesStateStopping',
  STOPPED: 'settings.sandboxesStateStopped',
  CANCELLED: 'settings.sandboxesStateCancelled',
  WAKING: 'settings.sandboxesStateWaking',
  FAILED: 'settings.sandboxesStateFailed',
  PURGED: 'settings.sandboxesStateDeleted',
  QUEUED: 'settings.sandboxesStateQueued',
} as const satisfies Record<SandboxView['state'], Parameters<Translator['t']>[0]>;

/**
 * Asks the session's Sandboxes strip to open on one sandbox (`detail.id`, its id as the session's list holds it):
 * a sandbox notice's `Open in Sandboxes ›` in the conversation.
 */
export const SANDBOX_REVEAL_EVENT = 'orbit-sandbox-reveal';

const STOP_WORD_KEY = {
  AGENT: 'settings.sandboxesStopReasonAgent',
  OWNER: 'settings.sandboxesStopReasonOwner',
  ADMIN: 'settings.sandboxesStopReasonAdmin',
  SESSION_ENDED: 'settings.sandboxesStopReasonSessionEnded',
  TTL: 'settings.sandboxesStopReasonTtl',
  IDLE: 'settings.sandboxesStopReasonIdle',
  ACCOUNT_DISABLED: 'settings.sandboxesStopReasonAccountDisabled',
  SWITCHED_OFF: 'settings.sandboxesStopReasonSwitchedOff',
  LOST: 'settings.sandboxesStopReasonLost',
  OUT_OF_MEMORY: 'settings.sandboxesStopReasonOom',
  NETWORK_UNCONFINED: 'settings.sandboxesStopReasonNetwork',
  NO_CAPACITY: 'settings.sandboxesStopReasonNoCapacity',
  TURNED_OFF_IN_SETTINGS: 'settings.sandboxesStopReasonSettings',
  PLAN_LIMIT: 'settings.sandboxesStopReasonPlanLimit',
  PLAN_NOT_STARTED: 'settings.sandboxesStopReasonPlanNotStarted',
} as const satisfies Record<NonNullable<SandboxView['stopReason']>, Parameters<Translator['t']>[0]>;

/** Why a queued sandbox is held by its account's plan rather than waiting for room. */
export const HOLD_REASON_KEY = {
  PLAN_NOT_STARTED: 'settings.sandboxesStopReasonPlanNotStarted',
  CORE_HOURS: 'settings.sandboxesHoldCoreHours',
  BALANCE_EMPTY: 'settings.sandboxesHoldBalance',
  SPEND_CAP: 'settings.sandboxesHoldCap',
  MEMBER_CAP: 'settings.sandboxesHoldMember',
  RUNNING: 'settings.sandboxesHoldRunning',
} as const satisfies Record<NonNullable<SandboxView['hold']>, Parameters<Translator['t']>[0]>;

const PURGE_WORD_KEY = {
  EXPIRED: 'settings.sandboxesPurgeReasonExpired',
  AGENT: 'settings.sandboxesPurgeReasonAgent',
  OWNER: 'settings.sandboxesPurgeReasonOwner',
  ACCOUNT_DELETED: 'settings.sandboxesPurgeReasonAccountDeleted',
  RECYCLED: 'settings.sandboxesPurgeReasonRecycled',
} as const satisfies Record<SandboxPurgeReason, Parameters<Translator['t']>[0]>;

const resolveT = (t?: unknown): Translator['t'] => (typeof t === 'function' ? (t as Translator['t']) : englishTranslator.t);
const resolveLocale = (locale?: unknown): UiLanguage => (locale === 'zh-Hans' || locale === 'en' ? locale : 'en');

/** Why a sandbox stopped. A team whose plan has ended has the code of one that never had a plan, and its own words. */
export const stopReasonWord = ({ stopReason: reason, planEnded }: Partial<Pick<SandboxView, 'stopReason' | 'planEnded'>>, t: Translator['t'] = englishTranslator.t): string => {
  if (!reason) return '';
  if (planEnded) return t('settings.sandboxesStopReasonPlanEnded');
  const key = STOP_WORD_KEY[reason];
  return key ? t(key) : reason;
};

const purgeReasonWord = (reason: SandboxPurgeReason, t: Translator['t']): string => {
  const key = PURGE_WORD_KEY[reason];
  return key ? t(key) : reason;
};

/** The folded Sandboxes header's count while any sandbox waits for room, which it counts apart from those running or on
 *  their way (§16.8): "1 running · 1 queued", "1 queued" with none running. Null with none queued: the Background row's
 *  own count then stands. */
export function queuedCountLine(
  rows: ReadonlyArray<Pick<SandboxView, 'state'>>,
  t: Translator['t'] = englishTranslator.t,
): string | null {
  const queued = rows.filter((row) => row.state === 'QUEUED').length;
  if (queued === 0) return null;
  const running = rows.filter((row) => !['QUEUED', 'STOPPED', 'CANCELLED', 'FAILED', 'PURGED'].includes(row.state)).length;
  if (running > 0) return t('settings.sandboxesHomeRunningQueued', { running: String(running), queued: String(queued) });
  return t('settings.sandboxesHomeQueued', { count: String(queued) });
}

/** Running first (those still coming up with them), then stopped, cancelled and failed, then deleted; each group newest first. */
export function orderSandboxes(rows: readonly SandboxView[]): SandboxView[] {
  const rank = (row: SandboxView) => {
    if (row.state === 'PURGED') return 2;
    return row.state === 'STOPPED' || row.state === 'CANCELLED' || row.state === 'FAILED' ? 1 : 0;
  };
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row) - rank(b.row) || b.row.createdAt.localeCompare(a.row.createdAt) || a.index - b.index)
    .map(({ row }) => row);
}

const size = (bytes: number): string => {
  if (bytes >= GIB) return `${Math.round((bytes / GIB) * 10) / 10} GB`;
  return `${Math.max(1, Math.round(bytes / MIB))} MB`;
};

/** "1.2 GB of 10 GB", or just the size until the supervisor has measured it. */
export function diskLine(row: SandboxView, tArg: Translator['t'] = englishTranslator.t): string {
  const t = resolveT(tArg);
  const total = `${row.diskGiB} GB`;
  if (row.diskUsedBytes === null) return t('settings.sandboxesDiskSize', { gb: String(row.diskGiB) });
  return t('settings.sandboxesDiskOf', { used: size(Number(row.diskUsedBytes)), total });
}

/** What the sandbox is for, as its creator said: the row's headline. Null on one made before create asked for it. */
export function purposeLine(row: SandboxView): string | null {
  return row.purpose?.trim() || null;
}

/**
 * The image's short name: the reference's last path component with its tag, without the registry, the path before it or
 * an `@sha256:…` it carries. `10.66.0.1:5000/orbit-sandbox@sha256:5653ad48…` reads "orbit-sandbox".
 */
export function imageName(row: SandboxView): string {
  const named = row.imageRef.split('@')[0];
  return named.slice(named.lastIndexOf('/') + 1) || row.imageRef;
}

const SANDBOX_OS_KEY = {
  LINUX: { name: 'settings.sandboxesOsLinuxName', use: 'settings.sandboxesOsLinuxUse' },
  WINDOWS: { name: 'settings.sandboxesOsWindowsName', use: 'settings.sandboxesOsWindowsUse' },
  ANDROID: { name: 'settings.sandboxesOsAndroidName', use: 'settings.sandboxesOsAndroidUse' },
  MACOS: { name: 'settings.sandboxesOsMacosName', use: 'settings.sandboxesOsMacosUse' },
} as const satisfies Record<string, { name: Parameters<Translator['t']>[0]; use: Parameters<Translator['t']>[0] }>;

/** Each type of sandbox, and what it is for in a few words (docs/mocks/sandbox-os-label), as catalog keys. */
export const SANDBOX_OS: Partial<Record<string, (typeof SANDBOX_OS_KEY)[keyof typeof SANDBOX_OS_KEY]>> = SANDBOX_OS_KEY;

/** Android, Windows and macOS machines are discarded on stop: no disk is kept, and they cannot be woken. */
export const isEphemeral = (row: Pick<SandboxView, 'kind'>): boolean => row.kind === 'ANDROID' || row.kind === 'WINDOWS' || row.kind === 'MACOS';

/** The operating system a sandbox runs. A payload from before kinds is Linux; null for a kind this build does not know. */
export function osName(row: Pick<SandboxView, 'kind'>, tArg: Translator['t'] = englishTranslator.t): string | null {
  const key = SANDBOX_OS[row.kind ?? 'LINUX']?.name;
  return key ? resolveT(tArg)(key) : null;
}

/** What a sandbox runs, after its system's name: an Android, Windows or macOS machine's profile, else its image. */
export function machineDetail(row: SandboxView): string | null {
  return isEphemeral(row) ? row.profile || null : imageName(row);
}

/** "Linux · orbit-sandbox", "Windows · win11-dev", "Android · api36-phone", "macOS · macos26-dev". */
export function machineLabel(row: SandboxView, tArg: Translator['t'] = englishTranslator.t): string {
  return [osName(row, tArg), machineDetail(row)].filter(Boolean).join(' · ');
}

export const ANDROID_STOP_COPY = englishTranslator.t('settings.sandboxesAndroidStopCopy');
export const WINDOWS_STOP_COPY = englishTranslator.t('settings.sandboxesWindowsStopCopy');
export const MACOS_STOP_COPY = englishTranslator.t('settings.sandboxesMacosStopCopy');

/** What stopping a sandbox does, in its confirmation; null for Linux, whose copy depends on the surface. */
export function ephemeralStopCopy(row: SandboxView, tArg: Translator['t'] = englishTranslator.t): string | null {
  const t = resolveT(tArg);
  if (row.kind === 'WINDOWS') return t('settings.sandboxesWindowsStopCopy');
  if (row.kind === 'MACOS') return t('settings.sandboxesMacosStopCopy');
  return row.kind === 'ANDROID' ? t('settings.sandboxesAndroidStopCopy') : null;
}

export function stateLine(row: SandboxView, tArg: Translator['t'] = englishTranslator.t): string {
  const t = resolveT(tArg);
  if (row.kind === 'ANDROID' && row.state === 'PURGED') {
    return row.stopReason
      ? t('settings.sandboxesStateStoppedDeviceDiscarded', { reason: stopReasonWord(row, t) })
      : t('settings.sandboxesStateDeviceDiscarded');
  }
  if ((row.kind === 'WINDOWS' || row.kind === 'MACOS') && row.state === 'PURGED') {
    return row.stopReason
      ? t('settings.sandboxesStateStoppedFilesDeleted', { reason: stopReasonWord(row, t) })
      : t('settings.sandboxesStateFilesDeleted');
  }
  // A reset of an Android, Windows or macOS machine is a stop with no reason, back to RUNNING with its TTL kept
  // (docs/windows-sandbox-design.md §D2).
  if (isEphemeral(row) && row.state === 'STOPPING' && !row.stopReason) return t('settings.sandboxesStateResetting');
  // Its session was ended, which stops it within a minute.
  if (row.sessionEnded && row.state === 'RUNNING') return t('settings.sandboxesStateStopping');
  const word = t(STATE_WORD_KEY[row.state]);
  if ((row.state === 'STOPPED' || row.state === 'CANCELLED') && row.stopReason) {
    return `${word}: ${stopReasonWord(row, t)}`;
  }
  return word;
}

/** "14:32", in the reader's own time zone. */
const clock = (iso: string): string => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "started 12:40 · 1h 50m left" for a running one ("1h 50m left" from an apiserver that does not send its run's
 *  start); "Waiting for room · position 2 · since 14:02" for a queued one (§16.8: since S35 no time it stops waiting), or the
 *  server's words for what holds it when that is no room but its account's allowance (`hold`);
 *  "Disk kept until Jan 3, 2027" for a stopped one; null when it has none of these. */
export function timeLine(
  row: SandboxView,
  now: number,
  withStart = true,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string | null {
  if (row.hold && row.message) return row.message;
  if (row.state === 'QUEUED') {
    return [
      t('settings.sandboxesWaitingForRoom'),
      row.queuePosition && t('settings.sandboxesPosition', { pos: String(row.queuePosition) }),
      row.queuedAt && t('settings.sandboxesSinceClock', { time: clock(row.queuedAt) }),
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (row.state === 'RUNNING' && row.stopsAt) {
    const started = withStart && row.runStartedAt ? t('settings.sandboxesStartedClock', { time: clock(row.runStartedAt) }) : null;
    const minutes = Math.max(0, Math.ceil((Date.parse(row.stopsAt) - now) / 60_000));
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    const left =
      minutes < 1
        ? started
          ? t('settings.sandboxesStopsNowLower')
          : t('settings.sandboxesStopsNow')
        : h > 0
          ? t('settings.sandboxesTimeLeftHours', { hours: String(h), minutes: String(m) })
          : t('settings.sandboxesTimeLeftMinutes', { minutes: String(m) });
    return [started, left].filter(Boolean).join(' · ');
  }
  if (!isEphemeral(row) && row.state === 'STOPPED' && row.purgeAt) {
    return t('settings.sandboxesDiskKeptUntil', {
      date: formatUiDate(new Date(row.purgeAt), locale, { month: 'short', day: 'numeric', year: 'numeric' }),
    });
  }
  return null;
}

/** "12:40" on the reader's today, "Dec 16, 21:05" on another day of this year, "Oct 15, 2025, 10:02" before it. */
function when(iso: string, now: number, locale: UiLanguage): string {
  const at = new Date(iso);
  const today = new Date(now);
  if (at.toDateString() === today.toDateString()) return clock(iso);
  const year = at.getFullYear() === today.getFullYear() ? undefined : 'numeric';
  return `${formatUiDate(at, locale, { month: 'short', day: 'numeric', year })}, ${clock(iso)}`;
}

const STARTING: ReadonlySet<SandboxView['state']> = new Set(['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'WAKING']);

/**
 * When a sandbox ran, as the first cell of its History row's strip (docs/mocks/sandbox-run-start-native/history-rows.png):
 * Started 12:40 when its latest run started (Started Dec 16, 22:40 on another day), whether it runs, has stopped or is
 * deleted; Since 14:03 while it starts (asked for then), and Made 11:30 for one that never ran. Null while it waits for
 * room (its first line says since when) or stops, and from an apiserver that does not send these times.
 */
export function runWhen(
  row: SandboxView,
  now: number,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): { label: string; value: string } | null {
  if (row.state === 'RUNNING' || row.state === 'SEEDING') {
    return row.runStartedAt ? { label: t('settings.sandboxesWhenStarted'), value: when(row.runStartedAt, now, locale) } : null;
  }
  if (STARTING.has(row.state)) {
    return row.requestedAt ? { label: t('settings.sandboxesWhenSince'), value: when(row.requestedAt, now, locale) } : null;
  }
  if (!['STOPPED', 'CANCELLED', 'FAILED', 'PURGED'].includes(row.state)) return null;
  if (!row.runStartedAt) {
    return row.requestedAt === undefined ? null : { label: t('settings.sandboxesWhenMade'), value: when(row.createdAt, now, locale) };
  }
  return { label: t('settings.sandboxesWhenStarted'), value: when(row.runStartedAt, now, locale) };
}

/** What a sandbox holds, on its History row's strip: the cores and memory it asked for, and its disk ("5.8 / 40 GB"
 *  with a meter once measured, its size alone before that or once deleted); no disk for Android, Windows and macOS. */
export function historyResources(
  row: SandboxView,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): { cpu: string; memory: string; disk: SandboxResourceStrip['disk'] | null } {
  const strip = sandboxResourceStrip(row, t, locale);
  if (isEphemeral(row)) return { cpu: strip.cpu, memory: strip.memory, disk: null };
  if (row.state === 'PURGED') return { ...strip, disk: { detail: `${row.diskGiB} GB`, percent: null, warn: false } };
  return strip;
}

/** The confirmation's words: what is deleted, and that it cannot be undone. */
export function deleteQuestion(
  row: SandboxView,
  t: Translator['t'] = englishTranslator.t,
): { title: string; description: string } {
  const image = imageName(row);
  const used =
    row.diskUsedBytes === null
      ? t('settings.sandboxesDeleteDiskSize', { gb: String(row.diskGiB) })
      : t('settings.sandboxesDeleteDiskUsed', { disk: diskLine(row, t) });
  return {
    title: t('settings.sandboxesDeleteTitle', { image }),
    description: t('settings.sandboxesDeleteDesc', { used }),
  };
}

const DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

/** "Dec 3, 2026, 3:39 AM", in the reader's own time zone. */
export function historyTime(iso: string, localeArg: UiLanguage = 'en'): string {
  return formatUiDate(new Date(iso), resolveLocale(localeArg), { ...DAY, hour: 'numeric', minute: '2-digit' });
}

const PREVIEW_FILES_STEP_KEY = {
  WAKING_RUNNER: 'settings.sandboxesPreviewFilesWakingRunner',
  RUNNER_WAITING_CAPACITY: 'settings.sandboxesPreviewFilesRunnerWaitingCapacity',
  CONNECTING_FILES: 'settings.sandboxesPreviewFilesConnecting',
  RECONNECTING_FILES: 'settings.sandboxesPreviewFilesReconnecting',
} as const satisfies Record<SandboxPreviewFilesStep, Parameters<Translator['t']>[0]>;

const PREVIEW_FILES_REASON_KEY = {
  RUNNER_NO_ANSWER: 'settings.sandboxesPreviewFilesRunnerNoAnswer',
  RUNNER_NO_CAPACITY: 'settings.sandboxesPreviewFilesRunnerNoCapacity',
  CHECKOUT_GONE: 'settings.sandboxesPreviewFilesCheckoutGone',
  LOST_TOO_OFTEN: 'settings.sandboxesPreviewFilesLostTooOften',
  OTHER_MOUNT: 'settings.sandboxesPreviewFilesOtherMount',
  ASK_AGENT: 'settings.sandboxesPreviewFilesAskAgent',
} as const satisfies Record<SandboxPreviewFilesReason, Parameters<Translator['t']>[0]>;

/** The step line on a preview row while its files connect (design.md §3 table 1). */
export function previewProgressLine(
  sandbox: SandboxView,
  preview: SandboxPreviewView,
  t: Translator['t'] = englishTranslator.t,
): string | null {
  if (preview.state === 'STOPPED' || preview.state === 'REVOKED') return null;
  if (preview.filesStep) return t(PREVIEW_FILES_STEP_KEY[preview.filesStep]);
  if (preview.state === 'STARTING') {
    return sandbox.state === 'QUEUED'
      ? t('settings.sandboxesPreviewStartQueued')
      : t('settings.sandboxesPreviewStateStarting');
  }
  return null;
}

/** Why the preview's files are not connected, when the server sent `filesReason` (design.md §3 table 2). */
export function previewFilesReasonLine(
  preview: SandboxPreviewView,
  t: Translator['t'] = englishTranslator.t,
): string | null {
  return preview.filesReason ? t(PREVIEW_FILES_REASON_KEY[preview.filesReason]) : null;
}

/** Files' reason first, then the app's own error, each on its own line when both are present. */
export function previewFailureLines(
  preview: SandboxPreviewView,
  t: Translator['t'] = englishTranslator.t,
): string[] {
  const files = previewFilesReasonLine(preview, t);
  return [files, preview.failure].filter((line): line is string => !!line);
}

/** One line for Settings → Active previews: progress, else live/starting/stopped, with failure text when relevant. */
export function previewStatusLine(
  sandbox: SandboxView,
  preview: SandboxPreviewView,
  t: Translator['t'] = englishTranslator.t,
): string {
  const progress = previewProgressLine(sandbox, preview, t);
  const failures = previewFailureLines(preview, t);
  if (progress) return failures.length > 0 ? `${progress} · ${failures.join(' · ')}` : progress;
  if (preview.state === 'LIVE') {
    return failures.length > 0
      ? `${t('settings.sandboxesPreviewStateLive')} · ${failures.join(' · ')}`
      : t('settings.sandboxesPreviewStateLive');
  }
  if (preview.state === 'STARTING') return t('settings.sandboxesPreviewStateStarting');
  if (preview.state === 'FAILED') {
    return failures.length > 0 ? failures.join(' · ') : t('settings.sandboxesStateFailed');
  }
  return t('settings.sandboxesPreviewStateStopped');
}

/** Beside every files failure and every app failure while the preview is not revoked (design.md §3 table 2). */
export function previewShowsTryAgain(preview: SandboxPreviewView): boolean {
  if (preview.state === 'REVOKED' || preview.state === 'STOPPED') return false;
  if (preview.filesReason) return true;
  if (preview.failure) return true;
  return false;
}

/** Poll every three seconds while a preview connects its files or the sandbox is between states. */
export function sandboxPreviewsNeedFastRefresh(rows: SandboxView[] | undefined): boolean {
  if (!rows) return false;
  const unsettled = new Set(['STOPPED', 'CANCELLED', 'FAILED', 'PURGED']);
  return rows.some(
    (row) =>
      ((row.state !== 'RUNNING' || row.sessionEnded) && !unsettled.has(row.state))
      || row.previews?.some(
        (preview) =>
          preview.state === 'STARTING'
          || preview.filesStep === 'CONNECTING_FILES'
          || preview.filesStep === 'RECONNECTING_FILES',
      ),
  );
}

/** A queued sandbox as All sandboxes says it: "Queued: waiting for room since 14:02" (no "until" since S35), or what holds it. */
export function queuedLine(row: SandboxView, tArg: Translator['t'] = englishTranslator.t): string {
  if (row.hold && row.message) return row.message;
  const t = resolveT(tArg);
  return row.queuedAt
    ? t('settings.sandboxesQueuedWaitingSince', { time: clock(row.queuedAt) })
    : t('settings.sandboxesQueuedWaiting');
}

/** A queued sandbox on this month's by-sandbox list: "Queued · position 2", or "Held: the plan has not started". */
export function queuedPlaceLine(row: SandboxView, tArg: Translator['t'] = englishTranslator.t): string {
  const t = resolveT(tArg);
  if (row.hold) return t('settings.sandboxesHeld', { reason: t(row.planEnded ? 'settings.sandboxesStopReasonPlanEnded' : HOLD_REASON_KEY[row.hold]) });
  return row.queuePosition
    ? t('settings.sandboxesQueuedPosition', { pos: String(row.queuePosition) })
    : t('settings.sandboxesStateQueued');
}

/**
 * "45 s", "12 min", "12 min 5 s", and hours where it waited hours, "2 h 10 min": a wait as the server's notices say it
 * (apiserver sandbox-queue.ts `spokenWait`).
 */
export function waitLine(ms: number, t: Translator['t'] = englishTranslator.t): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) return t('settings.sandboxesWaitSec', { seconds: String(seconds) });
  if (minutes >= 60) {
    const rest = minutes % 60;
    const hours = Math.floor(minutes / 60);
    return rest === 0
      ? t('settings.sandboxesWaitHours', { hours: String(hours) })
      : t('settings.sandboxesWaitHoursMin', { hours: String(hours), minutes: String(rest) });
  }
  return seconds === 0
    ? t('settings.sandboxesWaitMin', { minutes: String(minutes) })
    : t('settings.sandboxesWaitMinSec', { minutes: String(minutes), seconds: String(seconds) });
}

/** How a request's wait for room ended, on its history's QUEUE_ENDED line (§16.8). */
function queueEndLine(event: SandboxEventView, t: Translator['t']): string {
  const wait = typeof event.waitedMs === 'number' ? waitLine(event.waitedMs, t) : null;
  switch (event.queueOutcome) {
    case 'STARTED':
      return wait ? t('settings.sandboxesHistoryQueueStartedAfter', { wait }) : t('settings.sandboxesHistoryQueueStarted');
    // Written only before S35, when the queue had a limit; such a line keeps its words.
    case 'TIMED_OUT':
      return wait ? t('settings.sandboxesHistoryQueueTimedOutAfter', { wait }) : t('settings.sandboxesHistoryQueueTimedOut');
    case 'CANCELLED':
      return t('settings.sandboxesHistoryQueueCancelled');
    case 'CANNOT_FIT':
      return t('settings.sandboxesHistoryQueueCannotFit');
    default:
      return t('settings.sandboxesHistoryQueueLeft');
  }
}

/**
 * What one line of a sandbox's history says happened, before the session it names (Settings → Sandboxes): "Created",
 * "Stopped: idle for 15 minutes", "Woken", "Failed: …", "Deleted: 30 days after its last stop".
 */
export function historyLine(event: SandboxEventView, tArg: Translator['t'] = englishTranslator.t): string {
  const t = resolveT(tArg);
  switch (event.kind) {
    case 'CREATED':
      return t('settings.sandboxesHistoryCreated');
    case 'WOKEN':
      return t('settings.sandboxesHistoryWoken');
    case 'STOPPED':
      return event.stopReason
        ? `${t('settings.sandboxesStateStopped')}: ${stopReasonWord(event, t)}`
        : t('settings.sandboxesStateStopped');
    case 'FAILED':
      return event.detail
        ? t('settings.sandboxesFailedReason', { reason: event.detail })
        : t('settings.sandboxesStateFailed');
    case 'PURGED':
      return event.purgeReason
        ? t('settings.sandboxesDeletedReason', { reason: purgeReasonWord(event.purgeReason, t) })
        : t('settings.sandboxesStateDeleted');
    case 'QUEUED':
      return t('settings.sandboxesHistoryQueuedForRoom');
    case 'QUEUE_ENDED':
      return queueEndLine(event, t);
    default:
      return event.kind;
  }
}

/** A deleted sandbox's own line: "Deleted on Nov 14, 2026: 30 days after its last stop". Null while it is kept. */
export function deletedLine(
  row: AccountSandboxView,
  tArg: Translator['t'] = englishTranslator.t,
  localeArg: UiLanguage = 'en',
): string | null {
  const t = resolveT(tArg);
  const locale = resolveLocale(localeArg);
  if (row.state !== 'PURGED') return null;
  const date = row.purgedAt ? formatUiDate(new Date(row.purgedAt), locale, DAY) : null;
  if (isEphemeral(row)) {
    const label = stateLine(row, t);
    return date ? t('settings.sandboxesDeletedOn', { label, date }) : label;
  }
  const reason = row.purgeReason ? purgeReasonWord(row.purgeReason, t) : null;
  if (date && reason) return t('settings.sandboxesDeletedOnReason', { date, reason });
  if (date) return t('settings.sandboxesDeletedOn', { label: t('settings.sandboxesStateDeleted'), date });
  if (reason) return t('settings.sandboxesDeletedReason', { reason });
  return t('settings.sandboxesStateDeleted');
}

/** Formats a preview's public expiry timestamp for the "Public until …" chip. */
export function formatPublicUntil(iso: string, localeArg: UiLanguage = 'en'): string {
  return formatUiDate(new Date(iso), resolveLocale(localeArg), {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** The disk as Settings → Sandboxes says it: used of its size while it is kept, its size alone once it is deleted. */
export function accountDiskLine(row: SandboxView, tArg: Translator['t'] = englishTranslator.t): string | null {
  const t = resolveT(tArg);
  if (isEphemeral(row)) return null;
  return row.state === 'PURGED' ? t('settings.sandboxesDiskSize', { gb: String(row.diskGiB) }) : diskLine(row, t);
}

/** "1.67 core-hours", "1 core-hour", "0 core-hours": at most two decimals. */
export function coreHoursLine(
  coreHours: number,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  const rounded = Math.round(coreHours * 100) / 100;
  const num = formatUiNumber(rounded, locale, { maximumFractionDigits: 2 });
  return rounded === 1
    ? t('settings.sandboxesCoreHoursSingle', { num })
    : t('settings.sandboxesCoreHoursPlural', { num });
}

/** "December 2026" for the usage answer's "2026-12" (a calendar month of UTC). */
export function monthLabel(month: string, localeArg: UiLanguage = 'en'): string {
  const [year, index] = month.split('-').map(Number);
  return formatUiDate(new Date(Date.UTC(year, index - 1, 1)), resolveLocale(localeArg), { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** The sandboxes turning the account's switch off would stop: every one that runs or is on its way to running. */
export function stoppedByTurningOff<T extends Pick<SandboxView, 'state'>>(rows: readonly T[]): T[] {
  return rows.filter((row) => !['STOPPING', 'STOPPED', 'CANCELLED', 'FAILED', 'PURGED'].includes(row.state));
}

/** The question the switch asks before it turns sandboxes off: how many will stop, and what is kept. */
export function turnOffQuestion(
  running: number,
  android = 0,
  windows = 0,
  macos = 0,
  t: Translator['t'] = englishTranslator.t,
): { title: string; description: string } {
  const discarded = android + windows + macos;
  const machinesLine =
    windows > 0 && macos > 0
      ? t('settings.sandboxesTurnOffWindowsAndMacosDiscarded')
      : windows > 0
        ? t('settings.sandboxesTurnOffWindowsDiscarded')
        : macos > 0
          ? t('settings.sandboxesTurnOffMacosDiscarded')
          : null;
  const stops =
    discarded > 0
      ? [
          t('settings.sandboxesTurnOffWillStop', { count: running }),
          android > 0 && t('settings.sandboxesTurnOffAndroidDiscarded'),
          machinesLine,
          running > discarded && t('settings.sandboxesTurnOffLinuxKept'),
        ]
          .filter(Boolean)
          .join(' ')
      : running === 0
        ? t('settings.sandboxesTurnOffNoRunning')
        : running === 1
          ? t('settings.sandboxesTurnOffOneRunning')
          : t('settings.sandboxesTurnOffManyRunning', { count: String(running) });
  return {
    title: t('settings.sandboxesTurnOffTitle'),
    description:
      discarded > 0
        ? t('settings.sandboxesTurnOffAgentsCannotWakeLinux', { stops })
        : t('settings.sandboxesTurnOffAgentsCannot', { stops }),
  };
}

/** Settings → Sandboxes' All sandboxes order: running and on their way first, then every ended one, however it
 *  ended; the list's own order (newest first) within each. */
export function groupRank(row: Pick<SandboxView, 'state'>): number {
  return ['STOPPED', 'CANCELLED', 'FAILED', 'PURGED'].includes(row.state) ? 1 : 0;
}

/** Why a sandbox failed, without the state it failed in, nor a macOS one's reason code after it; null when nothing was kept. */
export function failureReason(row: SandboxView): string | null {
  return (row.failure ?? row.seedFailure ?? '').replace(row.kind === 'MACOS' ? /^(?:[A-Z_]+: )+/ : /^[A-Z_]+: /, '').trim().replace(/\.$/, '') || null;
}

/** A failed sandbox's own line: "Failed: <its failure, without the state it failed in>". */
export function failureLine(row: SandboxView, tArg: Translator['t'] = englishTranslator.t): string {
  const t = resolveT(tArg);
  const why = failureReason(row);
  return why ? t('settings.sandboxesFailedReason', { reason: why }) : t('settings.sandboxesStateFailed');
}

/** A sandbox's name on the bill: its purpose, or, for one made before create asked for a purpose, its image and the
 *  day it was made, so several of them read apart ("orbit-sandbox, made Dec 3"). */
export function billName(
  row: SandboxView,
  tArg: Translator['t'] = englishTranslator.t,
  localeArg: UiLanguage = 'en',
): string {
  const t = resolveT(tArg);
  const locale = resolveLocale(localeArg);
  const purpose = purposeLine(row);
  if (purpose) return purpose;
  const date = formatUiDate(new Date(row.createdAt), locale, { month: 'short', day: 'numeric' });
  return t('settings.sandboxesBillMade', { name: machineLabel(row, t), date });
}

/** What is adding to this month's figure: "2 running now · 3 cores · adds 3 core-hours an hour", or "Nothing running
 *  now". A queued sandbox adds nothing and is not counted as running; with any queued the line ends " · 1 waiting for
 *  room" (§16.8), and with any held for the account's plan or balance " · 1 held". */
export function runningNowLine(
  count: number,
  cores: number,
  queued = 0,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
  held = 0,
): string {
  const n = formatUiNumber(cores, locale, { maximumFractionDigits: 1 });
  const running =
    count === 0
      ? t('settings.sandboxesNothingRunning')
      : cores === 1
        ? t('settings.sandboxesRunningNowSingleCore', { count: String(count), cores: n })
        : t('settings.sandboxesRunningNowMultiCore', { count: String(count), cores: n });
  const waiting = queued > 0 ? t('settings.sandboxesRunningNowQueued', { running, queued: String(queued) }) : running;
  return held > 0 ? t('settings.sandboxesRunningNowHeld', { running: waiting, held: String(held) }) : waiting;
}

/** The large figure's number, "7.23": coreHoursLine's number without its unit. */
export function coreHoursNumber(coreHours: number, locale: UiLanguage = 'en'): string {
  return formatUiNumber(Math.round(coreHours * 100) / 100, locale, { maximumFractionDigits: 2 });
}

/** A chart's top: the smallest of 1, 1.5, 2, 3, 4, 5, 6 or 8 × 10^k at or above the largest value, so its two ticks
 *  (the top and its half) read as round numbers. 1 for an empty chart. */
export function chartTop(largest: number): number {
  if (largest <= 0) return 1;
  const k = 10 ** Math.floor(Math.log10(largest));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map((m) => m * k).find((top) => top >= largest * (1 - 1e-9)) ?? 10 * k;
}

/** A value printed on a chart: whole from 10, one decimal from 1, two below ("0.69"), no trailing zero. */
export function chartNumber(value: number): string {
  const text = value >= 10 ? String(Math.round(value)) : value >= 1 ? value.toFixed(1) : value.toFixed(2);
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

/** "Dec 14" for a UTC day of the month "2026-12". */
export function dayLabel(month: string, day: number, locale: UiLanguage = 'en'): string {
  const [year, index] = month.split('-').map(Number);
  return formatUiDate(new Date(Date.UTC(year, index - 1, day)), locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** The days in a month "2026-12": 31. */
export function daysInMonth(month: string): number {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year, index, 0)).getUTCDate();
}

/** Shift a UTC calendar month "YYYY-MM" by `delta` months (negative for earlier, positive for later). */
export function shiftMonth(month: string, delta: number): string {
  const [year, index] = month.split('-').map(Number);
  const at = year * 12 + (index - 1) + delta;
  const nextYear = Math.floor(at / 12);
  const nextMonth = ((at % 12) + 12) % 12 + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
}

/** Disk at or above this share turns amber (matching MachineResources). */
const RESOURCE_WARN_PERCENT = 90;

const fmtOneDecimal = (n: number, locale: UiLanguage): string =>
  formatUiNumber(Math.round(n * 10) / 10, locale, { maximumFractionDigits: 1 });

/** A sandbox's requested size on a starting/waking row: "2 cores · 8 GB · 20 GB disk". */
export function sandboxSizeLine(
  row: Pick<SandboxView, 'kind' | 'cpuMillis' | 'memoryMiB' | 'diskGiB'>,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  const cores = row.cpuMillis / 1000;
  const memGB = row.memoryMiB / 1024;
  const coreText =
    cores === 1
      ? t('settings.sandboxesCoreSingle', { num: fmtOneDecimal(cores, locale) })
      : t('settings.sandboxesCorePlural', { num: fmtOneDecimal(cores, locale) });
  const parts = [coreText, `${fmtOneDecimal(memGB, locale)} GB`];
  if (!isEphemeral(row)) parts.push(t('settings.sandboxesDiskSize', { gb: String(row.diskGiB) }));
  return parts.join(' · ');
}

/** A sandbox's requested CPU and memory, for a line that states its disk apart: "2 cores · 8 GB memory". */
export function sandboxComputeLine(
  row: Pick<SandboxView, 'cpuMillis' | 'memoryMiB'>,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  const cores = row.cpuMillis / 1000;
  const num = fmtOneDecimal(cores, locale);
  return [
    cores === 1 ? t('settings.sandboxesCoreSingle', { num }) : t('settings.sandboxesCorePlural', { num }),
    t('settings.sandboxesMemorySize', { gb: fmtOneDecimal(row.memoryMiB / 1024, locale) }),
  ].join(' · ');
}

export interface SandboxResourceStrip {
  cpu: string;
  memory: string;
  disk: {
    detail: string;
    percent: number | null;
    warn: boolean;
  };
}

/**
 * The resources a running sandbox currently holds (Settings → Sandboxes, Option A without extra k8s polling):
 * requested CPU and memory from the row, plus disk used of its volume size from the sweep's persisted reading.
 */
export function sandboxResourceStrip(
  row: Pick<SandboxView, 'cpuMillis' | 'memoryMiB' | 'diskGiB' | 'diskUsedBytes'>,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): SandboxResourceStrip {
  const cores = row.cpuMillis / 1000;
  const memGB = row.memoryMiB / 1024;
  const diskTotalBytes = row.diskGiB * GIB;
  const diskUsed = row.diskUsedBytes !== null ? Number(row.diskUsedBytes) : null;
  const diskPercent =
    diskUsed !== null && Number.isFinite(diskUsed) && diskTotalBytes > 0
      ? Math.min(100, Math.max(0, Math.round((diskUsed / diskTotalBytes) * 100)))
      : null;

  return {
    cpu:
      cores === 1
        ? t('settings.sandboxesCoreSingle', { num: fmtOneDecimal(cores, locale) })
        : t('settings.sandboxesCorePlural', { num: fmtOneDecimal(cores, locale) }),
    memory: `${fmtOneDecimal(memGB, locale)} GB`,
    disk: {
      detail:
        diskPercent !== null && diskUsed !== null
          ? `${fmtOneDecimal(diskUsed / GIB, locale)} / ${row.diskGiB} GB`
          : `${row.diskGiB} GB`,
      percent: diskPercent,
      warn: diskPercent !== null && diskPercent >= RESOURCE_WARN_PERCENT,
    },
  };
}
