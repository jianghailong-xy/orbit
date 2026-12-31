import { timingSafeEqual } from 'node:crypto';

import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import { sha256 } from '../common/crypto.util';
import { MachineProtocol } from '../common/machine-protocol';
import { PrismaService } from '../prisma/prisma.service';
import {
  admissionReviewResponse,
  runnerAdmissionClaims,
  decideExposePolicyAdmission,
  decidePodAdmission,
  decidePodExecAdmission,
  decideSandboxPodAdmission,
  decideServiceExecAdmission,
  decideServiceExposePolicyAdmission,
  decideServicePodAdmission,
  decideVolumePoolClaimDelete,
  decideVolumePoolPvUpdate,
  noSandboxesDecision,
  noServicesDecision,
  podImages,
  volumePoolIdsOf,
  type PodAdmissionDecision,
  type PodAdmissionMapping,
  type PodAdmissionPolicy,
  type PodAdmissionRequest,
  type VolumeAdmissionRequest,
  type VolumePoolAdmissionRow,
} from './managed-runner-admission';
import type { PersistentVolume } from './kube-client';
import { MANAGED_RUNNER_GATE, managedRunnerDisabledError, type ManagedRunnerGate } from './managed-runner-gate';
import { MANAGED_RUNNER_PREVIEW_GATE, MANAGED_RUNNER_PREVIEW_OFF, type ManagedRunnerPreviewGate } from './managed-runner-preview-gate';
import { SANDBOX_NAMESPACE, SERVICE_NAMESPACE, type ManagedRunnerProfile } from './managed-runner-profile';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from './managed-runner-runtime';
import { runnerIdOfManagedPvc, volumePoolIdOfClaim } from './managed-runner-resources';
import { MANAGED_RUNNER_SANDBOX_GATE, MANAGED_RUNNER_SANDBOX_OFF, type ManagedRunnerSandboxGate } from './managed-runner-sandbox-gate';
import { MANAGED_RUNNER_SERVICES_GATE, MANAGED_RUNNER_SERVICES_OFF, accountServicesEnabled, type ManagedRunnerServicesGate } from './managed-runner-services-gate';
import { sandboxDeploymentId, sandboxPodOfName, WINDOWS_CONTAINER, WINDOWS_INIT } from './managed-sandbox-pods';
import { serviceOfExposePolicy, servicePodOfName } from './managed-service-pods';
import { isWindowsSandboxPath } from './windows-sandbox-path';

const WINDOWS_EXEC_REFUSED: PodAdmissionDecision = { allowed: false, code: 'WINDOWS_EXEC_REFUSED', message: 'The sandbox does not authorize this command.' };
import { managedRunnerUnavailableReason } from './managed-runner-status';
import { decideMountPeerPolicyAdmission, sandboxOfMountPeerPolicy, type PolicyAdmissionRequest } from './sandbox-mount-direct';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { accountPreviewsEnabled, sandboxOfExposePolicy } from './sandbox-preview';
import { serviceVolume } from './service-components';

/** A server running managed runners on Docker has no Kubernetes admission webhook to answer. */
export const MANAGED_RUNNER_ADMISSION_NOT_APPLICABLE = 'MANAGED_RUNNER_ADMISSION_NOT_APPLICABLE';

function admissionNotApplicable(): NotFoundException {
  return new NotFoundException({
    code: MANAGED_RUNNER_ADMISSION_NOT_APPLICABLE,
    message: 'This server runs managed runners on Docker, not Kubernetes: it answers no Pod admission review.',
  });
}

/**
 * Who may call the admission webhook: the Kubernetes API server of the managed environment, with the
 * bearer token the profile holds the hash of (`admission.webhookTokenSha256`; the API server sends
 * it through its AdmissionConfiguration kubeconfig). Off, the route answers as a server without the
 * feature, 404; enabled without a valid profile, 503; enabled on Docker, 404
 * MANAGED_RUNNER_ADMISSION_NOT_APPLICABLE, before any token is looked at — there is no Kubernetes
 * profile, and no Pod of this server's to admit. The webhook is installed with `failurePolicy: Fail`,
 * so every one of these answers — like a timeout, a database error or Orbit being down — refuses
 * the Pod.
 */
