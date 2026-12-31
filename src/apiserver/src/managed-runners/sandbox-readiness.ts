import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';

import { buildAndroidCanaryPod } from './managed-sandbox-pods';
import { androidProfiles, type AndroidProfileName } from './android-sandbox-profile';
import { KubeApiError, type Pod, type SandboxKubeClient } from './kube-client';
import { MacHosts } from './mac-sandbox-hosts';
import { MacReadiness } from './mac-sandbox-readiness';
import type { ManagedRunnerSandboxProfile } from './managed-runner-profile';
import { buildSandboxCanaryPod, SANDBOX_CANARY_DEADLINE_SECONDS } from './managed-sandbox-pods';
import { kvmCanaryGivesWay, kvmSlotFree, quotaRefused, sandboxQueueWakeAfterPodRelease, schedulerMessage, unschedulableAt } from './sandbox-queue';
import { windowsProfiles, WINDOWS_DEFAULT_PROFILE, type WindowsConfig, type WindowsProfileName } from './windows-sandbox-profile';

/**
 * Runtime readiness (docs/sandbox-design.md §3): a live fact of this apiserver, checked by behaviour and not only by
 * the objects being there. While any check fails, sandbox_create and sandbox_wake are refused with its code; the
 * switch itself is unchanged.
 *
 *   SANDBOX_RUNTIME_MISSING   the profile's RuntimeClass is not in the cluster (read every minute)
 *   SANDBOX_STORAGE_MISSING   the sandbox StorageClass is not in the cluster (read every minute)
 *   SANDBOX_NETWORK_UNPROVEN  the canary Pod has not passed since this apiserver started, its last run failed, or a
 *                             running sandbox's supervisor found a probe target reachable after its last pass
 *
 * The canary runs at the first sweep after a start, every 10 minutes, and at the next sweep after a breach. It is a
 * Pod of its own fixed shape in the sandbox namespace (managed-sandbox-pods.ts, `buildSandboxCanaryPod`), under the
 * same RuntimeClass and NetworkPolicy as every sandbox, running the supervisor's `canary` (src/sandbox-init/canary.go):
 * refused at every probe target and at the cluster's DNS, reaching the public resolvers and a public address. It ends
 * Succeeded or Failed, with what failed in its termination message; the Pod is deleted either way.
 *
 * A breach is read from the database as well as from memory: a sandbox of this deployment whose `networkBreachAt` is
 * later than this process's last pass refuses here too, so a breach one apiserver found holds on every apiserver of
 * the deployment until each one's own canary passes after it.
 *
 * The canary Pod counts in the namespace's ResourceQuota like any Pod, so a full pool refuses it (§16.6), and a full
 * node leaves it unschedulable, which after 30 seconds is the same (§16.11). That is
 * "waiting for room", not a failure: nothing was tested, so nothing was disproved. It stays due and logs nothing a
 * failure logs. While it waits, creates and wakes are queued at the call (`waitingForRoom`), and a queue pass runs the
 * Linux canary before it tries any queued sandbox (sandbox-lifecycle.ts). SANDBOX_NETWORK_UNPROVEN keeps what it means: a
 * canary that ran and failed, a breach, or an apiserver whose first canary has not been asked for yet. Those refuse.
 *
 * Android and Windows (docs/windows-sandbox-design.md §5) keep readiness of their own, per profile: their KVM Node,
 * their canary and their breaches. Neither the Linux checks nor the other KVM kind authorize or refuse them, and
 * their canaries run one at a time, so that two never hold the KVM slots and the CPU quota at once. macOS has its own
 * too, per Mac (mac-sandbox-readiness.ts).
 *
 * Each takes the room of a whole sandbox, and proves only its own profile. So, unlike the Linux canary, it goes first
 * only ahead of its own profile's queued sandboxes (§16.6): asked for while another sandbox is on its way, or is queued
 * and has not been tried against the room there is now, it gives way. That is waiting for room too, and it is asked
 * for again by the next sweep, and after each queue pass (`afterQueuePass`).
 */

export const SANDBOX_RUNTIME_MISSING = 'SANDBOX_RUNTIME_MISSING';
export const SANDBOX_STORAGE_MISSING = 'SANDBOX_STORAGE_MISSING';
export const SANDBOX_NETWORK_UNPROVEN = 'SANDBOX_NETWORK_UNPROVEN';

