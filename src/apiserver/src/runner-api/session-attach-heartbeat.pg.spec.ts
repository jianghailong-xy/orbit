/**
 * THE ATTACH LIST IN THE HEARTBEAT ANSWER, ON POSTGRESQL (docs/design/runner-sync-at-scale.md §5.3, §6, §9 step 3).
 *
 * A runner that supervises by need (session-attach/v1) holds no supervisor for a dormant session. What makes one needed
 * without a claim — a Merge, a Commit, an end — must reach it on the next beat: the writer marks the runner changed,
 * the beat reconciles in full and answers the session in attachSessionIds, and every full answer lists it until a beat
 * names it supervised. The writers are the real SessionsService's, the beats go through the link as the gateway
 * forwards them, and the hint bus is a double that records what would go out on NATS.
 *
 *   1. a Merge, a Commit and an end on a dormant session each list it on the next beat, the reconcile stays pending
 *      while it is listed, and it stops being listed once the beat names it supervised;
 *   2. a runner that does not declare session-attach/v1 is answered no list, the same sessions waiting;
 *   3. a session whose only need is a queued turn is left out (its claim takes it over); any other reason lists it;
 *   4. a RUNNING session no process supervises is listed first, ahead of a full list of other needs (HTTPS beat).
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/session-attach-heartbeat.pg.spec.ts
 *
 * Not destructive: every row belongs to the accounts this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { PrismaClient, SessionDispatchOrigin } from '@prisma/client';
import { type RunnerHeartbeatRequest, type RunnerHeartbeatResponse, SESSION_ATTACH_V1 } from '@orbit/shared';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import type { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerHints, type HintBus } from '../realtime/runner-hints';
import { RunnerPresenceService } from '../runners/runner-presence';
import { SessionsService } from '../sessions/sessions.service';
import { IntegrationJobRelay } from './integration-job-relay';
import { RunnerApiController } from './runner-api.controller';
import type { RunnerLinkContext } from './runner-link-call';
import { runnerLinkCredential } from './runner-link-token';
import { ATTACH_SESSION_IDS_MAX } from './session-needed';

const URL_ = process.env.COORDINATOR_PG_URL;

const WITHOUT_ATTACH = 'session-orchestration-credential-v1,session-worktree-ops-v1,session-merge-recovery-v1';
const WITH_ATTACH = `${WITHOUT_ATTACH},${SESSION_ATTACH_V1}`;

type Answer = RunnerHeartbeatResponse;
/** A full reconcile always names the directories to scan; a quiet answer never does (link-heartbeat.ts). */
const isFull = (answer: Answer) => 'agentDirs' in answer;

