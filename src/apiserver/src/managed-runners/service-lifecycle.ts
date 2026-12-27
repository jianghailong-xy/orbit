import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import type { ManagedService, ManagedServiceRelease, ManagedServiceStopReason, Prisma, PrismaClient } from '@prisma/client';

import { redactSecrets } from '../common/secret-redaction';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { KubeApiError, sandboxPodState, type KubeExec, type KubeResource, type Pod, type SandboxKubeClient } from './kube-client';
import { accountServicesEnabled } from './managed-runner-services-gate';
import type { ManagedRunnerSandboxProfile } from './managed-runner-profile';
import { SANDBOX_DEPLOYMENT_LABEL } from './managed-sandbox-pods';
import {
  buildServiceCopyPod, buildServiceExposePolicy, buildServiceRunPod, buildServiceUnpackPod,
  SERVICE_APP_LABEL_VALUE, SERVICE_CONFIGURE_COMMAND, SERVICE_COPY_CONTAINER, SERVICE_EXPORT_COMMAND, SERVICE_ID_LABEL,
  SERVICE_IMPORT_COMMAND, SERVICE_LOGS_COMMAND_PREFIX, SERVICE_RUN_CONTAINER, serviceCopyPodName, serviceExposePolicyName,
  servicePvcName, serviceRunPodName, serviceUnpackPodName,
} from './managed-service-pods';
import { lockSandboxAccount } from './managed-sandbox-capacity';
import { checkedPublicPreviewMinutes, PREVIEW_INGRESS_PORT, PREVIEW_PUBLIC_OFF, previewHost, publicPreviewsEnabled } from './sandbox-preview';
import { quotaRefused } from './sandbox-queue';
import type { SandboxImageResolver } from './sandbox-registry';
import { sandboxSizes } from './sandbox-sizes';
import { isValidServiceSecretName } from './service-secret-crypto';
import { ServiceSecretStore } from './service-secret-store';
import { isServiceCpuMillis, largestServiceCpuMillis, maxServicesPerAccount, SERVICE_ACCOUNT_CAP, SERVICE_MAX_CPU_MILLIS } from './service-admin-setting';

export { SERVICE_ACCOUNT_CAP, SERVICE_MAX_CPU_MILLIS };
export const SERVICE_RETRY_AFTER_SECONDS = 5;
export const SERVICE_LOGS_DEFAULT_LIMIT = 64 * 1024;
export const SERVICE_LOGS_MAX_LIMIT = 256 * 1024;
const SERVICE_LOGS_MAX_TAIL = 10_000;
const CRASH_WINDOW_MS = 10 * 60_000;
const START_TIMEOUT_MS = 5 * 60_000;
const COPY_TIMEOUT_MS = 4 * 60_000;
const QUEUE_RETRY_MS = 30_000;
const SERVICE_LOCK_NAMESPACE = 2446;
const logger = new Logger('ServiceLifecycle');

export interface ServiceLogsOptions {
  offset?: number;
  tail?: number;
  tailBytes?: number;
  limit?: number;
}

export interface ServiceLogsResult {
  startOffset: number;
  nextOffset: number;
  oldestOffset: number;
  endOffset: number;
  truncated: boolean;
  hasMore: boolean;
  data: string;
}

type Source = { sandboxId: string } | { image: string };
type ServiceSource = Pick<ManagedService, 'sourceKind' | 'sourceSandboxId' | 'imageRef' | 'imageDigest'>;
type Caller = { accountId: string; sessionId?: string };
type ReleaseInput = { from: Source; command: string; port: number; healthPath?: string | null };
type CreateInput = ReleaseInput & {
  name: string;
  purpose?: string;
  cpuMillis?: number;
  requiredSecrets?: string[];
  visibility?: 'OWNER' | 'PUBLIC';
  /** True only when the account owner's interactive LOGIN session requests public access directly. */
  ownerDirectPublic?: boolean;
  publicMinutes?: number;
};
type Options = {
  enabled: boolean;
  allowlist?: ReadonlySet<string>;
  now?: () => Date;
  notifyCrashLoop?: (row: ManagedService) => Promise<void>;
};
type OwnedObject = { metadata: { uid?: string; name?: string; deletionTimestamp?: string; labels?: Record<string, string> } };

class ServiceStepFailure extends Error {}

export class ServiceLifecycle {
  readonly secrets: ServiceSecretStore;
  readonly enabled: boolean;
  readonly now: () => Date;

  constructor(
    readonly db: PrismaClient,
    readonly kube: SandboxKubeClient,
    private readonly sourceKube: SandboxKubeClient,
    private readonly sandbox: ManagedRunnerSandboxProfile,
    readonly deploymentId: string,
    private readonly images: SandboxImageResolver,
    private readonly options: Options,
  ) {
    this.secrets = new ServiceSecretStore(db);
    this.enabled = options.enabled;
    this.now = options.now ?? (() => new Date());
  }

