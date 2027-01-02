import { createHash, randomBytes } from 'node:crypto';

import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PermissionMode, toUuid } from '@orbit/shared';

import { preferencesHolderOf, WORK_PREFERENCES } from '../auth/work-people';
import { accountPreviewHost, PREVIEW_ACCOUNT_SITE, previewSignupSite } from '../preview/preview-domain';
import { accountDefaultPermissionMode, DEFAULT_PERMISSION_MODE } from '../common/permission-mode';
import type { PrismaService } from '../prisma/prisma.service';
import { canonicalJson } from '../projects/canonical-json';
import {
  type AppPlan, type ComponentInput, parseComponentChanges, parseNewComponents, planNewApp, primaryOf, providedByOrbit, type ServiceComponent,
} from './service-components';
import { serviceDiskGiB } from './service-admin-setting';
import { folderText, keptSentence } from './service-folders';
import { parseServiceDomainHost } from './service-domain-host';
import { type ServiceLifecycle, storedDiskUsage } from './service-lifecycle';

/**
 * Server-enforced confirmation cards for Orbit Cloud hosted service mutations
 * (docs/cloud-services-design.md §5.2, milestone S4).
 *
 *   - `service_create`, `service_grow_disk` and `service_delete` ALWAYS require an owner confirmation card answered by a person
 *     (`decidedById IS NOT NULL`) in Default, Accept Edits, Auto, and Bypass modes.
 *   - `service_deploy`, `service_rollback`, `service_restart`, `service_stop`, and `service_start` require a
 *     person-answered confirmation card in Default and Accept Edits modes, and run directly in Auto and Bypass modes.
 *   - Every service write is refused in Plan and Don't Ask modes (both when filing a card and when executing).
 *   - Every card is bound to a salted canonical digest of the exact target and parameters, and atomically spent
 *     once (`serviceAppliedAt`), so one owner approval covers one exact operation and cannot be replayed.
 *   - None of these cards is ever auto-allowed by workspace standing grants (`standingGrantCovers`).
 */

export const SERVICE_CREATE_APPROVAL_TOOL_NAME = 'orbit_service_create';
export const SERVICE_DEPLOY_APPROVAL_TOOL_NAME = 'orbit_service_deploy';
export const SERVICE_ROLLBACK_APPROVAL_TOOL_NAME = 'orbit_service_rollback';
export const SERVICE_RESTART_APPROVAL_TOOL_NAME = 'orbit_service_restart';
export const SERVICE_STOP_APPROVAL_TOOL_NAME = 'orbit_service_stop';
export const SERVICE_START_APPROVAL_TOOL_NAME = 'orbit_service_start';
export const SERVICE_DELETE_APPROVAL_TOOL_NAME = 'orbit_service_delete';
export const SERVICE_GROW_DISK_APPROVAL_TOOL_NAME = 'orbit_service_grow_disk';
export const SERVICE_DOMAIN_ADD_APPROVAL_TOOL_NAME = 'orbit_service_domain_add';
export const SERVICE_DOMAIN_REMOVE_APPROVAL_TOOL_NAME = 'orbit_service_domain_remove';

export const SERVICE_APPROVAL_TOOL_NAMES: ReadonlySet<string> = new Set([
  SERVICE_CREATE_APPROVAL_TOOL_NAME,
  SERVICE_DEPLOY_APPROVAL_TOOL_NAME,
  SERVICE_ROLLBACK_APPROVAL_TOOL_NAME,
  SERVICE_RESTART_APPROVAL_TOOL_NAME,
  SERVICE_STOP_APPROVAL_TOOL_NAME,
  SERVICE_START_APPROVAL_TOOL_NAME,
  SERVICE_DELETE_APPROVAL_TOOL_NAME,
  SERVICE_GROW_DISK_APPROVAL_TOOL_NAME,
  SERVICE_DOMAIN_ADD_APPROVAL_TOOL_NAME,
  SERVICE_DOMAIN_REMOVE_APPROVAL_TOOL_NAME,
]);

