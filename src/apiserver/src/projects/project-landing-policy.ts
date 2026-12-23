import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  LANDING_AUTHORITIES,
  LANDING_POLICY_CHANGE_NOTES,
  LANDING_POLICY_OWNER_CHANNEL_ONLY,
  LANDING_STEP_MAX_TIMEOUT_SECONDS,
  MAX_LANDING_POLICY_TEXT,
  type HardGuardrailSpec,
  type LandingAuthority,
  type ProjectLandingPolicyDto,
  type ProjectLandingPolicyInput,
  type ProjectLandingPolicySummary,
  type UpdateProjectLandingPolicyBody,
} from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { settlePendingLandingPolicyChanges } from '../owner-requests/landing-policy-change';
import { assertInCharge } from '../auth/work-decisions';
import type { PrismaService } from '../prisma/prisma.service';
import { regateWaitingCandidatesInTx, type RegateResult } from './landing-owner-reach';
import { DEFAULT_UPSTREAM_REF } from './project-integration-line';
import { recordForTeam } from '../accounts/team-audit';

/**
 * ProjectLandingPolicy (docs/design/agent-first-landing.md §9.3, §10.1, §10.3, §12 Phase 1):
 * the owner-confirmed landing ruler for a project.
 *
 *   - `authority` defaults to `'ASK_OWNER'` until sealed at Start (or confirmed by owner edit).
 *   - `hardGuardrails` defaults to `[]` (D1) when sealed. Any unmigrated legacy v1
 *     `ProjectCodebase.merge_check_command` rows were backfilled into `hardGuardrails` in
 *     migration 2255 before the legacy columns were dropped.
 *   - Every direct edit (`PATCH /projects/:id/landing-policy`) is strictly HUMAN_ONLY: any
 *     request carrying `X-Orbit-Session-Id` is refused `403 LANDING_POLICY_OWNER_CHANNEL_ONLY`
 *     before anything is read (covering standing USER coordinators as well as one-shot sessions).
 */

const BRANCH_REF = /^refs\/heads\/[^\s~^:?*[\]\\]+$/;
const MAX_GUARDRAILS = 20;
const MAX_GUARDRAIL_NAME = 120;
const MAX_GUARDRAIL_COMMAND = 4_000;
const MAX_GUARDRAIL_CWD = 256;

const DEFAULT_AUTHORITY: LandingAuthority = 'ASK_OWNER';

/** Unconditionally refuses any request carrying an acting agent session (`X-Orbit-Session-Id`). */
export function refuseLandingPolicyActingSession(actingSessionId: string | undefined): void {
  if (actingSessionId !== undefined && actingSessionId.trim() !== '') {
    throw new ForbiddenException({
      code: LANDING_POLICY_OWNER_CHANNEL_ONLY,
      message:
        'A project landing policy may only be edited by the account owner interactively, with no acting session. '
        + 'Use landing_policy_propose_change to propose an edit for owner confirmation.',
    });
  }
}

export function validateLandingAuthority(raw: unknown): LandingAuthority {
  if (typeof raw !== 'string' || !(LANDING_AUTHORITIES as readonly string[]).includes(raw)) {
    throw new BadRequestException(`authority must be one of ${LANDING_AUTHORITIES.join(', ')}`);
  }
  return raw as LandingAuthority;
}

export function validateUpstreamRef(raw: unknown): string {
  if (typeof raw !== 'string' || !BRANCH_REF.test(raw.trim())) {
    throw new BadRequestException(
      'CODEBASE_AUTHORITY_INVALID: upstreamRef must be a full branch ref such as refs/heads/main',
    );
  }
  return raw.trim();
}

