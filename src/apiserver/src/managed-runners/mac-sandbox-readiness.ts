import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';

import { MacChannelError, macMachineName } from './mac-channel-client';
import { macHasNoRoom, type MacHosts } from './mac-sandbox-hosts';
import { MACOS_DEFAULT_PROFILE, macosProfiles } from './macos-sandbox-profile';
import { sandboxQueueWakeAfterPodRelease } from './sandbox-queue';

/**
 * Readiness of macOS sandboxes (docs/macos-sandbox-plan.md §4), per Mac, and nothing else's: no Mac is asked about for a
 * Linux, Android or Windows create, and none of their checks is read for a macOS one.
 *
 *   usable   its channel answers under the configured name, its console is unlocked, and it has a clean state of the
 *            profile's image (read every minute)
 *   proven   its canary passed since this server started, and no sandbox on it has reached a private address since
 *
 * The canary is a machine of its own. The channel answers its create only once the guest restored, its clock was set and
 * its network was tried against every private target and the public ones; this server then asks the guest agent itself
 * and compares its clock. It takes one of the Mac's slots, of which a Mac may have a single one. So it waits while none
 * is free, and on a Mac that is proven it also gives way to every sandbox that wants or holds a slot.
 */

export type MacosRefusal = { code: 'MACOS_SANDBOX_DISABLED' | 'MACOS_PROFILE_INVALID' | 'MACOS_PROFILE_UNKNOWN'
  | 'CONSOLE_LOCKED' | 'MACOS_HOST_UNAVAILABLE' | 'MACOS_READINESS_UNPROVEN'; message: string };

export const MACOS_DISABLED: MacosRefusal = { code: 'MACOS_SANDBOX_DISABLED', message: 'macOS sandboxes are turned off on this deployment.' };

/** Every Mac is locked: the owner's words (docs/mocks/macos-sandbox, Q1), as a Mac's own channel says it (vm-init macvm/host.go). */
export const MACOS_LOCKED = 'The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again.';

/** The guest's clock may be this far from this server's (§4). */
const MAX_SKEW_MS = 2_000;
/** A canary that failed is run again no sooner than this. */
const RETRY_MS = 60_000;
/** How long `status` and the deletion of the canary's machine may take. */
const STATUS_TIMEOUT_MS = 10_000;
const DELETE_TIMEOUT_MS = 120_000;

/** What one Mac's checks found. */
class MacState {
  /** Why it cannot be used, or null. */
  unusable: string | null = 'it has not been checked since this server started';
  /** Its console was locked at the last check. */
  locked = false;
  /** Why it is not proven, or null. */
  unproven: string | null = 'the canary has not run since this server started';
  /** No canary has ended and no breach was seen: nothing says that it is not confined. */
  untested = true;
  /** The canary found no free slot. */
  waiting = false;
  due = true;
  startedAt: Date | null = null;
  passedAt: Date | null = null;
  running: Promise<void> | null = null;
  /** The machine of the canary this process runs. */
  machine: string | null = null;
}

