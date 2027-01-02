import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { ManagedSandboxRoute, ManagedService, ManagedServiceDomain, ManagedServiceRelease } from '@prisma/client';
import { toUuid } from '@orbit/shared';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { planEndedFor } from '../accounts/allowances';
import { preferencesHolderOf, WORK_PREFERENCES } from '../auth/work-people';
import { accountPreviewHost, PREVIEW_ACCOUNT_SITE, previewSignupSite } from '../preview/preview-domain';
import { PrismaService } from '../prisma/prisma.service';
import type { OwnerRequestsService, OwnerRequestView } from '../owner-requests/owner-requests.service';
import { ownerSecretValueError } from '../owner-requests/owner-secrets.service';
import {
  checkedPublicPreviewMinutes,
  NOT_PUBLIC,
  PREVIEW_PUBLIC_OFF,
  PUBLIC_PREVIEW_MAX_MINUTES,
  publicPreviewActive,
  publicPreviewsEnabled,
} from './sandbox-preview';
import {
  canonicalServiceCreateTarget,
  canonicalServiceDeployTarget,
  canonicalServiceDomainAddTarget,
  canonicalServiceGrowDiskTarget,
  claimServiceApproval,
  refuseServiceWriteInMode,
  SERVICE_CREATE_APPROVAL_TOOL_NAME,
  SERVICE_DELETE_APPROVAL_TOOL_NAME,
  SERVICE_DEPLOY_APPROVAL_TOOL_NAME,
  SERVICE_DOMAIN_ADD_APPROVAL_TOOL_NAME,
  SERVICE_DOMAIN_REMOVE_APPROVAL_TOOL_NAME,
  SERVICE_GROW_DISK_APPROVAL_TOOL_NAME,
  SERVICE_RESTART_APPROVAL_TOOL_NAME,
  SERVICE_ROLLBACK_APPROVAL_TOOL_NAME,
  SERVICE_SESSION_REFUSED,
  SERVICE_START_APPROVAL_TOOL_NAME,
  SERVICE_STOP_APPROVAL_TOOL_NAME,
  SERVICES_UNAVAILABLE,
} from './service-approval';
import {
  backupView, SERVICE_BACKUPS, type ServiceBackupList, type ServiceBackups, type ServiceBackupView,
} from './service-backups';
import {
  type ComponentInput, componentsOf, pendingChanges, primaryOf, type PendingChange, providedByOrbit, SERVICE_COMPONENTS_MAX,
} from './service-components';
import { type FolderNotKept, keptFolders, SERVICE_FOLDERS_MAX } from './service-folders';
import { SERVICE_DOMAINS, SERVICE_DOMAINS_OFF, type ServiceDomains, type ServiceDomainView } from './service-domains';
import { restoreEligible } from './service-restore-eligibility';
import {
  type ServiceLifecycle,
  type ServiceLogsOptions,
  type ServiceLogsResult,
  storedDiskUsage,
} from './service-lifecycle';
import type { ServiceSecretMetadata, ServiceSecretStatus } from './service-secret-store';
import { isTimeZone, sandboxUsage, type SandboxUsage } from './sandbox-usage';
import { SERVICE_LIFECYCLE } from './service-sweep';

export {
  SERVICE_APPROVAL_REQUIRED,
  SERVICE_REFUSED_IN_MODE,
  SERVICE_SESSION_REFUSED,
  SERVICES_UNAVAILABLE,
} from './service-approval';

/**
 * Answers 404 while hosted services are off or unavailable in this process
 * (docs/cloud-services-design.md §5), before any credential is read.
 */

export class ServiceCreateDto {
  @IsString() @MaxLength(63) name!: string;
  @IsOptional() @IsString() @MaxLength(500) purpose?: string;
  /** The app's components. Without it, the fields after it are those of one component, `web`. */
  @IsOptional() @IsArray() @ArrayMaxSize(SERVICE_COMPONENTS_MAX) components?: ComponentInput[];
  @IsOptional() @IsObject() from?: { sandboxId?: string; image?: string };
  @IsOptional() @IsString() @MaxLength(4096) command?: string;
  @IsOptional() @IsInt() @Min(1024) @Max(65535) port?: number;
  @IsOptional() @IsString() @MaxLength(256) healthPath?: string;
  @IsOptional() @IsString() @MaxLength(130) user?: string;
  @IsOptional() @IsString() @MaxLength(16) stopSignal?: string;
  @IsOptional() @IsObject() environment?: Record<string, string>;
  @IsOptional() @IsNumber() cpu?: number;
  /** The one disk the app's components and folders share. Left out, 4 GiB for each quarter core. */
  @IsOptional() @IsInt() @Min(1) diskGiB?: number;
  @IsOptional() @IsIn(['owner', 'public']) visibility?: 'owner' | 'public';
  @IsOptional() @IsInt() @Min(1) @Max(PUBLIC_PREVIEW_MAX_MINUTES) publicMinutes?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(16) @IsString({ each: true }) requiredSecrets?: string[];
  /** Approval card id for runner-authenticated calls (always required). */
  @IsOptional() @IsString() approvalId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(SERVICE_FOLDERS_MAX) folders?: { name: string; path: string }[];
}