export const SERVICE_APPROVAL_REQUIRED = 'SERVICE_APPROVAL_REQUIRED';
export const SERVICE_REFUSED_IN_MODE = 'SERVICE_REFUSED_IN_MODE';
export const SERVICE_SESSION_REFUSED = 'SERVICE_SESSION_REFUSED';
export const SERVICES_UNAVAILABLE = 'SERVICES_UNAVAILABLE';

const DEPLOY_NOTICE = 'The app is down while its data is copied and the new version starts. '
  + 'If the new version does not become healthy, Orbit returns the previous version and the data from before the deploy.';
const ROLLBACK_NOTICE = 'Changes the code and its environment variables: the previous version runs again on the data the app has now. '
  + 'Secrets have no versions, so their current values stay. '
  + 'Nothing written since the last deploy is undone. The app is down while it changes.';

const GROW_NOTICE = 'The app restarts to see the new size, and is down while it does. Its data stays. A disk can never shrink again. '
  + 'The copy that each deploy and backup makes grows with it.';

const SPENT_KEY = 'serviceAppliedAt';

const REFUSED_MODES: readonly string[] = [PermissionMode.PLAN, PermissionMode.DONT_ASK];
const DIRECT_MODES: readonly string[] = [PermissionMode.AUTO, PermissionMode.BYPASS];

export type ServiceWriteGateDecision = 'REFUSED' | 'CARD' | 'DIRECT';

/**
 * Effective write gate for a session, taking the stricter of `permissionMode` and `actualPermissionMode`:
 *   - Plan or Don't Ask in either field → REFUSED
 *   - Default, Accept Edits, or any unknown mode in either field → CARD
 *   - Auto or Bypass → DIRECT
 */
export function serviceWriteGateForSession(
  session: { permissionMode: string | null; actualPermissionMode: string | null },
  owner?: { preferences?: unknown } | null,
): { decision: ServiceWriteGateDecision; modeName: string } {
  const candidates = [session.permissionMode, session.actualPermissionMode].filter((m): m is string => m !== null && m !== '');
  const modes = candidates.length > 0
    ? candidates
    : [accountDefaultPermissionMode(owner) ?? DEFAULT_PERMISSION_MODE];

  const refused = modes.find((m) => REFUSED_MODES.includes(m));
  if (refused) {
    return { decision: 'REFUSED', modeName: refused === PermissionMode.PLAN ? 'Plan' : "Don't Ask" };
  }
  const needsCard = modes.find((m) => !DIRECT_MODES.includes(m));
  if (needsCard) {
    return { decision: 'CARD', modeName: needsCard === PermissionMode.ACCEPT_EDITS ? 'Accept Edits' : 'Default' };
  }
  return { decision: 'DIRECT', modeName: modes[0] };
}

export function refuseServiceWriteInMode(
  session: { permissionMode: string | null; actualPermissionMode: string | null },
  owner: { preferences?: unknown } | null | undefined,
  action: string,
): { decision: 'CARD' | 'DIRECT'; modeName: string } {
  const gate = serviceWriteGateForSession(session, owner);
  if (gate.decision === 'REFUSED') {
    throw new ForbiddenException({
      code: SERVICE_REFUSED_IN_MODE,
      message: `A hosted service cannot ${action} in ${gate.modeName} mode. Leave this mode or ask the owner to.`,
    });
  }
  return { decision: gate.decision, modeName: gate.modeName };
}

export interface CanonicalServiceCreate {
  name: string;
  purpose: string | null;
  cpu: number;
  visibility: 'owner' | 'public';
  publicMinutes: number | null;
  /** Left out when not asked for. */
  diskGiB?: number;
  components: ComponentInput[];
}

export interface CanonicalServiceDeploy {
  serviceId: string;
  components: ComponentInput[];
}

