import { uuidToBase62 } from '@orbit/shared';
import type { ManagedSandboxExecState, ManagedSandboxMountMode, Prisma, PrismaClient } from '@prisma/client';

import { hiddenFromReaders } from '../auth/work-visibility';
import type { KubeExec, SandboxKubeClient } from './kube-client';
import { clearKeptMount, keptMountEnded, keptMountReported, type MountReport } from './kept-mount';
import { inSandboxAccount } from './managed-sandbox-capacity';
import { SANDBOX_INIT } from './managed-sandbox-pods';
import { EXEC_SANDBOX_STATES, EXEC_STALE_MS, ExecAttachRefused, requireAttachRoom, requireExecSandbox, type ExecAttachment } from './sandbox-exec-records';

/**
 * A sandbox's worktree mount, as the exec relay records it (docs/sandbox-worktree-mount-plan.md §6.2.3, §6.5, §6.6.3;
 * migration 2224): a `managed_sandbox_exec` row with `mount_mode` set, whose `command_id` is the mount's id and whose
 * `session_id` is the session that mounted.
 *
 *   - One live mount per sandbox: a second is refused 409 SANDBOX_MOUNT_EXISTS, naming the session that holds the
 *     first, whichever session asks and in whichever mode. The partial unique index is what holds two apiservers to it.
 *   - While a relay holds it, the row is one of the sandbox's SANDBOX_EXEC_MAX_ATTACHED attachments and beats as a
 *     command's does. Its relay is replaced, never joined: `op=mount-attach` takes the row over (`mount_holder` up by
 *     one), is not counted against the mount's own attachment, and the relay it replaced finds at its next write that
 *     the row is no longer its own.
 *   - Only the mounting session attaches. Any session of the account, and the owner, unmounts.
 *   - The settle pass reads a mount's row against `ctl status`'s `mounts`, not its `commands`: `live` keeps it, `dead`
 *     (the FUSE mount is there, its daemon is not) is unmounted and ends LOST, and one the supervisor does not have
 *     ends LOST. A stop ends it with the stop's state, as it ends a command's (sandbox-lifecycle.ts, endExecs).
 *   - `mount_end_reason` says why a mount ended by itself; one that was unmounted, or stopped with its sandbox, has none.
 */

export const SANDBOX_MOUNT_NEEDS_SESSION = 'SANDBOX_MOUNT_NEEDS_SESSION';
export const SANDBOX_MOUNT_EXISTS = 'SANDBOX_MOUNT_EXISTS';
export const SANDBOX_MOUNT_ID_USED = 'SANDBOX_MOUNT_ID_USED';
export const SANDBOX_MOUNT_UNKNOWN = 'SANDBOX_MOUNT_UNKNOWN';
export const SANDBOX_MOUNT_NOT_YOURS = 'SANDBOX_MOUNT_NOT_YOURS';
export const SANDBOX_MOUNT_ENDED = 'SANDBOX_MOUNT_ENDED';
export const SANDBOX_NOT_MOUNTED = 'SANDBOX_NOT_MOUNTED';
export const SANDBOX_MOUNT_UNSUPPORTED = 'SANDBOX_MOUNT_UNSUPPORTED';
/** A direct path's claim found the row taken by a later attach (sandbox-mount-direct.ts): that attach keeps it. */
export const SANDBOX_MOUNT_SUPERSEDED = 'SANDBOX_MOUNT_SUPERSEDED';

/** What a sandbox whose base image has no `ctl mount` is told (plan §6.2.3). */
export const SANDBOX_MOUNT_UNSUPPORTED_MESSAGE = 'This sandbox runs an older base image without mounts. Stop and wake it to use a mount.';

/** How long `ctl unmount` may take: its SIGTERM, 7 s, SIGKILL and the detach (plan §6.6.4). */
const CTL_UNMOUNT_TIMEOUT_MS = 30_000;

type Db = Pick<PrismaClient, '$transaction' | 'managedSandbox' | 'managedSandboxExec'>;

/** A mount relay's hold on its row: the attachment, and which attach it is. */
export interface MountAttachment extends ExecAttachment {
  holder: number;
}

export type MountModeWord = 'read-write' | 'read-only';
export const mountModeWord = (mode: ManagedSandboxMountMode): MountModeWord => (mode === 'READ_ONLY' ? 'read-only' : 'read-write');