export class MacReadiness {
  private readonly macs: Map<string, MacState>;
  private readonly now: () => Date;
  private readonly log: Pick<Logger, 'log' | 'warn' | 'error'>;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly hosts: MacHosts,
    private readonly deploymentId: string,
    options: { now?: () => Date; log?: Pick<Logger, 'log' | 'warn' | 'error'> } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? new Logger('Sandboxes');
    this.macs = new Map(hosts.names.map((name) => [name, new MacState()]));
    if (hosts.config?.enabled === false && hosts.config.error) this.log.warn(hosts.config.error);
  }

  /** Why a macOS create is refused now, or null: also when it only has to wait for a slot. */
  async refusal(profile: string = MACOS_DEFAULT_PROFILE): Promise<MacosRefusal | null> {
    if (!macosProfiles.some((known) => known === profile)) return { code: 'MACOS_PROFILE_UNKNOWN', message: 'The macOS profile is macos26-dev.' };
    const { config } = this.hosts;
    if (!config?.enabled) return config?.error ? { code: 'MACOS_PROFILE_INVALID', message: `macOS sandboxes are misconfigured: ${config.error}.` } : MACOS_DISABLED;
    const usable = [...this.macs.values()].filter((mac) => mac.unusable === null);
    if (usable.length === 0) {
      if ([...this.macs.values()].every((mac) => mac.locked)) return { code: 'CONSOLE_LOCKED', message: MACOS_LOCKED };
      return { code: 'MACOS_HOST_UNAVAILABLE', message: `No Mac is available for macOS sandboxes: ${[...this.macs.values()].map((mac) => mac.unusable).join('; ')}.` };
    }
    if ((await this.proven()).length > 0 || usable.some((mac) => mac.untested && mac.waiting)) return null;
    return { code: 'MACOS_READINESS_UNPROVEN', message: `macOS sandboxes are not proven safe right now: ${usable.map((mac) => mac.unproven).join('; ')}.` };
  }

  /** The Macs a sandbox may be started on now, in the profile's order. */
  async proven(): Promise<string[]> {
    const names: string[] = [];
    for (const [name, mac] of this.macs) {
      if (mac.unusable === null && mac.unproven === null && !(await this.breachOf(name, mac))) names.push(name);
    }
    return names;
  }

  /** Whether a configured Mac other than except has an unlocked, usable console (from the last check or refresh). */
  hasUnlockedMacBesides(except: string): boolean {
    const { config } = this.hosts;
    if (!config?.enabled) return false;
    for (const host of config.hosts) {
      if (host.name === except) continue;
      const mac = this.macs.get(host.name);
      if (mac && mac.unusable === null && !mac.locked) return true;
    }
    return false;
  }

  /**
   * Asks every Mac whether its console is locked now, updates each MacState, and returns whether all are locked. A Mac
   * that does not answer keeps the state readiness remembered from its last successful check.
   */
  async refreshConsoleLocks(): Promise<boolean> {
    const { config } = this.hosts;
    if (!config?.enabled || config.hosts.length === 0) return false;
    let allLocked = true;
    for (const host of config.hosts) {
      const mac = this.macs.get(host.name);
      try {
        const info = await this.hosts.channel(host.name).info();
        const locked = info.instanceId === host.name && info.consoleLocked === true;
        const why = this.hosts.unusable(host.name, info, MACOS_DEFAULT_PROFILE);
        if (mac) {
          mac.locked = locked;
          mac.unusable = why;
        }
        if (!locked) allLocked = false;
      } catch {
        if (!mac?.locked) allLocked = false;
      }
    }
    return allLocked;
  }

  /** No Mac is proven, and one waits for a slot to prove itself in: a create is queued at the call. */
  async waitingForRoom(): Promise<boolean> {
    return (await this.proven()).length === 0 && [...this.macs.values()].some((mac) => mac.unusable === null && mac.untested && mac.waiting);
  }

  /** A sandbox reached a private address. Its Mac is unproven until its canary passes again. */
  breached(host: string | null, sandboxId: string): void {
    const mac = host === null ? undefined : this.macs.get(host);
    if (!mac) return;
    mac.unproven = `sandbox ${sandboxId} on the Mac ${host} reached a private address`;
    mac.untested = false;
    mac.passedAt = null;
    mac.due = true;
  }

  /** Whether a machine is the canary this process runs. */
  ownsCanary(host: string, machine: string): boolean {
    return this.macs.get(host)?.machine === machine;
  }

  /** Every minute: each Mac's own state, and its canary when it is due. Never rejects. */
  async refresh(): Promise<void> {
    await Promise.all([...this.macs].map(async ([name, mac]) => {
      await this.check(name, mac);
      if (mac.unusable === null) await this.canary(name, mac);
    }));
  }

  /** A queue pass has given out what room there was: each canary that is due may have what is left. Never rejects. */
  async afterQueuePass(): Promise<void> {
    await Promise.all([...this.macs].map(async ([name, mac]) => {
      if (mac.unusable === null && mac.waiting) await this.canary(name, mac);
    }));
  }

  /** A breach that any apiserver recorded holds here too, until this one's canary passes after it. */
  private async breachOf(name: string, mac: MacState): Promise<boolean> {
    const breach = await this.prisma.managedSandbox.findFirst({
      where: { deploymentId: this.deploymentId, kind: 'MACOS', macHost: name, networkBreachAt: mac.passedAt ? { gt: mac.passedAt } : { not: null } },
      select: { id: true },
    });
    if (breach) this.breached(name, breach.id);
    return breach !== null;
  }

  private async check(name: string, mac: MacState): Promise<void> {
    let why: string | null;
    let locked = false;
    try {
      const info = await this.hosts.channel(name).info();
      why = this.hosts.unusable(name, info, MACOS_DEFAULT_PROFILE);
      locked = info.instanceId === name && info.consoleLocked === true;
    } catch (error) {
      why = (error as Error).message;
    }
    if (why !== mac.unusable) {
      if (why === null) this.log.log(`sandbox readiness: the Mac ${name} can run macOS sandboxes`);
      else this.log.warn(`sandbox readiness: MACOS_HOST_UNAVAILABLE: ${why}`);
    }
    mac.unusable = why;
    mac.locked = locked;
  }

  private canary(name: string, mac: MacState): Promise<void> {
    const interval = this.hosts.config?.enabled ? this.hosts.config.canary.intervalSeconds * 1000 : 0;
    const age = mac.startedAt ? this.now().getTime() - mac.startedAt.getTime() : Infinity;
    if (!mac.running && (mac.due ? mac.waiting || age >= RETRY_MS : age >= interval)) {
      mac.running = this.run(name, mac)
        .catch((error: Error) => this.log.warn(`sandbox readiness: the canary of the Mac ${name} could not be run: ${error.message}`))
        .finally(() => { mac.running = null; });
    }
    return mac.running ?? Promise.resolve();
  }

  private async run(name: string, mac: MacState): Promise<void> {
    const { config } = this.hosts;
    if (!config?.enabled) return;
    const live = { deploymentId: this.deploymentId, kind: 'MACOS' as const } satisfies Prisma.ManagedSandboxWhereInput;
    if (mac.unproven === null && await this.prisma.managedSandbox.count({ where: { ...live, state: { in: ['QUEUED', 'STARTING', 'STOPPING'] } } }) > 0) return;
    const promised = await this.prisma.managedSandbox.findMany({ where: { ...live, macHost: name, state: 'STARTING' }, select: { id: true } });
    const noRoom = () => {
      if (!mac.waiting) this.log.log(`sandbox readiness: the canary of the Mac ${name} is waiting for a free slot`);
      mac.waiting = true;
      mac.due = true;
    };
    if (await this.hosts.free(name, MACOS_DEFAULT_PROFILE, promised.map((row) => row.id)) === 0) return noRoom();

    const channel = this.hosts.channel(name);
    const id = randomUUID();
    const startedAt = this.now();
    mac.startedAt = startedAt;
    mac.due = false;
    mac.machine = macMachineName(id);
    let failure: string | null = null;
    let full = false;
    try {
      await channel.create(id, MACOS_DEFAULT_PROFILE, config.canary.deadlineSeconds * 1000);
      failure = await this.clockOf(name, mac.machine);
    } catch (error) {
      if (error instanceof MacChannelError && error.code === 'CONSOLE_LOCKED') full = true;
      else {
        full = macHasNoRoom(error as Error);
        failure = error instanceof MacChannelError ? `${error.code}: ${error.said}` : (error as Error).message;
      }
    }
    try {
      await channel.delete(id, DELETE_TIMEOUT_MS);
    } catch (error) {
      this.log.warn(`sandbox readiness: the canary's machine ${mac.machine} on the Mac ${name} was not deleted; the sweep deletes it: ${(error as Error).message}`);
    }
    mac.machine = null;
    if (full) return noRoom();
    mac.waiting = false;
    // A breach seen while this canary ran stands: the next one has to pass.
    if (failure === null && mac.due) return;
    mac.untested = false;
    const why = failure === null ? null : `the canary of the Mac ${name} failed: ${failure.replace(/\.$/, '')}`;
    if (why !== mac.unproven) {
      if (why === null) this.log.log(`sandbox readiness: the Mac ${name} is proven`);
      else this.log.warn(`sandbox readiness: MACOS_READINESS_UNPROVEN: ${why}`);
    }
    mac.unproven = why;
    if (why === null) mac.passedAt = startedAt;
    else mac.due = true;
    // Whoever was queued while it held the slot does not wait for the next periodic pass.
    await sandboxQueueWakeAfterPodRelease(this.prisma, this.deploymentId, this.now());
  }

  /** The guest agent's own answer, and its clock against this server's: what is wrong with them, or null. */
  private async clockOf(host: string, machine: string): Promise<string | null> {
    const out: Buffer[] = [];
    const sent = Date.now();
    const exec = await this.hosts.exec(host, machine, { command: ['status'], onStdout: (chunk) => out.push(chunk) });
    const timer = setTimeout(() => exec.close(), STATUS_TIMEOUT_MS);
    timer.unref();
    try {
      const { exitCode } = await exec.done;
      if (exitCode !== 0) return `its guest agent's status exited ${exitCode}`;
      const half = (Date.now() - sent) / 2;
      const utc = Date.parse(String((JSON.parse(Buffer.concat(out).toString('utf8')) as { utc?: unknown }).utc));
      if (Number.isNaN(utc)) return "its guest agent's status carries no time";
      // The guest read its clock somewhere within the round trip, so that much is not its error.
      const skew = Math.abs(utc - (sent + half)) - half;
      return skew < MAX_SKEW_MS ? null : `its clock is ${(skew / 1000).toFixed(1)} s off`;
    } catch (error) {
      return `its guest agent could not be asked: ${(error as Error).message}`;
    } finally {
      clearTimeout(timer);
      exec.close();
    }
  }
}
