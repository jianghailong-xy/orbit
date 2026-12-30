import { type ManagedSandbox, ManagedSandboxState, type Prisma } from '@prisma/client';

import type { SandboxAllowanceHold } from '../accounts/allowances';
import { limitReason, limitRemedy } from '../accounts/billing-limits';
import { billingEnabled } from '../accounts/billing-switch';
import { KubeApiError, type Pod, type SandboxKubeClient } from './kube-client';
import { quantityUnits } from './managed-runner-capacity';
import { spokenDuration } from './sandbox-deadlines';

/**
 * The no-room queue's rules that are not a state change (docs/sandbox-design.md §16): its order, its retry row and
 * its words. The state changes are the lifecycle's (sandbox-lifecycle.ts).
 *
 * Orbit never learns how much room the namespace has: "no room" is Kubernetes refusing a volume or a Pod (§5), or,
 * since S33, the scheduler reporting a Pod `Unschedulable` (§16.11). Both are answers about one Pod, never a figure,
 * and "refused" below means either. (The one count it reads is the KVM Node's slots, `kvmSlotFree`.) So the order is
 * kept without a figure, by two rules over what the queued sandboxes ask for:
 *
 *   the gate   a sandbox about to ask for a volume or a Pod joins the queue without asking when an earlier request is
 *              queued for the same kind of room and is no larger than it (`queuedAheadNoLarger`);
 *   the skip   a pass tries the queued requests in order, and once one is refused, later ones that are no smaller in
 *              that kind are not tried in that pass (`noSmaller`). One the scheduler refused before is presumed
 *              refused again once it is given its Pod: the scheduler answers 30 seconds after the pass has moved on.
 *
 * A queued request has no time limit (S35, §16.4): it waits until room frees or it is cancelled.
 *
 * A later, smaller request may therefore start while an earlier, larger one cannot fit, and a request never passes
 * one that is no larger than it.
 *
 * `managed_sandbox_queue` (one row per deployment) holds when the next pass is due and who is making one. A release
 * of compute or disk sets `retryAt` in the transaction that releases (`sandboxQueuePassDue`), so the apiserver that
 * makes the passes finds it whichever apiserver released; a pass takes the lease with one conditional UPDATE.
 */

/** A pass is due this long after a release: Kubernetes takes a moment to count a deleted Pod out of the quota. */
export const SANDBOX_QUEUE_RELEASE_RETRY_MS = 3_000;
/** A pass is also due this often while anything is queued: it finds room no Orbit event announced. */
export const SANDBOX_QUEUE_PASS_EVERY_MS = 30_000;
/** How long a pass's lease lasts; it is renewed before each request, and a killed holder's runs out. */
export const SANDBOX_QUEUE_LEASE_MS = 60_000;
/** A request refused twice this far apart, with no other Pod of the deployment in the namespace, cannot fit (§16.4). */
export const SANDBOX_QUEUE_CANNOT_FIT_AFTER_MS = 30_000;
/**
 * A Pod the scheduler has reported `Unschedulable` for this long is no room (§16.11): the scheduler retries within
 * 1–10 s of a change, and a Pod made as another is going is often refused once and placed seconds later.
 */
export const SANDBOX_UNSCHEDULABLE_AFTER_MS = 30_000;

/**
 * Since when the scheduler has found no node with room for `pod` (§16.11), or null: not placed, not being deleted, and
 * its `PodScheduled` condition `False` with the reason `Unschedulable`. Any other reason (`SchedulingGated`,
 * `SchedulerError`) is not no room: such a Pod fails at its deadline quoting it (§16.12).
 */
export function unschedulableSince(pod: Pod): Date | null {
  if (pod.spec.nodeName || pod.metadata.deletionTimestamp) return null;
  const condition = pod.status?.conditions?.find((c) => c.type === 'PodScheduled');
  if (condition?.status !== 'False' || condition.reason !== 'Unschedulable' || !condition.lastTransitionTime) return null;
  const since = Date.parse(condition.lastTransitionTime);
  return Number.isNaN(since) ? null : new Date(since);
}

