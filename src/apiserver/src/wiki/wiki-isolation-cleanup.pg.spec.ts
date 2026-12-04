import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { test } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type {} from './wiki-isolation-cleanup.cli';
import { normalizeRepoUrl } from './wiki.service';

const URL = process.env.COORDINATOR_PG_URL;
const sha = 'a'.repeat(40);
const materialSha256 = 'b'.repeat(64);
const slug = 'overview';
const key = 'decisions';
const leakedText = 'A private sentence from the other repository.';

async function seedProject(db: PrismaClient, ownerId: string, runnerId: string, name: string) {
  const repo = `https://github.com/example/${name}-${randomUUID()}`;
  const workspace = await db.workspace.create({ data: { ownerId, runnerId, name, repoUrl: repo } });
  const space = await db.wikiSpace.create({
    data: {
      ownerId, title: name, slug: name.toLowerCase(), repoUrlNorm: normalizeRepoUrl(repo),
      settings: { maintenance: { enabled: true, workspaceId: workspace.id } },
    },
  });
  await db.wikiSpaceWorkspace.create({ data: { ownerId, spaceId: space.id, workspaceId: workspace.id } });
  const project = await db.project.create({ data: { ownerId, title: `${name} project` } });
  await db.projectCodebase.create({
    data: {
      ownerId, projectId: project.id, canonicalRepoUrl: repo,
      upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main', refAuthority: 'REMOTE',
    },
  });
  return { space, project, workspace };
}

async function seedPlan(db: PrismaClient, ownerId: string, spaceId: string, projects: string[], status: 'confirmed' | 'draft') {
  return db.wikiPlan.create({
    data: {
      ownerId, spaceId, version: status === 'confirmed' ? 1 : 2, status, origin: 'owner', authorUserId: ownerId,
      ...(status === 'confirmed' ? { confirmedAt: new Date(), confirmedByUserId: ownerId } : { baseVersion: 1 }),
      categories: [{ key: 'core', title: 'Core', question: 'How does it work?', forAgents: false }],
      docsMin: 1, docsMax: 1, gate: {},
      docs: {
        create: {
          position: 0, slug, category: 'core', title: 'Overview', question: 'What happened?',
          scopeIn: ['Decisions'], audience: ['Developers'], lengthMin: 400, lengthMax: 800,
          sections: {
            create: {
              position: 0, key, title: 'Decisions', kind: 'decisions', covers: 'Recent decisions.', length: 400,
              sources: {
                docs: null, code: null, contracts: null,
                sessions: {
                  projects, since: '2026-09-01', until: '2026-09-30', keywords: ['decisions'],
                  anchorPaths: [], entryKinds: [], topics: [], evidence: 'owner decisions',
                },
              },
            },
          },
        },
      },
    },
    include: { docs: { include: { sections: true } } },
  });
}

async function seedDoc(
  db: PrismaClient, plan: Awaited<ReturnType<typeof seedPlan>>, text: string, refs: { kind: string; ref: string }[],
) {
  const { id: planId, ownerId, spaceId, version: planVersion } = plan;
  const planDoc = plan.docs[0];
  const blocks = [{ kind: 'paragraph' }];
  const notes = refs.map((ref) => ({ ...ref, verdict: 'verified', checkedBy: 'server', quote: text }));
  const doc = await db.wikiDoc.create({
    data: {
      ownerId, spaceId, slug, planId, planVersion, planDocId: planDoc.id, repoSha: sha,
      sections: {
        create: {
          key, planSectionId: planDoc.sections[0].id, blocks, materialSha256, repoSha: sha,
          sentences: {
            create: {
              position: 0, block: 0, status: 'sourced', text,
              footnotes: { create: notes.map((note, position) => ({ ...note, position })) },
            },
          },
        },
      },
    },
    include: { sections: { include: { sentences: { include: { footnotes: true } } } } },
  });
  const version = await db.wikiDocSectionVersion.create({
    data: {
      ownerId, spaceId, docSlug: slug, sectionKey: key, blocks, repoSha: sha, materialSha256, generatedAt: new Date(),
      reason: 'maintenance', jobId: randomUUID(), footnotes: notes,
      sentences: [{ block: 0, text, status: 'sourced', notes: refs.map((_, i) => i), newTokens: [], withdrawn: null }],
    },
  });
  return { doc, section: doc.sections[0], sentence: doc.sections[0].sentences[0], version };
}

function cli(...args: string[]) {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'wiki-isolation-cleanup.cli.js'), ...args], {
    encoding: 'utf8', env: { ...process.env, DATABASE_URL: URL }, timeout: 30_000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  return { code: result.status, body: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr };
}

