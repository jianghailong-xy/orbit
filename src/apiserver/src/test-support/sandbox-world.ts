import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

import { RunStatus } from '@orbit/shared';
import { RunnerStatus, type ManagedSandboxState, type Prisma, type PrismaClient } from '@prisma/client';

import type { Pod, SandboxKubeClient } from '../managed-runners/kube-client';
import { MacHosts } from '../managed-runners/mac-sandbox-hosts';
import type { MacosSection } from '../managed-runners/macos-sandbox-profile';
import type { ManagedRunnerProfile } from '../managed-runners/managed-runner-profile';
import type { PodAdmissionRequest } from '../managed-runners/managed-runner-admission';
import { reviewPolicyAdmission, reviewSandboxPodAdmission } from '../managed-runners/managed-runner-admission.controller';
import { buildWindowsCanaryPod, sandboxPodOfName, sandboxRunPodName, sandboxUnpackPodName, WINDOWS_INIT } from '../managed-runners/managed-sandbox-pods';
import { SandboxLifecycle } from '../managed-runners/sandbox-lifecycle';
import { SandboxReadiness } from '../managed-runners/sandbox-readiness';
import type { ResolvedSandboxImage, SandboxImageResolver } from '../managed-runners/sandbox-registry';
import { SandboxSweep, type SandboxNotifier } from '../managed-runners/sandbox-sweep';
import type { PrismaService } from '../prisma/prisma.service';
import { decideSessionSource } from '../projects/session-source';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { testAndroidProfile } from './android-sandbox-profile.fixture';
import { FakeKubeCluster } from './fake-kube-client';
import { testManagedRunnerProfile } from './managed-runner-profile.fixture';
import { testWindowsProfile } from './windows-sandbox-profile.fixture';

/**
 * One deployment's sandboxes for a pg spec: its profile and namespace (a fake API server sending every Pod through
 * the real sandbox admission, rows read from the spec's database), its lifecycle, readiness and sweep, a clock the
 * spec moves, the supervisor's `ctl status` per run Pod, the canary's outcome, and what the sweep logged and told.
 */

export const POSTGRES: ResolvedSandboxImage = {
  digest: `sha256:${'d'.repeat(64)}`,
  env: ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'],
  workingDir: null,
  sizeBytes: 158_000_000,
};

/**
 * What k3s v1.36.5 writes into a Pod before admission sees it (managed-sandbox-admission.fixture.json, DEFAULTED_SPEC),
 * and, for a container with a Localhost AppArmor profile (the Windows Pods), the deprecated annotation the Pod strategy
 * syncs from that field.
 */
export function asTheApiServerSendsIt(request: PodAdmissionRequest): PodAdmissionRequest {
  const pod = structuredClone(request.object) as Pod & { spec: Record<string, unknown> };
  const defaults: Record<string, unknown> = {
    schedulerName: 'default-scheduler',
    securityContext: {},
    serviceAccountName: 'default',
    serviceAccount: 'default',
    priority: 0,
    preemptionPolicy: 'PreemptLowerPriority',
    terminationGracePeriodSeconds: 30,
    tolerations: [
      { key: 'node.kubernetes.io/not-ready', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300 },
      { key: 'node.kubernetes.io/unreachable', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300 },
    ],
  };
  for (const [key, value] of Object.entries(defaults)) if (!(key in pod.spec)) pod.spec[key] = value;
  for (const list of ['initContainers', 'containers']) {
    for (const c of (pod.spec[list] as Array<Record<string, unknown>> | undefined) ?? []) {
      c.terminationMessagePath ??= '/dev/termination-log';
      c.terminationMessagePolicy ??= 'File';
      const appArmor = (c.securityContext as { appArmorProfile?: { type?: string; localhostProfile?: string } } | undefined)?.appArmorProfile;
      if (appArmor?.type === 'Localhost') {
        pod.metadata.annotations = { ...pod.metadata.annotations, [`container.apparmor.security.beta.kubernetes.io/${String(c.name)}`]: `localhost/${appArmor.localhostProfile}` };
      }
    }
  }
  return { ...request, object: pod };
}

/** One supervised preview service configured via `ctl configure-service` on a fake run Pod. */
export interface FakePreviewService {
  release: string;
  port: number;
  command: string[];
  cwd: string;
  env: string[];
  state: 'starting' | 'running' | 'backoff' | 'stopped';
  health: 'starting' | 'healthy' | 'unhealthy';
  consecutiveFailures: number;
  lastExit?: { code?: number; signal?: number };
}