export function canonicalServiceCreateTarget(raw: Record<string, unknown>): CanonicalServiceCreate {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 63) throw new BadRequestException('Service names must be 1 to 63 characters.');
  const purpose = typeof raw.purpose === 'string' && raw.purpose.trim() ? raw.purpose.trim() : null;
  const components = parseNewComponents(raw);
  const cpu = raw.cpu === undefined ? 0.25 : Number(raw.cpu);
  const cpuMillis = Math.round(cpu * 1000);
  if (!Number.isFinite(cpu) || cpuMillis < 250 || cpuMillis > 2000 || cpuMillis % 250 !== 0 || Math.abs(cpu * 1000 - cpuMillis) > 1e-6) {
    throw new BadRequestException('Service CPU must be between 0.25 and 2 cores in steps of 0.25.');
  }
  const visibility = raw.visibility === undefined ? 'owner' : raw.visibility;
  if (visibility !== 'owner' && visibility !== 'public') {
    throw new BadRequestException('visibility must be "owner" or "public".');
  }
  const publicMinutes = raw.publicMinutes === undefined || raw.publicMinutes === null ? null : Number(raw.publicMinutes);
  const disk = raw.diskGiB === undefined || raw.diskGiB === null ? {} : { diskGiB: parseDiskGiB(raw.diskGiB) };
  return { name, purpose, cpu: cpuMillis / 1000, ...disk, visibility, publicMinutes, components };
}

/** What a person confirms when a disk grows. */
export const canonicalServiceGrowDiskTarget = (serviceId: string, raw: Record<string, unknown>) =>
  ({ serviceId, diskGiB: parseDiskGiB(raw.diskGiB) });

/** What a person confirms when adding a custom domain (§5). */
export const canonicalServiceDomainAddTarget = (
  serviceId: string,
  raw: Record<string, unknown>,
  reservedDomains: readonly string[] = [],
) => ({ serviceId, host: parseServiceDomainHost(raw.host, reservedDomains).host });

function parseDiskGiB(raw: unknown): number {
  const diskGiB = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  if (typeof diskGiB !== 'number' || !Number.isInteger(diskGiB) || diskGiB < 1) throw new BadRequestException('diskGiB is a whole number of GiB.');
  return diskGiB;
}

/** `current`: the components the app has, which say whose fields those given without a list are. */
export function canonicalServiceDeployTarget(
  serviceId: string, raw: Record<string, unknown>, current: Pick<ServiceComponent, 'name'>[],
): CanonicalServiceDeploy {
  return { serviceId, components: parseComponentChanges(raw, current) };
}

/** The average month, in hours. */
const HOURS_A_MONTH = 730;

const sourceText = (component: ServiceComponent): string => (component.preset === 'postgres'
  ? `Postgres, set up by Orbit (${component.imageRef!.split('@')[0]})`
  : component.sourceKind === 'IMAGE' ? `image ${component.imageRef}` : `a copy of sandbox ${component.sourceSandboxId}`);

/** One component as the owner reads it on a card: all it will be, and no secret's value. */
function componentCard(component: ServiceComponent, { components, folders }: AppPlan): Record<string, unknown> {
  const kept = folders.filter((folder) => folder.component === component.name).map(folderText);
  return {
    name: component.name,
    source: sourceText(component),
    ...(component.preset ? {} : { command: component.command }),
    port: component.port,
    reachableFrom: component.url ? 'the app’s URL, and the other components' : 'the other components only',
    ...(component.user && !component.preset ? { user: component.user } : {}),
    ...(component.healthPath ? { healthPath: component.healthPath } : {}),
    ...(component.stopSignal && !component.preset ? { stopSignal: component.stopSignal } : {}),
    ...(component.dependsOn.length ? { startsAfter: component.dependsOn } : {}),
    environment: component.environment,
    ...(providedByOrbit(component, components).length ? { setByOrbit: providedByOrbit(component, components) } : {}),
    secretsItNeeds: component.requiredSecrets,
    keptFolders: kept,
    ...(component.notKept ? { notKept: component.notKept.map(({ path, reason }) => `${path} is declared by the image and not kept: ${reason}`) } : {}),
  };
}