/** How often the canary runs while nothing calls for it sooner. */
export const SANDBOX_CANARY_EVERY_MS = 10 * 60_000;
/** A queue pass runs a canary that is due for a failure or a breach no sooner than this after the last one began: the sweep's own pace. */
const CANARY_RETRY_MS = 60_000;
/** How often the canary Pod is read while it runs. */
const CANARY_POLL_MS = 2_000;
/** How long the manager waits for a canary to end: its own deadline, and the kubelet's time to report it. */
const CANARY_WAIT_MS = (SANDBOX_CANARY_DEADLINE_SECONDS + 60) * 1000;

export interface SandboxRefusal {
  code: typeof SANDBOX_RUNTIME_MISSING | typeof SANDBOX_STORAGE_MISSING | typeof SANDBOX_NETWORK_UNPROVEN;
  message: string;
}

type Check = { ok: true } | { ok: false; why: string };

export type AndroidRefusal = { code: 'ANDROID_SANDBOX_DISABLED' | 'ANDROID_PROFILE_INVALID' | 'ANDROID_PROFILE_UNKNOWN'
  | 'ANDROID_KVM_UNAVAILABLE' | 'ANDROID_READINESS_UNPROVEN'; message: string };
export type WindowsRefusal = { code: 'WINDOWS_SANDBOX_DISABLED' | 'WINDOWS_PROFILE_INVALID' | 'WINDOWS_PROFILE_UNKNOWN'
  | 'WINDOWS_KVM_UNAVAILABLE' | 'WINDOWS_READINESS_UNPROVEN'; message: string };

/** The Pod of one Windows profile's canary: the Windows Pod builder's (W5). */
export type WindowsCanaryPodBuilder = (id: string, deploymentId: string, sandbox: ManagedRunnerSandboxProfile, config: WindowsConfig, profile: WindowsProfileName) => Pod;

type ReadinessOptions = {
  now?: () => Date; log?: Pick<Logger, 'log' | 'warn' | 'error'>; sleep?: (ms: number) => Promise<void>;
  /** Absent: this server builds no Windows canary, and Windows stays unproven. */
  windowsCanaryPod?: WindowsCanaryPodBuilder;
  /** The Macs of `sandbox.macos`; absent, made from the profile. */
  macs?: MacHosts;
};

/** One KVM profile's canary: an Android or a Windows image, proven and breached on its own. */
interface KvmProbe {
  kind: 'ANDROID' | 'WINDOWS';
  name: AndroidProfileName | WindowsProfileName;
  /** How the log names it: "api36-phone Android canary". */
  subject: string;
  code: 'ANDROID_READINESS_UNPROVEN' | 'WINDOWS_READINESS_UNPROVEN';
  intervalSeconds: number;
  deadlineSeconds: number;
  pod: () => Pod;
  /** Runs the canary after any other KVM canary this process runs. */
  serially: (run: () => Promise<void>) => Promise<void>;
  /** Whether another sandbox goes before it now (§16.6). */
  givesWay: () => Promise<boolean>;
  /** Whether the KVM Node has a slot for its Pod now (§16.11). */
  slotFree: () => Promise<boolean>;
}

/** One KVM profile, as a queued sandbox names it. */
export type KvmProfile = { kind: 'ANDROID'; profile: AndroidProfileName } | { kind: 'WINDOWS'; profile: WindowsProfileName };

