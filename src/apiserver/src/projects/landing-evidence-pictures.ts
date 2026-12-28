import type { ProjectLandingEvidencePicturesDto } from '@orbit/shared';
import type { Prisma } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service';
import { MAX_TOTAL_CATCH_UP_LINEAGE } from './landing-candidate';
import { tryNormalizeUuid } from './landing-fix-handoff';

/** How many pictures one landing carries: an evidence folder can hold a thousand. */
export const MAX_LANDED_PICTURES = 12;

const PASSED_STATUSES: ReadonlySet<string> = new Set(['PASSED', 'REUSED', 'FAST_CARRIED']);

interface EvidenceStep {
  id: string;
  candidateId: string;
  status: string;
  summary: string | null;
  evidenceFileIds: Prisma.JsonValue;
  reusedStepId: string | null;
}

type PicturesPrisma = Pick<PrismaService, 'projectLandingPlanStep' | '$queryRaw'>;
type PicturesByCandidate = Map<string, ProjectLandingEvidencePicturesDto[]>;

const STEP_SELECT = {
  id: true, candidateId: true, status: true, summary: true, evidenceFileIds: true, reusedStepId: true,
} satisfies Prisma.ProjectLandingPlanStepSelect;

function fileIdsOf(step: EvidenceStep): string[] {
  if (!Array.isArray(step.evidenceFileIds)) return [];
  const ids = step.evidenceFileIds.flatMap((id) => (typeof id === 'string' ? tryNormalizeUuid(id) ?? [] : []));
  return [...new Set(ids)];
}

/** The pictures each candidate's passed steps cite. A candidate without any is not in the map. */
async function picturesOfSteps(
  prisma: PicturesPrisma,
  ownerId: string,
  steps: readonly EvidenceStep[],
): Promise<PicturesByCandidate> {
  const passed = steps.filter((step) => PASSED_STATUSES.has(step.status));
  // A REUSED step is stored without files: its evidence is on the PASSED step it names (§6.5).
  const reusedIds = passed.flatMap((step) => (step.reusedStepId && fileIdsOf(step).length === 0 ? step.reusedStepId : []));
  const reused = reusedIds.length > 0
    ? await prisma.projectLandingPlanStep.findMany({ where: { id: { in: reusedIds }, ownerId }, select: STEP_SELECT })
    : [];
  const reusedById = new Map(reused.map((step) => [step.id, step]));
  const cited = passed.flatMap((step) => {
    const source = fileIdsOf(step).length === 0 && step.reusedStepId ? reusedById.get(step.reusedStepId) : step;
    const fileIds = source ? fileIdsOf(source) : [];
    return fileIds.length > 0 ? [{ candidateId: step.candidateId, summary: source!.summary, fileIds }] : [];
  });
  const result: PicturesByCandidate = new Map();
  if (cited.length === 0) return result;

  // A cited file is itself; a cited folder is the files in it, by path. Folder files are found by session, which is indexed.
  const ids = [...new Set(cited.flatMap((step) => step.fileIds))];
  const rows = await prisma.$queryRaw<Array<{ citedId: string; id: string; label: string | null }>>`
    SELECT f."citedId", f."id", f."label"
      FROM (
        SELECT a."id" AS "citedId", a."id", a."label", a."file_name", 1::bigint AS "n"
          FROM "attachment" a
         WHERE a."id" = ANY(${ids}::uuid[]) AND a."owner_id" = ${ownerId}::uuid
           AND a."expired_at" IS NULL AND a."mime_type" LIKE 'image/%'
        UNION ALL
        SELECT m."id", a."id", a."label", a."file_name",
               row_number() OVER (PARTITION BY m."id" ORDER BY a."file_name", a."id")
          FROM "attachment" m
          JOIN "attachment" a ON a."session_id" = m."session_id" AND a."file_bundle_id" = m."id"
         WHERE m."id" = ANY(${ids}::uuid[]) AND m."owner_id" = ${ownerId}::uuid AND m."file_bundle_id" = m."id"
           AND a."owner_id" = ${ownerId}::uuid AND a."expired_at" IS NULL AND a."mime_type" LIKE 'image/%'
      ) f
     WHERE f."n" <= ${MAX_LANDED_PICTURES}
     ORDER BY f."n"`;
  const filesByCited = new Map<string, typeof rows>();
  for (const row of rows) filesByCited.set(row.citedId, [...(filesByCited.get(row.citedId) ?? []), row]);

  // Pictures cited by themselves come before a folder's: the verifier puts the ones to show first.
  const seen = new Map<string, Set<string>>();
  for (const wantFolder of [false, true]) {
    for (const step of cited) {
      const taken = seen.get(step.candidateId) ?? new Set<string>();
      seen.set(step.candidateId, taken);
      const files: Array<{ id: string; label: string | null }> = [];
      for (const { citedId, id, label } of step.fileIds.flatMap((fileId) => filesByCited.get(fileId) ?? [])) {
        if ((citedId !== id) !== wantFolder || taken.has(id) || taken.size >= MAX_LANDED_PICTURES) continue;
        taken.add(id);
        files.push({ id, label });
      }
      if (files.length > 0) {
        result.set(step.candidateId, [...(result.get(step.candidateId) ?? []), { summary: step.summary, files }]);
      }
    }
  }
  return result;
}