  async create(caller: Caller, input: CreateInput): Promise<ManagedService> {
    await this.requireEligible(this.db, caller.accountId);
    const name = input.name.trim();
    if (!name || name.length > 63) throw new BadRequestException('Service names must be 1 to 63 characters.');
    const cpu = input.cpuMillis ?? 250;
    const largestCpu = await largestServiceCpuMillis(this.db);
    if (!isServiceCpuMillis(cpu) || (largestCpu !== null && cpu > largestCpu)) {
      throw new BadRequestException(
        largestCpu === null
          ? 'Service CPU must be at least 0.25 cores in steps of 0.25.'
          : `Service CPU must be between 0.25 and ${largestCpu / 1000} cores in steps of 0.25.`,
      );
    }
    const requiredSecrets = [...new Set(input.requiredSecrets ?? [])];
    if (requiredSecrets.some((name) => !isValidServiceSecretName(name))) throw new BadRequestException('A required secret name is invalid.');
    const wantsPublic = input.visibility === 'PUBLIC';
    if (wantsPublic && !(await publicPreviewsEnabled(this.db))) {
      throw new ForbiddenException({
        code: PREVIEW_PUBLIC_OFF,
        message: 'Public previews and services are off on this Orbit server. Create the service with owner-only visibility instead.',
      });
    }
    const directPublicUntil = wantsPublic && input.ownerDirectPublic
      ? new Date(this.now().getTime() + checkedPublicPreviewMinutes(input.publicMinutes) * 60_000)
      : null;
    const release = await this.releaseInput(caller, input);
    const id = randomUUID();
    const preview = this.sandbox.preview!;
    try {
      return await withTransactionRetry(this.db, async (tx) => {
        await lockSandboxAccount(tx, caller.accountId);
        await this.requireEligible(tx, caller.accountId);
        const where = { accountId: caller.accountId, deletedAt: null };
        const cap = await maxServicesPerAccount(tx);
        if (cap !== null && (await tx.managedService.count({ where })) >= cap) {
          throw new ConflictException({
            code: 'SERVICE_ACCOUNT_CAP',
            message: cap === 3
              ? 'This account already has three hosted services.'
              : `This account already has ${cap} hosted service${cap === 1 ? '' : 's'}.`,
          });
        }
        return tx.managedService.create({ data: {
          id, ...release, name, purpose: input.purpose, accountId: caller.accountId, deploymentId: this.deploymentId,
          state: requiredSecrets.length ? 'AWAITING_SECRETS' : 'PROVISIONING',
          pvcName: servicePvcName(id), cpu, memoryMiB: cpu / 250 * 1024, diskGiB: cpu / 250 * 4,
          requiredSecrets, createdBySessionId: caller.sessionId,
          releases: { create: { ...release, sequence: 1, createdBySessionId: caller.sessionId } },
          routes: { create: directPublicUntil
            ? {
                host: previewHost(id, input.port, preview.domain), port: input.port,
                visibility: 'PUBLIC', publicUntil: directPublicUntil, pendingPublicApproval: false,
                createdBySessionId: caller.sessionId,
              }
            : {
                host: previewHost(id, input.port, preview.domain), port: input.port,
                visibility: 'OWNER', pendingPublicApproval: wantsPublic,
                createdBySessionId: caller.sessionId,
              } },
        } });
      }, loggedRetry(logger, 'services.create'));
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') throw new ConflictException('A hosted service already has that name.');
      throw error;
    }
  }

  async deploy(caller: Caller, id: string, input: Omit<ReleaseInput, 'port' | 'command'> & { command?: string }): Promise<ManagedService> {
    await this.requireEligible(this.db, caller.accountId);
    const original = await this.owned(caller, id);
    const next = await this.releaseInput(caller, {
      ...input, port: original.port, command: input.command ?? original.command,
      healthPath: input.healthPath === undefined ? original.healthPath : input.healthPath,
    });
    return this.serial(id, async () => {
      await this.requireEligible(this.db, caller.accountId);
      const row = await this.owned(caller, id);
      if (!['RUNNING', 'STOPPED', 'FAILED', 'CRASH_LOOP'].includes(row.state)) {
        throw new ConflictException('The hosted service is already changing state.');
      }
      return withTransactionRetry(this.db, async (tx) => {
        const last = await tx.managedServiceRelease.findFirstOrThrow({ where: { serviceId: id }, orderBy: { sequence: 'desc' } });
        await tx.managedServiceRelease.create({ data: {
          ...next, serviceId: id, sequence: last.sequence + 1, createdBySessionId: caller.sessionId,
        } });
        // Close the authorize gate before touching the old Pod or its volume.
        return tx.managedService.update({ where: { id, state: row.state, stopReason: row.stopReason }, data: {
          ...next, state: 'DEPLOYING', failure: null, stopReason: null, stoppedAt: null,
          crashCount: 0, crashWindowStartedAt: null, podFailureTimes: [], stateDeadlineAt: null,
        } });
      }, loggedRetry(logger, 'services.deploy'));
    });
  }

  async stop(caller: Caller, id: string, reason: 'OWNER' | 'AGENT' | 'ADMIN' = 'OWNER'): Promise<ManagedService> {
    return this.serial(id, async () => {
      const row = await this.owned(caller, id);
      await this.requestStop(row, reason);
      return this.db.managedService.findUniqueOrThrow({ where: { id } });
    });
  }

  async startService(caller: Caller, id: string): Promise<ManagedService> {
    await this.requireEligible(this.db, caller.accountId);
    return this.serial(id, async () => {
      await this.requireEligible(this.db, caller.accountId);
      const row = await this.owned(caller, id);
      if (!['STOPPED', 'FAILED', 'CRASH_LOOP'].includes(row.state)) {
        throw new ConflictException('The hosted service must be stopped, failed, or in crash loop to start.');
      }
      const missing = await this.missingRequiredSecrets(row);
      return withTransactionRetry(this.db, async (tx) => {
        const latest = await tx.managedServiceRelease.findFirst({ where: { serviceId: id }, orderBy: { sequence: 'desc' } });
        if (latest && latest.state === 'FAILED') {
          await tx.managedServiceRelease.update({
            where: { id: latest.id },
            data: { state: latest.filesystemReadyAt ? 'DEPLOYING' : 'PENDING', endedAt: null, failure: null },
          });
        }
        return tx.managedService.update({
          where: { id, state: row.state, stopReason: row.stopReason },
          data: {
            state: missing ? 'AWAITING_SECRETS' : 'DEPLOYING',
            failure: null, stopReason: null, stoppedAt: null,
            crashCount: 0, crashWindowStartedAt: null, podFailureTimes: [], stateDeadlineAt: null,
          },
        });
      }, loggedRetry(logger, 'services.start'));
    });
  }

