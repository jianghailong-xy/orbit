import type { ManagedSandboxExecState, Prisma, PrismaClient } from '@prisma/client';

import { planEndedFor } from '../accounts/allowances';
import { inSandboxAccount } from './managed-sandbox-capacity';
import { queuedNotRunning } from './sandbox-queue';

/**
 * The exec relay's rows (docs/sandbox-design.md §8 "Shared state", §10): one `managed_sandbox_exec` per command a
 * client started, or copy it made, so that every apiserver sees the same counts.
 *
 *   - A relay holds an attachment on its row while its client is connected: `attached_count` counts them, and the
 *     relay beats `heartbeat_at` every EXEC_HEARTBEAT_MS. An attachment whose row has not beaten for EXEC_STALE_MS
 *     was held by an apiserver that went without a word (killed), and counts for nothing.
 *   - At most SANDBOX_EXEC_MAX_ATTACHED live attachments per sandbox, checked and taken in the account's unit
 *     (inSandboxAccount), so two apiservers cannot both take the eighth.
 *   - `managed_sandbox.last_exec_at` moves with every start, attach, beat and detach.
 *   - The command line is never stored: a row says who (`session_id`, null for the owner), which sandbox, whether it
 *     had a terminal, when, and how it ended.
 *   - A worktree mount is a row too (`mount_mode` set), under rules of its own: sandbox-mount-records.ts.
 */

/** How many clients may be attached to one sandbox's commands and copies at once, across every apiserver (§8). */
export const SANDBOX_EXEC_MAX_ATTACHED = 8;
/** How often an attached relay beats its row, and pings its client. */
export const EXEC_HEARTBEAT_MS = 30_000;
/** A row that has not beaten for this long holds no live attachment. */
export const EXEC_STALE_MS = 3 * EXEC_HEARTBEAT_MS;
/** How long a reattach waits for a command whose id is still being written to its row. */
const EXEC_NAMING_MS = 5_000;

/** States a sandbox takes commands in: running, and seeding (the seed's copy is itself one). */
export const EXEC_SANDBOX_STATES = ['RUNNING', 'SEEDING'] as const;

export class ExecAttachRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** What the refusal's body says beside its code and message. */
    readonly more: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const SANDBOX_EXEC_TOO_MANY = 'SANDBOX_EXEC_TOO_MANY';
export const SANDBOX_NOT_RUNNING = 'SANDBOX_NOT_RUNNING';
export const SANDBOX_EXEC_UNKNOWN_COMMAND = 'SANDBOX_EXEC_UNKNOWN_COMMAND';

type Db = Pick<PrismaClient, '$transaction' | 'managedSandbox' | 'managedSandboxExec'>;

export interface ExecAttachment {
  generation?: number;
  /** The row's id. */
  execId: string;
  sandboxId: string;
}

/**
 * Takes an attachment: a new row for a new command or copy (`commandId` absent), or one more on the row of the command
 * `commandId` names (a reattach). Refused while the sandbox takes no commands, past the cap, or for a command this
 * sandbox has no row of.
 *
 * A client learns its command's id as the id is written to the row (nameExec), so one that lost its socket right then
 * can be back first. While the sandbox has a live row with no id yet, the refusal waits for it, up to EXEC_NAMING_MS.
 */
