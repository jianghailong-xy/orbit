import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import type { PrismaService } from '../prisma/prisma.service';
import { spaceProjectIds } from './wiki-maintenance';
import { wikiPlanProjectIds, WikiPlans } from './wiki-plan';
import { queueIsolationBuildIn } from './wiki-plan-job';
import { wikiWorkspacesOfSpaces } from './wiki-workspaces';

type Tx = Prisma.TransactionClient;
type Space = { id: string; ownerId: string; title: string; repoUrlNorm: string | null };
const logger = new Logger('WikiIsolationCleanup');
const SPACE_SELECT = { id: true, ownerId: true, title: true, repoUrlNorm: true } as const;
const WITHDRAWN_TEXT = 'This sentence cited a record outside this wiki space.';

interface Citation {
  id: string;
  kind: 'turn' | 'task_comment';
  ref: string;
  sentenceId: string | null;
  sectionId: string | null;
  docId: string | null;
  versionId: string | null;
}

const idsOf = (ids: Iterable<string | null>): string[] =>
  [...new Set([...ids].filter((id): id is string => id !== null))].sort();

/** The live and historical citations use the same record-to-workspace/project rule. */
async function foreignCitations(
  tx: Tx,
  { id: spaceId, ownerId }: Space,
  workspaces: string[],
  projects: string[],
): Promise<Citation[]> {
  return tx.$queryRaw<Citation[]>`
    WITH notes AS (
      SELECT f.id::text AS id, f.kind, f.ref, s.id AS "sentenceId", x.id AS "sectionId", d.id AS "docId", NULL::uuid AS "versionId"
        FROM "wiki_doc" d
        JOIN "wiki_doc_section" x ON x.doc_id = d.id AND x.owner_id = d.owner_id
        JOIN "wiki_doc_sentence" s ON s.section_id = x.id AND s.owner_id = x.owner_id
        JOIN "wiki_doc_footnote" f ON f.sentence_id = s.id AND f.owner_id = s.owner_id
       WHERE d.space_id = ${spaceId}::uuid AND d.owner_id = ${ownerId}::uuid
         AND f.kind IN ('turn', 'task_comment')
      UNION ALL
      SELECT n.ordinality::text, n.note->>'kind', n.note->>'ref', NULL, x.id, d.id, v.id
        FROM "wiki_doc_section_version" v
        CROSS JOIN LATERAL jsonb_array_elements(v.footnotes) WITH ORDINALITY AS n(note, ordinality)
        LEFT JOIN "wiki_doc" d ON d.space_id = v.space_id AND d.owner_id = v.owner_id AND d.slug = v.doc_slug
        LEFT JOIN "wiki_doc_section" x ON x.doc_id = d.id AND x.owner_id = d.owner_id AND x.key = v.section_key
       WHERE v.space_id = ${spaceId}::uuid AND v.owner_id = ${ownerId}::uuid
         AND n.note->>'kind' IN ('turn', 'task_comment')
    ), refs AS (
      SELECT *, CASE WHEN ref ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN ref::uuid END AS record_id
        FROM notes
    )
    SELECT n.id, n.kind, n.ref, n."sentenceId", n."sectionId", n."docId", n."versionId"
      FROM refs n
      LEFT JOIN "conversation_turn" t ON n.kind = 'turn' AND t.id = n.record_id
      LEFT JOIN "session" s ON s.id = t.session_id
      LEFT JOIN "task" st ON st.id = s.task_id
      LEFT JOIN "task_comment" c ON n.kind = 'task_comment' AND c.id = n.record_id
      LEFT JOIN "task" ct ON ct.id = c.task_id
     WHERE (s.id IS NOT NULL AND (
              s.owner_id <> ${ownerId}::uuid OR (
                NOT COALESCE(s.workspace_id = ANY(${workspaces}::uuid[]), false)
                AND NOT COALESCE(st.project_id = ANY(${projects}::uuid[]), false)
                AND NOT EXISTS (SELECT 1 FROM "project" p
                                 WHERE p.coordinator_session_id = s.id AND p.id = ANY(${projects}::uuid[]))
              )
            ))
        OR (ct.id IS NOT NULL AND (
              ct.owner_id <> ${ownerId}::uuid OR (
                NOT COALESCE(ct.assignee_id = ANY(${workspaces}::uuid[]), false)
                AND NOT COALESCE(ct.project_id = ANY(${projects}::uuid[]), false)
              )
            ))
     ORDER BY n."versionId" NULLS FIRST, n.id`;
}