/** The supervisor's `ctl status` (T4, T5), as a run Pod's would answer. */
export interface FakeSupervisorStatus {
  state: string;
  breaches: Array<{ target: string; at: string }>;
  commandsRunning: number;
  commands: Array<{ id: string; state: string; attached: number }>;
  /** The volume's used and total bytes, as `ctl status` reports them. */
  disk?: { usedBytes: number; totalBytes: number };
  /** Set: `ctl status` exits with it and says nothing, as a supervisor that cannot answer. */
  exitCode?: number;
  /** The worktree mounts `ctl status` names (docs/sandbox-worktree-mount-plan.md §6.6.2); `ctl unmount` takes one out. */
  mounts?: Array<{ id: string; state: string; memory?: { budgetBytes: number; heldBytes: number } }>;
  /** Set: `ctl unmount` exits with it and unmounts nothing. */
  unmountExitCode?: number;
  /** When its preview forwarder last passed a connection, by who came: signed in as the owner, or the public. */
  lastIngressAt?: { owner?: string; public?: string };
  /** Set: `ctl expose` or `ctl configure-service` exits with it, says this on stderr, and opens nothing. */
  exposeRefusal?: { exitCode: number; stderr: string };
  /** Set: `ctl configure-service` starts a process that exits or never binds its port instead of becoming healthy. */
  previewStartFailure?: { exitCode?: number; signal?: number; neverListens?: boolean; logs?: string };
  /** What a newly configured service that does start writes to its log. */
  previewLogs?: string;
  /** Number of `ctl status` polls a newly configured service spends in `starting` before turning `healthy`. */
  previewStartPolls?: number;
  /** Optional hook fired on each `ctl status` poll of a configured service (`poll` is 1-based for the current release). */
  onServiceStatusPoll?: (poll: number, release: string) => void;
  /** Artificial delay in ms inside `ctl configure-service` (e.g. >5 s `serviceStopGrace` when stopping an old app ignoring SIGTERM). */
  configureDelayMs?: number;
  /** Optional hook fired when `ctl configure-service` begins after stdin is received; may delay or fail this call. */
  onConfigureService?: (info: { release: string; generation?: number; command: string; port: number }) => Promise<void> | void;
  /** Simulates a pre-`preview-app-v1` base image: omits `service.release` from `ctl status`, ignores `generation`, and refuses `unexpose --release` with exit 2. */
  legacyPreviewSupervisor?: boolean;
}

export interface SandboxWorldOptions {
  /** The switch. Default on. */
  enabled?: boolean;
  /** Android and Windows on, over a KVM Node that is ready. Default off. */
  kvm?: boolean;
  /** The KVM Node's allocatable slots, with `kvm`. Default 8. */
  kvmSlots?: number;
  /** The preview switch, and the NetworkPolicy webhook in front of the namespace. Default off, and none. */
  previews?: boolean;
  /** `sandbox.macos`: its Macs are fake channels (fake-mac-channel.ts). Default none. */
  macos?: MacosSection;
  /** Another apiserver of an existing world's deployment: same profile, cluster and clock. */
  sameDeploymentAs?: SharedDeployment;
}

/** What two apiservers of one deployment share in a spec: the profile, the cluster, the clock, the Pods' answers. */
export interface SharedDeployment {
  profile: ManagedRunnerProfile;
  cluster: FakeKubeCluster;
  clock: { now: Date };
  supervisors: Map<string, Partial<FakeSupervisorStatus>>;
  /** How the next canary Pod ends: Succeeded ('pass'), or Failed with that termination message; every canary Pod made. */
  canary: {
    outcome: string;
    pods: string[];
    /** KVM canaries hold their Pods until `endCanary`, as a boot does. Default: they end at once, as Linux's does. */
    kvmHolds?: boolean;
  };
}

export type SandboxWorld = Awaited<ReturnType<typeof sandboxWorld>>;

/**
 * A session of the account, parked (no turn, no job), on `runnerId`, or on a runner of its own made for it (a
 * registered machine's).
 */