/** The proof, retry and capacity state of a single canary image. */
class SandboxCanary {
  private network: Check = { ok: false, why: 'the canary has not run since this server started' };
  private canaryPassedAt: Date | null = null;
  private canaryStartedAt: Date | null = null;
  private breachSeenAt: Date | null = null;
  private canaryDue = true;
  /** The quota refused the canary's Pod, or a first KVM canary gave way, and none has been given one since: there is no room (§16.6). */
  private waiting = false;
  /** No canary has ended and no breach was seen since this process started: nothing says the network is unconfined. */
  protected untested = true;
  private running?: Promise<void>;
  /** The canary Pod this process is running now: not an orphan to the sweep. */
  currentCanaryPod: string | null = null;
  /** This process is stopping: no canary starts, and one that runs ends now. */
  private stopping = false;
  private endPoll!: () => void;
  private readonly stopAsked = new Promise<void>((resolve) => { this.endPoll = resolve; });
  private readonly now: () => Date;
  private readonly log: Pick<Logger, 'log' | 'warn' | 'error'>;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly prisma: PrismaClient,
    protected readonly kube: SandboxKubeClient,
    protected readonly sandbox: ManagedRunnerSandboxProfile,
    private readonly deploymentId: string,
    options: ReadinessOptions = {},
    private readonly kvmProbe?: KvmProbe,
  ) {
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? new Logger('Sandboxes');
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()));
  }

  async networkRefusal(): Promise<SandboxRefusal | null> {
    if (!this.network.ok) {
      // A first canary the quota refused has tested nothing: with no room, no sandbox starts either, so requests are
      // queued, not refused (§16.6).
      if (this.untested && !this.waiting) {
        return {
          code: SANDBOX_NETWORK_UNPROVEN,
          message: 'Orbit has just restarted and is checking that sandboxes are safely cut off from private networks. No sandbox can start until that check passes, usually within a minute. Try again shortly.',
        };
      }
      if (!this.untested) {
        return { code: SANDBOX_NETWORK_UNPROVEN, message: `Sandboxes cannot start now: their network is not proven confined (${this.network.why}).` };
      }
      if (!this.kvmProbe) return null;
    }
    const probe = this.kvmProbe;
    const breach = await this.prisma.managedSandbox.findFirst({
      where: {
        deploymentId: this.deploymentId, kind: probe?.kind ?? 'LINUX', ...(probe?.kind === 'WINDOWS' && { windowsProfile: probe.name }),
        networkBreachAt: this.canaryPassedAt ? { gt: this.canaryPassedAt } : { not: null },
      },
      orderBy: { networkBreachAt: 'desc' },
      select: { id: true, networkBreachAt: true },
    });
    if (breach) {
      this.canaryDue = true;
      return {
        code: SANDBOX_NETWORK_UNPROVEN,
        message: `Sandboxes cannot start now: sandbox ${breach.id} reached a blocked address at ${breach.networkBreachAt!.toISOString()}, and the network check has not passed since.`,
      };
    }
    return null;
  }

  /** Whether the canary is waiting for room: the quota refused its Pod, so there is room for no sandbox either (§16.6). */
  waitingForRoom(): boolean {
    return this.waiting;
  }

  /**
   * A running sandbox found a probe target reachable: the network is unproven from now until a canary passes again,
   * and the next sweep runs one.
   */
  breached(sandboxId: string, targets: string[]): void {
    this.network = { ok: false, why: `sandbox ${sandboxId}'s supervisor reached ${targets.join(', ')} at its re-probe` };
    this.breachSeenAt = this.now();
    this.canaryDue = true;
    this.untested = false;
  }

  /** Whether a canary is due: at start, after a breach or a failed run, and 10 minutes after the last one began. */
  canaryIsDue(): boolean {
    if (this.running) return false;
    if (this.canaryDue || !this.canaryStartedAt) return true;
    return this.now().getTime() - this.canaryStartedAt.getTime() >= (this.kvmProbe ? this.kvmProbe.intervalSeconds * 1000 : SANDBOX_CANARY_EVERY_MS);
  }

  /**
   * Whether a queue pass runs a canary before it tries the queue (§16.6): one is due, and it is waiting for room, has
   * never begun, or the last one began a minute ago or more, so a canary that keeps failing is run at the sweep's pace
   * and not at every pass.
   */
  canaryIsDueForQueue(): boolean {
    if (!this.canaryIsDue()) return false;
    return this.waiting || !this.canaryStartedAt || this.now().getTime() - this.canaryStartedAt.getTime() >= CANARY_RETRY_MS;
  }

  /** Start a canary unless one runs; the promise ends with it. Never rejects: a failure is the network unproven. */
  startCanary(): Promise<void> {
    this.running ??= (this.kvmProbe ? this.kvmProbe.serially(() => this.canary()) : this.canary()).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** The canary this process runs now, if one does. */
  canaryRun(): Promise<void> | undefined {
    return this.running;
  }

  /**
   * This process is stopping: start no further canary, and delete the Pod of the one that runs. No other process would
   * before the orphan grace (sandbox-sweep.ts), and until then a Pending one holds quota and a KVM slot.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.endPoll();
    await this.running;
  }

  /** The canary has no room: it waits, which is no failure, and what the network was found to be stands (§16.6). */
  private waitForRoom(): void {
    if (!this.waiting) {
      const subject = this.kvmProbe ? this.kvmProbe.subject : 'Linux canary';
      this.log.log(`sandbox readiness: the ${subject} is waiting for room in the namespace`);
    }
    this.waiting = true;
  }

  private async canary(): Promise<void> {
    if (await this.kvmProbe?.givesWay()) {
      // Nothing was asked for, so it stays due as it was. A profile not tested yet queues its creates, as when the
      // quota refuses its first canary; one already proven goes on accepting them.
      if (this.untested) this.waitForRoom();
      return;
    }
    if (this.kvmProbe && !(await this.kvmProbe.slotFree())) {
      // As when the scheduler has no room for its Pod, without the Pending Pod, which would hold quota meanwhile.
      this.waitForRoom();
      this.canaryDue = true;
      return;
    }
    if (this.stopping) return;
    const startedAt = this.now();
    this.canaryStartedAt = startedAt;
    this.canaryDue = false;
    let pod: Pod;
    try {
      pod = this.kvmProbe ? this.kvmProbe.pod() : buildSandboxCanaryPod(randomUUID(), this.deploymentId, this.sandbox);
    } catch (error) {
      // Nothing ran, and the canary stays due; a sweep's `void refresh…()` must never see it reject.
      const built: Check = { ok: false, why: `the canary Pod could not be built: ${(error as Error).message}` };
      this.say(this.network, built, this.kvmProbe?.subject ?? 'the sandbox network', this.kvmProbe?.code ?? SANDBOX_NETWORK_UNPROVEN);
      this.network = built;
      this.untested = false;
      this.canaryDue = true;
      return;
    }
    const name = pod.metadata.name;
    let outcome: Check;
    let noRoom = false;
    let created = false;
    try {
      this.currentCanaryPod = name;
      await this.kube.pods.create(pod);
      created = true;
      const ended = await this.awaitCanary(name);
      if (ended === 'stopped') {
        this.canaryDue = true;
        return;
      }
      noRoom = ended === 'no-room';
      outcome = ended === 'no-room' ? { ok: false, why: 'the scheduler had no room for the canary Pod' } : ended;
    } catch (error) {
      noRoom = quotaRefused(error);
      const refused = error instanceof KubeApiError ? ` (HTTP ${error.status})` : '';
      outcome = { ok: false, why: `the canary Pod could not be run${refused}: ${(error as Error).message}` };
    } finally {
      try {
        await this.kube.pods.delete(name, { gracePeriodSeconds: 0 });
      } catch (error) {
        if (!(error instanceof KubeApiError && error.status === 404)) {
          this.log.warn(`sandbox canary ${name} could not be deleted; the sweep deletes it after its grace: ${(error as Error).message}`);
        }
      }
      this.currentCanaryPod = null;
      if (created && !noRoom && this.prisma.managedSandboxQueue) {
        try {
          await sandboxQueueWakeAfterPodRelease(this.prisma, this.deploymentId, this.now());
        } catch (error) {
          this.log.warn(`sandbox canary ${name} could not wake the queue after releasing its Pod: ${(error as Error).message}`);
        }
      }
    }
    if (noRoom) {
      this.waitForRoom();
      this.canaryDue = true;
      return;
    }
    this.waiting = false;
    this.untested = false;
    // A breach found while this canary ran stands: the canary began before it, so the next one has to pass.
    if (outcome.ok && this.breachSeenAt && this.breachSeenAt >= startedAt) {
      this.canaryDue = true;
      return;
    }
    this.say(this.network, outcome, this.kvmProbe?.subject ?? 'the sandbox network', this.kvmProbe?.code ?? SANDBOX_NETWORK_UNPROVEN);
    this.network = outcome;
    if (outcome.ok) this.canaryPassedAt = startedAt;
    else this.canaryDue = true;
  }

  /**
   * The canary Pod's end: Succeeded is a pass, Failed what its termination message says, nothing by the deadline a
   * failure. One the scheduler has reported Unschedulable for 30 seconds (§16.11) is waiting for room, as one the
   * quota refuses is (§16.6): `no-room`, and the scheduler's message goes to the operator's log.
   */
  private async awaitCanary(name: string): Promise<Check | 'no-room' | 'stopped'> {
    const waitMs = this.kvmProbe ? (this.kvmProbe.deadlineSeconds + 60) * 1000 : CANARY_WAIT_MS;
    const until = Date.now() + waitMs;
    for (;;) {
      if (this.stopping) return 'stopped';
      const pod = await this.kube.pods.get(name);
      if (!pod) return { ok: false, why: 'the canary Pod disappeared before it ended' };
      if (pod.status?.phase === 'Succeeded') return { ok: true };
      if (pod.status?.phase === 'Failed') return { ok: false, why: canaryFailure(pod) };
      if (unschedulableAt(pod, this.now())) {
        this.log.warn(`sandbox readiness: the scheduler could not place the canary Pod ${name} for 30 s: ${schedulerMessage(pod)}`);
        return 'no-room';
      }
      if (Date.now() >= until) return { ok: false, why: `the canary Pod did not end within ${waitMs / 1000} s (${pod.status?.phase ?? 'no phase'})` };
      await Promise.race([this.sleep(CANARY_POLL_MS), this.stopAsked]);
    }
  }

  /** One log line when a check changes: an operator reads why sandboxes stopped or started being accepted. */
  protected say(before: Check, after: Check, what: string, code: string): void {
    if (after.ok && !before.ok) this.log.log(`sandbox readiness: ${what} is ready`);
    if (!after.ok && (before.ok || before.why !== after.why)) this.log.warn(`sandbox readiness: ${code}: ${this.kvmProbe ? this.kvmProbe.name + ': ' : ''}${after.why}`);
  }
}

