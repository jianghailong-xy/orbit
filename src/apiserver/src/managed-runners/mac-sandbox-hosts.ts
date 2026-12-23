import { Logger } from '@nestjs/common';

import type { KubeExec, KubeExecOptions, KubePods, Pod } from './kube-client';
import { MacChannelClient, MacChannelError, macMachineName, MacChannelUnreachable, sandboxOfMacMachine, type MacChannelInfo, type MacMachine } from './mac-channel-client';
import type { MacosHost, MacosProfileName, MacosSection } from './macos-sandbox-profile';

/**
 * The Macs of `sandbox.macos` (docs/macos-sandbox-plan.md §4), as the lifecycle, the sweep and readiness use them.
 *
 * A machine is shown as a Pod is (`machinesOn`), so that everything which watches, stops and settles a sandbox's Pod does
 * the same for a Mac's machine. Its UID is the row's id, and its watchdog's reason is where a Pod's termination message is.
 *
 * The channel answers a create once the machine is proven, and a delete once its VM is gone. Neither may hold the
 * worker that long, which steps every other sandbox too: both are sent here and answered later, and a step reads the
 * machine by name meanwhile. Only a create's answer says why it failed, since the channel then forgets the machine, so
 * it is kept until the row's next step takes it (`takeRefusal`).
 */

/** The channel's calls that this file makes; a test may stand in for them. */
export type MacChannel = Pick<MacChannelClient, 'info' | 'machines' | 'machine' | 'create' | 'delete' | 'exec'>;

/** The container of a machine shown as a Pod. */
export const MAC_CONTAINER = 'mac';
/** Where a machine shown as a Pod names the last reset it was asked for. */
export const MAC_RESET_ANNOTATION = 'orbit.dev/reset-id';

/** A Mac that has not answered for this long has lost its machines, as a node has its Pods (NODE_LOST_AFTER_MS). */
export const MAC_LOST_AFTER_MS = 300_000;
/** A Mac that did not answer is asked again no sooner than this: each time holds a worker's lane up to its timeout. */
const SILENT_RETRY_MS = 15_000;
/** A machine is read every few seconds: two reads further apart than this are not one silence. */
const SILENCE_GAP_MS = 60_000;
/** How long a create or a delete may take before its answer is given up. The machine's own state still tells. */
const CREATE_TIMEOUT_MS = 300_000;
const DELETE_TIMEOUT_MS = 120_000;
/** How long a step waits for the answer of what it just sent: refusals come at once. */
const ANSWER_WAIT_MS = 1_000;

/**
 * The channel's refusals of a create that say there is no room on this Mac now, and nothing about the machine: the
 * sandbox waits in the queue. Every other one is the machine's own failure, and fails it.
 */
const NO_ROOM = new Set(['MACHINE_LIMIT', 'CONSOLE_LOCKED', 'BAKE_IN_PROGRESS', 'DISK_FULL', 'STOPPING', 'VMS_UNKNOWN']);

/** Whether a create found no room, or no Mac at all. One that may have reached the Mac is neither. */
export function macHasNoRoom(error: Error): boolean {
  return error instanceof MacChannelError ? NO_ROOM.has(error.code) : error instanceof MacChannelUnreachable && !error.connected;
}

export class MacHosts {
  private readonly channels = new Map<string, MacChannel>();
  /** Creates sent by this process, by sandbox: `error` once one was refused or lost. */
  private readonly creates = new Map<string, { error: Error | null }>();
  private readonly deletes = new Map<string, Promise<void>>();
  /** Since when each Mac has not answered, and when it was last asked. */
  private readonly silent = new Map<string, { since: number; asked: number }>();
  /** Told when a create or a delete that a step did not wait for was answered. */
  onAnswer: (sandboxId: string) => void = () => undefined;

  constructor(
    readonly config: MacosSection | undefined,
    private readonly options: { channel?: (host: MacosHost) => MacChannel; now?: () => Date; log?: Pick<Logger, 'log' | 'warn' | 'error'> } = {},
  ) {
    if (!config?.enabled) return;
    for (const host of config.hosts) this.channels.set(host.name, options.channel ? options.channel(host) : new MacChannelClient(host));
  }

  get names(): string[] {
    return [...this.channels.keys()];
  }

  /** One Mac's channel, for what is not about one machine's life. */
  channel(host: string): MacChannel {
    const channel = this.channels.get(host);
    if (!channel) throw new MacChannelUnreachable(`the Mac ${host} is not in sandbox.macos.hosts`, false);
    return channel;
  }

  /** Why this Mac can make no machine of the profile now, whatever room it has; null when it can. */
  unusable(host: string, info: MacChannelInfo, profile: MacosProfileName): string | null {
    const digest = this.config?.enabled ? this.config.profiles[profile].image.split('@')[1] : undefined;
    if (info.instanceId !== host) return `the channel at ${host}'s address says it is ${JSON.stringify(info.instanceId).slice(0, 100)}`;
    if (info.consoleLocked !== false) return `the console of the Mac ${host} is ${info.consoleLocked ? 'locked. Unlock it' : 'in an unknown state'}`;
    if (!info.images.some((image) => image.profile === profile && image.digest === digest && image.baked)) return `the Mac ${host} has no clean state of the image of ${profile}`;
    return null;
  }