/** Whether `pod` has been unschedulable for 30 seconds by `now`: it is deleted, and its sandbox queued (§16.11). */
export function unschedulableAt(pod: Pod, now: Date): boolean {
  const since = unschedulableSince(pod);
  return since !== null && now.getTime() - since.getTime() >= SANDBOX_UNSCHEDULABLE_AFTER_MS;
}

/** The scheduler's message about `pod`, whole, for the operator's log only (§16.11). */
export function schedulerMessage(pod: Pod): string {
  return pod.status?.conditions?.find((c) => c.type === 'PodScheduled')?.message ?? 'no message';
}

/**
 * Whether the KVM Node has a slot left for the Pod `podName` (§16.11): its allocatable devices, less the Pods in the
 * namespace, pending ones included, that ask for one there. The Pod's own name is not counted: another apiserver may
 * have just made it. Asked before an Android or Windows Pod is made, so that a sandbox with no slot waits QUEUED and
 * not as a Pending Pod, which holds quota. True when it cannot be told: the scheduler then answers, as for any Pod.
 */
export async function kvmSlotFree(
  kube: Pick<SandboxKubeClient, 'getNode' | 'pods'>,
  config: { nodeSelector: Record<string, string>; kvmResourceName: string },
  podName: string,
): Promise<boolean> {
  const hostname = config.nodeSelector['kubernetes.io/hostname'];
  try {
    const slots = (await kube.getNode(hostname))?.status?.allocatable?.[config.kvmResourceName];
    if (!slots || !/^[0-9]+$/.test(slots)) return true;
    const held = (await kube.pods.list()).filter((pod) =>
      pod.metadata.name !== podName
      && pod.status?.phase !== 'Succeeded' && pod.status?.phase !== 'Failed'
      && ((pod.spec.nodeSelector as Record<string, string> | undefined)?.['kubernetes.io/hostname'] ?? pod.spec.nodeName) === hostname
      && (pod.spec.containers as Array<{ resources?: { limits?: Record<string, string> } }>).some((c) => c.resources?.limits?.[config.kvmResourceName] !== undefined));
    return held.length < Number(slots);
  } catch {
    return true;
  }
}

/** The namespace's ResourceQuota refused the object: 403 Forbidden, "exceeded quota: …" (Kubernetes' quota admission). */
export function quotaRefused(error: unknown): error is KubeApiError {
  return error instanceof KubeApiError && error.status === 403 && /exceeded quota/.test(error.message);
}

/**
 * How far over the namespace's quota a refused volume is (§16.13): bytes of `requests.storage` and a count of
 * `persistentvolumeclaims`, each present only when the refusal names it.
 */
export interface VolumeShortfall {
  storageBytes?: number;
  claims?: number;
}

/** A refusal's `requested`, `used` or `limited` list: `persistentvolumeclaims=1,requests.storage=10Gi`. */
function quotaFigures(list: string): Map<string, number> | null {
  const figures = new Map<string, number>();
  for (const pair of list.split(',')) {
    const [name, quantity, ...rest] = pair.split('=');
    const units = quantity === undefined || rest.length ? null : quantityUnits(quantity);
    if (!name || units === null) return null;
    figures.set(name, units);
  }
  return figures;
}

/**
 * What a quota refusal of a sandbox's volume says it is short of (§16.13), read from Kubernetes' own words:
 * `… exceeded quota: sandbox-budget, requested: requests.storage=10Gi, used: requests.storage=1023Gi, limited:
 * requests.storage=1Ti`. For each resource named, used + requested − limited. Null when the words cannot be read, or
 * name a resource other than `requests.storage` and `persistentvolumeclaims`: deleting a stopped sandbox's volume
 * gives back only those two. The figures stay in the manager: no Orbit surface shows them (§5).
 */
