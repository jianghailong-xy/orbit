import { planEndedFor } from '../accounts/allowances';
import { ACCOUNT_STATE, accountOff } from '../auth/disabled-accounts';
import {
  accountOwnerUserIds,
  BILLING_EMAIL_EVERY_MS,
  clearSandboxBillingStoppedMark,
  decideSandboxBilling,
  sandboxBillingStoppedForOwners,
  sandboxBillingWarningForOwners,
  sandboxBillingWarningForSession,
  type SandboxSweepTarget,
} from '../accounts/billing-running';
import { billingEnabled } from '../accounts/billing-switch';
import { fanOutBillingNotices } from '../email/email-outbox';
import { EXEC_STALE_MS, lastCommandAt } from './sandbox-exec-records';
import { Logger } from '@nestjs/common';
import { uuidToBase62 } from '@orbit/shared';
import type { ManagedSandbox, ManagedSandboxStopReason, Prisma, PrismaClient } from '@prisma/client';

import { sessionHasEnded } from '../common/session-release';
import { isSessionExecuting } from '../common/session-working';
import { TURN_STATE_SELECT } from '../sessions/session-turn-state';
import { KubeApiError, type KubeObjectMeta, type Pod } from './kube-client';
import { sandboxOfMacMachine } from './mac-channel-client';
import { isEphemeralSandbox } from './managed-sandbox-capacity';
import type { SandboxKubeClient } from './kube-client';
import { SANDBOX_DEPLOYMENT_LABEL, SANDBOX_TERMINATION_GRACE_SECONDS, WINDOWS_SCRATCH_SIZE_LIMIT, sandboxPodOfName } from './managed-sandbox-pods';
import { SANDBOX_TTL_MAX_MINUTES, UNREQUESTED_STOPS, type SandboxEvent, type SandboxLifecycle } from './sandbox-lifecycle';
import { isLandingShellStepSandbox } from './sandbox-control';
import { ctlUnmount, endMount, noteMountMemory } from './sandbox-mount-records';
import { staysForPreview } from './preview-mounts';
import { wokenByOwner } from './sandbox-history';
import { LIVE_ROUTE, SESSION_END_SELECT, sessionStopsSandbox } from './sandbox-session-end';
import { sandboxSizes } from './sandbox-sizes';
import { heldMessage, queuedNotice, saidHold, spokenWait } from './sandbox-queue';
import type { SandboxReadiness } from './sandbox-readiness';

/**
 * The sweep (docs/sandbox-design.md §3, §6): once a minute while managed runners are on, the switch on or off, for this
 * deployment's sandboxes and objects only (its rows, and the Pods and PVCs carrying its deployment label). The worker
 * (sandbox-worker.ts) already takes every sandbox's next step every 5 s: each state's deadline, LOST and OUT_OF_MEMORY
 * from the run Pod, and the purge 30 days after the last stop. The sweep adds what is decided about a running sandbox
 * from outside it, and what no row knows:
 *
 *   switch off       every sandbox still on its way or running is stopped, SWITCHED_OFF; wakes are refused
 *                    (sandbox-lifecycle.ts); stopped ones are still purged on their date
 *   account          one whose account was disabled stops, ACCOUNT_DISABLED
 *   account switch   every sandbox still on its way or running whose account's owner has sandboxes turned off in
 *                    Settings (the preference `sandboxesEnabled`) stops, TURNED_OFF_IN_SETTINGS: the write of that
 *                    preference stops them at once (sandbox-control.ts), and this is what holds if that was cut short
 *   session          one whose session has ended (Completed, Trash, or released) stops, SESSION_ENDED. One with a
 *                    preview outlives a release nobody meant as the end, such as a failed turn (sessionStopsSandbox)
 *   queued           one waiting for room (§16.4) leaves the queue for the same reasons: the switches above, its
 *                    account disabled, its session ended. A queued wake stops with its volume kept; a queued create
 *                    never ran, and nothing of it is kept
 *   re-probe         one whose supervisor reached a probe target at a re-probe (T4: `ctl status` breaches) stops,
 *                    NETWORK_UNCONFINED; the row records when, every apiserver refuses creates and wakes until its own
 *                    canary passes after it (sandbox-readiness.ts), and the operator's log says so
 *   TTL              one past its stop time stops, TTL; five minutes before, its session is told
 *   idle             one with no command running, no client attached, and, when it runs for a session, that session
 *                    with no turn and no job (S12, S17) for 15 minutes stops, IDLE; five minutes before, its session
 *                    is told. A command that starts and ends between two sweeps counts from its end. A worktree mount,
 *                    attached or not, is neither a command nor a client: it does not keep a sandbox from idling
 *                    (docs/sandbox-worktree-mount-plan.md §6.6.3). A preview's owner reaching it, signed in, is
 *                    activity; a public visitor is not (docs/cloud-services-design.md §4.1)
 *   mounts           a running sandbox's mount whose mounting session has ended is unmounted (`ctl unmount`): its
 *                    runner unmounts as the session closes, and this is what holds when that runner is gone (§6.6.4).
 *                    Each live mount's memory, as `ctl status` reports it, is noted on its row for the list
 *   previews         a running sandbox's exposed ports and its `expose-<id>` NetworkPolicy are brought to what its live
 *                    preview routes say, and a policy no live route backs is deleted (sandbox-preview.ts)
 *   orphan Pods      a Pod with this deployment's label that no row expects is deleted once it has been seen so for
 *                    10 minutes (the canary this process runs is not one)
 *   orphan machines  the same for a machine on a Mac of `sandbox.macos`: its name is all it carries, so a Mac's channel
 *                    serves one deployment
 *   orphan PVCs      a PVC with this deployment's label that no row holds is reported in the log, with its labels and
 *                    age, and never deleted: after a database restore it may be someone's 30-day data
 *   readiness        the RuntimeClass and StorageClass every sweep, the canary when it is due (switch on only)
 *
 * Every stop goes through the lifecycle's `stop`, which keeps the volume (§6). What the sweep cannot read (a
 * supervisor that does not answer) proves nothing: such a sandbox is neither idle nor breached this minute.
 */

