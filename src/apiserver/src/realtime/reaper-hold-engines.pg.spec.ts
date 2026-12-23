import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { CreatorType, type PrismaClient, RunnerStatus, SessionDispatchOrigin, TaskStatus } from '@prisma/client';
import { AgentProvider } from '@orbit/shared';
import { Client } from 'pg';

import { isTerminalResumeHandoffOwner } from '../common/session-inbox-fence';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import { isHeldForLostRunner } from '../sessions/lost-runner-run';
import type { RealtimeService } from './realtime.service';
import { ReaperService, RUNNER_REAP_AFTER_MS } from './reaper.service';

/**
 * The hold of an auto-run task's run for its silent runner (sessions/lost-runner-run.ts), once per engine whose lease
 * the database guards (guard_{cursor,grok,pi,dsh}_runner_acquisition), and once for Claude, which has no such guard,
 * against a real PostgreSQL, through the reaper's own sweep:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/realtime/reaper-hold-engines.pg.spec.ts
 *
 * The hold reserves the run's inbox lease, which those guards read as an acquisition: an UPDATE they do not let through
 * is dropped without an error, and the reaper then ended the run it meant to hold.
 *
 * Each sweep is narrowed to one case's sessions (the reaper reads every session; other specs share the database).
 */
const URL = process.env.COORDINATOR_PG_URL;
const GUARDED = [AgentProvider.CURSOR, AgentProvider.GROK, AgentProvider.PI, AgentProvider.DSH];