export class ServiceDeployDto {
  /** The components that change. Without it, the fields after it are those of the app's only component. */
  @IsOptional() @IsArray() @ArrayMaxSize(2 * SERVICE_COMPONENTS_MAX) components?: ComponentInput[];
  @IsOptional() @IsObject() from?: { sandboxId?: string; image?: string };
  @IsOptional() @IsString() @MaxLength(4096) command?: string;
  @IsOptional() @IsString() @MaxLength(256) healthPath?: string | null;
  @IsOptional() @IsString() @MaxLength(130) user?: string | null;
  @IsOptional() @IsString() @MaxLength(16) stopSignal?: string | null;
  @IsOptional() @IsObject() environment?: Record<string, string>;
  @IsOptional() @IsArray() @ArrayMaxSize(16) @IsString({ each: true }) requiredSecrets?: string[];
  @IsOptional() @IsString() approvalId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(SERVICE_FOLDERS_MAX) folders?: { name: string; path: string }[];
}

export class ServiceEnvironmentDto {
  /** Every variable of the component: one left out is removed. */
  @IsObject() environment!: Record<string, string>;
}

export class ServiceRestoreDto {
  /** One of the two: a copy, or the moment to bring the data back to. */
  @IsOptional() @IsString() backupId?: string;
  @IsOptional() @IsISO8601({ strict: true }) at?: string;
  /** Replaces the app's data without copying it first, so that it cannot be undone: for a volume that cannot be read. */
  @IsOptional() @IsBoolean() withoutUndo?: boolean;
}

export class ServiceActionApprovalDto {
  @IsOptional() @IsString() approvalId?: string;
}

export class ServiceGrowDiskDto {
  /** The size the disk is to have, not what is added to it. */
  @IsInt() @Min(1) diskGiB!: number;
  @IsOptional() @IsString() approvalId?: string;
}

export class ServiceSecretRequestDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(8) @IsString({ each: true }) names!: string[];
  @IsString() @MaxLength(2000) why!: string;
  /** Which component gets them. Left out, the one with the URL. */
  @IsOptional() @IsString() @MaxLength(31) component?: string;
}

export class ServicePutSecretDto {
  @IsString() value!: string;
}

export class ServiceVisibilityDto {
  @IsIn(['owner', 'public']) visibility!: 'owner' | 'public';
  @IsOptional() @IsInt() @Min(1) @Max(PUBLIC_PREVIEW_MAX_MINUTES) publicMinutes?: number;
  /** Public with no end, instead of `publicMinutes`. */
  @IsOptional() @IsBoolean() untilTurnedOff?: boolean;
}

export class ServiceDomainAddDto {
  @IsString() @MaxLength(253) host!: string;
  @IsOptional() @IsString() approvalId?: string;
}

export class ServiceDomainVariablesDto {
  @IsOptional() @IsIn(['apply', 'revert']) action?: 'apply' | 'revert';
  @IsOptional() @IsArray() @ArrayMaxSize(100) variables?: Array<{ component: string; name: string }>;
}

export const PUBLIC_ACCESS_BLOCKED = 'PUBLIC_ACCESS_BLOCKED';

export interface ServiceCaller {
  accountId: string;
  actorId?: string;
  /** The calling runner; null at the owner's web door. */
  runnerId: string | null;
  /** `X-Orbit-Session-Id` header on runner routes. */
  sessionHeader?: string;
}

/** One component of an app. Its secrets are names and set/missing only, never values. */
export interface ServiceComponentView {
  name: string;
  preset: 'postgres' | null;
  /** This component has the app's URL. The others are reached by name from inside the app, and from nowhere else. */
  hasUrl: boolean;
  sourceKind: ManagedService['sourceKind'];
  sourceSandboxId: string | null;
  imageRef: string | null;
  imageDigest: string | null;
  /** Null for a preset, whose command is Orbit's. */
  command: string | null;
  user: string;
  port: number;
  healthPath: string | null;
  stopSignal: string | null;
  dependsOn: string[];
  environment: Record<string, string>;
  secrets: { name: string; required: boolean; set: boolean }[];
  /** Names Orbit sets itself, such as DATABASE_URL. */
  setByOrbit: string[];
  folders: string[];
  /** Paths its image declares (VOLUME) that are not kept, each with the reason. */
  notKept: FolderNotKept[];
  /** Null while the app is not up, or the component is still starting. */
  health: 'HEALTHY' | 'UNHEALTHY' | null;
  healthDetail: string | null;
}

export interface ServiceDiskView {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  /** Nearly full: the owner was told, or is about to be. */
  low: boolean;
  /** The folder that uses the most of it. Null until it is known, and for an app without folders. */
  largestFolder: string | null;
  measuredAt: string;
}