@Injectable()
export class ManagedRunnerAdmissionGuard implements CanActivate {
  constructor(
    @Inject(MANAGED_RUNNER_GATE) private readonly gate: ManagedRunnerGate,
    @Inject(MANAGED_RUNNER_RUNTIME) private readonly runtime: ManagedRunnerRuntime | null,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.gate.enabled) throw managedRunnerDisabledError();
    if (!this.runtime?.available) throw new ServiceUnavailableException(managedRunnerUnavailableReason());
    if (this.runtime.profile.backend === 'docker') throw admissionNotApplicable();
    const header: string | undefined = context.switchToHttp().getRequest().headers?.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    const presented = Buffer.from(token ? sha256(token) : '', 'utf8');
    const expected = Buffer.from(this.runtime.profile.admission.webhookTokenSha256, 'utf8');
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
      throw new UnauthorizedException('the managed runner admission webhook needs its bearer token');
    }
    return true;
  }
}

/**
 * What the API server posts: an AdmissionReview. Its ids are Kubernetes UIDs and object names, never
 * Orbit's public ids, so no field of it is decoded.
 */
export interface AdmissionReviewBody {
  apiVersion?: unknown;
  kind?: unknown;
  request?: Record<string, unknown> | null;
}

/** The AdmissionReview body, checked only as far as the decision depends on it. */
function admissionRequest(review: AdmissionReviewBody | null | undefined): PodAdmissionRequest {
  const request = review?.request;
  if (review?.kind !== 'AdmissionReview' || review.apiVersion !== 'admission.k8s.io/v1' || !request || typeof request !== 'object') {
    throw new BadRequestException('expected an admission.k8s.io/v1 AdmissionReview with a request');
  }
  if (typeof request.uid !== 'string' || !request.uid || typeof request.operation !== 'string') {
    throw new BadRequestException('the AdmissionReview request needs its uid and operation');
  }
  return request as unknown as PodAdmissionRequest;
}

/**
 * The decision for one request, with each claim it names resolved to its mapping in the database:
 * ownership comes from the mapping, never from the Pod's labels. A failed read throws, which the
 * API server, with `failurePolicy: Fail`, takes as a refusal.
 */
/** What a pool decision reads of a `managed_volume_pool` row of this environment. */
const VOLUME_POOL_ADMISSION_SELECT = {
  id: true, state: true, claimUid: true, pvName: true, pvUid: true, initializedAt: true, runnerId: true,
} as const;

function podAdmissionPolicy(profile: ManagedRunnerProfile): PodAdmissionPolicy {
  return {
    namespace: profile.kubernetes.namespace,
    managerUsername: profile.admission.managerUsername,
    image: profile.runner.image,
    previousImage: profile.runner.previousImage,
    stableImage: profile.runner.stableImage,
    profile,
  };
}

export async function reviewPodAdmission(
  prisma: Pick<PrismaService, 'managedRunner' | 'managedVolumePool'>,
  profile: ManagedRunnerProfile,
  request: PodAdmissionRequest,
): Promise<PodAdmissionDecision> {
  const claims = runnerAdmissionClaims(request);
  const rows = claims.length && request.namespace === profile.kubernetes.namespace
    ? await prisma.managedRunner.findMany({
      where: { clusterKey: profile.clusterKey, namespace: profile.kubernetes.namespace, pvcName: { in: claims } },
      select: {
        ownerId: true,
        runnerId: true,
        generation: true,
        pvcName: true,
        pvcUid: true,
        podUid: true,
        managementState: true,
        resourceOperationKind: true,
        resourceOperationState: true,
        vmShape: true, volumeInitializedAt: true, sizeCpuMillis: true, sizeMemoryMiB: true,
      },
    })
    : [];
  const mappings = new Map<string, PodAdmissionMapping | null>(claims.map((name) => [name, null]));
  for (const row of rows) mappings.set(row.pvcName, row);
  // A pool volume's own claim resolves to its row (docs/managed-runner-volume-pool.md), whether or not the pool is on.
  const poolIds = request.namespace === profile.kubernetes.namespace ? volumePoolIdsOf(request) : [];
  const pooled = poolIds.length
    ? await prisma.managedVolumePool.findMany({
      where: { id: { in: poolIds }, clusterKey: profile.clusterKey, namespace: profile.kubernetes.namespace },
      select: VOLUME_POOL_ADMISSION_SELECT,
    })
    : [];
  const pool = new Map<string, VolumePoolAdmissionRow | null>(poolIds.map((id) => [id, null]));
  for (const row of pooled) pool.set(row.id, row);
  return decidePodAdmission(request, mappings, podAdmissionPolicy(profile), pool);
}