test('a silent runner\'s run is held for it, whatever its engine', { skip: !URL, timeout: 120_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(URL!);
  t.after(async () => { await db.$disconnect(); await sql.end(); });
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = new QueueService(db as unknown as PrismaService, realtime);

  /** An auto-run task's run with its turn in flight, on a runner that declared `declares` and has since gone silent. */
  async function silentRun(provider: AgentProvider, opts: { engine?: null; declares?: AgentProvider[] } = {}) {
    const ownerId = randomUUID();
    const runnerId = randomUUID();
    const workspaceId = randomUUID();
    const taskId = randomUUID();
    const sessionId = randomUUID();
    const leaseOwner = randomUUID();
    const generation = randomUUID();
    const anHourAgo = new Date(Date.now() - 60 * 60_000);
    await db.user.create({ data: { id: ownerId, email: `hold-${ownerId}@lost-runner.invalid`, name: provider, passwordHash: 'x' } });
    await db.runner.create({
      data: {
        id: runnerId, ownerId, name: `hold-${provider}`, tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE, maxConcurrent: 4,
        capabilities: (opts.declares ?? [provider]).map((p) => `provider:${p}`), capabilitiesReportedAt: anHourAgo,
        lastHeartbeatAt: new Date(Date.now() - RUNNER_REAP_AFTER_MS - 60_000),
      },
    });
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: `hold-${provider}`, enabled: true } });
    await db.task.create({
      data: {
        id: taskId, ownerId, assigneeId: workspaceId, title: `hold ${provider}`, creatorType: CreatorType.USER, creatorId: ownerId,
        completionCriterion: 'OWNER_CONFIRMED', status: TaskStatus.IN_PROGRESS, autoRunWhenReady: true,
      },
    });
    await db.session.create({
      data: {
        id: sessionId, ownerId, creatorId: ownerId, taskId, workspaceId, assignedRunnerId: runnerId, title: provider,
        prompt: 'the task brief', provider, providerBuiltin: true, engine: opts.engine === null ? null : provider,
        turnState: 'IN_FLIGHT', dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: true, numTurns: 1,
        startedAt: anHourAgo, runClaimedAt: anHourAgo, lastTurnAt: anHourAgo, runtimeSessionId: randomUUID(),
        inboxLeaseOwner: leaseOwner, inboxLeaseGeneration: generation,
      },
    });
    await db.inboxLeaseGeneration.create({ data: { generation, sessionId, leaseOwner } });
    await db.conversationTurn.create({
      data: {
        sessionId, seq: 1, clientTurnId: randomUUID(), kind: 'message', content: 'rename the widget', status: 'IN_FLIGHT',
        leaseDeadlineAt: new Date(Date.now() + 60 * 60_000), deliveredAt: anHourAgo, leaseGeneration: generation,
      },
    });

    const scoped = new Proxy(db, {
      get(target, key, receiver) {
        if (key !== 'session') return Reflect.get(target, key, receiver);
        return new Proxy(target.session, {
          get(d, k, r) {
            if (k !== 'findMany') return Reflect.get(d, k, r);
            return (args: { where?: object }) => d.findMany({ ...args, where: { ...(args?.where ?? {}), ownerId } } as never);
          },
        });
      },
    }) as unknown as PrismaService;
    const reaper = new ReaperService(scoped, realtime);
    return {
      runnerId,
      sessionId,
      sweep: () => (reaper as unknown as { sweep(): Promise<void> }).sweep(),
      session: () => db.session.findUniqueOrThrow({ where: { id: sessionId } }),
      taskStatus: async () => (await db.task.findUniqueOrThrow({ where: { id: taskId } })).status,
    };
  }
  type Run = Awaited<ReturnType<typeof silentRun>>;

  async function assertHeld(run: Run) {
    const s = await run.session();
    assert.deepEqual(
      {
        finishedAt: s.finishedAt, cancelRequestedAt: s.cancelRequestedAt, turnState: s.turnState, error: s.error,
        runnerLost: s.runnerLostAt !== null, retryArmed: s.retryAt !== null,
        leaseReserved: isTerminalResumeHandoffOwner(s.inboxLeaseOwner), held: isHeldForLostRunner(s),
        task: await run.taskStatus(),
      },
      {
        finishedAt: null, cancelRequestedAt: null, turnState: null, error: 'runner offline',
        runnerLost: true, retryArmed: true, leaseReserved: true, held: true, task: TaskStatus.IN_PROGRESS,
      },
      'held: not finished, its retry armed, its lease reserved for a claim, its task still its own',
    );
  }

  for (const provider of [AgentProvider.CLAUDE, ...GUARDED]) {
    await t.test(`a ${provider} run is held`, async () => {
      const run = await silentRun(provider);
      await run.sweep();
      await assertHeld(run);
    });
  }

  await t.test('a run whose engine was never recorded is held by the engine its provider names', async () => {
    const run = await silentRun(AgentProvider.CURSOR, { engine: null });
    await run.sweep();
    await assertHeld(run);
  });

  await t.test('the runner\'s row in another transaction\'s hands: left as it was, and held by the next sweep', async () => {
    for (const provider of GUARDED) {
      const run = await silentRun(provider);
      await sql.query('BEGIN');
      try {
        await sql.query('SELECT 1 FROM "runner" WHERE id = $1::uuid FOR NO KEY UPDATE', [run.runnerId]);
        const before = await run.session();
        await run.sweep();
        assert.deepEqual(await run.session(), before, `${provider}: neither held nor ended`);
      } finally {
        await sql.query('ROLLBACK');
      }
      await run.sweep();
      await assertHeld(run);
    }
  });

  await t.test('the claim is guarded as before: a held run goes only to a runner that declares its engine', async () => {
    for (const provider of GUARDED) {
      const run = await silentRun(provider);
      await run.sweep();
      await assertHeld(run);
      // The retry's message queued on the held run, and its runner back.
      await db.session.update({ where: { id: run.sessionId }, data: { turnState: 'QUEUED' } });
      const claim = (supportedProviders: AgentProvider[]) =>
        queue.claimSessionForRunner({ id: run.runnerId, supportedProviders });
      assert.equal(await claim([AgentProvider.CLAUDE]), null, `${provider}: not declared by the claim`);
      assert.equal((await run.session()).turnState, 'QUEUED');
      assert.equal((await claim([AgentProvider.CLAUDE, provider]))?.sessionId, run.sessionId, `${provider}: declared`);
    }
  });

  await t.test('a runner whose capabilities no longer name the engine: its run is released, as before', async () => {
    for (const provider of GUARDED) {
      const run = await silentRun(provider, { declares: [AgentProvider.CLAUDE] });
      await run.sweep();
      const s = await run.session();
      assert.ok(s.finishedAt !== null && s.runnerLostAt === null, `${provider}: released, not held`);
    }
  });
});
