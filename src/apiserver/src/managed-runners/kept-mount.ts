import { PREVIEW_MOUNT_V1, PREVIEW_MOUNT_WAIT_MS } from '@orbit/shared';
import type { ManagedSandbox, ManagedSandboxMountMode, ManagedSandboxRoute, Prisma } from '@prisma/client';

import { SESSION_END_SELECT, sessionStopsSandbox } from './sandbox-session-end';

/**
 * What a sandbox remembers of its preview's files: the `kept_mount_*` columns of `managed_sandbox`, together one wish
 * (docs/sandbox-worktree-mount-plan.md §6.14; migration 2492; the owner's ruling 35NNj32BKxqPOO2ZU6FhB). These are its
 * only writes, each in a transaction that holds the account's sandbox lock (managed-sandbox-capacity.ts), so a wake, an
 * unmount and a runner's report never cross:
 *
 *   | What happens                                                        | The wish                         |
 *   |---------------------------------------------------------------------|----------------------------------|
 *   | A standing read-only mount reports in from the session's Cloud runner | CONNECTED, by that mount          |
 *   | A standing read-write one does; an unmount that names no mount; the session moves | none                 |
 *   | The sandbox is woken, by anybody                                    | WAITING, as a new wait           |
 *   | The mount ends in any other way while the sandbox runs              | WAITING, as a new wait           |
 *   | The runner refuses the present wait (preview-mounts.ts)              | REFUSED, with its reason         |
 *
 * A wish whose preview does not qualify (preview-mounts.ts) does nothing, so nothing here follows the preview.
 */

type Tx = Pick<Prisma.TransactionClient, 'managedSandbox'>;
type ReportTx = Pick<Prisma.TransactionClient, 'managedSandbox' | 'managedSandboxRoute'>;
type Wish = Pick<ManagedSandbox, 'keptMountSince'>;

/** The worktree's place in the sandbox, in a command or a directory: how Orbit knows that an app needs its files. */
export const NAMES_WORKTREE = /\/mnt\/worktree(?![\w-])/;

/** Whether a preview route's saved start command or working directory names `/mnt/worktree`. */
export function routeNamesWorktree(route: { startCommand: string | null; startCwd: string | null }): boolean {
  return route.startCommand !== null && (NAMES_WORKTREE.test(route.startCommand) || NAMES_WORKTREE.test(route.startCwd ?? ''));
}

/** Whether a wait for the preview's files is past its three-minute limit (counted from the sandbox's run if later). */
export function keptMountWaitOverdue(
  wish: Pick<ManagedSandbox, 'state' | 'runStartedAt' | 'keptMountState' | 'keptMountSince'>,
  now: Date,
): boolean {
  if (wish.keptMountState !== 'WAITING' || wish.keptMountSince === null) return false;
  if (wish.state !== 'RUNNING' || wish.runStartedAt === null) return false;
  return now.getTime() - Math.max(wish.keptMountSince.getTime(), wish.runStartedAt.getTime()) >= PREVIEW_MOUNT_WAIT_MS;
}

/** No wish. */
const NO_WISH = { keptMountSessionId: null, keptMountId: null, keptMountState: null, keptMountSince: null, keptMountReason: null } as const;

/** A new wait for the files. Its start is later than the last one's whatever the clocks say: it is what names the wait. */
export function keptMountWait(wish: Wish, now: Date) {
  const since = wish.keptMountSince && wish.keptMountSince >= now ? new Date(wish.keptMountSince.getTime() + 1) : now;
  return { keptMountState: 'WAITING', keptMountSince: since, keptMountReason: null } as const;
}

/**
 * The owner's Try again on a qualifying preview whose files are not connected: joins a wait that has not yet reached
 * three minutes, or replaces an overdue or refused one with a new wait.
 */
export async function keptMountTryAgain<T extends Pick<ManagedSandbox, 'id' | 'state' | 'runStartedAt' | 'keptMountState' | 'keptMountSince' | 'keptMountReason'>>(
  tx: Tx,
  row: T,
  now: Date,
): Promise<T> {
  if (row.keptMountState === 'WAITING' && !keptMountWaitOverdue(row, now)) return row;
  const wait = keptMountWait(row, now);
  await tx.managedSandbox.update({ where: { id: row.id }, data: wait });
  return { ...row, ...wait };
}

