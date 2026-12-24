import type { AccountSandboxView, SandboxEventView, SandboxPurgeReason, SandboxView } from '@orbit/shared';

/**
 * What the session panel's Sandboxes row says about one sandbox (docs/sandbox-design.md §9): the pure part of
 * SessionSandboxesStrip, so the words are held by tests over payloads a real apiserver answered. Settings → Sandboxes
 * (pages/settings/SandboxesPage.tsx) says a sandbox the same way and adds its history and its core-hours.
 */

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** The states a sandbox is in before and between runs, in words; RUNNING and STOPPED read from their own facts. */
const STATE_WORDS: Record<SandboxView['state'], string> = {
  RESOLVING: 'Starting',
  PROVISIONING: 'Starting',
  UNPACKING: 'Starting',
  STARTING: 'Starting',
  SEEDING: 'Copying checkout',
  RUNNING: 'Running',
  STOPPING: 'Stopping',
  STOPPED: 'Stopped',
  CANCELLED: 'Cancelled',
  WAKING: 'Waking',
  FAILED: 'Failed',
  PURGED: 'Deleted',
  QUEUED: 'Queued',
};

/**
 * Asks the session's Sandboxes strip to open on one sandbox (`detail.id`, its id as the session's list holds it):
 * a sandbox notice's `Open in Sandboxes ›` in the conversation.
 */
export const SANDBOX_REVEAL_EVENT = 'orbit-sandbox-reveal';

export const STOP_WORDS: Record<NonNullable<SandboxView['stopReason']>, string> = {
  AGENT: 'stopped by an agent',
  OWNER: 'stopped by you',
  ADMIN: 'stopped by an administrator',
  SESSION_ENDED: 'its session ended',
  TTL: 'its time ran out',
  IDLE: 'idle for 15 minutes',
  ACCOUNT_DISABLED: 'the account is disabled',
  SWITCHED_OFF: 'sandboxes were switched off',
  LOST: 'its Pod was lost',
  OUT_OF_MEMORY: 'it ran out of memory',
  NETWORK_UNCONFINED: 'its network was not confined',
  NO_CAPACITY: 'no room to wake it right now',
  TURNED_OFF_IN_SETTINGS: 'turned off in Settings',
};

/** Why a sandbox's storage was deleted, in words. */
const PURGE_WORDS: Record<SandboxPurgeReason, string> = {
  EXPIRED: '30 days after its last stop',
  AGENT: 'by an agent',
  OWNER: 'by you',
  ACCOUNT_DELETED: 'the account was deleted',
  RECYCLED: 'recycled to make room for a new sandbox',
};

/** The folded Sandboxes header's count while any sandbox waits for room, which it counts apart from those running or on
 *  their way (§16.8): "1 running · 1 queued", "1 queued" with none running. Null with none queued: the Background row's
 *  own count then stands. */