  async restart(caller: Caller, id: string): Promise<ManagedService> {
    await this.requireEligible(this.db, caller.accountId);
    return this.serial(id, async () => {
      await this.requireEligible(this.db, caller.accountId);
      const row = await this.owned(caller, id);
      if (['STOPPED', 'FAILED', 'CRASH_LOOP'].includes(row.state)) {
        const missing = await this.missingRequiredSecrets(row);
        return withTransactionRetry(this.db, async (tx) => {
          const latest = await tx.managedServiceRelease.findFirst({ where: { serviceId: id }, orderBy: { sequence: 'desc' } });
          if (latest && latest.state === 'FAILED') {
            await tx.managedServiceRelease.update({
              where: { id: latest.id },
              data: { state: latest.filesystemReadyAt ? 'DEPLOYING' : 'PENDING', endedAt: null, failure: null },
            });
          }
          return tx.managedService.update({
            where: { id, state: row.state, stopReason: row.stopReason },
            data: {
              state: missing ? 'AWAITING_SECRETS' : 'DEPLOYING',
              failure: null, stopReason: null, stoppedAt: null,
              crashCount: 0, crashWindowStartedAt: null, podFailureTimes: [], stateDeadlineAt: null,
            },
          });
        }, loggedRetry(logger, 'services.restart'));
      }
      if (row.state !== 'RUNNING') {
        throw new ConflictException('The hosted service is already changing state.');
      }
      const missing = await this.missingRequiredSecrets(row);
      await this.removePod(serviceRunPodName(row.id), row);
      return withTransactionRetry(this.db, async (tx) => {
        await this.endRun(row, this.now(), tx);
        await tx.managedSandboxRoute.updateMany({
          where: { serviceId: row.id },
          data: { peerPublicKey: null, peerRunStartedAt: null },
        });
        return tx.managedService.update({
          where: { id, state: row.state, stopReason: row.stopReason },
          data: {
            state: missing ? 'AWAITING_SECRETS' : 'DEPLOYING',
            podName: null, podUid: null, runStartedAt: null,
            failure: null, stopReason: null, stoppedAt: null,
            crashCount: 0, crashWindowStartedAt: null, podFailureTimes: [], stateDeadlineAt: null,
          },
        });
      }, loggedRetry(logger, 'services.restart'));
    });
  }

  async delete(caller: Caller, id: string, reason: 'OWNER' | 'AGENT' | 'ADMIN' = 'OWNER'): Promise<ManagedService> {
    return this.serial(id, async () => {
      const row = await this.owned(caller, id);
      const deleting = await this.db.managedService.update({
        where: { id: row.id, stopReason: row.stopReason },
        data: { state: 'DELETED', stopReason: reason },
      });
      await this.finishStop(deleting);
      return this.db.managedService.findUniqueOrThrow({ where: { id } });
    });
  }

  async logs(caller: Caller, id: string, opts: ServiceLogsOptions = {}): Promise<ServiceLogsResult> {
    const row = await this.owned(caller, id);
    const { args, limit } = buildServiceLogsArgs(opts);
    const empty: ServiceLogsResult = {
      startOffset: 0, nextOffset: 0, oldestOffset: 0, endOffset: 0,
      truncated: false, hasMore: false, data: '',
    };
    if (!row.podName || (row.state !== 'RUNNING' && row.state !== 'DEPLOYING')) {
      return empty;
    }
    const pod = await this.findPod(serviceRunPodName(row.id), row);
    if (!pod || !podReady(pod)) return empty;
    const out: Buffer[] = [];
    let outputBytes = 0;
    const maxRawBytes = SERVICE_LOGS_MAX_LIMIT + 64 * 1024;
    const exec = await this.kube.exec(serviceRunPodName(row.id), {
      command: [...SERVICE_LOGS_COMMAND_PREFIX, ...args],
      container: SERVICE_RUN_CONTAINER,
      stdin: false,
      onStdout: (chunk) => {
        if (outputBytes >= maxRawBytes) return;
        const take = chunk.subarray(0, maxRawBytes - outputBytes);
        outputBytes += take.length;
        out.push(take);
      },
    });
    void exec.done.catch(() => undefined);
    let parsed: Partial<ServiceLogsResult>;
    try {
      const done = await within(exec.done, 15_000);
      if (done.exitCode !== 0 || out.length === 0) return empty;
      parsed = JSON.parse(Buffer.concat(out).toString('utf8')) as Partial<ServiceLogsResult>;
    } catch {
      return empty;
    } finally {
      exec.close();
    }
    let data = typeof parsed.data === 'string' ? parsed.data : '';
    let truncated = Boolean(parsed.truncated);
    if (Buffer.byteLength(data, 'utf8') > limit) {
      data = Buffer.from(data, 'utf8').subarray(0, limit).toString('utf8');
      truncated = true;
    }
    const literals = await this.secretRedactionLiterals({ serviceId: row.id, ownerId: row.accountId });
    const scrubbed = redactSecrets(data, { literals }).text;
    return {
      startOffset: typeof parsed.startOffset === 'number' ? parsed.startOffset : 0,
      nextOffset: typeof parsed.nextOffset === 'number' ? parsed.nextOffset : 0,
      oldestOffset: typeof parsed.oldestOffset === 'number' ? parsed.oldestOffset : 0,
      endOffset: typeof parsed.endOffset === 'number' ? parsed.endOffset : 0,
      truncated,
      hasMore: Boolean(parsed.hasMore),
      data: scrubbed,
    };
  }

  private async secretRedactionLiterals(input: { serviceId: string; ownerId: string }): Promise<string[]> {
    const metadata = await this.secrets.listSecrets(input);
    if (metadata.length === 0) return [];
    let secrets: Record<string, string>;
    try {
      secrets = await this.secrets.decryptForSupervisor(input);
    } catch {
      return [];
    }
    const literals: string[] = [];
    for (const raw of Object.values(secrets)) {
      if (!raw) continue;
      literals.push(raw);
      for (const line of raw.split(/\r?\n/)) {
        if (line.length >= 4) literals.push(line);
      }
      const buf = Buffer.from(raw, 'utf8');
      literals.push(buf.toString('base64'));
      literals.push(buf.toString('base64url'));
      literals.push(buf.toString('hex'));
      literals.push(buf.toString('hex').toUpperCase());
      const urlEncoded = encodeURIComponent(raw);
      if (urlEncoded !== raw) literals.push(urlEncoded);
    }
    return literals;
  }

