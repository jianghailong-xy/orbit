/**
 * What is recorded about each hold (docs/design/parallel-landing-queue.md §3.12.7), read back with the query the trial is
 * judged by, scripts/landing-hold-figures.sql, run as it is shipped. The holds, merges and landings go through the real
 * services over PostgreSQL.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-hold-figures.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { SESSION_MERGE_BESIDE_TURN_V1, SESSION_MERGE_RECOVERY_V1, type SessionMergeResultRequest } from '@orbit/shared';

import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { after, landingHoldWorld, sha, type HoldCandidate } from '../test-support/landing-hold-world';
import { extendHold, reapLandingHolds, releaseHold, requestHold } from './landing-hold';

const URL = process.env.COORDINATOR_PG_URL;
const REPORT = readFileSync(path.resolve(__dirname, '../../../../scripts/landing-hold-figures.sql'), 'utf8');

test('the figures of each hold are recorded and read back', { skip: !URL, timeout: 300_000 }, async (t) => {
  const world = await landingHoldWorld(t, URL!, { line: true });
  const { prisma, db, side, sessions, line, judged, submitted, newProject, pass, land, holdOf, rowOf } = world;
  const realtime = new RealtimeService(db, new Proxy({}, { get: () => async () => undefined }) as never);
  const api = new RunnerApiController(
    db, { notifySessionQueued() {} } as never, realtime, {} as never, {} as never, {} as never, {} as never,
    undefined, undefined, undefined, undefined, sessions,
  );
  const lease = randomUUID();
  const { account } = world;
  const { ownerId } = account;
  const repo = world.newRepo();
  await prisma.workspace.update({ where: { id: account.workspaceId }, data: { repoUrl: repo } });
  await prisma.runner.update({
    where: { id: account.runnerId }, data: { capabilities: { push: [SESSION_MERGE_RECOVERY_V1, SESSION_MERGE_BESIDE_TURN_V1] } },
  });
  const now = new Date();

  /** The query as shipped, with psql's three variables filled in. */
  async function report(of: { repo?: string; since?: Date; until?: Date } = {}) {
    const given: Record<string, string> = {
      repo: of.repo ?? repo, since: (of.since ?? after(now, -120)).toISOString(), until: (of.until ?? after(now, 120)).toISOString(),
    };
    const sql = REPORT.replace(/:'(repo|since|until)'/g, (_, name: string) => side.escapeLiteral(given[name]!));
    const results = await side.query(sql) as unknown as Array<{ command: string; rows: Array<Record<string, never>> }>;
    const [summary, holds, delayed] = results.filter((one) => one.command === 'SELECT').map((one) => one.rows as Array<Record<string, any>>);
    assert.equal(summary!.length, 1, 'the summary is there whatever was found');
    return { summary: summary![0]!, holds: holds!, delayed: delayed! };
  }
  const judgedBy = ({ summary }: Awaited<ReturnType<typeof report>>) => [
    summary.holds, summary.catch_ups_landed_pct, summary.median_merge_wait_minutes === null ? null : Math.floor(summary.median_merge_wait_minutes),
  ];

  // ── What happens to landings and merges ───────────────────────────────────────────────────────
  const start = (c: HoldCandidate, at = new Date(), limit = 60) => world.start(c, at, limit);
  /** A catch-up that is being judged: its landing found that main had moved. */
  async function catchUp(): Promise<HoldCandidate> {
    const first = await judged(await submitted(await newProject(repo)));
    await pass(first);
    assert.equal((await rowOf(first.id)).state, 'LANDING');
    await world.targetMoved(first);
    return judged(await world.childOf(first));
  }
  async function lands(c: HoldCandidate) {
    await pass(c);
    assert.equal((await rowOf(c.id)).state, 'LANDING');
    await land(c);
    assert.equal((await rowOf(c.id)).state, 'LANDED');
  }
  const row = (id: string) => prisma.session.findUniqueOrThrow({ where: { id } });
  /** A merge asked for `ago` minutes back, in line behind the hold. Whole minutes of a wait are then exact. */
  async function waits(holdId: string, ago: number, by: 'USER' | 'AGENT' = 'USER'): Promise<string> {
    const { id } = await world.newSession(account, {
      branch: `orbit/${randomUUID().slice(0, 8)}`, isolationStatus: 'worktree', baseSha: sha(), branchSha: sha(),
      mergeDefaultTarget: 'main', inboxLeaseOwner: lease,
    });
    const asked = await sessions.mergeToMain(ownerId, id, 'main', undefined,
      by === 'USER' ? { requestedBy: 'USER', requestedById: ownerId } : { requestedBy: 'AGENT', requestedBySessionId: id, selfRequest: true });
    assert.equal((asked as { outcome: string }).outcome, 'QUEUED_BEHIND_HOLD');
    const mergeHeldAt = after(now, -ago);
    const hold = await holdOf(holdId);
    const delayed = (hold.delayed as Array<Record<string, unknown>>).map((one) => (one.id === id ? { ...one, queuedAt: mergeHeldAt.toISOString() } : one));
    assert.ok(delayed.some((one) => one.id === id), 'it is recorded as it is queued');
    await prisma.$transaction([
      prisma.session.update({ where: { id }, data: { mergeHeldAt, mergeHeldShaAskedAt: null } }),
      prisma.landingHold.update({ where: { id: holdId }, data: { delayed: delayed as never } }),
    ]);
    return id;
  }
  /** The runner takes the merge up and answers it, and the next one gets its turn. */
  async function merged(id: string, result: Partial<SessionMergeResultRequest> = {}) {
    const command = (await realtime.drainMergeRequests(account.runnerId, lease, true)).find((one) => one.sessionId === id);
    assert.ok(command, 'the heartbeat hands the merge out');
    await api.mergeResult({ id: account.runnerId } as never, id, {
      operationId: command.operationId, leaseOwner: lease, targetBranch: 'main', status: 'merged',
      sourceSha: command.pinnedSourceSha, mergedSha: sha(), targetShaBefore: sha(), ...result,
    } as SessionMergeResultRequest);
    await line.advance();
  }
  /** 90 seconds went by since it was sent, and no runner has taken it up. */
  async function notTakenUp(holdId: string, id: string) {
    const past = new Date(Date.now() - 91_000);
    await prisma.landingHold.updateMany({ where: { id: holdId, turnId: id }, data: { turnAt: past } });
    await prisma.session.update({ where: { id }, data: { mergeRequestedAt: past } });
    await line.advance();
  }
  const heartbeat = (at: Date) => prisma.runner.update({ where: { id: account.runnerId }, data: { lastHeartbeatAt: at } });
  const free = async (holdId: string) => {
    await line.advance();
    assert.equal((await holdOf(holdId)).state, 'FREE');
  };

  await t.test('a repository without a hold, and a range without one, are answered in words', async () => {
    const none = await report();
    assert.deepEqual([judgedBy(none), none.holds, none.delayed], [[0, null, null], [], []]);
    assert.match(none.summary.answer, /^No hold was ever taken in this repository, so there is nothing to judge\./);
    // Two days before the range everything below is in.
    const early = after(now, -2 * 24 * 60);
    const old = await start(await submitted(await newProject(repo)), early);
    await releaseHold(db, { ownerId, holdId: old.id, now: after(early, 5) });
    // A request nobody approved is no hold.
    const asking = await submitted(await newProject(repo));
    await requestHold(db, { ownerId, projectId: asking.project.projectId, candidateId: asking.id, requestedById: ownerId });
    const range = await report();
    assert.deepEqual([judgedBy(range), range.holds, range.delayed], [[0, null, null], [], []]);
    assert.equal(range.summary.answer, 'No hold was taken in this range, so there is nothing to judge. The repository has 1 at other times.');
    const [found] = (await report({ since: early, until: after(early, 1) })).holds;
    assert.deepEqual([found!.hold_id, found!.held_minutes, found!.rounds], [old.id, 5, 'FIRST UNDECIDED']);
    assert.equal((await report({ since: after(early, -1), until: early })).summary.holds, 0, 'the end of a range is not in it');
  });

  const seen: { holds: string[]; merges: Record<string, string> } = { holds: [], merges: {} };

  await t.test('a catch-up without a hold is in no figure', async () => {
    await lands(await catchUp());
    assert.equal((await report()).summary.catch_ups, 0);
  });

  await t.test('a hold that ends with its landing, and everything that waited for it', async () => {
    const c = await catchUp();
    const hold = await start(c);
    assert.equal(hold.state, 'HELD');
    await extendHold(db, { ownerId, holdId: hold.id });
    await extendHold(db, { ownerId, holdId: hold.id, minutes: 15 });
    const [passedOver, agents] = [await waits(hold.id, 50), await waits(hold.id, 20, 'AGENT')];
    const [cancelled, trashed, first] = [await waits(hold.id, 19), await waits(hold.id, 18), await waits(hold.id, 5)];
    await sessions.cancelQueuedMerge(ownerId, cancelled, { personId: ownerId });
    await sessions.remove(ownerId, trashed);
    // Two other projects pass their checks meanwhile and wait to land.
    const others = [await judged(await submitted(await newProject(repo))), await judged(await submitted(await newProject(repo)))];
    for (const other of others) await pass(other);

    await line.letFirst({ ownerId, holdId: hold.id, kind: 'SESSION_MERGE', id: first, allowedById: ownerId });
    await merged(first);
    let { holds: [read], delayed } = await report();
    const of = (id: string) => delayed.find((one) => one.id === id)!;
    assert.deepEqual([read!.state, read!.outcome, read!.rounds, read!.merges_delayed, read!.projects_delayed, read!.merge_now],
      ['HELD', null, 'CATCH_UP UNDECIDED', 5, 2, 1], 'while it is held');
    assert.deepEqual([of(passedOver).left, of(cancelled).left, of(trashed).left, of(first).left], ['WAITING', 'CANCELLED', 'WITHDRAWN', 'SENT']);

    await lands(c);
    await line.advance();
    assert.equal((await row(passedOver)).mergeStatus, 'pending');
    await notTakenUp(hold.id, passedOver);
    assert.equal((await row(agents)).mergeStatus, 'pending');
    ({ delayed } = await report());
    assert.deepEqual([of(passedOver).left, of(passedOver).left_at, of(passedOver).skipped], ['WAITING', null, 'NOT_CLAIMED x1'], 'its wait goes on');
    await merged(agents, { status: 'conflict', conflicts: ['a.ts'] });
    for (const other of others) {
      assert.equal((await rowOf(other.id)).state, 'LANDING');
      await land(other);
      await line.advance();
    }
    await free(hold.id);
    await merged(passedOver);

    ({ holds: [read], delayed } = await report());
    const row0 = await holdOf(hold.id);
    assert.deepEqual({ ...read, held_minutes: null }, {
      hold_id: hold.id, branch: 'refs/heads/main', project_id: c.project.projectId, approved_by_id: ownerId, approved_by: 'landing-hold',
      approved_at: row0.approvedAt, taken_at: row0.takingAt, held_at: row0.heldAt, ended_at: row0.endedAt, freed_at: row0.freedAt, held_minutes: null,
      limit_minutes: 60, extensions: 2, extended_minutes: 45, state: 'FREE', outcome: 'LANDED', reason: null, rounds: 'CATCH_UP LANDED',
      merges_delayed: 5, projects_delayed: 2, skipped: 1, merge_now: 1,
    });
    const table = (id: string) => {
      const one = of(id);
      return [one.requested_by, one.left, one.left === 'SENT' ? Math.floor(one.waited_minutes) : null, one.skipped, one.merge_now_at !== null];
    };
    assert.deepEqual([passedOver, agents, cancelled, trashed, first].map(table), [
      ['USER', 'SENT', 50, 'NOT_CLAIMED x1', false],
      ['AGENT', 'SENT', 20, null, false],
      ['USER', 'CANCELLED', null, null, false],
      ['USER', 'WITHDRAWN', null, null, false],
      ['USER', 'SENT', 5, null, true],
    ]);
    assert.deepEqual(delayed.filter((one) => one.kind === 'PROJECT_LANDING').map((one) => one.project_id).sort(),
      others.map((other) => other.project.projectId).sort());
    seen.holds.push(hold.id);
    seen.merges = { passedOver, agents, first };
  });

  await t.test('a catch-up that has to start over under its hold, and the next one that conflicts', async () => {
    const c = await catchUp();
    const hold = await start(c);
    const offline = await waits(hold.id, 40);
    await pass(c);
    await world.targetMoved(c);
    const next = await world.childOf(c);
    assert.equal((await holdOf(hold.id)).candidateId, next.id);
    await heartbeat(new Date(Date.now() - 600_000));
    await world.candidates.onPrepareCompleted({ ownerId, candidateId: next.id, outcome: 'CONFLICT', conflicts: ['a.ts'] });
    await free(hold.id);
    await heartbeat(new Date());
    await line.advance();
    await merged(offline);
    const { holds, delayed } = await report();
    const read = holds.find((one) => one.hold_id === hold.id)!;
    assert.deepEqual([read.outcome, read.reason, read.rounds, read.merges_delayed, read.projects_delayed, read.skipped, read.merge_now],
      ['FAILED', 'CONFLICT', 'CATCH_UP STARTED_OVER, CATCH_UP CONFLICT', 1, 0, 1, 0]);
    const wait = delayed.find((one) => one.id === offline)!;
    assert.deepEqual([wait.left, Math.floor(wait.waited_minutes), wait.skipped], ['SENT', 40, 'RUNNER_OFFLINE x1']);
    seen.holds.push(hold.id);
  });

  await t.test('a catch-up that outlives its hold counts by how it ends', async () => {
    const c = await catchUp();
    const hold = await start(c, new Date(), 30);
    await reapLandingHolds(db, after(hold.heldAt!, 30));
    await free(hold.id);
    const undecided = await report();
    assert.deepEqual([undecided.summary.catch_ups, undecided.summary.catch_ups_undecided], [3, 1]);
    await lands(c);
    const read = (await report()).holds.find((one) => one.hold_id === hold.id)!;
    assert.deepEqual([read.outcome, read.held_minutes, read.rounds], ['EXPIRED', 30, 'CATCH_UP LANDED']);
    seen.holds.push(hold.id);
  });

  await t.test('a first round held directly is counted apart', async () => {
    const c = await judged(await submitted(await newProject(repo)));
    const hold = await start(c, after(now, -45), 90);
    await releaseHold(db, { ownerId, holdId: hold.id, releasedById: ownerId, now });
    const read = (await report()).holds.find((one) => one.hold_id === hold.id)!;
    assert.deepEqual([read.outcome, read.held_minutes, read.limit_minutes, read.extensions, read.rounds], ['RELEASED', 45, 90, 0, 'FIRST UNDECIDED']);
    await lands(c);
    seen.holds.unshift(hold.id);
  });

  await t.test('the two figures of the trial', async () => {
    const read = await report();
    // Catch-ups under a hold: landed, started over, conflicted, landed. Waits: 5, 20, 40 and 50 minutes.
    assert.deepEqual(judgedBy(read), [4, 50, 30]);
    const { repository, since, until, catch_ups_landed_pct: _pct, median_merge_wait_minutes: _median, ...counts } = read.summary;
    assert.deepEqual([repository, since, until], [repo, after(now, -120), after(now, 120)]);
    assert.deepEqual(counts, {
      holds: 4, catch_ups: 4, catch_ups_landed: 2, catch_ups_undecided: 0, first_rounds: 1, first_rounds_landed: 1,
      merges_delayed: 6, merges_sent: 4, merges_left_unsent: 2, merges_still_waiting: 0,
      answer: '2 of 4 catch-ups landed. The median is over 4 session merges.',
    });
    assert.deepEqual(read.holds.map((one) => one.hold_id), seen.holds, 'oldest first');
    // However the repository is written; and another one has none of this.
    for (const written of [`${repo}.git`, `git@github.com:${repo.split('github.com/')[1]}.git`, `${repo.replace('acme', 'ACME')}/`]) {
      assert.deepEqual(judgedBy(await report({ repo: written })), [4, 50, 30], written);
    }
    assert.deepEqual(judgedBy(await report({ repo: world.newRepo() })), [0, null, null]);
  });

  await t.test('what was recorded stays when the sessions are gone', async () => {
    const before = await report();
    await prisma.session.deleteMany({ where: { id: { in: Object.values(seen.merges) } } });
    await line.advance();
    assert.deepEqual(await report(), before);
  });

  assert.deepEqual(world.warnings, []);
});