const DELETED_MAPPING_SELECT = { runnerId: true, managementState: true, pvcUid: true, pvUid: true, podUid: true } as const;

/**
 * The guard's second configuration (deploy/managed-runner/admission/volume-pool-admission-webhook.template.json): the
 * manager's claim deletes in the runners' namespace and its PV updates, each with the pool row or the mapping it names
 * resolved in the database — a claim by the id in its name, a PV by its own UID or by the runner's claim it is bound
 * to — never from the object's labels.
 */
export async function reviewVolumePoolAdmission(
  prisma: Pick<PrismaService, 'managedVolumePool' | 'managedRunner'>,
  profile: ManagedRunnerProfile,
  request: VolumeAdmissionRequest,
): Promise<PodAdmissionDecision> {
  const policy = podAdmissionPolicy(profile);
  const location = { clusterKey: profile.clusterKey, namespace: profile.kubernetes.namespace };
  if (request.resource?.resource === 'persistentvolumeclaims') {
    const id = request.userInfo?.username === policy.managerUsername ? volumePoolIdOfClaim(request.name) : null;
    const row = id ? await prisma.managedVolumePool.findFirst({ where: { id, ...location }, select: VOLUME_POOL_ADMISSION_SELECT }) : null;
    const runnerId = request.userInfo?.username === policy.managerUsername ? runnerIdOfManagedPvc(request.name ?? '') : null;
    const mapping = runnerId ? await prisma.managedRunner.findFirst({ where: { runnerId, ...location }, select: DELETED_MAPPING_SELECT }) : null;
    return decideVolumePoolClaimDelete(request, row, policy, mapping);
  }
  if (request.resource?.resource === 'persistentvolumes') {
    const uid = request.userInfo?.username === policy.managerUsername ? request.oldObject?.metadata?.uid : undefined;
    const row = uid ? await prisma.managedVolumePool.findFirst({ where: { pvUid: uid, ...location }, select: VOLUME_POOL_ADMISSION_SELECT }) : null;
    const claim = uid ? (request.oldObject as PersistentVolume).spec?.claimRef?.name : undefined;
    const runnerId = claim ? runnerIdOfManagedPvc(claim) : null;
    const mapping = runnerId ? await prisma.managedRunner.findFirst({ where: { runnerId, ...location, managementState: 'DELETING' }, select: DELETED_MAPPING_SELECT }) : null;
    return decideVolumePoolPvUpdate(request, row, policy, mapping);
  }
  return { allowed: false, code: 'UNEXPECTED_RESOURCE', message: `the volume guard reviews claims and PVs, not ${request.resource?.resource ?? 'nothing'}` };
}

/**
 * The decision for one Pod request in the sandbox namespace (managed-runner-admission.ts,
 * `decideSandboxPodAdmission`), with the row its name points at read from the database: the row, never the Pod,
 * says what the Pod must be. A failed read throws, which the API server, with `failurePolicy: Fail`, takes as a
 * refusal.
 */
export async function reviewSandboxPodAdmission(
  prisma: Pick<PrismaService, 'managedSandbox'>,
  profile: ManagedRunnerProfile,
  gate: Pick<ManagedRunnerSandboxGate, 'enabled'>,
  request: PodAdmissionRequest,
): Promise<PodAdmissionDecision> {
  const sandbox = profile.sandbox!;
  const named = request.operation === 'CREATE' ? sandboxPodOfName(request.object?.metadata?.name ?? request.name) : null;
  const row = named && named.kind !== 'canary'
    ? await prisma.managedSandbox.findUnique({
      where: { id: named.id },
      select: {
        id: true,
        deploymentId: true,
        state: true,
        queuedFrom: true,
        imageRef: true,
        imageDigest: true,
        pvcName: true,
        reservedCpu: true,
        reservedMemoryMiB: true,
        reservedEphemeralMiB: true,
        reservedPods: true, kind: true, androidProfile: true, windowsProfile: true, reservedDiskGiB: true, reservedAttachments: true,
      },
    })
    : null;
  return decideSandboxPodAdmission(request, row, { sandbox, deploymentId: sandboxDeploymentId(profile), enabled: gate.enabled });
}