  async deleteAccount(accountId: string): Promise<void> {
    const rows = await this.db.managedService.findMany({
      where: { accountId, deploymentId: this.deploymentId, deletedAt: null }, select: { id: true },
    });
    for (const { id } of rows) {
      await this.serial(id, async () => {
        const row = await this.db.managedService.findUnique({ where: { id } });
        if (!row || row.deletedAt) return;
        await this.requestStop(row, 'ACCOUNT_DELETED');
      });
    }
  }

  /** Each pass resumes from the release's committed filesystem checkpoint and the observed Pod identity. */
  async advance(id: string): Promise<void> {
    const crashed = await this.serial(id, async () => {
      const row = await this.db.managedService.findUnique({
        where: { id, deploymentId: this.deploymentId, deletedAt: null },
        include: { account: { select: ELIGIBLE_ACCOUNT_SELECT } },
      });
      if (!row) return;
      if (row.stopReason === 'ACCOUNT_DELETED' || row.stopReason === 'ACCOUNT_DISABLED' || row.state === 'DELETED') return this.finishStop(row);
      if (this.accountDisabled(row.account)) return this.requestStop(row, 'ACCOUNT_DISABLED');
      if (row.state === 'STOPPING') return this.finishStop(row);
      if (!this.enabled || !accountServicesEnabled(row.account) || !this.allowed(row.account)) {
        if (['STOPPED', 'CRASH_LOOP', 'FAILED'].includes(row.state)) return;
        return this.requestStop(row, this.enabled ? 'TURNED_OFF_IN_SETTINGS' : 'SWITCHED_OFF');
      }
      if (row.state === 'RUNNING') {
        if (await this.missingRequiredSecrets(row)) return this.setAwaitingSecrets(row);
        const pod = await this.kube.pods.get(serviceRunPodName(row.id));
        if (this.podLost(pod, row.podUid)) return this.recordLoss(row, pod);
        return;
      }
      if (['STOPPED', 'CRASH_LOOP', 'FAILED'].includes(row.state)) return;
      if (row.state === 'QUEUED' && row.queuedAt && this.now().getTime() - row.queuedAt.getTime() < QUEUE_RETRY_MS) return;
      try {
        await this.start(row);
      } catch (error) {
        if (quotaRefused(error)) {
          await this.db.managedService.update({ where: { id }, data: {
            state: 'QUEUED', queuedFrom: row.queuedFrom ?? (row.state === 'PROVISIONING' ? 'PROVISIONING' : 'DEPLOYING'),
            queuedAt: this.now(), stateDeadlineAt: null,
          } });
        } else if (error instanceof ServiceStepFailure || (error instanceof KubeApiError && [400, 403, 422].includes(error.status))) {
          // Never publish raw exec output or kube errors (the payload may include user material).
          const failure = error instanceof ServiceStepFailure ? error.message : 'Kubernetes refused the hosted service resources.';
          const failed = await this.db.managedService.update({ where: { id }, data: { failure } });
          await this.requestStop(failed, null);
        } else {
          throw error;
        }
      }
    });
    if (crashed) await this.options.notifyCrashLoop?.(crashed);
  }

  private async start(row: ManagedService): Promise<void> {
    const release = await this.db.managedServiceRelease.findFirstOrThrow({
      where: { serviceId: row.id }, orderBy: { sequence: 'desc' },
    });
    const secretInput = { serviceId: row.id, ownerId: row.accountId };
    if (await this.missingRequiredSecrets(row)) {
      if (row.state !== 'AWAITING_SECRETS' || row.podName) await this.setAwaitingSecrets(row);
      return;
    }

    if (release.state === 'PENDING' || row.state === 'AWAITING_SECRETS') {
      // A deploy may still have a healthy old Pod. Its PVC is never replaced.
      if (!(await this.removePod(serviceRunPodName(row.id), row))) return;
      await this.endRun(row);
    }
    if (release.state === 'PENDING') {
      const existing = await this.claim(row);
      if (!(await this.detached(existing?.spec.volumeName))) return;
    }

    row = await this.db.managedService.update({ where: { id: row.id }, data: {
      state: 'DEPLOYING', queuedFrom: null, queuedAt: null,
      reservedCpu: row.cpu, reservedMemoryMiB: row.memoryMiB,
      reservedDiskGiB: row.diskGiB, reservedPods: 1, reservedAttachments: 1,
      reservedEphemeralMiB: sandboxSizes(this.sandbox).ephemeralMiB,
      stateDeadlineAt: row.stateDeadlineAt ?? new Date(this.now().getTime() + START_TIMEOUT_MS),
    } });
    const currentClaim = await this.claim(row);
    if (!currentClaim && release.filesystemReadyAt) throw new ServiceStepFailure('The hosted service volume is missing.');
    const pvc = currentClaim ?? await this.ensureClaim(row);
    if (pvc.metadata.deletionTimestamp) return;
    if (release.state === 'PENDING') {
      await this.db.$transaction([
        this.db.managedServiceRelease.update({ where: { id: release.id }, data: { state: 'DEPLOYING', startedAt: this.now() } }),
        this.db.managedService.update({ where: { id: row.id }, data: { podName: null, podUid: null } }),
      ]);
      row = { ...row, podName: null, podUid: null };
    }

    if (!release.filesystemReadyAt) {
      await this.populate(row, release);
      return;
    }

    const populated = await this.removePod(serviceUnpackPodName(row.id), row);
    const copied = await this.removePod(serviceCopyPodName(row.id), row);
    if (!populated || !copied) return;
    let pod = await this.findPod(serviceRunPodName(row.id), row);
    if (row.podUid && this.podLost(pod, row.podUid)) {
      await this.recordLoss(row, pod);
      return;
    }
    if (pod?.metadata.deletionTimestamp) return;
    if (!pod) {
      if (!(await this.detached(pvc.spec.volumeName))) return;
      pod = await this.ensurePod(row, buildServiceRunPod(row, this.sandbox, this.kube.namespace));
    }
    if (!pod.metadata.uid) throw new ServiceStepFailure('The hosted service Pod has no identity.');
    if (row.podUid !== pod.metadata.uid) {
      await this.db.managedService.update({ where: { id: row.id }, data: {
        podName: serviceRunPodName(row.id), podUid: pod.metadata.uid,
      } });
    }
    if (this.timedOut(row)) throw new ServiceStepFailure('The hosted service did not become healthy in time.');
    if (!podReady(pod)) return;
    await this.ensureExpose(row, pod.metadata.uid);
    const metadata = await this.secrets.listSecrets(secretInput);
    const secrets = metadata.length ? await this.secrets.decryptForSupervisor(secretInput) : {};
    if (row.requiredSecrets.some((name) => !Object.hasOwn(secrets, name))) {
      await this.setAwaitingSecrets(row);
      return;
    }
    const healthy = await this.configure(row, release.id, secrets);
    if (healthy) await this.markRunning(row, release, healthy);
  }