export class SandboxReadiness extends SandboxCanary {
  private readonly androidChecks = new Map<AndroidProfileName, SandboxCanary>();
  private kvm: Check = { ok: false, why: 'the selected Node has not been checked' };
  private androidSweep?: Promise<void>;
  private readonly windowsChecks = new Map<WindowsProfileName, SandboxCanary>();
  private windowsKvm: Check = { ok: false, why: 'the selected Node has not been checked' };
  private windowsSweep?: Promise<void>;
  private readonly windowsCanaryPod?: WindowsCanaryPodBuilder;
  /** macOS's own readiness, which shares nothing with the rest. */
  readonly macos: MacReadiness;
  /** The KVM canary this process runs, or the last one: the next waits for it. */
  private kvmCanary: Promise<void> = Promise.resolve();
  private runtime: Check = { ok: false, why: 'it has not been checked since this server started' };
  private storage: Check = { ok: false, why: 'it has not been checked since this server started' };

  constructor(prisma: PrismaClient, kube: SandboxKubeClient, sandbox: ManagedRunnerSandboxProfile, deploymentId: string, options: ReadinessOptions = {}) {
    super(prisma, kube, sandbox, deploymentId, options);
    this.macos = new MacReadiness(prisma, options.macs ?? new MacHosts(sandbox.macos), deploymentId, options);
    if (sandbox.android?.enabled === false && sandbox.android.error) {
      (options.log ?? new Logger('Sandboxes')).warn(sandbox.android.error);
    }
    const serially = (run: () => Promise<void>) => {
      const next = this.kvmCanary.then(run);
      this.kvmCanary = next.catch(() => undefined);
      return next;
    };
    const now = options.now ?? (() => new Date());
    const givesWay = (own: KvmProfile) => async () => {
      try {
        return await kvmCanaryGivesWay(prisma, deploymentId, own, now(), () => this.linuxHeld());
      } catch (error) {
        // The quota still decides, as it does for every Pod.
        (options.log ?? new Logger('Sandboxes')).warn(`sandbox readiness: the queue could not be read before the ${own.profile} canary: ${(error as Error).message}`);
        return false;
      }
    };
    const android = sandbox.android;
    if (android?.enabled) {
      for (const name of androidProfiles) {
        this.androidChecks.set(name, new SandboxCanary(prisma, kube, sandbox, deploymentId, options, {
          kind: 'ANDROID', name, subject: name + ' Android canary', code: 'ANDROID_READINESS_UNPROVEN',
          intervalSeconds: android.canary.intervalSeconds, deadlineSeconds: android.canary.deadlineSeconds,
          pod: () => buildAndroidCanaryPod(randomUUID(), deploymentId, sandbox, android, name), serially, givesWay: givesWay({ kind: 'ANDROID', profile: name }),
          slotFree: () => kvmSlotFree(kube, android, ''),
        }));
      }
    }
    const windows = sandbox.windows;
    if (windows?.enabled === false && windows.error) (options.log ?? new Logger('Sandboxes')).warn(windows.error);
    this.windowsCanaryPod = options.windowsCanaryPod;
    const build = options.windowsCanaryPod;
    if (windows?.enabled && build) {
      for (const name of windowsProfiles) {
        this.windowsChecks.set(name, new SandboxCanary(prisma, kube, sandbox, deploymentId, options, {
          kind: 'WINDOWS', name, subject: name + ' Windows canary', code: 'WINDOWS_READINESS_UNPROVEN',
          intervalSeconds: windows.canary.intervalSeconds, deadlineSeconds: windows.canary.deadlineSeconds,
          pod: () => build(randomUUID(), deploymentId, sandbox, windows, name), serially, givesWay: givesWay({ kind: 'WINDOWS', profile: name }),
          slotFree: () => kvmSlotFree(kube, windows, ''),
        }));
      }
    }
  }