/**
 * The decision for one NetworkPolicy request of the sandbox manager (sandbox-mount-direct.ts,
 * `decideMountPeerPolicyAdmission`): for a peer policy's create, the sandbox's RUNNING mount and the runner its session
 * is on are read from the database, and the row, never the policy, says whom the policy may let in. A failed read
 * throws, which the API server, with `failurePolicy: Fail`, takes as a refusal.
 */
export async function reviewMountPeerPolicyAdmission(
  prisma: Pick<PrismaService, 'managedSandboxExec'>,
  profile: ManagedRunnerProfile,
  request: PolicyAdmissionRequest,
): Promise<PodAdmissionDecision> {
  const sandbox = profile.sandbox;
  // Only an installed policy configuration sends one; without the profile's sandbox section there is no manager to admit.
  if (!sandbox) return { allowed: false, code: 'NO_SANDBOXES', message: 'this deployment has no sandboxes, so no NetworkPolicy of a sandbox manager is admitted' };
  const deploymentId = sandboxDeploymentId(profile);
  const sandboxId = request.operation === 'CREATE' && request.userInfo?.username === sandbox.context.username
    ? sandboxOfMountPeerPolicy(request.object?.metadata?.name ?? request.name)
    : null;
  const row = sandboxId
    ? await prisma.managedSandboxExec.findFirst({
      where: { sandboxId, state: 'RUNNING', mountMode: { not: null }, sandbox: { deploymentId } },
      select: { sandbox: { select: { deploymentId: true } }, session: { select: { assignedRunnerId: true } } },
    })
    : null;
  return decideMountPeerPolicyAdmission(
    request,
    row ? { deploymentId: row.sandbox.deploymentId, runnerId: row.session?.assignedRunnerId ?? null } : null,
    {
      namespace: sandbox.context.namespace,
      managerUsername: sandbox.context.username,
      deploymentId,
      runnerNamespace: profile.kubernetes.namespace,
      on: sandbox.mountDirect === true,
    },
  );
}

/**
 * The decision for one request of the sandbox manager on an `expose-<id>` NetworkPolicy (`decideExposePolicyAdmission`):
 * for a create, the sandbox and its preview routes are read from the database, and they, never the policy, say whether
 * there is one to admit. A failed read throws, which the API server, with `failurePolicy: Fail`, takes as a refusal.
 */
export async function reviewExposePolicyAdmission(
  prisma: Pick<PrismaService, 'managedSandbox'>,
  profile: ManagedRunnerProfile,
  gate: Pick<ManagedRunnerPreviewGate, 'enabled'>,
  request: PolicyAdmissionRequest,
): Promise<PodAdmissionDecision> {
  const sandbox = profile.sandbox;
  if (!sandbox) return { allowed: false, code: 'NO_SANDBOXES', message: 'this deployment has no sandboxes, so no NetworkPolicy of a sandbox manager is admitted' };
  const deploymentId = sandboxDeploymentId(profile);
  const sandboxId = request.operation === 'CREATE' && request.userInfo?.username === sandbox.context.username
    ? sandboxOfExposePolicy(request.name || request.object?.metadata?.name)
    : null;
  const row = sandboxId
    ? await prisma.managedSandbox.findUnique({
      where: { id: sandboxId, deploymentId },
      select: {
        deploymentId: true, kind: true, state: true,
        account: { select: { preferences: true, user: { select: { preferences: true } } } },
        _count: { select: { routes: { where: { revokedAt: null } } } },
      },
    })
    : null;
  return decideExposePolicyAdmission(
    request,
    row ? { deploymentId: row.deploymentId, kind: row.kind, state: row.state, accountPreviews: accountPreviewsEnabled(row.account), routes: row._count.routes } : null,
    {
      namespace: sandbox.context.namespace,
      managerUsername: sandbox.context.username,
      deploymentId,
      edgeNamespace: sandbox.preview?.edgeNamespace ?? null,
      on: gate.enabled,
    },
  );
}