/** How often the sweep runs. */
export const SANDBOX_SWEEP_EVERY_MS = 60_000;
/** How often idle accounts with trailing-24h sandbox usage (and no active sandbox or armed crossing) are scanned for 3-day forecast emails. */
export const BILLING_IDLE_EMAIL_SWEEP_EVERY_MS = 15 * 60_000;
/** S12: idle this long, a sandbox stops. */
export const SANDBOX_IDLE_MS = 15 * 60_000;
/** A TTL or idle stop is told to the session this long before it (§6). */
export const SANDBOX_NOTICE_BEFORE_MS = 5 * 60_000;
/**
 * How a notice says that. Never the minutes left: an apiserver that restarted sends the notice again under the same key,
 * and `createTurn` takes it for the same turn only when the text is the same. The clients read it from between "in" and
 * the next comma (orbitWrittenNotice.ts, OrbitEvent.swift, OrbitEvent.kt).
 */
const NOTICE_IN = `in at most ${SANDBOX_NOTICE_BEFORE_MS / 60_000} minutes`;
/** An event's notice that could not be sent is tried again every sweep for this long, then given up. */
export const SANDBOX_UNTOLD_FOR_MS = 60 * 60_000;
/** A Pod no row knows is deleted once it has been seen so for this long (§6). */
export const SANDBOX_ORPHAN_POD_GRACE_MS = 10 * 60_000;

/** How long the sweep waits for a Mac to delete an orphan: the Mac goes on without it. */
const ORPHAN_MACHINE_DELETE_MS = 10_000;