export function volumeShortfall(error: KubeApiError): VolumeShortfall | null {
  const match = /exceeded quota: [^,]+, requested: (\S+), used: (\S+), limited: (\S+)/.exec(error.message);
  if (!match) return null;
  const [requested, used, limited] = [match[1], match[2], match[3].replace(/[.;]$/, '')].map(quotaFigures);
  if (!requested || !used || !limited || requested.size === 0) return null;
  const short: VolumeShortfall = {};
  for (const [name, asked] of requested) {
    const now = used.get(name);
    const hard = limited.get(name);
    if (now === undefined || hard === undefined) return null;
    const over = Math.max(0, now + asked - hard);
    if (name === 'requests.storage') short.storageBytes = over;
    else if (name === 'persistentvolumeclaims') short.claims = over;
    else return null;
  }
  return short;
}

/** The two kinds of room the quota bounds for a sandbox: its volume's storage, and a Pod's CPU and memory. */
export type SandboxRoom = 'compute' | 'volume';

/** The states a sandbox waiting for compute was queued from; one queued at the call (RESOLVING) has asked for nothing yet. */
const COMPUTE_FROM: ManagedSandboxState[] = ['RESOLVING', 'UNPACKING', 'STARTING', 'WAKING'];

/** The kind of room a sandbox queued from `from` waits for. */
export function roomQueuedFor(from: ManagedSandboxState | null): SandboxRoom {
  return from === 'PROVISIONING' ? 'volume' : 'compute';
}

/** What a request asks for, in the columns its Pods and its volume are sized from. */
export type SandboxAsk = Pick<ManagedSandbox, 'reservedCpu' | 'reservedMemoryMiB' | 'diskGiB'> & Partial<Pick<ManagedSandbox, 'kind'>>;

/** An Android or Windows request: it needs one of the KVM Node's slots, and no volume. */
const needsKvm = (ask: SandboxAsk) => ask.kind === 'ANDROID' || ask.kind === 'WINDOWS';

/**
 * Whether `ask` is no smaller than `than` in `room`: as much CPU and memory or more; for a volume, as many GiB or more.
 * A Linux request is always smaller than an Android or Windows one: its Pod needs no KVM slot and less ephemeral
 * storage, and requests only a part of its CPU and memory (`cpuRequestFactor`, `memoryRequestFactor`). Android and
 * Windows requests of any size count as equal: each takes one KVM slot, and those go in the order of asking.
 */
export function noSmaller(room: SandboxRoom, ask: SandboxAsk, than: SandboxAsk): boolean {
  if (needsKvm(than)) return needsKvm(ask);
  return room === 'volume' ? ask.diskGiB >= than.diskGiB : ask.reservedCpu >= than.reservedCpu && ask.reservedMemoryMiB >= than.reservedMemoryMiB;
}

/**
 * The gate (§16.2): whether a request queued earlier for `room` is no larger than `ask`. `before` is the asking
 * sandbox's own place in the order; absent, at a create or wake call, every queued request was asked for earlier.
 *
 * An Android or Windows request holds back no Linux one, whatever it waits for (`noSmaller`). The two share the KVM
 * slots, so each waits behind the other whatever their sizes, except behind one that waits for its canary (BEHIND) and could not use the
 * room yet. A macOS request takes a Mac's slot and nothing of the cluster: it waits behind every earlier macOS one, and
 * no other kind waits behind it.
 */
export async function queuedAheadNoLarger(
  db: Pick<Prisma.TransactionClient, 'managedSandbox'>,
  deploymentId: string,
  room: SandboxRoom,
  ask: SandboxAsk,
  before?: Pick<ManagedSandbox, 'id' | 'requestedAt'>,
): Promise<boolean> {
  const found = await db.managedSandbox.findFirst({
    where: {
      deploymentId,
      state: 'QUEUED',
      // A sandbox waiting on its own team's or member's allowance does not hold back other accounts in the cluster queue.
      allowanceHold: null,
      ...(needsKvm(ask) ? { kind: { not: 'MACOS' }, NOT: { kind: ask.kind === 'ANDROID' ? 'WINDOWS' : 'ANDROID', queueCause: 'BEHIND' } }
        : { kind: ask.kind === 'MACOS' ? 'MACOS' : 'LINUX' }),
      ...(room === 'volume'
        ? { queuedFrom: 'PROVISIONING', diskGiB: { lte: ask.diskGiB } }
        : { queuedFrom: { in: COMPUTE_FROM }, AND: [{ OR: [
          { reservedCpu: { lte: ask.reservedCpu }, reservedMemoryMiB: { lte: ask.reservedMemoryMiB } },
          ...(needsKvm(ask) ? [{ kind: { in: ['ANDROID' as const, 'WINDOWS' as const] } }] : []),
        ] }] }),
      ...(before ? { OR: [{ requestedAt: { lt: before.requestedAt } }, { requestedAt: before.requestedAt, id: { lt: before.id } }] } : {}),
    },
    select: { id: true },
  });
  return found !== null;
}