export interface ServiceView {
  id: string;
  name: string;
  purpose: string | null;
  state: ManagedService['state'];
  components: ServiceComponentView[];
  /** Variables and secrets changed since the app started. They take effect at its next start: a restart, or a deploy. */
  pendingChanges: PendingChange[];
  /** With the fields below it, those of the component that has it, or else of the first. When a custom domain is Live, `url` is the domain. */
  url: string | null;
  /** The app's Orbit address (never goes away even when a custom domain is Live, §2, §4.3). */
  orbitUrl?: string | null;
  /** Custom domain state, records, findings, and stale address variables. Omitted when app domains are off on this server (§7). */
  domain?: ServiceDomainView | null;
  port: number;
  visibility: 'owner' | 'public';
  publicUntil: string | null;
  /** Public until the owner turns it off: `publicUntil` is null. */
  publicUntilTurnedOff: boolean;
  /** An administrator revoked public access: the owner cannot make the app public until one allows it again. */
  publicBlocked: boolean;
  pendingPublicApproval: boolean;
  sourceKind: ManagedService['sourceKind'];
  sourceSandboxId: string | null;
  imageRef: string | null;
  imageDigest: string | null;
  command: string;
  healthPath: string | null;
  cpuMillis: number;
  memoryMiB: number;
  diskGiB: number;
  /** The one disk, as last read while the app ran. Null before that. */
  disk: ServiceDiskView | null;
  requiredSecrets: string[];
  /** Write-only secret status: names and set/missing only, never values. */
  secrets: ServiceSecretStatus[];
  currentReleaseId: string | null;
  /**
   * What a deploy keeps. One not mounted was left out of a later deploy: its data stays on the disk. `fromImage`: the
   * image declares it, and nobody listed it. `usedBytes` is null until it is known.
   */
  folders: { name: string; path: string; component: string; mounted: boolean; fromImage: boolean; usedBytes: number | null }[];
  /** The copies outside the cluster, of the data in every folder above. */
  backup: ServiceBackupView;
  /** The version that is live, or was before the app stopped. `changed`: the components it brought new code or a new command for. */
  currentRelease: { sequence: number; liveAt: string | null; changed: string[] } | null;
  /** The version being deployed: null at a start, a restart or a restore, which keep the version. */
  nextRelease: { sequence: number } | null;
  /** The version a return goes to, or null when none is kept. A return changes the code, never the data. */
  previousRelease: { sequence: number; imageRef: string | null; sourceSandboxId: string | null; command: string; liveAt: string | null; changed: string[] } | null;
  /** The last deploy, when it failed and Orbit returned the version before it with its data. */
  lastDeployFailure: { sequence: number; failure: string | null; at: string | null; changed: string[] } | null;
  crashCount: number;
  /** Whether the app answers its health check; null while it is not meant to be up. */
  health: ManagedService['health'];
  healthDetail: string | null;
  unhealthySince: string | null;
  /** When Orbit next tries by itself to start an app that keeps failing. */
  nextRetryAt: string | null;
  /** Orbit is bringing back a release that was live, not starting one that never was (`ServiceLifecycle.recovering`). */
  recovering: boolean;
  /** Whether a restore is allowed now; the same rule `ServiceBackups.restore` uses before choosing a copy. */
  canRestore: boolean;
  stopReason: ManagedService['stopReason'];
  /** With `stopReason` PLAN_NOT_STARTED, when the team had a plan before and it had ended. */
  planEnded?: true;
  failure: string | null;
  createdBySessionId: string | null;
  runStartedAt: string | null;
  lastHealthyAt: string | null;
  stoppedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Set when visibility: 'public' filed an owner confirmation card. */
  publicApprovalRequestId?: string;
}

export interface ServiceSecretRequestReceipt {
  requestId: string;
  state: string;
  serviceId: string;
  component: string;
  names: string[];
  secrets: ServiceSecretStatus[];
}

export interface ServiceLogsQuery {
  component?: string;
  offset?: string;
  tail?: string;
  tailBytes?: string;
  limit?: string;
}