export function validateHardGuardrails(raw: unknown): HardGuardrailSpec[] {
  if (!Array.isArray(raw)) {
    throw new BadRequestException('hardGuardrails must be an array');
  }
  if (raw.length > MAX_GUARDRAILS) {
    throw new BadRequestException(`hardGuardrails may contain at most ${MAX_GUARDRAILS} entries`);
  }
  const out: HardGuardrailSpec[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new BadRequestException(`hardGuardrails[${i}] must be an object`);
    }
    const obj = entry as Record<string, unknown>;
    if (obj.kind === 'REQUIRE_GITHUB_PR') {
      out.push({ kind: 'REQUIRE_GITHUB_PR' });
      continue;
    }
    if (obj.kind === 'SHELL') {
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      const command = typeof obj.command === 'string' ? obj.command.trim() : '';
      if (!name || name.length > MAX_GUARDRAIL_NAME) {
        throw new BadRequestException(
          `hardGuardrails[${i}].name must be a non-empty string of at most ${MAX_GUARDRAIL_NAME} characters`,
        );
      }
      if (!command || command.length > MAX_GUARDRAIL_COMMAND) {
        throw new BadRequestException(
          `hardGuardrails[${i}].command must be a non-empty string of at most ${MAX_GUARDRAIL_COMMAND} characters`,
        );
      }
      let cwd: string | undefined;
      if (obj.cwd !== undefined) {
        if (typeof obj.cwd !== 'string') {
          throw new BadRequestException(`hardGuardrails[${i}].cwd must be a relative path string`);
        }
        const trimmedCwd = obj.cwd.trim();
        if (trimmedCwd !== '') {
          if (trimmedCwd.length > MAX_GUARDRAIL_CWD || trimmedCwd.startsWith('/') || trimmedCwd.split('/').includes('..')) {
            throw new BadRequestException(`hardGuardrails[${i}].cwd must be a relative path without '..'`);
          }
          cwd = trimmedCwd;
        }
      }
      let expectedExitCode: number | undefined;
      if (obj.expectedExitCode !== undefined) {
        if (typeof obj.expectedExitCode !== 'number' || !Number.isInteger(obj.expectedExitCode) || obj.expectedExitCode < 0 || obj.expectedExitCode > 255) {
          throw new BadRequestException(`hardGuardrails[${i}].expectedExitCode must be an integer between 0 and 255`);
        }
        expectedExitCode = obj.expectedExitCode;
      }
      const timeoutSeconds = landingStepTimeoutSeconds(obj.timeoutSeconds, `hardGuardrails[${i}]`);
      out.push({
        kind: 'SHELL',
        name,
        command,
        ...(cwd !== undefined ? { cwd } : {}),
        ...(expectedExitCode !== undefined ? { expectedExitCode } : {}),
        ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
      });
      continue;
    }
    throw new BadRequestException(`hardGuardrails[${i}].kind must be SHELL or REQUIRE_GITHUB_PR`);
  }
  return out;
}

/**
 * A landing `SHELL` step's declared wall-clock ceiling (§7.3): a whole number of seconds up to the 3-hour default, or
 * undefined when it declares none. The runner owns the limit, so a timeout is reported as `STEP_WALL_TIMEOUT` rather than
 * as a failed command, which a `-timeout` flag inside the command cannot be told apart from.
 */
export function landingStepTimeoutSeconds(raw: unknown, path: string): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > LANDING_STEP_MAX_TIMEOUT_SECONDS) {
    throw new BadRequestException(
      `${path}.timeoutSeconds must be a whole number of seconds from 1 to ${LANDING_STEP_MAX_TIMEOUT_SECONDS}`,
    );
  }
  return raw;
}

export function validateLandingPolicyInput(raw: unknown): ProjectLandingPolicyInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException('landingPolicy must be an object');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.policyText !== 'string') {
    throw new BadRequestException('landingPolicy.policyText must be a string');
  }
  const policyText = obj.policyText.trim();
  if (policyText.length > MAX_LANDING_POLICY_TEXT) {
    throw new BadRequestException(`landingPolicy.policyText is at most ${MAX_LANDING_POLICY_TEXT} characters`);
  }
  const authority = obj.authority !== undefined ? validateLandingAuthority(obj.authority) : undefined;
  const upstreamRef = obj.upstreamRef !== undefined ? validateUpstreamRef(obj.upstreamRef) : undefined;
  const hardGuardrails = obj.hardGuardrails !== undefined ? validateHardGuardrails(obj.hardGuardrails) : undefined;
  return {
    ...(upstreamRef !== undefined ? { upstreamRef } : {}),
    ...(authority !== undefined ? { authority } : {}),
    policyText,
    ...(hardGuardrails !== undefined ? { hardGuardrails } : {}),
  };
}

