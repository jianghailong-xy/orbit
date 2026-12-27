import { createHash, randomBytes } from 'node:crypto';

import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PermissionMode, toUuid } from '@orbit/shared';

import { accountDefaultPermissionMode, DEFAULT_PERMISSION_MODE } from '../common/permission-mode';
import type { PrismaService } from '../prisma/prisma.service';
import { canonicalJson } from '../projects/canonical-json';
import { keptSentence, parseServiceFolders, type ServiceFolder, storedFolders } from './service-folders';
import { isValidServiceSecretName } from './service-secret-crypto';
import type { ServiceLifecycle } from './service-lifecycle';

/**
 * Server-enforced confirmation cards for Orbit Cloud hosted service mutations
 * (docs/cloud-services-design.md §5.2, milestone S4).
 *
 *   - `service_create` and `service_delete` ALWAYS require an owner confirmation card answered by a person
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

export const SERVICE_APPROVAL_TOOL_NAMES: ReadonlySet<string> = new Set([
  SERVICE_CREATE_APPROVAL_TOOL_NAME,
  SERVICE_DEPLOY_APPROVAL_TOOL_NAME,
  SERVICE_ROLLBACK_APPROVAL_TOOL_NAME,
  SERVICE_RESTART_APPROVAL_TOOL_NAME,
  SERVICE_STOP_APPROVAL_TOOL_NAME,
  SERVICE_START_APPROVAL_TOOL_NAME,
  SERVICE_DELETE_APPROVAL_TOOL_NAME,
]);

export const SERVICE_APPROVAL_REQUIRED = 'SERVICE_APPROVAL_REQUIRED';
export const SERVICE_REFUSED_IN_MODE = 'SERVICE_REFUSED_IN_MODE';
export const SERVICE_SESSION_REFUSED = 'SERVICE_SESSION_REFUSED';
export const SERVICES_UNAVAILABLE = 'SERVICES_UNAVAILABLE';

const DEPLOY_NOTICE = 'The app is down while its data is copied and the new version starts. '
  + 'If the new version does not become healthy, Orbit returns the previous version and the data from before the deploy.';
const ROLLBACK_NOTICE = 'Changes the code only: the previous version runs again on the data the app has now. '
  + 'Nothing written since the last deploy is undone. The app is down while it changes.';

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

export interface ServiceSourceSpec {
  sandboxId?: string;
  image?: string;
}

export interface CanonicalServiceCreate {
  name: string;
  purpose: string | null;
  from: { sandboxId: string } | { image: string };
  command: string;
  port: number;
  cpu: number;
  healthPath: string | null;
  visibility: 'owner' | 'public';
  publicMinutes: number | null;
  requiredSecrets: string[];
  folders: ServiceFolder[];
}

export interface CanonicalServiceDeploy {
  serviceId: string;
  from: { sandboxId: string } | { image: string };
  command: string | null;
  healthPath: string | null | undefined;
  /** Undefined leaves the app's list as it is. */
  folders: ServiceFolder[] | undefined;
}

export function normalizeServiceSource(raw: unknown): { sandboxId: string } | { image: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException('from must specify either { sandboxId } or { image }.');
  }
  const obj = raw as Record<string, unknown>;
  const hasSandbox = typeof obj.sandboxId === 'string' && obj.sandboxId.trim() !== '';
  const hasImage = typeof obj.image === 'string' && obj.image.trim() !== '';
  if (hasSandbox === hasImage) {
    throw new BadRequestException('from must specify exactly one of sandboxId or image.');
  }
  if (hasSandbox) {
    let id: string;
    try {
      id = toUuid((obj.sandboxId as string).trim());
    } catch {
      throw new BadRequestException('from.sandboxId is not a valid sandbox ID.');
    }
    return { sandboxId: id };
  }
  return { image: (obj.image as string).trim() };
}

export function canonicalServiceCreateTarget(raw: Record<string, unknown>): CanonicalServiceCreate {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 63) throw new BadRequestException('Service names must be 1 to 63 characters.');
  const purpose = typeof raw.purpose === 'string' && raw.purpose.trim() ? raw.purpose.trim() : null;
  const from = normalizeServiceSource(raw.from);
  const command = typeof raw.command === 'string' ? raw.command : '';
  if (!command.trim() || command.includes('\0')) throw new BadRequestException('A service command is required.');
  const port = typeof raw.port === 'number' ? raw.port : Number(raw.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 7421) {
    throw new BadRequestException('Choose a service port from 1024 to 65535 other than 7421.');
  }
  const cpu = raw.cpu === undefined ? 0.25 : Number(raw.cpu);
  const cpuMillis = Math.round(cpu * 1000);
  if (!Number.isFinite(cpu) || cpuMillis < 250 || cpuMillis > 2000 || cpuMillis % 250 !== 0 || Math.abs(cpu * 1000 - cpuMillis) > 1e-6) {
    throw new BadRequestException('Service CPU must be between 0.25 and 2 cores in steps of 0.25.');
  }
  const healthPath = typeof raw.healthPath === 'string' && raw.healthPath.trim() ? raw.healthPath.trim() : null;
  if (healthPath && (!healthPath.startsWith('/') || /\s/.test(healthPath))) {
    throw new BadRequestException('A service health path must start with / and contain no whitespace.');
  }
  const visibility = raw.visibility === undefined ? 'owner' : raw.visibility;
  if (visibility !== 'owner' && visibility !== 'public') {
    throw new BadRequestException('visibility must be "owner" or "public".');
  }
  const publicMinutes = raw.publicMinutes === undefined || raw.publicMinutes === null ? null : Number(raw.publicMinutes);
  const rawSecrets = Array.isArray(raw.requiredSecrets) ? raw.requiredSecrets : [];
  const requiredSecrets = [...new Set(rawSecrets.map((s) => (typeof s === 'string' ? s.trim() : '')))].sort();
  if (requiredSecrets.some((s) => !isValidServiceSecretName(s))) {
    throw new BadRequestException('A required secret name is invalid.');
  }
  return { name, purpose, from, command, port, cpu: cpuMillis / 1000, healthPath, visibility, publicMinutes, requiredSecrets, folders: parseServiceFolders(raw.folders) };
}