/** What a deploy changes, a line for each thing. */
function deployChanges(before: AppPlan, after: AppPlan, changes: ComponentInput[]): string[] {
  return changes.flatMap((change): string[] => {
    const old = before.components.find(({ name }) => name === change.name);
    const now = after.components.find(({ name }) => name === change.name);
    if (!now) return [`${change.name} is removed.`];
    if (!old) return [`${change.name} is new: ${sourceText(now)}.`];
    const names = [...new Set([...Object.keys(old.environment), ...Object.keys(now.environment)])];
    const variable = (label: string, test: (name: string) => boolean) => {
      const those = names.filter(test);
      return those.length ? [`${change.name} ${label} ${those.join(', ')}.`] : [];
    };
    const has = (component: ServiceComponent, name: string) => Object.hasOwn(component.environment, name);
    return [
      ...(now.rootDir === old.rootDir ? [] : [`${change.name} gets new files: ${sourceText(now)}.`]),
      ...(now.command === old.command ? [] : [`${change.name} runs another command.`]),
      ...variable('gets the new variables', (name) => !has(old, name)),
      ...variable('gets other values for', (name) => has(old, name) && has(now, name) && old.environment[name] !== now.environment[name]),
      ...variable('loses the variables', (name) => !has(now, name)),
    ];
  });
}

export function serviceWriteDigest(salt: string, toolName: string, target: unknown): string {
  return createHash('sha256').update(salt).update(toolName).update(canonicalJson(target)).digest('hex');
}

type Db = Pick<PrismaService, 'managedService' | 'session' | 'user' | 'approval' | '$queryRaw'>;

/**
 * Builds the server-verified card payload for a hosted service approval card (`RunnerApiController.cardInput`).
 * Returns `null` for non-service tool names.
 */
