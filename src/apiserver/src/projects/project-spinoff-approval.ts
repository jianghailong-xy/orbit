import { ForbiddenException } from '@nestjs/common';
import { toUuid } from '@orbit/shared';

import type { PrismaService } from '../prisma/prisma.service';
import { canonicalJson } from './canonical-json';

/**
 * Server-side verification of the human-decided `orbit_project_create` confirmation card that
 * authorises a `project_create` spin-off (`newCoordinator: true`).
 *
 * Mirrors `src/apiserver/src/tasks/task-write-approval.ts` (canonical payload comparison with
 * id-field resolution and card-only field stripping) and
 * `src/apiserver/src/projects/project-integration-skip-check.ts` (human decision required —
 * `decidedById != null`, never auto-allowed).
 *
 * Because a spin-off opens a brand-new coordinator session without requiring Session Orchestration,
 * the verified human card IS the authority:
 *   1. `approvalId` must exist under the runner's `ownerId`.
 *   2. `toolName` must equal `orbit_project_create`.
 *   3. `status` must equal `'ALLOWED'`.
 *   4. `decidedById` must be non-null (a person answered yes; standing-rule auto-allows are refused).
 *   5. `approval.sessionId` must equal the calling session.
 *   6. The canonical payload of `approval.input` (after dropping server/card-only metadata keys and
 *      resolving id fields to UUIDs) must equal the canonical payload of the create request DTO.
 */

export const PROJECT_CREATE_APPROVAL_TOOL_NAME = 'orbit_project_create';

export const PROJECT_SPINOFF_SESSION_REQUIRED = 'PROJECT_SPINOFF_SESSION_REQUIRED';
export const PROJECT_SPINOFF_APPROVAL_REQUIRED = 'PROJECT_SPINOFF_APPROVAL_REQUIRED';
export const PROJECT_SPINOFF_APPROVAL_MISMATCHED = 'PROJECT_SPINOFF_APPROVAL_MISMATCHED';

/**
 * Fields on a `CreateProjectDto` / `orbit_project_create` payload that name another row.
 * Compared by the UUID they resolve to so base62 on the stored card and UUID on the validated DTO
 * match identically.
 */
const ID_FIELDS: ReadonlySet<string> = new Set([
  'workspaceId',
  'coordinatorAgentId',
]);

/**
 * Keys that belong only to the request's card reference, runner capability declaration, or server
 * card enrichment — never to the project-create payload itself.
 */
export const PROJECT_CREATE_CARD_ONLY_FIELDS: ReadonlySet<string> = new Set([
  'approvalId',
  'preview',
  'acceptsStartAfterCreate',
  'acceptsNewCoordinator',
  'orbitScheduleCheckOnly',
  'mode',
  'currentProject',
  'workspace',
  'engine',
  'coordinatorMode',
  'coordinator',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function idAsSpelled(value: string): string {
  try {
    return toUuid(value);
  } catch {
    return value;
  }
}

/** Resolve every id-named field to its canonical UUID spelling and drop `undefined` properties. */
export function resolveProjectCreateIds(value: unknown, field?: string): unknown {
  if (typeof value === 'string') return field && ID_FIELDS.has(field) ? idAsSpelled(value) : value;
  if (Array.isArray(value)) return value.map((item) => resolveProjectCreateIds(item, field));
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    out[key] = resolveProjectCreateIds(item, key);
  }
  return out;
}

/** Project write fields in their server spelling, without card-only metadata. */
export function projectCreatePayload(body: unknown): unknown {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(isRecord(body) ? body : {})) {
    if (PROJECT_CREATE_CARD_ONLY_FIELDS.has(key) || value === undefined) continue;
    fields[key] = value;
  }
  return resolveProjectCreateIds(fields);
}

export function projectCreateCanonicalKey(body: unknown): string {
  return canonicalJson(projectCreatePayload(body));
}

/** Whether a stored `orbit_project_create` card's input matches the given create payload. */
export function cardCoversProjectCreate(cardInput: unknown, body: unknown): boolean {
  if (!isRecord(cardInput) || !isRecord(body)) return false;
  return projectCreateCanonicalKey(cardInput) === projectCreateCanonicalKey(body);
}

export function projectSpinoffSessionRequiredBody() {
  return {
    code: PROJECT_SPINOFF_SESSION_REQUIRED,
    kind: 'REFUSAL',
    message:
      'creating a project with newCoordinator: true requires a live acting session '
      + '(X-Orbit-Session-Id) and a human-approved orbit_project_create confirmation card. '
      + 'Nothing was written.',
  };
}