/**
 * The pictures that show what each LANDED candidate changed: those its own passed checks cite, or, when they cite none,
 * those of the nearest earlier attempt that passed with the very same change (`candidatePatchDigest`). An attempt whose
 * change differs anywhere is never used, so a picture never shows something other than what landed.
 */
export async function landedPicturesOf(
  prisma: PicturesPrisma,
  ownerId: string,
  landed: ReadonlyArray<{ id: string; catchUpFromId: string | null; candidatePatchDigest?: string | null }>,
  steps: readonly EvidenceStep[],
): Promise<PicturesByCandidate> {
  if (landed.length === 0) return new Map();
  const landedIds = new Set(landed.map((candidate) => candidate.id));
  const result = await picturesOfSteps(prisma, ownerId, steps.filter((step) => landedIds.has(step.candidateId)));
  const without = landed
    .filter((c) => !result.has(c.id) && c.catchUpFromId && c.candidatePatchDigest)
    .map((c) => c.id);
  if (without.length === 0) return result;

  const ancestors = await prisma.$queryRaw<Array<{ landedId: string; id: string }>>`
    WITH RECURSIVE lineage AS (
      SELECT c."id" AS "landedId", c."project_id", c."candidate_patch_digest" AS "digest", c."catch_up_from_id" AS "nextId", 0 AS "depth"
        FROM "project_landing_candidate" c
       WHERE c."id" = ANY(${without}::uuid[]) AND c."owner_id" = ${ownerId}::uuid
      UNION ALL
      SELECT l."landedId", l."project_id", l."digest", p."catch_up_from_id", l."depth" + 1
        FROM lineage l
        JOIN "project_landing_candidate" p ON p."id" = l."nextId"
       WHERE p."owner_id" = ${ownerId}::uuid AND l."depth" < ${MAX_TOTAL_CATCH_UP_LINEAGE}
    )
    SELECT l."landedId", p."id"
      FROM lineage l
      JOIN "project_landing_candidate" p ON p."id" = l."nextId"
     WHERE p."owner_id" = ${ownerId}::uuid AND p."project_id" = l."project_id"
       AND p."gate_verdict" = 'PASS' AND p."candidate_patch_digest" = l."digest"
     ORDER BY l."depth"`;
  if (ancestors.length === 0) return result;
  const earlier = await picturesOfSteps(prisma, ownerId, await prisma.projectLandingPlanStep.findMany({
    where: { candidateId: { in: [...new Set(ancestors.map((row) => row.id))] }, ownerId },
    orderBy: [{ stageIndex: 'asc' }, { id: 'asc' }],
    select: STEP_SELECT,
  }));
  for (const { landedId, id } of ancestors) {
    const pictures = earlier.get(id);
    if (pictures && !result.has(landedId)) result.set(landedId, pictures);
  }
  return result;
}