/** States a sandbox no longer runs or waits in: what a session's list row leaves out (sandboxQueuedSessions). Migration
 *  2473's `open_list_sandbox_shown` names them too, so the Open list's version moves when one is entered or left. */
export const SANDBOX_AT_REST: ManagedSandboxState[] = ['STOPPED', 'CANCELLED', 'FAILED', 'PURGED'];
/** Every other state. Naming these reads an account's few live sandboxes through its (account_id, state) index; leaving
 *  out the ones at rest reads every sandbox it ever had, as a purged row is kept. */
export const SANDBOX_NOT_AT_REST = Object.values(ManagedSandboxState).filter((state) => !SANDBOX_AT_REST.includes(state));

/**
 * The sessions, of `sessionIds`, whose sandboxes that run or wait are all waiting for room: their list row reads
 * "Sandbox waiting for room" while the session is parked (docs/mocks/sandbox-strip-queued-clock, option A). A session
 * with one sandbox running or on its way is not among them, as the Sandboxes strip keeps its spinner then.
 */
export async function sandboxQueuedSessions(
  db: Pick<Prisma.TransactionClient, 'managedSandbox'>,
  sessionIds: readonly string[],
): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await db.managedSandbox.findMany({
    where: { runsForSessionId: { in: [...sessionIds] }, state: { notIn: SANDBOX_AT_REST } },
    select: { runsForSessionId: true, state: true },
  });
  const queued = new Set<string>();
  const busy = new Set<string>();
  for (const { runsForSessionId: id, state } of rows) {
    if (!id) continue;
    (state === 'QUEUED' ? queued : busy).add(id);
  }
  for (const id of busy) queued.delete(id);
  return queued;
}

/**
 * A queued sandbox's position (§16.5): the queued requests of its deployment asked for earlier, plus one. macOS
 * sandboxes wait for a Mac and every other one for the cluster, so each is counted among its own. With billing on, one that
 * waits on its own account's allowance waits for no room, and is not counted.
 */
export async function sandboxQueuePosition(
  db: Pick<Prisma.TransactionClient, 'managedSandbox'>,
  row: Pick<ManagedSandbox, 'id' | 'deploymentId' | 'requestedAt'> & Partial<Pick<ManagedSandbox, 'kind'>>,
): Promise<number> {
  const ahead = await db.managedSandbox.count({
    where: {
      deploymentId: row.deploymentId,
      state: 'QUEUED',
      ...(billingEnabled() ? { allowanceHold: null } : {}),
      kind: row.kind === 'MACOS' ? 'MACOS' : { not: 'MACOS' },
      OR: [{ requestedAt: { lt: row.requestedAt } }, { requestedAt: row.requestedAt, id: { lt: row.id } }],
    },
  });
  return ahead + 1;
}

/**
 * A release makes a pass due (§16.3): in the transaction that gives back a sandbox's compute or its disk, `retryAt`
 * becomes `at` + 3 s unless it is already sooner. Two statements, each safe beside any other writer of the row: the
 * row is made if the deployment has none, and an existing later time is brought forward.
 */
export async function sandboxQueuePassDue(tx: Prisma.TransactionClient, deploymentId: string, at: Date, afterMs = SANDBOX_QUEUE_RELEASE_RETRY_MS): Promise<void> {
  const retryAt = new Date(at.getTime() + afterMs);
  await tx.managedSandboxQueue.createMany({ data: [{ deploymentId, retryAt }], skipDuplicates: true });
  await tx.managedSandboxQueue.updateMany({ where: { deploymentId, retryAt: { gt: retryAt } }, data: { retryAt } });
}

