/**
 * A project whose folder is not a git repository: Orbit lands nothing for it, and every reader says so.
 *
 * Seen on 2026-12-30: a customer keeps several repositories in one plain folder, and 35 of their
 * projects were bound to the one repository the workspace's old Repository URL named. No line of
 * theirs ever started, yet each showed git settings, and each task was told to push to that
 * repository's branch.
 *
 *  (1) such a binding is read as none by the settings, the list, the landing branches and a task's
 *      brief, until a line really starts through it;
 *  (2) its settings cannot be written;
 *  (3) a merge an agent recorded there neither proves a landing nor withholds one, whatever branch
 *      it names, while the same record from a git folder still counts;
 *  (4) a landing policy its coordinator suggested is not sealed by a start whose card never showed it,
 *      and the coordinator is told what holds there.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/project-folder-not-git.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { HttpException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { buildTaskExecutionPrompt, TASK_DELIVERY_SELECT, taskRunDelivery } from '../tasks/task-execution-prompt';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { ProjectAcceptanceService } from './project-acceptance.service';
import {
  LEGACY_LANDING_BRANCHES, PROJECT_FOLDER_SELECT, projectFolderNotGit, readCriterionLanding, readLandingBranches,
} from './project-criterion-landing';
import {
  configureProjectIntegration, projectIntegrationView, readProjectCodebase, readProjectIntegrationLines,
  readProjectIntegrationView,
} from './project-integration-line';
import { ProjectsService } from './projects.service';

const URL = process.env.COORDINATOR_PG_URL;
const sha = (nibble: string) => nibble.repeat(40);

test('a project whose folder is not a git repository lands nothing, and every reader says so', {
  skip: !URL, timeout: 300_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL! });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(URL!);
  t.after(async () => { await prisma.$disconnect(); await sql.end(); });
  const db = prisma as unknown as PrismaService;
  const quiet = new Proxy({}, { get: () => () => undefined });
  const sessions = new SessionsService(db, quiet as QueueService, quiet as RealtimeService);
  const acceptance = new ProjectAcceptanceService(db, sessions);
  const projects = new ProjectsService(db, acceptance, sessions);

  const ownerId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `folder-${ownerId}@folder.invalid`, name: 'owner', passwordHash: 'x' },
  });
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId, ownerId, name: 'folder', tokenHash: runnerId, status: 'ONLINE', capabilities: [],
      capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
    },
  });

  /** A coordinated project bound to the repository its workspace's URL names, with one finished task. */
  async function world(label: string, folder: { workDirIsGit: boolean | null; source?: 'GITHUB' }) {
    const [workspaceId, sessionId, projectId] = [randomUUID(), randomUUID(), randomUUID()];
    const repo = `git.invalid/acme/${label}`;
    await prisma.workspace.create({
      data: { id: workspaceId, ownerId, runnerId, name: label, enabled: true, repoUrl: `https://${repo}.git`, githubRepoId: folder.source ? 1n : null, ...folder },
    });
    const session = {
      ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, provider: 'claude', title: label, prompt: label,
      dispatchOrigin: 'USER' as const, startedAt: new Date(), runtimeSessionId: randomUUID(),
    };
    await prisma.session.create({ data: { ...session, id: sessionId } });
    await prisma.conversationTurn.create({
      data: { sessionId, seq: 1, clientTurnId: SessionsService.initialTurnClientId(sessionId), kind: 'message', content: label, status: 'ANSWERED' },
    });
    await prisma.project.create({
      data: { id: projectId, ownerId, title: label, coordinatorWorkspaceId: workspaceId, coordinatorSessionId: sessionId },
    });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    await projects.update(ownerId, projectId, {
      acceptanceCriteriaItems: [{ text: 'It works', verificationMethod: 'Read it' }],
    } as never);
    const criterion = await prisma.projectAcceptanceCriterionDefinition.findFirstOrThrow({ where: { projectId } });
    await prisma.projectCodebase.create({
      data: {
        ownerId, projectId, canonicalRepoUrl: repo, upstreamRef: 'refs/heads/release', integrationRef: 'refs/heads/release',
        integrationRefSource: 'EXPLICIT', deliveryMode: 'AGENT_PUSH', refAuthority: 'REMOTE', remoteName: 'origin',
      },
    });
    const task = await prisma.task.create({
      data: {
        ownerId, projectId, title: 'work', creatorType: 'USER', creatorId: ownerId, assigneeId: workspaceId,
        completionCriterion: 'OWNER_CONFIRMED', criterionDefinitionId: criterion.id, criterionRevision: criterion.revision,
      },
    });
    const work = await prisma.session.create({
      data: { ...session, taskId: task.id, startsTaskWork: true, isolationStatus: 'shared', finishedAt: new Date() },
    });
    return { projectId, workspaceId, sessionId, taskId: task.id, workId: work.id };
  }

  const view = async (projectId: string) => readProjectIntegrationView(
    db, projectId, projectIntegrationView(await readProjectCodebase(db, projectId), 600, { id: projectId, title: 'x' }),
  );
  /** The brief of a task of the project run from a checkout of its repository, so that only the binding decides. */
  const brief = async (projectId: string) => {
    const task = {
      id: randomUUID(), title: 'work', assigneeId: null, pinnedRevision: null,
      project: await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: TASK_DELIVERY_SELECT }),
    };
    return buildTaskExecutionPrompt(task, await taskRunDelivery(db, task));
  };
  const notGit = async (projectId: string) =>
    projectFolderNotGit(await prisma.project.findUnique({ where: { id: projectId }, select: PROJECT_FOLDER_SELECT }));

  await t.test('(1) a binding nothing landed through is read as none', async () => {
    const { projectId } = await world('parent', { workDirIsGit: false });
    const shown = await view(projectId);
    assert.deepEqual(
      [shown.folderNotGit, shown.line, shown.repository, shown.deliveryMode, shown.lastMainBranch],
      [true, null, null, 'PLATFORM', null],
    );
    assert.equal(await notGit(projectId), true);
    assert.equal((await readProjectIntegrationLines(db, [projectId])).size, 0);
    assert.deepEqual(await readLandingBranches(db, projectId), LEGACY_LANDING_BRANCHES);
    assert.doesNotMatch(await brief(projectId), /delivers by pushing/);

    // Work done in a real checkout started its line: the binding counts from then on.
    await prisma.projectCodebase.updateMany({ where: { projectId }, data: { integrationStartedAt: new Date() } });
    const started = await view(projectId);
    assert.deepEqual([started.folderNotGit, started.line, started.repository], [false, 'MAIN', 'acme/parent']);
    assert.equal(await notGit(projectId), false);
    assert.match(await brief(projectId), /This project delivers by pushing to release\./);
  });

  await t.test('(1b) a git folder, one not looked at yet and a clone keep their settings', async () => {
    for (const [label, folder] of [
      ['checkout', { workDirIsGit: true }], ['unprobed', { workDirIsGit: null }],
      ['clone', { workDirIsGit: false, source: 'GITHUB' }],
    ] as const) {
      const { projectId } = await world(label, folder);
      const shown = await view(projectId);
      assert.deepEqual([shown.folderNotGit, shown.line, shown.deliveryMode], [false, 'MAIN', 'AGENT_PUSH'], label);
      assert.equal(await notGit(projectId), false, label);
      assert.match(await brief(projectId), /delivers by pushing/, label);
    }
  });

  await t.test('(2) its git settings cannot be written', async () => {
    const { projectId } = await world('refused', { workDirIsGit: false });
    await assert.rejects(
      prisma.$transaction((tx) => configureProjectIntegration(tx, { ownerId, projectId, settings: { deliveryMode: 'PLATFORM' } })),
      (error: HttpException) => {
        assert.equal((error.getResponse() as { code: string }).code, 'INTEGRATION_REPOSITORY_UNKNOWN');
        assert.match(error.message, /not a git repository/);
        return true;
      },
    );
  });

  await t.test('(3) a merge recorded from such a folder is a note', async () => {
    for (const [label, workDirIsGit, landing] of [['notes', false, 'LANDED'], ['counts', true, 'UNKNOWN']] as const) {
      const { projectId, taskId, workId } = await world(label, { workDirIsGit });
      await prisma.sessionMergeReceipt.create({
        data: {
          ownerId, sessionId: workId, taskId, projectId, result: 'MERGED', sourceBranch: 'feature', sourceSha: sha('a'),
          targetBranch: 'somewhere-else', targetShaAfter: sha('b'), recordedBy: 'AGENT', idempotencyKey: randomUUID(),
        },
      });
      assert.equal((await readCriterionLanding(db, ownerId, projectId))[0]!.landing, 'UNKNOWN', 'nothing is delivered before DONE');
      await sql.query('BEGIN');
      await sql.query(`SET LOCAL session_replication_role = replica`);
      await sql.query(`UPDATE "task" SET "status" = 'DONE' WHERE "id" = $1::uuid`, [taskId]);
      await sql.query('COMMIT');
      assert.equal((await readCriterionLanding(db, ownerId, projectId))[0]!.landing, landing, label);
    }
  });

  await t.test('(4) a start seals no policy the owner was not shown', async () => {
    for (const [label, workDirIsGit] of [['unsealed', false], ['sealed', true]] as const) {
      const { projectId, sessionId } = await world(label, { workDirIsGit });
      const { currentVersion } = await acceptance.standardSetConfirmation(ownerId, projectId);
      const item = await prisma.projectOpenItem.create({
        data: {
          ownerId, projectId, kind: 'START_REQUEST', state: 'OPEN', assignee: 'OWNER', assigneeReason: 'DEFAULT',
          title: 'Start', dedupeKey: randomUUID(), waitingSince: new Date(), assignedAt: new Date(),
          payload: {
            settings: {
              line: 'MAIN', maxConcurrentTasks: 2, mergeCheckCommand: null,
              landingPolicy: { policyText: 'Run the tests', authority: 'AUTOMATIC' },
            },
            why: 'ready', criteriaDigest: currentVersion.digest,
          },
        } as never,
      });
      await acceptance.startProject(ownerId, projectId, {
        criteriaDigest: currentVersion.digest, automatic: true, maxConcurrentTasks: 2, mergeCheckCommand: null, requestId: item.id,
      } as never);
      const { startedWith } = await prisma.projectStandardSetConfirmation.findFirstOrThrow({ where: { projectId } });
      const record = startedWith as { settings: { folderNotGit?: true; line?: string }; differsFromRequest: string[] };
      assert.equal(record.settings.folderNotGit, workDirIsGit ? undefined : true, label);
      if (!workDirIsGit) assert.deepEqual([record.settings.line, record.differsFromRequest], [undefined, []]);
      assert.equal(await prisma.projectLandingPolicy.count({ where: { projectId } }), workDirIsGit ? 1 : 0, label);
      const told = await prisma.conversationTurn.findFirstOrThrow({ where: { sessionId, content: { contains: 'project started' } } });
      assert.equal(/Orbit merges nothing/.test(told.content ?? ''), !workDirIsGit, label);
      assert.equal(/tasks land directly/.test(told.content ?? ''), workDirIsGit, label);
    }
  });

});