/**
 * Takes a new mount's row and its attachment, in the account's unit. Refused while the sandbox takes no commands,
 * while it has a live mount (any session's, either mode), for an id this sandbox has used, and past the attach cap.
 */
export async function takeMount(
  prisma: Db,
  input: { accountId: string; sandboxId: string; sessionId: string | null; mountId: string; mode: ManagedSandboxMountMode },
  now: Date,
): Promise<MountAttachment> {
  return inSandboxAccount(prisma as PrismaClient, input.accountId, (tx) => takeMountRow(tx, input, now));
}

/** takeMount's unit, in the account's transaction. */
async function takeMountRow(
  tx: Prisma.TransactionClient,
  input: { accountId: string; sandboxId: string; sessionId: string | null; mountId: string; mode: ManagedSandboxMountMode },
  now: Date,
): Promise<MountAttachment> {
  await requireExecSandbox(tx, input);
  const live = await tx.managedSandboxExec.findFirst({
    where: { sandboxId: input.sandboxId, state: 'RUNNING', mountMode: { not: null } },
    select: { commandId: true, sessionId: true, mountMode: true, session: { select: { title: true } } },
  });
  if (live) {
    const hidden = live.sessionId ? await hiddenFromReaders(tx, input.accountId, input.sessionId, [live.sessionId]) : new Set();
    throw mountExists(hidden.has(live.sessionId) ? { ...live, session: null } : live, input);
  }
  const used = await tx.managedSandboxExec.findFirst({ where: { sandboxId: input.sandboxId, commandId: input.mountId }, select: { id: true } });
  if (used) throw new ExecAttachRefused(409, SANDBOX_MOUNT_ID_USED, `This sandbox has already had a mount or a command with the id ${input.mountId}. Mount with a new id.`);
  await requireAttachRoom(tx, input.sandboxId, now);
  const row = await tx.managedSandboxExec.create({
    data: {
      sandboxId: input.sandboxId, sessionId: input.sessionId, commandId: input.mountId, mountMode: input.mode, mountHolder: 1,
      attachedCount: 1, heartbeatAt: now, startedAt: now,
    },
    select: { id: true },
  });
  await tx.managedSandbox.update({ where: { id: input.sandboxId }, data: { lastExecAt: now } });
  return { execId: row.id, sandboxId: input.sandboxId, holder: 1 };
}

/** The refusal of a second mount: whose the first is, and what the asker can do about it. */
function mountExists(
  live: { commandId: string | null; sessionId: string | null; mountMode: ManagedSandboxMountMode | null; session: { title: string | null } | null },
  asked: { sessionId: string | null; mode: ManagedSandboxMountMode },
): ExecAttachRefused {
  const mode = mountModeWord(live.mountMode!);
  const more = { mountId: live.commandId, mode, sessionId: live.sessionId === null ? null : uuidToBase62(live.sessionId) };
  if (live.sessionId !== asked.sessionId) {
    const who = live.sessionId === null
      ? 'a session that has since been deleted'
      : `another session, ${live.session?.title ? `"${live.session.title}" ` : ''}(${uuidToBase62(live.sessionId)})`;
    return new ExecAttachRefused(
      409, SANDBOX_MOUNT_EXISTS,
      `This sandbox already has a ${mode} mount, made by ${who}. A sandbox takes one mount at a time: unmount it first, or use another sandbox.`,
      more,
    );
  }
  if (live.mountMode !== asked.mode) {
    return new ExecAttachRefused(
      409, SANDBOX_MOUNT_EXISTS,
      `This session already has this sandbox mounted ${mode}. Unmount it first to mount it ${mountModeWord(asked.mode)}.`,
      more,
    );
  }
  return new ExecAttachRefused(409, SANDBOX_MOUNT_EXISTS, `This session already has this sandbox mounted ${mode}, as mount ${live.commandId}. Reattach to it, or unmount it first.`, more);
}

/**
 * The mounting session's reattach (§6.5): the mount's row taken over, in the account's unit. The cap is checked
 * without this mount's own attachment, so a mount is never refused for the relay it lost; the new relay is the row's
 * one attachment, and whichever relay held it before is no longer its holder. Refused for a mount this sandbox has no
 * row of (404), to anyone but the mounting session (403), and for a mount that has ended (409).
 *
 * `expectHolder`: a direct path's claim (§6.13.3), which takes the row only from the attach that held it when the path
 * was granted. One that a later attach has taken since is refused SANDBOX_MOUNT_SUPERSEDED, so a claim that comes late
 * never takes the row from the relay the runner fell back to.
 */