export function validateLandingPolicyPatch(raw: unknown): UpdateProjectLandingPolicyBody {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException('landing policy body must be an object');
  }
  const obj = raw as Record<string, unknown>;
  const out: UpdateProjectLandingPolicyBody = {};
  if (obj.upstreamRef !== undefined) out.upstreamRef = validateUpstreamRef(obj.upstreamRef);
  if (obj.authority !== undefined) out.authority = validateLandingAuthority(obj.authority);
  if (obj.policyText !== undefined) {
    if (typeof obj.policyText !== 'string') {
      throw new BadRequestException('policyText must be a string');
    }
    const trimmed = obj.policyText.trim();
    if (trimmed.length > MAX_LANDING_POLICY_TEXT) {
      throw new BadRequestException(`policyText is at most ${MAX_LANDING_POLICY_TEXT} characters`);
    }
    out.policyText = trimmed;
  }
  if (obj.hardGuardrails !== undefined) {
    out.hardGuardrails = validateHardGuardrails(obj.hardGuardrails);
  }
  if (Object.keys(out).length === 0) {
    throw new BadRequestException('provide at least one of upstreamRef, authority, policyText, or hardGuardrails');
  }
  return out;
}

/** Full effective guardrail floor enforced at gate/execute_plan time. */
export function effectiveHardGuardrails(
  policy: Pick<ProjectLandingPolicyDto, 'hardGuardrails' | 'legacyMergeCheckGuardrail'>,
): HardGuardrailSpec[] {
  return policy.legacyMergeCheckGuardrail
    ? [policy.legacyMergeCheckGuardrail, ...policy.hardGuardrails]
    : [...policy.hardGuardrails];
}

function parseStoredGuardrails(raw: unknown): HardGuardrailSpec[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is HardGuardrailSpec => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const obj = item as Record<string, unknown>;
    if (obj.kind === 'REQUIRE_GITHUB_PR') return true;
    return obj.kind === 'SHELL' && typeof obj.name === 'string' && typeof obj.command === 'string';
  });
}

function toPolicyDto(
  projectId: string,
  policy: {
    id: string;
    pendingUpstreamRef: string | null;
    authority: string;
    policyText: string;
    hardGuardrails: Prisma.JsonValue;
    policyRevision: number;
    confirmedAt: Date | null;
    confirmedByUserId: string | null;
    updatedAt: Date;
  } | null,
  codebase: { upstreamRef: string } | null,
): ProjectLandingPolicyDto {
  const sealed = policy?.confirmedAt != null;
  const authority: LandingAuthority = sealed && policy?.authority === 'AUTOMATIC'
    ? 'AUTOMATIC'
    : DEFAULT_AUTHORITY;
  return {
    id: policy?.id ?? null,
    projectId,
    upstreamRef: codebase?.upstreamRef ?? policy?.pendingUpstreamRef ?? DEFAULT_UPSTREAM_REF,
    pendingUpstreamRef: codebase ? null : (policy?.pendingUpstreamRef ?? null),
    authority,
    policyText: policy?.policyText ?? '',
    hardGuardrails: policy ? parseStoredGuardrails(policy.hardGuardrails) : [],
    legacyMergeCheckGuardrail: null,
    policyRevision: policy?.policyRevision ?? 0,
    confirmedAt: policy?.confirmedAt?.toISOString() ?? null,
    confirmedByUserId: policy?.confirmedByUserId ?? null,
    updatedAt: policy?.updatedAt?.toISOString() ?? null,
  };
}

type PolicyRow = Parameters<typeof toPolicyDto>[1];

/**
 * The summary `project_get` and `project_landing_get` serve beside their own facts, from a policy
 * row and the project's binding each caller has already read; null when there is no row.
 */
export function landingPolicySummary(
  policy: PolicyRow,
  codebase: { upstreamRef: string } | null,
): ProjectLandingPolicySummary | null {
  if (!policy) return null;
  const dto = toPolicyDto('', policy, codebase);
  return {
    policyRevision: dto.policyRevision,
    authority: dto.authority,
    policyText: dto.policyText,
    hardGuardrails: dto.hardGuardrails,
    upstreamRef: dto.upstreamRef,
    confirmedAt: dto.confirmedAt,
    updatedAt: policy.updatedAt.toISOString(),
  };
}

/** `landingPolicySummary` for a project whose policy and binding the caller has not read: two statements. */
export async function readProjectLandingPolicySummary(
  db: Pick<PrismaService, 'projectLandingPolicy' | 'projectCodebase'>,
  projectId: string,
): Promise<ProjectLandingPolicySummary | null> {
  const [policy, codebase] = await Promise.all([
    db.projectLandingPolicy.findUnique({ where: { projectId } }),
    db.projectCodebase.findFirst({
      where: { projectId, slot: 'primary' },
      select: { upstreamRef: true },
    }),
  ]);
  return landingPolicySummary(policy, codebase);
}

type DbClient = Pick<PrismaService, 'project' | 'projectLandingPolicy' | 'projectCodebase'>;