export async function attachExec(
  prisma: Db,
  input: { accountId: string; sandboxId: string; sessionId: string | null; tty: boolean; commandId?: string },
  now: Date,
): Promise<ExecAttachment> {
  const deadline = Date.now() + EXEC_NAMING_MS;
  for (;;) {
    try {
      return await inSandboxAccount(prisma as PrismaClient, input.accountId, (tx) => takeAttachment(tx, input, now));
    } catch (error) {
      if (!(error instanceof ExecAttachRefused && error.code === SANDBOX_EXEC_UNKNOWN_COMMAND) || Date.now() > deadline) throw error;
      // Its own row counts too: the id can have been written since the refusal.
      const coming = await prisma.managedSandboxExec.findFirst({
        where: {
          sandboxId: input.sandboxId,
          mountMode: null,
          OR: [{ commandId: input.commandId }, { commandId: null, state: 'RUNNING', heartbeatAt: { gt: new Date(now.getTime() - EXEC_STALE_MS) } }],
        },
        select: { id: true },
      });
      if (!coming) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/** The supervisor keeps one device connection per ID. A new relay replaces the old holder. */
export async function attachAdb(prisma: Db, sandboxId: string, accountId: string, sessionId: string | null,
  id: string, resume: boolean, now: Date): Promise<ExecAttachment> {
  return inSandboxAccount(prisma as PrismaClient, accountId, async tx => {
    await requireExecSandbox(tx, { sandboxId, accountId });
    const commandId = 'adb-' + id;
    const where = { sandboxId_commandId: { sandboxId, commandId } };
    const prior = await tx.managedSandboxExec.findUnique({ where });
    if ((prior && (prior.sessionId !== sessionId || prior.state !== 'RUNNING')) || (!prior && resume)) {
      throw new ExecAttachRefused(404, 'ANDROID_ADB_TRANSPORT_LOST', 'This Android device connection is unavailable.');
    }
    await requireAttachRoom(tx, sandboxId, now, prior?.id);
    if (!prior) {
      const retained = await tx.managedSandboxExec.count({ where: { sandboxId, commandId: { startsWith: 'adb-' },
        state: 'RUNNING', heartbeatAt: { gt: new Date(now.getTime() - 600_000) } } });
      if (retained >= SANDBOX_EXEC_MAX_ATTACHED) throw new ExecAttachRefused(429, SANDBOX_EXEC_TOO_MANY, 'Eight Android device connections are already retained.');
    }
    const hold = { attachedCount: 1, heartbeatAt: now };
    const row = prior ? await tx.managedSandboxExec.update({ where, data: { ...hold, mountHolder: { increment: 1 } } })
      : await tx.managedSandboxExec.create({ data: { ...hold, sandboxId, sessionId, commandId, startedAt: now, mountHolder: 1 } });
    await tx.managedSandbox.update({ where: { id: sandboxId }, data: { lastExecAt: now } });
    return { execId: row.id, sandboxId, generation: row.mountHolder };
  });
}

/** attachExec's unit, in the account's transaction: the state and the cap read, then the row and the sandbox written. */
async function takeAttachment(
  tx: Prisma.TransactionClient,
  input: { accountId: string; sandboxId: string; sessionId: string | null; tty: boolean; commandId?: string },
  now: Date,
): Promise<ExecAttachment> {
  const fresh = new Date(now.getTime() - EXEC_STALE_MS);
  await requireExecSandbox(tx, input);
  await requireAttachRoom(tx, input.sandboxId, now);
  let execId: string;
  if (input.commandId === undefined) {
    execId = (
      await tx.managedSandboxExec.create({
        data: { sandboxId: input.sandboxId, sessionId: input.sessionId, tty: input.tty, attachedCount: 1, heartbeatAt: now, startedAt: now },
        select: { id: true },
      })
    ).id;
  } else {
    const row = await tx.managedSandboxExec.findFirst({
      // A mount's row is not a command's: it is reattached with op=mount-attach, under its own rules.
      where: { sandboxId: input.sandboxId, commandId: input.commandId, mountMode: null },
      select: { id: true, attachedCount: true, heartbeatAt: true },
    });
    if (!row) throw new ExecAttachRefused(404, SANDBOX_EXEC_UNKNOWN_COMMAND, `This sandbox has no command ${input.commandId}.`);
    // Attachments on a row that stopped beating were held by an apiserver that is gone: they count for nothing.
    const live = row.heartbeatAt !== null && row.heartbeatAt > fresh ? row.attachedCount : 0;
    await tx.managedSandboxExec.update({ where: { id: row.id }, data: { attachedCount: live + 1, heartbeatAt: now } });
    execId = row.id;
  }
  await tx.managedSandbox.update({ where: { id: input.sandboxId }, data: { lastExecAt: now } });
  return { execId, sandboxId: input.sandboxId };
}

/** Refused 409 unless the account's sandbox takes commands now. */
export async function requireExecSandbox(tx: Prisma.TransactionClient, input: { accountId: string; sandboxId: string }): Promise<void> {
  const sandbox = await tx.managedSandbox.findFirst({ where: { id: input.sandboxId, accountId: input.accountId }, select: { state: true, allowanceHold: true } });
  if (!sandbox || !(EXEC_SANDBOX_STATES as readonly string[]).includes(sandbox.state)) {
    throw new ExecAttachRefused(409, SANDBOX_NOT_RUNNING, sandbox?.state === 'QUEUED' ? queuedNotRunning(sandbox, await planEndedFor(tx, input.accountId, sandbox.allowanceHold)) : `The sandbox is ${sandbox?.state ?? 'gone'}: only a running sandbox takes commands.`);
  }
}

/**
 * Refused 429 when the sandbox's live attachments are already SANDBOX_EXEC_MAX_ATTACHED. `except` is a row whose own
 * attachment is not counted: the mount's, at its reattach (sandbox-mount-records.ts).
 */
export async function requireAttachRoom(tx: Prisma.TransactionClient, sandboxId: string, now: Date, except?: string): Promise<void> {
  const fresh = new Date(now.getTime() - EXEC_STALE_MS);
  const attached = await tx.managedSandboxExec.aggregate({
    _sum: { attachedCount: true },
    where: { sandboxId, attachedCount: { gt: 0 }, heartbeatAt: { gt: fresh }, ...(except === undefined ? {} : { id: { not: except } }) },
  });
  if ((attached._sum.attachedCount ?? 0) >= SANDBOX_EXEC_MAX_ATTACHED) {
    throw new ExecAttachRefused(
      429,
      SANDBOX_EXEC_TOO_MANY,
      `This sandbox already has ${SANDBOX_EXEC_MAX_ATTACHED} clients attached, the most it takes. Wait for one to end, or detach one.`,
    );
  }
}

/** The supervisor named the command: its id, by which a client reattaches. */
export async function nameExec(prisma: Db, execId: string, commandId: string): Promise<void> {
  await prisma.managedSandboxExec.updateMany({ where: { id: execId, commandId: null }, data: { commandId } });
}

/** An attached relay's beat: its row and the sandbox's last exec. */
export async function beatExec(prisma: Db, at: ExecAttachment, now: Date): Promise<void> {
  await prisma.managedSandboxExec.updateMany({ where: { id: at.execId, mountHolder: at.generation, attachedCount: { gt: 0 } }, data: { heartbeatAt: now } });
  await prisma.managedSandbox.updateMany({ where: { id: at.sandboxId }, data: { lastExecAt: now } });
}

/** The client left, or the relay ended: one attachment fewer. */
export async function detachExec(prisma: Db, at: ExecAttachment, now: Date): Promise<void> {
  await prisma.managedSandboxExec.updateMany({ where: { id: at.execId, mountHolder: at.generation, attachedCount: { gt: 0 } }, data: { attachedCount: { decrement: 1 } } });
  await prisma.managedSandbox.updateMany({ where: { id: at.sandboxId }, data: { lastExecAt: now } });
}

/** How a command or copy ended, once: a row already ended (by the relay, the settle pass or a stop) keeps its end. */
export async function endExec(prisma: Db, execId: string, state: Exclude<ManagedSandboxExecState, 'RUNNING'>, exitCode: number | null, now: Date): Promise<void> {
  await prisma.managedSandboxExec.updateMany({ where: { id: execId, state: 'RUNNING' }, data: { state, exitCode, endedAt: now } });
}

/**
 * When a command or copy last ran in the sandbox, or null. Not `managed_sandbox.last_exec_at`: a held mount's beat moves
 * that too, and a mount is no activity (S12).
 */
export async function lastCommandAt(prisma: Db, sandboxId: string): Promise<Date | null> {
  const { _max } = await prisma.managedSandboxExec.aggregate({
    where: { sandboxId, mountMode: null },
    _max: { startedAt: true, heartbeatAt: true, endedAt: true },
  });
  const times = [_max.startedAt, _max.heartbeatAt, _max.endedAt].filter((at) => at !== null).map((at) => at.getTime());
  return times.length > 0 ? new Date(Math.max(...times)) : null;
}

/** A run the supervisor refused to start (no such directory, the network not yet confined): nothing ran, no record. */
export async function dropExec(prisma: Db, execId: string): Promise<void> {
  await prisma.managedSandboxExec.deleteMany({ where: { id: execId, commandId: null, state: 'RUNNING' } });
}

/** What `ctl status` says of one command (src/sandbox-init/commands.go, commandStatus). */
export interface SupervisorCommand {
  id: string;
  state: string;
  attached?: number;
  exit?: SupervisorEnd | null;
}

/** How the supervisor says a command ended (src/sandbox-init/protocol.go, ended). */
export interface SupervisorEnd {
  code?: number;
  signal?: number;
  killed?: string;
}

/** The row's end state and exit code for a supervisor's end. */
export function execEndOf(end: SupervisorEnd): { state: Exclude<ManagedSandboxExecState, 'RUNNING'>; exitCode: number | null } {
  const exitCode = end.code ?? (end.signal ? 128 + end.signal : null);
  if (end.killed === 'KILLED_UNATTACHED') return { state: 'KILLED_UNATTACHED', exitCode };
  if (end.killed === 'KILLED' || end.killed === 'SANDBOX_STOPPED') return { state: 'KILLED', exitCode };
  return { state: 'EXITED', exitCode };
}

/** The rows of running sandboxes that no live relay holds: the settle pass's work. */
export async function unheldExecs(prisma: Db, deploymentId: string, now: Date, limit = 200) {
  const fresh = new Date(now.getTime() - EXEC_STALE_MS);
  return prisma.managedSandboxExec.findMany({
    where: {
      state: 'RUNNING',
      sandbox: { deploymentId, kind: 'LINUX', state: { in: [...EXEC_SANDBOX_STATES] }, podName: { not: null } },
      NOT: { attachedCount: { gt: 0 }, heartbeatAt: { gt: fresh } },
    },
    select: { id: true, sandboxId: true, commandId: true, attachedCount: true, heartbeatAt: true, mountMode: true, sandbox: { select: { podName: true } } },
    orderBy: { startedAt: 'asc' },
    take: limit,
  });
}

/**
 * Brings one unheld row in line with what the supervisor says (`commands`, from `ctl status`): an ended command's end
 * is recorded; a running one keeps running with no attachment counted; one the supervisor does not know (a copy whose
 * relay went, a run never named, a command whose files were deleted) is LOST. Each write matches the row only while
 * no relay has taken it again since it was read.
 */
export async function settleExec(
  prisma: Db,
  row: { id: string; commandId: string | null; attachedCount: number; heartbeatAt: Date | null },
  commands: Map<string, SupervisorCommand>,
  now: Date,
): Promise<'ended' | 'unattached' | 'lost' | 'unchanged'> {
  const fresh = new Date(now.getTime() - EXEC_STALE_MS);
  const unheld = { id: row.id, state: 'RUNNING' as const, NOT: { attachedCount: { gt: 0 }, heartbeatAt: { gt: fresh } } };
  const known = row.commandId === null ? undefined : commands.get(row.commandId);
  if (known?.exit) {
    const { state, exitCode } = execEndOf(known.exit);
    const { count } = await prisma.managedSandboxExec.updateMany({ where: unheld, data: { state, exitCode, endedAt: now, attachedCount: 0 } });
    return count === 1 ? 'ended' : 'unchanged';
  }
  if (known) {
    if (row.attachedCount === 0) return 'unchanged';
    const { count } = await prisma.managedSandboxExec.updateMany({ where: unheld, data: { attachedCount: 0 } });
    return count === 1 ? 'unattached' : 'unchanged';
  }
  // Unknown to the supervisor. A row not yet named may belong to a relay still waiting for `started`: only one that
  // has also stopped beating is given up.
  if (row.commandId === null && row.heartbeatAt !== null && row.heartbeatAt > fresh) return 'unchanged';
  const { count } = await prisma.managedSandboxExec.updateMany({ where: unheld, data: { state: 'LOST', endedAt: now, attachedCount: 0 } });
  return count === 1 ? 'lost' : 'unchanged';
}