async function scan(tx: Tx, space: Space) {
  const { id: spaceId, ownerId, title } = space;
  const workspaces = (await wikiWorkspacesOfSpaces(tx, ownerId, [space])).get(spaceId) ?? [];
  const projects = await spaceProjectIds(tx, ownerId, spaceId);
  const allowed = new Set(projects);
  const citations = await foreignCitations(tx, space, [...workspaces], projects);
  const sections = await tx.wikiPlanSection.findMany({
    where: { ownerId, doc: { plan: { spaceId, ownerId, status: { in: ['confirmed', 'draft'] } } } },
    select: { id: true, key: true, sources: true, doc: { select: { slug: true, plan: { select: { id: true, version: true, status: true } } } } },
    orderBy: { id: 'asc' },
  });
  const affected = sections.flatMap((section) => {
    const sources = section.sources as { sessions?: { projects?: unknown } | null };
    const projectIds = idsOf(wikiPlanProjectIds(sources.sessions?.projects).filter((id) => !allowed.has(id)));
    if (projectIds.length === 0) return [];
    return [{ id: section.id, key: section.key, docSlug: section.doc.slug, plan: section.doc.plan, projectIds }];
  });
  const foreignProjects = idsOf(affected.flatMap((section) => section.projectIds));
  const titles = new Map(foreignProjects.length === 0 ? [] : (await tx.project.findMany({
    where: { ownerId, id: { in: foreignProjects } },
    select: { id: true, title: true },
  })).map((project) => [project.id, project.title]));
  const planSections = affected.map(({ projectIds, ...section }) => ({
    ...section,
    projects: projectIds.map((id) => ({ id, title: titles.get(id) ?? null })),
  }));
  const matchedSections = affected.length === 0 ? [] : await tx.wikiDocSection.findMany({
    where: { ownerId, OR: affected.map(({ key, docSlug }) => ({ key, doc: { spaceId, slug: docSlug } })) },
    select: { id: true, docId: true },
  });
  const footnotes = citations.filter((note) => note.versionId === null).map(({ versionId: _, ...note }) => note);
  const versionFootnotes = citations.filter((note) => note.versionId !== null);
  const sentenceIds = idsOf(footnotes.map((note) => note.sentenceId));
  const versionIds = idsOf(versionFootnotes.map((note) => note.versionId));
  const sectionIds = idsOf([...citations.map((note) => note.sectionId), ...matchedSections.map(({ id }) => id)]);
  const docIds = idsOf([...citations.map((note) => note.docId), ...matchedSections.map(({ docId }) => docId)]);
  const counts = {
    footnotes: footnotes.length,
    sentences: sentenceIds.length,
    sections: sectionIds.length,
    documents: docIds.length,
    versions: versionIds.length,
    versionFootnotes: versionFootnotes.length,
    planSections: planSections.length,
  };
  return {
    allowed,
    report: {
      spaceId, title, flagged: counts.footnotes + counts.versions + counts.planSections > 0,
      counts, footnotes, sentenceIds, sectionIds, docIds, versionIds, versionFootnotes, planSections,
    },
  };
}

export async function reportWikiIsolation(db: PrismaService, spaceId?: string) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const spaces = await tx.wikiSpace.findMany({
      where: { deletedAt: null, ...(spaceId ? { id: spaceId } : {}) },
      select: SPACE_SELECT,
      orderBy: { id: 'asc' },
    });
    if (spaceId && spaces.length === 0) throw new Error('No such wiki space in use.');
    const reports = [];
    for (const space of spaces) reports.push((await scan(tx, space)).report);
    return reports;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120_000 });
}

export async function applyWikiIsolation(db: PrismaService, spaceId: string, reason: string) {
  const why = reason.trim();
  if (!why) throw new Error('An apply reason is required.');
  return withTransactionRetry(db, async (tx) => {
    const [space] = await tx.$queryRaw<Space[]>`
      SELECT id, owner_id AS "ownerId", title, repo_url_norm AS "repoUrlNorm"
        FROM "wiki_space" WHERE id = ${spaceId}::uuid AND deleted_at IS NULL
        FOR NO KEY UPDATE`;
    if (!space) return { applied: false as const, spaceId, message: 'No such wiki space in use.' };
    const { ownerId } = space;
    // No entries are read or written. Like the document writer, take the plan lock before any
    // document locks. This waits for in-flight writes before scanning and fences old plan writers.
    await tx.$queryRaw`
      SELECT id FROM "wiki_plan" WHERE space_id = ${spaceId}::uuid AND owner_id = ${ownerId}::uuid
        AND status = 'confirmed' FOR NO KEY UPDATE`;
    const { allowed, report } = await scan(tx, space);
    if (!report.flagged) return { applied: false as const, spaceId, message: 'The report found nothing to clean in this space.' };
    const { docIds, sectionIds, sentenceIds, versionIds } = report;
    await tx.$queryRaw`
      SELECT id FROM "wiki_doc" WHERE space_id = ${spaceId}::uuid AND owner_id = ${ownerId}::uuid
        AND id = ANY(${docIds}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;

    const now = new Date();
    await tx.wikiDocSentence.updateMany({
      where: { ownerId, id: { in: sentenceIds } },
      data: {
        status: 'withdrawn', text: WITHDRAWN_TEXT, newTokens: [], withdrawnAt: now,
        withdrawnReason: 'out_of_scope', withdrawnEntryId: null, withdrawnPath: null,
      },
    });
    // Drop every citation of a withdrawn sentence, including quotes on its other footnotes.
    await tx.wikiDocFootnote.deleteMany({ where: { ownerId, sentenceId: { in: sentenceIds } } });
    await tx.wikiDocSectionVersion.deleteMany({ where: { ownerId, spaceId, id: { in: versionIds } } });
    await tx.wikiDocSection.updateMany({ where: { ownerId, id: { in: sectionIds }, staleAt: null }, data: { staleAt: now } });
    const planVersion = await new WikiPlans(db).cleanIsolationIn(
      tx, ownerId, spaceId, allowed, new Set(report.planSections.map(({ id }) => id)),
      sentenceIds.length > 0 || versionIds.length > 0,
    );
    const planJobId = planVersion === null ? null : await queueIsolationBuildIn(
      tx, { ownerId, spaceId, version: planVersion, requestedByUserId: ownerId }, now,
    );
    await tx.activity.create({
      data: {
        actorId: ownerId,
        type: 'WIKI_ISOLATION_CLEANUP',
        payload: { spaceId, reason: why, counts: report.counts, planVersion, planJobId },
      },
    });
    return { applied: true as const, ...report, planVersion, planJobId };
  }, { ...loggedRetry(logger, 'wiki.isolationCleanup'), transaction: { timeout: 120_000 } });
}
