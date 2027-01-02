import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import type { ManagedService, ManagedServiceRelease, ManagedServiceState, ManagedServiceStopReason, Prisma, PrismaClient } from '@prisma/client';

import { noPlanReason, planEnded, planEndedFor, planNotStarted, TEAM_PLAN_NOT_STARTED } from '../accounts/allowances';
import { BILLED } from '../accounts/billing';
import { type ComputeLimit, limitOf, limitRefusal } from '../accounts/billing-limits';
import {
  accountOwnerUserIds,
  type BillingStopReason,
  canRestartLimitStoppedServicesInTx,
  clearServiceBillingMarksInTx,
  LIMIT_STOPPED_SERVICE_REASONS,
} from '../accounts/billing-running';
import { billingEnabled, billingLimitsEnforced } from '../accounts/billing-switch';
import { accountOff } from '../auth/disabled-accounts';
import { redactSecrets } from '../common/secret-redaction';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { KubeApiError, sandboxPodState, type KubeExec, type KubeResource, type PersistentVolumeClaim, type Pod, type SandboxKubeClient } from './kube-client';
import { accountServicesEnabled } from './managed-runner-services-gate';
import type { ManagedRunnerSandboxProfile } from './managed-runner-profile';
import { SANDBOX_DEPLOYMENT_LABEL } from './managed-sandbox-pods';
import {
  buildServiceCopyPod, buildServiceExposePolicy, buildServiceRunPod, buildServiceUnpackPod,
  SERVICE_APP_LABEL_VALUE, SERVICE_CONFIGURE_COMMAND, SERVICE_COPY_CONTAINER, SERVICE_EXPORT_COMMAND, SERVICE_ID_LABEL,
  SERVICE_LOGS_COMMAND_PREFIX, SERVICE_RUN_CONTAINER, SERVICE_STATUS_COMMAND, serviceCopyPodName, serviceExposePolicyName,
  serviceBackupPodName, serviceImportCommand, servicePvcName, serviceRunPodName, serviceSnapshotPvcName, serviceUnpackPodName,
} from './managed-service-pods';
import { lockSandboxAccount, wakeAllowanceHeldSandboxes } from './managed-sandbox-capacity';
import { gibOf } from './sandbox-lifecycle';
import { checkedPublicPreviewMinutes, PREVIEW_PUBLIC_OFF, previewHost, publicPreviewsEnabled } from './sandbox-preview';
import { quotaRefused } from './sandbox-queue';
import { RegistryUnavailable, type ResolvedSandboxImage, type SandboxImageResolver, SandboxImageRefused } from './sandbox-registry';
import { coresText, sandboxSizes } from './sandbox-sizes';
import {
  type AppPlan, APP_SECRETS_MAX, APP_SECRETS_MAX_BYTES, type ComponentImage, type ComponentInput, componentNamed, componentsJson, componentsOf, databaseFor,
  keepImageFolders, parseComponentChanges, parseComponentName, parseEnvironment, parseNewComponents, planDeploy, planNewApp, planReturn, primaryOf, refuseNameClash, refusePreset,
  resolveComponents, type ServiceComponent, type ServiceFill, serviceVolume, startedWith,
} from './service-components';
import { declaredPaths, type FolderNotKept, SERVICE_FOLDERS_MAX, type ServiceFolder, storedFolders, targetRelease } from './service-folders';
import { DATABASE_URL, databaseUrl, POSTGRES_PASSWORD } from './service-postgres';
import { type ServiceSecretMetadata, ServiceSecretStore } from './service-secret-store';
import {
  isServiceCpuMillis, largestServiceCpuMillis, maxServicesPerAccount, SERVICE_ACCOUNT_CAP, SERVICE_MAX_CPU_MILLIS, serviceDiskGiB,
} from './service-admin-setting';

export { SERVICE_ACCOUNT_CAP, SERVICE_MAX_CPU_MILLIS };
export const SERVICE_RETRY_AFTER_SECONDS = 5;
export const SERVICE_LOGS_DEFAULT_LIMIT = 64 * 1024;
export const SERVICE_LOGS_MAX_LIMIT = 256 * 1024;
const SERVICE_LOGS_MAX_TAIL = 10_000;
const CRASH_WINDOW_MS = 10 * 60_000;
/** How long the copies of a deleted app are kept. */
export const KEPT_AFTER_DELETE_MS = 30 * 24 * 60 * 60_000;
const START_TIMEOUT_MS = 5 * 60_000;
const COPY_TIMEOUT_MS = 4 * 60_000;
const QUEUE_RETRY_MS = 30_000;
/** How often the sweep asks a running service's supervisor for its health. */
const HEALTH_EVERY_MS = 15_000;
/** An older reading says nothing about now, so no notice is sent from it. */
const HEALTH_FRESH_MS = 30_000;
/** How long an app may be unhealthy before its owner is told. */
export const UNHEALTHY_GRACE_MS = 2 * 60_000;
/** How long an app stays healthy before its unhealthy spell is over, so one that flaps is one spell. */
export const HEALTHY_STABLE_MS = 60_000;
/** The owner is told once this much of the disk is used, and again only after less than the second is. */
export const DISK_LOW_AT = 0.85;
const DISK_LOW_OVER_AT = 0.8;
/** How long the notice waits for the folder that uses the most to be known. */
const DISK_FOLDERS_WAIT_MS = 2 * 60_000;
const RECOVERY_RETRY_MS = 5_000;
const RECOVERY_RETRY_MAX_MS = 2 * 60_000;
const CRASH_LOOP_RETRY_MS = 10 * 60_000;
const CRASH_LOOP_RETRY_MAX_MS = 6 * 60 * 60_000;
const SERVICE_LOCK_NAMESPACE = 2446;
const logger = new Logger('ServiceLifecycle');

export interface ServiceLogsOptions {
  /** Whose log. Left out, the component with the URL, or the first. */
  component?: string;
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

type ServiceSource = Pick<ManagedService, 'sourceKind' | 'sourceSandboxId' | 'imageRef' | 'imageDigest'>;
type ReleaseCode = ServiceSource & Pick<ManagedService, 'command' | 'port' | 'healthPath'>;
export type Caller = { accountId: string; sessionId?: string };
/** An App's components, or the fields of its only one (service-components.ts reads both). */
type ComponentsInput = { components?: ComponentInput[] } | Omit<ComponentInput, 'name' | 'remove' | 'preset' | 'url'>;
type CreateInput = ComponentsInput & {
  name: string;
  purpose?: string;
  /** Of the whole App: its components share it. */
  cpuMillis?: number;
  /** Left out, it follows the CPU. */
  diskGiB?: number | null;
  visibility?: 'OWNER' | 'PUBLIC';
  /** True only when the account owner's interactive LOGIN session requests public access directly. */
  ownerDirectPublic?: boolean;
  publicMinutes?: number;
};
type Options = {
  enabled: boolean;
  now?: () => Date;
  notify?: (accountId: string, notice: ServiceNotice, ownerUserIds?: readonly string[]) => Promise<void>;
  /** Copies are made outside the cluster (service-backups.ts). */
  backups?: boolean;
};
/** What the owner is told about one of their apps. */
export type ServiceNotice = {
  serviceId: string;
  kind: 'UNHEALTHY' | 'RECOVERED' | 'STOPPED' | 'RETURNED' | 'DISK_LOW' | 'USAGE_LOW' | 'USAGE_FORECAST'
    | 'PUBLIC_REVOKED' | 'PUBLIC_ALLOWED' | 'BACKUPS_STOPPED' | 'BACKUPS_BACK' | 'DATABASE_LOG_STOPPED' | 'DATABASE_LOG_BACK' | 'RESTORED' | 'RESTORE_FAILED' | 'RESTORE_TEST_FAILED'
    | 'DOMAIN_LIVE' | 'DOMAIN_DNS_CHANGED' | 'DOMAIN_REMOVED_BY_ADMIN';
  title: string;
  message: string;
};
type OwnedObject = { metadata: { uid?: string; name?: string; deletionTimestamp?: string; labels?: Record<string, string> } };

export class ServiceStepFailure extends Error {}

export const TERMINAL_STATES: readonly ManagedServiceState[] = ['STOPPED', 'FAILED', 'CRASH_LOOP'];

/** What a start, restart or deploy asked for by someone clears: every trace of the run, retries and spell before it. */
export const FRESH_START = {
  failure: null, stopReason: null, stoppedAt: null, stopNoticeAt: null,
  crashCount: 0, crashWindowStartedAt: null, podFailureTimes: [], stateDeadlineAt: null,
  nextRetryAt: null, retryAttempt: 0, crashLoops: 0,
  health: null, healthDetail: null, unhealthySince: null, returnedFromReleaseId: null,
} satisfies Prisma.ManagedServiceUpdateInput;

export const NO_BACKUP_JOB = {
  backupLeaseId: null, backupLeaseUntil: null, backupPodClaim: null, backupPodWrites: false,
} satisfies Prisma.ManagedServiceUpdateInput;

/** The code of a release, which its service carries too: that of the component with the URL, or the first. */
export const codeOf = ({ sourceKind, sourceSandboxId, imageRef, imageDigest, command, port, healthPath }: ReleaseCode): ReleaseCode =>
  ({ sourceKind, sourceSandboxId, imageRef, imageDigest, command, port, healthPath });

/** A release that never worked, in place of one that did: it is returned from, not given up on. */
const replaces = (row: ManagedService, release: ManagedServiceRelease): boolean =>
  release.liveAt === null && row.currentReleaseId !== null && row.currentReleaseId !== release.id;

/** A copy starts this long after the last one, so that it is complete within the hour. */
export const BACKUP_EVERY_MS = 45 * 60_000;
/** An app that runs and has had no new copy for this long has an owner who should know. */
export const BACKUP_LATE_MS = 3 * 60 * 60_000;
const earlier = (at: Date | null, now: Date, ms: number): Date => new Date(Math.min(at?.getTime() ?? Infinity, now.getTime() + ms));

const doubled = (first: number, attempt: number, max: number): number => Math.min(first * 2 ** (attempt - 1), max);

export class ServiceLifecycle {
  readonly secrets: ServiceSecretStore;
  readonly enabled: boolean;
  /** Whether this server copies the apps' data outside the cluster. */
  readonly makesBackups: boolean;
  readonly now: () => Date;