export function canonicalServiceDeployTarget(serviceId: string, raw: Record<string, unknown>): CanonicalServiceDeploy {
  const from = normalizeServiceSource(raw.from);
  const command = raw.command === undefined ? null : (typeof raw.command === 'string' ? raw.command : '');
  if (command !== null && (!command.trim() || command.includes('\0'))) {
    throw new BadRequestException('A service command is required.');
  }
  const healthPath = raw.healthPath === undefined
    ? undefined
    : (raw.healthPath === null || raw.healthPath === '' ? null : String(raw.healthPath).trim());
  if (typeof healthPath === 'string' && (!healthPath.startsWith('/') || /\s/.test(healthPath))) {
    throw new BadRequestException('A service health path must start with / and contain no whitespace.');
  }
  const folders = raw.folders === undefined ? undefined : parseServiceFolders(raw.folders);
  return { serviceId, from, command, healthPath, folders };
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
    select: { permissionMode: true, actualPermissionMode: true, owner: { select: { preferences: true } } },
  });
  if (!session) {
    throw new ForbiddenException({ code: SERVICE_SESSION_REFUSED, message: 'No live session found for this approval.' });
  }
  const actionLabel = toolName.replace('orbit_service_', '').replace(/_/g, ' ');
  refuseServiceWriteInMode(session, session.owner, actionLabel);

  const writeSalt = randomBytes(16).toString('hex');

  if (toolName === SERVICE_CREATE_APPROVAL_TOOL_NAME) {
    if (!(await lifecycle.isAccountEligible(caller.ownerId))) {
      throw new ForbiddenException('Hosted services are unavailable for this account.');
    }
    const target = canonicalServiceCreateTarget(rawInput);
    const cpuMillis = Math.round(target.cpu * 1000);
    return {
      action: 'create',
      ...target,
      memoryMiB: (cpuMillis / 250) * 1024,
      diskGiB: (cpuMillis / 250) * 4,
      afterDeploy: keptSentence(target.folders),
      notice: 'Standing compute cost (metered in core-hours until stopped or deleted). Beta: single node, no backups, shared egress address.',
      writeSalt,
      writeDigest: serviceWriteDigest(writeSalt, toolName, target),
    };
  }

  const serviceId = parseServiceId(rawInput.serviceId ?? rawInput.id);
  if (!serviceId) throw new NotFoundException('Hosted service not found.');
  const service = await prisma.managedService.findFirst({
    where: { id: serviceId, accountId: caller.ownerId, deploymentId: lifecycle.deploymentId, deletedAt: null, state: { not: 'DELETED' } },
    include: { routes: { select: { host: true, port: true, visibility: true } } },
  });
  if (!service) throw new NotFoundException('Hosted service not found.');

  if (toolName === SERVICE_DEPLOY_APPROVAL_TOOL_NAME || toolName === SERVICE_ROLLBACK_APPROVAL_TOOL_NAME || toolName === SERVICE_RESTART_APPROVAL_TOOL_NAME || toolName === SERVICE_START_APPROVAL_TOOL_NAME) {
    if (!(await lifecycle.isAccountEligible(caller.ownerId))) {
      throw new ForbiddenException('Hosted services are unavailable for this account.');
    }
  }

  const route = service.routes[0];
  const base = {
    serviceId: service.id,
    name: service.name,
    state: service.state,
    url: route ? `https://${route.host}` : null,
  };

  if (toolName === SERVICE_DEPLOY_APPROVAL_TOOL_NAME) {
    const target = canonicalServiceDeployTarget(service.id, rawInput);
    const listed = storedFolders(service.folders);
    const folders = target.folders ?? listed;
    const left = listed.filter(({ name }) => !folders.some((folder) => folder.name === name)).map(({ name }) => name);
    return {
      action: 'deploy',
      ...base,
      from: target.from,
      command: target.command ?? service.command,
      healthPath: target.healthPath === undefined ? service.healthPath : target.healthPath,
      folders,
      afterDeploy: keptSentence(folders),
      ...(left.length ? { noLongerMounted: `The app no longer sees ${left.join(', ')}. The data stays on its disk.` } : {}),
      ...(service.currentReleaseId ? { notice: DEPLOY_NOTICE } : {}),
      writeSalt,
      writeDigest: serviceWriteDigest(writeSalt, toolName, target),
    };
  }

  const target = { serviceId: service.id };
  return {
    action: actionLabel,
    ...base,
    ...(toolName === SERVICE_DELETE_APPROVAL_TOOL_NAME
      ? { notice: 'Permanently deletes the hosted service, its storage volume with the data in every folder it keeps, its route, and all stored secrets.' }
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
  const action = toolName.replace('orbit_service_', '');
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
