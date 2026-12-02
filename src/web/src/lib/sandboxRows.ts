import type { SandboxView } from '@orbit/shared';

/**
 * What the session panel's Sandboxes row says about one sandbox (docs/sandbox-design.md §9): the pure part of
 * SessionSandboxesStrip, so the words are held by tests over payloads a real apiserver answered.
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
  WAKING: 'Waking',
  FAILED: 'Failed',
  PURGED: 'Deleted',
};

const STOP_WORDS: Record<NonNullable<SandboxView['stopReason']>, string> = {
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
};

/** Running first (those still coming up with them), then stopped and the rest; each group newest first. */
export function orderSandboxes(rows: readonly SandboxView[]): SandboxView[] {
  const rank = (row: SandboxView) => (row.state === 'STOPPED' || row.state === 'FAILED' ? 1 : 0);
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

/** The image as named, and the start of its digest ("sha256:" left off). */
export function imageLine(row: SandboxView): { image: string; digest: string | null } {
  const digest = row.imageDigest ? row.imageDigest.replace(/^sha256:/, '').slice(0, 12) : null;
  return { image: row.imageRef, digest };
}

export function stateLine(row: SandboxView): string {
  const word = STATE_WORDS[row.state];
  if (row.state === 'STOPPED' && row.stopReason) return `${word}: ${STOP_WORDS[row.stopReason]}`;
  return word;
}

/** "1h 50m left" for a running one; "Deleted on Jan 3" for a stopped one; null when it has neither. */
export function timeLine(row: SandboxView, now: number): string | null {
  if (row.state === 'RUNNING' && row.stopsAt) {
    const minutes = Math.max(0, Math.ceil((Date.parse(row.stopsAt) - now) / 60_000));
    if (minutes < 1) return 'Stops now';
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${h > 0 ? `${h}h ` : ''}${m}m left`.replace(/^0h /, '');
  }
  if (row.state === 'STOPPED' && row.purgeAt) {
    return `Deleted on ${new Date(row.purgeAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
  }
  return null;
}

/** The session a sandbox runs for: "you" when the owner made or woke it from their own terminal. */
export function runsForLine(row: SandboxView, titleOf: (sessionId: string) => string | null, openId: string | null): string {
  if (!row.runsForSessionId) return 'you';
  if (row.runsForSessionId === openId) return 'this session';
  return titleOf(row.runsForSessionId) ?? 'another session';
}

/** The confirmation's words: what is deleted, and that it cannot be undone. */
export function deleteQuestion(row: SandboxView): { title: string; description: string } {
  const { image } = imageLine(row);
  const used = row.diskUsedBytes === null ? `its ${row.diskGiB} GB disk` : `its disk (${diskLine(row)} used)`;
  return {
    title: `Delete this sandbox (${image})?`,
    description: `This deletes ${used} and everything on it now, not after 30 days. It cannot be undone.`,
  };
}