/** A whole-row snapshot checks counts and timestamps, and also catches same-timestamp writes via xmin. */
async function snapshot(sql: Client, ownerId: string) {
  const tables = [
    'wiki_space', 'wiki_space_workspace', 'wiki_plan', 'wiki_plan_doc', 'wiki_plan_section', 'wiki_doc',
    'wiki_doc_section', 'wiki_doc_sentence', 'wiki_doc_footnote', 'wiki_doc_section_version', 'wiki_plan_job', 'wiki_job', 'activity',
  ];
  const rows: Record<string, { xmin: string; row: { id: string; updated_at?: string } }[]> = {};
  for (const table of tables) {
    rows[table] = (await sql.query(
      `SELECT xmin::text, to_jsonb(t) AS row FROM "${table}" t WHERE ${table === 'activity' ? 'actor_id' : 'owner_id'} = $1 ORDER BY id`,
      [ownerId],
    )).rows;
  }
  return rows;
}

async function c3Counts(sql: Client, spaceId: string, workspaceId: string, projectId: string) {
  // Resolve the records independently of the CLI. This fixture has one allowed workspace and project.
  const outside = `WITH outside AS (
    SELECT 'turn' AS kind, t.id::text AS ref
      FROM conversation_turn t JOIN session s ON s.id = t.session_id LEFT JOIN task k ON k.id = s.task_id
     WHERE s.workspace_id IS DISTINCT FROM $2::uuid AND k.project_id IS DISTINCT FROM $3::uuid
    UNION ALL
    SELECT 'task_comment', c.id::text FROM task_comment c JOIN task k ON k.id = c.task_id
     WHERE k.assignee_id IS DISTINCT FROM $2::uuid AND k.project_id IS DISTINCT FROM $3::uuid
  )`;
  const live = await sql.query<{ count: number }>(
    `${outside} SELECT count(*)::int FROM wiki_space w
      JOIN wiki_doc d ON d.space_id = w.id
      JOIN wiki_doc_section x ON x.doc_id = d.id
      JOIN wiki_doc_sentence s ON s.section_id = x.id
      JOIN wiki_doc_footnote f ON f.sentence_id = s.id
      JOIN outside o ON o.kind = f.kind AND o.ref = f.ref
     WHERE w.id = $1 AND w.deleted_at IS NULL`,
    [spaceId, workspaceId, projectId],
  );
  const kept = await sql.query<{ count: number }>(
    `${outside} SELECT count(*)::int FROM wiki_space w
      JOIN wiki_doc_section_version v ON v.space_id = w.id
      CROSS JOIN LATERAL jsonb_array_elements(v.footnotes) f
      JOIN outside o ON o.kind = f->>'kind' AND o.ref = f->>'ref'
     WHERE w.id = $1 AND w.deleted_at IS NULL`,
    [spaceId, workspaceId, projectId],
  );
  const plan = await sql.query<{ count: number }>(
    `SELECT count(*)::int FROM wiki_space w
      JOIN wiki_plan p ON p.space_id = w.id
      JOIN wiki_plan_doc d ON d.plan_id = p.id
      JOIN wiki_plan_section x ON x.doc_id = d.id
     WHERE w.id = $1 AND w.deleted_at IS NULL AND p.status = 'confirmed'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(x.sources->'sessions'->'projects') named(id) WHERE named.id <> $2)`,
    [spaceId, projectId],
  );
  return { liveFootnotes: live.rows[0].count, versionFootnotes: kept.rows[0].count, confirmedPlanSections: plan.rows[0].count };
}