export async function serviceCardInput(
  prisma: Db,
  lifecycle: ServiceLifecycle | null | undefined,
  caller: { ownerId: string; runnerId: string; sessionId: string },
  toolName: string,
  rawInput: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  if (!SERVICE_APPROVAL_TOOL_NAMES.has(toolName)) return null;
  if (!lifecycle?.enabled) {
    throw new NotFoundException({ code: SERVICES_UNAVAILABLE, message: 'Hosted services are switched off on this Orbit server.' });
  }
  const session = await prisma.session.findFirst({
    where: { id: caller.sessionId, ownerId: caller.ownerId, deletedAt: null, completedAt: null },
    select: { permissionMode: true, actualPermissionMode: true, ...WORK_PREFERENCES },
  });
  if (!session) {
    throw new ForbiddenException({ code: SERVICE_SESSION_REFUSED, message: 'No live session found for this approval.' });
  }
  const actionLabel = toolName.replace('orbit_service_', '').replace(/_/g, ' ');
  refuseServiceWriteInMode(session, preferencesHolderOf(session), actionLabel);

  const writeSalt = randomBytes(16).toString('hex');

  if (toolName === SERVICE_CREATE_APPROVAL_TOOL_NAME) {
    await lifecycle.requireEligible(lifecycle.db, caller.ownerId);
    const target = canonicalServiceCreateTarget(rawInput);
    const cpuMillis = Math.round(target.cpu * 1000);
    const diskGiB = await serviceDiskGiB(lifecycle.db, cpuMillis, target.diskGiB);
    const plan = await lifecycle.resolveNewApp({ accountId: caller.ownerId }, planNewApp(target.components));
    const hasUrl = primaryOf(plan.components).url;
    await lifecycle.requireRoomForNewDisk(diskGiB);
    return {
      action: 'create',
      name: target.name,
      purpose: target.purpose,
      components: plan.components.map((component) => componentCard(component, plan)),
      cpu: target.cpu,
      memoryMiB: (cpuMillis / 250) * 1024,
      diskGiB,
      monthlyCoreHours: Math.round(target.cpu * HOURS_A_MONTH * 10) / 10,
      visibility: target.visibility,
      publicMinutes: target.publicMinutes,
      publicAccess: !hasUrl ? 'None: the app has no URL.'
        : target.visibility === 'public' ? 'Asked for. It opens once you confirm a second card.' : 'None: only you can open the URL.',
      afterDeploy: keptSentence(plan.folders),
      backups: lifecycle.makesBackups && plan.folders.length > 0,
      notice: 'The components share the cores, memory and disk above. Metered in core-hours until the app is stopped or deleted. '
        + 'Beta: single node, shared egress address.',
      writeSalt,
      writeDigest: serviceWriteDigest(writeSalt, toolName, target),
    };
  }

  const serviceId = parseServiceId(rawInput.serviceId ?? rawInput.id);
  if (!serviceId) throw new NotFoundException('Hosted service not found.');
  const service = await prisma.managedService.findFirst({
    where: { id: serviceId, accountId: caller.ownerId, deploymentId: lifecycle.deploymentId, deletedAt: null, state: { not: 'DELETED' } },
    include: { account: { select: PREVIEW_ACCOUNT_SITE }, routes: { select: { host: true, port: true, visibility: true } } },
  });
  if (!service) throw new NotFoundException('Hosted service not found.');

  if (toolName === SERVICE_DEPLOY_APPROVAL_TOOL_NAME || toolName === SERVICE_ROLLBACK_APPROVAL_TOOL_NAME || toolName === SERVICE_RESTART_APPROVAL_TOOL_NAME || toolName === SERVICE_START_APPROVAL_TOOL_NAME || toolName === SERVICE_GROW_DISK_APPROVAL_TOOL_NAME) {
    await lifecycle.requireEligible(lifecycle.db, caller.ownerId);
  }

  const route = service.routes[0];
  const base = {
    serviceId: service.id,
    name: service.name,
    state: service.state,
    url: route ? `https://${accountPreviewHost(route.host, await previewSignupSite(prisma, service.account, null, caller.sessionId))}` : null,
  };

  if (toolName === SERVICE_DEPLOY_APPROVAL_TOOL_NAME) {
    const before = await lifecycle.app(service);
    const target = canonicalServiceDeployTarget(service.id, rawInput, before.components);
    const plan = await lifecycle.previewDeploy({ accountId: caller.ownerId }, service, { components: target.components });
    const left = before.folders.filter(({ name }) => !plan.folders.some((folder) => folder.name === name)).map(({ name }) => name);
    return {
      action: 'deploy',
      ...base,
      changes: deployChanges(before, plan, target.components),
      components: plan.components.map((component) => componentCard(component, plan)),
      cpu: service.cpu / 1000,
      memoryMiB: service.memoryMiB,
      diskGiB: service.diskGiB,
      monthlyCoreHours: Math.round(service.cpu / 1000 * HOURS_A_MONTH * 10) / 10,
      afterDeploy: keptSentence(plan.folders),
      ...(left.length ? { noLongerMounted: `The app no longer sees ${left.join(', ')}. The data stays on its disk.` } : {}),
      ...(service.currentReleaseId ? { notice: DEPLOY_NOTICE } : {}),
      writeSalt,
      writeDigest: serviceWriteDigest(writeSalt, toolName, target),
    };
  }

  if (toolName === SERVICE_GROW_DISK_APPROVAL_TOOL_NAME) {
    const target = canonicalServiceGrowDiskTarget(service.id, rawInput);
    await lifecycle.requireGrowth(service, target.diskGiB);
    const usage = storedDiskUsage(service);
    return {
      action: 'grow disk',
      ...base,
      diskGiB: target.diskGiB,
      diskGiBNow: service.diskGiB,
      ...(usage ? { usedNow: `${Math.round(usage.usedBytes / usage.totalBytes * 100)}%` } : {}),
      notice: service.state === 'STOPPED' ? GROW_NOTICE.replace(/^.*? Its data/, 'The app is stopped and stays stopped. Its data') : GROW_NOTICE,
      writeSalt,
      writeDigest: serviceWriteDigest(writeSalt, toolName, target),
    };
  }

  if (toolName === SERVICE_DOMAIN_ADD_APPROVAL_TOOL_NAME) {
    const previewDomain = lifecycle.sandbox.preview?.domain;
    const target = canonicalServiceDomainAddTarget(service.id, rawInput, previewDomain ? [previewDomain] : []);
    return {
      action: 'add domain',
      ...base,
      host: target.host,
      notice: `Adds ${target.host} to ${service.name}. The domain opens the app only while the app is public.`,
      writeSalt,
      writeDigest: serviceWriteDigest(writeSalt, toolName, target),
    };
  }

  if (toolName === SERVICE_DOMAIN_REMOVE_APPROVAL_TOOL_NAME) {
    const target = { serviceId: service.id };
    return {
      action: 'remove domain',
      ...base,
      notice: 'Stops opening this app at its custom domain at once. Delete its DNS record too.',
      writeSalt,
      writeDigest: serviceWriteDigest(writeSalt, toolName, target),
    };
  }

  const target = { serviceId: service.id };
  return {
    action: actionLabel,
    ...base,
    ...(toolName === SERVICE_DELETE_APPROVAL_TOOL_NAME
      ? { notice: 'Permanently deletes the hosted service, its storage volume with the data in every folder it keeps, its route, any custom domain, and all stored secrets.' }
      : {}),
    ...(toolName === SERVICE_ROLLBACK_APPROVAL_TOOL_NAME ? { notice: ROLLBACK_NOTICE } : {}),
    writeSalt,
    writeDigest: serviceWriteDigest(writeSalt, toolName, target),
  };
}

