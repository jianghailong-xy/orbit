import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Prisma, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { ControlEventType, RunStatus, type ControlEvent } from '@orbit/shared';
import { Client } from 'pg';

import { GithubWorkspaceService } from '../github/github-workspace.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { runnerLinkCredential } from '../runner-api/runner-link-token';
import { countingPrismaClientFor } from '../test-support/counting-prisma-client';
import { RealtimeService } from './realtime.service';

/**
 * Live failure and PENDING-hold metadata through the user stream, against real PostgreSQL.
 *
 * bash scripts/run-pg-spec.sh src/apiserver/src/realtime/session-summary-holds.pg.spec.ts
 */
const URL = process.env.COORDINATOR_PG_URL;
const MIB = 1024 * 1024;

type Summary = {
  error?: string | null;
  numTurns?: number;
  queuedReason?: string | null;
  waitingOn?: string | null;
  holdReason?: string | null;
};

test('session.updated carries failures and every queued-hold transition without a reload', {
  skip: !URL,
  timeout: 120_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new RealtimeService(prisma, { scheduleBadgeSync: () => undefined } as never);
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const received: ControlEvent[] = [];
  const subscription = realtime.streamForUser(ownerId).subscribe((event) => received.push(event));
  t.after(async () => {
    subscription.unsubscribe();
    realtime.onModuleDestroy();
    await db.$disconnect();
    await sql.end();
  });
  await verifyCoordinatorPgIdentity(sql);
  await db.user.create({
    data: { id: ownerId, email: `summary-holds-${ownerId}@realtime.invalid`, name: 'summary-holds', passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: 'summary-holds-runner', tokenHash: `hash-${runnerId}`,
      status: 'ONLINE', lastHeartbeatAt: new Date(), capabilities: [], capabilitiesReportedAt: new Date(),
      maxConcurrent: 16, minFreeDiskMb: 1_000,
    },
  });

  const updates = (sessionId: string): Summary[] => received.flatMap((event) =>
    event.type === ControlEventType.SESSION_UPDATED && event.sessionId === sessionId
      ? [event.data as Summary]
      : []);

  async function expectSummary(
    sessionId: string,
    expected: Summary,
    write: () => void | Promise<unknown>,
  ): Promise<Summary> {
    const before = updates(sessionId).length;
    await write();
    const matches = () => updates(sessionId).slice(before).find((summary) =>
      Object.entries(expected).every(([key, value]) => summary[key as keyof Summary] === value));
    const deadline = Date.now() + 5_000;
    while (!matches() && Date.now() < deadline) await sleep(25);
    const found = matches();
    assert.ok(found, `no session.updated for ${sessionId} matching ${JSON.stringify(expected)}`);
    return found;
  }

  async function queuedSession(
    label: string,
    options: { github?: boolean; cloneState?: 'PENDING' | 'CLONING'; freeBytes?: bigint } = {},
  ) {
    const workspaceId = randomUUID();
    const sessionId = randomUUID();
    const workDir = `/srv/${label}-${workspaceId}`;
    await db.workspace.create({
      data: {
        id: workspaceId, ownerId, runnerId, name: label, workDir, enabled: true,
        ...(options.github
          ? {
            source: 'GITHUB' as const,
            githubRepoId: BigInt(parseInt(workspaceId.replaceAll('-', '').slice(0, 12), 16)),
            githubInstallationId: 77n,
            repoUrl: `https://github.com/example/${label}.git`,
            cloneState: options.cloneState ?? 'PENDING',
          }
          : {}),
      },
    });
    const machine = await db.workspaceMachine.create({
      data: {
        workspaceId, ownerId, runnerId, workDir,
        cloneState: options.cloneState,
        workDirFreeBytes: options.freeBytes,
      },
    });
    await db.session.create({
      data: {
        id: sessionId, ownerId, creatorId: ownerId, workspaceId, workspaceMachineId: machine.id,
        assignedRunnerId: runnerId, title: label, prompt: label, provider: 'claude', providerBuiltin: true,
        turnState: 'QUEUED', dispatchOrigin: SessionDispatchOrigin.USER,
      },
    });
    return { sessionId, workspaceId, machineId: machine.id, workDir };
  }

  await t.test('error and numTurns arrive, then explicit null clears the error on restart', async () => {
    const { sessionId } = await queuedSession('failure');
    await db.session.update({
      where: { id: sessionId },
      data: {
        turnState: null, startedAt: new Date(), finishedAt: new Date(), lastTurnOutcome: 'FAILED',
        error: 'runner offline', numTurns: 3,
      },
    });
    await expectSummary(sessionId, { error: 'runner offline', numTurns: 3, queuedReason: null }, () => {
      realtime.publishSessionUpdated(sessionId);
    });

    await db.session.update({
      where: { id: sessionId },
      data: {
        turnState: 'IN_FLIGHT', finishedAt: null, lastTurnOutcome: null, error: null, numTurns: 4,
      },
    });
    await expectSummary(sessionId, { error: null, numTurns: 4, queuedReason: null }, () => {
      realtime.publishSessionUpdated(sessionId);
    });
  });

  await t.test('the clone writer changes WORKSPACE_CLONING to WORKSPACE_CLONE_FAILED live', async () => {
    const held = await queuedSession('clone', { github: true, cloneState: 'PENDING' });
    const github = new GithubWorkspaceService(prisma, {} as never, {} as never, {} as never, realtime);
    await expectSummary(held.sessionId, { queuedReason: 'WORKSPACE_CLONING' }, () =>
      github.applyCloneReports({ id: runnerId, ownerId }, [{ workspaceId: held.workspaceId, state: 'CLONING' }]));
    await expectSummary(held.sessionId, { queuedReason: 'WORKSPACE_CLONE_FAILED' }, () =>
      github.applyCloneReports({ id: runnerId, ownerId }, [{
        workspaceId: held.workspaceId,
        state: 'FAILED',
        error: 'clone failed',
      }]));
  });

  await t.test('the account-pause writer sends its error and ACCOUNT_PAUSED hold live', async () => {
    const held = await queuedSession('account-pause');
    const pausedUntil = new Date(Date.now() + 60_000).toISOString();
    await db.runner.update({
      where: { id: runnerId },
      data: { accountPauses: { claude: { default: pausedUntil } } },
    });
    const queue = new QueueService(prisma, realtime);
    const readPauses = (queue as unknown as {
      pausedPendingSessions(id: string): Promise<string[]>;
    }).pausedPendingSessions.bind(queue);
    await expectSummary(held.sessionId, {
      error: `Account paused until ${pausedUntil}`,
      queuedReason: null,
      waitingOn: 'HOLD',
      holdReason: 'ACCOUNT_PAUSED',
    }, () => readPauses(runnerId));
    await db.runner.update({ where: { id: runnerId }, data: { accountPauses: Prisma.DbNull } });
  });

  const queue = new QueueService(prisma, realtime);
  const controller = new RunnerApiController(prisma, queue, realtime, {} as never, {} as never, {} as never);
  const runner = { id: runnerId, version: null, lastHeartbeatAt: new Date() };

  await t.test('a disk-probe heartbeat publishes disk_below_floor and its null recovery', async () => {
    const held = await queuedSession('disk', { freeBytes: BigInt(5_000 * MIB) });
    const beat = (freeBytes: number) => controller.heartbeat(runner, {
      status: 'ONLINE',
      agentDirProbes: [{
        agentId: held.workspaceId,
        workDir: held.workDir,
        exists: true,
        isGitRepo: true,
        freeBytes,
        totalBytes: 20_000 * MIB,
      }],
    } as never);
    await expectSummary(held.sessionId, { queuedReason: 'disk_below_floor' }, () => beat(500 * MIB));
    await expectSummary(held.sessionId, { queuedReason: null }, () => beat(5_000 * MIB));
  });

  await t.test('a link disk-probe heartbeat publishes disk_below_floor and its null recovery in 2 statements, quiet in 1', async () => {
    const held = await queuedSession('link-disk', { freeBytes: BigInt(5_000 * MIB) });
    const counting = countingPrismaClientFor(URL!);
    const countedPrisma = counting.prisma as unknown as PrismaService;
    const linkController = new RunnerApiController(
      countedPrisma, new QueueService(countedPrisma, realtime), realtime, {} as never, {} as never, {} as never,
    );
    try {
      const leaseOwner = randomUUID();
      const link = () => ({
        leaseOwner,
        requestId: null,
        afterSeq: null,
        gatewayId: 'summary-holds-gw',
        admission: { credential: runnerLinkCredential(`hash-${runnerId}`), ownerId },
      });
      const linkBeat = async (freeBytes: number) => {
        counting.statements.reset();
        const answer = await linkController.heartbeat(
          { id: runnerId, version: null, lastHeartbeatAt: new Date() },
          {
            status: 'ONLINE',
            leaseOwner,
            agentDirProbes: [{
              agentId: held.workspaceId,
              workDir: held.workDir,
              exists: true,
              isGitRepo: true,
              freeBytes,
              totalBytes: 20_000 * MIB,
            }],
          } as never,
          undefined, undefined, undefined, undefined, link(), {},
        );
        return { answer, statements: [...counting.statements.sql] };
      };
      // Settle the link runner's presence record, then confirm an unchanged quiet beat is 1 statement.
      let quiet: Awaited<ReturnType<typeof linkBeat>> | undefined;
      for (let i = 0; i < 4 && !quiet; i += 1) {
        const res = await linkBeat(5_000 * MIB);
        if (!('agentDirs' in res.answer)) quiet = res;
      }
      assert.ok(quiet, 'link heartbeat settled to a quiet beat');
      const unchanged = await linkBeat(5_000 * MIB);
      assert.equal('agentDirs' in unchanged.answer, false);
      assert.equal(unchanged.statements.length, 1, unchanged.statements.join('\n---\n'));

      let dropStatements: string[] = [];
      await expectSummary(held.sessionId, { queuedReason: 'disk_below_floor' }, async () => {
        dropStatements = (await linkBeat(500 * MIB)).statements;
      });
      assert.equal(dropStatements.length, 2, dropStatements.join('\n---\n'));

      const stillLow = await linkBeat(500 * MIB);
      assert.equal('agentDirs' in stillLow.answer, false);
      assert.equal(stillLow.statements.length, 1, stillLow.statements.join('\n---\n'));

      let recoverStatements: string[] = [];
      await expectSummary(held.sessionId, { queuedReason: null }, async () => {
        recoverStatements = (await linkBeat(5_000 * MIB)).statements;
      });
      assert.equal(recoverStatements.length, 2, recoverStatements.join('\n---\n'));
    } finally {
      await counting.prisma.$disconnect().catch(() => undefined);
    }
  });

  await t.test('a resource heartbeat publishes runner_memory_low and its null recovery', async () => {
    const held = await queuedSession('memory');
    await db.managedRunner.create({
      data: {
        ownerId, runnerId, clusterKey: 'summary-holds', namespace: 'orbit', pvcName: `mr-data-${runnerId}`,
        desiredState: 'RUNNING', managementState: 'READY', generation: 1,
      },
    });
    const beat = (memAvailableBytes: number) => controller.heartbeat(runner, {
      status: 'ONLINE',
      resources: { memTotalBytes: 8_192 * MIB, memAvailableBytes },
    } as never);
    await expectSummary(held.sessionId, { queuedReason: 'runner_memory_low' }, () => beat(512 * MIB));
    await expectSummary(held.sessionId, { queuedReason: null }, () => beat(4_096 * MIB));
  });
});