export async function retakeMount(
  prisma: Db,
  input: { accountId: string; sandboxId: string; sessionId: string | null; mountId: string; expectHolder?: number; sessionless?: boolean },
  now: Date,
): Promise<MountAttachment> {
  return inSandboxAccount(prisma as PrismaClient, input.accountId, (tx) => retakeMountRow(tx, input, now));
}

/** retakeMount's unit, in the account's transaction. */
async function retakeMountRow(
  tx: Prisma.TransactionClient,
  input: { accountId: string; sandboxId: string; sessionId: string | null; mountId: string; expectHolder?: number; sessionless?: boolean },
  now: Date,
): Promise<MountAttachment> {
  await requireExecSandbox(tx, input);
  const row = await tx.managedSandboxExec.findFirst({
    where: { sandboxId: input.sandboxId, commandId: input.mountId, mountMode: { not: null } },
    select: { id: true, sessionId: true, state: true, mountHolder: true, mountEndReason: true },
  });
  if (!row) throw new ExecAttachRefused(404, SANDBOX_MOUNT_UNKNOWN, `This sandbox has no mount ${input.mountId}.`);
  // `sessionless`: a landing SHELL step's runner (§6.4.1), whose mount was made without a session, reattaching to it.
  const mine = input.sessionId === null ? input.sessionless === true && row.sessionId === null : row.sessionId === input.sessionId;
  if (!mine) {
    throw new ExecAttachRefused(403, SANDBOX_MOUNT_NOT_YOURS, 'Only the session that made a mount attaches to it.');
  }
  if (row.state !== 'RUNNING') {
    throw new ExecAttachRefused(409, SANDBOX_MOUNT_ENDED, `Mount ${input.mountId} has ended${row.mountEndReason ? `: ${row.mountEndReason}` : '.'}`);
  }
  if (input.expectHolder !== undefined && row.mountHolder !== input.expectHolder) {
    throw new ExecAttachRefused(409, SANDBOX_MOUNT_SUPERSEDED, `A later attach holds mount ${input.mountId}.`);
  }
  await requireAttachRoom(tx, input.sandboxId, now, row.id);
  const holder = row.mountHolder + 1;
  await tx.managedSandboxExec.update({ where: { id: row.id }, data: { attachedCount: 1, heartbeatAt: now, mountHolder: holder } });
  await tx.managedSandbox.update({ where: { id: input.sandboxId }, data: { lastExecAt: now } });
  return { execId: row.id, sandboxId: input.sandboxId, holder };
}

/** The mount an unmount names, or the sandbox's live one when it names none. Refused 404 and 409 as the words say. */
export async function mountToUnmount(prisma: Db, sandboxId: string, mountId: string | null): Promise<{ execId: string; mountId: string }> {
  const row = await prisma.managedSandboxExec.findFirst({
    where: { sandboxId, mountMode: { not: null }, ...(mountId === null ? { state: 'RUNNING' } : { commandId: mountId }) },
    select: { id: true, commandId: true, state: true },
  });
  if (!row || row.commandId === null) {
    throw mountId === null
      ? new ExecAttachRefused(409, SANDBOX_NOT_MOUNTED, 'This sandbox has no mount.')
      : new ExecAttachRefused(404, SANDBOX_MOUNT_UNKNOWN, `This sandbox has no mount ${mountId}.`);
  }
  if (row.state !== 'RUNNING') throw new ExecAttachRefused(409, SANDBOX_MOUNT_ENDED, `Mount ${row.commandId} has already ended.`);
  return { execId: row.id, mountId: row.commandId };
}

/** A mount relay's beat. False: the row is no longer this relay's (another attach took it, or the mount ended). */
export async function beatMount(prisma: Db, at: MountAttachment, now: Date): Promise<boolean> {
  const { count } = await prisma.managedSandboxExec.updateMany({
    where: { id: at.execId, state: 'RUNNING', mountHolder: at.holder },
    data: { heartbeatAt: now, attachedCount: 1 },
  });
  if (count === 1) await prisma.managedSandbox.updateMany({ where: { id: at.sandboxId }, data: { lastExecAt: now } });
  return count === 1;
}