/**
 * Atomically verifies and spends one person-answered approval card for an exact service mutation.
 */
export async function claimServiceApproval(
  prisma: Pick<PrismaService, 'approval' | '$queryRaw'>,
  sessionId: string,
  rawApprovalId: unknown,
  toolName: string,
  target: unknown,
): Promise<string> {
  const approvalId = parseServiceId(rawApprovalId);
  if (approvalId) {
    const card = await prisma.approval.findFirst({
      where: { id: approvalId, sessionId, toolName, status: 'ALLOWED', decidedById: { not: null } },
      select: { id: true, input: true },
    });
    const input = (card?.input ?? null) as Record<string, unknown> | null;
    const salt = typeof input?.writeSalt === 'string' ? input.writeSalt : null;
    const digest = typeof input?.writeDigest === 'string' ? input.writeDigest : null;
    const expected = salt ? serviceWriteDigest(salt, toolName, target) : null;
    if (card && salt && digest && expected && digest === expected && !(SPENT_KEY in (input ?? {}))) {
      const spent = await prisma.$queryRaw<Array<{ id: string }>>`
        UPDATE approval
           SET input = input || jsonb_build_object(${SPENT_KEY}::text, to_jsonb(now()))
         WHERE id = ${approvalId}::uuid
           AND session_id = ${sessionId}::uuid
           AND tool_name = ${toolName}
           AND status = 'ALLOWED'
           AND decided_by_id IS NOT NULL
           AND input ->> 'writeDigest' = ${expected}
           AND NOT (input ? ${SPENT_KEY}::text)
        RETURNING id::text AS id`;
      if (spent.length === 1) return spent[0].id;
    }
  }
  const action = toolName.replace('orbit_service_', '').replace(/_/g, ' ');
  throw new ForbiddenException({
    code: SERVICE_APPROVAL_REQUIRED,
    toolName,
    message: `Hosted service ${action} requires the account owner's confirmation on a card in this conversation, `
      + 'and no valid unused approval card matching this exact request was provided. Nothing was changed.',
  });
}

function parseServiceId(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  try {
    return toUuid(value.trim());
  } catch {
    return null;
  }
}