export function queuedCountLine(rows: ReadonlyArray<Pick<SandboxView, 'state'>>): string | null {
  const queued = rows.filter((row) => row.state === 'QUEUED').length;
  if (queued === 0) return null;
  const running = rows.filter((row) => !['QUEUED', 'STOPPED', 'CANCELLED', 'FAILED', 'PURGED'].includes(row.state)).length;
  return [running > 0 && `${running} running`, `${queued} queued`].filter(Boolean).join(' · ');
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
export function diskLine(row: SandboxView): string {
  const total = `${row.diskGiB} GB`;
  if (row.diskUsedBytes === null) return `${total} disk`;
  return `${size(Number(row.diskUsedBytes))} of ${total}`;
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

/** Each type of sandbox, and what it is for in a few words (docs/mocks/sandbox-os-label). */
export const SANDBOX_OS: Partial<Record<string, { name: string; use: string }>> = {
  LINUX: { name: 'Linux', use: 'Any container image' },
  WINDOWS: { name: 'Windows', use: 'Installers and apps' },
  ANDROID: { name: 'Android', use: 'Phone or tablet' },
  MACOS: { name: 'macOS', use: 'Swift builds and tests' },
};

/** Android, Windows and macOS machines are discarded on stop: no disk is kept, and they cannot be woken. */
export const isEphemeral = (row: Pick<SandboxView, 'kind'>): boolean => row.kind === 'ANDROID' || row.kind === 'WINDOWS' || row.kind === 'MACOS';

/** The operating system a sandbox runs. A payload from before kinds is Linux; null for a kind this build does not know. */
export function osName(row: Pick<SandboxView, 'kind'>): string | null {
  return SANDBOX_OS[row.kind ?? 'LINUX']?.name ?? null;
}

/** What a sandbox runs, after its system's name: an Android, Windows or macOS machine's profile, else its image. */
export function machineDetail(row: SandboxView): string | null {
  return isEphemeral(row) ? row.profile || null : imageName(row);
}

/** "Linux · orbit-sandbox", "Windows · win11-dev", "Android · api36-phone", "macOS · macos26-dev". */
export function machineLabel(row: SandboxView): string {
  return [osName(row), machineDetail(row)].filter(Boolean).join(' · ');
}

export const ANDROID_STOP_COPY = 'The Android device and its data are discarded. It cannot be woken.';
export const WINDOWS_STOP_COPY = 'Stopping this Windows sandbox deletes its files and installed programs.';
export const MACOS_STOP_COPY = 'Stopping this macOS sandbox deletes its files and installed programs.';

/** What stopping a sandbox does, in its confirmation; null for Linux, whose copy depends on the surface. */
export function ephemeralStopCopy(row: SandboxView): string | null {
  if (row.kind === 'WINDOWS') return WINDOWS_STOP_COPY;
  if (row.kind === 'MACOS') return MACOS_STOP_COPY;
  return row.kind === 'ANDROID' ? ANDROID_STOP_COPY : null;
}

export function stateLine(row: SandboxView): string {
  if (row.kind === 'ANDROID' && row.state === 'PURGED') {
    return row.stopReason ? `Stopped: ${STOP_WORDS[row.stopReason]} · Device discarded` : 'Device discarded';
  }
  if ((row.kind === 'WINDOWS' || row.kind === 'MACOS') && row.state === 'PURGED') {
    return row.stopReason ? `Stopped: ${STOP_WORDS[row.stopReason]} · Files deleted` : 'Stopped · Files deleted';
  }
  // A reset of an Android, Windows or macOS machine is a stop with no reason, back to RUNNING with its TTL kept
  // (docs/windows-sandbox-design.md §D2).
  if (isEphemeral(row) && row.state === 'STOPPING' && !row.stopReason) return 'Resetting';
  const word = STATE_WORDS[row.state];
  if ((row.state === 'STOPPED' || row.state === 'CANCELLED') && row.stopReason) {
    return `${word}: ${STOP_WORDS[row.stopReason] ?? row.stopReason}`;
  }
  return word;
}

/** "14:32", in the reader's own time zone. */
const clock = (iso: string): string => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "started 12:40 · 1h 50m left" for a running one ("1h 50m left" from an apiserver that does not send its run's
 *  start); "Waiting for room · position 2 · since 14:02" for a queued one (§16.8: since S35 no time it stops waiting);
 *  "Disk kept until Jan 3, 2027" for a stopped one; null when it has none of these. */
export function timeLine(row: SandboxView, now: number, withStart = true): string | null {
  if (row.state === 'QUEUED') {
    return ['Waiting for room', row.queuePosition && `position ${row.queuePosition}`, row.queuedAt && `since ${clock(row.queuedAt)}`]
      .filter(Boolean)
      .join(' · ');
  }
  if (row.state === 'RUNNING' && row.stopsAt) {
    const started = withStart && row.runStartedAt ? `started ${clock(row.runStartedAt)}` : null;
    const minutes = Math.max(0, Math.ceil((Date.parse(row.stopsAt) - now) / 60_000));
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    const left = minutes < 1 ? (started ? 'stops now' : 'Stops now') : `${h > 0 ? `${h}h ` : ''}${m}m left`;
    return [started, left].filter(Boolean).join(' · ');
  }
  if (!isEphemeral(row) && row.state === 'STOPPED' && row.purgeAt) {
    return `Disk kept until ${new Date(row.purgeAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
  }
  return null;
}

/** "12:40" on the reader's today, "Dec 16, 21:05" on another day of this year, "Oct 15, 2025, 10:02" before it. */
function when(iso: string, now: number): string {
  const at = new Date(iso);
  const today = new Date(now);
  if (at.toDateString() === today.toDateString()) return clock(iso);
  const year = at.getFullYear() === today.getFullYear() ? undefined : 'numeric';
  return `${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year })}, ${clock(iso)}`;
}

const STARTING: ReadonlySet<SandboxView['state']> = new Set(['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'WAKING']);

/**
 * When a sandbox ran, as the first cell of its History row's strip (docs/mocks/sandbox-run-start-native/history-rows.png):
 * Started 12:40 when its latest run started (Started Dec 16, 22:40 on another day), whether it runs, has stopped or is
 * deleted; Since 14:03 while it starts (asked for then), and Made 11:30 for one that never ran. Null while it waits for
 * room (its first line says since when) or stops, and from an apiserver that does not send these times.
 */
export function runWhen(row: SandboxView, now: number): { label: string; value: string } | null {
  if (row.state === 'RUNNING' || row.state === 'SEEDING') {
    return row.runStartedAt ? { label: 'Started', value: when(row.runStartedAt, now) } : null;
  }
  if (STARTING.has(row.state)) return row.requestedAt ? { label: 'Since', value: when(row.requestedAt, now) } : null;
  if (!['STOPPED', 'CANCELLED', 'FAILED', 'PURGED'].includes(row.state)) return null;
  if (!row.runStartedAt) return row.requestedAt === undefined ? null : { label: 'Made', value: when(row.createdAt, now) };
  return { label: 'Started', value: when(row.runStartedAt, now) };
}

/** What a sandbox holds, on its History row's strip: the cores and memory it asked for, and its disk ("5.8 / 40 GB"
 *  with a meter once measured, its size alone before that or once deleted); no disk for Android, Windows and macOS. */
export function historyResources(row: SandboxView): { cpu: string; memory: string; disk: SandboxResourceStrip['disk'] | null } {
  const strip = sandboxResourceStrip(row);
  if (isEphemeral(row)) return { cpu: strip.cpu, memory: strip.memory, disk: null };
  if (row.state === 'PURGED') return { ...strip, disk: { detail: `${row.diskGiB} GB`, percent: null, warn: false } };
  return strip;
}

/** The confirmation's words: what is deleted, and that it cannot be undone. */
export function deleteQuestion(row: SandboxView): { title: string; description: string } {
  const image = imageName(row);
  const used = row.diskUsedBytes === null ? `its ${row.diskGiB} GB disk` : `its disk (${diskLine(row)} used)`;
  return {
    title: `Delete this sandbox (${image})?`,
    description: `This deletes ${used} and everything on it now, not after 30 days. It cannot be undone.`,
  };
}

const DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

/** "Dec 3, 2026, 3:39 AM", in the reader's own time zone. */
export function historyTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', { ...DAY, hour: 'numeric', minute: '2-digit' });
}

/** A queued sandbox as All sandboxes says it: "Queued: waiting for room since 14:02" (no "until" since S35). */
export function queuedLine(row: SandboxView): string {
  const since = row.queuedAt ? ` since ${clock(row.queuedAt)}` : '';
  return `${STATE_WORDS.QUEUED}: waiting for room${since}`;
}

/** A queued sandbox on this month's by-sandbox list: "Queued · position 2". */
export function queuedPlaceLine(row: SandboxView): string {
  return row.queuePosition ? `${STATE_WORDS.QUEUED} · position ${row.queuePosition}` : STATE_WORDS.QUEUED;
}

/**
 * "45 s", "12 min", "12 min 5 s", and hours where it waited hours, "2 h 10 min": a wait as the server's notices say it
 * (apiserver sandbox-queue.ts `spokenWait`).
 */
export function waitLine(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) return `${seconds} s`;
  if (minutes >= 60) {
    const rest = minutes % 60;
    return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
  }
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`;
}

/** How a request's wait for room ended, on its history's QUEUE_ENDED line (§16.8). */
function queueEndLine(event: SandboxEventView): string {
  const after = typeof event.waitedMs === 'number' ? ` after ${waitLine(event.waitedMs)}` : '';
  switch (event.queueOutcome) {
    case 'STARTED':
      return `Started${after} in the queue`;
    // Written only before S35, when the queue had a limit; such a line keeps its words.
    case 'TIMED_OUT':
      return `Left the queue${after}: no room`;
    case 'CANCELLED':
      return 'Left the queue: stopped';
    case 'CANNOT_FIT':
      return 'Left the queue: too large to fit';
    default:
      return 'Left the queue';
  }
}

/**
 * What one line of a sandbox's history says happened, before the session it names (Settings → Sandboxes): "Created",
 * "Stopped: idle for 15 minutes", "Woken", "Failed: …", "Deleted: 30 days after its last stop".
 */
export function historyLine(event: SandboxEventView): string {
  switch (event.kind) {
    case 'CREATED':
      return 'Created';
    case 'WOKEN':
      return 'Woken';
    case 'STOPPED':
      return event.stopReason ? `Stopped: ${STOP_WORDS[event.stopReason] ?? event.stopReason}` : 'Stopped';
    case 'FAILED':
      return event.detail ? `Failed: ${event.detail}` : 'Failed';
    case 'PURGED':
      return event.purgeReason ? `Deleted: ${PURGE_WORDS[event.purgeReason] ?? event.purgeReason}` : 'Deleted';
    case 'QUEUED':
      return 'Queued for room';
    case 'QUEUE_ENDED':
      return queueEndLine(event);
    default:
      return event.kind;
  }
}

/** A deleted sandbox's own line: "Deleted on Nov 14, 2026: 30 days after its last stop". Null while it is kept. */
export function deletedLine(row: AccountSandboxView): string | null {
  if (row.state !== 'PURGED') return null;
  const on = row.purgedAt ? ` on ${new Date(row.purgedAt).toLocaleDateString('en-US', DAY)}` : '';
  if (isEphemeral(row)) {
    return `${stateLine(row)}${on}`;
  }
  return `Deleted${on}${row.purgeReason ? `: ${PURGE_WORDS[row.purgeReason] ?? row.purgeReason}` : ''}`;
}

/** Formats a preview's public expiry timestamp for the "Public until …" chip. */
export function formatPublicUntil(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** The disk as Settings → Sandboxes says it: used of its size while it is kept, its size alone once it is deleted. */
export function accountDiskLine(row: SandboxView): string | null {
  if (isEphemeral(row)) return null;
  return row.state === 'PURGED' ? `${row.diskGiB} GB disk` : diskLine(row);
}

/** "1.67 core-hours", "1 core-hour", "0 core-hours": at most two decimals. */
export function coreHoursLine(coreHours: number): string {
  const rounded = Math.round(coreHours * 100) / 100;
  return `${rounded.toLocaleString('en-US', { maximumFractionDigits: 2 })} core-hour${rounded === 1 ? '' : 's'}`;
}

/** "December 2026" for the usage answer's "2026-12" (a calendar month of UTC). */
export function monthLabel(month: string): string {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year, index - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** The sandboxes turning the account's switch off would stop: every one that runs or is on its way to running. */
export function stoppedByTurningOff<T extends Pick<SandboxView, 'state'>>(rows: readonly T[]): T[] {
  return rows.filter((row) => !['STOPPING', 'STOPPED', 'CANCELLED', 'FAILED', 'PURGED'].includes(row.state));
}

/** The question the switch asks before it turns sandboxes off: how many will stop, and what is kept. */
export function turnOffQuestion(running: number, android = 0, windows = 0, macos = 0): { title: string; description: string } {
  const discarded = android + windows + macos;
  const machines = [windows > 0 && 'Windows', macos > 0 && 'macOS'].filter(Boolean).join(' and ');
  const stops =
    discarded > 0
      ? [
          `${running === 1 ? '1 sandbox' : `${running} sandboxes`} will stop.`,
          android > 0 && 'Android devices are discarded.',
          machines && `${machines} sandboxes are discarded with their files and installed programs.`,
          running > discarded && 'Linux disks are kept for 30 days.',
        ].filter(Boolean).join(' ')
      : running === 0
      ? 'No sandbox is running.'
      : running === 1
        ? '1 running sandbox will stop. It keeps its disk for 30 days.'
        : `${running} running sandboxes will stop. Each keeps its disk for 30 days.`;
  const actions = discarded > 0 ? 'create a sandbox or wake a Linux sandbox' : 'create or wake a sandbox';
  return {
    title: 'Turn sandboxes off?',
    description: `${stops} Agents cannot ${actions} until you turn this on again.`,
  };
}

/** Settings → Sandboxes' All sandboxes order: running and on their way first, then stopped and cancelled, then failed,
 *  deleted last; the list's own order (newest first) within each. */
export function groupRank(row: Pick<SandboxView, 'state'>): number {
  if (row.state === 'PURGED') return 3;
  if (row.state === 'FAILED') return 2;
  if (row.state === 'STOPPED' || row.state === 'CANCELLED') return 1;
  return 0;
}

/** Why a sandbox failed, without the state it failed in, nor a macOS one's reason code after it; null when nothing was kept. */
export function failureReason(row: SandboxView): string | null {
  return (row.failure ?? row.seedFailure ?? '').replace(row.kind === 'MACOS' ? /^(?:[A-Z_]+: )+/ : /^[A-Z_]+: /, '').trim().replace(/\.$/, '') || null;
}

/** A failed sandbox's own line: "Failed: <its failure, without the state it failed in>". */
export function failureLine(row: SandboxView): string {
  const why = failureReason(row);
  return why ? `Failed: ${why}` : 'Failed';
}

/** A sandbox's name on the bill: its purpose, or, for one made before create asked for a purpose, its image and the
 *  day it was made, so several of them read apart ("orbit-sandbox, made Dec 3"). */
export function billName(row: SandboxView): string {
  const purpose = purposeLine(row);
  if (purpose) return purpose;
  const day = new Date(row.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${machineLabel(row)}, made ${day}`;
}

/** What is adding to this month's figure: "2 running now · 3 cores · adds 3 core-hours an hour", or "Nothing running
 *  now". A queued sandbox adds nothing and is not counted as running; with any queued the line ends " · 1 waiting for
 *  room" (§16.8). */
export function runningNowLine(count: number, cores: number, queued = 0): string {
  const n = cores.toLocaleString('en-US', { maximumFractionDigits: 1 });
  const running =
    count === 0
      ? 'Nothing running now'
      : `${count} running now · ${n} ${cores === 1 ? 'core' : 'cores'} · adds ${n} ${cores === 1 ? 'core-hour' : 'core-hours'} an hour`;
  return queued > 0 ? `${running} · ${queued} waiting for room` : running;
}

/** The large figure's number, "7.23": coreHoursLine's number without its unit. */
export function coreHoursNumber(coreHours: number): string {
  return (Math.round(coreHours * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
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
export function dayLabel(month: string, day: number): string {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year, index - 1, day)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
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

const fmtOneDecimal = (n: number): string => (Math.round(n * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 });

/** A sandbox's requested size on a starting/waking row: "2 cores · 8 GB · 20 GB disk". */
export function sandboxSizeLine(row: Pick<SandboxView, 'kind' | 'cpuMillis' | 'memoryMiB' | 'diskGiB'>): string {
  const cores = row.cpuMillis / 1000;
  const memGB = row.memoryMiB / 1024;
  return `${fmtOneDecimal(cores)} ${cores === 1 ? 'core' : 'cores'} · ${fmtOneDecimal(memGB)} GB${isEphemeral(row) ? '' : ` · ${row.diskGiB} GB disk`}`;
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
export function sandboxResourceStrip(row: Pick<SandboxView, 'cpuMillis' | 'memoryMiB' | 'diskGiB' | 'diskUsedBytes'>): SandboxResourceStrip {
  const cores = row.cpuMillis / 1000;
  const memGB = row.memoryMiB / 1024;
  const diskTotalBytes = row.diskGiB * GIB;
  const diskUsed = row.diskUsedBytes !== null ? Number(row.diskUsedBytes) : null;
  const diskPercent =
    diskUsed !== null && Number.isFinite(diskUsed) && diskTotalBytes > 0
      ? Math.min(100, Math.max(0, Math.round((diskUsed / diskTotalBytes) * 100)))
      : null;

  return {
    cpu: `${fmtOneDecimal(cores)} ${cores === 1 ? 'core' : 'cores'}`,
    memory: `${fmtOneDecimal(memGB)} GB`,
    disk: {
      detail: diskPercent !== null && diskUsed !== null ? `${fmtOneDecimal(diskUsed / GIB)} / ${row.diskGiB} GB` : `${row.diskGiB} GB`,
      percent: diskPercent,
      warn: diskPercent !== null && diskPercent >= RESOURCE_WARN_PERCENT,
    },
  };
}