/**
 * A sandbox joins the queue: its deployment's retry row exists from then on. A row already there keeps its time, so a
 * pass that a release made due is not put off by a newcomer.
 */
export async function sandboxQueueJoined(tx: Prisma.TransactionClient, deploymentId: string, at: Date): Promise<void> {
  await tx.managedSandboxQueue.createMany({ data: [{ deploymentId, retryAt: new Date(at.getTime() + SANDBOX_QUEUE_PASS_EVERY_MS) }], skipDuplicates: true });
}

/**
 * A canary Pod that held namespace quota finished outside a queue pass: bring an existing queue row's `retryAt`
 * forward to `at` + 3 s so sandboxes queued while the canary ran do not wait up to 30 s for the periodic pass.
 * Creates no row when nothing has queued, and leaves an active pass lease's schedule alone.
 */
export async function sandboxQueueWakeAfterPodRelease(
  db: Pick<Prisma.TransactionClient, 'managedSandboxQueue'>,
  deploymentId: string,
  at: Date,
  afterMs = SANDBOX_QUEUE_RELEASE_RETRY_MS,
): Promise<void> {
  const retryAt = new Date(at.getTime() + afterMs);
  await db.managedSandboxQueue.updateMany({
    where: {
      deploymentId,
      retryAt: { gt: retryAt },
      OR: [{ passLeaseUntil: null }, { passLeaseUntil: { lte: at } }],
    },
    data: { retryAt },
  });
}