/** A mount relay ended: its attachment goes, unless another attach has taken the row since. */
export async function detachMount(prisma: Db, at: MountAttachment, now: Date): Promise<void> {
  const { count } = await prisma.managedSandboxExec.updateMany({ where: { id: at.execId, mountHolder: at.holder, attachedCount: { gt: 0 } }, data: { attachedCount: 0 } });
  if (count === 1) await prisma.managedSandbox.updateMany({ where: { id: at.sandboxId }, data: { lastExecAt: now } });
}

/** A mount the supervisor refused to make: nothing was mounted, no record. */
export async function dropMount(prisma: Db, at: MountAttachment): Promise<void> {
  await prisma.managedSandboxExec.deleteMany({ where: { id: at.execId, state: 'RUNNING', mountHolder: at.holder } });
}

/**
 * `work` on a mount's row, in its account's unit, where what its sandbox remembers of its preview's files is written
 * with it (kept-mount.ts). Undefined, with nothing done, for a row that is not there.
 */
async function inMountAccount<T>(
  prisma: Db,
  execId: string,
  work: (tx: Prisma.TransactionClient, row: { sandboxId: string; mountId: string }) => Promise<T>,
): Promise<T | undefined> {
  const row = await prisma.managedSandboxExec.findUnique({ where: { id: execId }, select: { sandboxId: true, commandId: true, sandbox: { select: { accountId: true } } } });
  if (!row || row.commandId === null) return undefined;
  const mount = { sandboxId: row.sandboxId, mountId: row.commandId };
  return inSandboxAccount(prisma as PrismaClient, row.sandbox.accountId, (tx) => work(tx, mount));
}

/** A mount ended, in the unit that ended its row: the preview it carried waits for its files, unless the sandbox went too. */
async function mountEnded(tx: Prisma.TransactionClient, mount: { sandboxId: string; mountId: string }, now: Date): Promise<void> {
  const runs = await tx.managedSandbox.findFirst({ where: { id: mount.sandboxId, state: { in: [...EXEC_SANDBOX_STATES] } }, select: { id: true } });
  if (runs) await keptMountEnded(tx, mount.sandboxId, mount.mountId, now);
}

/**
 * The mounting runner's report: the directories it does not watch (plan §4) and, from one with preview-mount/v1, that a
 * standing mount is up (§6.14). `stale`: that mount answers a wait that is over, and the caller ends it.
 */
export async function reportMount(
  prisma: Db,
  at: MountAttachment,
  report: MountReport,
  cloudRunnerId: string | null,
  now = new Date(),
  previewsOn = true,
): Promise<'heard' | 'stale'> {
  await prisma.managedSandboxExec.updateMany({ where: { id: at.execId, mountHolder: at.holder }, data: { mountUnwatched: report.unwatched } });
  if (report.standing !== true) return 'heard';
  return (await inMountAccount(prisma, at.execId, async (tx, mount) => {
    const row = await tx.managedSandboxExec.findFirst({
      where: { id: at.execId, mountHolder: at.holder, state: 'RUNNING' },
      select: { mountMode: true, session: { select: { id: true, assignedRunnerId: true } } },
    });
    if (!row) return 'heard' as const;
    return keptMountReported(tx, { ...mount, mode: row.mountMode!, session: row.session }, report, cloudRunnerId, now, previewsOn);
  })) ?? 'heard';
}

/** How a mount ended, once; `reason` only for one that ended by itself. True when this call ended it. */
export async function endMount(prisma: Db, execId: string, state: Exclude<ManagedSandboxExecState, 'RUNNING'>, reason: string | null, now: Date): Promise<boolean> {
  return (await inMountAccount(prisma, execId, async (tx, mount) => {
    const { count } = await tx.managedSandboxExec.updateMany({
      where: { id: execId, state: 'RUNNING', mountMode: { not: null } },
      data: { state, endedAt: now, attachedCount: 0, mountEndReason: reason },
    });
    if (count === 1) await mountEnded(tx, mount, now);
    return count === 1;
  })) ?? false;
}

/** Somebody asked for an unmount, whether or not there is a mount: the preview no longer wants its files (§6.14). */
export async function unmountAsked(prisma: Db, accountId: string, sandboxId: string): Promise<void> {
  await inSandboxAccount(prisma as PrismaClient, accountId, (tx) => clearKeptMount(tx, { id: sandboxId }));
}

/**
 * `ctl unmount` succeeded: the mount was unmounted, whatever its own relay made of the daemon going meanwhile. A row
 * that relay ended LOST since `since`, when the unmount began, ended by this unmount and says so. `asked`: somebody
 * asked for it, so a report of this mount that crossed it is undone; one the runner made for itself leaves the files
 * waited for.
 */