/** One NetworkPolicy request, by its name: an expose policy's own decision, and the mount's for every other name. */
export async function reviewPolicyAdmission(
  prisma: Pick<PrismaService, 'managedSandbox' | 'managedSandboxExec'>,
  profile: ManagedRunnerProfile,
  gate: Pick<ManagedRunnerPreviewGate, 'enabled'>,
  request: PolicyAdmissionRequest,
): Promise<PodAdmissionDecision> {
  const name = request.name || request.object?.metadata?.name || request.oldObject?.metadata?.name;
  return sandboxOfExposePolicy(name) !== null
    ? reviewExposePolicyAdmission(prisma, profile, gate, request)
    : reviewMountPeerPolicyAdmission(prisma, profile, request);
}

/** Pod admission in `orbit-cloud-services`, backed by the `ManagedService` row in PostgreSQL. */
export async function reviewServicePodAdmission(
  prisma: Pick<PrismaService, 'managedService' | 'managedServiceRelease'>,
  profile: ManagedRunnerProfile,
  gate: Pick<ManagedRunnerServicesGate, 'enabled'>,
  request: PodAdmissionRequest,
): Promise<PodAdmissionDecision> {
  if (!profile.sandbox || !profile.services) return noServicesDecision();
  const named = request.operation === 'CREATE' ? servicePodOfName(request.object?.metadata?.name ?? request.name) : null;
  const row = named
    ? await prisma.managedService.findUnique({
      where: { id: named.id },
      select: {
        id: true,
        deploymentId: true,
        state: true,
        queuedFrom: true,
        pvcName: true,
        folders: true,
        targetReleaseId: true,
        currentReleaseId: true,
        reservedCpu: true,
        reservedMemoryMiB: true,
        reservedEphemeralMiB: true,
        reservedPods: true,
        backupPodClaim: true,
        backupPodWrites: true,
      },
    })
    : null;
  return decideServicePodAdmission(request, row && { ...row, ...await serviceVolume(prisma, row) }, {
    sandbox: profile.sandbox,
    services: profile.services,
    deploymentId: sandboxDeploymentId(profile),
    enabled: gate.enabled,
  });
}

/** `pods/exec` admission for service configuration and sandbox promotion. */
export async function reviewServiceExecAdmission(
  prisma: Pick<PrismaService, 'managedService' | 'managedServiceRelease'>,
  profile: ManagedRunnerProfile,
  gate: Pick<ManagedRunnerServicesGate, 'enabled'>,
  request: PodAdmissionRequest,
): Promise<PodAdmissionDecision> {
  const deploymentId = sandboxDeploymentId(profile);
  const named = request.userInfo?.username === profile.services?.context.username && request.namespace === profile.services?.context.namespace
    ? servicePodOfName(request.name)
    : null;
  const row = named && named.kind !== 'unpack'
    ? await prisma.managedService.findUnique({
      where: { id: named.id },
      select: {
        id: true, deploymentId: true, state: true, podName: true,
        pvcName: true, folders: true, targetReleaseId: true, currentReleaseId: true, backupPodClaim: true,
      },
    })
    : null;
  const volume = row && named?.kind === 'copy' ? await serviceVolume(prisma, row) : undefined;
  return decideServiceExecAdmission(request, row && { ...row, volume }, {
    services: profile.services,
    deploymentId,
    enabled: gate.enabled,
  });
}