  async androidRefusal(name = 'api36-phone'): Promise<AndroidRefusal | null> {
    const config = this.sandbox.android;
    if (!config?.enabled) {
      if (config?.error) return { code: 'ANDROID_PROFILE_INVALID', message: config.error };
      return { code: 'ANDROID_SANDBOX_DISABLED', message: 'Android sandboxes are disabled.' };
    }
    const check = this.androidChecks.get(name as AndroidProfileName);
    if (!check) return { code: 'ANDROID_PROFILE_UNKNOWN', message: 'Unknown Android profile: ' + name };
    if (!this.kvm.ok) return { code: 'ANDROID_KVM_UNAVAILABLE', message: this.kvm.why };
    const reason = await check.networkRefusal();
    return reason && { code: 'ANDROID_READINESS_UNPROVEN', message: name + ': ' + reason.message };
  }

  /** Whether this profile's canary is due or running: its queued devices wait for it, and the pass asks for it when it ends. */
  androidCanaryPending(name: AndroidProfileName): boolean {
    const check = this.androidChecks.get(name);
    return !!check && (check.canaryIsDueForQueue() || !!check.canaryRun());
  }

  androidWaitingForRoom(name: AndroidProfileName): boolean {
    return this.androidChecks.get(name)?.waitingForRoom() ?? false;
  }