/** Forget it, on the sandboxes of `where` that have one. */
export async function clearKeptMount(tx: Tx, where: Prisma.ManagedSandboxWhereInput): Promise<void> {
  await tx.managedSandbox.updateMany({ where: { AND: [where, { keptMountSessionId: { not: null } }] }, data: NO_WISH });
}

/** Mount `mountId` ended while its sandbox runs: when it carried the files, they are waited for again. */
export async function keptMountEnded(tx: Tx, sandboxId: string, mountId: string, now: Date): Promise<void> {
  const wish = await tx.managedSandbox.findFirst({ where: { id: sandboxId, keptMountState: 'CONNECTED', keptMountId: mountId }, select: { keptMountSince: true } });
  if (wish) await tx.managedSandbox.update({ where: { id: sandboxId }, data: keptMountWait(wish, now) });
}

/** A mounting runner's `mount-report` (§6.14). */
export interface MountReport {
  /** How many directories it does not watch (§4). */
  unwatched: number;
  /** Whether the mount stays after the command that made it; absent from a runner without preview-mount/v1. */
  standing?: boolean;
  /** For how long the files have been there without a break, in ms by the runner's own clock. */
  filesForMs?: number;
  /** The wait it was made for, as the list gave it. */
  waitSince?: string;
}

/** The report in a control message; null for any other message, and for one with a field of the wrong type. */
export function parseMountReport(payload: Buffer): MountReport | null {
  let said: Record<string, unknown> | null;
  try {
    said = JSON.parse(payload.toString('utf8'));
  } catch {
    return null;
  }
  if (said === null || typeof said !== 'object' || said.type !== 'mount-report') return null;
  const { unwatched, standing, filesForMs, waitSince } = said;
  if (!Number.isInteger(unwatched) || (unwatched as number) < 0 || (unwatched as number) > 0x7fffffff) return null;
  if (standing !== undefined && typeof standing !== 'boolean') return null;
  if (filesForMs !== undefined && (!Number.isSafeInteger(filesForMs) || (filesForMs as number) < 0)) return null;
  if (waitSince !== undefined && typeof waitSince !== 'string') return null;
  return { unwatched, standing, filesForMs, waitSince } as MountReport;
}

const ACCOUNT_SWITCH = { preferences: true, user: { select: { preferences: true } } } as const satisfies Prisma.AccountSelect;

function switchesEnabled(account: { preferences: unknown; user?: { preferences: unknown } | null } | null): boolean {
  const prefs = ((account?.user ?? account)?.preferences ?? {}) as { sandboxesEnabled?: unknown; previewsEnabled?: unknown };
  return prefs.sandboxesEnabled !== false && prefs.previewsEnabled !== false;
}

function routeIsPublicNow(
  route: Pick<ManagedSandboxRoute, 'visibility' | 'publicUntil' | 'publicUntilTurnedOff' | 'revokedAt'>,
  now: Date,
): boolean {
  return route.visibility === 'PUBLIC' && route.revokedAt === null
    && (route.publicUntilTurnedOff || (route.publicUntil !== null && route.publicUntil.getTime() > now.getTime()));
}