/** NetworkPolicy admission for `orbit-service-manager` in `orbit-cloud-services`. */
export async function reviewServiceExposePolicyAdmission(
  prisma: Pick<PrismaService, 'managedService'>,
  profile: ManagedRunnerProfile,
  gate: Pick<ManagedRunnerServicesGate, 'enabled'>,
  request: PolicyAdmissionRequest,
): Promise<PodAdmissionDecision> {
  const services = profile.services;
  if (!services) return noServicesDecision();
  const deploymentId = sandboxDeploymentId(profile);
  const serviceId = request.operation === 'CREATE' && request.userInfo?.username === services.context.username
    ? serviceOfExposePolicy(request.name || request.object?.metadata?.name)
    : null;
  const row = serviceId
    ? await prisma.managedService.findUnique({
      where: { id: serviceId },
      select: {
        deploymentId: true,
        state: true,
        account: { select: { preferences: true, user: { select: { preferences: true } } } },
        _count: { select: { routes: { where: { revokedAt: null } } } },
      },
    })
    : null;
  return decideServiceExposePolicyAdmission(
    request,
    row
      ? {
        deploymentId: row.deploymentId,
        state: row.state,
        accountServices: accountServicesEnabled(row.account),
        routes: row._count.routes,
      }
      : null,
    {
      namespace: services.context.namespace,
      managerUsername: services.context.username,
      deploymentId,
      edgeNamespace: profile.sandbox?.preview?.edgeNamespace ?? null,
      on: gate.enabled,
    },
  );
}

/**
 * POST /api/managed-runner/admission — the single-Pod admission webhook
 * (managed-runner-admission.ts), and with the profile's sandbox section its three sandbox configurations: Pods in the
 * sandbox namespace (`reviewSandboxPodAdmission`), the sandbox manager's `pods/exec` CONNECTs
 * (`decidePodExecAdmission`) and its NetworkPolicy writes (`reviewPolicyAdmission`). Each request goes to the
 * decision its own content names, whichever configuration
 * sent it. Raw ids both ways (`@MachineProtocol()`): the answer echoes the
 * request's `uid` exactly. 200 with `allowed` true or false is a decision; anything else is the
 * webhook failing, which the API server turns into a refusal.
 */