export async function parkedSandboxSession(db: PrismaClient, ownerId: string, runnerId?: string, creatorId = ownerId): Promise<string> {
  const onRunner = runnerId ?? randomUUID();
  if (!runnerId) {
    await db.runner.create({
      data: { id: onRunner, name: 'sandbox test machine', ownerId, tokenHash: createHash('sha256').update(`r-${onRunner}`).digest('hex'), status: RunnerStatus.ONLINE, maxConcurrent: 4 },
    });
  }
  const workspaceId = randomUUID();
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId: onRunner, name: `ws-${workspaceId.slice(0, 8)}`, enabled: true, workDir: '/tmp/sandbox-test' } });
  const decision = await decideSessionSource(db as unknown as PrismaService, null);
  return (await db.session.create({
    data: {
      title: 'a session', prompt: 'test in a sandbox', turnState: turnStateOfWord(RunStatus.AWAITING_INPUT), ownerId, creatorId, workspaceId,
      assignedRunnerId: onRunner, provider: 'claude', providerBuiltin: true, ...decision.columns,
    },
    select: { id: true },
  })).id;
}

export async function sandboxWorld(db: PrismaClient, options: SandboxWorldOptions = {}) {
  const shared: SharedDeployment | undefined = options.sameDeploymentAs;
  const profile: ManagedRunnerProfile = shared?.profile ?? testManagedRunnerProfile({ clusterKey: `sandbox-sweep-${randomUUID()}`, sandbox: true });
  if (!shared) profile.environmentId = `sbx-${randomUUID().slice(0, 8)}`;
  const sandbox = profile.sandbox!;
  if (options.kvm) {
    sandbox.android = testAndroidProfile();
    sandbox.windows = testWindowsProfile();
  }
  if (options.macos) sandbox.macos = options.macos;
  const enabled = options.enabled ?? true;
  const cluster = shared?.cluster ?? new FakeKubeCluster(sandbox.context.namespace);
  if (!shared) {
    cluster.admission = async (request) => {
      const decision = await reviewSandboxPodAdmission(db as unknown as PrismaService, profile, { enabled: true }, asTheApiServerSendsIt(request));
      return decision.allowed ? { allowed: true } : { allowed: false, message: `${decision.code}: ${decision.message}` };
    };
  }
  if (options.previews) {
    cluster.policyAdmission = async (request) => {
      const decision = await reviewPolicyAdmission(db as unknown as PrismaService, profile, { enabled: true }, request);
      return decision.allowed ? { allowed: true } : { allowed: false, message: `${decision.code}: ${decision.message}` };
    };
  }
  const clock = shared?.clock ?? { now: new Date('2026-12-02T10:00:00.000Z') };
  const supervisors: Map<string, Partial<FakeSupervisorStatus>> = shared?.supervisors ?? new Map();
  /** Every `ctl unmount` the manager ran, in order. */
  const unmounts: Array<{ pod: string; mountId: string }> = [];
  /** The ports and supervised service each run Pod's preview forwarder holds, by the Pod's uid: a new run has none. */
  const forwarders = new Map<string, { ports: Set<number>; service: FakePreviewService | null; serviceStarts: number; pollsLeft: number; pollsSeen: number; maxGeneration: number }>();
  /** Each sandbox's supervised-app log, by its run Pod's name: as the supervisor's, on the volume, it goes on across starts and wakes. */
  const appLogs = new Map<string, string>();
  const forwarderOf = (pod: string) => {
    const uid = cluster.object<Pod>('pods', pod)?.metadata.uid ?? pod;
    if (!forwarders.has(uid)) forwarders.set(uid, { ports: new Set(), service: null, serviceStarts: 0, pollsLeft: 0, pollsSeen: 0, maxGeneration: 0 });
    const entry = forwarders.get(uid)!;
    // The supervisor's key is its run's own.
    return {
      ports: entry.ports,
      pubKey: createHash('sha256').update(uid).digest('hex'),
      get maxGeneration(): number {
        return entry.maxGeneration;
      },
      set maxGeneration(value: number) {
        entry.maxGeneration = value;
      },
      get service(): FakePreviewService | null {
        return entry.service;
      },
      set service(value: FakePreviewService | null) {
        entry.service = value;
      },
      get serviceStarts(): number {
        return entry.serviceStarts;
      },
      get pollsLeft(): number {
        return entry.pollsLeft;
      },
      set pollsLeft(value: number) {
        entry.pollsLeft = value;
      },
      get pollsSeen(): number {
        return entry.pollsSeen;
      },
      set pollsSeen(value: number) {
        entry.pollsSeen = value;
      },
      noteStart(polls: number): void {
        entry.serviceStarts += 1;
        entry.pollsLeft = polls;
        entry.pollsSeen = 0;
      },
    };
  };
  if (!shared) {
    cluster.onExec = (exec) => {
      if (exec.command[2] === 'expose' || exec.command[2] === 'unexpose') {
        const [init, ctl, verb, port, ...rest] = exec.command;
        const forwarder = forwarderOf(exec.pod);
        const { ports, pubKey } = forwarder;
        const played = supervisors.get(exec.pod);
        let expectedRelease: string | undefined;
        if (verb === 'expose') {
          assert.deepEqual([init, ctl, ...rest], ['/.orbit/init', 'ctl', '--edge-key', sandbox.preview!.edgePublicKey]);
        } else if (rest.length === 2 && rest[0] === '--release') {
          assert.deepEqual([init, ctl], ['/.orbit/init', 'ctl']);
          if (played?.legacyPreviewSupervisor) {
            exec.stderr('usage: init ctl unexpose PORT');
            return exec.exit(2);
          }
          expectedRelease = rest[1];
        } else {
          assert.deepEqual([init, ctl, ...rest], ['/.orbit/init', 'ctl']);
        }
        const refusal = played?.exposeRefusal;
        if (refusal) {
          exec.stderr(refusal.stderr);
          return exec.exit(refusal.exitCode);
        }
        const portNum = Number(port);
        if (verb === 'expose') {
          ports.add(portNum);
        } else if (expectedRelease === undefined || forwarder.service?.release === expectedRelease) {
          ports.delete(portNum);
          if (forwarder.service?.port === portNum) forwarder.service = null;
        }
        exec.stdout(JSON.stringify({ port: portNum, ...(verb === 'expose' ? { listenPort: 7421, pubKey } : { closedConnections: 0 }), ports: [...ports] }));
        return exec.exit(0);
      }
      if (exec.command[2] === 'configure-service') {
        assert.deepEqual(exec.command, ['/.orbit/init', 'ctl', 'configure-service']);
        void (async () => {
          while (!exec.stdinClosed && !exec.closed) await new Promise((resolve) => setImmediate(resolve));
          if (exec.closed) return;
          const refusal = supervisors.get(exec.pod)?.exposeRefusal;
          if (refusal) {
            exec.stderr(refusal.stderr);
            return exec.exit(refusal.exitCode);
          }
          const cfg = JSON.parse(Buffer.concat(exec.stdin).toString('utf8')) as {
            release: string;
            generation?: number;
            edgeKey: string;
            public: string;
            components: Array<{ name: string; command: string[]; cwd: string; port: number; env: string[] }>;
          };
          assert.equal(cfg.edgeKey, sandbox.preview!.edgePublicKey);
          const web = cfg.components.find((c) => c.name === cfg.public) ?? cfg.components[0];
          assert.ok(web, 'configure-service public component');
          const hook = supervisors.get(exec.pod);
          if (hook?.onConfigureService) {
            try {
              await hook.onConfigureService({
                release: cfg.release,
                generation: cfg.generation,
                command: web.command.at(-1) ?? '',
                port: web.port,
              });
            } catch (err) {
              exec.stderr((err as Error).message);
              return exec.exit(125);
            }
          }
          if (hook?.configureDelayMs && hook.configureDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, hook.configureDelayMs));
          }
          if (exec.closed) return;
          const forwarder = forwarderOf(exec.pod);
          const legacy = supervisors.get(exec.pod)?.legacyPreviewSupervisor === true;
          if (!legacy && cfg.generation && forwarder.maxGeneration > cfg.generation) {
            exec.stderr('orbit-sandbox-init: superseded by a newer service configuration');
            return exec.exit(125);
          }
          if (!legacy && cfg.generation && cfg.generation > forwarder.maxGeneration) {
            forwarder.maxGeneration = cfg.generation;
          }
          const alreadyConfigured = cfg.release !== '' && forwarder.service?.release === cfg.release;
          if (!alreadyConfigured) {
            if (forwarder.service && forwarder.service.port !== web.port) forwarder.ports.delete(forwarder.service.port);
            forwarder.ports.add(web.port);
            const played = supervisors.get(exec.pod);
            const startFailure = played?.previewStartFailure;
            const startPolls = played?.previewStartPolls ?? 0;
            forwarder.noteStart(startPolls);
            // The start script's own first lines, one on each stream, then what the app says.
            const [, mark] = /^echo '([^']*)'; echo '\1' >&2; /.exec(web.command[2]) ?? [];
            const said = startFailure ? startFailure.logs : played?.previewLogs;
            appLogs.set(exec.pod, (appLogs.get(exec.pod) ?? '') + (mark ? `${mark}\n${mark}\n` : '') + (said ? `${said}\n` : ''));
            if (startFailure?.neverListens) {
              forwarder.service = {
                release: cfg.release, port: web.port, command: web.command, cwd: web.cwd, env: web.env,
                state: 'running', health: 'starting', consecutiveFailures: 0,
              };
            } else if (startFailure) {
              forwarder.service = {
                release: cfg.release, port: web.port, command: web.command, cwd: web.cwd, env: web.env,
                state: 'backoff', health: 'unhealthy', consecutiveFailures: 1,
                lastExit: {
                  ...(startFailure.exitCode !== undefined ? { code: startFailure.exitCode } : {}),
                  ...(startFailure.signal !== undefined ? { signal: startFailure.signal } : {}),
                },
              };
            } else {
              forwarder.service = {
                release: cfg.release, port: web.port, command: web.command, cwd: web.cwd, env: web.env,
                state: 'running', health: startPolls > 0 ? 'starting' : 'healthy', consecutiveFailures: 0,
              };
            }
          } else {
            forwarder.ports.add(web.port);
          }
          exec.stdout(JSON.stringify({
            port: web.port,
            state: 'starting',
            ingress: { port: web.port, listenPort: 7421, pubKey: forwarder.pubKey, ports: [...forwarder.ports] },
          }));
          exec.exit(0);
        })();
        return;
      }
      if (exec.command[2] === 'service-logs') {
        assert.deepEqual(exec.command.slice(0, 3), ['/.orbit/init', 'ctl', 'service-logs']);
        assert.equal(exec.command[3], '--tail-bytes');
        const all = Buffer.from(appLogs.get(exec.pod) ?? '');
        const data = all.subarray(Math.max(0, all.length - Number(exec.command[4])));
        exec.stdout(JSON.stringify({ data: data.toString('utf8'), startOffset: all.length - data.length, nextOffset: all.length, oldestOffset: 0, endOffset: all.length, truncated: false }));
        return exec.exit(0);
      }
      if (exec.command[2] === 'unmount') {
        // The one other thing the manager runs: the unmount of a mount whose session ended.
        assert.deepEqual(exec.command.slice(0, 2), ['/.orbit/init', 'ctl']);
        assert.equal(exec.command.length, 4, 'ctl unmount <id>');
        const mountId = exec.command[3];
        unmounts.push({ pod: exec.pod, mountId });
        const played = supervisors.get(exec.pod);
        if (played?.unmountExitCode !== undefined) return exec.exit(played.unmountExitCode);
        if (!played?.mounts?.some((m) => m.id === mountId)) return exec.exit(125);
        played.mounts = played.mounts.filter((m) => m.id !== mountId);
        return exec.exit(0);
      }
      if (exec.command[0] === '/.orbit/orbit-emu-init') {
        assert.deepEqual(exec.command.slice(1), ['ctl', 'status']);
        exec.stdout(JSON.stringify({ phase: 'ready', ready: true, profile: 'api36-phone' }));
        return exec.exit(0);
      }
      if (exec.command[0] === WINDOWS_INIT) {
        assert.deepEqual(exec.command.slice(1), ['ctl', 'status']);
        exec.stdout(JSON.stringify({ phase: 'ready', ready: true, profile: 'win11-dev' }));
        return exec.exit(0);
      }
      assert.deepEqual(exec.command, ['/.orbit/init', 'ctl', 'status'], "the manager runs only the supervisor's status, unmount, expose, unexpose, configure-service and service-logs");
      const {
        exitCode,
        unmountExitCode: _unmountExitCode,
        exposeRefusal: _exposeRefusal,
        previewStartFailure: _previewStartFailure,
        previewStartPolls: _previewStartPolls,
        previewLogs: _previewLogs,
        onServiceStatusPoll,
        configureDelayMs: _configureDelayMs,
        onConfigureService: _onConfigureService,
        legacyPreviewSupervisor,
        ...status
      }: FakeSupervisorStatus = {
        state: 'confined', breaches: [], commandsRunning: 0, commands: [], ...supervisors.get(exec.pod),
      };
      if (exitCode !== undefined) return exec.exit(exitCode);
      const forwarder = forwarderOf(exec.pod);
      const { ports, pubKey, service } = forwarder;
      if (service && !supervisors.get(exec.pod)?.previewStartFailure) {
        forwarder.pollsSeen += 1;
        if (forwarder.pollsLeft > 0) {
          forwarder.pollsLeft -= 1;
          if (forwarder.pollsLeft === 0) service.health = 'healthy';
        }
        onServiceStatusPoll?.(forwarder.pollsSeen, service.release);
      }
      const ingress = ports.size > 0 ? { ingress: { listenPort: 7421, pubKey, ports: [...ports], activeConnections: 0 } } : {};
      const serviceSnapshot = service ? {
        service: {
          configured: true,
          ...(!legacyPreviewSupervisor && service.release ? { release: service.release } : {}),
          state: service.state,
          port: service.port,
          health: service.health,
          consecutiveFailures: service.consecutiveFailures,
          ...(service.lastExit ? { lastExit: service.lastExit } : {}),
        },
      } : {};
      exec.stdout(JSON.stringify({ ...status, ...ingress, ...serviceSnapshot, probeTargets: sandbox.sandboxProbeTargets }));
      exec.exit(0);
    };
  }
  /** How the next canary Pod ends: Succeeded, or Failed with this termination message. */
  const canary: SharedDeployment['canary'] = shared?.canary ?? { outcome: 'pass', pods: [] };
  /** A canary Pod ends as `canary.outcome` says. */
  const endCanary = (name: string) => {
    const failed = canary.outcome !== 'pass';
    cluster.mutate<Pod>('pods', name, (p) => {
      p.status = {
        phase: failed ? 'Failed' : 'Succeeded',
        containerStatuses: [{ name: 'canary', state: { terminated: { exitCode: failed ? 3 : 0, reason: failed ? 'Error' : 'Completed', ...(failed ? { message: canary.outcome } : {}) } } }],
      } as Pod['status'];
    });
  };
  const base = cluster.sandboxClient({ username: sandbox.context.username });
  const kube: SandboxKubeClient = {
    ...base,
    ...(options.kvm && {
      getNode: async (name: string) => ({
        metadata: { name, labels: { 'kubernetes.io/hostname': name, 'kubernetes.io/os': 'linux', 'kubernetes.io/arch': 'amd64' } },
        status: { conditions: [{ type: 'Ready', status: 'True' }], allocatable: { 'devices.kubevirt.io/kvm': String(options.kvmSlots ?? 8) } },
      }),
    }),
    pods: {
      ...base.pods,
      create: async (pod, createOptions) => {
        const made = await base.pods.create(pod, createOptions);
        // A canary Pod the scheduler left unplaced (`cluster.scheduler`) runs nothing, so it does not end (§16.11).
        if (sandboxPodOfName(pod.metadata.name)?.kind === 'canary' && made.spec.nodeName) {
          canary.pods.push(pod.metadata.name);
          if (!canary.kvmHolds || pod.metadata.name.startsWith('sandbox-canary-')) endCanary(pod.metadata.name);
        }
        return made;
      },
    },
  };
  const logs: Array<{ level: 'log' | 'warn' | 'error'; message: string }> = [];
  const log = {
    log: (message: string) => void logs.push({ level: 'log', message }),
    warn: (message: string) => void logs.push({ level: 'warn', message }),
    error: (message: string) => void logs.push({ level: 'error', message }),
  };
  const told: Array<{ accountId: string; sessionId: string; key: string; text: string }> = [];
  const ownerNotices: Array<{ accountId: string; userId: string; title: string; message: string }> = [];
  const notifier: SandboxNotifier = {
    tell: async (accountId, sessionId, key, text) => void told.push({ accountId, sessionId, key, text }),
    tellOwner: async (accountId, userId, { title, message }) => void ownerNotices.push({ accountId, userId, title, message }),
  };
  const now = () => clock.now;
  const macs = new MacHosts(sandbox.macos, { now, log });
  const readiness = enabled ? new SandboxReadiness(db, kube, sandbox, profile.environmentId, { now, log, sleep: () => new Promise((resolve) => setTimeout(resolve, 5)), windowsCanaryPod: buildWindowsCanaryPod, macs }) : null;
  const images: SandboxImageResolver = { resolve: async () => POSTGRES };
  const lifecycle = new SandboxLifecycle(db, kube, profile, images, { now, log, enabled, macs, previewsEnabled: options.previews ?? false, ...(readiness ? { readiness } : {}) });
  const sweep = new SandboxSweep(db, kube, lifecycle, readiness, { now, log, notifier });

  const account = async () => (await db.user.create({ data: { email: `sandbox-sweep-${randomUUID()}@example.invalid`, name: 'sandbox-sweep' } })).id;
  const session = (ownerId: string, runnerId?: string) => parkedSandboxSession(db, ownerId, runnerId);
  const row = async (id: string) => {
    const sandbox = await db.managedSandbox.findUniqueOrThrow({ where: { id } });
    if (!sandbox.pvcName) throw new Error('The Linux sandbox fixture requires a volume.');
    return { ...sandbox, pvcName: sandbox.pvcName };
  };
  const drive = async (id: string, state: ManagedSandboxState, steps = 10) => {
    for (let i = 0; i < steps; i += 1) {
      const now = await row(id);
      if (now.state === state) return now;
      await lifecycle.advance(id);
    }
    const last = await row(id);
    assert.equal(last.state, state, `sandbox ${id} did not reach ${state}: ${last.state} ${last.failure ?? ''}`);
    return last;
  };
  /** A sandbox made and RUNNING, for `sessionId` (null: the owner's own, S17). */
  const running = async (accountId: string, sessionId: string | null, over: Partial<Parameters<SandboxLifecycle['create']>[0]> = {}) => {
    const made = await lifecycle.create({ accountId, createdBySessionId: sessionId, runsForSessionId: sessionId, createdByRunnerId: null, imageRef: 'postgres:17', ...over });
    await drive(made.id, 'UNPACKING');
    await lifecycle.advance(made.id);
    cluster.stopPod(sandboxUnpackPodName(made.id), 0);
    return drive(made.id, 'RUNNING');
  };
  const later = (ms: number) => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  const runPodOf = (id: string) => cluster.object<Pod>('pods', sandboxRunPodName(id));
  /** Run the sweep and wait for a canary it started. */
  const sweepNow = async () => {
    const report = await sweep.sweep();
    await readiness?.canaryRun();
    return report;
  };
  return {
    db, profile, sandbox, cluster, kube, clock, supervisors, unmounts, canary, endCanary, logs, told, ownerNotices, readiness, lifecycle, sweep,
    account, session, row, drive, running, later, runPodOf, sweepNow, forwarderOf,
  };
}