export async function readProjectLandingPolicy(
  db: DbClient,
  ownerId: string,
  projectId: string,
): Promise<ProjectLandingPolicyDto> {
  const project = await db.project.findFirst({
    where: { id: projectId, ownerId },
    select: { id: true },
  });
  if (!project) throw new NotFoundException('project not found');
  const [policy, codebase] = await Promise.all([
    db.projectLandingPolicy.findUnique({ where: { projectId } }),
    db.projectCodebase.findFirst({
      where: { projectId, slot: 'primary' },
      select: { upstreamRef: true },
    }),
  ]);
  return toPolicyDto(projectId, policy, codebase);
}

/**
 * Seals `ProjectLandingPolicy` inside `ProjectAcceptanceService.start()` (rank 60, under the
 * caller's rank-40 project lock and rank-55 codebase lock).
 *
 * - When `asked` or `suggested` provides `landingPolicy`, upserts and seals it with `confirmedAt`
 *   and `confirmedByUserId`, defaulting `authority` to `'ASK_OWNER'` if omitted and
 *   `hardGuardrails` to `[]` (D1).
 * - When neither provides `landingPolicy` and an unsealed draft row already exists, seals it.
 * - When neither provides `landingPolicy` and no row exists (legacy v1 Start), leaves the project
 *   without a sealed policy row so `synthesizeLegacyMergeCheckGuardrail` preserves v1 compat.
 * - When it moves the revision, re-gates every candidate waiting for the owner under an older one in
 *   the same transaction (docs/landing-agent-first-design.md R4, §3.6); the caller settles the
 *   superseded candidates' landings after its commit (`settleRegatedLandings`).
 */
export async function sealProjectLandingPolicyOnStart(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    /** The person starting it. */
    actorId: string;
    projectId: string;
    at: Date;
    asked?: ProjectLandingPolicyInput;
    suggested?: ProjectLandingPolicyInput;
    hasCodebase: boolean;
  },
): Promise<RegateResult | null> {
  const existing = await tx.projectLandingPolicy.findUnique({
    where: { projectId: input.projectId },
  });
  const chosen = input.asked ?? input.suggested;
  if (!chosen && !existing) return null;

  const normalized = chosen ? validateLandingPolicyInput(chosen) : null;
  const authority: LandingAuthority = normalized?.authority
    ?? (existing?.authority === 'AUTOMATIC' ? 'AUTOMATIC' : DEFAULT_AUTHORITY);
  const policyText = normalized?.policyText ?? existing?.policyText ?? '';
  const hardGuardrails = normalized?.hardGuardrails
    ?? (existing ? parseStoredGuardrails(existing.hardGuardrails) : []);
  const pendingUpstreamRef = input.hasCodebase
    ? null
    : (normalized?.upstreamRef ?? existing?.pendingUpstreamRef ?? null);

  if (existing) {
    await tx.projectLandingPolicy.update({
      where: { id: existing.id },
      data: {
        pendingUpstreamRef,
        authority,
        policyText,
        hardGuardrails: hardGuardrails as unknown as Prisma.InputJsonValue,
        policyRevision: { increment: 1 },
        confirmedAt: input.at,
        confirmedByUserId: input.actorId,
      },
      select: { id: true },
    });
    await recordForTeam(tx, input.ownerId, input.actorId, 'team.landing_rules_changed', { projectId: input.projectId });
    return regateWaitingCandidatesInTx(tx, { ownerId: input.ownerId, projectId: input.projectId, now: input.at });
  }

  await tx.projectLandingPolicy.create({
    data: {
      projectId: input.projectId,
      ownerId: input.ownerId,
      pendingUpstreamRef,
      authority,
      policyText,
      hardGuardrails: hardGuardrails as unknown as Prisma.InputJsonValue,
      policyRevision: 1,
      confirmedAt: input.at,
      confirmedByUserId: input.actorId,
    },
    select: { id: true },
  });
  await recordForTeam(tx, input.ownerId, input.actorId, 'team.landing_rules_changed', { projectId: input.projectId });
  return null;
}

/**
 * Owner-interactive update (`PATCH /projects/:id/landing-policy`, §9.3, §10.3).
 *
 * Refuses any request carrying `X-Orbit-Session-Id` before reading anything, locks `project`
 * `FOR NO KEY UPDATE` (rank 40), updates `project_codebase.upstream_ref` if bound and requested
 * (rank 55, refusing if integration line is locked), upserts `project_landing_policy` (rank 60)
 * bumping `policyRevision` and sealing `confirmedAt`/`confirmedByUserId`, re-gates every candidate
 * waiting for the owner under an older revision (docs/landing-agent-first-design.md R4, §3.6), and
 * withdraws any waiting `LANDING_POLICY_CHANGE` owner request for this project. The caller settles the
 * superseded candidates' landings after the commit (`settleRegatedLandings`).
 */
