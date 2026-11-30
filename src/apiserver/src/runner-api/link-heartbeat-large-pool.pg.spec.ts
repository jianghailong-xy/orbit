/**
 * A heartbeat from a runner that supervises more sessions than the old bound of 10,000, over a real PostgreSQL migrated
 * from empty. On 2026-11-29 a runner holding 65,535 open sessions had every beat refused (400 "too many supervised
 * session IDs"); the beat names every supervised session, idle ones included, so the bound is now
 * MAX_SUPERVISED_SESSIONS (link-heartbeat.ts).
 *
 * The process holds the lease of 20,000 sessions and names 15,000 more it does not hold: 35,000 ids, past PostgreSQL's
 * 32,767 bind parameters, so a read that bound each id would fail where one that takes the list as an array does not.
 *
 *   1. over the link, the first beat is accepted and reconciled in full: every id it does not hold is a lost lease,
 *      none it holds is;
 *   2. the beat that names only the 20,000 it holds is answered quietly, from the beat statement alone, once recorded;
 *   3. over HTTPS the same 35,000 ids are accepted and reconciled as over the link;
 *   4. a beat naming more than MAX_SUPERVISED_SESSIONS is still refused, over either path, with nothing written.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/link-heartbeat-large-pool.pg.spec.ts
 *
 * Not destructive: every row belongs to the account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { HttpException } from '@nestjs/common';
import { SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { RunStatus, type RunnerHeartbeatRequest, type RunnerHeartbeatResponse } from '@orbit/shared';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import type { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerHints, type HintBus } from '../realtime/runner-hints';
import { RunnerPresenceService } from '../runners/runner-presence';
import { countingPrismaClientFor } from '../test-support/counting-prisma-client';
import { WikiRepoOps } from '../wiki-worker/wiki-repo-ops';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { IntegrationJobRelay } from './integration-job-relay';
import { MAX_SUPERVISED_SESSIONS } from './link-heartbeat';
import { RunnerApiController } from './runner-api.controller';
import type { RunnerLinkContext } from './runner-link-call';
import { runnerLinkCredential } from './runner-link-token';

const URL_ = process.env.COORDINATOR_PG_URL;
const HELD = 20_000;
const NOT_HELD = 15_000;

type Answer = RunnerHeartbeatResponse & { linkHints?: { inboxSessionIds: string[]; claim: boolean } };
/** A full reconcile always names the directories to scan; a quiet answer never does (link-heartbeat.ts). */
const isFull = (answer: Answer) => 'agentDirs' in answer;
const sorted = (ids: readonly string[]) => [...ids].sort();