/** On their way to a Pod: what a pass gave room, or a new request, holds no Pod at every moment until it runs. */
const ON_THE_WAY: ManagedSandboxState[] = ['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'WAKING'];

/**
 * Whether the due canary of the KVM profile `own` gives way now (§16.6). Its proof gates its own profile's sandboxes
 * and no others, and its Pod takes a sandbox's room, so it gives way to any other sandbox
 *
 *   on its way     it was given room, or asks for it next, and may have no Pod at this moment;
 *   queued         while a sandbox is stopping, or a pass is being made or is due within a release's 3 seconds: room
 *                  is being freed or given out, and the queue has not been tried against it. Once a pass has tried the
 *                  queue, what is left fits nothing it was allowed to try, and the canary may have it.
 *
 * A macOS sandbox is none of them: it takes nothing of the cluster.
 *
 * `linuxHeld`: this apiserver's Linux readiness refuses, so its passes try no Linux sandbox, and none is waited for.
 */
export async function kvmCanaryGivesWay(
  db: Pick<Prisma.TransactionClient, 'managedSandbox' | 'managedSandboxQueue'>,
  deploymentId: string,
  own: { kind: 'ANDROID' | 'WINDOWS'; profile: string },
  at: Date,
  linuxHeld: () => Promise<boolean>,
): Promise<boolean> {
  // Read in this order, each covers what changes after the one before it. A stopping sandbox's Pod is gone a moment
  // before its release is written: a release too early for the first read has made a pass due by the second. A pass
  // that ended before the second has moved what it gave room by the third. (A stop with no reason is a reset, which
  // keeps its Pod.)
  const stopping = await db.managedSandbox.count({ where: { deploymentId, kind: { not: 'MACOS' }, state: 'STOPPING', stopReason: { not: null } } });
  const queue = await db.managedSandboxQueue.findUnique({ where: { deploymentId } });
  const others = await db.managedSandbox.groupBy({
    by: ['state', 'kind'],
    where: {
      deploymentId,
      state: { in: [...ON_THE_WAY, 'QUEUED'] },
      kind: { not: 'MACOS' },
      NOT: own.kind === 'ANDROID' ? { kind: 'ANDROID', androidProfile: own.profile } : { kind: 'WINDOWS', windowsProfile: own.profile },
    },
  });
  if (others.some((row) => row.state !== 'QUEUED')) return true;
  const untried = stopping > 0 || (queue !== null
    && ((queue.passLeaseUntil !== null && queue.passLeaseUntil > at) || queue.retryAt.getTime() <= at.getTime() + SANDBOX_QUEUE_RELEASE_RETRY_MS));
  return untried && others.length > 0 && !(others.every((row) => row.kind === 'LINUX') && (await linuxHeld()));
}

// ---- words (§16.5): English, with no figure of the quota and no time the waiting stops ------------------------------------------

export const SANDBOX_QUEUE_NO_CAPACITY = 'SANDBOX_NO_CAPACITY';

/**
 * How long a request waited for room, as the running notice says it (§16.5): "45 s", "12 min", "12 min 5 s", and
 * hours where it waited hours, "2 h 10 min". Since S35 a wait has no limit.
 */
export function spokenWait(ms: number): string {
  const minutes = Math.floor(Math.max(0, Math.round(ms / 1000)) / 60);
  if (minutes < 60) return spokenDuration(ms);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/**
 * The receipt's message for a create or a wake queued at the call. Since S35 it names no time at which the waiting
 * stops: there is none (§16.5).
 */
export function queuedReceiptMessage(position: number): string {
  return `Orbit Cloud has no room for this sandbox right now, so it is queued: position ${position}. It starts when room frees, and this session is told. `
    + 'It waits until then unless it is stopped. Nothing is stopped to make room.';
}

/**
 * The notice to a session whose receipt said RESOLVING or WAKING, when its sandbox joins the queue after the call. The
 * same for a quota refusal and an unschedulable Pod: no copy says why (§16.5).
 */
export function queuedNotice(sandboxId: string, position: number): string {
  return `Sandbox ${sandboxId} is queued: Orbit Cloud has no room for it right now. Position ${position}. It starts when room frees, and you are told. `
    + 'It waits until then unless it is stopped. Nothing was stopped to make room.';
}

/**
 * What a queued sandbox is said to be held by, or null for one that waits for room. With billing off a team's own limits are
 * said as a wait for room.
 */
export const saidHold = ({ allowanceHold }: { allowanceHold: string | null }): SandboxAllowanceHold | null =>
  (billingEnabled() || allowanceHold === 'PLAN_NOT_STARTED' ? allowanceHold as SandboxAllowanceHold | null : null);

/** Said in place of the sentences above of a sandbox its account's allowance holds back (`saidHold`): no room frees it. */
export function heldMessage(sandboxId: string, hold: string, planEnded = false): string {
  const held = `Sandbox ${sandboxId} is held, and waits for no room: ${limitReason(hold, planEnded)}.`;
  if (hold === 'PLAN_NOT_STARTED') {
    return `${held} Nothing done in this session starts it sooner. `
      + `It starts once ${planEnded ? 'a new plan starts' : 'the plan has'} and there is room, and this session is told. It waits until then unless it is stopped.`;
  }
  return `${held} ${limitRemedy(hold)} It starts by itself once that lets it and there is room, and this session is told. `
    + 'It waits until then unless it is stopped or this session ends.';
}

/** A sandbox's `failure` when it cannot fit (§16.4): refused twice with nothing else of the deployment in the namespace. */
export const SANDBOX_CANNOT_FIT_FAILURE =
  `${SANDBOX_QUEUE_NO_CAPACITY}: Orbit Cloud has no room for a sandbox of this size, even with nothing else running. Ask for less cpu.`;

/** What `exec`, `cp` and `bg_run {sandbox}` answer a queued sandbox (409 SANDBOX_NOT_RUNNING). */
export const SANDBOX_QUEUED_NOT_RUNNING = 'The sandbox is queued for room on Orbit Cloud: only a running sandbox takes commands.';

/** The same, of a queued sandbox read with what holds it. */
export const queuedNotRunning = (row: { allowanceHold: string | null }, planEnded = false): string => {
  const hold = saidHold(row);
  return hold ? `The sandbox is held, because ${limitReason(hold, planEnded)}: only a running sandbox takes commands.` : SANDBOX_QUEUED_NOT_RUNNING;
};