  private async populate(row: ManagedService, release: ManagedServiceRelease): Promise<void> {
    if (this.timedOut(row)) throw new ServiceStepFailure('The hosted service filesystem did not finish preparing in time.');
    const spec = row.sourceKind === 'IMAGE'
      ? buildServiceUnpackPod(row, this.sandbox, this.kube.namespace)
      : buildServiceCopyPod(row, this.sandbox, this.kube.namespace);
    const pod = await this.ensurePod(row, spec);
    const phase = sandboxPodState(pod);
    if (phase.state === 'ENDED' && phase.phase === 'Failed') throw new ServiceStepFailure('The hosted service filesystem could not be prepared.');
    if (row.sourceKind === 'IMAGE') {
      if (phase.state !== 'ENDED' || phase.phase !== 'Succeeded') return;
    } else {
      if (!podReady(pod)) return;
      const source = await this.sourceSandbox(row.accountId, row.sourceSandboxId!);
      if (!source?.podName) throw new ServiceStepFailure('The source sandbox is no longer running.');
      const sourcePod = await this.sourceKube.pods.get(source.podName);
      if (sourcePod?.metadata.labels?.['orbit.dev/sandbox'] !== source.id || !podReady(sourcePod)) {
        throw new ServiceStepFailure('The source sandbox Pod is unavailable.');
      }
      await this.db.managedService.update({ where: { id: row.id }, data: { podName: spec.metadata.name } });
      await this.copyFilesystem(source.podName, spec.metadata.name!);
    }
    await this.db.$transaction([
      this.db.managedServiceRelease.update({ where: { id: release.id }, data: { filesystemReadyAt: this.now() } }),
      this.db.managedService.update({ where: { id: row.id }, data: {
        podName: null, stateDeadlineAt: new Date(this.now().getTime() + START_TIMEOUT_MS),
      } }),
    ]);
  }

  private async copyFilesystem(sourcePod: string, targetPod: string): Promise<void> {
    const target = await this.kube.exec(targetPod, { command: [...SERVICE_IMPORT_COMMAND], container: SERVICE_COPY_CONTAINER, stdin: true });
    let source: KubeExec | undefined;
    let closed = false;
    void target.done.then(
      ({ exitCode }) => { if (exitCode !== 0) source?.close(); },
      () => source?.close(),
    );
    let pending = Promise.resolve();
    const transfer = async () => {
      source = await this.sourceKube.exec(sourcePod, {
        command: [...SERVICE_EXPORT_COMMAND], container: 'sandbox',
        onStdout: (chunk) => {
          source?.pause();
          pending = pending.then(() => target.write(chunk)).finally(() => source?.resume());
          void pending.catch(() => source?.close());
        },
      });
      if (closed) source.close();
      const result = await source.done;
      await pending;
      if (result.exitCode !== 0) throw new ServiceStepFailure('The source sandbox filesystem could not be read.');
      target.closeStdin();
      if ((await target.done).exitCode !== 0) throw new ServiceStepFailure('The source filesystem could not be copied to the hosted service.');
    };
    try {
      await within(transfer(), COPY_TIMEOUT_MS);
    } finally {
      closed = true;
      source?.close();
      target.close();
    }
  }

  private async configure(row: ManagedService, release: string, secrets: Record<string, string>): Promise<string | null> {
    const out: Buffer[] = [];
    let outputSize = 0;
    const exec = await this.kube.exec(serviceRunPodName(row.id), {
      command: [...SERVICE_CONFIGURE_COMMAND], container: SERVICE_RUN_CONTAINER, stdin: true,
      onStdout: (chunk) => {
        outputSize += chunk.length;
        if (outputSize <= 4096) out.push(chunk);
      },
    });
    void exec.done.catch(() => undefined);
    const payload = Buffer.from(JSON.stringify({
      release, command: ['/bin/sh', '-c', row.command], port: row.port, healthPath: row.healthPath ?? undefined,
      edgeKey: this.sandbox.preview!.edgePublicKey, secrets,
    }));
    try {
      if (payload.length > 1 << 20) throw new ServiceStepFailure('The hosted service configuration exceeds 1 MiB.');
      const send = async () => {
        for (let i = 0; i < payload.length; i += 64 * 1024) await exec.write(payload.subarray(i, i + 64 * 1024));
        exec.closeStdin();
        return exec.done;
      };
      if ((await within(send(), 15_000)).exitCode !== 0) return null;
      if (outputSize > 4096 || !out.length) return null;
      const answer = JSON.parse(Buffer.concat(out).toString()) as { state?: string; ingress?: { pubKey?: string } };
      if (!answer.ingress?.pubKey || !/^[a-f0-9]{64}$/.test(answer.ingress.pubKey)) return null;
      return answer.state === 'healthy' ? answer.ingress.pubKey : null;
    } finally {
      payload.fill(0);
      exec.close();
    }
  }