/** Ways a session's run is over that leave its previewed sandbox running (sandbox-sweep.ts, sessionStopsSandbox). */
export const PREVIEW_OUTLIVES: Record<string, Prisma.SessionUpdateInput> = {
  'a failed turn': { finishedAt: new Date(), lastTurnOutcome: 'FAILED' },
  'an engine exit': { finishedAt: new Date(), lastTurnOutcome: 'ANSWERED' },
  'a lost runner': { finishedAt: new Date(), lastTurnOutcome: 'INTERRUPTED' },
  'a stopped run': { finishedAt: new Date(), endReason: 'cancelled' },
  'a stopped run not yet released': { turnState: 'ABANDONED', endReason: 'cancelled' },
  'a move': { finishedAt: new Date(), endReason: 'moved' },
};

/** Ways a session ends that stop its sandbox, previewed or not. */
export const PREVIEW_ENDS_WITH: Record<string, Prisma.SessionUpdateInput> = {
  'filed in Completed': { completedAt: new Date() },
  'filed in Trash': { deletedAt: new Date() },
  'a failed turn, then filed in Completed': { finishedAt: new Date(), lastTurnOutcome: 'FAILED', completedAt: new Date() },
  ...Object.fromEntries(['ended', 'completed', 'deleted', 'task_done', 'task_cancelled'].map((endReason) => [`end reason ${endReason}`, { finishedAt: new Date(), endReason }])),
};

/** A preview route of a sandbox, as its row alone: `revoked` for one an administrator revoked. */
export async function previewRoute(db: PrismaClient, sandboxId: string, revoked = false): Promise<void> {
  await db.managedSandboxRoute.create({ data: { sandboxId, port: 3000, host: `${randomUUID()}.preview.invalid`, revokedAt: revoked ? new Date() : null } });
}