@MachineProtocol()
@UseGuards(ManagedRunnerAdmissionGuard)
@Controller('managed-runner/admission')
@ReadsNeither()
export class ManagedRunnerAdmissionController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(MANAGED_RUNNER_RUNTIME) private readonly runtime: ManagedRunnerRuntime | null,
    @Optional() @Inject(MANAGED_RUNNER_SANDBOX_GATE) private readonly sandboxGate: ManagedRunnerSandboxGate = MANAGED_RUNNER_SANDBOX_OFF,
    @Optional() @Inject(MANAGED_RUNNER_PREVIEW_GATE) private readonly previewGate: ManagedRunnerPreviewGate = MANAGED_RUNNER_PREVIEW_OFF,
    @Optional() @Inject(MANAGED_RUNNER_SERVICES_GATE) private readonly servicesGate: ManagedRunnerServicesGate = MANAGED_RUNNER_SERVICES_OFF,
  ) {}

  private async reviewExec(request: PodAdmissionRequest, profile: ManagedRunnerProfile): Promise<PodAdmissionDecision> {
    const decision = decidePodExecAdmission(request, profile.sandbox);
    const named = sandboxPodOfName(request.name);
    const managerInSandboxes = request.userInfo?.username === profile.sandbox?.context.username && request.namespace === profile.sandbox?.context.namespace;
    // docs/windows-sandbox-design.md §4: exec into a Windows canary, and attach or port-forward to a Windows machine,
    // are refused with the Windows guard's own code.
    if (!decision.allowed && managerInSandboxes && named?.kind === 'canary' && request.name?.startsWith('sandbox-windows-canary-')) return WINDOWS_EXEC_REFUSED;
    if (!decision.allowed && managerInSandboxes && named?.kind === 'run' && request.subResource !== 'exec') {
      const owner = await this.prisma.managedSandbox.findUnique({ where: { id: named.id, deploymentId: sandboxDeploymentId(profile) }, select: { kind: true } });
      return owner?.kind === 'WINDOWS' ? WINDOWS_EXEC_REFUSED : decision;
    }
    if (!decision.allowed || decision.reason !== 'AUTHORIZED') return decision;
    const id = named!.id;
    const row = await this.prisma.managedSandbox.findUnique({
      where: { id, deploymentId: sandboxDeploymentId(profile) }, select: { kind: true, state: true, podName: true, stopReason: true },
    });
    if (!row) return { allowed: false, code: 'NO_SUCH_SANDBOX', message: 'No sandbox owns this Pod.' };
    if (row.kind === 'LINUX') return decision;
    if (row.kind === 'MACOS') return { allowed: false, code: 'NO_SUCH_SANDBOX', message: 'A macOS sandbox runs on a Mac and has no Pod.' };
    if (row.kind === 'WINDOWS') return (await this.windowsExecAllowed(request, id, row)) ? decision : WINDOWS_EXEC_REFUSED;
    const refused: PodAdmissionDecision = { allowed: false, code: 'ANDROID_EXEC_REFUSED', message: 'The device does not authorize this command.' };
    const options = request.object as unknown as { container?: string; tty?: boolean; stdin?: boolean; stdout?: boolean; stderr?: boolean; command?: string[] } | undefined;
    const argv = options?.command;
    if (row.podName !== request.name || options?.container !== 'emulator' || options.tty
        || !options.stdout || !options.stderr || !Array.isArray(argv) || argv.some(arg => typeof arg !== 'string')
        || argv[0] !== '/.orbit/orbit-emu-init' || argv[1] !== 'ctl') return refused;
    if (argv[2] === 'status' && argv.length === 3 && !options.stdin && ['STARTING', 'RUNNING', 'STOPPING'].includes(row.state)) return decision;
    if (argv[2] === 'screenshot' && argv.length === 3 && !options.stdin && row.state === 'RUNNING') return decision;
    if (argv[2] === 'adb' && argv.length === 6 && options.stdin && row.state === 'RUNNING' && /^[0-9a-f]{32}$/.test(argv[4])
        && ((argv[3] === 'open' && argv[5] === '0') || (argv[3] === 'resume' && /^\d+$/.test(argv[5]) && Number.isSafeInteger(Number(argv[5]))))) return decision;
    if (argv[2] === 'reset' && argv.length === 4 && !options.stdin && /^[0-9a-f]{32}$/.test(argv[3])
        && row.state === 'STOPPING' && row.stopReason === null) {
      const pending = await this.prisma.managedSandboxExec.findFirst({ where: { sandboxId: id, state: 'RUNNING', commandId: 'reset-' + argv[3] }, select: { id: true } });
      if (pending) return decision;
    }
    return refused;
  }

  /**
   * The Windows exec allowlist (docs/windows-sandbox-design.md §4): the live run Pod, container `vm`, no TTY, stdout
   * and stderr on, and exactly one `orbit-win-init ctl` argv with the stdin and row state its verb needs. The user's
   * command travels in the first `run` frame, never in the argv, so nothing here is a command of theirs.
   */
  private async windowsExecAllowed(request: PodAdmissionRequest, id: string,
    row: { state: string; podName: string | null; stopReason: string | null }): Promise<boolean> {
    const options = request.object as unknown as { container?: string; tty?: boolean; stdin?: boolean; stdout?: boolean; stderr?: boolean; command?: unknown } | undefined;
    const argv = options?.command;
    if (row.podName !== request.name || options?.container !== WINDOWS_CONTAINER || options.tty || !options.stdout || !options.stderr
        || !Array.isArray(argv) || argv.some(arg => typeof arg !== 'string') || argv[0] !== WINDOWS_INIT || argv[1] !== 'ctl') return false;
    const [verb, ...args] = (argv as string[]).slice(2);
    const stdin = options.stdin === true;
    const live = row.state === 'SEEDING' || row.state === 'RUNNING';
    const commandId = (value: string | undefined) => value !== undefined && /^[0-9a-f]{16}$/.test(value);
    const offset = (value: string | undefined) => value !== undefined && /^\d{1,16}$/.test(value) && Number.isSafeInteger(Number(value));
    switch (args.length === 0 ? verb : `${verb}/${args.length}`) {
      case 'status': return !stdin && ['STARTING', 'SEEDING', 'RUNNING', 'STOPPING'].includes(row.state);
      case 'screenshot': return !stdin && row.state === 'RUNNING';
      case 'run/1': return stdin && live && args[0] === '--frames';
      case 'attach/3': return stdin && live && args[0] === '--frames' && commandId(args[1]) && offset(args[2]);
      case 'kill/1': return !stdin && live && commandId(args[0]);
      case 'tar-in/1': return stdin && live && isWindowsSandboxPath(args[0]);
      case 'tar-out/1': return !stdin && live && isWindowsSandboxPath(args[0]);
      case 'reset/1': {
        if (stdin || !/^[0-9a-f]{32}$/.test(args[0]) || row.state !== 'STOPPING' || row.stopReason !== null) return false;
        return !!await this.prisma.managedSandboxExec.findFirst({ where: { sandboxId: id, state: 'RUNNING', commandId: 'reset-' + args[0] }, select: { id: true } });
      }
      default: return false;
    }
  }

  /** Every refusal is said here: the API server keeps no record of who was refused or why. */
  log: Pick<Logger, 'log' | 'warn'> = new Logger('ManagedRunnerAdmission');

  @Post()
  @HttpCode(200)
  async review(@Body() body: AdmissionReviewBody) {
    const request = admissionRequest(body);
    const runtime = this.runtime;
    if (!runtime?.available) throw new ServiceUnavailableException(managedRunnerUnavailableReason());
    if (runtime.profile.backend === 'docker') throw admissionNotApplicable();
    const profile = runtime.profile;
    const isServiceManager = Boolean(profile.services && request.userInfo?.username === profile.services.context.username);
    const decision = request.operation === 'CONNECT'
      ? isServiceManager
        ? await reviewServiceExecAdmission(this.prisma, profile, this.servicesGate, request)
        : await this.reviewExec(request, profile)
      : request.resource?.resource === 'networkpolicies'
        ? isServiceManager
          ? await reviewServiceExposePolicyAdmission(this.prisma, profile, this.servicesGate, request as unknown as PolicyAdmissionRequest)
          : await reviewPolicyAdmission(this.prisma, profile, this.previewGate, request as unknown as PolicyAdmissionRequest)
        : request.resource?.resource === 'persistentvolumeclaims' || request.resource?.resource === 'persistentvolumes'
          ? await reviewVolumePoolAdmission(this.prisma, profile, request as unknown as VolumeAdmissionRequest)
        : profile.services && request.namespace === profile.services.context.namespace
          ? await reviewServicePodAdmission(this.prisma, profile, this.servicesGate, request)
          : request.namespace === SERVICE_NAMESPACE
            ? noServicesDecision()
        : profile.sandbox && request.namespace === profile.sandbox.context.namespace
          ? await reviewSandboxPodAdmission(this.prisma, profile, this.sandboxGate, request)
          : request.namespace === SANDBOX_NAMESPACE
            ? noSandboxesDecision()
            : await reviewPodAdmission(this.prisma, profile, request);
    if (!decision.allowed) this.sayRefusal(request, decision, profile.runner.image);
    return admissionReviewResponse(request.uid, decision);
  }

  /**
   * A dry run is the manager's own probe, which the guard must refuse (`requireInstanceGuard`), so it is
   * said quietly; any other refusal is a warning.
   */
  private sayRefusal(request: PodAdmissionRequest, decision: { code: string; message: string }, pinned: string): void {
    const pod = request.object ?? request.oldObject;
    const name = request.name || pod?.metadata?.name || '(unnamed)';
    const kind = ({ networkpolicies: 'NetworkPolicy', persistentvolumeclaims: 'PersistentVolumeClaim', persistentvolumes: 'PersistentVolume' } as Record<string, string>)[request.resource?.resource ?? ''] ?? 'Pod';
    const line = `refused ${request.operation}${request.subResource ? ` ${request.subResource}` : ''}${request.dryRun ? ' (dry run)' : ''}`
      + ` of ${kind} ${request.namespace ? `${request.namespace}/` : ''}${name} by ${request.userInfo?.username ?? '(unknown)'}: ${decision.code}: ${decision.message}`
      + (kind === 'Pod' ? ` (images ${podImages(pod).join(', ') || 'none'}; pinned ${pinned})` : '');
    if (request.dryRun) this.log.log(line);
    else this.log.warn(line);
  }
}