test('CLI report is read-only and apply clears all three C3 findings for only the selected space', { skip: !URL }, async () => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  const db = prismaClientFor(URL);
  await sql.connect();
  try {
    await verifyCoordinatorPgIdentity(sql);
    const owner = await db.user.create({ data: { name: 'Isolation spec', email: `${randomUUID()}@wiki.invalid`, passwordHash: 'x' } });
    const ownerId = owner.id;
    const runner = await db.runner.create({ data: { ownerId, name: 'Isolation spec', tokenHash: randomUUID() } });
    const a = await seedProject(db, ownerId, runner.id, 'Alpha');
    const b = await seedProject(db, ownerId, runner.id, 'Beta');
    const deletedAt = new Date();
    const trash = await db.wikiSpace.create({
      data: { ownerId, slug: 'trashed', title: 'Trashed', deletedAt, purgeAt: deletedAt, trashedSlug: 'former-slug' },
    });
    const foreignTask = await db.task.create({
      data: { title: 'Beta task', ownerId, creatorType: 'USER', creatorId: ownerId, completionCriterion: 'OWNER_CONFIRMED', assigneeId: b.workspace.id, projectId: b.project.id },
    });
    const session = await db.session.create({
      data: { title: 'Beta session', prompt: 'Fixture', ownerId, creatorId: ownerId, workspaceId: b.workspace.id, taskId: foreignTask.id },
    });
    const turn = await db.conversationTurn.create({
      data: { sessionId: session.id, seq: 1, clientTurnId: randomUUID(), content: 'Beta turn' },
    });
    const comment = await db.taskComment.create({
      data: { taskId: foreignTask.id, authorType: 'USER', authorId: ownerId, body: 'Beta comment' },
    });
    const refs = [{ kind: 'turn', ref: turn.id }, { kind: 'task_comment', ref: comment.id }];
    const aPlan = await seedPlan(db, ownerId, a.space.id, [a.project.id, b.project.id], 'confirmed');
    const bPlan = await seedPlan(db, ownerId, b.space.id, [b.project.id], 'confirmed');
    const draft = await seedPlan(db, ownerId, a.space.id, [b.project.id], 'draft');
    const fromA = await seedDoc(db, aPlan, leakedText, refs);
    const fromB = await seedDoc(db, bPlan, 'Beta owns these citations.', refs);
    // Either a bound task workspace or a project of the space is enough to keep a citation.
    const allowedSentences = [];
    for (const [position, projectId, assigneeId] of [
      [1, b.project.id, a.workspace.id],
      [2, a.project.id, b.workspace.id],
    ] as const) {
      const text = `In-scope sentence ${position}.`;
      const task = await db.task.create({ data: { title: text, ownerId, creatorType: 'USER', creatorId: ownerId, completionCriterion: 'OWNER_CONFIRMED', projectId, assigneeId } });
      const allowedComment = await db.taskComment.create({ data: { taskId: task.id, body: text, authorType: 'USER', authorId: ownerId } });
      allowedSentences.push(await db.wikiDocSentence.create({
        data: {
          ownerId, sectionId: fromA.section.id, position, block: 0, status: 'sourced', text,
          footnotes: { create: { position: 0, kind: 'task_comment', ref: allowedComment.id, verdict: 'verified', checkedBy: 'server', quote: text } },
        },
        include: { footnotes: true },
      }));
    }
    const keptB = await db.wikiDocSectionVersion.findMany({ where: { spaceId: b.space.id } });
    const queued = await db.wikiPlanJob.create({
      data: { ownerId, spaceId: a.space.id, kind: 'build', state: 'queued', trigger: 'owner', version: 1 },
    });

    const before = await snapshot(sql, ownerId);
    const beforeCounts = await c3Counts(sql, a.space.id, a.workspace.id, a.project.id);
    assert.deepEqual(beforeCounts, { liveFootnotes: 2, versionFootnotes: 2, confirmedPlanSections: 1 });
    const dryRun = cli();
    assert.equal(dryRun.code, 0, dryRun.stderr);
    assert.ok(!dryRun.body.spaces.some((space: { spaceId: string }) => space.spaceId === trash.id));
    const reportA = dryRun.body.spaces.find((space: { spaceId: string }) => space.spaceId === a.space.id);
    const reportB = dryRun.body.spaces.find((space: { spaceId: string }) => space.spaceId === b.space.id);
    assert.equal(dryRun.body.spaces.length, 2);
    assert.equal(reportA.flagged, true);
    assert.equal(reportB.flagged, false);
    assert.deepEqual(reportA.counts, {
      footnotes: 2, sentences: 1, sections: 1, documents: 1, versions: 1, versionFootnotes: 2, planSections: 2,
    });
    assert.deepEqual(reportA.footnotes.map((note: { id: string }) => note.id),
      fromA.sentence.footnotes.map((note) => note.id).sort());
    assert.deepEqual(reportA.docIds, [fromA.doc.id]);
    assert.deepEqual(reportA.sectionIds, [fromA.section.id]);
    assert.deepEqual(reportA.sentenceIds, [fromA.sentence.id]);
    assert.deepEqual(reportA.versionIds, [fromA.version.id]);
    assert.deepEqual(reportA.planSections.map((section: { id: string }) => section.id),
      [aPlan.docs[0].sections[0].id, draft.docs[0].sections[0].id].sort());
    assert.deepEqual(reportA.planSections[0].projects, [{ id: b.project.id, title: 'Beta project' }]);
    assert.deepEqual(cli('report', '--space', a.space.id).body, { spaces: [reportA] });
    assert.equal(cli('apply', '--space', a.space.id).code, 2);
    assert.equal(cli('apply', '--space', b.space.id, '--reason', 'Fixture cleanup').code, 1);
    const afterReport = await snapshot(sql, ownerId);
    assert.deepEqual(afterReport, before, 'dry runs and refusals change no rows or timestamps');
    const rowCountsAndTimestamps = (rows: typeof before) => Object.fromEntries(
      Object.entries(rows).map(([table, records]) => [
        table,
        { count: records.length, updatedAt: records.flatMap(({ row }) => row.updated_at ? [{ id: row.id, at: row.updated_at }] : []) },
      ]),
    );
    console.log(JSON.stringify({
      report: dryRun.body,
      beforeReport: rowCountsAndTimestamps(before),
      afterReport: rowCountsAndTimestamps(afterReport),
    }));

    const applied = cli('apply', '--space', a.space.id, '--reason', 'Fixture cleanup');
    assert.equal(applied.code, 0, applied.stderr);
    assert.equal(applied.body.applied, true);
    assert.equal(applied.body.planVersion, 3);
    assert.equal(applied.body.planJobId, queued.id);
    const sentence = await db.wikiDocSentence.findUniqueOrThrow({ where: { id: fromA.sentence.id }, include: { footnotes: true } });
    assert.equal(sentence.status, 'withdrawn');
    assert.equal(sentence.withdrawnReason, 'out_of_scope');
    assert.ok(sentence.withdrawnAt);
    assert.notEqual(sentence.text, leakedText);
    assert.deepEqual(sentence.footnotes, []);
    assert.deepEqual(await db.wikiDocSentence.findMany({
      where: { id: { in: allowedSentences.map(({ id }) => id) } },
      orderBy: { position: 'asc' },
      include: { footnotes: true },
    }), allowedSentences);
    assert.ok((await db.wikiDocSection.findUniqueOrThrow({ where: { id: fromA.section.id } })).staleAt);
    assert.equal(await db.wikiDocSentence.count({ where: { ownerId, text: { contains: leakedText } } }), 0);
    assert.equal((await sql.query(
      'SELECT id FROM wiki_doc_section_version WHERE space_id = $1 AND strpos(sentences::text, $2) > 0',
      [a.space.id, leakedText],
    )).rowCount, 0);
    const afterCounts = await c3Counts(sql, a.space.id, a.workspace.id, a.project.id);
    assert.deepEqual(afterCounts, { liveFootnotes: 0, versionFootnotes: 0, confirmedPlanSections: 0 });
    console.log(JSON.stringify({ fixture: 'Alpha', before: beforeCounts, after: afterCounts }));
    const current = await db.wikiPlan.findMany({
      where: { spaceId: a.space.id, status: { in: ['confirmed', 'draft'] } },
      orderBy: { version: 'asc' },
      include: { docs: { include: { sections: true } } },
    });
    assert.deepEqual(current.map((plan) => [plan.version, plan.status, (plan.docs[0].sections[0].sources as { sessions: { projects: string[] } }).sessions.projects]),
      [[3, 'confirmed', [a.project.id]], [4, 'draft', []]]);
    const build = await db.wikiPlanJob.findUniqueOrThrow({ where: { id: applied.body.planJobId } });
    assert.equal(build.version, 3);
    assert.deepEqual(await db.wikiJob.count({ where: { id: build.jobId!, spaceId: a.space.id, kind: 'docs_build', state: 'queued' } }), 1);
    assert.equal(await db.activity.count({ where: { actorId: ownerId, type: 'WIKI_ISOLATION_CLEANUP', payload: { path: ['reason'], equals: 'Fixture cleanup' } } }), 1);
    assert.deepEqual(await db.wikiDoc.findUnique({
      where: { id: fromB.doc.id }, include: { sections: { include: { sentences: { include: { footnotes: true } } } } },
    }), fromB.doc);
    assert.deepEqual(await db.wikiDocSectionVersion.findMany({ where: { spaceId: b.space.id } }), keptB);
    assert.deepEqual(await db.wikiPlan.findUnique({
      where: { id: bPlan.id }, include: { docs: { include: { sections: true } } },
    }), bPlan);
    assert.equal(cli('report', '--space', a.space.id).body.spaces[0].flagged, false);
    const cleaned = await snapshot(sql, ownerId);
    const second = cli('apply', '--space', a.space.id, '--reason', 'Fixture cleanup');
    assert.equal(second.code, 1, second.stderr);
    assert.equal(second.body.applied, false);
    assert.deepEqual(await snapshot(sql, ownerId), cleaned, 'a second apply writes no rows');
  } finally {
    await db.$disconnect();
    await sql.end();
  }
});
