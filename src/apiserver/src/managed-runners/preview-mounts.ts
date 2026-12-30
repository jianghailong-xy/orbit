import { PREVIEW_MOUNT_REFUSALS, PREVIEW_MOUNT_V1, toUuid, type PreviewMount } from '@orbit/shared';
import type { ManagedSandboxMountMode, Prisma, PrismaClient } from '@prisma/client';

import { keptMountRefused, keptMountWaitOverdue, routeNamesWorktree } from './kept-mount';
import { accountSandboxesEnabled, inSandboxAccount, SANDBOX_SWITCH } from './managed-sandbox-capacity';
import { accountPreviewsEnabled, publicPreviewActive } from './sandbox-preview';
import { SESSION_END_SELECT, sessionStopsSandbox } from './sandbox-session-end';

/**
 * The previews whose sandbox is to have its session's files, as a Cloud runner that declares preview-mount/v1 is told
 * them on every beat (docs/sandbox-worktree-mount-plan.md §6.14), and its refusals. What a sandbox wants is
 * kept-mount.ts's; whether its preview qualifies is read here each time, so removing a preview, making it public or
 * switching previews off changes nothing on the sandbox's row.
 *
 * The rule is by session, never by person: the files are those of the session the sandbox runs for, on the runner that
 * session is on, and all three are the same account's. Whoever may wake a team's sandbox gets no other session's files.
 */

type Db = Pick<PrismaClient, 'managedSandbox'>;

/** The deployment a list is of, and whether it has sandboxes and previews on. */
export interface PreviewMountPlace {
  deploymentId: string;
  on: boolean;
}

/** The states a listed sandbox is in: it runs, or it is waking and waits for no room. */
const LISTED_STATES = ['WAKING', 'SEEDING', 'RUNNING'] as const;

const LISTED_SELECT = {
  id: true, state: true, runStartedAt: true, keptMountSessionId: true, keptMountId: true, keptMountState: true, keptMountSince: true, runsForSessionId: true,
  account: { select: SANDBOX_SWITCH },
  routes: {
    where: { revokedAt: null },
    select: { visibility: true, publicUntil: true, publicUntilTurnedOff: true, revokedAt: true, startCommand: true, startCwd: true },
  },
  runsForSession: { select: { ...SESSION_END_SELECT, ownerId: true, assignedRunnerId: true, assignedRunner: { select: { capabilities: true } } } },
  accountId: true,
} satisfies Prisma.ManagedSandboxSelect;

/** The listed previews among the sandboxes of `where`. */
async function listed(prisma: Db, place: PreviewMountPlace, where: Prisma.ManagedSandboxWhereInput, now: Date) {
  if (!place.on) return [];
  const rows = await prisma.managedSandbox.findMany({
    where: {
      AND: [where, {
        deploymentId: place.deploymentId, kind: 'LINUX', state: { in: [...LISTED_STATES] },
        keptMountState: { in: ['WAITING', 'CONNECTED'] }, routes: { some: { revokedAt: null, startCommand: { not: null } } },
      }],
    },
    select: LISTED_SELECT,
    orderBy: { id: 'asc' },
  });
  return rows.filter((row) =>
    row.runsForSession !== null
    && row.keptMountSessionId === row.runsForSessionId
    && row.runsForSession.ownerId === row.accountId
    && !sessionStopsSandbox(row)
    && accountSandboxesEnabled(row.account) && accountPreviewsEnabled(row.account)
    && row.routes.some((route) => !publicPreviewActive(route, now) && routeNamesWorktree(route)));
}

/** `previewMounts` for one runner: every preview of its sessions that is to have its files. */
export async function previewMountsFor(prisma: Db, place: PreviewMountPlace, runner: { id: string; ownerId: string }, now: Date): Promise<PreviewMount[]> {
  const rows = await listed(prisma, place, { accountId: runner.ownerId, runsForSession: { assignedRunnerId: runner.id } }, now);
  return rows.map((row) => ({
    sandboxId: row.id,
    sessionId: row.runsForSessionId!,
    ...(row.keptMountState === 'WAITING' ? { waitSince: row.keptMountSince!.toISOString() } : {}),
  }));
}

