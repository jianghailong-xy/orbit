/**
 * Wiki space isolation for plan materials, the plan gate, and section material search (D1a,
 * contracts/wiki.contract.json `space.binding.projects`, `plan.jobs.materials`, `plan.gate.references`,
 * `docs.material.search`), against a real PostgreSQL.
 *
 * Invariant (D1a): a project belongs to a space when one of its codebases' normalized URL is the space's
 * repository (`repo_url_norm`), or one of its tasks' sessions ran in a workspace bound to the space.
 *
 * A merge receipt, a proposal and an import are held to the same boundary (`docs.follow.space`, `space.binding.unbound`,
 * `import.note.who`).
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/wiki/wiki-space-isolation.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

import { HttpException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { PushService } from '../push/push.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { RunnerWikiController } from '../runner-api/runner-wiki.controller';
import { wikiPlanProjectsText } from '../wiki-worker/wiki-plan-materials';
import { followWikiDocsAfterReceipts } from './wiki-docs-follow';
import { gatherDocMaterial, type StoredSessionCondition } from './wiki-docs-material';
import { registerWikiNote } from './wiki-import';
import { spaceProjectIds, spaceScope } from './wiki-maintenance';
import { WikiPlans } from './wiki-plan';
import { wikiPlanMaterials } from './wiki-plan-job';
import type { WikiRetrieval } from './wiki-retrieval';
import { normalizeRepoUrl, WikiService } from './wiki.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

interface Harness {
  sql: Client;
  prisma: PrismaClient;
  db: PrismaService;
  wiki: WikiService;
  plans: WikiPlans;
}

let harness: Promise<Harness> | undefined;

function boot(): Promise<Harness> {
  harness ??= (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const prisma = prismaClientFor(URL);
    const db = prisma as unknown as PrismaService;
    const hub = { publishWikiChanged: () => undefined } as unknown as RealtimeService;
    const push = { notifyWikiReviewModeTripped: async () => undefined } as unknown as PushService;
    const wiki = new WikiService(db, hub, push);
    const plans = new WikiPlans(db, hub);
    return { sql, prisma, db, wiki, plans };
  })();
  return harness;
}

after(async () => {
  if (!harness) return;
  const { prisma, sql } = await harness;
  await prisma.$disconnect().catch(() => undefined);
  await sql.end().catch(() => undefined);
});

async function served(run: () => Promise<unknown>): Promise<{ status: number; body: any }> {
  try {
    return { status: 200, body: JSON.parse(JSON.stringify(await run())) };
  } catch (error) {
    if (error instanceof HttpException) return { status: error.getStatus(), body: error.getResponse() };
    throw error;
  }
}

async function createOwner(h: Harness): Promise<string> {
  const id = randomUUID();
  await h.sql.query(`INSERT INTO "user"("id","email","name","password_hash") VALUES ($1,$2,'isolation-spec','x')`, [
    id,
    `wiki-isolation-${id}@wiki.invalid`,
  ]);
  return id;
}

async function createRunner(h: Harness, ownerId: string): Promise<string> {
  const id = randomUUID();
  await h.sql.query(`INSERT INTO "runner"("id","name","owner_id","token_hash") VALUES ($1,'spec',$2,$3)`, [
    id,
    ownerId,
    createHash('sha256').update(`runner-${id}`).digest('hex'),
  ]);
  return id;
}

async function createWorkspace(h: Harness, ownerId: string, runnerId: string, name: string, repoUrl: string | null): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "workspace"("id","name","owner_id","runner_id","repo_url") VALUES ($1,$2,$3,$4,$5)`,
    [id, name, ownerId, runnerId, repoUrl],
  );
  return id;
}

async function createSpace(
  h: Harness,
  ownerId: string,
  title: string,
  repoUrl: string,
  workspaceId: string,
): Promise<{ spaceId: string; wikiJobId: string; repoUrlNorm: string }> {
  const spaceId = randomUUID();
  const repoUrlNorm = normalizeRepoUrl(repoUrl);
  assert.ok(repoUrlNorm, `repoUrl ${repoUrl} must normalize`);
  await h.sql.query(
    `INSERT INTO "wiki_space"("id","owner_id","slug","title","repo_url_norm","settings")
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      spaceId,
      ownerId,
      `iso-${spaceId.slice(0, 8)}`,
      title,
      repoUrlNorm,
      JSON.stringify({ maintenance: { enabled: false, workspaceId } }),
    ],
  );
  await h.sql.query(
    `INSERT INTO "wiki_space_workspace"("id","space_id","owner_id","workspace_id") VALUES ($1,$2,$3,$4)`,
    [randomUUID(), spaceId, ownerId, workspaceId],
  );
  const wikiJobId = randomUUID();
  await h.sql.query(
    `INSERT INTO "wiki_job"("id","owner_id","space_id","kind","input","priority","state")
     VALUES ($1,$2,$3,'plan_draft','{}',1,'queued')`,
    [wikiJobId, ownerId, spaceId],
  );
  return { spaceId, wikiJobId, repoUrlNorm };
}

async function createProject(
  h: Harness,
  ownerId: string,
  title: string,
  opts: { coordinatorSessionId?: string | null; canonicalRepoUrl?: string | null } = {},
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "project"("id","title","owner_id","coordinator_session_id","updated_at") VALUES ($1,$2,$3,$4,now())`,
    [id, title, ownerId, opts.coordinatorSessionId ?? null],
  );
  if (opts.canonicalRepoUrl) {
    await h.sql.query(
      `INSERT INTO "project_codebase"("id","project_id","owner_id","canonical_repo_url","upstream_ref","integration_ref","ref_authority","updated_at")
       VALUES ($1,$2,$3,$4,'refs/heads/main','refs/heads/main','REMOTE',now())`,
      [randomUUID(), id, ownerId, opts.canonicalRepoUrl],
    );
  }
  return id;
}

async function createTask(
  h: Harness,
  ownerId: string,
  projectId: string,
  title: string,
  assigneeId: string | null = null,
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "task"("id","title","owner_id","creator_type","creator_id","status","assignee_id","project_id","completion_criterion","updated_at")
     VALUES ($1,$2,$3,'USER',$3,'OPEN'::task_status,$4,$5,'OWNER_CONFIRMED',now())`,
    [id, title, ownerId, assigneeId, projectId],
  );
  return id;
}

async function createSession(
  h: Harness,
  ownerId: string,
  workspaceId: string,
  runnerId: string,
  taskId: string | null,
  title: string,
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "session"("id","title","prompt","owner_id","creator_id","workspace_id","assigned_runner_id","task_id","turn_state","dispatch_origin","updated_at")
     VALUES ($1,$2,'p',$3,$3,$4,$5,$6,'IN_FLIGHT','USER',now())`,
    [id, title, ownerId, workspaceId, runnerId, taskId],
  );
  return id;
}

async function addOwnerTurn(h: Harness, sessionId: string, content: string): Promise<string> {
  const id = randomUUID();
  const seq = (await h.sql.query<{ n: number }>(`SELECT COALESCE(MAX("seq"), 0)::int + 1 AS n FROM "conversation_turn" WHERE "session_id" = $1`, [sessionId])).rows[0].n;
  await h.sql.query(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","content","status","kind","send_intent","created_at")
     VALUES ($1,$2,$3,$4,$5,'ANSWERED','message','NEXT_TURN','2026-09-20T10:00:00Z')`,
    [id, sessionId, seq, randomUUID(), content],
  );
  return id;
}

async function addTaskComment(h: Harness, taskId: string, authorId: string, body: string): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "task_comment"("id","task_id","author_type","author_id","body","created_at")
     VALUES ($1,$2,'AGENT'::creator_type,$3,$4,'2026-09-21T10:00:00Z')`,
    [id, taskId, authorId, body],
  );
  return id;
}

function planNamingProjects(projects: string[]): Record<string, unknown> {
  return {
    categories: [{ key: 'core', title: 'Core', question: 'How core works.', forAgents: false }],
    docs: [
      {
        category: 'core',
        slug: 'overview',
        title: 'Overview',
        question: 'What is in this space?',
        audience: ['Developers'],
        scopeIn: ['Core components'],
        scopeOut: [],
        length: { min: 400, max: 2000 },
        sections: [
          {
            title: 'Decisions',
            kind: 'decisions',
            covers: 'Project decisions.',
            length: 400,
            sources: {
              sessions: {
                projects,
                since: '2026-09-01',
                until: '2026-09-30',
                keywords: ['isolation-signal'],
                evidence: 'owner words',
              },
            },
          },
        ],
      },
    ],
  };
}

function searchCondition(projects: string[], keyword: string): StoredSessionCondition {
  return {
    projects,
    since: '2026-09-01',
    until: '2026-09-30',
    keywords: [keyword],
    anchorPaths: [],
    entryKinds: [],
    topics: [],
    evidence: 'owner decisions',
  };
}

test('two spaces on two repositories isolate plan materials, the plan gate, and searchRecords per space', { skip }, async () => {
  const h = await boot();
  const ownerId = await createOwner(h);
  const runnerId = await createRunner(h, ownerId);
  const tag = randomUUID().slice(0, 8);
  const repoA = `https://github.com/org/alpha-${tag}`;
  const repoB = `https://github.com/org/beta-${tag}`;
  const wsA = await createWorkspace(h, ownerId, runnerId, 'ws-alpha', repoA);
  const wsB = await createWorkspace(h, ownerId, runnerId, 'ws-beta', repoB);
  const spaceA = await createSpace(h, ownerId, 'Alpha Wiki', repoA, wsA);
  const spaceB = await createSpace(h, ownerId, 'Beta Wiki', repoB, wsB);

  const keyword = `isolation-signal-${tag}`;
  const titleA = `Alpha Secret Project ${tag}`;
  const titleB = `Beta Secret Project ${tag}`;

  const projA = await createProject(h, ownerId, titleA, { canonicalRepoUrl: repoA });
  const taskA = await createTask(h, ownerId, projA, 'Alpha task', wsA);
  const sessA = await createSession(h, ownerId, wsA, runnerId, taskA, 'Task: Alpha task');
  const turnA = await addOwnerTurn(h, sessA, `Alpha owner decision about ${keyword}.`);
  const commentA = await addTaskComment(h, taskA, ownerId, `Alpha delivery note for ${keyword}.`);

  const projB = await createProject(h, ownerId, titleB, { canonicalRepoUrl: repoB });
  const taskB = await createTask(h, ownerId, projB, 'Beta task', wsB);
  const sessB = await createSession(h, ownerId, wsB, runnerId, taskB, 'Task: Beta task');
  const turnB = await addOwnerTurn(h, sessB, `Beta owner decision about ${keyword}.`);
  const commentB = await addTaskComment(h, taskB, ownerId, `Beta delivery note for ${keyword}.`);

  // 1. Plan materials: each space sees only its own project, and the formatted heading names the space's projects.
  const matA = await wikiPlanMaterials(h.db, ownerId, spaceA.spaceId);
  assert.deepEqual(matA.projects.map((p) => p.id), [projA], 'space A materials list only project A');
  assert.equal(matA.projects.filter((p) => p.id === projB).length, 0, 'space A materials list zero projects of B');
  const matAText = wikiPlanProjectsText(matA);
  assert.ok(matAText.includes("this space's projects"), matAText);
  assert.ok(matAText.includes(titleA));
  assert.ok(!matAText.includes(titleB), 'space A materials text must not mention project B');

  const matB = await wikiPlanMaterials(h.db, ownerId, spaceB.spaceId);
  assert.deepEqual(matB.projects.map((p) => p.id), [projB], 'space B materials list only project B');
  assert.equal(matB.projects.filter((p) => p.id === projA).length, 0, 'space B materials list zero projects of A');

  // 2. Plan gate: accepts own project by title and by id; refuses foreign project by id and by title without leaking foreign titles.
  const draftIn = (space: { spaceId: string; wikiJobId: string }, projects: string[]) =>
    served(() => h.plans.submitServerDraft(
      { ownerId, spaceId: space.spaceId, wikiJobId: space.wikiJobId },
      {
        idempotencyKey: `iso-${randomUUID()}`,
        baseVersion: null,
        target: { min: 1, max: 5 },
        repoCheck: { sha: 'a'.repeat(40), checked: 0, missing: [] },
        model: 'spec-model',
        plan: planNamingProjects(projects),
      },
    ));

  const refuseById = await draftIn(spaceA, [projB]);
  assert.equal(refuseById.status, 422, JSON.stringify(refuseById.body));
  assert.equal(refuseById.body.code, 'WIKI_PLAN_GATE');
  assert.equal(refuseById.body.errors[0].check, 'references');
  assert.match(refuseById.body.errors[0].message, /^no project of this space/u);
  assert.ok(!JSON.stringify(refuseById.body).includes(titleB), 'refusal by foreign id must not leak foreign project title');

  const refuseByTitle = await draftIn(spaceA, [titleB]);
  assert.equal(refuseByTitle.status, 422, JSON.stringify(refuseByTitle.body));
  assert.equal(refuseByTitle.body.code, 'WIKI_PLAN_GATE');
  assert.equal(refuseByTitle.body.errors[0].check, 'references');
  assert.match(refuseByTitle.body.errors[0].message, /^no project of this space/u);

  const refuseAInBById = await draftIn(spaceB, [projA]);
  assert.equal(refuseAInBById.status, 422);
  assert.match(refuseAInBById.body.errors[0].message, /^no project of this space/u);
  assert.ok(!JSON.stringify(refuseAInBById.body).includes(titleA));

  const refuseAInBByTitle = await draftIn(spaceB, [titleA]);
  assert.equal(refuseAInBByTitle.status, 422);
  assert.match(refuseAInBByTitle.body.errors[0].message, /^no project of this space/u);

  const acceptA = await draftIn(spaceA, [titleA]);
  assert.equal(acceptA.status, 200, JSON.stringify(acceptA.body));
  assert.deepEqual(acceptA.body.docs[0].sections[0].sources.sessions.projects.map((p: { id: string }) => p.id), [projA]);

  const acceptB = await draftIn(spaceB, [projB]);
  assert.equal(acceptB.status, 200, JSON.stringify(acceptB.body));
  assert.deepEqual(acceptB.body.docs[0].sections[0].sources.sessions.projects.map((p: { id: string }) => p.id), [projB]);

  // 3. searchRecords (via gatherDocMaterial): foreign projects in a stored condition yield zero turns and zero comments.
  const ownA = await gatherDocMaterial(h.db, h.wiki, {
    ownerId, spaceId: spaceA.spaceId, condition: searchCondition([projA], keyword), literals: [],
  });
  assert.deepEqual(ownA.records.map((r) => [r.kind, r.ref]).sort(), [['task_comment', commentA], ['turn', turnA]]);

  const foreignBInA = await gatherDocMaterial(h.db, h.wiki, {
    ownerId, spaceId: spaceA.spaceId, condition: searchCondition([projB], keyword), literals: [],
  });
  assert.deepEqual(foreignBInA.records, [], 'searchRecords for A must return zero turns and zero comments of B');

  const mixedInA = await gatherDocMaterial(h.db, h.wiki, {
    ownerId, spaceId: spaceA.spaceId, condition: searchCondition([projA, projB], keyword), literals: [],
  });
  assert.deepEqual(mixedInA.records.map((r) => [r.kind, r.ref]).sort(), [['task_comment', commentA], ['turn', turnA]]);

  const foreignAInB = await gatherDocMaterial(h.db, h.wiki, {
    ownerId, spaceId: spaceB.spaceId, condition: searchCondition([projA], keyword), literals: [],
  });
  assert.deepEqual(foreignAInB.records, [], 'searchRecords for B must return zero turns and zero comments of A');

  const ownB = await gatherDocMaterial(h.db, h.wiki, {
    ownerId, spaceId: spaceB.spaceId, condition: searchCondition([projB], keyword), literals: [],
  });
  assert.deepEqual(ownB.records.map((r) => [r.kind, r.ref]).sort(), [['task_comment', commentB], ['turn', turnB]]);
});

test('D1a accepts codebase-only and task-session-only projects, excludes assigned-only (while spaceScope keeps assigned-only), and disambiguates shared titles per space', { skip }, async () => {
  const h = await boot();
  const ownerId = await createOwner(h);
  const runnerId = await createRunner(h, ownerId);
  const tag = randomUUID().slice(0, 8);
  const repoA = `https://github.com/org/only-a-${tag}`;
  const repoB = `https://github.com/org/only-b-${tag}`;
  const wsA = await createWorkspace(h, ownerId, runnerId, 'ws-a', repoA);
  const wsB = await createWorkspace(h, ownerId, runnerId, 'ws-b', repoB);
  const spaceA = await createSpace(h, ownerId, 'Space A', repoA, wsA);
  const spaceB = await createSpace(h, ownerId, 'Space B', repoB, wsB);

  const keyword = `d1a-check-${tag}`;

  // 1. Project qualifying ONLY by codebase URL (no tasks, no sessions in wsA; coordinator session holds owner words).
  const coordCodebaseOnly = await createSession(h, ownerId, wsA, runnerId, null, 'Coordinator');
  const projCodebaseOnly = await createProject(h, ownerId, `Codebase Only ${tag}`, {
    coordinatorSessionId: coordCodebaseOnly,
    canonicalRepoUrl: repoA,
  });
  const turnCodebaseOnly = await addOwnerTurn(h, coordCodebaseOnly, `Codebase-only decision on ${keyword}.`);

  // 2. Project qualifying ONLY by a task session in a bound workspace (no project_codebase row at all).
  const projSessionOnly = await createProject(h, ownerId, `Session Only ${tag}`);
  const taskSessionOnly = await createTask(h, ownerId, projSessionOnly, 'Ran in wsA');
  const sessSessionOnly = await createSession(h, ownerId, wsA, runnerId, taskSessionOnly, 'Task: Ran in wsA');
  const turnSessionOnly = await addOwnerTurn(h, sessSessionOnly, `Session-only decision on ${keyword}.`);

  // 3. Project with a task merely assigned to wsA (no codebase, no task session): excluded by D1a, kept by spaceScope().
  const projAssignedOnly = await createProject(h, ownerId, `Assigned Only ${tag}`);
  const taskAssignedOnly = await createTask(h, ownerId, projAssignedOnly, 'Never ran yet', wsA);
  await addTaskComment(h, taskAssignedOnly, ownerId, `Assigned-only comment on ${keyword}.`);

  // 4. Same title in both spaces: resolves unambiguously inside space A without seeing space B's project.
  const sharedTitle = `Shared Title ${tag}`;
  const projSharedA = await createProject(h, ownerId, sharedTitle, { canonicalRepoUrl: repoA });
  const projSharedB = await createProject(h, ownerId, sharedTitle, { canonicalRepoUrl: repoB });

  // Verify spaceProjectIds (D1a) vs spaceScope().projectIds.
  const d1aA = await spaceProjectIds(h.db, ownerId, spaceA.spaceId);
  assert.deepEqual(d1aA, [projCodebaseOnly, projSessionOnly, projSharedA].sort());
  const scopeA = await spaceScope(h.db, ownerId, spaceA.spaceId);
  assert.deepEqual(scopeA.projectIds, [projCodebaseOnly, projSessionOnly, projAssignedOnly, projSharedA].sort(),
    'spaceScope keeps assigned-only project unchanged');

  const d1aB = await spaceProjectIds(h.db, ownerId, spaceB.spaceId);
  assert.deepEqual(d1aB, [projSharedB]);

  // Materials for space A include codebase-only and session-only, exclude assigned-only and space B's project.
  const matA = await wikiPlanMaterials(h.db, ownerId, spaceA.spaceId);
  assert.deepEqual(matA.projects.map((p) => p.id).sort(), [projCodebaseOnly, projSessionOnly, projSharedA].sort());

  // Gate accepts codebase-only, session-only, and shared-title (resolved to A's project), and refuses assigned-only.
  const draftA = (projects: string[]) =>
    served(() => h.plans.submitServerDraft(
      { ownerId, spaceId: spaceA.spaceId, wikiJobId: spaceA.wikiJobId },
      {
        idempotencyKey: `d1a-${randomUUID()}`,
        baseVersion: null,
        target: { min: 1, max: 5 },
        repoCheck: { sha: 'a'.repeat(40), checked: 0, missing: [] },
        model: 'spec-model',
        plan: planNamingProjects(projects),
      },
    ));

  const refusedAssigned = await draftA([projAssignedOnly]);
  assert.equal(refusedAssigned.status, 422);
  assert.match(refusedAssigned.body.errors[0].message, /^no project of this space/u);

  const acceptedAllThree = await draftA([`Codebase Only ${tag}`, `Session Only ${tag}`, sharedTitle]);
  assert.equal(acceptedAllThree.status, 200, JSON.stringify(acceptedAllThree.body));
  assert.deepEqual(
    acceptedAllThree.body.docs[0].sections[0].sources.sessions.projects.map((p: { id: string }) => p.id),
    [projCodebaseOnly, projSessionOnly, projSharedA],
  );

  // searchRecords reads codebase-only and session-only records, and drops assigned-only.
  const gathered = await gatherDocMaterial(h.db, h.wiki, {
    ownerId,
    spaceId: spaceA.spaceId,
    condition: searchCondition([projCodebaseOnly, projSessionOnly, projAssignedOnly], keyword),
    literals: [],
  });
  assert.deepEqual(
    gathered.records.map((r) => [r.kind, r.ref]).sort(),
    [['turn', turnCodebaseOnly], ['turn', turnSessionOnly]].sort(),
  );
});

test('a two-repository project\'s merge receipt is followed only in the space of the repository its commits are in', { skip }, async () => {
  const h = await boot();
  const ownerId = await createOwner(h);
  const runnerId = await createRunner(h, ownerId);
  const tag = randomUUID().slice(0, 8);
  const repoA = `https://github.com/org/follow-a-${tag}`;
  const repoB = `https://github.com/org/follow-b-${tag}`;
  const wsA = await createWorkspace(h, ownerId, runnerId, 'ws-a', repoA);
  const wsB = await createWorkspace(h, ownerId, runnerId, 'ws-b', repoB);
  const spaceA = await createSpace(h, ownerId, 'Space A', repoA, wsA);
  const spaceB = await createSpace(h, ownerId, 'Space B', repoB, wsB);
  for (const space of [spaceA, spaceB]) {
    await h.prisma.wikiPlan.create({
      data: {
        spaceId: space.spaceId, ownerId, version: 1, status: 'confirmed', origin: 'owner', authorUserId: ownerId,
        confirmedByUserId: ownerId, confirmedAt: new Date(), categories: [], docsMin: 1, docsMax: 1, gate: {},
      },
    });
  }
  const projectId = await createProject(h, ownerId, `Two repositories ${tag}`, { canonicalRepoUrl: repoA });
  await h.prisma.projectCodebase.create({
    data: {
      ownerId, projectId, slot: 'second', canonicalRepoUrl: repoB, upstreamRef: 'refs/heads/main',
      integrationRef: 'refs/heads/main', refAuthority: 'REMOTE',
    },
  });
  const taskId = await createTask(h, ownerId, projectId, 'A change of A', wsA);
  const sessionId = await createSession(h, ownerId, wsA, runnerId, taskId, 'Task: A change of A');
  const receipt = await h.prisma.sessionMergeReceipt.create({
    data: {
      ownerId, sessionId, taskId, projectId, result: 'MERGED', sourceBranch: 'orbit/a-change', sourceSha: 'a'.repeat(40),
      targetBranch: 'main', targetShaBefore: 'b'.repeat(40), targetShaAfter: 'c'.repeat(40), recordedBy: 'RUNNER',
      idempotencyKey: `iso-${tag}`,
    },
    select: { id: true },
  });

  await followWikiDocsAfterReceipts(h.db, [receipt.id]);

  const followJobs = (spaceId: string) => h.prisma.wikiJob.count({ where: { spaceId, kind: 'docs_follow' } });
  assert.deepEqual([await followJobs(spaceA.spaceId), await followJobs(spaceB.spaceId)], [1, 0]);
});

test('a session in a workspace bound to no space is refused WIKI_SPACE_UNBOUND whatever spaceId it names; a headless call reaches the one it names', { skip }, async () => {
  const h = await boot();
  const ownerId = await createOwner(h);
  const runnerId = await createRunner(h, ownerId);
  const tag = randomUUID().slice(0, 8);
  const repoA = `https://github.com/org/propose-a-${tag}`;
  const repoB = `https://github.com/org/propose-b-${tag}`;
  const wsA = await createWorkspace(h, ownerId, runnerId, 'ws-a', repoA);
  const wsB = await createWorkspace(h, ownerId, runnerId, 'ws-b', repoB);
  const spaceA = await createSpace(h, ownerId, 'Space A', repoA, wsA);
  const spaceB = await createSpace(h, ownerId, 'Space B', repoB, wsB);
  const unbound = await createWorkspace(h, ownerId, runnerId, 'ws-none', null);
  const sessionId = await createSession(h, ownerId, unbound, runnerId, null, 'Unbound');

  for (const named of [spaceA.spaceId, spaceB.spaceId, null]) {
    const refused = await served(() => h.wiki.resolveSpaceForCall(ownerId, sessionId, named));
    assert.deepEqual([refused.status, refused.body.code], [409, 'WIKI_SPACE_UNBOUND'], `naming ${named}`);
  }
  const inA = await createSession(h, ownerId, wsA, runnerId, null, 'In A');
  assert.equal(await h.wiki.resolveSpaceForCall(ownerId, inA, spaceB.spaceId), spaceA.spaceId, 'a bound session stays in its own');
  assert.equal(await h.wiki.resolveSpaceForCall(ownerId, null, spaceB.spaceId), spaceB.spaceId, 'a headless call');
});

test('an import by a session reaches only the space its workspace is bound to, on every import route; a later session there collects the job', { skip }, async () => {
  const h = await boot();
  const ownerId = await createOwner(h);
  const runnerId = await createRunner(h, ownerId);
  const tag = randomUUID().slice(0, 8);
  const repoA = `https://github.com/org/import-a-${tag}`;
  const repoB = `https://github.com/org/import-b-${tag}`;
  const wsA = await createWorkspace(h, ownerId, runnerId, 'ws-a', repoA);
  const wsB = await createWorkspace(h, ownerId, runnerId, 'ws-b', repoB);
  const spaceA = await createSpace(h, ownerId, 'Space A', repoA, wsA);
  const spaceB = await createSpace(h, ownerId, 'Space B', repoB, wsB);
  const unbound = await createWorkspace(h, ownerId, runnerId, 'ws-none', null);
  const inA = await createSession(h, ownerId, wsA, runnerId, null, 'In A');
  const loose = await createSession(h, ownerId, unbound, runnerId, null, 'Unbound');
  const inB = await createSession(h, ownerId, wsB, runnerId, null, 'In B');
  const laterInB = await createSession(h, ownerId, wsB, runnerId, null, 'Later in B');

  const door = new RunnerWikiController(h.db, h.wiki, undefined as unknown as WikiRetrieval);
  const runner = { id: runnerId, ownerId } as Parameters<RunnerWikiController['registerNote']>[0];
  const register = (sessionId: string | undefined, spaceId: string, text: string) =>
    served(() => door.registerNote(runner, sessionId, spaceId, { path: 'memory/a.md', text, readBy: 'server' }));
  const jobBody = (noteId: string, id: string = randomUUID()) => ({ id, maxOps: 5, notes: [{ noteId, file: 'memory/a.md', date: '2026-10-19' }] });

  // B's own session imports into B, and leaves a job there.
  const own = await register(inB, spaceB.spaceId, `B's own note ${tag}`);
  assert.equal(own.status, 200, JSON.stringify(own.body));
  const jobId = randomUUID();
  const made = await served(() => door.createImportJob(runner, inB, spaceB.spaceId, jobBody(own.body.id, jobId)));
  assert.equal(made.status, 200, JSON.stringify(made.body));

  const inSpaceB = async () => ({
    notes: await h.prisma.wikiNote.count({ where: { spaceId: spaceB.spaceId } }),
    importJobs: await h.prisma.wikiJob.count({ where: { spaceId: spaceB.spaceId, kind: 'import' } }),
  });
  const before = await inSpaceB();

  // A session of A's workspace, or of one in no wiki, naming B: refused on every route, and B is as it was.
  const answers: Record<string, unknown> = {};
  for (const [who, sessionId] of [['bound to A', inA], ['bound to none', loose]] as const) {
    const calls = {
      'POST notes': await register(sessionId, spaceB.spaceId, `a note from a session ${who} ${tag}`),
      'POST import-jobs': await served(() => door.createImportJob(runner, sessionId, spaceB.spaceId, jobBody(own.body.id))),
      'GET import-jobs/:jobId': await served(() => door.readImportJob(runner, sessionId, spaceB.spaceId, jobId)),
      'GET import': await served(() => door.importExecutor(runner, sessionId, spaceB.spaceId)),
    };
    for (const [route, answer] of Object.entries(calls)) answers[`${who}: ${route}`] = [answer.status, answer.body.code];
  }
  assert.deepEqual(
    { written: await inSpaceB(), answers },
    {
      written: before,
      answers: Object.fromEntries(
        [['bound to A', 'WIKI_SPACE_MISMATCH'], ['bound to none', 'WIKI_SPACE_UNBOUND']].flatMap(([who, code]) =>
          ['POST notes', 'POST import-jobs', 'GET import-jobs/:jobId', 'GET import'].map((route) => [`${who}: ${route}`, [409, code]])),
      ),
    },
  );

  // A later session of the same space collects the job, and a session of A imports into A.
  const collected = await served(() => door.readImportJob(runner, laterInB, spaceB.spaceId, jobId));
  assert.deepEqual([collected.status, collected.body.id], [200, jobId], JSON.stringify(collected.body));
  const intoA = await register(inA, spaceA.spaceId, `A's own note ${tag}`);
  assert.deepEqual([intoA.status, intoA.body.spaceId], [200, spaceA.spaceId], JSON.stringify(intoA.body));

  // A call with no session: the import routes ask for one, as before; what takes a headless call still reaches the space it names.
  const headless = await register(undefined, spaceB.spaceId, `a headless note ${tag}`);
  assert.equal(headless.status, 400, JSON.stringify(headless.body));
  assert.equal(await h.wiki.resolveSpaceForCall(ownerId, null, spaceB.spaceId), spaceB.spaceId);
  const byTheServer = await registerWikiNote(h.db, h.wiki, ownerId, spaceB.spaceId, { path: 'memory/h.md', text: `a note with no session ${tag}` });
  assert.equal(byTheServer.spaceId, spaceB.spaceId);
});
