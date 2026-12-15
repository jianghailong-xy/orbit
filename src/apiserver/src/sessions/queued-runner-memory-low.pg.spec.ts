/**
 * The `runner_memory_low` queue gate (common/runner-memory-gate.ts) against a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, through the production apiserver's GET /api/sessions. What it is
 * held to:
 *
 *   (1) a session queued on a Cloud Runner whose last beat, fresh, reported less than 1 GiB available reads
 *       `runner_memory_low`;
 *   (2) the same runner with room for a turn holds nothing;
 *   (3) a reading older than a few beats holds nothing;
 *   (4) a runner that is not a Cloud Runner has no such gate, whatever its memory;
 *   (5) memory outranks capacity: a full Cloud Runner short of memory reads `runner_memory_low`.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/queued-runner-memory-low.pg.spec.ts
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { JwtService } from '@nestjs/jwt';
import { SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { toUuid } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { turnStateOfWord } from './session-turn-state';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const MINUTE = 60_000;
const MIB = 1024 * 1024;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

test('queuedReason runner_memory_low: a Cloud Runner short of memory for one more turn names it', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const jwtSecret = `queued-runner-memory-low-spec-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  let server: Apiserver | null = null;
  t.after(async () => {
    await server?.stop().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  server = await startApiserver(url, jwtSecret);

  /** An owner with one runner and workspace; `managed` makes it the owner's Cloud Runner. `memAvailable` and `readAgo`
   *  are the last beat's reading and how long ago it came. */
  async function setup(name: string, opts: { managed: boolean; memAvailable: number; readAgo?: number; maxConcurrent?: number }) {
    const ownerId = randomUUID();
    const email = `${name}-${RUN}@queued-runner-memory-low.test`;
    await db.user.create({ data: { id: ownerId, email, name, passwordHash: 'x' } });
    const runnerId = randomUUID();
    await db.runner.create({
      data: {
        id: runnerId, ownerId, name: `${name}-${RUN}`, tokenHash: sha256(randomBytes(32).toString('base64url')),
        status: 'ONLINE', lastHeartbeatAt: new Date(), maxConcurrent: opts.maxConcurrent ?? 8,
      },
    });
    const workspaceId = randomUUID();
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: `${name}-${RUN}`, enabled: true } });
    if (opts.managed) {
      await db.managedRunner.create({
        data: {
          ownerId, runnerId, clusterKey: 'queued-memory-spec', namespace: 'orbit', pvcName: `mr-data-${runnerId}`,
          desiredState: 'RUNNING', managementState: 'READY', generation: 1,
        },
      });
    }
    await db.runnerPresence.create({
      data: {
        runnerId, lastBeatAt: new Date(), linkState: 'HTTP',
        resources: {
          at: Date.now() - (opts.readAgo ?? 0),
          latest: { memTotalBytes: 8192 * MIB, memAvailableBytes: opts.memAvailable },
          samples: [],
        },
      },
    });
    const token = await jwt.signAsync({ sub: ownerId, email });
    return { ownerId, runnerId, workspaceId, token };
  }
  async function session(o: { ownerId: string; runnerId: string; workspaceId: string }, title: string, status: RunStatus) {
    const id = randomUUID();
    await db.session.create({
      data: {
        id, ownerId: o.ownerId, creatorId: o.ownerId, workspaceId: o.workspaceId, assignedRunnerId: o.runnerId, title,
        prompt: title, provider: 'claude', providerBuiltin: true, turnState: turnStateOfWord(status),
        dispatchOrigin: SessionDispatchOrigin.USER,
        ...(status === RunStatus.RUNNING
          ? { startedAt: new Date(Date.now() - 5 * MINUTE), runtimeSessionId: randomUUID(), numTurns: 1 }
          : {}),
      },
    });
    return id;
  }
  async function reason(token: string, sessionId: string): Promise<unknown> {
    const list = await call(server!, 'GET', '/api/sessions?view=open', token);
    assert.equal(list.status, 200, list.text);
    const found = (list.json as Array<Record<string, any>>).find((x) => toUuid(String(x.id)) === sessionId);
    assert.ok(found, 'the queued session is in the list');
    return found.queuedReason;
  }

  await t.test('(1) a Cloud Runner with a fresh reading below 1 GiB: runner_memory_low', async () => {
    const o = await setup('short', { managed: true, memAvailable: 700 * MIB });
    assert.equal(await reason(o.token, await session(o, 'queued on a full container', RunStatus.PENDING)), 'runner_memory_low');
  });

  await t.test('(2) the same runner with room for a turn holds nothing', async () => {
    const o = await setup('roomy', { managed: true, memAvailable: 2048 * MIB });
    assert.equal(await reason(o.token, await session(o, 'queued with room', RunStatus.PENDING)), null);
  });

  await t.test('(3) a stale reading holds nothing', async () => {
    const o = await setup('stale', { managed: true, memAvailable: 100 * MIB, readAgo: 5 * MINUTE });
    assert.equal(await reason(o.token, await session(o, 'queued on an old reading', RunStatus.PENDING)), null);
  });

  await t.test('(4) a runner that is not a Cloud Runner has no memory gate', async () => {
    const o = await setup('own-machine', { managed: false, memAvailable: 100 * MIB });
    assert.equal(await reason(o.token, await session(o, 'queued on my own machine', RunStatus.PENDING)), null);
  });

  await t.test('(5) memory outranks capacity on a full Cloud Runner', async () => {
    const o = await setup('full', { managed: true, memAvailable: 500 * MIB, maxConcurrent: 1 });
    await session(o, 'the one running turn', RunStatus.RUNNING);
    assert.equal(await reason(o.token, await session(o, 'queued behind it', RunStatus.PENDING)), 'runner_memory_low');
  });
});