test('a heartbeat naming more than 10,000 supervised sessions', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  process.env.DATABASE_URL ??= url;
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const counting = countingPrismaClientFor(url);

  const bus: HintBus = {
    up: true, publish: () => undefined, subscribe: () => () => undefined, request: async () => null, close: async () => undefined,
  };
  const hints = new RunnerHints(prisma as never, 'nats://nats.invalid:4222', () => bus, Date.now, true);
  hints.onModuleInit();
  const push = { notifyEngineSignedOut: () => undefined, notifyRunnerDrainWaiting: async () => undefined };
  const realtime = new RealtimeService(prisma as unknown as PrismaService, push as never, hints);
  await realtime.onModuleInit();
  const db = counting.prisma as unknown as PrismaService;
  const door = new RunnerApiController(
    db, { notifySessionQueued: () => undefined } as never, realtime, push as never, {} as never, {} as never,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    new IntegrationJobRelay(db), undefined, undefined, undefined, undefined, new WikiRepoOps(db), undefined, undefined,
    new RunnerPresenceService(db), undefined,
  );
  t.after(async () => {
    realtime.onModuleDestroy();
    await hints.onModuleDestroy();
    await counting.prisma.$disconnect().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  // ── one account, one machine, one workspace, 20,000 idle sessions leased to one process ───────────────
  const ownerId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `large-pool-${ownerId}@runner-link.invalid`, name: 'The account owner', passwordHash: 'x' },
  });
  const token = `large-pool-${randomUUID()}`;
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: { id: runnerId, ownerId, name: 'workstation', tokenHash: sha256(token), status: 'ONLINE', lastHeartbeatAt: new Date() },
  });
  const workDir = '/home/u/src/app';
  const workspaceId = (await prisma.workspace.create({ data: { ownerId, name: 'app', runnerId, workDir, enableWorktree: true } })).id;
  const process_ = randomUUID();
  const held = Array.from({ length: HELD }, () => randomUUID());
  await prisma.session.createMany({
    data: held.map((id) => ({
      id, ownerId, creatorId: ownerId, title: 'an idle session', prompt: 'work', provider: 'claude',
      turnState: turnStateOfWord(RunStatus.AWAITING_INPUT), workspaceId, dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: false, assignedRunnerId: runnerId, numTurns: 1, inboxLeaseOwner: process_, branch: `orbit/${id.slice(0, 8)}`,
    })),
  });
  // Ids the process names but holds no lease of: no such session at all.
  const notHeld = Array.from({ length: NOT_HELD }, () => randomUUID());

  const body = (supervisedSessionIds: string[]): RunnerHeartbeatRequest => ({
    status: 'ONLINE', idleCapacity: 2, version: '0.1.240', leaseOwner: process_, supervisedSessionIds,
    agentDirProbes: [{ agentId: workspaceId, workDir, exists: true, isGitRepo: true, freeBytes: 50e9, totalBytes: 100e9 }],
  } as unknown as RunnerHeartbeatRequest);
  const link = (): RunnerLinkContext => ({
    leaseOwner: process_, requestId: null, afterSeq: null, gatewayId: 'orbit-link-gateway-1',
    admission: { credential: runnerLinkCredential(sha256(token)), ownerId },
  });
  const overLink = async (ids: string[]) => {
    counting.statements.reset();
    const answer = await door.heartbeat(
      { id: runnerId, ownerId } as never, body(ids), undefined, 'claude', 'linux', undefined, link(), {},
    ) as Answer;
    return { answer, statements: [...counting.statements.sql] };
  };
  const overHttps = async (ids: string[]) =>
    door.heartbeat(await prisma.runner.findUniqueOrThrow({ where: { id: runnerId } }) as never, body(ids), undefined, 'claude', 'linux') as Promise<Answer>;
  const lastBeatAt = async () =>
    (await sql.query(`SELECT "last_beat_at"::text AS at FROM "runner_presence" WHERE "runner_id" = $1`, [runnerId])).rows[0]?.at as string | undefined;
  const leasedCount = async () =>
    Number((await sql.query(
      `SELECT count(*) AS n FROM "session" WHERE "assigned_runner_id" = $1 AND "inbox_lease_owner" = $2`, [runnerId, process_],
    )).rows[0].n);

  const both = [...held, ...notHeld];

  await t.test(`1. over the link, a beat naming ${HELD + NOT_HELD} sessions is accepted and reconciled in full`, async () => {
    const { answer } = await overLink(both);
    assert.ok(isFull(answer), 'the first beat reconciles in full');
    assert.ok(await lastBeatAt(), 'and is recorded');
    assert.equal((answer.leaseLostSessionIds ?? []).length, NOT_HELD, 'every id the process holds no lease of is a lost lease');
    assert.deepEqual(sorted(answer.leaseLostSessionIds ?? []), sorted(notHeld));
    assert.equal(await leasedCount(), HELD, 'and no lease it holds is taken from it');
  });

  await t.test(`2. the beat naming only the ${HELD} it holds is answered from the beat statement alone, once recorded`, async () => {
    let quiet: Awaited<ReturnType<typeof overLink>> | undefined;
    for (let i = 0; i < 3 && !quiet; i += 1) {
      const beat = await overLink(held);
      assert.deepEqual(beat.answer.leaseLostSessionIds, [], 'none of the sessions it holds is lost');
      if (!isFull(beat.answer)) quiet = beat;
    }
    assert.ok(quiet, 'a beat with nothing changed is answered quietly within three beats');
    assert.equal(quiet.statements.length, 1, quiet.statements.join('\n---\n'));
    assert.match(quiet.statements[0], /^\/\* prepared \*\/\s+WITH caller AS/, 'the beat statement');
  });

  await t.test(`3. over HTTPS the same ${HELD + NOT_HELD} ids are accepted and reconciled`, async () => {
    const answer = await overHttps(both);
    assert.ok(isFull(answer), 'an HTTPS beat reconciles in full');
    assert.deepEqual(sorted(answer.leaseLostSessionIds ?? []), sorted(notHeld));
    assert.equal(await leasedCount(), HELD);
  });

  await t.test(`4. a beat naming more than ${MAX_SUPERVISED_SESSIONS} sessions is refused, with nothing written`, async () => {
    const tooMany = [...both, ...Array.from({ length: MAX_SUPERVISED_SESSIONS + 1 - both.length }, () => randomUUID())];
    const before = await lastBeatAt();
    for (const send of [() => overLink(tooMany), () => overHttps(tooMany)]) {
      await assert.rejects(send(), (error: HttpException) => {
        assert.equal(error.getStatus(), 400);
        assert.match(String(error.message), /too many supervised session IDs/);
        return true;
      });
    }
    assert.equal(await lastBeatAt(), before, 'the refused beats wrote no presence');
  });
});
