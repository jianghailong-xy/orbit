import type { ManagedSandbox, ManagedSandboxMountMode, Prisma } from '@prisma/client';

/**
 * What a sandbox remembers of its preview's files: the `kept_mount_*` columns of `managed_sandbox`, together one wish
 * (docs/sandbox-worktree-mount-plan.md §6.14; migration 2489; the owner's ruling 35NNj32BKxqPOO2ZU6FhB). These are its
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
type Wish = Pick<ManagedSandbox, 'keptMountSince'>;

/** No wish. */
const NO_WISH = { keptMountSessionId: null, keptMountId: null, keptMountState: null, keptMountSince: null, keptMountReason: null } as const;

/** A new wait for the files. Its start is later than the last one's whatever the clocks say: it is what names the wait. */
export function keptMountWait(wish: Wish, now: Date) {
  const since = wish.keptMountSince && wish.keptMountSince >= now ? new Date(wish.keptMountSince.getTime() + 1) : now;
  return { keptMountState: 'WAITING', keptMountSince: since, keptMountReason: null } as const;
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

/**
 * A standing mount that is up said so. `stale`: it was made for a wait that is over, because somebody unmounted or a
 * later wait began, and its caller ends it. A read-only one counts only from the Cloud runner its session is on.
 */
export async function keptMountReported(
  tx: Tx,
  mount: { sandboxId: string; mountId: string; mode: ManagedSandboxMountMode; session: { id: string; assignedRunnerId: string | null } | null },
  waitSince: string | undefined,
  cloudRunnerId: string | null,
): Promise<'heard' | 'stale'> {
  if (mount.mode === 'READ_WRITE') {
    await clearKeptMount(tx, { id: mount.sandboxId });
    return 'heard';
  }
  const wish = await tx.managedSandbox.findUniqueOrThrow({ where: { id: mount.sandboxId }, select: { keptMountSessionId: true, keptMountSince: true } });
  const same = mount.session !== null && wish.keptMountSessionId === mount.session.id;
  if (waitSince !== undefined && !(same && wish.keptMountSince?.toISOString() === waitSince)) return 'stale';
  if (mount.session === null || cloudRunnerId === null || mount.session.assignedRunnerId !== cloudRunnerId) return 'heard';
  await tx.managedSandbox.update({
    where: { id: mount.sandboxId },
    data: {
      keptMountSessionId: mount.session.id, keptMountId: mount.mountId, keptMountState: 'CONNECTED', keptMountReason: null,
      ...(same ? {} : { keptMountSince: null }),
    },
  });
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
