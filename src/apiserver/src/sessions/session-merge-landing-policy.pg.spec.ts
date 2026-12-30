/**
 * Agent-requested `session_merge` into `upstreamRef` on sealed `PLATFORM` projects is refused with
 * `MERGE_REFUSED_LANDING_POLICY` (naming `landing_submit_candidate`) for both coordinator sessions
 * (`taskId: null`) and task sessions, while owner-initiated merges, unsealed projects, `AGENT_PUSH`
 * projects, and non-upstream target branches remain allowed.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/session-merge-landing-policy.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { ConflictException } from '@nestjs/common';
import {
  CreatorType,
  ProjectStatus,
  RunnerStatus,
  TaskCompletionCriterion,
  TaskStatus,
  type PrismaClient,
} from '@prisma/client';
import { AgentProvider } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { SessionsService } from './sessions.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  repoUrl: string;
}

async function createWorld(db: PrismaClient, label: string): Promise<World> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const repoUrl = `https://github.com/acme/${label}-${ownerId.slice(0, 8)}`;

  await db.user.create({
    data: {
      id: ownerId,
      email: `${label}-${ownerId}@merge-landing-policy.invalid`,
      name: 'Landing Policy Owner',
      passwordHash: 'x',
    },
  });
  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `${label}-runner`,
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: `${label}-ws`,
      workDir: `/tmp/${label}-${ownerId.slice(0, 8)}`,
      repoUrl,
      enabled: true,
    },
  });

  return { ownerId, runnerId, workspaceId, repoUrl };
}

async function createWorktreeSession(
  db: PrismaClient,
  w: World,
  opts: { taskId?: string | null; branch?: string } = {},
) {
  const id = randomUUID();
  await db.session.create({
    data: {
      id,
      ownerId: w.ownerId,
      creatorId: w.ownerId,
      workspaceId: w.workspaceId,
      assignedRunnerId: w.runnerId,
      taskId: opts.taskId ?? null,
      title: `Session ${id.slice(0, 8)}`,
      prompt: 'Work on branch',
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      startedAt: new Date(),
      turnState: null,
      finishedAt: new Date(),
      isolationStatus: 'worktree',
      branch: opts.branch ?? `orbit/work-${id.slice(0, 8)}`,
    },
  });
  return id;
}

async function createProjectSetup(
  db: PrismaClient,
  w: World,
  opts: {
    deliveryMode: 'PLATFORM' | 'AGENT_PUSH';
    sealed: boolean;
    upstreamRef?: string;
    integrationRef?: string;
    coordinatorSessionId?: string | null;
  },
) {
  const projectId = randomUUID();
  const upstreamRef = opts.upstreamRef ?? 'refs/heads/main';
  const integrationRef = opts.integrationRef ?? upstreamRef;

  await db.project.create({
    data: {
      id: projectId,
      ownerId: w.ownerId,
      title: `Project ${projectId.slice(0, 8)}`,
      status: ProjectStatus.OPEN,
      coordinatorSessionId: opts.coordinatorSessionId ?? null,
    },
  });
  await db.projectCodebase.create({
    data: {
      id: randomUUID(),
      projectId,
      ownerId: w.ownerId,
      canonicalRepoUrl: w.repoUrl,
      upstreamRef,
      integrationRef,
      refAuthority: 'REMOTE',
      remoteName: 'origin',
      deliveryMode: opts.deliveryMode,
    },
  });
  await db.projectLandingPolicy.create({
    data: {
      projectId,
      ownerId: w.ownerId,
      authority: 'ASK_OWNER',
      policyText: 'Land through candidates only.',
      confirmedAt: opts.sealed ? new Date() : null,
      confirmedByUserId: opts.sealed ? w.ownerId : null,
    },
  });

  return projectId;
}

function assertLandingPolicyRefusal(err: unknown) {
  assert.ok(err instanceof ConflictException, `expected ConflictException, got ${String(err)}`);
  const resp = err.getResponse() as { code?: string; message?: string };
  assert.equal(resp.code, 'MERGE_REFUSED_LANDING_POLICY');
  assert.match(resp.message ?? '', /landing_submit_candidate/);
}

test('session_merge refuses agent-requested merge into upstreamRef on sealed PLATFORM projects', {
  skip,
  concurrency: 1,
  timeout: 120_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const push = {
    scheduleBadgeSync: () => undefined,
    notifySessionSettled: async () => undefined,
  } as unknown as PushService;
  const realtime = new RealtimeService(prisma, push);
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);

  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  await t.test('1. coordinator session (taskId: null) on sealed PLATFORM project is refused for main and omitted targetBranch', async () => {
    const w = await createWorld(db, 'coord-sealed');
    const coordSessionId = await createWorktreeSession(db, w, { taskId: null });
    await createProjectSetup(db, w, {
      deliveryMode: 'PLATFORM',
      sealed: true,
      upstreamRef: 'refs/heads/main',
      coordinatorSessionId: coordSessionId,
    });

    await assert.rejects(
      () => sessions.mergeToMain(w.ownerId, coordSessionId, 'main', undefined, { requestedBy: 'AGENT' }),
      (err) => {
        assertLandingPolicyRefusal(err);
        return true;
      },
    );

    // Omitting targetBranch (auto-detects main -> master on runner) is also refused.
    await assert.rejects(
      () => sessions.mergeToMain(w.ownerId, coordSessionId, undefined, undefined, { requestedBy: 'AGENT' }),
      (err) => {
        assertLandingPolicyRefusal(err);
        return true;
      },
    );
  });

  await t.test('2. task session on sealed PLATFORM project is refused for upstreamRef, but allowed for integration branch', async () => {
    const w = await createWorld(db, 'task-sealed');
    const projectId = await createProjectSetup(db, w, {
      deliveryMode: 'PLATFORM',
      sealed: true,
      upstreamRef: 'refs/heads/main',
      integrationRef: 'refs/heads/project/line',
    });
    const taskId = randomUUID();
    await db.task.create({
      data: {
        id: taskId,
        ownerId: w.ownerId,
        creatorType: CreatorType.USER,
        creatorId: w.ownerId,
        projectId,
        title: 'Task in sealed project',
        completionCriterion: TaskCompletionCriterion.EVIDENCE_JUDGMENT,
        status: TaskStatus.OPEN,
      },
    });
    const taskSessionId = await createWorktreeSession(db, w, { taskId });

    await assert.rejects(
      () => sessions.mergeToMain(w.ownerId, taskSessionId, 'main', undefined, { requestedBy: 'AGENT' }),
      (err) => {
        assertLandingPolicyRefusal(err);
        return true;
      },
    );

    await assert.rejects(
      () => sessions.mergeToMain(w.ownerId, taskSessionId, 'refs/heads/main', undefined, { requestedBy: 'AGENT' }),
      (err) => {
        assertLandingPolicyRefusal(err);
        return true;
      },
    );

    // Merging into the non-upstream integration branch is not blocked by the landing policy gate.
    // (For an unmanaged task without a checkpoint, it may hit NO_CHECKPOINT, never MERGE_REFUSED_LANDING_POLICY.)
    const res = await sessions.mergeToMain(w.ownerId, taskSessionId, 'project/line', undefined, { requestedBy: 'AGENT' });
    assert.equal((res as { ok?: boolean }).ok, true);
  });

  await t.test('3. owner-initiated merge on sealed PLATFORM project remains allowed', async () => {
    const w = await createWorld(db, 'owner-sealed');
    const coordSessionId = await createWorktreeSession(db, w, { taskId: null });
    await createProjectSetup(db, w, {
      deliveryMode: 'PLATFORM',
      sealed: true,
      upstreamRef: 'refs/heads/main',
      coordinatorSessionId: coordSessionId,
    });

    const res = await sessions.mergeToMain(w.ownerId, coordSessionId, 'main', undefined, { requestedBy: 'USER' });
    assert.deepEqual(res, { ok: true });
  });

  await t.test('4. unsealed PLATFORM project remains allowed for agent-requested merge', async () => {
    const w = await createWorld(db, 'coord-unsealed');
    const coordSessionId = await createWorktreeSession(db, w, { taskId: null });
    await createProjectSetup(db, w, {
      deliveryMode: 'PLATFORM',
      sealed: false,
      upstreamRef: 'refs/heads/main',
      coordinatorSessionId: coordSessionId,
    });

    const res = await sessions.mergeToMain(w.ownerId, coordSessionId, 'main', undefined, { requestedBy: 'AGENT' });
    assert.equal((res as { ok?: boolean }).ok, true);
  });

  await t.test('5. AGENT_PUSH project with sealed policy remains allowed for agent-requested merge', async () => {
    const w = await createWorld(db, 'coord-agent-push');
    const coordSessionId = await createWorktreeSession(db, w, { taskId: null });
    await createProjectSetup(db, w, {
      deliveryMode: 'AGENT_PUSH',
      sealed: true,
      upstreamRef: 'refs/heads/main',
      coordinatorSessionId: coordSessionId,
    });

    const res = await sessions.mergeToMain(w.ownerId, coordSessionId, 'main', undefined, { requestedBy: 'AGENT' });
    assert.equal((res as { ok?: boolean }).ok, true);
  });
});