export async function updateProjectLandingPolicy(
  prisma: PrismaService,
  ownerId: string,
  projectId: string,
  rawPatch: unknown,
  actingSessionId: string | undefined,
  logger: Logger,
  actorId = ownerId,
): Promise<{ policy: ProjectLandingPolicyDto; withdrawnRequestAskers: string[]; regated: RegateResult }> {
  if (actingSessionId !== undefined && actingSessionId.trim() !== '') {
    refuseLandingPolicyActingSession(actingSessionId);
  }
  await assertInCharge(prisma, ownerId, actorId, { projectId });
  const patch = validateLandingPolicyPatch(rawPatch);

  return withTransactionRetry(prisma, async (tx) => {
    const [project] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "project"
       WHERE "id" = ${projectId}::uuid AND "owner_id" = ${ownerId}::uuid
         FOR NO KEY UPDATE`;
    if (!project) throw new NotFoundException('project not found');

    const now = new Date();
    const [codebase] = await tx.$queryRaw<Array<{
      id: string;
      upstreamRef: string;
      integrationStartedAt: Date | null;
    }>>`
      SELECT "id", "upstream_ref" AS "upstreamRef",
             "integration_started_at" AS "integrationStartedAt"
        FROM "project_codebase"
       WHERE "project_id" = ${projectId}::uuid AND "slot" = 'primary'
         FOR UPDATE`;

    let effectiveCodebase = codebase ?? null;
    if (patch.upstreamRef !== undefined && effectiveCodebase) {
      if (patch.upstreamRef !== effectiveCodebase.upstreamRef) {
        if (effectiveCodebase.integrationStartedAt !== null) {
          throw new ConflictException({
            code: 'INTEGRATION_LINE_LOCKED',
            message: 'upstreamRef cannot be changed once project integration has started',
          });
        }
        await tx.projectCodebase.update({
          where: { id: effectiveCodebase.id },
          data: { upstreamRef: patch.upstreamRef, upstreamRefChosenAt: now },
          select: { id: true },
        });
        effectiveCodebase = { ...effectiveCodebase, upstreamRef: patch.upstreamRef };
      }
    }

    const existing = await tx.projectLandingPolicy.findUnique({ where: { projectId } });
    const pendingUpstreamRef = effectiveCodebase
      ? null
      : (patch.upstreamRef !== undefined ? patch.upstreamRef : (existing?.pendingUpstreamRef ?? null));

    const saved = existing
      ? await tx.projectLandingPolicy.update({
          where: { id: existing.id },
          data: {
            pendingUpstreamRef,
            ...(patch.authority !== undefined ? { authority: patch.authority } : {}),
            ...(patch.policyText !== undefined ? { policyText: patch.policyText } : {}),
            ...(patch.hardGuardrails !== undefined
              ? { hardGuardrails: patch.hardGuardrails as unknown as Prisma.InputJsonValue }
              : {}),
            policyRevision: { increment: 1 },
            confirmedAt: now,
            confirmedByUserId: actorId,
          },
        })
      : await tx.projectLandingPolicy.create({
          data: {
            projectId,
            ownerId,
            pendingUpstreamRef,
            authority: patch.authority ?? DEFAULT_AUTHORITY,
            policyText: patch.policyText ?? '',
            hardGuardrails: (patch.hardGuardrails ?? []) as unknown as Prisma.InputJsonValue,
            policyRevision: 1,
            confirmedAt: now,
            confirmedByUserId: actorId,
          },
        });

    await recordForTeam(tx, ownerId, actorId, 'team.landing_rules_changed', { projectId });
    const regated = await regateWaitingCandidatesInTx(tx, { ownerId, projectId, now });

    const withdrawn = await settlePendingLandingPolicyChanges(tx, ownerId, projectId, {
      resolvedByUserId: actorId,
      resolutionNote: LANDING_POLICY_CHANGE_NOTES.editedDirectly,
    }, now);

    return {
      policy: toPolicyDto(projectId, saved, effectiveCodebase),
      withdrawnRequestAskers: withdrawn.map((row) => row.askedBySessionId),
      regated,
    };
  }, loggedRetry(logger, 'projects.updateLandingPolicy'));
}