  private async markRunning(row: ManagedService, release: ManagedServiceRelease, peerPublicKey: string): Promise<void> {
    const now = this.now();
    await this.db.$transaction([
      this.db.managedService.update({ where: { id: row.id, state: 'DEPLOYING', stopReason: null }, data: {
        state: 'RUNNING', currentReleaseId: release.id, runStartedAt: now, lastHealthyAt: now, stateDeadlineAt: null,
      } }),
      this.db.managedServiceRun.create({ data: { serviceId: row.id, cpu: row.cpu, startedAt: now } }),
      this.db.managedServiceRelease.updateMany({
        where: { serviceId: row.id, state: 'LIVE', id: { not: release.id } }, data: { state: 'SUPERSEDED', endedAt: now },
      }),
      this.db.managedServiceRelease.update({
        where: { id: release.id }, data: { state: 'LIVE', liveAt: release.liveAt ?? now },
      }),
      this.db.managedSandboxRoute.updateMany({
        where: { serviceId: row.id, revokedAt: null }, data: { peerPublicKey, peerRunStartedAt: now },
      }),
    ]);
  }

  private async recordLoss(row: ManagedService, pod: Pod | null): Promise<void> {
    await this.removePod(serviceRunPodName(row.id), row);
    const now = this.now();
    const recent = row.podFailureTimes.filter((at) => at.getTime() > now.getTime() - CRASH_WINDOW_MS);
    recent.push(now);
    const tripped = recent.length >= 5;
    const finishedAt = pod?.metadata.uid === row.podUid
      ? pod?.status?.containerStatuses?.[0]?.state?.terminated?.finishedAt : undefined;
    await this.db.$transaction(async (tx) => {
      await this.endRun(row, finishedAt ? new Date(finishedAt) : now, tx);
      await tx.managedService.update({ where: { id: row.id, stopReason: row.stopReason }, data: {
        state: tripped ? 'STOPPING' : 'DEPLOYING',
        stopReason: tripped ? 'CRASH_LOOP' : null,
        podName: null, podUid: null, runStartedAt: null, stateDeadlineAt: null,
        podFailureTimes: recent, crashCount: recent.length, crashWindowStartedAt: recent[0],
      } });
    });
  }

  private async missingRequiredSecrets(row: ManagedService): Promise<boolean> {
    if (!row.requiredSecrets.length) return false;
    const statuses = await this.secrets.secretStatuses({
      serviceId: row.id, ownerId: row.accountId, requiredNames: row.requiredSecrets,
    });
    return statuses.some(({ set }) => !set);
  }

  private async setAwaitingSecrets(row: ManagedService): Promise<void> {
    await this.db.managedService.update({ where: { id: row.id }, data: { state: 'AWAITING_SECRETS', stateDeadlineAt: null } });
    const gone = await Promise.all([serviceRunPodName(row.id), serviceUnpackPodName(row.id), serviceCopyPodName(row.id)]
      .map((name) => this.removePod(name, row)));
    if (gone.every(Boolean)) {
      await this.endRun(row);
      await this.db.managedService.update({ where: { id: row.id }, data: { podName: null, podUid: null, runStartedAt: null } });
    }
  }

  private async requestStop(row: ManagedService, stopReason: ManagedServiceStopReason | null): Promise<ManagedService | undefined> {
    const pendingPurge = row.stopReason === 'ACCOUNT_DISABLED' || row.stopReason === 'ACCOUNT_DELETED';
    const reason = pendingPurge && stopReason !== 'ACCOUNT_DELETED' ? row.stopReason : stopReason;
    const stopping = await this.db.managedService.update({ where: { id: row.id, stopReason: row.stopReason }, data: { state: 'STOPPING', stopReason: reason } });
    return this.finishStop(stopping);
  }

  private async finishStop(row: ManagedService): Promise<ManagedService | undefined> {
    const gone = await Promise.all([serviceRunPodName(row.id), serviceUnpackPodName(row.id), serviceCopyPodName(row.id)]
      .map((name) => this.removePod(name, row)));
    if (!gone.every(Boolean)) return;
    await this.endRun(row);
    if (!await this.removePolicy(row)) return;
    const purge = row.state === 'DELETED' || row.stopReason === 'ACCOUNT_DISABLED' || row.stopReason === 'ACCOUNT_DELETED';
    if (purge) {
      const pvc = await this.claim(row);
      if (pvc) {
        if (!(await this.detached(pvc.spec.volumeName))) return;
        if (!pvc.metadata.deletionTimestamp) await this.kube.persistentVolumeClaims.delete(row.pvcName, { uid: pvc.metadata.uid });
        if (await this.claim(row)) return;
      }
    }
    const now = this.now();
    const state = purge ? 'DELETED' : row.stopReason === 'CRASH_LOOP' ? 'CRASH_LOOP' : row.failure ? 'FAILED' : 'STOPPED';
    const stopped = await this.db.$transaction(async (tx) => {
      const terminal = await tx.managedService.update({ where: { id: row.id, stopReason: row.stopReason }, data: {
        state, podName: null, podUid: null, runStartedAt: null, stateDeadlineAt: null, queuedFrom: null, queuedAt: null,
        stoppedAt: now, reservedCpu: 0, reservedMemoryMiB: 0, reservedEphemeralMiB: 0, reservedPods: 0, reservedAttachments: 0,
        ...(purge ? { deletedAt: now, reservedDiskGiB: 0 } : {}),
      } });
      await tx.managedServiceRelease.updateMany({
        where: { serviceId: row.id, state: { in: ['PENDING', 'DEPLOYING'] } },
        data: { state: 'FAILED', endedAt: now, failure: row.failure ?? 'The hosted service stopped before the release became healthy.' },
      });
      if (purge) await tx.managedServiceSecret.deleteMany({ where: { serviceId: row.id } });
      await tx.managedSandboxRoute.updateMany({ where: { serviceId: row.id }, data: {
        peerPublicKey: null, peerRunStartedAt: null, ...(purge ? { revokedAt: now } : {}),
      } });
      return terminal;
    });
    return state === 'CRASH_LOOP' ? stopped : undefined;
  }