function routeClaimGeneration(claimId: string | null | undefined, runStartedAt: Date): number {
  const prefix = `preview-${runStartedAt.getTime()}-`;
  if (!claimId?.startsWith(prefix)) return 0;
  const rest = claimId.slice(prefix.length);
  const dash = rest.indexOf('-');
  if (dash <= 0) return 0;
  const parsed = Number(rest.slice(0, dash));
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function routeUpOrStarting(
  route: Pick<ManagedSandboxRoute, 'revokedAt' | 'startCommand' | 'peerPublicKey' | 'peerRunStartedAt' | 'startClaimId' | 'startClaimUntil'>,
  runStartedAt: Date,
  now: Date,
): boolean {
  if (route.revokedAt !== null) return false;
  if (route.peerPublicKey !== null && route.peerRunStartedAt?.getTime() === runStartedAt.getTime()) return true;
  return route.startCommand !== null
    && (route.startClaimId?.startsWith(`preview-${runStartedAt.getTime()}-`) ?? false)
    && route.startClaimUntil !== null
    && route.startClaimUntil.getTime() > now.getTime();
}

/**
 * A standing mount that is up said so. `stale`: it was made for a wait that is over, because somebody unmounted or a
 * later wait began, and its caller ends it. A read-only one counts only from the Cloud runner its session is on, and in
 * the same transaction sets a qualifying running preview back to Starting unless it is a reconnect of the same mount or
 * its files were already there before the app's latest start.
 */
export async function keptMountReported(
  tx: ReportTx,
  mount: { sandboxId: string; mountId: string; mode: ManagedSandboxMountMode; session: { id: string; assignedRunnerId: string | null } | null },
  report: Pick<MountReport, 'waitSince' | 'filesForMs'>,
  cloudRunnerId: string | null,
  now = new Date(),
  previewsOn = true,
): Promise<'heard' | 'stale'> {
  if (mount.mode === 'READ_WRITE') {
    await clearKeptMount(tx, { id: mount.sandboxId });
    return 'heard';
  }
  const wish = await tx.managedSandbox.findUniqueOrThrow({
    where: { id: mount.sandboxId },
    select: {
      accountId: true, kind: true, state: true, runStartedAt: true, runsForSessionId: true,
      keptMountSessionId: true, keptMountId: true, keptMountState: true, keptMountSince: true,
      account: { select: ACCOUNT_SWITCH },
      routes: {
        where: { revokedAt: null },
        select: {
          id: true, visibility: true, publicUntil: true, publicUntilTurnedOff: true, revokedAt: true,
          startCommand: true, startCwd: true, peerPublicKey: true, peerRunStartedAt: true,
          startClaimId: true, startClaimUntil: true,
        },
      },
      runsForSession: {
        select: {
          ...SESSION_END_SELECT, ownerId: true, assignedRunnerId: true,
          assignedRunner: { select: { capabilities: true } },
        },
      },
    },
  });
  const same = mount.session !== null && wish.keptMountSessionId === mount.session.id;
  if (report.waitSince !== undefined && !(same && wish.keptMountSince?.toISOString() === report.waitSince)) return 'stale';
  if (mount.session === null || cloudRunnerId === null || mount.session.assignedRunnerId !== cloudRunnerId) return 'heard';
  const sameMount = wish.keptMountState === 'CONNECTED' && wish.keptMountId === mount.mountId;
  await tx.managedSandbox.update({
    where: { id: mount.sandboxId },
    data: {
      keptMountSessionId: mount.session.id, keptMountId: mount.mountId, keptMountState: 'CONNECTED', keptMountReason: null,
      ...(same ? {} : { keptMountSince: null }),
    },
  });
  if (
    !sameMount
    && previewsOn
    && wish.kind === 'LINUX'
    && wish.state === 'RUNNING'
    && wish.runStartedAt !== null
    && wish.runsForSession !== null
    && mount.session.id === wish.runsForSessionId
    && wish.runsForSession.ownerId === wish.accountId
    && !sessionStopsSandbox(wish)
    && switchesEnabled(wish.account)
    && wish.runsForSession.assignedRunner?.capabilities.includes(PREVIEW_MOUNT_V1) === true
  ) {
    const route = wish.routes.find((r) => !routeIsPublicNow(r, now) && routeNamesWorktree(r));
    if (route) {
      const latestStartMs = routeClaimGeneration(route.startClaimId, wish.runStartedAt);
      const appUpOrStarting = routeUpOrStarting(route, wish.runStartedAt, now);
      const filesBeforeStart = appUpOrStarting
        && latestStartMs > 0
        && report.filesForMs !== undefined
        && report.filesForMs > 0
        && now.getTime() - report.filesForMs <= latestStartMs;
      if (!filesBeforeStart) {
        await tx.managedSandboxRoute.update({
          where: { id: route.id },
          data: { peerPublicKey: null, peerRunStartedAt: null, startFailure: null, startClaimUntil: null },
        });
      }
    }
  }
  return 'heard';
}

/** The runner refused the wait that began at `since`. False when that wait is over: a later one began, or the files came. */
export async function keptMountRefused(tx: Tx, where: Prisma.ManagedSandboxWhereInput, since: Date, reason: string): Promise<boolean> {
  const { count } = await tx.managedSandbox.updateMany({
    where: { AND: [where, { keptMountState: 'WAITING', keptMountSince: since }] },
    data: { keptMountState: 'REFUSED', keptMountReason: reason },
  });
  return count > 0;
}
