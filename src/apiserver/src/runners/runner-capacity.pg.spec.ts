/**
 * Runner capacity fields on GET /api/runners and GET /api/runners/:id against a real PostgreSQL
 * migrated from empty via `scripts/run-pg-spec.sh`, through the production apiserver (`build/main.js`).
 *
 * Covers:
 *  (1) active + queued sessions (including `openedBy = 'LANDING_VERIFIER'` Verify sessions and
 *      online `presence.queuedSubagentRunIds`), no double-counting of background-job holders that
 *      also have a queued turn, exclusion of cancelled turns and stale offline presence, and
 *      keeping `activeSessions / maxConcurrent` strictly scoped to session & SubAgent slots;
 *  (2) prioritized `queuedHoldReason`: `runner_memory_low`, `disk_below_floor`, `runner_updating`,
 *      `runner_stopping`, `checkout_busy` (`worktree_op_pending` and workspace clone hold),
 *      `limit_held` (`batch_at_capacity` and `tree_at_capacity`), `runner_at_capacity` (both
 *      queued session and subagent-only queue), priority ordering when multiple gates hold, and
 *      `null` when nothing is queued or the runner is offline;
 *  (3) `integrationJobs` `{ running, queued, maxConcurrent }` for managed (cap 2) and self-hosted
 *      (2..4 clamped by `maxConcurrent`) runners, including non-held runnable semantics (excluding
 *      future `notBeforeAt`, unsettled `startsTaskWork`, open line-sync conflict hold, open
 *      baseline-red hold, stale RUNNING claims, and terminal / PULL_REQUEST jobs);
 *  (4) `hasActiveWork` true for each individual work kind (sessions only, queued only, running
 *      landing jobs only, queued landing jobs only) and false when truly idle;
 *  (5) identical shapes from `GET /api/runners` and `GET /api/runners/:id`, plus constant O(1)
 *      query count (zero N+1 per runner) verified directly on `RunnersService`.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runners/runner-capacity.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { JwtService } from '@nestjs/jwt';
import { Prisma, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { toUuid } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { RUNNER_TURN_MEMORY_RESERVE_BYTES } from '../common/runner-memory-gate';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { lineSyncDedupeKey } from '../projects/line-sync-hold';
import { INTEGRATION_CLAIM_STALE_MS } from '../projects/project-integration-job';
import { RunnersService } from './runners.service';
import '../test-support/daemon-routes-over-http';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const MINUTE = 60_000;
const MiB = 1024n * 1024n;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

interface RunnerViewShape {
  id: string;
  managed: boolean;
  online: boolean;
  maxConcurrent: number;
  activeSessions: number;
  queuedSessions: number;
  queuedHoldReason: string | null;
  integrationJobs: { running: number; queued: number; maxConcurrent: number };
  hasActiveWork: boolean;
  [key: string]: unknown;
}

test('GET /api/runners and GET /api/runners/:id: queuedSessions, queuedHoldReason, integrationJobs, and hasActiveWork', {
  skip: !URL,
  concurrency: 1,
  timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const jwtSecret = `runner-capacity-spec-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  let server: Apiserver | null = null;
  t.after(async () => {
    await server?.stop().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  server = await startApiserver(url, jwtSecret);

  async function createOwner(tag: string) {
    const id = randomUUID();
    const email = `${tag}-${RUN}@runner-capacity.test`;
    await db.user.create({ data: { id, email, name: tag, passwordHash: 'x' } });
    const token = await jwt.signAsync({ sub: id, email });
    return { id, token };
  }

  async function createRunner(
    ownerId: string,
    tag: string,
    opts: {
      runner?: Partial<Prisma.RunnerUncheckedCreateInput>;
      presence?: Partial<Prisma.RunnerPresenceUncheckedCreateInput> | null;
      managed?: boolean;
      workspace?: {
        workDir?: string;
        workDirFreeBytes?: bigint | null;
        cloneState?: string;
      };
    } = {},
  ) {
    const runnerId = randomUUID();
    const runnerToken = randomBytes(32).toString('base64url');
    await db.runner.create({
      data: {
        id: runnerId,
        ownerId,
        name: `${tag}-${RUN}`,
        tokenHash: sha256(runnerToken),
        status: 'ONLINE',
        maxConcurrent: 4,
        lastHeartbeatAt: new Date(),
        ...opts.runner,
      },
    });
    if (opts.presence !== null) {
      await db.runnerPresence.create({
        data: {
          runnerId,
          lastBeatAt: new Date(),
          linkState: 'HTTP',
          ...opts.presence,
        },
      });
    }
    const workspaceId = randomUUID();
    await db.workspace.create({
      data: {
        id: workspaceId,
        ownerId,
        runnerId,
        name: `ws-${tag}-${RUN}`,
        workDir: opts.workspace?.workDir ?? `/repo/${tag}`,
        enabled: true,
      },
    });
    const machine = await db.workspaceMachine.create({
      data: {
        ownerId,
        workspaceId,
        runnerId,
        workDir: opts.workspace?.workDir ?? `/repo/${tag}`,
        workDirFreeBytes: opts.workspace?.workDirFreeBytes ?? null,
        cloneState: opts.workspace?.cloneState ?? 'READY',
        position: 0,
      },
    });
    if (opts.managed) {
      await db.managedRunner.create({
        data: {
          ownerId,
          runnerId,
          defaultWorkspaceId: workspaceId,
          clusterKey: `cap-spec-${RUN}`,
          namespace: 'orbit',
          pvcName: `mr-data-${runnerId}`,
          desiredState: 'RUNNING',
          managementState: 'READY',
        },
      });
    }
    return { runnerId, runnerToken, workspaceId, machineId: machine.id };
  }

  async function createSession(
    ownerId: string,
    runnerId: string,
    workspaceId: string,
    machineId: string,
    extra: Partial<Prisma.SessionUncheckedCreateInput> = {},
  ) {
    const id = randomUUID();
    await db.session.create({
      data: {
        id,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        workspaceMachineId: machineId,
        assignedRunnerId: runnerId,
        title: `session-${id.slice(0, 6)}`,
        prompt: 'work',
        provider: 'claude',
        providerBuiltin: true,
        turnState: 'QUEUED',
        dispatchOrigin: SessionDispatchOrigin.USER,
        ...extra,
      },
    });
    return id;
  }

  async function listByUuid(jwtToken: string): Promise<Map<string, RunnerViewShape>> {
    const res = await call(server!, 'GET', '/api/runners', jwtToken);
    assert.equal(res.status, 200, res.text);
    const items = res.json as RunnerViewShape[];
    return new Map(items.map((item) => [toUuid(item.id), item]));
  }

  async function getOne(jwtToken: string, runnerId: string): Promise<RunnerViewShape> {
    const res = await call(server!, 'GET', `/api/runners/${runnerId}`, jwtToken);
    assert.equal(res.status, 200, res.text);
    return res.json as RunnerViewShape;
  }

  await t.test('(1) active + queued sessions, LANDING_VERIFIER, queuedSubagentRunIds, no double-counting, and offline fallback', async () => {
    const alice = await createOwner('alice');
    const sub1 = randomUUID();
    const sub2 = randomUUID();
    const online = await createRunner(alice.id, 'online-mix', {
      runner: { maxConcurrent: 6 },
    });
    const offline = await createRunner(alice.id, 'offline-mix', {
      runner: { status: 'OFFLINE', maxConcurrent: 4, lastHeartbeatAt: new Date(Date.now() - 10 * MINUTE) },
      presence: {
        lastBeatAt: new Date(Date.now() - 10 * MINUTE),
        subagentSlots: 2,
        queuedSubagentRunIds: [randomUUID(), randomUUID()],
      },
    });

    // Active IN_FLIGHT session (counts in activeSessions = +1)
    await createSession(alice.id, online.runnerId, online.workspaceId, online.machineId, {
      turnState: 'IN_FLIGHT',
      startedAt: new Date(),
    });
    // Background-job holder that ALSO has a QUEUED follow-up turn:
    // counted ONCE in activeSessions (+1) and MUST NOT be double-counted in queuedSessions!
    const bgHolderQueued = await createSession(alice.id, online.runnerId, online.workspaceId, online.machineId, {
      turnState: 'QUEUED',
      startedAt: new Date(),
    });
    // Regular queued session (+1 queued)
    await createSession(alice.id, online.runnerId, online.workspaceId, online.machineId, {
      turnState: 'QUEUED',
    });
    // LANDING_VERIFIER Verify session queued (+1 queued)
    await createSession(alice.id, online.runnerId, online.workspaceId, online.machineId, {
      turnState: 'QUEUED',
      openedBy: 'LANDING_VERIFIER',
    });
    // Cancelled queued session (MUST NOT be counted)
    await createSession(alice.id, online.runnerId, online.workspaceId, online.machineId, {
      turnState: 'QUEUED',
      cancelRequestedAt: new Date(),
    });
    // Deleted queued session (MUST NOT be counted)
    await createSession(alice.id, online.runnerId, online.workspaceId, online.machineId, {
      turnState: 'QUEUED',
      deletedAt: new Date(),
    });
    // Update presence with bgHolderQueued, 1 executing subagent slot, and 2 queued subagent runs (with duplicate)
    await db.runnerPresence.update({
      where: { runnerId: online.runnerId },
      data: {
        lastBeatAt: new Date(),
        backgroundJobSessionIds: [bgHolderQueued],
        subagentSlots: 1,
        queuedSubagentRunIds: [sub1, sub2, sub1],
      },
    });

    // Offline runner has 1 queued DB session + stale presence subagentSlots/queuedSubagentRunIds
    await createSession(alice.id, offline.runnerId, offline.workspaceId, offline.machineId, {
      turnState: 'QUEUED',
    });

    const listed = await listByUuid(alice.token);
    const onView = listed.get(online.runnerId)!;
    const offView = listed.get(offline.runnerId)!;

    // activeSessions = 1 IN_FLIGHT + 1 bgHolderQueued + 1 subagentSlots = 3
    assert.equal(onView.activeSessions, 3, 'activeSessions counts IN_FLIGHT + bg holder + subagentSlots');
    // queuedSessions = 1 regular + 1 LANDING_VERIFIER + 2 unique online queuedSubagentRunIds = 4 (bgHolderQueued not double-counted, cancelled/deleted excluded)
    assert.equal(onView.queuedSessions, 4, 'queuedSessions counts regular + LANDING_VERIFIER + online queuedSubagentRunIds without double-counting activeSessions');
    assert.equal(onView.queuedHoldReason, null, 'non-full unheld online runner reports null hold reason');
    assert.equal(onView.hasActiveWork, true);

    assert.equal(offView.online, false);
    assert.equal(offView.activeSessions, 0, 'offline runner ignores stale subagentSlots');
    assert.equal(offView.queuedSessions, 1, 'offline runner counts DB-queued session turns but ignores stale presence.queuedSubagentRunIds');
    assert.equal(offView.queuedHoldReason, null, 'offline runner does not report a capacity hold reason');
    assert.equal(offView.hasActiveWork, true);

    // listRunners and getRunner must return identical shapes
    assert.deepEqual(await getOne(alice.token, online.runnerId), onView);
    assert.deepEqual(await getOne(alice.token, offline.runnerId), offView);
  });

  await t.test('(2) hold reasons and priority order: memory_low, disk_below_floor, updating, stopping, checkout_busy, limit_held, runner_at_capacity, and null', async () => {
    const bob = await createOwner('bob');
    const lowMemResources = {
      at: Date.now(),
      latest: { memAvailableBytes: RUNNER_TURN_MEMORY_RESERVE_BYTES - 64 * 1024 * 1024 },
      samples: [],
    };

    // 2a. Managed runner with memory_low + draining + disk low:
    // First while idle (queuedSessions === 0) -> queuedHoldReason MUST be null;
    // then after queuing a session -> runner_memory_low wins (highest priority).
    const memLow = await createRunner(bob.id, 'mem-low', {
      managed: true,
      runner: {
        maxConcurrent: 4,
        minFreeDiskMb: 1024,
        heartbeatDraining: true,
        selfUpdate: { state: 'enabled', phase: 'draining' },
      },
      presence: { resources: lowMemResources },
      workspace: { workDirFreeBytes: 128n * MiB },
    });
    const idleBeforeQueue = await getOne(bob.token, memLow.runnerId);
    assert.equal(idleBeforeQueue.queuedSessions, 0);
    assert.equal(idleBeforeQueue.queuedHoldReason, null, 'null when nothing is queued even if memory_low and draining');
    await createSession(bob.id, memLow.runnerId, memLow.workspaceId, memLow.machineId, { turnState: 'QUEUED' });

    // 2c. disk_below_floor (beats runner_updating and checkout_busy)
    const diskLow = await createRunner(bob.id, 'disk-low', {
      runner: {
        maxConcurrent: 4,
        minFreeDiskMb: 2048,
        heartbeatDraining: true,
        selfUpdate: { state: 'enabled', phase: 'draining' },
      },
      workspace: { workDirFreeBytes: 512n * MiB, cloneState: 'CLONING' },
    });
    await createSession(bob.id, diskLow.runnerId, diskLow.workspaceId, diskLow.machineId, { turnState: 'QUEUED' });

    // 2d. runner_updating (heartbeatDraining + selfUpdate.phase === 'draining')
    const updating = await createRunner(bob.id, 'updating', {
      runner: {
        maxConcurrent: 4,
        heartbeatDraining: true,
        selfUpdate: { state: 'enabled', phase: 'draining', targetVersion: '0.1.999' },
      },
    });
    await createSession(bob.id, updating.runnerId, updating.workspaceId, updating.machineId, { turnState: 'QUEUED' });

    // 2e. runner_stopping (heartbeatDraining + selfUpdate === null)
    const stopping = await createRunner(bob.id, 'stopping', {
      runner: {
        maxConcurrent: 4,
        heartbeatDraining: true,
        selfUpdate: Prisma.JsonNull,
      },
    });
    await createSession(bob.id, stopping.runnerId, stopping.workspaceId, stopping.machineId, { turnState: 'QUEUED' });

    // 2f. checkout_busy via worktree_op_pending (commitStatus = 'pending')
    const commitBusy = await createRunner(bob.id, 'commit-busy', { runner: { maxConcurrent: 4 } });
    await createSession(bob.id, commitBusy.runnerId, commitBusy.workspaceId, commitBusy.machineId, {
      turnState: 'QUEUED',
      commitStatus: 'pending',
      commitRequestedAt: new Date(),
    });

    // 2g. checkout_busy via workspace clone hold (cloneState = 'CLONING')
    const cloneBusy = await createRunner(bob.id, 'clone-busy', {
      runner: { maxConcurrent: 4 },
      workspace: { cloneState: 'CLONING' },
    });
    await createSession(bob.id, cloneBusy.runnerId, cloneBusy.workspaceId, cloneBusy.machineId, { turnState: 'QUEUED' });

    // 2h. limit_held via batch_at_capacity (runner has room: 1 of 4 active, batchMaxConcurrent = 1)
    const batchHeld = await createRunner(bob.id, 'batch-held', { runner: { maxConcurrent: 4 } });
    const batchId = randomUUID();
    await createSession(bob.id, batchHeld.runnerId, batchHeld.workspaceId, batchHeld.machineId, {
      turnState: 'IN_FLIGHT',
      startedAt: new Date(),
      batchId,
      batchMaxConcurrent: 1,
    });
    await createSession(bob.id, batchHeld.runnerId, batchHeld.workspaceId, batchHeld.machineId, {
      turnState: 'QUEUED',
      batchId,
      batchMaxConcurrent: 1,
    });

    // 2i. limit_held via tree_at_capacity (maxConcurrent = 4 -> treeCeiling = 3; 3 active in tree, 1 queued in tree)
    const treeHeld = await createRunner(bob.id, 'tree-held', { runner: { maxConcurrent: 4 } });
    const rootSessionId = await createSession(bob.id, treeHeld.runnerId, treeHeld.workspaceId, treeHeld.machineId, {
      turnState: null,
      startedAt: new Date(),
    });
    for (let i = 0; i < 3; i += 1) {
      await createSession(bob.id, treeHeld.runnerId, treeHeld.workspaceId, treeHeld.machineId, {
        turnState: 'IN_FLIGHT',
        startedAt: new Date(),
        rootSessionId,
      });
    }
    await createSession(bob.id, treeHeld.runnerId, treeHeld.workspaceId, treeHeld.machineId, {
      turnState: 'QUEUED',
      rootSessionId,
    });

    // 2j. runner_at_capacity with queued session (2 of 2 active + 1 queued)
    const fullRunner = await createRunner(bob.id, 'full-runner', { runner: { maxConcurrent: 2 } });
    await createSession(bob.id, fullRunner.runnerId, fullRunner.workspaceId, fullRunner.machineId, {
      turnState: 'IN_FLIGHT',
      startedAt: new Date(),
    });
    await createSession(bob.id, fullRunner.runnerId, fullRunner.workspaceId, fullRunner.machineId, {
      turnState: 'IN_FLIGHT',
      startedAt: new Date(),
    });
    await createSession(bob.id, fullRunner.runnerId, fullRunner.workspaceId, fullRunner.machineId, {
      turnState: 'QUEUED',
    });

    // 2k. runner_at_capacity with ONLY online queuedSubagentRunIds (2 of 2 active via subagentSlots, 0 queued sessions)
    const subagentFull = await createRunner(bob.id, 'subagent-full', {
      runner: { maxConcurrent: 2 },
      presence: {
        lastBeatAt: new Date(),
        subagentSlots: 2,
        queuedSubagentRunIds: [randomUUID()],
      },
    });

    const listed = await listByUuid(bob.token);
    assert.equal(listed.get(memLow.runnerId)!.queuedHoldReason, 'runner_memory_low');
    assert.equal(listed.get(diskLow.runnerId)!.queuedHoldReason, 'disk_below_floor');
    assert.equal(listed.get(updating.runnerId)!.queuedHoldReason, 'runner_updating');
    assert.equal(listed.get(stopping.runnerId)!.queuedHoldReason, 'runner_stopping');
    assert.equal(listed.get(commitBusy.runnerId)!.queuedHoldReason, 'checkout_busy');
    assert.equal(listed.get(cloneBusy.runnerId)!.queuedHoldReason, 'checkout_busy');
    assert.equal(listed.get(batchHeld.runnerId)!.queuedHoldReason, 'limit_held');
    assert.equal(listed.get(treeHeld.runnerId)!.queuedHoldReason, 'limit_held');
    assert.equal(listed.get(fullRunner.runnerId)!.queuedHoldReason, 'runner_at_capacity');
    assert.equal(listed.get(subagentFull.runnerId)!.queuedSessions, 1);
    assert.equal(listed.get(subagentFull.runnerId)!.queuedHoldReason, 'runner_at_capacity');

    // Verify getRunner matches listRunners on hold reasons
    assert.deepEqual(await getOne(bob.token, memLow.runnerId), listed.get(memLow.runnerId));
    assert.deepEqual(await getOne(bob.token, batchHeld.runnerId), listed.get(batchHeld.runnerId));
  });

  await t.test('(3) integrationJobs { running, queued, maxConcurrent } for managed & self-hosted runners, runnable hold filters, and hasActiveWork', async () => {
    const carol = await createOwner('carol');
    const managed = await createRunner(carol.id, 'managed-ij', { managed: true, runner: { maxConcurrent: 8 } });
    const shSmall = await createRunner(carol.id, 'sh-small', { runner: { maxConcurrent: 1 } });
    const shMid = await createRunner(carol.id, 'sh-mid', { runner: { maxConcurrent: 3 } });
    const shLarge = await createRunner(carol.id, 'sh-large', { runner: { maxConcurrent: 16 } });
    const trulyIdle = await createRunner(carol.id, 'truly-idle', { runner: { maxConcurrent: 4 } });

    const projectId = randomUUID();
    await db.project.create({
      data: {
        id: projectId,
        ownerId: carol.id,
        title: `proj-${RUN}`,
        coordinatorWorkspaceId: shMid.workspaceId,
      },
    });
    const codebaseId = randomUUID();
    const repoUrl = `https://github.com/example/runner-cap-${RUN}`;
    await db.projectCodebase.create({
      data: {
        id: codebaseId,
        projectId,
        ownerId: carol.id,
        canonicalRepoUrl: repoUrl,
        upstreamRef: 'refs/heads/main',
        integrationRef: 'refs/heads/project/cap',
        refAuthority: 'REMOTE',
      },
    });

    const createTask = (title: string) =>
      db.task.create({
        data: {
          id: randomUUID(),
          ownerId: carol.id,
          projectId,
          title,
          creatorType: 'USER',
          creatorId: carol.id,
          completionCriterion: 'OWNER_CONFIRMED',
        },
      });

    // Helper: create a finished source session on a runner
    const sourceSession = async (r: { runnerId: string; workspaceId: string; machineId: string }, taskId?: string) =>
      createSession(carol.id, r.runnerId, r.workspaceId, r.machineId, {
        turnState: null,
        finishedAt: new Date(),
        ...(taskId ? { taskId } : {}),
      });

    const createJob = async (data: {
      kind?: string;
      state: string;
      runnerId?: string | null;
      sessionId?: string | null;
      taskId?: string | null;
      serialKey: string;
      phase?: string | null;
      baselineRed?: boolean;
      heartbeatAt?: Date | null;
      claimedAt?: Date | null;
      notBeforeAt?: Date | null;
      landVia?: string | null;
      landingRef?: string | null;
      pullRequestId?: string | null;
      testedSha?: string | null;
      testedTreeSha?: string | null;
      landedSha?: string | null;
      landedTreeSha?: string | null;
    }) => {
      const id = randomUUID();
      await db.projectIntegrationJob.create({
        data: {
          id,
          projectId,
          ownerId: carol.id,
          codebaseId,
          kind: data.kind ?? 'LAND_TASK',
          generation: 1,
          taskId: data.taskId ?? null,
          sessionId: data.sessionId ?? null,
          runnerId: data.runnerId ?? null,
          serialKey: data.serialKey,
          targetRef: 'refs/heads/project/cap',
          upstreamRef: 'refs/heads/main',
          sourceRef: `refs/heads/orbit/job-${id.slice(0, 8)}`,
          state: data.state,
          phase: data.phase ?? null,
          baselineRed: data.baselineRed ?? false,
          heartbeatAt: data.heartbeatAt ?? null,
          claimedAt: data.claimedAt ?? null,
          notBeforeAt: data.notBeforeAt ?? null,
          landVia: data.landVia ?? null,
          landingRef: data.landingRef ?? null,
          pullRequestId: data.pullRequestId ?? null,
          testedSha: data.testedSha ?? null,
          testedTreeSha: data.testedTreeSha ?? null,
          landedSha: data.landedSha ?? null,
          landedTreeSha: data.landedTreeSha ?? null,
          idempotencyKey: `ij:cap:${id}`,
        },
      });
      return id;
    };

    // Managed runner: 2 active RUNNING jobs + 1 stale RUNNING job (excluded) + 1 PULL_REQUEST (excluded) + 1 LANDED (excluded)
    // Zero sessions -> activeSessions MUST stay 0 while hasActiveWork is true!
    const managedSrc = await sourceSession(managed);
    await createJob({
      kind: 'LANDING_STEP_SHELL',
      state: 'RUNNING',
      runnerId: managed.runnerId,
      sessionId: managedSrc,
      serialKey: `${repoUrl}#shell-1`,
      heartbeatAt: new Date(),
      claimedAt: new Date(),
    });
    await createJob({
      kind: 'LANDING_STEP_SHELL',
      state: 'RUNNING',
      runnerId: managed.runnerId,
      sessionId: managedSrc,
      serialKey: `${repoUrl}#shell-2`,
      heartbeatAt: new Date(),
      claimedAt: new Date(),
    });
    await createJob({
      kind: 'LANDING_STEP_SHELL',
      state: 'RUNNING',
      runnerId: managed.runnerId,
      sessionId: managedSrc,
      serialKey: `${repoUrl}#shell-stale`,
      heartbeatAt: new Date(Date.now() - INTEGRATION_CLAIM_STALE_MS - MINUTE),
      claimedAt: new Date(Date.now() - INTEGRATION_CLAIM_STALE_MS - MINUTE),
    });
    await createJob({
      kind: 'LAND_CANDIDATE',
      state: 'PULL_REQUEST',
      runnerId: managed.runnerId,
      sessionId: managedSrc,
      serialKey: `${repoUrl}#pr`,
      landVia: 'PULL_REQUEST',
      landingRef: 'refs/heads/orbit/land/pr-test',
      pullRequestId: randomUUID(),
      testedSha: 'a'.repeat(40),
      testedTreeSha: 'b'.repeat(40),
    });
    await createJob({
      kind: 'LANDING_STEP_SHELL',
      state: 'LANDED',
      runnerId: managed.runnerId,
      sessionId: managedSrc,
      serialKey: `${repoUrl}#landed`,
      testedTreeSha: 'c'.repeat(40),
      landedSha: 'd'.repeat(40),
      landedTreeSha: 'c'.repeat(40),
    });

    // shSmall (maxConcurrent 1 -> integrationJobs.maxConcurrent 2): ONLY 2 runnable QUEUED jobs + 4 held QUEUED jobs (excluded)
    const shSmallSrc = await sourceSession(shSmall);
    // Runnable #1: LANDING_STEP_SHELL queued
    await createJob({
      kind: 'LANDING_STEP_SHELL',
      state: 'QUEUED',
      sessionId: shSmallSrc,
      serialKey: `${repoUrl}#sh-small-1`,
    });
    // Runnable #2: LAND_TASK with settled task (no unfinished startsTaskWork session)
    const settledTask = await createTask('settled-task');
    const settledSrc = await sourceSession(shSmall, settledTask.id);
    await createJob({
      kind: 'LAND_TASK',
      state: 'QUEUED',
      taskId: settledTask.id,
      sessionId: settledSrc,
      serialKey: `${repoUrl}#sh-small-settled`,
    });
    // Held #1: future notBeforeAt (backoff retry) -> MUST NOT count
    await createJob({
      kind: 'LANDING_STEP_SHELL',
      state: 'QUEUED',
      sessionId: shSmallSrc,
      serialKey: `${repoUrl}#sh-small-backoff`,
      notBeforeAt: new Date(Date.now() + 5 * MINUTE),
    });
    // Held #2: LAND_TASK whose task still has an unfinished startsTaskWork session -> MUST NOT count
    const activeWorkTask = await createTask('active-work-task');
    const activeWorkSrc = await createSession(carol.id, shSmall.runnerId, shSmall.workspaceId, shSmall.machineId, {
      taskId: activeWorkTask.id,
      startsTaskWork: true,
      turnState: null,
      finishedAt: null,
    });
    await createJob({
      kind: 'LAND_TASK',
      state: 'QUEUED',
      taskId: activeWorkTask.id,
      sessionId: activeWorkSrc,
      serialKey: `${repoUrl}#sh-small-unsettled`,
    });
    // Held #3: LAND_TASK held by an open MAIN_SYNC line-sync conflict item -> MUST NOT count
    const lineSyncSerial = `${repoUrl}#refs/heads/project/line-sync`;
    const conflictTask = await createTask('conflict-task');
    const conflictJobId = await createJob({
      kind: 'LAND_TASK',
      state: 'CONFLICT',
      phase: 'MAIN_SYNC',
      taskId: conflictTask.id,
      sessionId: shSmallSrc,
      serialKey: lineSyncSerial,
    });
    await db.projectOpenItem.create({
      data: {
        id: randomUUID(),
        projectId,
        ownerId: carol.id,
        kind: 'INTEGRATION_CONFLICT',
        state: 'OPEN',
        assignee: 'COORDINATOR',
        assigneeReason: 'DEFAULT',
        title: 'Line sync conflict',
        payload: {},
        waitingSince: new Date(),
        assignedAt: new Date(),
        dedupeKey: lineSyncDedupeKey(lineSyncSerial),
        integrationJobId: conflictJobId,
      },
    });
    const heldByLineSyncTask = await createTask('held-line-sync-task');
    await createJob({
      kind: 'LAND_TASK',
      state: 'QUEUED',
      taskId: heldByLineSyncTask.id,
      sessionId: await sourceSession(shSmall, heldByLineSyncTask.id),
      serialKey: lineSyncSerial,
    });
    // Held #4: LAND_TASK held by an open baseline_red CHECK_FAILED item -> MUST NOT count
    const baselineSerial = `${repoUrl}#refs/heads/project/baseline-red`;
    const baselineFailTask = await createTask('baseline-fail-task');
    const baselineFailJobId = await createJob({
      kind: 'LAND_TASK',
      state: 'CHECK_FAILED',
      phase: 'CHECK',
      baselineRed: true,
      taskId: baselineFailTask.id,
      sessionId: shSmallSrc,
      serialKey: baselineSerial,
    });
    await db.projectOpenItem.create({
      data: {
        id: randomUUID(),
        projectId,
        ownerId: carol.id,
        kind: 'INTEGRATION_CHECK_FAILED',
        state: 'OPEN',
        assignee: 'COORDINATOR',
        assigneeReason: 'DEFAULT',
        title: 'Baseline red',
        payload: {},
        waitingSince: new Date(),
        assignedAt: new Date(),
        dedupeKey: `ICF:${baselineFailJobId}`,
        integrationJobId: baselineFailJobId,
      },
    });
    const heldByBaselineTask = await createTask('held-baseline-task');
    await createJob({
      kind: 'LAND_TASK',
      state: 'QUEUED',
      taskId: heldByBaselineTask.id,
      sessionId: await sourceSession(shSmall, heldByBaselineTask.id),
      serialKey: baselineSerial,
    });

    // shMid (maxConcurrent 3 -> integrationJobs.maxConcurrent 3): 1 queued OBSERVE_LANDING (sessionId = null, routed via coordinatorWorkspaceId)
    await createJob({
      kind: 'OBSERVE_LANDING',
      state: 'QUEUED',
      sessionId: null,
      serialKey: `${repoUrl}#observe:${projectId}`,
    });

    // shLarge (maxConcurrent 16 -> integrationJobs.maxConcurrent 4): 1 RUNNING + 1 QUEUED on the SAME serial key
    const shLargeTask1 = await createTask('sh-large-running');
    const shLargeTask2 = await createTask('sh-large-queued');
    const shLargeSrc1 = await sourceSession(shLarge, shLargeTask1.id);
    const shLargeSrc2 = await sourceSession(shLarge, shLargeTask2.id);
    const sharedSerial = `${repoUrl}#refs/heads/project/shared`;
    await createJob({
      kind: 'LAND_TASK',
      state: 'RUNNING',
      taskId: shLargeTask1.id,
      runnerId: shLarge.runnerId,
      sessionId: shLargeSrc1,
      serialKey: sharedSerial,
      heartbeatAt: new Date(),
      claimedAt: new Date(),
    });
    await createJob({
      kind: 'LAND_TASK',
      state: 'QUEUED',
      taskId: shLargeTask2.id,
      sessionId: shLargeSrc2,
      serialKey: sharedSerial,
    });

    const listed = await listByUuid(carol.token);

    const managedView = listed.get(managed.runnerId)!;
    assert.equal(managedView.activeSessions, 0, 'integration jobs never inflate activeSessions');
    assert.equal(managedView.queuedSessions, 0);
    assert.deepEqual(managedView.integrationJobs, { running: 2, queued: 0, maxConcurrent: 2 });
    assert.equal(managedView.hasActiveWork, true, 'hasActiveWork true when only running landing jobs exist');

    const smallView = listed.get(shSmall.runnerId)!;
    assert.equal(smallView.activeSessions, 0);
    assert.equal(smallView.queuedSessions, 0);
    assert.deepEqual(smallView.integrationJobs, { running: 0, queued: 2, maxConcurrent: 2 });
    assert.equal(smallView.hasActiveWork, true, 'hasActiveWork true when only queued landing jobs exist');

    const midView = listed.get(shMid.runnerId)!;
    assert.deepEqual(midView.integrationJobs, { running: 0, queued: 1, maxConcurrent: 3 });
    assert.equal(midView.hasActiveWork, true);

    const largeView = listed.get(shLarge.runnerId)!;
    assert.deepEqual(largeView.integrationJobs, { running: 1, queued: 1, maxConcurrent: 4 });
    assert.equal(largeView.hasActiveWork, true);

    const idleView = listed.get(trulyIdle.runnerId)!;
    assert.equal(idleView.activeSessions, 0);
    assert.equal(idleView.queuedSessions, 0);
    assert.equal(idleView.queuedHoldReason, null);
    assert.deepEqual(idleView.integrationJobs, { running: 0, queued: 0, maxConcurrent: 4 });
    assert.equal(idleView.hasActiveWork, false, 'hasActiveWork false when truly idle');

    // listRunners and getRunner return identical shapes
    for (const r of [managed, shSmall, shMid, shLarge, trulyIdle]) {
      assert.deepEqual(await getOne(carol.token, r.runnerId), listed.get(r.runnerId));
    }
  });

  await t.test('(4) zero N+1 queries per runner: query count stays constant for 1 runner vs 5 runners', async () => {
    const dave = await createOwner('dave');
    const created: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const r = await createRunner(dave.id, `batch-${i}`);
      created.push(r.runnerId);
    }

    const measure = async (fn: (service: RunnersService) => Promise<unknown>) => {
      let queryRawCalls = 0;
      let sessionGroupByCalls = 0;
      const wrapped = new Proxy(db as unknown as PrismaService, {
        get(target, prop, receiver) {
          if (prop === '$queryRaw') {
            return (...args: unknown[]) => {
              queryRawCalls += 1;
              return (target.$queryRaw as (...a: unknown[]) => unknown)(...args);
            };
          }
          if (prop === 'session') {
            return new Proxy(target.session, {
              get(sTarget, sProp, sReceiver) {
                if (sProp === 'groupBy') {
                  return (...args: unknown[]) => {
                    sessionGroupByCalls += 1;
                    return (sTarget.groupBy as (...a: unknown[]) => unknown)(...args);
                  };
                }
                return Reflect.get(sTarget, sProp, sReceiver);
              },
            });
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      await fn(new RunnersService(wrapped));
      return { queryRawCalls, sessionGroupByCalls };
    };

    const one = await measure((s) => s.getRunner(dave.id, created[0]));
    const five = await measure((s) => s.listRunners(dave.id));
    assert.equal(five.sessionGroupByCalls, one.sessionGroupByCalls, 'session.groupBy count is O(1)');
    assert.equal(five.queryRawCalls, one.queryRawCalls, '$queryRaw count is O(1) across 1 vs 5 runners');
  });
});