  private async endRun(row: ManagedService, at = this.now(), tx: Prisma.TransactionClient = this.db): Promise<void> {
    const endedAt = row.runStartedAt && row.runStartedAt > at ? row.runStartedAt : at;
    await tx.managedServiceRun.updateMany({ where: { serviceId: row.id, endedAt: null }, data: { endedAt } });
  }

  private async releaseInput(caller: Caller, input: ReleaseInput): Promise<ServiceSource & Pick<ManagedService, 'command' | 'port' | 'healthPath'>> {
    if (!input.command.trim() || input.command.includes('\0')) throw new BadRequestException('A service command is required.');
    if (!Number.isInteger(input.port) || input.port < 1024 || input.port > 65535 || input.port === PREVIEW_INGRESS_PORT) throw new BadRequestException('Choose a service port from 1024 to 65535 other than 7421.');
    if (input.healthPath && (!input.healthPath.startsWith('/') || /\s/.test(input.healthPath))) {
      throw new BadRequestException('A service health path must start with / and contain no whitespace.');
    }
    const fields = { command: input.command, port: input.port, healthPath: input.healthPath || null };
    if ('sandboxId' in input.from) {
      if (!await this.sourceSandbox(caller.accountId, input.from.sandboxId)) throw new NotFoundException('No running Linux sandbox can be promoted from that ID.');
      return { ...fields, sourceKind: 'SANDBOX', sourceSandboxId: input.from.sandboxId, imageRef: null, imageDigest: null };
    }
    const image = await this.images.resolve(input.from.image);
    return { ...fields, sourceKind: 'IMAGE', sourceSandboxId: null, imageRef: input.from.image, imageDigest: image.digest };
  }

  private sourceSandbox(accountId: string, id: string) {
    return this.db.managedSandbox.findFirst({
      where: { id, accountId, deploymentId: this.deploymentId, kind: 'LINUX', state: 'RUNNING', pvcName: { not: null } },
      select: { id: true, podName: true },
    });
  }

  private async owned(caller: Caller, id: string): Promise<ManagedService> {
    const row = await this.db.managedService.findFirst({
      where: { id, accountId: caller.accountId, deploymentId: this.deploymentId, deletedAt: null, state: { not: 'DELETED' } },
    });
    if (!row) throw new NotFoundException('Hosted service not found.');
    return row;
  }

  /** Whether this account may create or operate hosted services (admin or allowlisted, services enabled in settings). */
  async isAccountEligible(accountId: string): Promise<boolean> {
    const account = await this.db.account.findUnique({ where: { id: accountId }, select: ELIGIBLE_ACCOUNT_SELECT });
    return Boolean(this.enabled && this.sandbox.preview && account && !this.accountDisabled(account) && this.allowed(account) && accountServicesEnabled(account));
  }

  private accountDisabled(account: EligibleAccount): boolean {
    return account.kind === 'PERSONAL' ? !account.user || Boolean(account.user.disabledAt) : false;
  }

  private personAllowed(user: { role: string; email: string }): boolean {
    return user.role === 'ADMIN' || Boolean(this.options.allowlist?.has(user.email.toLowerCase()));
  }

  private allowed(account: EligibleAccount): boolean {
    if (account.kind === 'PERSONAL') return Boolean(account.user && this.personAllowed(account.user));
    return Boolean(this.options.allowlist?.has(account.slug.toLowerCase()))
      || account.members.some(({ user }) => !user.disabledAt && this.personAllowed(user));
  }

  private async requireEligible(db: Pick<PrismaClient, 'account'>, accountId: string): Promise<void> {
    const account = await db.account.findUnique({ where: { id: accountId }, select: ELIGIBLE_ACCOUNT_SELECT });
    if (!this.enabled || !this.sandbox.preview || !account || this.accountDisabled(account) || !this.allowed(account) || !accountServicesEnabled(account)) {
      throw new ForbiddenException('Hosted services are unavailable for this account.');
    }
  }