@Injectable()
export class ServiceControl {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(SERVICE_LIFECYCLE) private readonly lifecycle: ServiceLifecycle | null,
    @Optional() @Inject(SERVICE_BACKUPS) private readonly backups: ServiceBackups | null = null,
    @Optional() @Inject(SERVICE_DOMAINS) private readonly domains: ServiceDomains | null = null,
  ) {}

  get available(): boolean {
    return this.lifecycle?.enabled === true;
  }

  private requireLifecycle(): ServiceLifecycle {
    if (!this.lifecycle?.enabled) {
      throw new NotFoundException({ code: SERVICES_UNAVAILABLE, message: 'This Orbit server has no hosted services.' });
    }
    return this.lifecycle;
  }

  private async callingSession(caller: ServiceCaller): Promise<{
    id: string;
    permissionMode: string | null;
    actualPermissionMode: string | null;
    responsible: { preferences: unknown } | null;
    owner: { user: { preferences: unknown } | null };
  } | null> {
    const named = caller.sessionHeader?.trim();
    if (!named) return null;
    const refused = () =>
      new ForbiddenException({
        code: SERVICE_SESSION_REFUSED,
        message: 'X-Orbit-Session-Id names no live session of this account that this runner hosts.',
      });
    if (!caller.runnerId) throw refused();
    let id: string;
    try {
      id = toUuid(named);
    } catch {
      throw refused();
    }
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: caller.accountId, assignedRunnerId: caller.runnerId, deletedAt: null, completedAt: null },
      select: { id: true, permissionMode: true, actualPermissionMode: true, ...WORK_PREFERENCES },
    });
    if (!session) throw refused();
    return session;
  }

  private async requireRunnerSession(caller: ServiceCaller) {
    const session = await this.callingSession(caller);
    if (!session) {
      throw new ForbiddenException({
        code: SERVICE_SESSION_REFUSED,
        message: 'Hosted service writes through a runner require a live X-Orbit-Session-Id.',
      });
    }
    return session;
  }

  async create(
    caller: ServiceCaller,
    dto: ServiceCreateDto,
    options: { ownerDirectPublic?: boolean; ownerRequests?: OwnerRequestsService } = {},
  ): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    let sessionId: string | undefined;
    const canonical = canonicalServiceCreateTarget({ ...dto });

    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      refuseServiceWriteInMode(session, preferencesHolderOf(session), 'be created');
      await claimServiceApproval(this.prisma, session.id, dto.approvalId, SERVICE_CREATE_APPROVAL_TOOL_NAME, canonical);
      sessionId = session.id;
    }

    const row = await lifecycle.create(
      { accountId: caller.accountId, sessionId },
      {
        name: canonical.name,
        purpose: canonical.purpose ?? undefined,
        cpuMillis: Math.round(canonical.cpu * 1000),
        diskGiB: canonical.diskGiB,
        components: canonical.components,
        visibility: canonical.visibility === 'public' ? 'PUBLIC' : 'OWNER',
        // Runner routes NEVER write PUBLIC directly: ownerDirectPublic is allowed only on the owner LOGIN door.
        ownerDirectPublic: caller.runnerId === null && Boolean(options.ownerDirectPublic),
        publicMinutes: canonical.publicMinutes ?? undefined,
      },
    );

    const view = await this.viewFor(row, caller.actorId, sessionId);
    if (caller.runnerId !== null && canonical.visibility === 'public' && view.pendingPublicApproval && sessionId && options.ownerRequests) {
      const route = await this.prisma.managedSandboxRoute.findUnique({ where: { serviceId: row.id }, select: { id: true } });
      if (route) {
        const card = await options.ownerRequests.requestPublicPreview(
          caller.accountId, sessionId, route.id, canonical.publicMinutes ?? undefined,
        );
        return { ...view, publicApprovalRequestId: card.id };
      }
    }
    return view;
  }

  async list(caller: ServiceCaller): Promise<ServiceView[]> {
    const lifecycle = this.requireLifecycle();
    const session = caller.runnerId !== null ? await this.callingSession(caller) : null;
    const rows = await this.prisma.managedService.findMany({
      where: { accountId: caller.accountId, deploymentId: lifecycle.deploymentId, deletedAt: null, state: { not: 'DELETED' } },
      include: { routes: true, domain: true, account: { select: PREVIEW_ACCOUNT_SITE } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    if (rows.length === 0) return [];
    const signupSite = await previewSignupSite(this.prisma, rows[0].account, caller.actorId, session?.id);
    return Promise.all(rows.map((row) => this.buildView(row, row.routes[0] ?? null, signupSite, row.domain)));
  }

  async usage(caller: ServiceCaller, now = new Date(), timeZone = 'UTC'): Promise<SandboxUsage> {
    const lifecycle = this.requireLifecycle();
    const tz = isTimeZone(timeZone) ? timeZone : 'UTC';
    const serviceRuns = await this.prisma.managedServiceRun.findMany({
      where: { service: { accountId: caller.accountId, deploymentId: lifecycle.deploymentId } },
      select: { serviceId: true, cpu: true, startedAt: true, endedAt: true },
    });
    return sandboxUsage([], now, tz, serviceRuns);
  }

  async get(caller: ServiceCaller, id: string): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    const session = caller.runnerId !== null ? await this.callingSession(caller) : null;
    const row = await this.prisma.managedService.findFirst({
      where: { id, accountId: caller.accountId, deploymentId: lifecycle.deploymentId, deletedAt: null, state: { not: 'DELETED' } },
      include: { routes: true, domain: true, account: { select: PREVIEW_ACCOUNT_SITE } },
    });
    if (!row) throw new NotFoundException('Hosted service not found.');
    return this.buildView(row, row.routes[0] ?? null, await previewSignupSite(this.prisma, row.account, caller.actorId, session?.id), row.domain);
  }

  async logs(caller: ServiceCaller, id: string, query: ServiceLogsQuery): Promise<ServiceLogsResult> {
    const lifecycle = this.requireLifecycle();
    if (caller.runnerId !== null) await this.callingSession(caller);
    const opts = parseLogsQuery(query);
    return lifecycle.logs({ accountId: caller.accountId }, id, opts);
  }

  async deploy(caller: ServiceCaller, id: string, dto: ServiceDeployDto): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    let sessionId: string | undefined;
    const { components } = await lifecycle.app(await lifecycle.owned({ accountId: caller.accountId }, id));
    const canonical = canonicalServiceDeployTarget(id, { ...dto }, components);

    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      const gate = refuseServiceWriteInMode(session, preferencesHolderOf(session), 'be deployed');
      if (gate.decision === 'CARD') {
        await claimServiceApproval(this.prisma, session.id, dto.approvalId, SERVICE_DEPLOY_APPROVAL_TOOL_NAME, canonical);
      }
      sessionId = session.id;
    }

    const row = await lifecycle.deploy({ accountId: caller.accountId, sessionId }, id, { components: canonical.components });
    return this.viewFor(row, caller.actorId, sessionId);
  }

  /** The owner's door alone. An agent changes variables with a deploy, under the same card rules. */
  async setEnvironment(caller: ServiceCaller, id: string, component: string, dto: ServiceEnvironmentDto): Promise<ServiceView> {
    const row = await this.requireLifecycle().setEnvironment({ accountId: caller.accountId }, id, component, dto.environment);
    return this.viewFor(row, caller.actorId);
  }

  async rollback(caller: ServiceCaller, id: string, approvalId?: string): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    let sessionId: string | undefined;
    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      const gate = refuseServiceWriteInMode(session, preferencesHolderOf(session), 'be returned to its previous version');
      if (gate.decision === 'CARD') {
        await claimServiceApproval(this.prisma, session.id, approvalId, SERVICE_ROLLBACK_APPROVAL_TOOL_NAME, { serviceId: id });
      }
      sessionId = session.id;
    }
    const row = await lifecycle.rollback({ accountId: caller.accountId, sessionId }, id);
    return this.viewFor(row, caller.actorId, sessionId);
  }

  async listBackups(caller: ServiceCaller, id: string): Promise<ServiceBackupList> {
    return this.requireBackups().list({ accountId: caller.accountId }, id);
  }

  /** The owner's door alone: it replaces the app's data. */
  async restore(caller: ServiceCaller, id: string, dto: ServiceRestoreDto): Promise<ServiceView> {
    if ((dto.backupId === undefined) === (dto.at === undefined)) throw new BadRequestException('Give either backupId or at.');
    let to: { backupId: string } | { at: Date };
    try {
      to = dto.at === undefined ? { backupId: toUuid(dto.backupId!) } : { at: new Date(dto.at) };
    } catch {
      throw new BadRequestException('backupId is not the id of a copy.');
    }
    if ('at' in to && !/(Z|[+-]\d{2}:?\d{2})$/.test(dto.at!)) throw new BadRequestException('at needs a time zone, such as 2026-01-31T09:30:00Z.');
    return this.viewFor(await this.requireBackups().restore({ accountId: caller.accountId }, id, to, dto.withoutUndo ?? false), caller.actorId);
  }

  private requireBackups(): ServiceBackups {
    this.requireLifecycle();
    if (!this.backups) {
      throw new NotFoundException({ code: 'SERVICE_BACKUPS_OFF', message: 'This Orbit server makes no backups of hosted services.' });
    }
    return this.backups;
  }

  private requireDomains(): ServiceDomains {
    this.requireLifecycle();
    if (!this.domains) {
      throw new NotFoundException({ code: SERVICE_DOMAINS_OFF, message: 'Custom app domains are not enabled on this Orbit server.' });
    }
    return this.domains;
  }

  async addDomain(caller: ServiceCaller, id: string, dto: ServiceDomainAddDto): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    const domains = this.requireDomains();
    let sessionId: string | undefined;
    const previewDomain = lifecycle.sandbox.preview?.domain;
    const canonical = canonicalServiceDomainAddTarget(id, { ...dto }, previewDomain ? [previewDomain] : []);

    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      refuseServiceWriteInMode(session, preferencesHolderOf(session), 'add a custom domain');
      await claimServiceApproval(this.prisma, session.id, dto.approvalId, SERVICE_DOMAIN_ADD_APPROVAL_TOOL_NAME, canonical);
      sessionId = session.id;
    }

    await domains.add({ accountId: caller.accountId, sessionId }, id, canonical.host);
    const row = await lifecycle.owned({ accountId: caller.accountId }, id);
    return this.viewFor(row, caller.actorId, sessionId);
  }

  async removeDomain(caller: ServiceCaller, id: string, approvalId?: string): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    const domains = this.requireDomains();
    let sessionId: string | undefined;

    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      refuseServiceWriteInMode(session, preferencesHolderOf(session), 'remove a custom domain');
      await claimServiceApproval(this.prisma, session.id, approvalId, SERVICE_DOMAIN_REMOVE_APPROVAL_TOOL_NAME, { serviceId: id });
      sessionId = session.id;
    }

    await domains.remove(id, { accountId: caller.accountId });
    const row = await lifecycle.owned({ accountId: caller.accountId }, id);
    return this.viewFor(row, caller.actorId, sessionId);
  }

  async checkDomain(caller: ServiceCaller, id: string): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    const domains = this.requireDomains();
    let sessionId: string | undefined;
    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      sessionId = session.id;
    }
    await domains.checkNow({ accountId: caller.accountId }, id);
    const row = await lifecycle.owned({ accountId: caller.accountId }, id);
    return this.viewFor(row, caller.actorId, sessionId);
  }

  async retryDomain(caller: ServiceCaller, id: string): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    const domains = this.requireDomains();
    let sessionId: string | undefined;
    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      refuseServiceWriteInMode(session, preferencesHolderOf(session), 'retry a custom domain');
      sessionId = session.id;
    }
    await domains.retry({ accountId: caller.accountId }, id);
    const row = await lifecycle.owned({ accountId: caller.accountId }, id);
    return this.viewFor(row, caller.actorId, sessionId);
  }

  /** Updates variables naming another address of the app and restarts (or puts the old values back, §4.4). */
  async updateDomainVariables(caller: ServiceCaller, id: string, dto: ServiceDomainVariablesDto): Promise<ServiceView> {
    const domains = this.requireDomains();
    const existing = await this.prisma.managedService.findFirst({
      where: { id, accountId: caller.accountId, deploymentId: this.requireLifecycle().deploymentId, deletedAt: null, state: { not: 'DELETED' } },
      select: { account: { select: PREVIEW_ACCOUNT_SITE } },
    });
    if (!existing) throw new NotFoundException('Hosted service not found.');
    const signupSite = await previewSignupSite(this.prisma, existing.account, caller.actorId);
    const row = await domains.updateAddressVariables(
      { accountId: caller.accountId },
      id,
      { action: dto.action, variables: dto.variables, signupSite },
    );
    return this.viewFor(row, caller.actorId);
  }

  async restart(caller: ServiceCaller, id: string, approvalId?: string): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    let sessionId: string | undefined;
    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      const gate = refuseServiceWriteInMode(session, preferencesHolderOf(session), 'be restarted');
      if (gate.decision === 'CARD') {
        await claimServiceApproval(this.prisma, session.id, approvalId, SERVICE_RESTART_APPROVAL_TOOL_NAME, { serviceId: id });
      }
      sessionId = session.id;
    }
    const row = await lifecycle.restart({ accountId: caller.accountId, sessionId }, id);
    return this.viewFor(row, caller.actorId, sessionId);
  }

  /** Asks the owner in every mode: the disk never shrinks again, and takes its room from every app of the cluster. */
  async growDisk(caller: ServiceCaller, id: string, dto: ServiceGrowDiskDto): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    const canonical = canonicalServiceGrowDiskTarget(id, { ...dto });
    let sessionId: string | undefined;
    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      refuseServiceWriteInMode(session, preferencesHolderOf(session), 'get a larger disk');
      await lifecycle.requireGrowth(await lifecycle.owned({ accountId: caller.accountId }, id), canonical.diskGiB);
      await claimServiceApproval(this.prisma, session.id, dto.approvalId, SERVICE_GROW_DISK_APPROVAL_TOOL_NAME, canonical);
      sessionId = session.id;
    }
    return this.viewFor(await lifecycle.growDisk({ accountId: caller.accountId, sessionId }, id, canonical.diskGiB), caller.actorId, sessionId);
  }

  async stop(caller: ServiceCaller, id: string, approvalId?: string): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    let sessionId: string | undefined;
    let ownerAsked = true;
    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      const gate = refuseServiceWriteInMode(session, preferencesHolderOf(session), 'be stopped');
      ownerAsked = gate.decision === 'CARD';
      if (gate.decision === 'CARD') {
        await claimServiceApproval(this.prisma, session.id, approvalId, SERVICE_STOP_APPROVAL_TOOL_NAME, { serviceId: id });
      }
      sessionId = session.id;
    }
    const row = await lifecycle.stop({ accountId: caller.accountId, sessionId }, id, caller.runnerId ? 'AGENT' : 'OWNER', ownerAsked);
    return this.viewFor(row, caller.actorId, sessionId);
  }

  async start(caller: ServiceCaller, id: string, approvalId?: string): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    let sessionId: string | undefined;
    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      const gate = refuseServiceWriteInMode(session, preferencesHolderOf(session), 'be started');
      if (gate.decision === 'CARD') {
        await claimServiceApproval(this.prisma, session.id, approvalId, SERVICE_START_APPROVAL_TOOL_NAME, { serviceId: id });
      }
      sessionId = session.id;
    }
    const row = await lifecycle.startService({ accountId: caller.accountId, sessionId }, id);
    return this.viewFor(row, caller.actorId, sessionId);
  }

  async delete(caller: ServiceCaller, id: string, approvalId?: string): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    let sessionId: string | undefined;
    if (caller.runnerId !== null) {
      const session = await this.requireRunnerSession(caller);
      refuseServiceWriteInMode(session, preferencesHolderOf(session), 'be deleted');
      await claimServiceApproval(this.prisma, session.id, approvalId, SERVICE_DELETE_APPROVAL_TOOL_NAME, { serviceId: id });
      sessionId = session.id;
    }
    const row = await lifecycle.delete({ accountId: caller.accountId, sessionId }, id, caller.runnerId ? 'AGENT' : 'OWNER');
    await this.domains?.cleanupForServiceDeletion(row.id).catch(() => undefined);
    return this.viewFor(row, caller.actorId, sessionId);
  }

  async requestSecrets(
    caller: ServiceCaller,
    id: string,
    dto: ServiceSecretRequestDto,
    ownerRequests: OwnerRequestsService,
  ): Promise<ServiceSecretRequestReceipt> {
    const lifecycle = this.requireLifecycle();
    const session = await this.requireRunnerSession(caller);
    refuseServiceWriteInMode(session, preferencesHolderOf(session), 'request secrets');
    const row = await lifecycle.owned({ accountId: caller.accountId }, id);
    const names = [...new Set(dto.names.map((n) => n.trim()))];
    let component = '';
    for (const name of names) component = await lifecycle.secretTarget(row, dto.component, name);
    const card: OwnerRequestView = await ownerRequests.requestServiceSecrets(
      caller.accountId, session.id, { id: row.id, name: row.name, component }, dto.names, dto.why,
    );
    const required = (await lifecycle.app(row)).components.find(({ name }) => name === component)?.requiredSecrets ?? [];
    const secrets = await lifecycle.secrets.secretStatuses({
      serviceId: row.id, ownerId: caller.accountId, required: [...new Set([...required, ...names])].map((name) => ({ component, name })),
    });
    return {
      requestId: card.id,
      state: card.state,
      serviceId: row.id,
      component,
      names,
      secrets,
    };
  }

  // ---- Owner-only secret management & visibility toggle --------------------------------------------------------

  async listSecrets(caller: ServiceCaller, id: string): Promise<ServiceSecretMetadata[]> {
    const lifecycle = this.requireLifecycle();
    const row = await this.prisma.managedService.findFirst({
      where: { id, accountId: caller.accountId, deploymentId: lifecycle.deploymentId, deletedAt: null, state: { not: 'DELETED' } },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('Hosted service not found.');
    return lifecycle.secrets.listSecrets({ serviceId: row.id, ownerId: caller.accountId });
  }

  async putSecret(caller: ServiceCaller, id: string, component: string | undefined, name: string, value: string): Promise<ServiceSecretMetadata> {
    const lifecycle = this.requireLifecycle();
    const invalid = ownerSecretValueError(value);
    if (invalid) throw new BadRequestException(invalid);
    return lifecycle.putSecret(await lifecycle.owned({ accountId: caller.accountId }, id), component, name, value);
  }

  async deleteSecret(caller: ServiceCaller, id: string, component: string | undefined, name: string): Promise<{ deleted: boolean }> {
    const lifecycle = this.requireLifecycle();
    const row = await lifecycle.owned({ accountId: caller.accountId }, id);
    const of = component || primaryOf((await lifecycle.app(row)).components).name;
    return lifecycle.secrets.deleteSecret({ serviceId: row.id, ownerId: caller.accountId, component: of, name });
  }

  async setVisibility(caller: ServiceCaller, id: string, dto: ServiceVisibilityDto): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    const row = await this.prisma.managedService.findFirst({
      where: { id, accountId: caller.accountId, deploymentId: lifecycle.deploymentId, deletedAt: null, state: { not: 'DELETED' } },
      include: { routes: true, domain: true, account: { select: PREVIEW_ACCOUNT_SITE } },
    });
    if (!row) throw new NotFoundException('Hosted service not found.');
    const route = row.routes[0];
    if (!route || route.revokedAt) throw new NotFoundException('Hosted service route not found.');
    if (dto.visibility === 'public') {
      if (!(await publicPreviewsEnabled(this.prisma))) {
        throw new ForbiddenException({ code: PREVIEW_PUBLIC_OFF, message: 'Public previews and services are off on this Orbit server.' });
      }
      const hasActiveDomain = Boolean(this.domains && row.domain && row.domain.state !== 'REMOVED' && row.domain.host);
      // §4.5: On an app with a domain, the switch defaults to "Public until I turn it off".
      const forever = dto.untilTurnedOff === true
        || (dto.untilTurnedOff === undefined && dto.publicMinutes === undefined && hasActiveDomain);
      if (forever && dto.publicMinutes !== undefined) throw new BadRequestException('Give either publicMinutes or untilTurnedOff.');
      // An app nobody has to look at again must not be the only copy of its data (docs/cloud-services-design.md §9).
      if (forever) this.requireBackups();
      const publicUntil = forever ? null : new Date(lifecycle.now().getTime() + checkedPublicPreviewMinutes(dto.publicMinutes) * 60_000);
      // The condition is in the write, so an administrator's revoke that lands meanwhile is not undone.
      const { count } = await this.prisma.managedSandboxRoute.updateMany({
        where: { id: route.id, publicBlockedAt: null },
        data: { visibility: 'PUBLIC', publicUntil, publicUntilTurnedOff: forever, pendingPublicApproval: false },
      });
      if (count !== 1) {
        throw new ForbiddenException({
          code: PUBLIC_ACCESS_BLOCKED,
          message: 'An administrator of this Orbit server revoked public access to this app. It stays private until an administrator allows it again.',
        });
      }
      return this.viewFor(row, caller.actorId);
    }
    const updated = await this.prisma.managedSandboxRoute.update({
      where: { id: route.id },
      data: NOT_PUBLIC,
    });
    return this.buildView(row, updated, await previewSignupSite(this.prisma, row.account, caller.actorId), row.domain);
  }

  private async viewFor(row: ManagedService, actorId?: string, sessionId?: string): Promise<ServiceView> {
    const [route, domain] = await Promise.all([
      this.prisma.managedSandboxRoute.findUnique({
        where: { serviceId: row.id },
        include: { service: { select: { account: { select: PREVIEW_ACCOUNT_SITE } } } },
      }),
      this.domains ? this.prisma.managedServiceDomain.findUnique({ where: { serviceId: row.id } }) : Promise.resolve(null),
    ]);
    return this.buildView(
      row,
      route,
      route ? await previewSignupSite(this.prisma, route.service?.account, actorId, sessionId) : null,
      domain,
    );
  }

  private async buildView(
    row: ManagedService,
    route: ManagedSandboxRoute | null,
    signupSite: string | null,
    domain: ManagedServiceDomain | null = null,
  ): Promise<ServiceView> {
    const lifecycle = this.requireLifecycle();
    const stored = await lifecycle.secrets.listSecrets({ serviceId: row.id, ownerId: row.accountId });
    const releases = await this.prisma.managedServiceRelease.findMany({ where: { serviceId: row.id }, orderBy: { sequence: 'desc' } });
    const usage = storedDiskUsage(row);
    const folders = keptFolders(row, releases).map(({ name, path, component, mounted, fromImage }) => ({
      name, path, component, mounted, fromImage: fromImage ?? false, usedBytes: usage?.folders?.[name] ?? null,
    }));
    const previous = releases.find(({ id }) => id === row.previousReleaseId);
    const current = releases.find(({ id }) => id === row.currentReleaseId);
    const last = releases[0];
    const target = releases.find(({ id }) => id === row.targetReleaseId) ?? last;
    const components = componentsOf(target, row);
    const primary = primaryOf(components);
    const changed = (release: ManagedServiceRelease): string[] => {
      const before = releases.find(({ sequence, liveAt }) => liveAt && sequence < release.sequence);
      const old = before ? componentsOf(before, row) : [];
      return componentsOf(release, row)
        .filter(({ name, rootDir, command }) => !old.some((one) => one.name === name && one.rootDir === rootDir && one.command === command))
        .map(({ name }) => name);
    };
    // A secret of a component the app does not have yet waits here for the deploy that adds it.
    const secretsOf = (component: string, requiredSecrets: string[]): ServiceComponentView['secrets'] => {
      const set = stored.filter((secret) => secret.component === component).map(({ name }) => name);
      return [...new Set([...requiredSecrets, ...set])].sort().map((name) => ({ name, required: requiredSecrets.includes(name), set: set.includes(name) }));
    };
    const others = [...new Set(stored.map(({ component }) => component))].filter((name) => !components.some((component) => component.name === name));
    const secrets: ServiceSecretStatus[] = [...components, ...others.map((name) => ({ name, requiredSecrets: [] }))]
      .flatMap(({ name: component, requiredSecrets }) => secretsOf(component, requiredSecrets).map(({ name, set }) => ({ component, name, set })));
    const health = row.state === 'RUNNING'
      ? (row.componentHealth as Record<string, Pick<ServiceComponentView, 'health'> & { detail: string | null }> | null) ?? {} : {};
    const now = lifecycle.now();
    const isPublic = route ? publicPreviewActive(route, now) : false;
    const recovering = await lifecycle.recovering(row);
    const orbitUrl = route ? `https://${accountPreviewHost(route.host, signupSite)}` : null;
    const domainView = this.domains
      ? this.domains.buildView(row, route, domain, components, isPublic, signupSite)
      : undefined;
    const liveDomainUrl = this.domains && domain?.verified && domain.state === 'LIVE' && domain.host
      ? `https://${domain.host}`
      : null;
    return {
      id: row.id,
      name: row.name,
      purpose: row.purpose,
      state: row.state,
      components: components.map((component) => ({
        name: component.name, preset: component.preset, hasUrl: component.url,
        sourceKind: component.sourceKind, sourceSandboxId: component.sourceSandboxId, imageRef: component.imageRef, imageDigest: component.imageDigest,
        command: component.preset ? null : component.command, user: component.runUser ?? 'root', port: component.port,
        healthPath: component.healthPath, stopSignal: component.stopSignal, dependsOn: component.dependsOn, environment: component.environment,
        secrets: secretsOf(component.name, component.requiredSecrets), setByOrbit: providedByOrbit(component, components),
        folders: folders.filter((folder) => folder.mounted && folder.component === component.name).map(({ name }) => name),
        notKept: component.notKept ?? [],
        // One that is alone is as healthy as the app: a supervisor from before components says no more.
        health: health[component.name]?.health ?? (components.length === 1 && row.state === 'RUNNING' ? row.health : null),
        healthDetail: health[component.name]?.detail ?? (components.length === 1 && row.state === 'RUNNING' ? row.healthDetail : null),
      })),
      pendingChanges: pendingChanges(row, components, stored),
      url: liveDomainUrl ?? orbitUrl,
      ...(this.domains ? { orbitUrl, domain: domainView ?? null } : {}),
      port: row.port,
      visibility: isPublic ? 'public' : 'owner',
      publicUntil: isPublic && route?.publicUntil ? route.publicUntil.toISOString() : null,
      publicUntilTurnedOff: isPublic && route!.publicUntilTurnedOff,
      publicBlocked: Boolean(route?.publicBlockedAt),
      pendingPublicApproval: route?.pendingPublicApproval ?? false,
      sourceKind: row.sourceKind,
      sourceSandboxId: row.sourceSandboxId,
      imageRef: row.imageRef,
      imageDigest: row.imageDigest,
      command: row.command,
      healthPath: row.healthPath,
      cpuMillis: row.cpu,
      memoryMiB: row.memoryMiB,
      diskGiB: row.diskGiB,
      disk: usage && {
        totalBytes: usage.totalBytes, usedBytes: usage.usedBytes, freeBytes: usage.totalBytes - usage.usedBytes, low: row.diskLowSince !== null,
        largestFolder: Object.entries(usage.folders ?? {}).sort(([, a], [, b]) => b - a)[0]?.[0] ?? null, measuredAt: usage.at,
      },
      requiredSecrets: primary.requiredSecrets,
      secrets,
      currentReleaseId: row.currentReleaseId,
      folders,
      backup: await backupView(this.prisma, row, folders.length > 0, this.backups !== null, now),
      currentRelease: current ? { sequence: current.sequence, liveAt: current.liveAt?.toISOString() ?? null, changed: changed(current) } : null,
      nextRelease: ['PROVISIONING', 'DEPLOYING', 'QUEUED'].includes(row.state) && target.id !== row.currentReleaseId ? { sequence: target.sequence } : null,
      previousRelease: previous ? {
        sequence: previous.sequence, imageRef: previous.imageRef, sourceSandboxId: previous.sourceSandboxId,
        command: previous.command, liveAt: previous.liveAt?.toISOString() ?? null, changed: changed(previous),
      } : null,
      lastDeployFailure: last?.state === 'FAILED' && last.id !== row.targetReleaseId
        ? { sequence: last.sequence, failure: last.failure, at: last.endedAt?.toISOString() ?? null, changed: changed(last) } : null,
      crashCount: row.crashCount,
      health: row.health,
      healthDetail: row.healthDetail,
      unhealthySince: row.health === 'UNHEALTHY' ? (row.unhealthySince?.toISOString() ?? null) : null,
      nextRetryAt: row.nextRetryAt?.toISOString() ?? null,
      recovering,
      canRestore: restoreEligible(row, recovering),
      stopReason: row.stopReason,
      ...(await planEndedFor(this.prisma, row.accountId, row.stopReason, row.stoppedAt ?? now) ? { planEnded: true as const } : {}),
      failure: row.failure,
      createdBySessionId: row.createdBySessionId,
      runStartedAt: row.runStartedAt?.toISOString() ?? null,
      lastHealthyAt: row.lastHealthyAt?.toISOString() ?? null,
      stoppedAt: row.stoppedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/**
 * Answers 404 while hosted services are off or unavailable in this process
 * (docs/cloud-services-design.md §5), before any credential is read.
 */
@Injectable()
export class ServicesAvailableGuard implements CanActivate {
  constructor(private readonly control: ServiceControl) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.control.available) return true;
    const req = context.switchToHttp().getRequest<{ method?: string; url?: string }>();
    throw new NotFoundException(`Cannot ${req.method ?? 'GET'} ${(req.url ?? '').split('?')[0]}`);
  }
}

function parseLogsQuery(query: ServiceLogsQuery): ServiceLogsOptions {
  const parseIntParam = (raw: string | undefined, name: string): number | undefined => {
    if (raw === undefined || raw === '') return undefined;
    if (!/^\d{1,12}$/.test(raw.trim())) throw new BadRequestException(`${name} must be a non-negative integer.`);
    const n = Number(raw.trim());
    if (!Number.isSafeInteger(n)) throw new BadRequestException(`${name} is out of range.`);
    return n;
  };
  return {
    component: query.component || undefined,
    offset: parseIntParam(query.offset, 'offset'),
    tail: parseIntParam(query.tail, 'tail'),
    tailBytes: parseIntParam(query.tailBytes, 'tailBytes'),
    limit: parseIntParam(query.limit, 'limit'),
  };
}