export async function unmountedMount(prisma: Db, execId: string, since: Date, now: Date, asked: boolean): Promise<void> {
  await inMountAccount(prisma, execId, async (tx, mount) => {
    await tx.managedSandboxExec.updateMany({
      where: { id: execId, mountMode: { not: null }, OR: [{ state: 'RUNNING' }, { state: 'LOST', endedAt: { gte: since } }] },
      data: { state: 'EXITED', endedAt: now, attachedCount: 0, mountEndReason: null },
    });
    if (asked) await clearKeptMount(tx, { id: mount.sandboxId, keptMountId: mount.mountId });
    else await mountEnded(tx, mount, now);
  });
}

/** What became of a mount's row and its sandbox, for a relay whose `ctl` went or whose row is no longer its own. */
export async function mountFate(prisma: Db, execId: string) {
  return prisma.managedSandboxExec.findUnique({
    where: { id: execId },
    select: { state: true, mountHolder: true, mountEndReason: true, sandbox: { select: { state: true, stopReason: true } } },
  });
}

/** What `ctl status` says of one mount (src/sandbox-init, plan §6.6.2). */
export interface SupervisorMount {
  id: string;
  /** `live`: its daemon runs and the FUSE mount is at the target. `dead`: the mount is there, the daemon is not. */
  state: string;
  /** The daemon's budget of the Pod's memory and what it holds now, when the supervisor reported them. */
  memory?: { budgetBytes: number; heldBytes: number };
}

/** The mounts in a parsed `ctl status`. An older supervisor names none, which is none. */
export function supervisorMounts(status: { mounts?: unknown }): SupervisorMount[] {
  if (!Array.isArray(status.mounts)) return [];
  const whole = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  return (status.mounts as Array<{ id?: unknown; state?: unknown; memory?: { budgetBytes?: unknown; heldBytes?: unknown } }>)
    .filter((m): m is { id: string; state: string; memory?: { budgetBytes?: unknown; heldBytes?: unknown } } => typeof m?.id === 'string' && typeof m.state === 'string')
    .map((m) => ({
      id: m.id,
      state: m.state,
      ...(whole(m.memory?.budgetBytes) && whole(m.memory?.heldBytes) ? { memory: { budgetBytes: m.memory.budgetBytes, heldBytes: m.memory.heldBytes } } : {}),
    }));
}