  /**
   * How many machines this Mac can still make, `promised` being the sandboxes that were given a slot on it already: one
   * whose machine is there is counted once. 0 when it can make none, for whatever reason.
   */
  async free(host: string, profile: MacosProfileName, promised: string[]): Promise<number> {
    const channel = this.channel(host);
    const [info, machines] = await Promise.all([channel.info(), channel.machines()]);
    if (this.unusable(host, info, profile) || info.host.freeBytes < info.minFreeBytes) return 0;
    const used = new Set([...machines.map((machine) => machine.name), ...promised.map(macMachineName)]);
    return Math.max(0, info.maxMachines - used.size);
  }

  /**
   * Sends the create of a sandbox's machine. Its refusal when the Mac gave one at once; null while it goes on, or when
   * the machine is there already.
   */
  async create(host: string, sandboxId: string, profile: string): Promise<Error | null> {
    const channel = this.channel(host);
    let sent = this.creates.get(sandboxId);
    if (!sent || sent.error) {
      const made: { error: Error | null } = { error: null };
      sent = made;
      this.creates.set(sandboxId, made);
      const answer = channel.create(sandboxId, profile, CREATE_TIMEOUT_MS)
        .then(() => { if (this.creates.get(sandboxId) === made) this.creates.delete(sandboxId); }, (error: Error) => { made.error = error; });
      let waited = true;
      await Promise.race([answer.then(() => { if (!waited) this.onAnswer(sandboxId); }), this.pause()]);
      waited = false;
    }
    return this.takeRefusal(sandboxId);
  }

  /** Why the last create of this sandbox's machine failed, once: null while it goes on, and after it succeeded. */
  takeRefusal(sandboxId: string): Error | null {
    const error = this.creates.get(sandboxId)?.error ?? null;
    if (error) this.creates.delete(sandboxId);
    return error;
  }

  /**
   * The machines of one Mac as Pods. `host` null: no Mac was chosen, so there is none. A read that the Mac does not
   * answer throws, until it has not answered for MAC_LOST_AFTER_MS: its machines are gone then, and the sweep deletes
   * what is still there when it is back.
   */
  machinesOn(host: string | null): Pick<KubePods, 'get' | 'delete'> {
    return {
      get: async (name) => {
        const sandboxId = sandboxOfMacMachine(name);
        if (host === null || sandboxId === null) return null;
        const silent = this.silent.get(host);
        if (silent && this.now().getTime() - silent.asked < SILENT_RETRY_MS) {
          if (silent.asked - silent.since >= MAC_LOST_AFTER_MS) return null;
          throw new MacChannelUnreachable(`the Mac ${host} is not answering`);
        }
        let machine: MacMachine | null;
        try {
          machine = await this.channel(host).machine(name);
          this.silent.delete(host);
        } catch (error) {
          if (!(error instanceof MacChannelUnreachable)) throw error;
          const now = this.now().getTime();
          const before = this.silent.get(host);
          // Nothing was asked of it for a while (no machine was on it): that silence says nothing.
          const since = before && now - before.asked <= SILENCE_GAP_MS ? before.since : now;
          this.silent.set(host, { since, asked: now });
          if (now - since < MAC_LOST_AFTER_MS) throw error;
          return null;
        }
        if (machine) return podOfMachine(machine);
        // Sent, and not at the Mac yet: it is on its way there, so it is not gone.
        const sent = this.creates.get(sandboxId);
        return sent && !sent.error ? podOfMachine({ name, uid: sandboxId, profile: '', image: '', startedAt: '', phase: 'starting', ready: false }) : null;
      },
      delete: async (name) => {
        const sandboxId = sandboxOfMacMachine(name);
        if (host === null || sandboxId === null) return;
        this.takeRefusal(sandboxId);
        const channel = this.channel(host);
        let gone = this.deletes.get(sandboxId);
        if (!gone) {
          gone = channel.delete(sandboxId, DELETE_TIMEOUT_MS).catch((error: Error) => {
            // The next step reads the machine, and asks again while it is there.
            this.log.warn(`sandbox ${sandboxId}: the Mac ${host} did not delete its machine: ${error.message}`);
          }).finally(() => this.deletes.delete(sandboxId));
          this.deletes.set(sandboxId, gone);
          let waited = true;
          await Promise.race([gone.then(() => { if (!waited) this.onAnswer(sandboxId); }), this.pause()]);
          waited = false;
        }
      },
    };
  }

  async exec(host: string | null, name: string, options: KubeExecOptions): Promise<KubeExec> {
    if (host === null) throw new MacChannelUnreachable('no Mac runs this sandbox', false);
    return this.channel(host).exec(name, options);
  }

  private pause(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ANSWER_WAIT_MS).unref());
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private get log(): Pick<Logger, 'log' | 'warn' | 'error'> {
    return this.options.log ?? new Logger('Sandboxes');
  }
}

/** A machine in the words the lifecycle reads a Pod in. One that is stopping or resetting has not ended. */
export function podOfMachine(machine: MacMachine): Pod {
  const ended = machine.phase === 'failed' || machine.phase === 'stopped';
  const failure = machine.failure ?? { reason: 'VM_EXIT', message: 'The machine stopped.' };
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name: machine.name, uid: machine.uid, ...(machine.resetId ? { annotations: { [MAC_RESET_ANNOTATION]: machine.resetId } } : {}) },
    spec: { containers: [] },
    status: {
      phase: ended ? 'Failed' : machine.phase === 'starting' ? 'Pending' : 'Running',
      containerStatuses: [{
        name: MAC_CONTAINER,
        state: ended ? { terminated: { exitCode: 1, message: JSON.stringify(failure) } } : machine.phase === 'starting' ? { waiting: {} } : { running: {} },
      }],
    },
  } as Pod;
}