  androidBreached(id: string, targets: string[]): void {
    for (const check of this.androidChecks.values()) check.breached(id, targets);
  }

  /**
   * Why a Windows create of this profile is refused now, or null (docs/windows-sandbox-design.md §5). Only the
   * Windows configuration, its KVM Node and this profile's canary and breaches decide it: never Linux or Android.
   */
  async windowsRefusal(name: string = WINDOWS_DEFAULT_PROFILE): Promise<WindowsRefusal | null> {
    if (!windowsProfiles.some(known => known === name)) return { code: 'WINDOWS_PROFILE_UNKNOWN', message: 'The Windows profile is win11-dev.' };
    const profile = name as WindowsProfileName;
    const config = this.sandbox.windows;
    if (!config?.enabled) {
      if (config?.error) return { code: 'WINDOWS_PROFILE_INVALID', message: `Windows sandboxes are misconfigured: ${config.error}.` };
      return { code: 'WINDOWS_SANDBOX_DISABLED', message: 'Windows sandboxes are turned off on this deployment.' };
    }
    if (!this.windowsKvm.ok) return { code: 'WINDOWS_KVM_UNAVAILABLE', message: `No KVM node is available for Windows sandboxes: ${this.windowsKvm.why}` };
    const check = this.windowsChecks.get(profile);
    if (!check) return { code: 'WINDOWS_READINESS_UNPROVEN', message: `Windows sandboxes are not proven safe right now: ${profile}: this server cannot run the Windows canary.` };
    const reason = await check.networkRefusal();
    return reason && { code: 'WINDOWS_READINESS_UNPROVEN', message: `Windows sandboxes are not proven safe right now: ${profile}: ${reason.message}` };
  }