  constructor(
    readonly db: PrismaClient,
    readonly kube: SandboxKubeClient,
    private readonly sourceKube: SandboxKubeClient,
    readonly sandbox: ManagedRunnerSandboxProfile,
    readonly deploymentId: string,
    private readonly images: SandboxImageResolver,
    private readonly options: Options,
  ) {
    this.secrets = new ServiceSecretStore(db);
    this.enabled = options.enabled;
    this.makesBackups = options.backups === true;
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
    const diskGiB = await serviceDiskGiB(this.db, cpu, input.diskGiB);
    const { name: _name, purpose: _purpose, ...fields } = input;
    const plan = planNewApp(parseNewComponents(fields));
    const wantsPublic = input.visibility === 'PUBLIC';
    if (wantsPublic && !primaryOf(plan.components).url) throw new BadRequestException('An app without a URL cannot be public.');
    if (wantsPublic && !(await publicPreviewsEnabled(this.db))) {
      throw new ForbiddenException({
        code: PREVIEW_PUBLIC_OFF,
        message: 'Public previews and services are off on this Orbit server. Create the service with owner-only visibility instead.',
      });
    }
    const directPublicUntil = wantsPublic && input.ownerDirectPublic
      ? new Date(this.now().getTime() + checkedPublicPreviewMinutes(input.publicMinutes) * 60_000)
      : null;
    const resolved = await this.resolveNewApp(caller, plan);
    const { components } = resolved;
    const primary = primaryOf(components);
    const database = components.find(({ preset }) => preset === 'postgres');
    const id = randomUUID();
    const first = randomUUID();
    const folders = asJson(resolved.folders);
    await this.requireRoomForNewDisk(diskGiB, id);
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
        await this.requireWithinPlan(tx, { id, accountId: caller.accountId, cpu });
        const row = await tx.managedService.create({ data: {
          id, ...codeOf(primary), name, purpose: input.purpose, accountId: caller.accountId, deploymentId: this.deploymentId,
          state: components.some(({ requiredSecrets }) => requiredSecrets.length) ? 'AWAITING_SECRETS' : 'PROVISIONING',
          pvcName: servicePvcName(id), cpu, memoryMiB: cpu / 250 * 1024, diskGiB,
          requiredSecrets: primary.requiredSecrets, createdBySessionId: caller.sessionId, folders, targetReleaseId: first,
          releases: { create: {
            ...codeOf(primary), id: first, sequence: 1, rootDir: primary.rootDir, components: componentsJson(components), folders,
            createdBySessionId: caller.sessionId,
          } },
          // The one component with the URL has the App's only route: no other port has one.
          ...(primary.url ? { routes: { create: {
            host: previewHost(id, primary.port, preview.domain), port: primary.port, createdBySessionId: caller.sessionId,
            ...(directPublicUntil
              ? { visibility: 'PUBLIC', publicUntil: directPublicUntil, pendingPublicApproval: false }
              : { visibility: 'OWNER', pendingPublicApproval: wantsPublic }),
          } } } : {}),
        } });
        if (database) await new ServiceSecretStore(tx).makeDatabasePassword({ serviceId: id, ownerId: caller.accountId, component: database.name });
        return row;
      }, loggedRetry(logger, 'services.create'));
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') throw new ConflictException('A hosted service already has that name.');
      throw error;
    }
  }

  /**
   * Changes the components that are named, and in each only what is given: a list or a set of variables is replaced whole.
   * A component that gets no new source keeps its files, and so is not unpacked again.
   */
  async deploy(caller: Caller, id: string, input: ComponentsInput): Promise<ManagedService> {
    await this.requireEligible(this.db, caller.accountId);
    const before = await this.deployPlan(await this.owned(caller, id), input);
    const sources = new Map<string, { digest: string | null; image: ComponentImage }>();
    await resolveComponents(before.components, async (component) => {
      const source = await this.source(caller, component);
      sources.set(component.name, source);
      return source;
    });
    return this.changeRelease(caller, id, async (row) => ({
      plan: await this.resolveDeploy(row, await this.deployPlan(row, input), async ({ name }) => sources.get(name)!),
    }));
  }

  /** A new App with its images looked up, and the folders they declare. */
  async resolveNewApp(caller: Caller, plan: AppPlan): Promise<AppPlan> {
    return keepImageFolders({ ...plan, components: await resolveComponents(plan.components, (component) => this.source(caller, component)) });
  }

  /** The same for a deploy: a folder goes on with the data it had in any release that worked. */
  async resolveDeploy(
    row: ManagedService, plan: AppPlan, source: (component: ServiceComponent) => Promise<{ digest: string | null; image: ComponentImage }>,
  ): Promise<AppPlan> {
    const releases = await this.db.managedServiceRelease.findMany({
      where: { serviceId: row.id, liveAt: { not: null } }, orderBy: { sequence: 'desc' }, select: { folders: true },
    });
    return keepImageFolders(
      { ...plan, components: await resolveComponents(plan.components, source) },
      row.currentReleaseId ? storedFolders(row.folders) : [], releases.flatMap(({ folders }) => storedFolders(folders)),
    );
  }

  /** What a deploy would make of an App now, with its new images looked up, for the card. */
  async previewDeploy(caller: Caller, row: ManagedService, input: ComponentsInput): Promise<AppPlan> {
    return this.resolveDeploy(row, await this.deployPlan(row, input), (component) => this.source(caller, component));
  }

  /** The components and folders of a service now: those of the release it runs or is being brought to. */
  async app(row: ManagedService): Promise<AppPlan & { release: ManagedServiceRelease }> {
    const release = await targetRelease(this.db, row);
    return { release, components: componentsOf(release, row), folders: storedFolders(row.folders) };
  }

  /** What a deploy makes of an App, before any image is looked up. The card shows it, and the deploy does it. */
  async deployPlan(row: ManagedService, input: ComponentsInput): Promise<AppPlan> {
    const current = await this.app(row);
    const releases = await this.db.managedServiceRelease.findMany({
      where: { serviceId: row.id, liveAt: { not: null } }, orderBy: { sequence: 'asc' }, select: { folders: true },
    });
    const owners = new Map(releases.flatMap(({ folders }) => storedFolders(folders)).map(({ name, component }) => [name, component]));
    const plan = planDeploy(
      current, parseComponentChanges(input as Record<string, unknown>, current.components), owners, row.currentReleaseId !== null,
    );
    const secrets = await this.secretNames(row);
    for (const component of plan.components) {
      const set = secrets.get(component.name) ?? [];
      refuseNameClash(component, plan.components, set);
      const before = current.components.find(({ name }) => name === component.name)?.requiredSecrets ?? [];
      const missing = component.requiredSecrets.filter((name) => !before.includes(name) && !set.includes(name));
      if (missing.length) {
        throw new ConflictException({
          code: 'SERVICE_SECRETS_MISSING',
          message: `${component.name} would need ${missing.join(', ')}, which is not set. The app would be down until it is, so nothing was changed. Ask for it with service_secret_request first, then deploy.`,
        });
      }
    }
    return plan;
  }

  private async secretNames(row: ManagedService): Promise<Map<string, string[]>> {
    const names = new Map<string, string[]>();
    for (const { component, name } of await this.secrets.listSecrets({ serviceId: row.id, ownerId: row.accountId })) {
      names.set(component, [...(names.get(component) ?? []), name]);
    }
    return names;
  }

  /**
   * The owner's change to one component's variables. It is kept with the version that runs, and takes effect at the next
   * start: nothing is restarted here.
   */
  async setEnvironment(caller: Caller, id: string, name: string, raw: unknown): Promise<ManagedService> {
    const environment = parseEnvironment(raw);
    return this.serial(id, async () => {
      const row = await this.owned(caller, id);
      const { release, components, folders } = await this.app(row);
      if (row.currentReleaseId && row.currentReleaseId !== release.id) {
        throw new ConflictException('A deploy is under way. Change the variables once it is done.');
      }
      const component = componentNamed(components, name);
      refusePreset(component);
      const plan = planDeploy({ components, folders }, [{ name: component.name, environment }], new Map(), false);
      refuseNameClash(plan.components.find((other) => other.name === component.name)!, plan.components, (await this.secretNames(row)).get(component.name) ?? []);
      await this.db.managedServiceRelease.update({ where: { id: release.id }, data: { components: componentsJson(plan.components) } });
      return row;
    });
  }

  /**
   * Updates one or more components' variables and restarts the app when requested (docs/app-domains-design.md §4.4).
   * A stopped app is never started by an address-variable update unless `restartStopped` is true (e.g. reverting a
   * variable change that caused a previously running app to fail).
   */
  async updateVariablesAndRestart(
    caller: Caller,
    id: string,
    computeChanges: (
      row: ManagedService,
      components: ReturnType<typeof componentsOf>,
    ) => Promise<{
      updates: Array<{ component: string; name: string; value: string }>;
      restart: boolean;
      afterWrite?: (tx: Prisma.TransactionClient) => Promise<void>;
    }>,
  ): Promise<ManagedService> {
    return this.serial(id, async () => {
      const row = await this.owned(caller, id);
      this.refuseWhileRestoring(row);
      const { release, components, folders } = await this.app(row);
      if (row.currentReleaseId && row.currentReleaseId !== release.id) {
        throw new ConflictException('A deploy is under way. Change the variables once it is done.');
      }
      const { updates, restart, afterWrite } = await computeChanges(row, components);
      if (updates.length === 0) {
        throw new BadRequestException('No environment variables need updating.');
      }
      const byComponent = new Map<string, Record<string, string>>();
      for (const item of updates) {
        const comp = componentNamed(components, item.component);
        refusePreset(comp);
        const env = byComponent.get(comp.name) ?? { ...comp.environment };
        env[item.name] = item.value;
        byComponent.set(comp.name, env);
      }
      const planChanges = [...byComponent.entries()].map(([name, environment]) => ({
        name,
        environment: parseEnvironment(environment),
      }));
      const plan = planDeploy({ components, folders }, planChanges, new Map(), false);
      const secrets = await this.secretNames(row);
      for (const [name] of byComponent) {
        const updated = plan.components.find((other) => other.name === name)!;
        refuseNameClash(updated, plan.components, secrets.get(name) ?? []);
      }
      if (restart) await this.requireEligible(this.db, caller.accountId);
      await this.db.$transaction(async (tx) => {
        await tx.managedServiceRelease.update({
          where: { id: release.id },
          data: { components: componentsJson(plan.components) },
        });
        if (afterWrite) await afterWrite(tx);
      });
      if (!restart) return this.db.managedService.findUniqueOrThrow({ where: { id: row.id } });
      const fresh = await this.db.managedService.findUniqueOrThrow({ where: { id: row.id } });
      return this.restartNow(fresh);
    });
  }

  /** The owner's secret for one component. One the App does not have yet may be named: a deploy that adds it can then need it. */
  async putSecret(row: ManagedService, component: string | undefined, name: string, plaintext: string): Promise<ServiceSecretMetadata> {
    const target = await this.secretTarget(row, component, name);
    const stored = await this.db.managedServiceSecret.findMany({ where: { serviceId: row.id }, select: { component: true, name: true, valueEnc: true } });
    refuseTooManySecrets(stored.filter((secret) => secret.component !== target || secret.name !== name), plaintext);
    return this.secrets.putSecret({ serviceId: row.id, ownerId: row.accountId, component: target, name, plaintext });
  }

  /** The component a secret goes to, once nothing else gives that component the name. */
  async secretTarget(row: ManagedService, component: string | undefined, name: string): Promise<string> {
    const { components } = await this.app(row);
    const found = component ? components.find((other) => other.name === parseComponentName(component)) : primaryOf(components);
    if (/^ORBIT_/.test(name)) throw new BadRequestException(`${name} is a name Orbit keeps for itself.`);
    if (!found) return component!;
    refusePreset(found);
    refuseNameClash(found, components, [name]);
    return found.name;
  }

  /** Runs the previous version's code again, on the data the app has now. It is a release like any other, and can fail like one. */
  async rollback(caller: Caller, id: string): Promise<ManagedService> {
    await this.requireEligible(this.db, caller.accountId);
    return this.changeRelease(caller, id, async (row) => {
      const previous = row.previousReleaseId
        ? await this.db.managedServiceRelease.findUnique({ where: { id: row.previousReleaseId } }) : null;
      if (!previous) {
        throw new ConflictException({ code: 'SERVICE_NO_PREVIOUS_VERSION', message: 'This app has no previous version to return to.' });
      }
      const plan = planReturn(await this.app(row), { components: componentsOf(previous, row), folders: storedFolders(previous.folders) });
      // The variables come back with the version. Secrets are not versioned, so one may have taken a variable's name since.
      const secrets = await this.secretNames(row);
      for (const component of plan.components) {
        const taken = (secrets.get(component.name) ?? []).find((name) => Object.hasOwn(component.environment, name));
        if (taken) {
          throw new ConflictException(`The previous version has ${taken} as an environment variable of ${component.name}, and it is a secret now. Remove the secret first, or deploy instead.`);
        }
      }
      return { plan, codeFromId: previous.codeFromId ?? previous.id };
    });
  }

  /** Records a new release as the target and closes the app. The sweep clones the volume, then replaces what runs. */
  private changeRelease(
    caller: Caller, id: string,
    choose: (row: ManagedService) => Promise<{ plan: AppPlan; codeFromId?: string }>,
  ): Promise<ManagedService> {
    return this.serial(id, async () => {
      await this.requireEligible(this.db, caller.accountId);
      const row = await this.owned(caller, id);
      this.refuseWhileRestoring(row);
      if (row.state !== 'RUNNING' && !TERMINAL_STATES.includes(row.state) && !(await this.recovering(row))) {
        throw new ConflictException('The hosted service is already changing state.');
      }
      const { plan: { components, folders }, codeFromId } = await choose(row);
      const code = codeOf(primaryOf(components));
      const database = components.find(({ preset }) => preset === 'postgres');
      if (row.currentReleaseId) await this.requireRoomToClone(row);
      return withTransactionRetry(this.db, async (tx) => {
        if (TERMINAL_STATES.includes(row.state)) await this.requireWithinPlan(tx, row);
        const last = await tx.managedServiceRelease.findFirstOrThrow({ where: { serviceId: id }, orderBy: { sequence: 'desc' } });
        const releaseId = randomUUID();
        const kept = asJson(folders);
        await tx.managedServiceRelease.create({ data: {
          ...code, id: releaseId, serviceId: id, sequence: last.sequence + 1, folders: kept, createdBySessionId: caller.sessionId,
          components: componentsJson(components), rootDir: primaryOf(components).rootDir, codeFromId,
          filesystemReadyAt: components.every(({ ready }) => ready) ? this.now() : null,
        } });
        if (database) await new ServiceSecretStore(tx).makeDatabasePassword({ serviceId: id, ownerId: row.accountId, component: database.name });
        // Close the authorize gate before touching the old Pod or its volume.
        return tx.managedService.update({ where: { id, state: row.state, stopReason: row.stopReason }, data: {
          ...code, ...FRESH_START, folders: kept, targetReleaseId: releaseId, state: 'DEPLOYING', queuedFrom: null, queuedAt: null,
        } });
      }, loggedRetry(logger, 'services.deploy'));
    });
  }

  /** Asks the quota before the app is stopped. Any other answer is left to the deploy, which returns by itself. */
  async requireRoomToClone(row: ManagedService): Promise<void> {
    try {
      await this.kube.persistentVolumeClaims.create(this.claimSpec(row, `${servicePvcName(row.id)}-room`, row.pvcName), { dryRun: true });
    } catch (error) {
      if (!quotaRefused(error)) return;
      throw new ConflictException({
        code: 'SERVICE_NO_ROOM',
        message: 'There is no room to copy the app’s data before the change, so nothing was changed and the app is as it was. '
          + 'Try again later, or delete an app that is no longer needed.',
      });
    }
  }

  /** Whether the quota has room for one more volume of this size. Any other answer is left to the change itself. */
  private async hasRoom(id: string, diskGiB: number): Promise<boolean> {
    try {
      await this.kube.persistentVolumeClaims.create(this.claimSpec({ id, diskGiB }, `${servicePvcName(id)}-room`), { dryRun: true });
      return true;
    } catch (error) {
      return !quotaRefused(error);
    }
  }

  /** Every deploy and backup makes a second copy of the disk, so an App without room for one could do neither. */
  async requireRoomForNewDisk(diskGiB: number, id: string = randomUUID()): Promise<void> {
    if (await this.hasRoom(id, 2 * diskGiB)) return;
    throw noRoom(`There is no room on the cluster for an app with a ${diskGiB} GiB disk. It needs ${2 * diskGiB} GiB: the disk, `
      + 'and the copy that each deploy and backup makes of it. Nothing was created. Ask for a smaller disk, or delete an app that is no longer needed.');
  }

  /** Refuses a size this App's disk cannot grow to, before anyone is asked. */
  async requireGrowth(row: ManagedService, diskGiB: number): Promise<void> {
    this.refuseWhileRestoring(row);
    if ((row.state !== 'RUNNING' && !TERMINAL_STATES.includes(row.state) && !(await this.recovering(row))) || row.snapshotPvcName) {
      throw new ConflictException('The hosted service is already changing state.');
    }
    if (Number.isInteger(diskGiB) && diskGiB < row.diskGiB) {
      throw new BadRequestException({
        code: 'SERVICE_DISK_SHRINK', message: `A disk can grow and never shrink. This app has ${row.diskGiB} GiB, and nothing was changed.`,
      });
    }
    if (diskGiB === row.diskGiB) throw new BadRequestException(`The app has a disk of ${row.diskGiB} GiB already.`);
    await serviceDiskGiB(this.db, row.cpu, diskGiB);
    const more = diskGiB - row.diskGiB;
    if (await this.hasRoom(row.id, more + diskGiB)) return;
    throw noRoom(`There is no room on the cluster to grow this disk from ${row.diskGiB} to ${diskGiB} GiB. It needs ${more + diskGiB} GiB: `
      + `${more} GiB for the disk, and ${diskGiB} GiB for the copy that each deploy and backup makes of it. `
      + 'Nothing was changed. Ask for less, or delete an app that is no longer needed.');
  }

  /**
   * Grows the App's disk and restarts the App, which then sees the new size. The size is recorded before the cluster is
   * asked, so an apiserver that dies in between leaves a volume that the next start grows. A stopped App stays stopped.
   */
  async growDisk(caller: Caller, id: string, diskGiB: number): Promise<ManagedService> {
    await this.requireEligible(this.db, caller.accountId);
    return this.serial(id, async () => {
      await this.requireEligible(this.db, caller.accountId);
      const before = await this.owned(caller, id);
      await this.requireGrowth(before, diskGiB);
      const row = await this.db.managedService.update({ where: { id, state: before.state, stopReason: before.stopReason }, data: { diskGiB } });
      try {
        await this.growClaim(row, await this.claim(row));
      } catch (error) {
        if (error instanceof KubeApiError && [400, 403, 422].includes(error.status)) {
          await this.db.managedService.update({ where: { id }, data: { diskGiB: before.diskGiB } });
          throw noRoom(quotaRefused(error)
            ? `There is no room on the cluster to grow this disk to ${diskGiB} GiB. Nothing was changed.`
            : 'The cluster refused to grow this disk. Nothing was changed.');
        }
        logger.warn(`The disk of hosted service ${id} was not grown yet. Its next start asks again.`);
      }
      return row.state === 'STOPPED' ? row : this.restartNow(row);
    });
  }

  /** Asks for a volume as large as the row says. The cluster grows it, and its filesystem when a Pod mounts it. */
  private async growClaim(row: ManagedService, claim: PersistentVolumeClaim | null): Promise<void> {
    const has = gibOf(claim?.spec.resources?.requests?.storage);
    if (!claim || has === null || has >= row.diskGiB) return;
    await this.kube.growPersistentVolumeClaim(claim.metadata.name!, claim.metadata.uid!, `${row.diskGiB}Gi`);
  }

  /** `ownerAsked`: the owner stopped it, or confirmed the card. A stop they did not ask for is told to them. */
  async stop(
    caller: Caller, id: string, reason: 'OWNER' | 'AGENT' | 'ADMIN' = 'OWNER', ownerAsked = reason === 'OWNER',
  ): Promise<ManagedService> {
    return this.serial(id, async () => {
      const row = await this.owned(caller, id);
      await this.requestStop(row, reason, ownerAsked);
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
        await this.requireWithinPlan(tx, row);
        const target = await targetRelease(tx, row);
        if (target.state === 'FAILED') {
          await tx.managedServiceRelease.update({
            where: { id: target.id },
            data: { state: target.filesystemReadyAt ? 'DEPLOYING' : 'PENDING', endedAt: null, failure: null },
          });
        }
        return tx.managedService.update({
          where: { id, state: row.state, stopReason: row.stopReason },
          data: {
            ...FRESH_START, state: missing ? 'AWAITING_SECRETS' : 'DEPLOYING', stopNoticeAt: missing ? this.now() : null,
          },
        });
      }, loggedRetry(logger, 'services.start'));
    });
  }

  /**
   * Stops a running or starting hosted service when its account runs out of core-hours (`PLAN_LIMIT`) or its team has no
   * paid period (`PLAN_NOT_STARTED`). Its disk is kept, its open run ends, and its owner is told once.
   */
  async stopForBilling(id: string, reason: BillingStopReason): Promise<void> {
    let notices: { accountId: string; notice: ServiceNotice }[] = [];
    try {
      await this.serial(id, async () => {
        try {
          const row = await this.db.managedService.findFirst({
            where: { id, deploymentId: this.deploymentId, deletedAt: null },
          });
          if (!row || ['STOPPING', 'DELETED', 'AWAITING_SECRETS', ...TERMINAL_STATES].includes(row.state)) return;
          await this.requestStop(row, reason);
          const stopping = await this.db.managedService.findUnique({ where: { id } });
          if (stopping && stopping.state === 'STOPPING') await this.finishStop(stopping);
        } finally {
          notices = await this.dueNotices(id);
        }
      });
    } finally {
      for (const { accountId, notice } of notices) await this.notify(accountId, notice);
    }
  }

  /**
   * Automatically starts a hosted service stopped by `PLAN_LIMIT` or `PLAN_NOT_STARTED` once at least one hour is left for
   * all of the account's limit-stopped hosted services and active compute together (docs/account-balance-design.md §5).
   * With billing off there are no hours to wait for: it starts, and the account's marks of that stop go with it.
   */
  async restartForBilling(id: string): Promise<boolean> {
    return this.serial(id, async () => {
      const row = await this.db.managedService.findFirst({
        where: {
          id,
          deploymentId: this.deploymentId,
          deletedAt: null,
          state: 'STOPPED',
          stopReason: { in: [...LIMIT_STOPPED_SERVICE_REASONS] },
        },
        include: { account: { select: ELIGIBLE_ACCOUNT_SELECT } },
      });
      if (!row || !this.enabled || !this.sandbox.preview || this.accountDisabled(row.account) || !accountServicesEnabled(row.account) || row.restoreId) {
        return false;
      }
      const missing = await this.missingRequiredSecrets(row);
      return withTransactionRetry(this.db, async (tx) => {
        await lockSandboxAccount(tx, row.accountId);
        if (!billingEnabled()) await clearServiceBillingMarksInTx(tx, row.accountId);
        else if (!(await canRestartLimitStoppedServicesInTx(tx, row.accountId, this.now()))) return false;
        const target = await targetRelease(tx, row);
        if (target.state === 'FAILED') {
          await tx.managedServiceRelease.update({
            where: { id: target.id },
            data: { state: target.filesystemReadyAt ? 'DEPLOYING' : 'PENDING', endedAt: null, failure: null },
          });
        }
        await tx.managedService.update({
          where: { id, state: 'STOPPED', stopReason: row.stopReason },
          data: {
            ...FRESH_START, state: missing ? 'AWAITING_SECRETS' : 'DEPLOYING', stopNoticeAt: missing ? this.now() : null,
          },
        });
        return true;
      }, loggedRetry(logger, 'services.restartForBilling'));
    });
  }

  async restart(caller: Caller, id: string): Promise<ManagedService> {
    await this.requireEligible(this.db, caller.accountId);
    return this.serial(id, async () => {
      await this.requireEligible(this.db, caller.accountId);
      const row = await this.owned(caller, id);
      this.refuseWhileRestoring(row);
      return this.restartNow(row);
    });
  }

  /** Under the service's lock. */
  private async restartNow(row: ManagedService): Promise<ManagedService> {
    const { id } = row;
    if (['STOPPED', 'FAILED', 'CRASH_LOOP'].includes(row.state)) {
      const missing = await this.missingRequiredSecrets(row);
      return withTransactionRetry(this.db, async (tx) => {
        await this.requireWithinPlan(tx, row);
        const target = await targetRelease(tx, row);
        if (target.state === 'FAILED') {
          await tx.managedServiceRelease.update({
            where: { id: target.id },
            data: { state: target.filesystemReadyAt ? 'DEPLOYING' : 'PENDING', endedAt: null, failure: null },
          });
        }
        return tx.managedService.update({
          where: { id, state: row.state, stopReason: row.stopReason },
          data: {
            ...FRESH_START, state: missing ? 'AWAITING_SECRETS' : 'DEPLOYING', stopNoticeAt: missing ? this.now() : null,
          },
        });
      }, loggedRetry(logger, 'services.restart'));
    }
    if (row.state !== 'RUNNING' && !(await this.recovering(row))) {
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
          ...FRESH_START, state: missing ? 'AWAITING_SECRETS' : 'DEPLOYING', stopNoticeAt: missing ? this.now() : null,
          podName: null, podUid: null, podIp: null, runStartedAt: null, queuedFrom: null, queuedAt: null,
        },
      });
    }, loggedRetry(logger, 'services.restart'));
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
    const { components } = await this.app(row);
    const component = componentNamed(components, opts.component);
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
      // An App with one component may run in a Pod from before there were several, which knows no --component.
      command: [...SERVICE_LOGS_COMMAND_PREFIX, ...(components.length > 1 ? ['--component', component.name] : []), ...args],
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
    let secrets: Record<string, Record<string, string>>;
    try {
      secrets = await this.secrets.decryptForSupervisor(input);
    } catch {
      return [];
    }
    const literals: string[] = [];
    // Every component's: what one of them writes may have come from another.
    for (const raw of Object.values(secrets).flatMap((values) => Object.values(values))) {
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
    let notices: { accountId: string; notice: ServiceNotice }[] = [];
    try {
      await this.serial(id, async () => {
        try {
          await this.step(id);
        } finally {
          notices = await this.dueNotices(id);
        }
      });
    } finally {
      for (const { accountId, notice } of notices) await this.notify(accountId, notice);
    }
  }

  private async step(id: string): Promise<void> {
    const row = await this.db.managedService.findUnique({
      where: { id, deploymentId: this.deploymentId, deletedAt: null },
      include: { account: { select: ELIGIBLE_ACCOUNT_SELECT } },
    });
    if (!row) return;
    if (row.stopReason === 'ACCOUNT_DELETED' || row.stopReason === 'ACCOUNT_DISABLED' || row.state === 'DELETED') return this.finishStop(row);
    if (this.accountDisabled(row.account)) return this.requestStop(row, 'ACCOUNT_DISABLED');
    if (row.state === 'STOPPING') return this.finishStop(row);
    if (!this.enabled || !accountServicesEnabled(row.account)) {
      if (TERMINAL_STATES.includes(row.state)) return;
      return this.requestStop(row, this.enabled && !accountServicesEnabled(row.account) ? 'TURNED_OFF_IN_SETTINGS' : 'SWITCHED_OFF');
    }
    // service-backups.ts has the app down, and starts it again.
    if (row.restoreId) return;
    await this.removeRetired(row);
    if (row.state === 'RUNNING') {
      if (await this.missingRequiredSecrets(row)) return this.setAwaitingSecrets(row);
      const pod = await this.kube.pods.get(serviceRunPodName(row.id));
      if (!pod || this.podLost(pod, row.podUid)) return this.recordLoss(row, pod, true);
      return this.observe(row, pod);
    }
    const waiting = row.nextRetryAt !== null && row.nextRetryAt > this.now();
    if (row.state === 'CRASH_LOOP' && row.nextRetryAt && !waiting) {
      if (billingEnabled() && billingLimitsEnforced()) {
        const limit: ComputeLimit | null = planNotStarted(row.account) || planNotStarted(row.account, this.now())
          ? { reason: 'PLAN_NOT_STARTED', planEnded: planEnded(row.account) }
          : await this.db.$transaction((tx) => this.overPlan(tx, row));
        if (limit) {
          const failure = limitRefusal(
            limit,
            'The app kept failing, and Orbit did not try it again',
            'Start it again once the limit allows.',
          ).message;
          await this.db.managedService.update({
            where: { id, state: row.state, stopReason: row.stopReason },
            data: { nextRetryAt: null, failure },
          });
          return;
        }
      }
      await this.db.managedService.update({ where: { id, state: row.state, stopReason: row.stopReason }, data: {
        state: 'DEPLOYING', stopReason: null, stoppedAt: null, stopNoticeAt: null, nextRetryAt: null, stateDeadlineAt: null,
        podFailureTimes: [], crashCount: 0, crashWindowStartedAt: null, failure: null,
        health: 'UNHEALTHY', healthDetail: 'The app kept failing. Orbit is starting it again.',
      } });
      return;
    }
    if (TERMINAL_STATES.includes(row.state) || waiting) return;
    if (row.state === 'QUEUED' && row.queuedAt && this.now().getTime() - row.queuedAt.getTime() < QUEUE_RETRY_MS) return;
    if (row.state === 'AWAITING_SECRETS') {
      // One that waited for a secret starts only once its team has a plan, and if there is still enough left for it.
      if (planNotStarted(row.account)) return;
      const limit = billingEnabled() && !(await this.missingRequiredSecrets(row))
        ? await this.db.$transaction((tx) => this.overPlan(tx, row)) : null;
      if (limit) {
        const failure = limitRefusal(limit, 'Its secrets are set, and it was not started').message;
        return this.requestStop(await this.db.managedService.update({ where: { id }, data: { failure } }), null);
      }
    }
    const release = await targetRelease(this.db, row);
    try {
      await this.start(row, release);
    } catch (error) {
      if (quotaRefused(error)) {
        await this.db.managedService.update({ where: { id }, data: {
          state: 'QUEUED', queuedFrom: row.queuedFrom ?? (row.state === 'PROVISIONING' ? 'PROVISIONING' : 'DEPLOYING'),
          queuedAt: this.now(), stateDeadlineAt: null,
        } });
        return;
      }
      // Never publish raw exec output or kube errors (the payload may include user material).
      const failure = error instanceof ServiceStepFailure ? error.message
        : error instanceof KubeApiError && [400, 403, 422].includes(error.status) ? 'Kubernetes refused the hosted service resources.' : null;
      if (release.liveAt) {
        // This release has worked, so what stops it now is the infrastructure. It is never given up on.
        await this.retryLater(id, failure);
      } else if (failure && replaces(row, release)) {
        const latest = await this.db.managedService.findUniqueOrThrow({ where: { id } });
        await this.db.$transaction((tx) => this.returnToCurrent(tx, latest, release, failure, {
          ...FRESH_START, state: 'DEPLOYING', returnedFromReleaseId: release.id,
        }));
      } else if (failure) {
        const failed = await this.db.managedService.update({ where: { id }, data: { failure } });
        await this.requestStop(failed, null);
      } else {
        throw error;
      }
    }
  }

  /**
   * Ends a deploy that did not work: the release that worked before is the target again, with its folders, and with the
   * data as it was before the deploy when the clone was made. Until then nothing had been written to the volume.
   */
  private async returnToCurrent(
    tx: Prisma.TransactionClient, row: ManagedService, release: ManagedServiceRelease, failure: string,
    data: Prisma.ManagedServiceUpdateInput,
  ): Promise<void> {
    const current = await tx.managedServiceRelease.findUniqueOrThrow({ where: { id: row.currentReleaseId! } });
    const cloned = row.snapshotReadyAt !== null && row.snapshotPvcName !== null;
    const retired = cloned ? row.pvcName : row.snapshotPvcName;
    await tx.managedServiceRelease.update({ where: { id: release.id }, data: { state: 'FAILED', endedAt: this.now(), failure } });
    await tx.managedService.update({ where: { id: row.id, stopReason: row.stopReason }, data: {
      ...codeOf(current), folders: asJson(storedFolders(current.folders)), targetReleaseId: current.id,
      pvcName: cloned ? row.snapshotPvcName! : row.pvcName, snapshotPvcName: null, snapshotReadyAt: null,
      retiredPvcNames: [...row.retiredPvcNames, ...(retired ? [retired] : [])],
      podName: null, podUid: null, podIp: null, ...data,
    } });
  }

  /** Deletes the volumes a deploy or a return left behind, once the app is up on another or stopped. */
  private async removeRetired(row: ManagedService): Promise<void> {
    if (!row.retiredPvcNames.length || (row.state !== 'RUNNING' && !TERMINAL_STATES.includes(row.state))) return;
    for (const name of row.retiredPvcNames) {
      try {
        if (name !== row.pvcName && name !== row.snapshotPvcName && !(await this.removeClaim(row, name))) continue;
        const { retiredPvcNames } = await this.db.managedService.findUniqueOrThrow({ where: { id: row.id }, select: { retiredPvcNames: true } });
        await this.db.managedService.update({ where: { id: row.id }, data: { retiredPvcNames: retiredPvcNames.filter((kept) => kept !== name) } });
      } catch {
        logger.warn(`The volume ${name} is no longer used and could not be deleted. The next sweep tries again.`);
      }
    }
  }

  /** True once the claim is gone. A volume still attached to a node is left for the next pass. */
  async removeClaim(row: ManagedService, name: string): Promise<boolean> {
    const pvc = await this.claim(row, name);
    if (!pvc) return true;
    if (!(await this.detached(pvc.spec.volumeName))) return false;
    if (!pvc.metadata.deletionTimestamp) await this.kube.persistentVolumeClaims.delete(name, { uid: pvc.metadata.uid });
    return !(await this.claim(row, name));
  }

  refuseWhileRestoring(row: ManagedService): void {
    if (row.restoreId) throw new ConflictException('The app’s data is being restored. Wait until that is done, or stop the app to end it.');
  }

  /** Takes a running app down for a restore. True once nothing of it is left. */
  async halt(row: ManagedService): Promise<boolean> {
    if (!(await this.removePod(serviceRunPodName(row.id), row))) return false;
    await this.endRun(row);
    await this.db.managedSandboxRoute.updateMany({ where: { serviceId: row.id }, data: { peerPublicKey: null, peerRunStartedAt: null } });
    await this.db.managedService.update({ where: { id: row.id }, data: { podName: null, podUid: null, podIp: null, runStartedAt: null } });
    return true;
  }

  async notify(accountId: string, notice: ServiceNotice): Promise<void> {
    if (!this.options.notify) return;
    if (!billingEnabled()) {
      await this.options.notify(accountId, notice)
        .catch(() => logger.warn(`The ${notice.kind} notice of hosted service ${notice.serviceId} was not sent.`));
      return;
    }
    const owners = await accountOwnerUserIds(this.db, accountId).catch(() => [accountId]);
    await this.options.notify(accountId, notice, owners)
      .catch(() => logger.warn(`The ${notice.kind} notice of hosted service ${notice.serviceId} was not sent.`));
  }

  /** Orbit is bringing back a release that was live, as opposed to starting one that never was. */
  async recovering(row: ManagedService): Promise<boolean> {
    return ['DEPLOYING', 'QUEUED'].includes(row.state) && (await targetRelease(this.db, row)).liveAt !== null;
  }

  private async retryLater(id: string, failure: string | null): Promise<void> {
    const row = await this.db.managedService.findUniqueOrThrow({ where: { id } });
    const now = this.now();
    const attempt = row.retryAttempt + 1;
    const wait = doubled(RECOVERY_RETRY_MS, attempt, RECOVERY_RETRY_MAX_MS);
    logger.warn(`Hosted service ${id} is not back yet (try ${attempt}). The next try is in ${wait / 1000} seconds.`);
    await this.db.managedService.update({ where: { id }, data: {
      retryAttempt: attempt, nextRetryAt: new Date(now.getTime() + wait),
      ...(failure ? { health: 'UNHEALTHY', healthDetail: failure, unhealthySince: row.unhealthySince ?? now } : {}),
    } });
  }

  /** A live Pod: keep its address current and, every HEALTH_EVERY_MS, store what its supervisor says of the process. */
  private async observe(row: ManagedService, pod: Pod): Promise<void> {
    const now = this.now();
    const data: Prisma.ManagedServiceUpdateManyMutationInput = {};
    const podIp = pod.status?.podIP;
    if (podIp && podIp !== row.podIp) data.podIp = podIp;
    if (!row.healthCheckedAt || now.getTime() - row.healthCheckedAt.getTime() >= HEALTH_EVERY_MS) {
      const reading = podReady(pod) ? await this.readHealth(row) : { healthy: false, detail: 'The app’s machine is not responding.', since: null, components: {}, disk: null };
      if (reading) {
        data.health = reading.healthy ? 'HEALTHY' : 'UNHEALTHY';
        data.healthDetail = reading.healthy ? null : reading.detail;
        data.healthCheckedAt = now;
        data.componentHealth = reading.components;
        if (reading.disk) Object.assign(data, diskChange(row, reading.disk, now));
        if (reading.healthy) {
          data.lastHealthyAt = now;
          if (row.unhealthySince && (!reading.since || now.getTime() - reading.since.getTime() >= HEALTHY_STABLE_MS)) data.unhealthySince = null;
          if (row.crashLoops && row.runStartedAt && now.getTime() - row.runStartedAt.getTime() >= CRASH_WINDOW_MS) data.crashLoops = 0;
        } else {
          data.unhealthySince = row.unhealthySince ?? now;
        }
      }
    }
    if (Object.keys(data).length) {
      await this.db.managedService.updateMany({ where: { id: row.id, state: 'RUNNING', podUid: row.podUid }, data });
    }
  }

  /** The supervisor's own health check, or null when it could not be read, which says nothing about the app. */
  private async readHealth(row: ManagedService): Promise<HealthReading | null> {
    let exec: KubeExec | undefined;
    try {
      const out: Buffer[] = [];
      let size = 0;
      exec = await this.kube.exec(serviceRunPodName(row.id), {
        command: [...SERVICE_STATUS_COMMAND], container: SERVICE_RUN_CONTAINER, stdin: false,
        onStdout: (chunk) => {
          size += chunk.length;
          if (size <= 256 * 1024) out.push(chunk);
        },
      });
      void exec.done.catch(() => undefined);
      if ((await within(exec.done, 10_000)).exitCode !== 0) return null;
      const { service, disk, folders } = JSON.parse(Buffer.concat(out).toString('utf8')) as {
        disk?: { usedBytes?: number; totalBytes?: number };
        folders?: { name?: string; bytes?: number }[];
        service?: { health?: string; healthDetail?: string; healthySince?: string; components?: { name?: string; health?: string; healthDetail?: string }[] };
      };
      if (service?.health !== 'healthy' && service?.health !== 'unhealthy') return null;
      const since = service.healthySince ? new Date(service.healthySince) : null;
      return {
        healthy: service.health === 'healthy',
        detail: (service.healthDetail || 'The app does not answer its health check.').slice(0, 300),
        since: since && !Number.isNaN(since.getTime()) ? since : null,
        components: Object.fromEntries((service.components ?? []).filter(({ name }) => typeof name === 'string').map((component) => [component.name!, {
          health: component.health === 'healthy' ? 'HEALTHY' : component.health === 'unhealthy' ? 'UNHEALTHY' : null,
          detail: component.health === 'healthy' ? null : component.healthDetail?.slice(0, 300) || null,
        }])),
        disk: Number.isSafeInteger(disk?.usedBytes) && Number.isSafeInteger(disk?.totalBytes) && disk!.totalBytes! > 0 ? {
          usedBytes: disk!.usedBytes!, totalBytes: disk!.totalBytes!,
          folders: folders ? Object.fromEntries(folders.map(({ name, bytes }) => [String(name), Number(bytes)])) : null,
        } : null,
      };
    } catch {
      return null;
    } finally {
      exec?.close();
    }
  }

  /**
   * What the owner is owed about this service now. Each is recorded before it is sent, under the service's lock, so it
   * is sent once however many apiservers sweep and however often one restarts.
   */
  private async dueNotices(id: string): Promise<{ accountId: string; notice: ServiceNotice }[]> {
    const row = await this.db.managedService.findUnique({ where: { id } });
    if (!row) return [];
    const now = this.now();
    const told = (kind: ServiceNotice['kind'], title: string, message: string) =>
      [{ accountId: row.accountId, notice: { serviceId: id, kind, title, message } }];

    const stopped = ['STOPPING', 'DELETED', ...TERMINAL_STATES].includes(row.state)
      || (row.state === 'AWAITING_SECRETS' && row.currentReleaseId !== null);
    if (stopped) {
      if (row.stopNoticeAt) return [];
      const message = unrequestedStop(row, now, await planEndedFor(this.db, row.accountId, row.stopReason, row.stoppedAt ?? now));
      await this.db.managedService.update({ where: { id }, data: {
        stopNoticeAt: now,
        // The stop opens the spell its automatic restart ends, so the owner hears that the app is back.
        ...(row.stopReason === 'CRASH_LOOP' ? { unhealthySince: row.unhealthySince ?? now, unhealthyNoticeAt: row.unhealthyNoticeAt ?? now } : {}),
      } });
      return message ? told('STOPPED', `${row.name} stopped`, message) : [];
    }

    if (row.state === 'RUNNING' && row.returnedFromReleaseId) {
      await this.db.managedService.update({ where: { id }, data: { returnedFromReleaseId: null } });
      const failed = await this.db.managedServiceRelease.findUnique({ where: { id: row.returnedFromReleaseId } });
      return told('RETURNED', `${row.name} is back on its previous version`,
        `The new version failed. ${failed?.failure ?? ''} The previous version runs again, with the data from before the deploy.`.replace('  ', ' '));
    }
    if (row.health === 'UNHEALTHY' && row.unhealthySince && !row.unhealthyNoticeAt
      && now.getTime() - row.unhealthySince.getTime() >= UNHEALTHY_GRACE_MS
      && (row.state !== 'RUNNING' || (row.healthCheckedAt && now.getTime() - row.healthCheckedAt.getTime() <= HEALTH_FRESH_MS))) {
      await this.db.managedService.update({ where: { id }, data: { unhealthyNoticeAt: now } });
      const minutes = Math.floor((now.getTime() - row.unhealthySince.getTime()) / 60_000);
      return told('UNHEALTHY', `${row.name} is unhealthy`,
        `It has not been healthy for ${minutes} minutes. ${row.healthDetail ?? ''}`.trim());
    }
    if (row.state === 'RUNNING' && row.health === 'HEALTHY' && !row.unhealthySince && row.unhealthyNoticeAt) {
      await this.db.managedService.update({ where: { id }, data: { unhealthyNoticeAt: null } });
      return told('RECOVERED', `${row.name} is healthy again`, 'It answers its health check again.');
    }
    const usage = storedDiskUsage(row);
    if (row.state === 'RUNNING' && row.diskLowSince && !row.diskLowNoticeAt && usage
      && (usage.foldersAt === usage.at || now.getTime() - row.diskLowSince.getTime() >= DISK_FOLDERS_WAIT_MS)) {
      await this.db.managedService.update({ where: { id }, data: { diskLowNoticeAt: now } });
      return told('DISK_LOW', `${row.name} is running out of disk space`, diskLowText(row, usage));
    }
    return [];
  }

  private async start(row: ManagedService, release: ManagedServiceRelease): Promise<void> {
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
      state: 'DEPLOYING', queuedFrom: null, queuedAt: null, stopNoticeAt: null,
      reservedCpu: row.cpu, reservedMemoryMiB: row.memoryMiB,
      reservedDiskGiB: row.diskGiB, reservedPods: 1, reservedAttachments: 1,
      reservedEphemeralMiB: sandboxSizes(this.sandbox).ephemeralMiB,
      stateDeadlineAt: row.stateDeadlineAt ?? new Date(this.now().getTime() + START_TIMEOUT_MS),
    } });
    if (replaces(row, release) && !row.snapshotReadyAt) {
      const cloned = await this.cloneVolume(row, release);
      if (!cloned) return;
      row = cloned;
    }
    const late = this.timedOut(row) && release.filesystemReadyAt !== null;
    if (late && !release.liveAt) throw new ServiceStepFailure('The hosted service did not become healthy in time.');
    if (late && row.health !== 'UNHEALTHY') {
      row = await this.db.managedService.update({ where: { id: row.id }, data: {
        health: 'UNHEALTHY', healthDetail: 'The app did not become healthy in time. Orbit keeps trying.',
        unhealthySince: row.unhealthySince ?? new Date(row.stateDeadlineAt!.getTime() - START_TIMEOUT_MS),
      } });
    }
    const currentClaim = await this.claim(row);
    if (!currentClaim && release.filesystemReadyAt) throw new ServiceStepFailure('The hosted service volume is missing.');
    try {
      await this.growClaim(row, currentClaim);
    } catch (error) {
      if (!quotaRefused(error)) throw error;
      // The size was recorded and the cluster has no room for it after all. The app is better off up, on the disk it has.
      const diskGiB = gibOf(currentClaim!.spec.resources!.requests!.storage)!;
      logger.warn(`There is no room to grow the disk of hosted service ${row.id}. It stays at ${diskGiB} GiB.`);
      row = await this.db.managedService.update({ where: { id: row.id }, data: { diskGiB, reservedDiskGiB: diskGiB } });
    }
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
      await this.recordLoss(row, pod, release.liveAt !== null);
      return;
    }
    if (pod?.metadata.deletionTimestamp) return;
    const spec = buildServiceRunPod({ ...row, ...await serviceVolume(this.db, row) }, this.sandbox, this.kube.namespace);
    if (pod && runs(pod) !== runs(spec)) {
      // The Pod of the release this one returns from. The next pass goes on once it is gone.
      await this.removePod(serviceRunPodName(row.id), row);
      return;
    }
    if (!pod) {
      if (!(await this.detached(pvc.spec.volumeName))) return;
      pod = await this.ensurePod(row, spec);
    }
    if (!pod.metadata.uid) throw new ServiceStepFailure('The hosted service Pod has no identity.');
    if (row.podUid !== pod.metadata.uid) {
      await this.db.managedService.update({ where: { id: row.id }, data: {
        podName: serviceRunPodName(row.id), podUid: pod.metadata.uid,
      } });
    }
    if (late && !podReady(pod)) {
      // The Pod itself never came up, so another one may. A ready Pod is left alone: its process may be recovering its data.
      await this.removePod(serviceRunPodName(row.id), row);
      await this.db.managedService.update({ where: { id: row.id }, data: { podName: null, podUid: null, stateDeadlineAt: null } });
      throw new ServiceStepFailure('The app’s machine did not start in time. Orbit keeps trying.');
    }
    if (!podReady(pod)) return;
    if (late) {
      await this.db.managedService.update({ where: { id: row.id }, data: { stateDeadlineAt: new Date(this.now().getTime() + START_TIMEOUT_MS) } });
    }
    // Read again: the owner may have changed the variables since this pass began, and what is sent is what is recorded.
    const { components } = await this.app(row);
    if (primaryOf(components).url) await this.ensureExpose(row, pod.metadata.uid);
    const secretInput = { serviceId: row.id, ownerId: row.accountId };
    const metadata = await this.secrets.listSecrets(secretInput);
    const secrets = await this.secrets.decryptForSupervisor(secretInput);
    if (components.some(({ name, requiredSecrets }) => requiredSecrets.some((secret) => !Object.hasOwn(secrets[name] ?? {}, secret)))) {
      await this.setAwaitingSecrets(row);
      return;
    }
    // The supervisor keeps the first configuration of a release, so what a Pod started with is recorded once, before it.
    if ((row.appliedConfig as { podUid?: string } | null)?.podUid !== pod.metadata.uid) {
      row = await this.db.managedService.update({ where: { id: row.id }, data: {
        appliedConfig: { podUid: pod.metadata.uid, components: startedWith(components, metadata) },
      } });
    }
    const healthy = await this.configure(row, release.id, components, secrets);
    if (healthy) await this.markRunning(row, release, healthy, pod.status?.podIP ?? null);
  }

  /**
   * The clone a deploy returns to: made once nothing uses the volume, and before anything is written to it. Null while it
   * is being made. Its name is recorded first, so that one made by a lost request is found, and later deleted.
   */
  private async cloneVolume(row: ManagedService, release: ManagedServiceRelease): Promise<ManagedService | null> {
    if (this.timedOut(row)) throw new ServiceStepFailure('The app’s data could not be copied in time, so the new version was not started.');
    const name = serviceSnapshotPvcName(row.id, release.sequence);
    if (row.snapshotPvcName !== name) {
      row = await this.db.managedService.update({ where: { id: row.id }, data: { snapshotPvcName: name } });
    }
    let clone = await this.claim(row, name);
    if (!clone) {
      if (!(await this.claim(row))) throw new ServiceStepFailure('The hosted service volume is missing.');
      try {
        clone = await this.createObject(this.kube.persistentVolumeClaims, this.claimSpec(row, name, row.pvcName), row);
      } catch (error) {
        if (quotaRefused(error)) throw new ServiceStepFailure('There was no room to copy the app’s data, so the new version was not started.');
        throw error;
      }
    }
    if (clone.status?.phase !== 'Bound' || clone.metadata.deletionTimestamp) return null;
    return this.db.managedService.update({ where: { id: row.id }, data: {
      snapshotReadyAt: this.now(), stateDeadlineAt: new Date(this.now().getTime() + START_TIMEOUT_MS),
    } });
  }

  private async populate(row: ManagedService, release: ManagedServiceRelease): Promise<void> {
    if (this.timedOut(row)) throw new ServiceStepFailure('The hosted service filesystem did not finish preparing in time.');
    const volume = await serviceVolume(this.db, row);
    const fill = volume.next!;
    const fromImage = fill.sourceKind === 'IMAGE';
    // One component after another, each by a Pod of its own kind.
    if (!(await this.removePod(fromImage ? serviceCopyPodName(row.id) : serviceUnpackPodName(row.id), row))) return;
    const spec = fromImage
      ? buildServiceUnpackPod({ ...row, ...volume }, this.sandbox, this.kube.namespace)
      : buildServiceCopyPod({ ...row, ...volume }, this.sandbox, this.kube.namespace);
    const pod = await this.ensurePod(row, spec);
    if (runs(pod) !== runs(spec)) {
      // The Pod that prepared the component before this one.
      await this.removePod(spec.metadata.name!, row);
      return;
    }
    const phase = sandboxPodState(pod);
    let output = terminationMessage(pod);
    if (phase.state === 'ENDED' && phase.phase === 'Failed') {
      throw new ServiceStepFailure(volumeRefusal(terminationMessage(pod)) ?? 'The hosted service filesystem could not be prepared.');
    }
    if (fromImage) {
      if (phase.state !== 'ENDED' || phase.phase !== 'Succeeded') return;
    } else {
      if (!podReady(pod)) return;
      const source = await this.sourceSandbox(row.accountId, fill.sourceSandboxId!);
      if (!source?.podName) throw new ServiceStepFailure('The source sandbox is no longer running.');
      const sourcePod = await this.sourceKube.pods.get(source.podName);
      if (sourcePod?.metadata.labels?.['orbit.dev/sandbox'] !== source.id || !podReady(sourcePod)) {
        throw new ServiceStepFailure('The source sandbox Pod is unavailable.');
      }
      await this.db.managedService.update({ where: { id: row.id }, data: { podName: spec.metadata.name } });
      const deadline = Date.now() + COPY_TIMEOUT_MS;
      let copy = await this.copyFilesystem(source.podName, spec.metadata.name!, serviceImportCommand(fill), deadline);
      if (copy.exitCode === COPY_TOO_LARGE && fill.previousRootDir) {
        // It does not fit beside the release it replaces, which the clone has too.
        copy = await this.copyFilesystem(source.podName, spec.metadata.name!, serviceImportCommand(fill, true), deadline);
      }
      if (copy.exitCode !== 0) {
        throw new ServiceStepFailure(volumeRefusal(copy.stderr) ?? 'The source filesystem could not be copied to the hosted service.');
      }
      output = copy.stderr;
    }
    const skipped = skippedFolders(output, fill.folders);
    const notKept: FolderNotKept[] = skipped.map(({ folder: { path }, reason }) => ({ path, reason }));
    const folders = asJson(storedFolders(row.folders).filter(({ name }) => !skipped.some(({ folder }) => folder.name === name)));
    const components = componentsOf(release, row).map((component) => (component.name === fill.name
      ? { ...component, ready: true, ...(notKept.length ? { notKept: [...component.notKept ?? [], ...notKept] } : {}) } : component));
    await this.db.$transaction([
      this.db.managedServiceRelease.update({ where: { id: release.id }, data: {
        components: componentsJson(components), folders, ...(components.every(({ ready }) => ready) ? { filesystemReadyAt: this.now() } : {}),
      } }),
      this.db.managedService.update({ where: { id: row.id }, data: {
        folders, podName: null, stateDeadlineAt: new Date(this.now().getTime() + START_TIMEOUT_MS),
      } }),
    ]);
  }

  /** One copy, and how its import ended. The import may end before the source does: it refuses a folder at once. */
  private async copyFilesystem(
    sourcePod: string, targetPod: string, command: string[], deadline: number,
  ): Promise<{ exitCode: number; stderr: string }> {
    let stderr = '';
    const target = await this.kube.exec(targetPod, {
      command, container: SERVICE_COPY_CONTAINER, stdin: true,
      onStderr: (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-4096); },
    });
    let source: KubeExec | undefined;
    let closed = false;
    void target.done.then(
      ({ exitCode }) => { if (exitCode !== 0) source?.close(); },
      () => source?.close(),
    );
    let pending = Promise.resolve();
    const transfer = async () => {
      try {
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
      } catch (error) {
        const ended = await within(target.done, 2_000).catch(() => null);
        if (ended && ended.exitCode !== 0) return { exitCode: ended.exitCode, stderr };
        throw error;
      }
      target.closeStdin();
      return { exitCode: (await target.done).exitCode, stderr };
    };
    try {
      return await within(transfer(), Math.max(1, deadline - Date.now()));
    } finally {
      closed = true;
      source?.close();
      target.close();
    }
  }

  private async configure(
    row: ManagedService, release: string, components: ServiceComponent[], secrets: Record<string, Record<string, string>>,
  ): Promise<{ pubKey: string | null; roots: string[] } | null> {
    const published = components.find(({ url }) => url);
    const out: Buffer[] = [];
    let refusal = '';
    let outputSize = 0;
    const exec = await this.kube.exec(serviceRunPodName(row.id), {
      command: [...SERVICE_CONFIGURE_COMMAND], container: SERVICE_RUN_CONTAINER, stdin: true,
      onStdout: (chunk) => {
        outputSize += chunk.length;
        if (outputSize <= 4096) out.push(chunk);
      },
      onStderr: (chunk) => { refusal = (refusal + chunk.toString('utf8')).slice(0, 4096); },
    });
    void exec.done.catch(() => undefined);
    const payload = Buffer.from(JSON.stringify({
      release, edgeKey: this.sandbox.preview!.edgePublicKey, public: published?.name ?? '',
      components: components.map((component) => ({
        name: component.name, user: component.runUser ?? undefined, command: ['/bin/sh', '-c', component.command],
        cwd: component.image?.workingDir ?? undefined, port: component.port, healthPath: component.healthPath ?? undefined,
        health: component.preset ?? undefined, stopSignal: component.stopSignal ?? undefined, dependsOn: component.dependsOn,
        // In the order they give way: the image, then the variables, then the secrets.
        env: component.image?.env ?? [], environment: component.environment, secrets: secretsFor(component, components, secrets),
      })),
    }));
    try {
      if (payload.length > 1 << 20) throw new ServiceStepFailure('The hosted service configuration exceeds 1 MiB.');
      const send = async () => {
        for (let i = 0; i < payload.length; i += 64 * 1024) await exec.write(payload.subarray(i, i + 64 * 1024));
        exec.closeStdin();
        return exec.done;
      };
      if ((await within(send(), 15_000)).exitCode !== 0) {
        const why = configurationRefusal(refusal);
        if (why) throw new ServiceStepFailure(why);
        return null;
      }
      if (outputSize > 4096 || !out.length) return null;
      const answer = JSON.parse(Buffer.concat(out).toString()) as { state?: string; ingress?: { pubKey?: string }; roots?: string[] };
      if (published && !/^[a-f0-9]{64}$/.test(answer.ingress?.pubKey ?? '')) return null;
      return answer.state === 'healthy' ? { pubKey: answer.ingress?.pubKey ?? null, roots: answer.roots ?? [] } : null;
    } finally {
      payload.fill(0);
      exec.close();
    }
  }

  private async markRunning(
    row: ManagedService, release: ManagedServiceRelease, supervisor: { pubKey: string | null; roots: string[] }, podIp: string | null,
  ): Promise<void> {
    const now = this.now();
    const replaced = replaces(row, release)
      ? await this.db.managedServiceRelease.findUnique({ where: { id: row.currentReleaseId! } }) : null;
    await this.db.$transaction([
      this.db.managedService.update({ where: { id: row.id, state: 'DEPLOYING', stopReason: null }, data: {
        state: 'RUNNING', currentReleaseId: release.id, runStartedAt: now, lastHealthyAt: now, stateDeadlineAt: null,
        podIp, health: 'HEALTHY', healthDetail: null, healthCheckedAt: now, nextRetryAt: null, retryAttempt: 0,
        targetReleaseId: release.id,
        ...(this.options.backups ? {
          // A new release is copied at once, and the data of an app that was stopped within the hour, like any other.
          backupDueAt: row.currentReleaseId === release.id ? earlier(row.backupDueAt, now, BACKUP_EVERY_MS) : now,
          backupLateAt: earlier(row.backupLateAt, now, BACKUP_LATE_MS),
          logDueAt: now,
        } : {}),
        // A new release works: the one before it can be returned to while its files are there, and the clone goes.
        ...(replaced ? { previousReleaseId: componentsOf(replaced, row).every(({ rootDir }) => supervisor.roots.includes(rootDir)) ? replaced.id : null } : {}),
        ...(row.snapshotPvcName ? {
          snapshotPvcName: null, snapshotReadyAt: null, retiredPvcNames: [...row.retiredPvcNames, row.snapshotPvcName],
        } : {}),
      } }),
      this.db.managedServiceRun.create({ data: { serviceId: row.id, cpu: row.cpu, startedAt: now } }),
      this.db.managedServiceRelease.updateMany({
        where: { serviceId: row.id, state: 'LIVE', id: { not: release.id } }, data: { state: 'SUPERSEDED', endedAt: now },
      }),
      this.db.managedServiceRelease.update({
        where: { id: release.id }, data: { state: 'LIVE', liveAt: release.liveAt ?? now },
      }),
      this.db.managedSandboxRoute.updateMany({
        where: { serviceId: row.id, revokedAt: null }, data: { peerPublicKey: supervisor.pubKey, peerRunStartedAt: now },
      }),
    ]);
  }

  /** `live`: the release has been healthy before. One that never was is given up on after five lost Pods. */
  private async recordLoss(row: ManagedService, pod: Pod | null, live: boolean): Promise<void> {
    await this.removePod(serviceRunPodName(row.id), row);
    const now = this.now();
    const recent = row.podFailureTimes.filter((at) => at.getTime() > now.getTime() - CRASH_WINDOW_MS);
    recent.push(now);
    const tripped = recent.length >= 5;
    const finishedAt = pod?.metadata.uid === row.podUid
      ? pod?.status?.containerStatuses?.[0]?.state?.terminated?.finishedAt : undefined;
    const lostAt = finishedAt && new Date(finishedAt) < now ? new Date(finishedAt) : now;
    const crashLoops = row.crashLoops + 1;
    await this.db.$transaction(async (tx) => {
      await this.endRun(row, finishedAt ? new Date(finishedAt) : now, tx);
      await tx.managedService.update({ where: { id: row.id, stopReason: row.stopReason }, data: {
        state: tripped && live ? 'STOPPING' : 'DEPLOYING',
        stopReason: tripped && live ? 'CRASH_LOOP' : null,
        podName: null, podUid: null, podIp: null, runStartedAt: null, stateDeadlineAt: null,
        ...(tripped && live ? { crashLoops, nextRetryAt: new Date(now.getTime() + doubled(CRASH_LOOP_RETRY_MS, crashLoops, CRASH_LOOP_RETRY_MAX_MS)) } : {}),
        ...(live ? {
          health: 'UNHEALTHY', healthDetail: 'The app stopped unexpectedly. Orbit is starting it again.',
          unhealthySince: row.unhealthySince ?? lostAt,
        } : {}),
        podFailureTimes: recent, crashCount: recent.length, crashWindowStartedAt: recent[0],
      } });
    });
    if (tripped && !live) {
      throw new ServiceStepFailure(volumeRefusal(terminationMessage(pod)) ?? 'The new release failed five times in ten minutes.');
    }
  }

  private async missingRequiredSecrets(row: ManagedService): Promise<boolean> {
    const required = (await this.app(row)).components.flatMap(({ name: component, requiredSecrets }) => requiredSecrets.map((name) => ({ component, name })));
    if (!required.length) return false;
    const statuses = await this.secrets.secretStatuses({ serviceId: row.id, ownerId: row.accountId, required });
    return statuses.some(({ set }) => !set);
  }

  private async setAwaitingSecrets(row: ManagedService): Promise<void> {
    await this.db.managedService.update({ where: { id: row.id }, data: {
      state: 'AWAITING_SECRETS', stateDeadlineAt: null, nextRetryAt: null, retryAttempt: 0,
      health: null, healthDetail: null, unhealthySince: null, unhealthyNoticeAt: null,
    } });
    const gone = await Promise.all([serviceRunPodName(row.id), serviceUnpackPodName(row.id), serviceCopyPodName(row.id)]
      .map((name) => this.removePod(name, row)));
    if (gone.every(Boolean)) {
      await this.endRun(row);
      await this.db.managedService.update({ where: { id: row.id }, data: { podName: null, podUid: null, podIp: null, runStartedAt: null } });
    }
  }

  private async requestStop(row: ManagedService, stopReason: ManagedServiceStopReason | null, ownerAsked = false): Promise<void> {
    const pendingPurge = row.stopReason === 'ACCOUNT_DISABLED' || row.stopReason === 'ACCOUNT_DELETED';
    const reason = pendingPurge && stopReason !== 'ACCOUNT_DELETED' ? row.stopReason : stopReason;
    const stopping = await this.db.managedService.update({ where: { id: row.id, stopReason: row.stopReason }, data: {
      state: 'STOPPING', stopReason: reason, stopNoticeAt: ownerAsked ? this.now() : null,
    } });
    return this.finishStop(stopping);
  }

  private async finishStop(row: ManagedService): Promise<void> {
    const purge = row.state === 'DELETED' || row.stopReason === 'ACCOUNT_DISABLED' || row.stopReason === 'ACCOUNT_DELETED';
    const gone = await Promise.all([
      serviceRunPodName(row.id), serviceUnpackPodName(row.id), serviceCopyPodName(row.id),
      ...(purge || row.restoreId ? [serviceBackupPodName(row.id)] : []),
    ].map((name) => this.removePod(name, row)));
    if (!gone.every(Boolean)) return;
    await this.endRun(row);
    if (!await this.removePolicy(row)) return;
    if (purge) {
      // The app's data goes with it: its volume, the clone of a deploy under way, and any not deleted yet.
      const names = new Set([row.pvcName, ...(row.snapshotPvcName ? [row.snapshotPvcName] : []), ...row.retiredPvcNames, ...row.backupClaims]);
      const removed = await Promise.all([...names].map((name) => this.removeClaim(row, name)));
      if (!removed.every(Boolean)) return;
    }
    const target = await targetRelease(this.db, row);
    const now = this.now();
    const state = purge ? 'DELETED' : row.stopReason === 'CRASH_LOOP' ? 'CRASH_LOOP' : row.failure && !row.stopReason ? 'FAILED' : 'STOPPED';
    await this.db.$transaction(async (tx) => {
      // Stopped in the middle of a deploy: the next start runs the release that worked, on its own data.
      if (!purge && replaces(row, target)) {
        await this.returnToCurrent(tx, row, target, row.failure ?? 'The app was stopped before the new version was healthy.', {});
      }
      await tx.managedService.update({ where: { id: row.id, stopReason: row.stopReason }, data: {
        state, podName: null, podUid: null, podIp: null, health: null, healthDetail: null, runStartedAt: null, stateDeadlineAt: null, queuedFrom: null, queuedAt: null,
        stoppedAt: now, reservedCpu: 0, reservedMemoryMiB: 0, reservedEphemeralMiB: 0, reservedPods: 0, reservedAttachments: 0,
        ...(state === 'CRASH_LOOP' ? {} : { unhealthySince: null, unhealthyNoticeAt: null, nextRetryAt: null, retryAttempt: 0, crashLoops: 0 }),
        ...(purge ? { deletedAt: now, reservedDiskGiB: 0, snapshotPvcName: null, snapshotReadyAt: null, retiredPvcNames: [], ...NO_BACKUP_JOB, backupClaims: [] } : {}),
        restoreId: null,
      } });
      if (billingEnabled()) await wakeAllowanceHeldSandboxes(tx, row.accountId, now);
      if (row.restoreId) {
        await tx.managedServiceRestore.updateMany({
          where: { id: row.restoreId, state: 'RUNNING' },
          data: { state: 'FAILED', endedAt: now, failure: 'The app was stopped before its data was restored, so it has the data from before.' },
        });
      }
      if (purge) {
        // The copies outlive the app.
        await tx.managedServiceBackupSet.updateMany({ where: { serviceId: row.id }, data: {
          closedAt: now, purgeAt: new Date(now.getTime() + KEPT_AFTER_DELETE_MS),
        } });
      }
      await tx.managedServiceRelease.updateMany({
        where: { serviceId: row.id, state: { in: ['PENDING', 'DEPLOYING'] } },
        data: { state: 'FAILED', endedAt: now, failure: row.failure ?? 'The hosted service stopped before the release became healthy.' },
      });
      if (purge) await tx.managedServiceSecret.deleteMany({ where: { serviceId: row.id } });
      await tx.managedSandboxRoute.updateMany({ where: { serviceId: row.id }, data: {
        peerPublicKey: null, peerRunStartedAt: null, ...(purge ? { revokedAt: now } : {}),
      } });
    });
  }

  async endRun(row: ManagedService, at = this.now(), tx: Prisma.TransactionClient = this.db): Promise<void> {
    const endedAt = row.runStartedAt && row.runStartedAt > at ? row.runStartedAt : at;
    await tx.managedServiceRun.updateMany({ where: { serviceId: row.id, endedAt: null }, data: { endedAt } });
  }

  /** What a component's source is now: an image pinned to its digest, or a sandbox that runs. */
  private async source(caller: Caller, component: ServiceComponent): Promise<{ digest: string | null; image: ComponentImage }> {
    if (component.sourceKind === 'SANDBOX') {
      const sandbox = await this.sourceSandbox(caller.accountId, component.sourceSandboxId!);
      if (!sandbox) throw new NotFoundException('No running Linux sandbox can be promoted from that ID.');
      const env = Array.isArray(sandbox.imageEnv) ? sandbox.imageEnv.filter((entry): entry is string => typeof entry === 'string') : [];
      // Everything in a sandbox runs as root, and so do the files it made.
      return { digest: null, image: { env, user: null, workingDir: sandbox.imageWorkingDir, ...declared(component, sandbox.imageVolumes) } };
    }
    let image: ResolvedSandboxImage;
    try {
      image = await this.images.resolve(component.imageRef!);
    } catch (error) {
      if (error instanceof SandboxImageRefused) throw new BadRequestException(error.message);
      if (error instanceof RegistryUnavailable) throw new ConflictException(`The registry of ${component.imageRef} did not answer, so nothing was changed. Try again later.`);
      throw error;
    }
    const { digest, env, user, workingDir, volumes } = image;
    return { digest, image: { env, user: user ?? null, workingDir, ...declared(component, volumes) } };
  }

  private sourceSandbox(accountId: string, id: string) {
    return this.db.managedSandbox.findFirst({
      where: { id, accountId, deploymentId: this.deploymentId, kind: 'LINUX', state: 'RUNNING', pvcName: { not: null } },
      select: { id: true, podName: true, imageEnv: true, imageWorkingDir: true, imageVolumes: true },
    });
  }

  async owned(caller: Caller, id: string): Promise<ManagedService> {
    const row = await this.db.managedService.findFirst({
      where: { id, accountId: caller.accountId, deploymentId: this.deploymentId, deletedAt: null, state: { not: 'DELETED' } },
    });
    if (!row) throw new NotFoundException('Hosted service not found.');
    return row;
  }

  private accountDisabled(account: EligibleAccount): boolean {
    return accountOff(account) || (account.kind === 'PERSONAL' && !account.user);
  }

  /** Refuses an account that may not create or start hosted services: disabled, turned off in Settings, or a team without a plan. */
  async requireEligible(db: Pick<PrismaClient, 'account'>, accountId: string): Promise<void> {
    const account = await db.account.findUnique({ where: { id: accountId }, select: ELIGIBLE_ACCOUNT_SELECT });
    if (!this.enabled || !this.sandbox.preview || !account || this.accountDisabled(account) || !accountServicesEnabled(account)) {
      throw new ForbiddenException('Hosted services are unavailable for this account.');
    }
    if (planNotStarted(account)) {
      throw new ForbiddenException({ code: TEAM_PLAN_NOT_STARTED, message: `Hosted services are unavailable: ${noPlanReason(planEnded(account))}.` });
    }
  }

  /** What the account's plan has against running this service too, with the account's sandbox lock taken first. */
  private async overPlan(tx: Prisma.TransactionClient, row: Pick<ManagedService, 'id' | 'accountId' | 'cpu'>): Promise<ComputeLimit | null> {
    await lockSandboxAccount(tx, row.accountId);
    return limitOf(tx, { accountId: row.accountId, asked: 'SERVICE', cpu: row.cpu, serviceId: row.id, at: this.now() });
  }

  /** Refuses to start a service that is not running, when billing is on and the account's plan does not let it (billing-limits.ts). */
  async requireWithinPlan(tx: Prisma.TransactionClient, row: Pick<ManagedService, 'id' | 'accountId' | 'cpu'>): Promise<void> {
    const limit = billingEnabled() ? await this.overPlan(tx, row) : null;
    if (limit) throw limitRefusal(limit, `A hosted service of ${coresText(row.cpu)} was not started`, 'A hosted service does not wait in a queue: start it again then.');
  }

  /**
   * Serialize external effects across apiservers. The lock transaction only
   * holds the advisory lock. State writes use committed units on the client,
   * so the admission webhook can see intent before a Kubernetes request.
   */
  serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    return this.db.$transaction(async (lock) => {
      await lock.$executeRaw`SELECT pg_advisory_xact_lock(${SERVICE_LOCK_NAMESPACE}::int, hashtext(${id}))`;
      return work();
    }, { timeout: COPY_TIMEOUT_MS + 60_000 });
  }

  private labels(row: Pick<ManagedService, 'id'>) {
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

  async claim(row: ManagedService, name = row.pvcName) {
    const pvc = await this.kube.persistentVolumeClaims.get(name);
    this.assertOwned(row, pvc);
    return pvc;
  }

  private ensureClaim(row: ManagedService) {
    return this.createObject(this.kube.persistentVolumeClaims, this.claimSpec(row, row.pvcName), row);
  }

  claimSpec(row: Pick<ManagedService, 'id' | 'diskGiB'>, name: string, cloneOf?: string): PersistentVolumeClaim {
    return {
      apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      metadata: { name, namespace: this.kube.namespace, labels: this.labels(row) },
      spec: {
        storageClassName: this.sandbox.storageClass, accessModes: ['ReadWriteOnce'], volumeMode: 'Filesystem',
        resources: { requests: { storage: `${row.diskGiB}Gi` } },
        ...(cloneOf ? { dataSource: { kind: 'PersistentVolumeClaim', name: cloneOf } } : {}),
      },
    };
  }

  private async findPod(name: string, row: ManagedService) {
    const pod = await this.kube.pods.get(name);
    this.assertOwned(row, pod);
    return pod;
  }

  private async ensurePod(row: ManagedService, spec: Pod): Promise<Pod> {
    return (await this.findPod(spec.metadata.name!, row)) ?? this.createObject(this.kube.pods, spec, row);
  }

  async createObject<T extends OwnedObject>(resource: Pick<KubeResource<T>, 'create' | 'get'>, spec: T, row: ManagedService): Promise<T> {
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

  async removePod(name: string, row: ManagedService): Promise<boolean> {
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

/** Why an app stopped when its owner did not ask it to, in words for them. Null for a stop they asked for. */
function unrequestedStop(row: ManagedService, now: Date, planEnded: boolean): string | null {
  if (row.state === 'AWAITING_SECRETS') return 'A secret it needs was removed. It starts again once the secret is set.';
  switch (row.stopReason) {
    case 'CRASH_LOOP': {
      const minutes = row.nextRetryAt ? Math.max(1, Math.round((row.nextRetryAt.getTime() - now.getTime()) / 60_000)) : null;
      return `It failed five times in ten minutes.${minutes ? ` Orbit tries again in ${minutes} minutes.` : ''}`;
    }
    case 'AGENT':
      return row.state === 'DELETED' ? null : 'An agent stopped it.';
    case 'ADMIN':
      return 'An administrator stopped it.';
    case 'ACCOUNT_DISABLED':
      return 'An administrator disabled your account. The app and its data are deleted.';
    case 'TURNED_OFF_IN_SETTINGS':
      return 'Hosted apps were turned off in Settings.';
    case 'SWITCHED_OFF':
      return 'Hosted apps are no longer available to your account on this server.';
    case 'PLAN_LIMIT':
      return 'No core-hours are left on this account. Its files are kept, and Orbit starts it again once an hour is available.';
    case 'PLAN_NOT_STARTED':
      return planEnded ? "This team's plan has ended. Its files are kept, and Orbit starts it again once a new plan starts."
        : "This team's plan has not started. Its files are kept, and Orbit starts it again once the plan starts.";
    case null:
      return row.failure ? `The new release failed. ${row.failure}` : null;
    default:
      return null;
  }
}

/** What a component gets as secrets: its own, and the address of the database it starts after. Never another component's. */
function secretsFor(
  component: ServiceComponent, components: ServiceComponent[], secrets: Record<string, Record<string, string>>,
): Record<string, string> {
  const database = databaseFor(component, components);
  const password = database && secrets[database.name]?.[POSTGRES_PASSWORD];
  if (database && !password) throw new ServiceStepFailure('The password of the app’s database is missing.');
  return { ...secrets[component.name], ...(database ? { [DATABASE_URL]: databaseUrl(database.name, password!) } : {}) };
}

/** A new secret among the others: together they must fit the start configuration, and the search of every log line for them. */
export function refuseTooManySecrets(others: { valueEnc: string }[], plaintext: string): void {
  if (others.length >= APP_SECRETS_MAX) throw new BadRequestException(`An app has at most ${APP_SECRETS_MAX} secrets.`);
  const bytes = others.reduce((sum, { valueEnc }) => sum + Buffer.byteLength(valueEnc.split(':')[2] ?? '', 'base64'), Buffer.byteLength(plaintext));
  if (bytes > APP_SECRETS_MAX_BYTES) throw new BadRequestException(`An app's secrets are at most ${APP_SECRETS_MAX_BYTES / 1024} KiB together.`);
}

interface HealthReading {
  healthy: boolean;
  detail: string;
  since: Date | null;
  components: Record<string, { health: 'HEALTHY' | 'UNHEALTHY' | null; detail: string | null }>;
  disk: { usedBytes: number; totalBytes: number; folders: Record<string, number> | null } | null;
}

/** The disk as the supervisor last read it. The folders' own sizes may be older. */
export interface StoredDiskUsage {
  usedBytes: number;
  totalBytes: number;
  at: string;
  folders: Record<string, number> | null;
  foldersAt: string | null;
}

export const storedDiskUsage = (row: Pick<ManagedService, 'diskUsage'>): StoredDiskUsage | null => row.diskUsage as unknown as StoredDiskUsage | null;

/** A new reading, and whether the disk is nearly full. It stays so until clearly less is used. */
function diskChange(
  row: ManagedService, { usedBytes, totalBytes, folders }: NonNullable<HealthReading['disk']>, now: Date,
): Prisma.ManagedServiceUpdateManyMutationInput {
  const last = storedDiskUsage(row);
  const at = now.toISOString();
  const usage: StoredDiskUsage = {
    usedBytes, totalBytes, at, folders: folders ?? last?.folders ?? null, foldersAt: folders ? at : last?.foldersAt ?? null,
  };
  const used = usedBytes / totalBytes;
  return {
    diskUsage: usage as unknown as Prisma.InputJsonValue,
    ...(used >= DISK_LOW_AT ? { diskLowSince: row.diskLowSince ?? now } : used < DISK_LOW_OVER_AT ? { diskLowSince: null, diskLowNoticeAt: null } : {}),
  };
}

const gibText = (bytes: number): string => `${(bytes / 2 ** 30).toFixed(1)} GiB`;

/** The folders share the disk, so the owner is told which one uses the most of it. */
function diskLowText(row: ManagedService, { usedBytes, totalBytes, folders }: StoredDiskUsage): string {
  const [largest] = Object.entries(folders ?? {}).sort(([, a], [, b]) => b - a);
  const rest = usedBytes - Object.values(folders ?? {}).reduce((sum, bytes) => sum + bytes, 0);
  const mounted = storedFolders(row.folders).some(({ name }) => name === largest?.[0]);
  return [
    `Its disk is ${Math.round(usedBytes / totalBytes * 100)}% full: ${gibText(totalBytes - usedBytes)} of ${gibText(totalBytes)} is free.`,
    largest ? `The folder ${largest[0]}${mounted ? '' : ', which the app no longer sees,'} uses the most, ${gibText(largest[1])}.` : '',
    largest && rest > largest[1] ? `The app’s program and what it writes outside its folders use ${gibText(rest)}.` : '',
    'Free some space, or ask an agent to grow the disk.',
  ].filter(Boolean).join(' ');
}

const noRoom = (message: string): ConflictException => new ConflictException({ code: 'SERVICE_NO_ROOM', message });

/** What a source declares as VOLUME, as a component stores it. */
function declared(component: ServiceComponent, volumes: unknown): Pick<ComponentImage, 'volumes'> {
  const paths = declaredPaths(Array.isArray(volumes) ? volumes.filter((path): path is string => typeof path === 'string') : []);
  if (paths.length > IMAGE_VOLUMES_MAX) throw new BadRequestException(`The image of ${component.name} declares more than ${IMAGE_VOLUMES_MAX} folders.`);
  return paths.length ? { volumes: paths } : {};
}
const IMAGE_VOLUMES_MAX = 4 * SERVICE_FOLDERS_MAX;

/** Why the supervisor refused to start a component, such as a user its image does not have. No other output is shown. */
function configurationRefusal(output: string): string | null {
  const refused = /^orbit-sandbox-init: (components? [^\n]{1,300})/.exec(output);
  return refused ? `The app could not be started: ${refused[1].replace(/[^\x20-\x7e]/g, '?')}.` : null;
}

export const asJson = (folders: ServiceFolder[]): Prisma.InputJsonValue => folders as unknown as Prisma.InputJsonValue;

/** What a run Pod runs, and on which volume: two that differ belong to two releases. */
function runs(pod: Pod): string {
  const { containers, volumes } = pod.spec as { containers?: { command?: string[] }[]; volumes?: { persistentVolumeClaim?: { claimName?: string } }[] };
  return JSON.stringify([containers?.[0]?.command, volumes?.find((v) => v.persistentVolumeClaim)?.persistentVolumeClaim?.claimName]);
}

/** The supervisor's exit code for a filesystem that does not fit (src/sandbox-init/service_volume.go). */
const COPY_TOO_LARGE = 3;

/** Why the supervisor refused a release's files, for the app's owner; null for any other output, which is never shown. */
function volumeRefusal(output: string | undefined): string | null {
  const folder = /FOLDER_REFUSED: ([^\n]{1,600})/.exec(output ?? '');
  if (folder) return `A folder cannot be kept: ${folder[1].replace(/[^\x20-\x7e]/g, '?')}.`;
  return output?.includes('IMAGE_TOO_LARGE') ? 'The new version does not fit on the app’s disk.' : null;
}

/** The image's own folders the supervisor left out, and why (src/sandbox-init/service_volume.go). */
function skippedFolders(output: string | undefined, folders: ServiceFolder[]): { folder: ServiceFolder; reason: string }[] {
  const lines = (output ?? '').split('\n').flatMap((line) => line.split('FOLDER_SKIPPED: ').slice(1));
  return folders.filter(({ fromImage }) => fromImage).flatMap((folder) => {
    const line = lines.find((text) => text.startsWith(`${folder.name} (`));
    if (!line) return [];
    const why = line.slice(`${folder.name} (${folder.path}): `.length).replace(/[^\x20-\x7e]/g, '?').trim();
    return [{ folder, reason: `${why || 'it cannot be kept there'}.` }];
  });
}

/** What the supervisor wrote as it ended. No code of the app can write it (src/sandbox-init/mounts.go). */
const terminationMessage = (pod: Pod | null): string | undefined => pod?.status?.containerStatuses?.[0]?.state?.terminated?.message;

export function podReady(pod: Pod | null): boolean {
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
  seats: true,
  ...BILLED,
  closedAt: true,
  preferences: true,
  user: { select: { disabledAt: true, preferences: true } },
} as const satisfies Prisma.AccountSelect;
type EligibleAccount = Prisma.AccountGetPayload<{ select: typeof ELIGIBLE_ACCOUNT_SELECT }>;

export async function within<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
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