  /**
   * Serialize external effects across apiservers. The lock transaction only
   * holds the advisory lock. State writes use committed units on the client,
   * so the admission webhook can see intent before a Kubernetes request.
   */
  private serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    return this.db.$transaction(async (lock) => {
      await lock.$executeRaw`SELECT pg_advisory_xact_lock(${SERVICE_LOCK_NAMESPACE}::int, hashtext(${id}))`;
      return work();
    }, { timeout: COPY_TIMEOUT_MS + 60_000 });
  }

  private labels(row: ManagedService) {
    return {
      'app.kubernetes.io/name': SERVICE_APP_LABEL_VALUE,
      [SANDBOX_DEPLOYMENT_LABEL]: this.deploymentId, [SERVICE_ID_LABEL]: row.id,
    };
  }

  private assertOwned(row: ManagedService, object: OwnedObject | null): void {
    if (object && Object.entries(this.labels(row)).some(([key, value]) => object.metadata.labels?.[key] !== value)) {
      throw new Error('A Kubernetes object under the hosted service name has a different owner.');
    }
  }

  private async claim(row: ManagedService) {
    const pvc = await this.kube.persistentVolumeClaims.get(row.pvcName);
    this.assertOwned(row, pvc);
    return pvc;
  }

  private async ensureClaim(row: ManagedService) {
    const claims = this.kube.persistentVolumeClaims;
    return this.createObject(claims, {
      apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      metadata: { name: row.pvcName, namespace: this.kube.namespace, labels: this.labels(row) },
      spec: {
        storageClassName: this.sandbox.storageClass, accessModes: ['ReadWriteOnce'], volumeMode: 'Filesystem',
        resources: { requests: { storage: `${row.diskGiB}Gi` } },
      },
    }, row);
  }

  private async findPod(name: string, row: ManagedService) {
    const pod = await this.kube.pods.get(name);
    this.assertOwned(row, pod);
    return pod;
  }

  private async ensurePod(row: ManagedService, spec: Pod): Promise<Pod> {
    return (await this.findPod(spec.metadata.name!, row)) ?? this.createObject(this.kube.pods, spec, row);
  }

  private async createObject<T extends OwnedObject>(resource: Pick<KubeResource<T>, 'create' | 'get'>, spec: T, row: ManagedService): Promise<T> {
    try {
      return await resource.create(spec);
    } catch (error) {
      if (!(error instanceof KubeApiError && error.status === 409)) throw error;
      const existing = await resource.get(spec.metadata.name!);
      if (!existing) throw error;
      this.assertOwned(row, existing);
      return existing;
    }
  }

  private async removePod(name: string, row: ManagedService): Promise<boolean> {
    const pod = await this.findPod(name, row);
    if (!pod) return true;
    if (!pod.metadata.deletionTimestamp) await this.kube.pods.delete(name, { uid: pod.metadata.uid });
    return !(await this.findPod(name, row));
  }

  private async detached(volume: string | undefined): Promise<boolean> {
    return !volume || !(await this.kube.listVolumeAttachments()).some((attachment) => attachment.spec.source.persistentVolumeName === volume);
  }

  private async removePolicy(row: ManagedService): Promise<boolean> {
    const name = serviceExposePolicyName(row.id);
    const policy = await this.kube.networkPolicies.get(name);
    this.assertOwned(row, policy);
    if (!policy) return true;
    if (!policy.metadata.deletionTimestamp) await this.kube.networkPolicies.delete(name, { uid: policy.metadata.uid });
    return !(await this.kube.networkPolicies.get(name));
  }

  private async ensureExpose(row: ManagedService, uid: string): Promise<void> {
    const name = serviceExposePolicyName(row.id);
    const policy = await this.kube.networkPolicies.get(name);
    this.assertOwned(row, policy);
    if (policy?.metadata.ownerReferences?.[0]?.uid === uid && !policy.metadata.deletionTimestamp) return;
    if (policy && !(await this.removePolicy(row))) throw new Error('The previous service policy is still being removed.');
    await this.createObject(this.kube.networkPolicies, buildServiceExposePolicy({
      serviceId: row.id, deploymentId: this.deploymentId, namespace: this.kube.namespace,
      runPodUid: uid, edgeNamespace: this.sandbox.preview!.edgeNamespace,
    }), row);
  }

  private timedOut(row: ManagedService): boolean {
    return row.stateDeadlineAt !== null && row.stateDeadlineAt <= this.now();
  }

  private podLost(pod: Pod | null, uid: string | null): boolean {
    return ['GONE', 'ENDED', 'TERMINATING'].includes(sandboxPodState(pod, uid ?? undefined).state);
  }
}

function podReady(pod: Pod | null): boolean {
  return pod?.status?.phase === 'Running' && !pod.metadata.deletionTimestamp
    && !!pod.status.conditions?.some(({ type, status }) => type === 'Ready' && status === 'True');
}

function buildServiceLogsArgs(opts: ServiceLogsOptions): { args: string[]; limit: number } {
  const modes = [opts.offset !== undefined, opts.tail !== undefined, opts.tailBytes !== undefined].filter(Boolean).length;
  if (modes > 1) throw new BadRequestException('Specify at most one of offset, tail, or tailBytes.');
  const limit = opts.limit === undefined ? SERVICE_LOGS_DEFAULT_LIMIT : opts.limit;
  if (!Number.isInteger(limit) || limit <= 0) throw new BadRequestException('limit must be a positive integer.');
  const boundedLimit = Math.min(limit, SERVICE_LOGS_MAX_LIMIT);
  const args: string[] = [];
  if (opts.offset !== undefined) {
    if (!Number.isInteger(opts.offset) || opts.offset < 0) throw new BadRequestException('offset must be a non-negative integer.');
    args.push('--offset', String(opts.offset));
  } else if (opts.tail !== undefined) {
    if (!Number.isInteger(opts.tail) || opts.tail <= 0 || opts.tail > SERVICE_LOGS_MAX_TAIL) {
      throw new BadRequestException(`tail must be an integer from 1 to ${SERVICE_LOGS_MAX_TAIL}.`);
    }
    args.push('--tail', String(opts.tail));
  } else if (opts.tailBytes !== undefined) {
    if (!Number.isInteger(opts.tailBytes) || opts.tailBytes <= 0) throw new BadRequestException('tailBytes must be a positive integer.');
    args.push('--tail-bytes', String(Math.min(opts.tailBytes, boundedLimit)));
  } else {
    args.push('--tail', '200');
  }
  args.push('--limit', String(boundedLimit));
  return { args, limit: boundedLimit };
}

const ELIGIBLE_ACCOUNT_SELECT = {
  kind: true,
  slug: true,
  preferences: true,
  user: { select: { disabledAt: true, preferences: true, role: true, email: true } },
  members: {
    where: { removedAt: null, role: { in: ['OWNER', 'ADMIN'] } },
    select: { user: { select: { disabledAt: true, role: true, email: true } } },
  },
} as const satisfies Prisma.AccountSelect;
type EligibleAccount = Prisma.AccountGetPayload<{ select: typeof ELIGIBLE_ACCOUNT_SELECT }>;

async function within<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ServiceStepFailure('The hosted service operation timed out.')), timeoutMs);
      timer.unref();
    })]);
  } finally {
    clearTimeout(timer);
  }
}