  /** As `androidCanaryPending`, for a Windows profile. */
  windowsCanaryPending(name: WindowsProfileName): boolean {
    const check = this.windowsChecks.get(name);
    return !!check && (check.canaryIsDueForQueue() || !!check.canaryRun());
  }

  windowsWaitingForRoom(name: WindowsProfileName): boolean {
    return this.windowsChecks.get(name)?.waitingForRoom() ?? false;
  }

  /** A Windows machine reached a blocked address: its profile is unproven until its canary passes again. */
  windowsBreached(name: string | null, id: string, targets: string[]): void {
    const checks = name !== null && this.windowsChecks.has(name as WindowsProfileName) ? [this.windowsChecks.get(name as WindowsProfileName)!] : [...this.windowsChecks.values()];
    for (const check of checks) check.breached(id, targets);
  }

  /** Ends every canary this process runs in the cluster, Linux, Android and Windows. A Mac's is not among them. */
  override async stop(): Promise<void> {
    await Promise.all([super.stop(), ...[...this.androidChecks.values(), ...this.windowsChecks.values()].map((check) => check.stop())]);
  }

  ownsCanary(name: string): boolean {
    return this.currentCanaryPod === name || [...this.androidChecks.values(), ...this.windowsChecks.values()].some(check => check.currentCanaryPod === name);
  }

  async refreshAndroid(): Promise<void> {
    const config = this.sandbox.android;
    if (!config?.enabled) return;
    this.kvm = await this.kvmNode(config, 'Android');
    if (!this.kvm.ok) return;
    this.androidSweep ??= this.runAndroidCanaries().finally(() => { this.androidSweep = undefined; });
    await this.androidSweep;
  }

  /** The Windows Node check, every minute, and each Windows profile's canary when it is due. */
  async refreshWindows(): Promise<void> {
    const config = this.sandbox.windows;
    if (!config?.enabled) return;
    this.windowsKvm = await this.kvmNode(config, 'Windows');
    if (!this.windowsKvm.ok) return;
    this.windowsSweep ??= this.runWindowsCanaries().finally(() => { this.windowsSweep = undefined; });
    await this.windowsSweep;
  }

  /**
   * A queue pass has tried every queued sandbox it may, so what room is left is the KVM canaries' (§16.6): each one
   * due is asked for, the ones `gating` queued sandboxes first, in the queue's order. A Mac's canary waits for none of
   * them. Never rejects.
   */
  async afterQueuePass(gating: KvmProfile[]): Promise<void> {
    void this.macos.afterQueuePass();
    const profiles: KvmProfile[] = [
      ...gating,
      ...[...this.androidChecks.keys()].map((profile) => ({ kind: 'ANDROID' as const, profile })),
      ...[...this.windowsChecks.keys()].map((profile) => ({ kind: 'WINDOWS' as const, profile })),
    ];
    const due = new Map<SandboxCanary, KvmProfile['kind']>();
    for (const own of profiles) {
      const check = own.kind === 'ANDROID' ? this.androidChecks.get(own.profile) : this.windowsChecks.get(own.profile);
      if (check?.canaryIsDueForQueue()) due.set(check, own.kind);
    }
    const kinds = new Set(due.values());
    const { android, windows } = this.sandbox;
    if (kinds.has('ANDROID') && android?.enabled) this.kvm = await this.kvmNode(android, 'Android');
    if (kinds.has('WINDOWS') && windows?.enabled) this.windowsKvm = await this.kvmNode(windows, 'Windows');
    for (const [check, kind] of due) {
      if ((kind === 'ANDROID' ? this.kvm : this.windowsKvm).ok && check.canaryIsDueForQueue()) await check.startCanary();
    }
  }