/** An Android device, or a Windows or macOS machine, being reset in place: STOPPING with no stop reason. */
const RESETTING: Prisma.ManagedSandboxWhereInput = { kind: { in: ['ANDROID', 'WINDOWS', 'MACOS'] }, state: 'STOPPING', stopReason: null };
const RUNNING_STATES = ['RUNNING', 'SEEDING'] as const;
/** Everything a switch-off stops: what holds compute, is on its way to, or is queued for room. */
const SWITCH_OFF_STOPS = ['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'WAKING', 'QUEUED'] as const;

/** Tells a session something about one of its sandboxes, as a turn of its own, once per `key`, and pushes account warnings to owners. */
export interface SandboxNotifier {
  tell(accountId: string, sessionId: string, key: string, text: string): Promise<void>;
  tellOwner?(accountId: string, userId: string, notice: { title: string; message: string }): Promise<void>;
}

/** What one sweep did: for the log, and what the specs read. */
export interface SandboxSweepReport {
  stopped: Array<{ id: string; reason: ManagedSandboxStopReason }>;
  /** Mounts unmounted because their mounting session ended. */
  unmounted: Array<{ sandboxId: string; mountId: string }>;
  orphanPodsDeleted: string[];
  orphanPvcsReported: string[];
}

export class SandboxSweep {
  private readonly now: () => Date;
  private readonly log: Pick<Logger, 'log' | 'warn' | 'error'>;
  private readonly notifier?: SandboxNotifier;
  /** Pods no row knows, by uid: when this process first saw each so. */
  private readonly unknownPods = new Map<string, Date>();
  /** The same for the machines on the Macs, by Mac, name and start. */
  private readonly unknownMachines = new Map<string, Date>();
  /** PVCs no row holds that the log has named, by uid: each is reported once per process. */
  private readonly reportedPvcs = new Set<string>();
  /** Notices given, by key: a turn's own key makes a repeat harmless, and this keeps it from being asked for. */
  private readonly told = new Set<string>();
  /** The words of a notice that failed, by its key: sent again as they were, since the first send may have been kept. */
  private readonly unsent = new Map<string, string>();
  /** By account: the sandboxes whose sessions are still to be sent the 30-minute warning of its present crossing. */
  private readonly unwarned = new Map<string, { what: string; rows: Array<{ row: SandboxSweepTarget; text: string }> }>();
  /** By account: the warning or stop notice some of its owners are still to be sent, and those who were. */
  private readonly ownersUntold = new Map<string, { of: 'warn' | 'stop'; notice: { title: string; message: string }; told: Set<string> }>();
  private lastIdleEmailSweepAt?: number;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly kube: SandboxKubeClient,
    private readonly lifecycle: SandboxLifecycle,
    private readonly readiness: SandboxReadiness | null,
    options: { now?: () => Date; log?: Pick<Logger, 'log' | 'warn' | 'error'>; notifier?: SandboxNotifier } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? new Logger('SandboxSweep');
    this.notifier = options.notifier;
    lifecycle.onEvent = (row, event) => {
      void this.tellEvent(row, event);
    };
  }

  private get deploymentId(): string {
    return this.lifecycle.deploymentId;
  }

  async sweep(): Promise<SandboxSweepReport> {
    const report: SandboxSweepReport = { stopped: [], unmounted: [], orphanPodsDeleted: [], orphanPvcsReported: [] };
    await this.tellUntold();
    if (this.lifecycle.enabled && this.readiness) {
      await this.readiness.checkClasses();
      if (this.readiness.canaryIsDue()) void this.readiness.startCanary();
      // After the Linux checks: a KVM canary gives way to queued Linux sandboxes only while they may start (§16.6).
      void this.readiness.refreshAndroid();
      void this.readiness.refreshWindows();
      void this.readiness.macos.refresh();
    } else if (!(await this.prisma.managedSandbox.findFirst({ where: { deploymentId: this.deploymentId, OR: [{ state: { not: 'PURGED' } }, { reservedDiskGiB: { gt: 0 } }] }, select: { id: true } }))) {
      // Switched off, and nothing of this deployment's is kept: nothing to stop, no object to look for.
      return report;
    }
    if (!this.lifecycle.enabled) await this.switchOff(report);
    await this.turnedOffInSettings(report);
    await this.queued(report);
    if (billingEnabled()) await this.billingLimits(report);
    await this.running(report);
    await this.endedSessionMounts(report);
    try {
      await this.lifecycle.previews.settle();
    } catch (error) {
      this.log.error(`sandbox sweep: the preview policies were not settled, tried again next minute: ${(error as Error).message}`);
    }
    await this.orphans(report);
    return report;
  }

  /** §3: with the switch off, every sandbox still on its way or running stops. */
  private async switchOff(report: SandboxSweepReport): Promise<void> {
    const rows = await this.prisma.managedSandbox.findMany({
      where: { deploymentId: this.deploymentId, OR: [{ state: { in: [...SWITCH_OFF_STOPS] } }, RESETTING] },
      select: { id: true, accountId: true },
    });
    for (const row of rows) await this.stop(row, 'SWITCHED_OFF', report);
  }

  /** §3: every sandbox still on its way or running of an account whose owner turned sandboxes off in Settings stops. */
  private async turnedOffInSettings(report: SandboxSweepReport): Promise<void> {
    const off = { path: ['sandboxesEnabled'], equals: false };
    const rows = await this.prisma.managedSandbox.findMany({
      where: {
        deploymentId: this.deploymentId,
        OR: [{ state: { in: [...SWITCH_OFF_STOPS] } }, RESETTING],
        // A person's switch is in their settings, a team's in its own (managed-sandbox-capacity.ts, SANDBOX_SWITCH).
        account: { OR: [{ user: { preferences: off } }, { kind: 'TEAM', preferences: off }] },
      },
      select: { id: true, accountId: true },
    });
    for (const row of rows) await this.stop(row, 'TURNED_OFF_IN_SETTINGS', report);
  }

  /**
   * The queued sandboxes (§16.4): one whose account was disabled, or whose session stops it, leaves the queue, as a
   * running one stops. It would otherwise hold a place in the queue and start for no one.
   */
  private async queued(report: SandboxSweepReport): Promise<void> {
    const rows = await this.prisma.managedSandbox.findMany({
      where: { deploymentId: this.deploymentId, state: 'QUEUED' },
      include: {
        account: { select: ACCOUNT_STATE },
        routes: LIVE_ROUTE,
        runsForSession: { select: SESSION_END_SELECT },
      },
    });
    for (const row of rows) {
      try {
        if (accountOff(row.account)) await this.stop(row, 'ACCOUNT_DISABLED', report);
        else if (sessionStopsSandbox(row)) await this.stop(row, 'SESSION_ENDED', report);
      } catch (error) {
        this.log.error(`sandbox ${row.id}: the sweep failed on it and tries again next minute: ${(error as Error).message}`);
      }
    }
  }

  /**
   * §5 of docs/account-balance-design.md: while billing is on, compare what is left with the account's current rate.
   * At 30 minutes or less, warn the owners and the session once per crossing; at nothing left (or a team without a paid
   * period), stop running and starting sandboxes with PLAN_LIMIT or PLAN_NOT_STARTED. Record-only mode records both and
   * does neither. A warning or a stop notice that could not be sent is tried again by the next sweeps while the account
   * is still in that crossing.
   */
  private async billingLimits(report: SandboxSweepReport): Promise<void> {
    const now = this.now();
    const since24h = new Date(now.getTime() - BILLING_EMAIL_EVERY_MS);
    const checkIdleRecent = this.lastIdleEmailSweepAt === undefined
      || Math.abs(now.getTime() - this.lastIdleEmailSweepAt) >= BILLING_IDLE_EMAIL_SWEEP_EVERY_MS;
    if (checkIdleRecent) this.lastIdleEmailSweepAt = now.getTime();
    const [active, recent24h, tracked] = await Promise.all([
      this.prisma.managedSandbox.findMany({
        where: {
          deploymentId: this.deploymentId,
          OR: [{ state: { in: ['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'WAKING'] } }, RESETTING],
        },
        select: { accountId: true },
        distinct: ['accountId'],
      }),
      checkIdleRecent
        ? this.prisma.managedSandbox.findMany({
            where: {
              deploymentId: this.deploymentId,
              runs: { some: { startedAt: { lt: now }, OR: [{ endedAt: null }, { endedAt: { gt: since24h } }] } },
            },
            select: { accountId: true },
            distinct: ['accountId'],
          })
        : Promise.resolve([] as Array<{ accountId: string }>),
      this.prisma.billingLimitState.findMany({
        where: {
          OR: [
            { sandboxWarnedAt: { not: null } },
            { sandboxStoppedAt: { not: null } },
            { sandboxRecordedWarnedAt: { not: null } },
            { sandboxRecordedStoppedAt: { not: null } },
            ...(checkIdleRecent ? [{ emailArmedAt: { not: null } }] : []),
          ],
        },
        select: { accountId: true },
      }),
    ]);
    const accountIds = [...new Set([...active, ...recent24h, ...tracked].map((r) => r.accountId))];
    for (const accountId of accountIds) {
      try {
        const decision = await decideSandboxBilling(this.prisma, this.deploymentId, accountId, now);
        if (decision.action === 'warn') {
          const { sandboxes, leftMillicoreMs, rateCpu, depletionReason } = decision;
          // Kept before anything is sent: the crossing is already recorded, so no later sweep decides it again.
          this.unwarned.set(accountId, {
            what: `billing-warn:${decision.warnedAt.getTime()}`,
            rows: sandboxes.map((row) => ({ row, text: sandboxBillingWarningForSession(row, leftMillicoreMs, rateCpu, depletionReason) })),
          });
          this.ownersUntold.set(accountId, {
            of: 'warn', notice: sandboxBillingWarningForOwners(sandboxes, leftMillicoreMs, rateCpu, depletionReason), told: new Set(),
          });
        } else if (decision.action === 'stop') {
          let stoppedAny = false;
          for (const row of decision.sandboxes) {
            try {
              await this.lifecycle.note(row, { failure: decision.failureDetail });
              await this.stop(row, decision.stopReason, report);
              stoppedAny = true;
            } catch (error) {
              this.log.error(`sandbox ${row.id}: the billing stop failed on it and tries again next minute: ${(error as Error).message}`);
            }
          }
          if (decision.notifyOwners) {
            if (stoppedAny) {
              this.ownersUntold.set(accountId, {
                of: 'stop', notice: sandboxBillingStoppedForOwners(decision.sandboxes, decision.stopReason, decision.depletionReason, decision.planEnded), told: new Set(),
              });
            } else {
              this.ownersUntold.delete(accountId);
              await clearSandboxBillingStoppedMark(this.prisma, accountId);
            }
          }
        }
        const still = decision.action === 'none' ? decision.still : decision.action;
        if (this.ownersUntold.get(accountId)?.of !== still) this.ownersUntold.delete(accountId);
        await this.tellOwners(accountId);
        await this.warnSessions(accountId, still === 'warn' ? decision.sandboxes ?? [] : []);
      } catch (error) {
        this.log.error(`account ${accountId}: the sandbox billing sweep failed and tries again next minute: ${(error as Error).message}`);
      }
    }
    await fanOutBillingNotices(this.prisma, now).catch((error: Error) =>
      this.log.warn(`sandbox billing email fan-out failed and tries again next minute: ${error.message}`),
    );
  }

  /** Sends the owners' notice to each owner who was not sent it yet, and keeps it for the next sweep if one could not be. */
  private async tellOwners(accountId: string): Promise<void> {
    const untold = this.ownersUntold.get(accountId);
    if (!untold) return;
    let failed = false;
    try {
      const owners = this.notifier?.tellOwner ? await accountOwnerUserIds(this.prisma, accountId) : [];
      for (const userId of owners.filter((id) => !untold.told.has(id))) {
        try {
          await this.notifier!.tellOwner!(accountId, userId, untold.notice);
          untold.told.add(userId);
        } catch (error) {
          failed = true;
          this.log.warn(`account ${accountId}: owner ${userId} was not sent the sandbox billing notice, tried again next minute: ${(error as Error).message}`);
        }
      }
    } catch (error) {
      failed = true;
      this.log.warn(`account ${accountId}: its owners were not sent the sandbox billing notice, tried again next minute: ${(error as Error).message}`);
    }
    if (!failed) this.ownersUntold.delete(accountId);
  }

  /**
   * Sends the 30-minute warning to the sessions still to be sent it, and keeps those that could not be for the next
   * sweep. One whose sandbox is not among `sandboxes` any more, or is a Linux sandbox that stopped and was woken since,
   * is dropped.
   */
  private async warnSessions(accountId: string, sandboxes: SandboxSweepTarget[]): Promise<void> {
    const unwarned = this.unwarned.get(accountId);
    if (!unwarned) return;
    const failed: typeof unwarned.rows = [];
    for (const one of unwarned.rows) {
      const row = sandboxes.find(({ id }) => id === one.row.id);
      if (!row || (!isEphemeralSandbox(row.kind) && row.runStartedAt?.getTime() !== one.row.runStartedAt?.getTime())) continue;
      try {
        if (row.runsForSessionId && !(await wokenByOwner(this.prisma, row))) await this.send(row, unwarned.what, one.text);
      } catch (error) {
        failed.push(one);
        this.log.warn(`sandbox ${row.id}: its session was not sent the billing warning, tried again next minute: ${(error as Error).message}`);
      }
    }
    if (failed.length > 0) this.unwarned.set(accountId, { ...unwarned, rows: failed });
    else this.unwarned.delete(accountId);
  }

  /** The running sandboxes: account, session, re-probe, TTL and idle, and the notices before a stop. */
  private async running(report: SandboxSweepReport): Promise<void> {
    const rows = await this.prisma.managedSandbox.findMany({
      where: { deploymentId: this.deploymentId, OR: [{ state: { in: [...RUNNING_STATES] } }, RESETTING] },
      include: {
        account: { select: ACCOUNT_STATE },
        routes: LIVE_ROUTE,
        runsForSession: {
          select: {
            ...TURN_STATE_SELECT,
            endReason: true,
            completedAt: true,
            archivedAt: true,
            deletedAt: true,
            engineTurnActive: true,
            runningSubagents: true,
            runningBgJobs: true,
          },
        },
      },
    });
    const now = this.now();
    for (const row of rows) {
      try {
        if (accountOff(row.account)) {
          await this.stop(row, 'ACCOUNT_DISABLED', report);
          continue;
        }
        if (sessionStopsSandbox(row)) {
          await this.stop(row, 'SESSION_ENDED', report);
          continue;
        }
        const status = row.podName ? await this.lifecycle.supervisorStatus(row.podName, row.kind, row.macHost) : 'no run Pod is named';
        if (typeof status !== 'string' && status.breaches.length > 0) {
          await this.breach(row, status.breaches.map((b) => b.target), report);
          continue;
        }
        if (typeof status !== 'string' && status.disk) {
          // Only a running sandbox is measured; a stopped one keeps its last value.
          await this.lifecycle.note(row, { diskUsedBytes: BigInt(Math.round(status.disk.usedBytes)), diskMeasuredAt: now });
        }
        if (typeof status !== 'string') for (const mount of status.mounts) await noteMountMemory(this.prisma, row.id, mount);
        if (row.stopsAt && now >= row.stopsAt) {
          await this.stop(row, 'TTL', report);
          continue;
        }
        // S12: active while a command runs or a client is attached, or the session it runs for has a turn or a job.
        // A supervisor that does not answer proves nothing, so it is not counted idle this minute.
        const active = typeof status === 'string' || status.commandsRunning > 0 || status.attached > 0
          || (isEphemeralSandbox(row.kind) && !!await this.prisma.managedSandboxExec.findFirst({ where: { sandboxId: row.id, state: 'RUNNING', attachedCount: { gt: 0 }, heartbeatAt: { gt: new Date(now.getTime() - EXEC_STALE_MS) } }, select: { id: true } }))
          || (row.runsForSession !== null && isSessionExecuting(row.runsForSession));
        let lastActiveAt = row.lastActiveAt ?? row.runStartedAt ?? now;
        if (isEphemeralSandbox(row.kind) && row.lastExecAt && row.lastExecAt > lastActiveAt) lastActiveAt = row.lastExecAt;
        // The supervisor shows only what runs at this instant; a Linux command that came and went between two sweeps is on its row.
        if (!active && row.kind === 'LINUX') {
          const commandAt = await lastCommandAt(this.prisma, row.id);
          if (commandAt && commandAt > lastActiveAt) {
            lastActiveAt = commandAt;
            await this.lifecycle.note(row, { lastActiveAt });
          }
        }
        // The owner on a preview counts from their last byte, never a time past now; the TTL above still caps the run.
        const ownerIngressAt = typeof status === 'string' ? null : status.ownerIngressAt;
        if (ownerIngressAt && ownerIngressAt > lastActiveAt) {
          lastActiveAt = ownerIngressAt > now ? now : ownerIngressAt;
          await this.lifecycle.note(row, { lastActiveAt });
        }
        if (active) {
          lastActiveAt = now;
          await this.lifecycle.note(row, { lastActiveAt: now });
        } else if (now.getTime() - lastActiveAt.getTime() >= SANDBOX_IDLE_MS) {
          await this.stop(row, 'IDLE', report);
          continue;
        }
        if (typeof status !== 'string' && row.kind === 'LINUX' && row.state === 'RUNNING') await this.lifecycle.previews.reconcile(row.id, status.ingressPorts);
        await this.warn(row, lastActiveAt, now);
      } catch (error) {
        this.log.error(`sandbox ${row.id}: the sweep failed on it and tries again next minute: ${(error as Error).message}`);
      }
    }
  }

  /**
   * The mounts of sandboxes still running whose mounting session has ended, or is deleted (plan §6.6.4): unmounted in
   * the sandbox, and the row ended EXITED, as an unmount ends it. One `ctl unmount` could not end stays for the next
   * sweep; the settle pass ends it LOST once its daemon is gone (sandbox-exec.ts). A landing SHELL step's mount has no
   * session by design (agent-first-landing.md §6.4.1): its runner holds it for the step and the step's sandbox is
   * deleted after it, so it is not a deleted session's and is left alone. So is the mount of a listed preview whose
   * session ended without being ended (a failed run; preview-mounts.ts): sessionStopsSandbox decides there, as it does
   * for the sandbox itself.
   */
  private async endedSessionMounts(report: SandboxSweepReport): Promise<void> {
    const rows = await this.prisma.managedSandboxExec.findMany({
      where: { state: 'RUNNING', mountMode: { not: null }, sandbox: { deploymentId: this.deploymentId, state: { in: [...RUNNING_STATES] }, podName: { not: null } } },
      select: {
        id: true, sandboxId: true, commandId: true, sessionId: true, mountMode: true,
        session: { select: { ...TURN_STATE_SELECT, endReason: true, completedAt: true, archivedAt: true, deletedAt: true } },
        sandbox: { select: { podName: true, purpose: true, createdBySessionId: true } },
      },
    });
    for (const row of rows) {
      if (row.commandId === null || (row.session !== null && !sessionHasEnded(row.session))) continue;
      if (row.sessionId === null && isLandingShellStepSandbox(row.sandbox)) continue;
      try {
        const mount = { sandboxId: row.sandboxId, mountId: row.commandId, sessionId: row.sessionId, mode: row.mountMode };
        if (await staysForPreview(this.prisma, this.lifecycle.previewMounts, mount, this.now())) continue;
        if (!(await ctlUnmount(this.kube, row.sandbox.podName!, row.commandId))) {
          this.log.warn(`sandbox ${row.sandboxId}: mount ${row.commandId} of an ended session could not be unmounted; tried again next minute`);
          continue;
        }
        if (await endMount(this.prisma, row.id, 'EXITED', null, this.now())) {
          report.unmounted.push({ sandboxId: row.sandboxId, mountId: row.commandId });
          this.log.log(`sandbox ${row.sandboxId}: mount ${row.commandId} unmounted, its session has ended`);
        }
      } catch (error) {
        this.log.error(`sandbox ${row.sandboxId}: the sweep failed on mount ${row.commandId} and tries again next minute: ${(error as Error).message}`);
      }
    }
  }

  /**
   * A probe target reached at a re-probe (T4): the sandbox stops, its volume kept, the row records the breach, and no
   * create or wake is accepted until the canary passes again. The operator reads it in the log.
   */
  private async breach(row: ManagedSandbox, targets: string[], report: SandboxSweepReport): Promise<void> {
    const now = this.now();
    await this.lifecycle.note(row, { networkBreachAt: now, failure: `Its supervisor reached ${targets.join(', ')} at a re-probe; the sandbox network must block these addresses.` });
    if (row.kind === 'ANDROID') this.readiness?.androidBreached(row.id, targets);
    else if (row.kind === 'WINDOWS') this.readiness?.windowsBreached(row.windowsProfile, row.id, targets);
    else if (row.kind === 'MACOS') this.readiness?.macos.breached(row.macHost, row.id);
    else this.readiness?.breached(row.id, targets);
    this.log.error(
      `NETWORK_UNCONFINED: sandbox ${row.id} (account ${row.accountId}) reached ${targets.join(', ')} at its supervisor's re-probe. `
      + 'It is stopped. Its readiness canary must pass before new starts. '
      + "Check the namespace's NetworkPolicy and the cluster's policy controller.",
    );
    await this.stop(row, 'NETWORK_UNCONFINED', report);
  }

  private async stop(row: Pick<ManagedSandbox, 'id' | 'accountId'>, reason: ManagedSandboxStopReason, report: SandboxSweepReport): Promise<void> {
    if (reason === 'ACCOUNT_DISABLED') {
      await this.prisma.managedSandboxRoute.updateMany({
        where: { sandbox: { accountId: row.accountId }, revokedAt: null },
        data: { revokedAt: this.now(), pendingPublicApproval: false },
      });
    }
    const after = await this.lifecycle.stop(row.accountId, row.id, reason);
    if (after.stopReason === reason || after.state === 'FAILED') {
      report.stopped.push({ id: row.id, reason });
      this.log.log(after.state === 'CANCELLED' ? `sandbox ${row.id} was cancelled (${reason})` : `sandbox ${row.id} is stopping (${reason})`);
    }
    if (after.stopReason !== reason || !UNREQUESTED_STOPS.includes(reason)) return;
    try {
      if (await wokenByOwner(this.prisma, after)) return;
    } catch (error) {
      this.notTold(after.id, 'STOPPED', error);
      return;
    }
    await this.tellEvent(after, 'STOPPED');
  }

  /** §6: five minutes before a TTL or an idle stop, the session it runs for is told, once for each stop time. */
  private async warn(row: ManagedSandbox, lastActiveAt: Date, now: Date): Promise<void> {
    if (!row.runsForSessionId || await wokenByOwner(this.prisma, row)) return;
    const ephemeral = isEphemeralSandbox(row.kind);
    const retention = row.kind === 'ANDROID' ? 'The device is discarded on stop.' : ephemeral ? 'The machine is discarded on stop.' : 'Its files are kept.';
    const idleStop = new Date(lastActiveAt.getTime() + SANDBOX_IDLE_MS);
    const ttlStop = row.stopsAt;
    // The sooner of the two is the stop that will happen.
    if (ttlStop && ttlStop <= idleStop && ttlStop.getTime() - now.getTime() <= SANDBOX_NOTICE_BEFORE_MS) {
      const cap = new Date(row.runStartedAt!.getTime() + SANDBOX_TTL_MAX_MINUTES * 60_000);
      const extend = ttlStop < cap
        ? `Call sandbox_extend to give it more time, up to ${cap.toISOString()} (8 hours from this run's start).`
        : row.kind === 'ANDROID' ? 'Create a new device for another run.' : ephemeral ? 'Create a new sandbox for another run.' : 'It has had the 8 hours one run may have; wake it again after it stops for a new run.';
      await this.tell(row, `ttl:${ttlStop.getTime()}`,
        `Sandbox ${uuidToBase62(row.id)} stops at ${ttlStop.toISOString()}, ${NOTICE_IN}, when its TTL runs out. ${retention} ${extend}`);
      return;
    }
    if (idleStop.getTime() - now.getTime() <= SANDBOX_NOTICE_BEFORE_MS) {
      await this.tell(row, `idle:${lastActiveAt.getTime()}`,
        `Sandbox ${uuidToBase62(row.id)} has been idle since ${lastActiveAt.toISOString()}: no command runs in it, no client is attached, and this session has no turn or job running. `
        + `It stops at ${idleStop.toISOString()}, ${NOTICE_IN}, unless something runs in it. ${ephemeral ? retention : 'Its files are kept, and sandbox_wake starts it again.'}`);
    }
  }

  /**
   * The lifecycle's events (§6, §16.5): RUNNING or FAILED after a create or a wake, a stop for memory, a sandbox that
   * joined the queue for room after its receipt said otherwise, and a wake that left the queue without running, told
   * to the session. Each is sent once; one that could not be sent is tried again by the next sweeps (`tellUntold`).
   */
  private async tellEvent(row: ManagedSandbox, event: SandboxEvent): Promise<void> {
    const before = this.lifecycle.untold.get(row.id);
    this.lifecycle.untold.delete(row.id);
    const again = before?.event === event;
    try {
      if (await this.sendEvent(row, event) && again) this.toldAtLast(row.id, event);
    } catch (error) {
      this.notTold(row.id, event, error, again ? before.since : undefined);
    }
  }

  private notTold(sandboxId: string, event: SandboxEvent, error: unknown, since = this.now()): void {
    this.lifecycle.untold.set(sandboxId, { event, since });
    this.log.warn(`sandbox ${sandboxId}: its session was not told (${event}), tried again next minute: ${(error as Error).message}`);
  }

  /** Ends the warnings that a notice was not told, under the same name: without it, a notice was dropped or is still tried. */
  private toldAtLast(sandboxId: string, what: string): void {
    this.log.log(`sandbox ${sandboxId}: its session was told (${what}) after an earlier try failed`);
  }

  /** The events whose notice failed, once more each, while they are still so: a sandbox that moved on is not told of. */
  private async tellUntold(): Promise<void> {
    for (const [id, { event, since }] of [...this.lifecycle.untold]) {
      if (this.now().getTime() - since.getTime() >= SANDBOX_UNTOLD_FOR_MS) {
        this.lifecycle.untold.delete(id);
        this.log.error(`sandbox ${id}: its session was not told (${event}) in an hour of tries, and is not told any more`);
        continue;
      }
      try {
        const row = await this.prisma.managedSandbox.findUnique({ where: { id } });
        if (row && stillSo(row, event) && !(await wokenByOwner(this.prisma, row))) await this.tellEvent(row, event);
        else this.lifecycle.untold.delete(id);
      } catch (error) {
        this.notTold(id, event, error, since);
      }
    }
  }

  /** Whether this call sent it: not when there is no one to tell, or it was told before. */
  private async sendEvent(row: ManagedSandbox, event: SandboxEvent): Promise<boolean> {
    if (!row.runsForSessionId) return false;
    if (event === 'RUNNING') {
      const seed = row.seedFailure ? ` Its checkout was not copied in: ${row.seedFailure}` : row.seedRequested ? ` Its checkout is in ${row.kind === 'MACOS' ? '/Users/orbit/work' : '/work'}.` : '';
      const waited = row.queuedMs > 0 ? ` It waited ${spokenWait(row.queuedMs)} for room.` : '';
      return this.send(row, `running:${row.runStartedAt?.getTime() ?? 0}`,
        `Sandbox ${uuidToBase62(row.id)} is running, ${runningImage(row.imageRef, row.imageDigest)}, until ${row.stopsAt?.toISOString() ?? 'its TTL'}.${seed}${waited}`);
    } else if (event === 'QUEUED') {
      if (row.state !== 'QUEUED') return false;
      const hold = saidHold(row);
      // With billing on, one that waited for room is told again when its account's allowance holds it after all, and by which.
      return this.send(row, `queued:${row.requestedAt.getTime()}${hold && billingEnabled() ? `:${hold}` : ''}`, hold
        ? heldMessage(uuidToBase62(row.id), hold, await planEndedFor(this.prisma, row.accountId, hold)) : queuedNotice(uuidToBase62(row.id), await this.lifecycle.queuePosition(row)));
    } else if (event === 'FAILED') {
      return this.send(row, `failed:${row.stoppedAt?.getTime() ?? row.createdAt.getTime()}`, `Sandbox ${uuidToBase62(row.id)} failed: ${row.failure ?? 'no reason was recorded.'}`);
    } else if (event === 'NO_CAPACITY') {
      // A wake that left the queue without running, because it cannot fit: its `failure` says so (§16.4). Since S35
      // nothing ends one for its wait, so the notices of a request that reached the limit are gone (§16.5).
      const why = row.failure ?? 'Orbit Cloud has no room for it, and nothing was stopped to make room. It is still stopped with its files kept.';
      return this.send(row, `no-capacity:${row.stoppedAt?.getTime() ?? 0}`, `Sandbox ${uuidToBase62(row.id)} was not woken: ${why}`);
    } else if (event === 'STOPPED') {
      return this.send(row, `stopped:${row.runStartedAt?.getTime() ?? 0}`, stoppedNotice(row, await planEndedFor(this.prisma, row.accountId, row.stopReason, row.stoppedAt ?? this.now())));
    } else if (isEphemeralSandbox(row.kind)) {
      return this.send(row, `oom:${row.runStartedAt?.getTime() ?? 0}`, `${row.kind === 'ANDROID' ? 'Android' : row.kind === 'MACOS' ? 'macOS' : 'Windows'} sandbox ${uuidToBase62(row.id)} ran out of memory and was discarded.`);
    } else {
      return this.send(row, `oom:${row.runStartedAt?.getTime() ?? 0}`,
        `Sandbox ${uuidToBase62(row.id)} ran out of memory at ${gib(row.memoryMiB)} and stopped; its files are kept. `
        + `Wake it with more cpu (sandbox_wake cpu): memory follows CPU at ${sandboxSizes(this.lifecycle.sandbox).memoryGiBPerCore} GiB per core.`);
    }
  }

  private async send(row: Pick<ManagedSandbox, 'id' | 'accountId' | 'runsForSessionId'>, what: string, text: string): Promise<boolean> {
    const key = `sandbox:${row.id}:${what}`;
    if (!this.notifier || !row.runsForSessionId || this.told.has(key)) return false;
    const words = this.unsent.get(key) ?? text;
    this.unsent.set(key, words);
    await this.notifier.tell(row.accountId, row.runsForSessionId, key, words);
    this.unsent.delete(key);
    this.told.add(key);
    return true;
  }

  /** A stop's notice, which the next sweep works out and sends again while the stop is still ahead. */
  private async tell(row: Pick<ManagedSandbox, 'id' | 'accountId' | 'runsForSessionId'>, what: string, text: string): Promise<void> {
    const again = this.unsent.has(`sandbox:${row.id}:${what}`);
    try {
      if (await this.send(row, what, text) && again) this.toldAtLast(row.id, what);
    } catch (error) {
      this.log.warn(`sandbox ${row.id}: its session was not told (${what}), tried again next minute: ${(error as Error).message}`);
    }
  }

  /**
   * The Pods and PVCs of this deployment no row knows (§6). Pods are listed before the rows are read, so one a wake
   * creates in between is found known; a Pod is deleted only after 10 minutes of being unknown at every sweep.
   */
  private async orphans(report: SandboxSweepReport): Promise<void> {
    const selector = `${SANDBOX_DEPLOYMENT_LABEL}=${this.deploymentId}`;
    const pods = await this.kube.pods.list({ labelSelector: selector });
    const claims = await this.kube.persistentVolumeClaims.list({ labelSelector: selector });
    const rows = await this.prisma.managedSandbox.findMany({
      where: { deploymentId: this.deploymentId, OR: [{ state: { not: 'PURGED' } }, { reservedDiskGiB: { gt: 0 } }, { podName: { not: null } }] },
      select: { id: true, state: true, pvcName: true, reservedDiskGiB: true, macHost: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const now = this.now();
    await this.orphanMachines(report, byId, now);

    const seen = new Set<string>();
    for (const pod of pods) {
      const uid = pod.metadata.uid ?? pod.metadata.name;
      if (this.known(pod, byId)) continue;
      seen.add(uid);
      const since = this.unknownPods.get(uid) ?? now;
      this.unknownPods.set(uid, since);
      if (pod.metadata.deletionTimestamp || now.getTime() - since.getTime() < SANDBOX_ORPHAN_POD_GRACE_MS) continue;
      try {
        await this.kube.pods.delete(pod.metadata.name, { uid: pod.metadata.uid, gracePeriodSeconds: SANDBOX_TERMINATION_GRACE_SECONDS });
        report.orphanPodsDeleted.push(pod.metadata.name);
        this.log.warn(`sandbox sweep: deleted Pod ${pod.metadata.name}, which no sandbox of this deployment expects (${describe(pod.metadata, now)}), after ${SANDBOX_ORPHAN_POD_GRACE_MS / 60_000} minutes`);
      } catch (error) {
        if (!(error instanceof KubeApiError && (error.status === 404 || error.status === 409))) throw error;
      }
    }
    for (const uid of this.unknownPods.keys()) if (!seen.has(uid)) this.unknownPods.delete(uid);

    const held = new Set(rows.filter((r) => r.reservedDiskGiB > 0).map((r) => r.pvcName));
    for (const claim of claims) {
      const uid = claim.metadata.uid ?? claim.metadata.name;
      if (held.has(claim.metadata.name) || claim.metadata.deletionTimestamp) continue;
      report.orphanPvcsReported.push(claim.metadata.name);
      if (this.reportedPvcs.has(uid)) continue;
      this.reportedPvcs.add(uid);
      this.log.warn(
        `sandbox sweep: PVC ${claim.metadata.name} carries this deployment's label but no sandbox holds it (${describe(claim.metadata, now)}). `
        + "It is left in place: it may be a sandbox's kept data after a database restore. Deleting it is an operator's act.",
      );
    }
  }

  /**
   * The machines on the Macs that no row expects there (docs/macos-sandbox-plan.md §4), as orphan Pods are: one whose
   * Mac was out of reach when its sandbox stopped, or the canary of an apiserver that was killed. A Mac that does not
   * answer is looked at again next minute, and nothing else waits for it.
   */
  private async orphanMachines(report: SandboxSweepReport, rows: Map<string, { macHost: string | null }>, now: Date): Promise<void> {
    await Promise.all(this.lifecycle.macs.names.map(async (host) => {
      try {
        const channel = this.lifecycle.macs.channel(host);
        const seen = new Set<string>();
        for (const machine of await channel.machines()) {
          const sandboxId = sandboxOfMacMachine(machine.name);
          if (sandboxId === null || rows.get(sandboxId)?.macHost === host || this.readiness?.macos.ownsCanary(host, machine.name)) continue;
          const key = `${host}/${machine.name}/${machine.startedAt}`;
          seen.add(key);
          const since = this.unknownMachines.get(key) ?? now;
          this.unknownMachines.set(key, since);
          if (now.getTime() - since.getTime() < SANDBOX_ORPHAN_POD_GRACE_MS) continue;
          await channel.delete(sandboxId, ORPHAN_MACHINE_DELETE_MS);
          report.orphanPodsDeleted.push(machine.name);
          this.log.warn(`sandbox sweep: deleted machine ${machine.name} on the Mac ${host}, which no sandbox of this deployment expects, after ${SANDBOX_ORPHAN_POD_GRACE_MS / 60_000} minutes`);
        }
        for (const key of this.unknownMachines.keys()) if (key.startsWith(`${host}/`) && !seen.has(key)) this.unknownMachines.delete(key);
      } catch (error) {
        this.log.warn(`sandbox sweep: the machines on the Mac ${host} could not be checked: ${(error as Error).message}`);
      }
    }));
  }

  /** Whether a row of this deployment expects this Pod now, or it is the canary this process runs. */
  private known(pod: Pod, rows: Map<string, { state: ManagedSandbox['state'] }>): boolean {
    const named = sandboxPodOfName(pod.metadata.name);
    if (this.readiness?.ownsCanary(pod.metadata.name)) return true;
    if (!named) return false;
    if (named.kind === 'canary') return false;
    const row = rows.get(named.id);
    // A stopped sandbox has no Pod; a cancelled, failed or purged one's Pods are the worker's to delete (settle).
    return row !== undefined && row.state !== 'STOPPED';
  }
}

/**
 * What a session is told when its sandbox stopped for a reason no one asked for (UNREQUESTED_STOPS): the sandbox, the
 * reason code, the failure sentence recorded on its row, and what to do next.
 */
export function stoppedNotice(row: Pick<ManagedSandbox, 'id' | 'kind' | 'stopReason' | 'failure'>, planEnded = false): string {
  const ephemeral = isEphemeralSandbox(row.kind);
  const name = `${row.kind === 'ANDROID' ? 'Android sandbox' : row.kind === 'WINDOWS' ? 'Windows sandbox' : row.kind === 'MACOS' ? 'macOS sandbox' : 'Sandbox'} ${uuidToBase62(row.id)}`;
  const why = row.failure ? ` ${row.failure.trim().replace(/([^.!?])$/, '$1.')}` : '';
  const kept = ephemeral ? 'It was discarded with everything on it.' : 'Its files are kept.';
  if (row.stopReason === 'PLAN_LIMIT') {
    const next = ephemeral
      ? `${kept} Create a new one once more core-hours or balance are available; it starts from a clean image.`
      : `${kept} Once more core-hours or balance are available, sandbox_wake starts it again.`;
    return `${name} stopped (PLAN_LIMIT).${why} ${next}`;
  }
  if (row.stopReason === 'PLAN_NOT_STARTED') {
    const starts = planEnded ? 'a new plan starts' : "the team's plan starts";
    const next = ephemeral
      ? `${kept} Create a new one once ${starts}; it starts from a clean image.`
      : `${kept} Once ${starts}, sandbox_wake starts it again.`;
    return `${name} stopped (PLAN_NOT_STARTED).${why} ${next}`;
  }
  let next: string;
  if (row.stopReason === 'NETWORK_UNCONFINED') {
    next = `${kept} Orbit stopped it because its network was not confined, and refuses new sandboxes and wakes until its network check passes again; try again later.`;
  } else if (row.stopReason === 'SWITCHED_OFF') {
    next = `${kept} Sandboxes were switched off on this Orbit server; none can start until they are switched on again.`;
  } else if (row.failure?.includes('DISK_FULL')) {
    const scratch = row.kind === 'WINDOWS' ? `its ${WINDOWS_SCRATCH_SIZE_LIMIT.replace('Gi', ' GiB')} scratch volume` : 'its disk';
    next = `${kept} It stopped because it filled ${scratch}. A fresh sandbox starts with that volume empty: create one, and keep what a run writes well under that size.`;
  } else {
    next = ephemeral ? `${kept} Create a new one to continue; it starts from a clean image.` : `${kept} sandbox_wake starts it again.`;
  }
  return `${name} stopped unexpectedly (${row.stopReason ?? 'LOST'}).${why} ${next}`;
}

/**
 * The image a running notice names: its reference, and the digest it resolved to when the reference does not
 * already pin it. A reference by tag needs the digest to say which build ran; one by digest says it once.
 */
export function runningImage(imageRef: string, imageDigest: string | null): string {
  if (!imageDigest || imageRef.endsWith(`@${imageDigest}`)) return imageRef;
  return `${imageRef} (${imageDigest})`;
}

/** Whether what an event said of a sandbox still holds. */
function stillSo(row: Pick<ManagedSandbox, 'state' | 'stopReason'>, event: SandboxEvent): boolean {
  if (event === 'STOPPED') return row.stopReason !== null && UNREQUESTED_STOPS.includes(row.stopReason);
  if (event === 'OUT_OF_MEMORY' || event === 'NO_CAPACITY') return row.stopReason === event;
  return row.state === event;
}

function gib(mib: number): string {
  return Number.isInteger(mib / 1024) ? `${mib / 1024} GiB` : `${mib} MiB`;
}

function describe(meta: KubeObjectMeta, now: Date): string {
  const labels = Object.entries(meta.labels ?? {}).map(([k, v]) => `${k}=${v}`).join(', ');
  const created = meta.creationTimestamp ? Date.parse(meta.creationTimestamp) : NaN;
  const age = Number.isNaN(created) ? 'age unknown' : `${Math.max(0, Math.round((now.getTime() - created) / 60_000))} minutes old`;
  return `labels ${labels || 'none'}; ${age}`;
}