/** Runs `ctl unmount <id>` in the run Pod. True when it exited 0: the daemon is ended and the mount detached. */
export async function ctlUnmount(kube: Pick<SandboxKubeClient, 'exec'>, pod: string, mountId: string): Promise<boolean> {
  let exec: KubeExec;
  try {
    exec = await kube.exec(pod, { command: [SANDBOX_INIT, 'ctl', 'unmount', mountId] });
  } catch {
    return false;
  }
  const timer = setTimeout(() => exec.close(), CTL_UNMOUNT_TIMEOUT_MS);
  timer.unref?.();
  try {
    return (await exec.done).exitCode === 0;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The sandbox's RUNNING mount row, when no live relay holds it: what a new mount settles first (sandbox-exec.ts). */
export async function unheldMount(prisma: Db, sandboxId: string, now: Date) {
  const fresh = new Date(now.getTime() - EXEC_STALE_MS);
  return prisma.managedSandboxExec.findFirst({
    where: { sandboxId, state: 'RUNNING', mountMode: { not: null }, NOT: { attachedCount: { gt: 0 }, heartbeatAt: { gt: fresh } } },
    select: { id: true, commandId: true, attachedCount: true, heartbeatAt: true },
  });
}

/**
 * Brings one unheld mount row in line with the supervisor's `mounts` (plan §6.6.3). `live`: the row stays, with no
 * attachment counted, so a mount kept across a deploy is not given up. `dead`: `unmount` runs `ctl unmount`, which
 * detaches what the daemon left, and the row ends LOST. Not there: LOST. Each write matches the row only while no
 * relay has taken it again since it was read.
 */
export async function settleMount(
  prisma: Db,
  row: { id: string; commandId: string | null; attachedCount: number; heartbeatAt: Date | null },
  mounts: SupervisorMount[],
  now: Date,
  unmount: (mountId: string) => Promise<boolean>,
): Promise<'unattached' | 'lost' | 'unchanged'> {
  const fresh = new Date(now.getTime() - EXEC_STALE_MS);
  const unheld = { id: row.id, state: 'RUNNING' as const, NOT: { attachedCount: { gt: 0 }, heartbeatAt: { gt: fresh } } };
  const known = mounts.find((m) => m.id === row.commandId);
  if (known && known.state !== 'dead') {
    if (row.attachedCount === 0) return 'unchanged';
    const { count } = await prisma.managedSandboxExec.updateMany({ where: unheld, data: { attachedCount: 0 } });
    return count === 1 ? 'unattached' : 'unchanged';
  }
  let reason = 'The sandbox no longer had the mount.';
  if (known) {
    const detached = await unmount(known.id);
    reason = `The mount's daemon was no longer running${detached ? ', and the mount was detached.' : '.'}`;
  }
  return (await inMountAccount(prisma, row.id, async (tx, mount) => {
    const { count } = await tx.managedSandboxExec.updateMany({ where: unheld, data: { state: 'LOST', endedAt: now, attachedCount: 0, mountEndReason: reason } });
    if (count === 1) await mountEnded(tx, mount, now);
    return count === 1 ? 'lost' as const : 'unchanged' as const;
  })) ?? 'unchanged';
}

/** A sandbox's mount as the list shows it (plan §6.2.3). */
export interface SandboxMountView {
  /** The mount's own id, as op=mount-attach and op=unmount take it. Not a public id: the runner chose it. */
  mountId: string;
  /** The session that mounted; null once that session is deleted. */
  sessionId: string | null;
  mode: MountModeWord;
  since: string;
  /** RUNNING for a live mount; otherwise how the mount that ended by itself ended. */
  state: ManagedSandboxExecState;
  /** Whether a relay holds it now: the mounting runner is connected. */
  attached: boolean;
  /** Directories the mounting runner does not watch; null until it has said. */
  unwatched: number | null;
  /** What the daemon may take of the Pod's memory and holds now, in bytes; null until the sweep has read it. */
  memory: { budgetBytes: string; heldBytes: string } | null;
  endedAt: string | null;
  /** Why it ended by itself; null for a live mount. */
  endReason: string | null;
}

/**
 * The mount each of these sandboxes shows: its live one, or its newest when that one ended by itself. A mount that
 * was unmounted, or stopped with its sandbox, is not shown.
 */
export async function sandboxMountViews(prisma: Pick<PrismaClient, 'managedSandboxExec'>, sandboxIds: string[], now: Date): Promise<Map<string, SandboxMountView>> {
  const fresh = new Date(now.getTime() - EXEC_STALE_MS);
  const views = new Map<string, SandboxMountView>();
  await Promise.all(sandboxIds.map(async (sandboxId) => {
    const row = await prisma.managedSandboxExec.findFirst({ where: { sandboxId, mountMode: { not: null } }, orderBy: { startedAt: 'desc' } });
    if (!row || row.commandId === null || (row.state !== 'RUNNING' && row.mountEndReason === null)) return;
    views.set(sandboxId, {
      mountId: row.commandId,
      sessionId: row.sessionId,
      mode: mountModeWord(row.mountMode!),
      since: row.startedAt.toISOString(),
      state: row.state,
      attached: row.state === 'RUNNING' && row.attachedCount > 0 && row.heartbeatAt !== null && row.heartbeatAt > fresh,
      unwatched: row.mountUnwatched,
      memory: row.mountMemoryBudgetBytes === null || row.mountMemoryHeldBytes === null
        ? null
        : { budgetBytes: row.mountMemoryBudgetBytes.toString(), heldBytes: row.mountMemoryHeldBytes.toString() },
      endedAt: row.endedAt?.toISOString() ?? null,
      endReason: row.mountEndReason,
    });
  }));
  return views;
}

/** The supervisor's memory figures for a live mount, noted on its row by the sweep (plan §6.6.6). */
export async function noteMountMemory(prisma: Pick<PrismaClient, 'managedSandboxExec'>, sandboxId: string, mount: SupervisorMount): Promise<void> {
  if (!mount.memory) return;
  await prisma.managedSandboxExec.updateMany({
    where: { sandboxId, commandId: mount.id, state: 'RUNNING', mountMode: { not: null } },
    data: { mountMemoryBudgetBytes: BigInt(Math.round(mount.memory.budgetBytes)), mountMemoryHeldBytes: BigInt(Math.round(mount.memory.heldBytes)) },
  });
}