  /**
   * Whether Linux readiness refuses for a real reason, so that no pass of this apiserver tries a Linux sandbox: a KVM
   * canary does not give way to those. Before the first Linux canary has ended nothing is known, and it does.
   */
  private async linuxHeld(): Promise<boolean> {
    return !this.runtime.ok || !this.storage.ok || (!this.untested && (await this.networkRefusal()) !== null);
  }

  /** Whether the KVM kind's Node is Ready, carries its selector's labels and has its device to allocate. */
  private async kvmNode(config: { nodeSelector: Record<string, string>; kvmResourceName: string }, kind: string): Promise<Check> {
    const hostname = config.nodeSelector['kubernetes.io/hostname'];
    try {
      const node = await this.kube.getNode(hostname);
      const ready = node?.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True');
      const labelsMatch = Object.entries(config.nodeSelector).every(([k, v]) => node?.metadata.labels?.[k] === v);
      const count = node?.status?.allocatable?.[config.kvmResourceName];
      if (!ready || !labelsMatch || !count || !/^[0-9]+$/.test(count) || Number(count) <= 0) {
        return { ok: false, why: `Node ${hostname} must be Ready with the configured labels and allocatable ${config.kvmResourceName}.` };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, why: `${kind} readiness could not be checked: ${(error as Error).message}` };
    }
  }

  /**
   * Why a create or a wake is refused now, or null. The first failing check in the order of §3: the RuntimeClass,
   * the StorageClass, the network.
   */
  async refusal(): Promise<SandboxRefusal | null> {
    if (!this.runtime.ok) {
      return { code: SANDBOX_RUNTIME_MISSING, message: `Sandboxes cannot start now: the RuntimeClass ${this.sandbox.runtimeClass} is not ready (${this.runtime.why}).` };
    }
    if (!this.storage.ok) {
      return { code: SANDBOX_STORAGE_MISSING, message: `Sandboxes cannot start now: the StorageClass ${this.sandbox.storageClass} is not ready (${this.storage.why}).` };
    }
    return this.networkRefusal();
  }

  private async runAndroidCanaries(): Promise<void> {
    for (const check of this.androidChecks.values()) {
      if (this.kvm.ok && check.canaryIsDue()) await check.startCanary();
    }
  }

  private async runWindowsCanaries(): Promise<void> {
    for (const check of this.windowsChecks.values()) {
      if (this.windowsKvm.ok && check.canaryIsDue()) await check.startCanary();
    }
  }

  /** The RuntimeClass and StorageClass checks (§3, every minute). An API that does not answer proves neither. */
  async checkClasses(): Promise<void> {
    const read = async (exists: () => Promise<boolean>, what: string): Promise<Check> => {
      try {
        return (await exists()) ? { ok: true } : { ok: false, why: `${what} is not in the cluster` };
      } catch (error) {
        return { ok: false, why: `${what} could not be read: ${(error as Error).message}` };
      }
    };
    const runtime = await read(() => this.kube.runtimeClassExists(this.sandbox.runtimeClass), `RuntimeClass ${this.sandbox.runtimeClass}`);
    const storage = await read(() => this.kube.storageClassExists(this.sandbox.storageClass), `StorageClass ${this.sandbox.storageClass}`);
    this.say(this.runtime, runtime, `RuntimeClass ${this.sandbox.runtimeClass}`, SANDBOX_RUNTIME_MISSING);
    this.say(this.storage, storage, `StorageClass ${this.sandbox.storageClass}`, SANDBOX_STORAGE_MISSING);
    this.runtime = runtime;
    this.storage = storage;
  }
}

/** What a failed canary said: its termination message (`CANARY_FAILED: ...`), else its exit and reason. */
function canaryFailure(pod: Pod): string {
  const terminated = pod.status?.containerStatuses?.find((c) => c.state?.terminated)?.state?.terminated;
  const message = terminated?.message?.trim();
  if (message) return message;
  const reason = pod.status?.reason ?? terminated?.reason;
  return `the canary Pod failed${terminated?.exitCode !== undefined ? ` (exit ${terminated.exitCode})` : ''}${reason ? `: ${reason}` : ''}`;
}