test('the heartbeat answers what to attach', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  // RealtimeService's LISTEN connection reads it: a wake written inside a transaction reaches it at its commit.
  process.env.DATABASE_URL ??= url;
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const db = prisma as unknown as PrismaService;

  const hinted: Array<{ subject: string; message: string }> = [];
  const bus: HintBus = {
    up: true,
    publish: (subject, message) => void hinted.push({ subject, message }),
    subscribe: () => () => undefined,
    request: async () => null,
    close: async () => undefined,
  };
  const hints = new RunnerHints(prisma as never, 'nats://nats.invalid:4222', () => bus, Date.now, true);
  hints.onModuleInit();
  const push = { notifyEngineSignedOut: () => undefined, notifyRunnerDrainWaiting: async () => undefined };
  const realtime = new RealtimeService(db, push as never, hints);
  await realtime.onModuleInit();
  const queue = { notifySessionQueued: () => undefined };
  const door = new RunnerApiController(
    db, queue as never, realtime, push as never, {} as never, {} as never,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    new IntegrationJobRelay(db), undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    new RunnerPresenceService(db), undefined,
  );
  const sessions = new SessionsService(db, queue as never, realtime);
  t.after(async () => {
    realtime.onModuleDestroy();
    await hints.onModuleDestroy();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  async function machine(label: string) {
    const ownerId = randomUUID();
    await prisma.user.create({
      data: { id: ownerId, email: `attach-${label}-${ownerId}@runner-link.invalid`, name: label, passwordHash: 'x' },
    });
    const token = `attach-${randomUUID()}`;
    const runnerId = randomUUID();
    await prisma.runner.create({
      data: { id: runnerId, ownerId, name: label, tokenHash: sha256(token), status: 'ONLINE', lastHeartbeatAt: new Date() },
    });
    const workspaceId = (await prisma.workspace.create({
      data: { ownerId, name: label, runnerId, workDir: `/home/u/${label}`, enableWorktree: true },
    })).id;
    return { ownerId, runnerId, workspaceId, token };
  }
  type Machine = Awaited<ReturnType<typeof machine>>;

  /** A parked session of the runner whose lease a process gone long ago still holds: dormant. */
  const dormant = async (of: Machine, extra: Record<string, unknown> = {}, id: string = randomUUID()) => {
    await prisma.session.create({
      data: {
        id, ownerId: of.ownerId, creatorId: of.ownerId, title: 'a dormant session', prompt: 'work', provider: 'claude',
        providerBuiltin: true, workspaceId: of.workspaceId, dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: false,
        assignedRunnerId: of.runnerId, numTurns: 1, startedAt: new Date(), inboxLeaseOwner: randomUUID(),
        isolationStatus: 'worktree', branch: `orbit/${id.slice(0, 8)}`, worktreeDirty: true, ...extra,
      },
    });
    return id;
  };

  const mine = await machine('attach');
  const process_ = randomUUID();
  const supervisedBusy = await dormant(mine, { turnState: 'IN_FLIGHT', inboxLeaseOwner: process_ });
  let supervised = [supervisedBusy];
  const link = (): RunnerLinkContext => ({
    leaseOwner: process_, requestId: null, afterSeq: null, gatewayId: 'orbit-link-gateway-1',
    admission: { credential: runnerLinkCredential(sha256(mine.token)), ownerId: mine.ownerId },
  });
  const body = (): RunnerHeartbeatRequest => ({
    status: 'ONLINE', idleCapacity: 2, version: '0.1.250', leaseOwner: process_, supervisedSessionIds: supervised,
  } as unknown as RunnerHeartbeatRequest);
  const beat = async (capabilities = WITH_ATTACH): Promise<Answer> =>
    await door.heartbeat(
      { id: mine.runnerId, ownerId: mine.ownerId } as never, body(), capabilities, 'claude,codex', 'linux', undefined, link(), {},
    ) as Answer;
  /** Beats until the answer is quiet, at most four times. */
  const settle = async (capabilities = WITH_ATTACH) => {
    for (let i = 0; i < 4; i += 1) if (!isFull(await beat(capabilities))) return;
    assert.fail('still reconciling in full after four beats');
  };
  /** Waits for markRunnerChanged's CommandsHint, which goes out after the writer has returned. */
  const marked = async (from: number) => {
    const hintsSince = () => hinted.slice(from).filter((h) => h.subject === `rnr.${mine.runnerId}` && h.message === '{"hint":{"commands":{}}}');
    for (let i = 0; i < 100 && hintsSince().length === 0; i += 1) await delay(20);
    assert.ok(hintsSince().length > 0, 'the writer moved the change count and hinted the runner to beat');
  };
  /** The runner attaches it, as reclaim?ids= and the takeover do: its lease is this process's, and it is supervised. */
  const attach = async (id: string) => {
    await sql.query(`UPDATE "session" SET inbox_lease_owner = $2 WHERE id = $1`, [id, process_]);
    supervised = [...supervised, id];
  };

  await t.test('a quiet runner with nothing needed is answered no list', async () => {
    // Dormant sessions that need nothing: no list, and the beat goes quiet.
    await dormant(mine);
    await dormant(mine, { mergeStatus: 'merged' });
    const first = await beat();
    assert.ok(isFull(first), 'the first beat reconciles in full');
    assert.equal('attachSessionIds' in first, false, `nothing to attach: ${JSON.stringify(first.attachSessionIds)}`);
    await settle();
  });

  /**
   * One writer on one dormant session: the next beat lists it, the reconcile stays pending while it is listed, and the
   * beat that names it supervised ends it.
   */
  const listedUntilSupervised = async (id: string, write: () => Promise<unknown>) => {
    const from = hinted.length;
    await write();
    await marked(from);
    const next = await beat();
    assert.ok(isFull(next), 'the mark makes the next beat reconcile in full');
    assert.deepEqual(next.attachSessionIds, [id], 'and it names the dormant session to attach');
    const again = await beat();
    assert.ok(isFull(again), 'a list left the reconcile pending: the next beat is full too');
    assert.deepEqual(again.attachSessionIds, [id], 'and lists it again, as nobody supervises it yet');
    await attach(id);
    const after = await beat();
    assert.ok(isFull(after), 'the supervised set changed');
    assert.equal('attachSessionIds' in after, false, `supervised, it is no longer listed: ${JSON.stringify(after.attachSessionIds)}`);
    assert.deepEqual(after.leaseLostSessionIds, [], 'and its lease is the process\'s');
  };

  await t.test('a Merge on a dormant session lists it until it is supervised', async () => {
    const id = await dormant(mine);
    await listedUntilSupervised(id, () => sessions.mergeToMain(mine.ownerId, id));
    // The merge reaches its supervisor on the next beats, as it does today.
    const handed = await beat();
    assert.ok(handed.mergeRequests?.some((m) => m.sessionId === id), 'the merge drains to the process that now holds the lease');
    await sql.query(`UPDATE "session" SET merge_status = 'merged', merged_source_sha = $2 WHERE id = $1`, [id, 'e'.repeat(40)]);
    await settle();
  });

  await t.test('a Commit on a dormant session lists it until it is supervised', async () => {
    const id = await dormant(mine);
    await listedUntilSupervised(id, () => sessions.commitWorktree(mine.ownerId, id));
    const handed = await beat();
    assert.ok(handed.commitRequests?.some((c) => c.sessionId === id), 'the commit drains to the process that now holds the lease');
    await sql.query(
      `UPDATE "session" SET commit_status = NULL, commit_operation_id = NULL, commit_operation_owner = NULL WHERE id = $1`, [id]);
    await settle();
  });

  await t.test('an end on a dormant session lists it until it is supervised', async () => {
    const id = await dormant(mine);
    await listedUntilSupervised(id, async () => assert.equal(await sessions.cancel(mine.ownerId, id), true));
    const handed = await beat();
    assert.ok(handed.cancelSessionIds.includes(id), 'the end reaches the supervisor, as it does today');
    // Its supervisor finalizes it, and the set lets go of it.
    await sql.query(`UPDATE "session" SET turn_state = NULL, finished_at = now() - interval '10 minutes' WHERE id = $1`, [id]);
    supervised = supervised.filter((s) => s !== id);
  });

  await t.test('a list alone keeps the reconcile pending', async () => {
    // A need nothing else in the answer carries: a background job a process gone long ago left running. Nothing marks
    // it, so the next change in the supervised set is what reconciles in full; the list then keeps it full.
    const id = await dormant(mine, { runningBgJobs: ['bgj_left_running'] });
    const filler = await dormant(mine);
    await attach(filler);
    const next = await beat();
    assert.ok(isFull(next));
    assert.deepEqual(next.attachSessionIds, [id]);
    assert.deepEqual(next.mergeRequests ?? [], []);
    assert.deepEqual(next.commitRequests ?? [], []);
    assert.deepEqual(next.cancelSessionIds, []);
    assert.ok(isFull(await beat()), 'nothing else is in flight: the list is what keeps the next beat full');
    await attach(id);
    assert.equal('attachSessionIds' in await beat(), false);
    await settle();
  });

  await t.test('a runner without session-attach/v1 is answered no list', async () => {
    const waiting = await dormant(mine, { cancelRequestedAt: new Date() });
    const older = await beat(WITHOUT_ATTACH);
    assert.ok(isFull(older), 'the headers changed: the beat reconciles in full');
    assert.equal('attachSessionIds' in older, false, `no list: ${JSON.stringify(older.attachSessionIds)}`);
    const capable = await beat(WITH_ATTACH);
    assert.deepEqual(capable.attachSessionIds, [waiting], 'the same session, to a runner that declares it');
    await sql.query(`UPDATE "session" SET turn_state = NULL, finished_at = now() - interval '10 minutes' WHERE id = $1`, [waiting]);
  });

  await t.test('a session whose only need is a queued turn is left out of the list', async () => {
    const queued = await dormant(mine, { turnState: 'QUEUED' });
    const pending = await dormant(mine);
    await prisma.conversationTurn.create({
      data: { sessionId: pending, seq: 1, clientTurnId: randomUUID(), content: 'hi', status: 'PENDING' },
    });
    // Each queued session with one more reason of P is listed.
    const withMerge = await dormant(mine, { turnState: 'QUEUED', mergeStatus: 'pending' });
    const withEnd = await dormant(mine, { turnState: 'QUEUED', cancelRequestedAt: new Date() });
    const withJob = await dormant(mine, { turnState: 'QUEUED', runningBgJobs: ['bgj_x'] });
    const withApproval = await dormant(mine, { turnState: 'QUEUED' });
    await prisma.approval.create({ data: { sessionId: withApproval, toolName: 'Bash', input: {}, status: 'PENDING' } });
    const wanted = [withMerge, withEnd, withJob, withApproval].sort();
    const answer = await beat();
    const listed = [...(answer.attachSessionIds ?? [])].sort();
    assert.equal(listed.includes(queued), false, 'a QUEUED turn alone is not listed');
    assert.equal(listed.includes(pending), false, 'a PENDING conversation turn alone is not listed');
    assert.deepEqual(listed.filter((id) => wanted.includes(id)), wanted, 'with any other reason it is listed');
    // P itself is unchanged: scope=needed still reads queued sessions (session-needed.pg.spec.ts).
    for (const id of [queued, pending, withMerge, withEnd, withJob, withApproval]) {
      await sql.query(`UPDATE "session" SET turn_state = NULL, finished_at = now() - interval '10 minutes' WHERE id = $1`, [id]);
    }
  });

  await t.test('a RUNNING session nobody supervises is listed first, ahead of a full list (HTTPS)', async () => {
    const other = await machine('cap');
    const row = await prisma.runner.findUniqueOrThrow({ where: { id: other.runnerId } });
    const process2 = randomUUID();
    // More needs than one list holds, every one with an id that sorts before the RUNNING session's.
    for (let i = 0; i < ATTACH_SESSION_IDS_MAX + 5; i += 1) {
      await dormant(other, { cancelRequestedAt: new Date() }, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    }
    const running = await dormant(other, { turnState: 'IN_FLIGHT' }, `ffffffff-0000-4000-8000-${randomUUID().slice(-12)}`);
    const https = (capabilities: string, supervisedIds: string[]) => door.heartbeat(
      row as never, { status: 'ONLINE', leaseOwner: process2, supervisedSessionIds: supervisedIds } as never,
      capabilities, 'claude,codex', 'linux',
    ) as Promise<Answer>;
    const answer = await https(WITH_ATTACH, []);
    assert.equal(answer.attachSessionIds?.length, ATTACH_SESSION_IDS_MAX, 'one list is at most 200');
    assert.equal(answer.attachSessionIds?.[0], running, 'the RUNNING session leads it');
    const held = await https(WITH_ATTACH, [running]);
    assert.equal(held.attachSessionIds?.includes(running), false, 'supervised, it is left out');
    assert.equal(held.attachSessionIds?.length, ATTACH_SESSION_IDS_MAX);
    assert.equal('attachSessionIds' in await https(WITHOUT_ATTACH, []), false, 'and an older runner gets no list');
  });
});