/** The runner to ask for a beat now that this sandbox changed, and whether a sleeping managed runner is to be woken for it. */
export async function previewMountWake(
  prisma: Db,
  place: PreviewMountPlace,
  sandboxId: string,
  now: Date,
): Promise<{ runnerId: string; wakeRunner: boolean } | null> {
  const [row] = await listed(prisma, place, { id: sandboxId }, now);
  const session = row?.runsForSession;
  if (!row || !session?.assignedRunnerId || !session.assignedRunner?.capabilities.includes(PREVIEW_MOUNT_V1)) return null;
  return {
    runnerId: session.assignedRunnerId,
    wakeRunner: row.keptMountState === 'WAITING' && !keptMountWaitOverdue(row, now),
  };
}

/** The runner to ask for a beat now that this sandbox changed: its session's, when it is listed and that runner reads the list. */
export async function previewMountRunner(prisma: Db, place: PreviewMountPlace, sandboxId: string, now: Date): Promise<string | null> {
  return (await previewMountWake(prisma, place, sandboxId, now))?.runnerId ?? null;
}

/**
 * Whether an ended session's mount stays, because it is a listed preview's (the sweep's exception; the owner's ruling
 * 35NNj32BKxqPOO2ZU6FhB): the runner that holds it reads the list, and it is the mount that carries the files, or one
 * made while they are waited for.
 */
export async function staysForPreview(
  prisma: Db,
  place: PreviewMountPlace,
  mount: { sandboxId: string; mountId: string; sessionId: string | null; mode: ManagedSandboxMountMode | null },
  now: Date,
): Promise<boolean> {
  if (mount.mode !== 'READ_ONLY' || mount.sessionId === null) return false;
  const [row] = await listed(prisma, place, { id: mount.sandboxId, keptMountSessionId: mount.sessionId }, now);
  return row !== undefined && row.runsForSession!.assignedRunner?.capabilities.includes(PREVIEW_MOUNT_V1) === true
    && (row.keptMountState === 'WAITING' || row.keptMountId === mount.mountId);
}

/** The most refusals one beat brings. */
const MAX_REFUSALS = 100;

/**
 * A beat's `previewMountRefusals`: each ends the wait it names, with its reason, when that is still its sandbox's wait
 * and the sandbox runs for a session on this runner. Any other changes nothing. Returns what it ended.
 */
export async function takePreviewMountRefusals(
  prisma: Pick<PrismaClient, 'managedSandbox' | '$transaction'>,
  runner: { id: string; ownerId: string },
  said: unknown,
): Promise<Array<{ sandboxId: string; reason: string }>> {
  if (!Array.isArray(said)) return [];
  const refusals = new Map<string, { waitSince: string; reason: string }>();
  for (const one of said.slice(0, MAX_REFUSALS) as Array<{ sandboxId?: unknown; waitSince?: unknown; reason?: unknown } | null>) {
    if (typeof one?.sandboxId !== 'string' || typeof one.waitSince !== 'string') continue;
    const reason = (PREVIEW_MOUNT_REFUSALS as readonly unknown[]).includes(one.reason) ? one.reason as string : 'MOUNT_FAILED';
    try {
      refusals.set(toUuid(one.sandboxId), { waitSince: one.waitSince, reason });
    } catch {
      // not an id: nothing to end
    }
  }
  if (refusals.size === 0) return [];
  const rows = await prisma.managedSandbox.findMany({
    where: { id: { in: [...refusals.keys()] }, accountId: runner.ownerId, keptMountState: 'WAITING', runsForSession: { assignedRunnerId: runner.id } },
    select: { id: true, keptMountSessionId: true, runsForSessionId: true, keptMountSince: true },
  });
  const ending = rows.filter((row) => row.keptMountSessionId === row.runsForSessionId && row.keptMountSince?.toISOString() === refusals.get(row.id)!.waitSince);
  if (ending.length === 0) return [];
  return inSandboxAccount(prisma as PrismaClient, runner.ownerId, async (tx) => {
    const ended: Array<{ sandboxId: string; reason: string }> = [];
    for (const row of ending) {
      const { reason } = refusals.get(row.id)!;
      if (await keptMountRefused(tx, { id: row.id, keptMountSessionId: row.keptMountSessionId }, row.keptMountSince!, reason)) ended.push({ sandboxId: row.id, reason });
    }
    return ended;
  });
}
