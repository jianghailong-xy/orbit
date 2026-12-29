import type {
  ManagedSandboxEventKind,
  ManagedSandboxPurgeReason,
  ManagedSandboxQueueCause,
  ManagedSandboxQueueOutcome,
  ManagedSandboxStopReason,
  Prisma,
} from '@prisma/client';

/**
 * A sandbox's history and its runs (docs/sandbox-design.md §9, §10; migration 2200), written by the lifecycle in the
 * transaction that changes the sandbox (`inSandboxAccount`), so a line of history exists exactly when its change does:
 *
 *   managed_sandbox_event  append-only: CREATED, STOPPED (with the stop reason), WOKEN, FAILED (with the failure) and
 *                          PURGED (with the purge reason). A stop's line is written when the stop is recorded (the
 *                          sandbox goes STOPPING), not when its Pod is gone. A request that waits for room (§16.1)
 *                          gets QUEUED the first time it is queued, with why (§16.11), and QUEUE_ENDED when its
 *                          waiting is over, with how it ended and how long it waited in all;
 *   managed_sandbox_run    one row per run: opened when the sandbox is RUNNING or SEEDING, with the millicores this
 *                          run asked for, and ended when its stop, or a delete of it while it runs, is recorded.
 *                          Core-hours are summed from these (sandbox-usage.ts).
 */

export interface SandboxEventInput {
  sandboxId: string;
  kind: ManagedSandboxEventKind;
  at: Date;
  stopReason?: ManagedSandboxStopReason;
  purgeReason?: ManagedSandboxPurgeReason;
  /** The session that created or woke it; null for the owner's own terminal (S17). */
  sessionId?: string | null;
  /** A failure's words. */
  detail?: string;
  /** A QUEUE_ENDED line's: how the wait ended, and the milliseconds the request waited in all. */
  queueOutcome?: ManagedSandboxQueueOutcome;
  waitedMs?: number;
  /** A QUEUED line's: why that request first entered the queue (§16.11). */
  queueCause?: ManagedSandboxQueueCause;
}

export async function recordSandboxEvent(tx: Prisma.TransactionClient, event: SandboxEventInput): Promise<void> {
  await tx.managedSandboxEvent.create({ data: event, select: { id: true } });
}

/** A run starts: the sandbox is RUNNING or SEEDING from `at`, holding `cpuMillis`. */
export async function openSandboxRun(
  tx: Prisma.TransactionClient,
  sandboxId: string,
  cpuMillis: number,
  at: Date,
  actorId: string | null = null,
): Promise<void> {
  await tx.managedSandboxRun.create({ data: { sandboxId, actorId, cpu: cpuMillis, startedAt: at }, select: { id: true } });
}

/** The sandbox's run, if one is open, ends at `at`. A sandbox with none (one that was WAKING) is left as it is. */
export async function closeSandboxRun(tx: Prisma.TransactionClient, sandboxId: string, at: Date): Promise<void> {
  await tx.managedSandboxRun.updateMany({ where: { sandboxId, endedAt: null }, data: { endedAt: at } });
}

/**
 * Whether the present run of a sandbox kept by its session (`runsForSessionId`) is one the owner woke, by no session's
 * request. Its notices are not sent: a notice is a turn, and would start the agent the owner did without.
 */
export async function wokenByOwner(
  db: Pick<Prisma.TransactionClient, 'managedSandboxEvent'>, row: { id: string; runsForSessionId: string | null },
): Promise<boolean> {
  if (row.runsForSessionId === null) return false;
  const woken = await db.managedSandboxEvent.findFirst({
    where: { sandboxId: row.id, kind: 'WOKEN' }, orderBy: [{ at: 'desc' }, { id: 'desc' }], select: { sessionId: true },
  });
  return woken !== null && woken.sessionId === null;
}