export interface ProjectSpinoffApprovalFacts {
  id: string;
  sessionId: string;
  toolName: string;
  status: string;
  decidedById: string | null;
  input: unknown;
}

/** Pure decision over a fetched approval row (or null when missing/not found under this owner). */
export function projectSpinoffApprovalRefusal(
  approval: ProjectSpinoffApprovalFacts | null,
  callingSessionId: string,
  dto: unknown,
): { code: string; kind: 'REFUSAL'; message: string; detail?: Record<string, unknown> } | null {
  if (!approval) {
    return {
      code: PROJECT_SPINOFF_APPROVAL_REQUIRED,
      kind: 'REFUSAL',
      message:
        'creating a project with newCoordinator: true requires a human-approved '
        + 'orbit_project_create confirmation card (approvalId), and no matching card was found '
        + 'under this account. Nothing was written.',
    };
  }
  if (approval.toolName !== PROJECT_CREATE_APPROVAL_TOOL_NAME) {
    return {
      code: PROJECT_SPINOFF_APPROVAL_MISMATCHED,
      kind: 'REFUSAL',
      message:
        `the approval card was filed as ${approval.toolName}, not ${PROJECT_CREATE_APPROVAL_TOOL_NAME}: `
        + 'a spin-off project requires an orbit_project_create confirmation card. Nothing was written.',
      detail: { toolName: approval.toolName },
    };
  }
  if (approval.status !== 'ALLOWED') {
    return {
      code: PROJECT_SPINOFF_APPROVAL_REQUIRED,
      kind: 'REFUSAL',
      message:
        approval.status === 'PENDING'
          ? 'the confirmation card is still waiting for the account owner: nothing was created.'
          : `the confirmation card was ${approval.status.toLowerCase()}, not allowed: nothing was created.`,
      detail: { status: approval.status },
    };
  }
  if (approval.decidedById == null) {
    return {
      code: PROJECT_SPINOFF_APPROVAL_REQUIRED,
      kind: 'REFUSAL',
      message:
        'the confirmation card was auto-allowed rather than answered by a person, and spinning off '
        + 'a project with newCoordinator: true requires an explicit human yes. Nothing was written.',
      detail: { decidedById: null },
    };
  }
  if (approval.sessionId !== callingSessionId) {
    return {
      code: PROJECT_SPINOFF_APPROVAL_MISMATCHED,
      kind: 'REFUSAL',
      message:
        'the confirmation card was raised by another session, and a spin-off card authorises only '
        + 'the session that asked for it. Nothing was written.',
    };
  }
  if (!cardCoversProjectCreate(approval.input, dto)) {
    return {
      code: PROJECT_SPINOFF_APPROVAL_MISMATCHED,
      kind: 'REFUSAL',
      message:
        'the confirmation card’s payload does not match this project_create request. Raise a new '
        + 'confirmation card for the exact project you intend to create. Nothing was written.',
    };
  }
  return null;
}

/**
 * Look up and verify the human-decided `orbit_project_create` approval card for a `newCoordinator`
 * spin-off. Throws `ForbiddenException` (403) and writes nothing on any failure.
 */
export async function verifyProjectSpinoffApproval(
  prisma: Pick<PrismaService, 'approval'>,
  input: {
    ownerId: string;
    sessionId: string;
    approvalId: string | undefined;
    dto: unknown;
  },
): Promise<{ approvalId: string }> {
  const raw = input.approvalId?.trim();
  if (!raw) {
    throw new ForbiddenException({
      code: PROJECT_SPINOFF_APPROVAL_REQUIRED,
      kind: 'REFUSAL',
      message:
        'creating a project with newCoordinator: true requires approvalId naming a human-approved '
        + 'orbit_project_create confirmation card. Nothing was written.',
    });
  }
  let resolvedId: string;
  try {
    resolvedId = toUuid(raw);
  } catch {
    throw new ForbiddenException({
      code: PROJECT_SPINOFF_APPROVAL_MISMATCHED,
      kind: 'REFUSAL',
      message: 'approvalId is not a valid confirmation card id. Nothing was written.',
    });
  }
  const approval = await prisma.approval.findFirst({
    where: {
      id: resolvedId,
      session: { ownerId: input.ownerId },
    },
    select: {
      id: true,
      sessionId: true,
      toolName: true,
      status: true,
      decidedById: true,
      input: true,
    },
  });
  const refusal = projectSpinoffApprovalRefusal(approval, input.sessionId, input.dto);
  if (refusal) {
    const { detail, ...body } = refusal;
    throw new ForbiddenException({ ...body, ...(detail ?? {}) });
  }
  return { approvalId: approval!.id };
}
