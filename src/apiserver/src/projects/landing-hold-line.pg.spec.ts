/**
 * What waits for a held branch, and how it goes in afterwards (docs/landing-hold-design.md R6 and R7,
 * docs/design/parallel-landing-queue.md §3.12.2 and §3.12.3), through the real session, candidate, relay, heartbeat and
 * runner-report services over PostgreSQL. How a hold starts and ends is landing-hold.pg.spec.ts's.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-hold-line.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { Prisma } from '@prisma/client';
import {
  RunStatus, SESSION_MERGE_BESIDE_TURN_V1, SESSION_MERGE_RECOVERY_V1, type MergeRecovery, type QueuedBehindHoldAnswer, type SessionMergeResultRequest,
} from '@orbit/shared';

import type { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { settleQueuedCommit } from '../sessions/queued-merge';
import { SESSION_MOVE_V1 } from '../sessions/session-move';
import { landingHoldWorld, sha, type HoldAccount, type HoldCandidate } from '../test-support/landing-hold-world';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { WatchEvaluatorService } from '../watches/watch-evaluator.service';
import { WatchesService } from '../watches/watches.service';
import { approveHold, releaseHold, requestHold } from './landing-hold';
import { candidateHolds, landingHoldDtos, personReading } from './landing-hold-view';

const URL = process.env.COORDINATOR_PG_URL;
const [BASE, QUEUED, NEWER, NEWEST] = [sha(), sha(), sha(), sha()];
const seconds = (count: number) => new Date(Date.now() + count * 1000);

test('what waits for a held branch goes in afterwards, one at a time', { skip: !URL, timeout: 600_000 }, async (t) => {
  const world = await landingHoldWorld(t, URL!, { line: true });
  const { prisma, db, sessions, line, notices, judged, submitted, newProject, pass, land, holdOf, rowOf } = world;
  const realtime = new RealtimeService(db, new Proxy({}, { get: () => async () => undefined }) as never);
  const api = new RunnerApiController(
    db, { notifySessionQueued() {} } as never, realtime, {} as never, {} as never, {} as never, {} as never,
    undefined, undefined, undefined, undefined, sessions,
  );
  const lease = randomUUID();

  /** An account with a session agent on a repository whose main is held by a landing that is still being judged. */
  async function held(options: { hold?: boolean } = {}) {
    const account = await world.newAccount();
    const repo = world.newRepo();
    // The agent has the repository over SSH, the project over HTTPS: one repository.
    await prisma.workspace.update({
      where: { id: account.workspaceId }, data: { repoUrl: `git@github.com:${repo.split('github.com/')[1]}.git` },
    });
    await prisma.runner.update({ where: { id: account.runnerId }, data: { capabilities: { push: [SESSION_MERGE_RECOVERY_V1, SESSION_MERGE_BESIDE_TURN_V1, SESSION_MOVE_V1] } } });
    const holder = await judged(await submitted(await newProject(repo, account)));
    const hold = options.hold === false ? null : await world.start(holder, new Date());
    if (hold) assert.equal(hold.state, 'HELD');
    return { account, repo, holder, hold: hold! };
  }
  type Scene = Awaited<ReturnType<typeof held>>;

  /** A session with a worktree branch whose tip is QUEUED. */
  const session = (account: HoldAccount, data: Partial<Prisma.SessionUncheckedCreateInput> = {}) => world.newSession(account, {
    branch: `orbit/${randomUUID().slice(0, 8)}`, isolationStatus: 'worktree', baseSha: BASE, branchSha: QUEUED,
    mergeDefaultTarget: 'main', branchCommits: [commit(QUEUED, -60)], inboxLeaseOwner: lease, ...data,
  });
  const commit = (of: string, at: number) => ({ sha: of, subject: 'work', committedAt: seconds(at).toISOString() });
  const row = (id: string) => prisma.session.findUniqueOrThrow({ where: { id } });
  const summary = async (account: HoldAccount, id: string) => sessions.get(account.ownerId, id);
  /** The Merge button. */
  const merge = (account: HoldAccount, id: string, target: string | undefined = 'main') =>
    sessions.mergeToMain(account.ownerId, id, target, undefined, { requestedBy: 'USER', requestedById: account.ownerId });
  /** `session_merge`, called from session `by`. */
  const agentMerge = (account: HoldAccount, id: string, by: string, waitSeconds?: number) =>
    sessions.mergeToMain(account.ownerId, id, 'main', waitSeconds, { requestedBy: 'AGENT', requestedBySessionId: by, selfRequest: by === id });
  const waits = (answer: unknown): QueuedBehindHoldAnswer => {
    assert.equal((answer as QueuedBehindHoldAnswer).outcome, 'QUEUED_BEHIND_HOLD', JSON.stringify(answer));
    return answer as QueuedBehindHoldAnswer;
  };
  /** The runner's next report of the branch, which confirms the commit each merge was queued with. */
  const reported = async (...ids: string[]) => { for (const id of ids) await settleQueuedCommit(db, id, seconds(11)); };
  const release = (scene: Scene) => releaseHold(db, { ownerId: scene.account.ownerId, holdId: scene.hold.id });
  /** The runner of this account takes the merge up and answers it. */
  async function runnerMerges(account: HoldAccount, id: string, result: Partial<SessionMergeResultRequest> = {}) {
    const command = (await realtime.drainMergeRequests(account.runnerId, lease, true)).find((one) => one.sessionId === id);
    assert.ok(command, 'the heartbeat hands the merge out');
    await api.mergeResult({ id: account.runnerId } as never, id, {
      operationId: command.operationId, leaseOwner: lease, targetBranch: 'main', status: 'merged',
      sourceSha: command.pinnedSourceSha ?? QUEUED, mergedSha: sha(), targetShaBefore: BASE, ...result,
    } as SessionMergeResultRequest);
    await line.advance();
    return command;
  }
  const pendingOf = async (account: HoldAccount) =>
    (await prisma.session.findMany({ where: { ownerId: account.ownerId, mergeStatus: 'pending' }, select: { id: true } })).map((one) => one.id);
  const told = (personId: string) => notices.filter((one) => one.personId === personId).map(({ title, message }) => `${title}: ${message}`);
  /** What Orbit itself said to a session about a merge that waited. */
  const wokenWith = async (id: string) => (await prisma.conversationTurn.findMany({
    where: { sessionId: id, clientTurnId: { startsWith: 'merge-queue:v1:' } }, orderBy: { seq: 'asc' },
  })).map((turn) => turn.content);

  await t.test('a session merge waits, and goes in with the commit it had when it was queued', async () => {
    const scene = await held();
    const { account } = scene;
    const { id } = await session(account);
    const answer = waits(await merge(account, id));
    assert.deepEqual([answer.ok, answer.sessionId, answer.holdId, answer.branch, answer.position, answer.sourceSha, answer.newerCommits],
      [true, id, scene.hold.id, 'main', 1, QUEUED, 0]);
    assert.equal(answer.heldUntil, scene.hold.expiresAt!.toISOString());
    assert.equal(answer.heldFor, 'hold', 'the title of the task the branch is held for');

    const waiting = await row(id);
    assert.deepEqual([waiting.mergeStatus, waiting.mergeOperationId, waiting.mergeHeldTarget], [null, null, 'main'], 'it is not a pending merge');
    assert.equal((await realtime.drainMergeRequests(account.runnerId, lease, true)).length, 0, 'and no runner is given it');
    waits(await merge(account, id));
    assert.equal((await row(id)).mergeHeldAt!.getTime(), waiting.mergeHeldAt!.getTime(), 'pressing again keeps its place');

    // Two commits after it was queued.
    await reported(id);
    await prisma.session.update({ where: { id }, data: {
      branchSha: NEWEST, branchCommits: [commit(NEWEST, 30), commit(NEWER, 20), commit(QUEUED, -60)],
    } });
    const shown = (await summary(account, id)) as unknown as { queuedMerge: { sourceSha: string; newerCommits: number; position: number; holdState: string } };
    assert.deepEqual([shown.queuedMerge.sourceSha, shown.queuedMerge.newerCommits, shown.queuedMerge.position, shown.queuedMerge.holdState],
      [QUEUED, 2, 1, 'HELD']);

    await line.advance();
    assert.equal((await row(id)).mergeHeldAt !== null, true, 'nothing goes in while the branch is held');
    await release(scene);
    await line.advance();
    assert.deepEqual([(await row(id)).mergeStatus, (await row(id)).mergeHeldAt], ['pending', null]);
    const command = await runnerMerges(account, id);
    assert.equal(command.pinnedSourceSha, QUEUED);
    const after = await row(id);
    assert.deepEqual([after.mergeStatus, after.mergedSourceSha, after.branchMerged], ['merged', QUEUED, false], 'the two later commits stay on the branch');
    assert.deepEqual([(await holdOf(scene.hold.id)).state], ['FREE']);
    assert.equal(told(account.ownerId).filter((one) => one.startsWith('Merged into main')).length, 1, 'whoever pressed is told once');
    assert.deepEqual(await wokenWith(id), [], 'the session did not ask, so it is not woken');
  });

  await t.test('newer commits are taken in on request, and the merge keeps its place', async () => {
    const scene = await held();
    const { account } = scene;
    const [first, second] = [await session(account), await session(account)];
    await merge(account, first.id);
    await merge(account, second.id);
    await reported(first.id, second.id);
    const queuedAt = (await row(first.id)).mergeHeldAt!.getTime();
    await prisma.session.update({ where: { id: first.id }, data: { branchSha: NEWER, branchCommits: [commit(NEWER, 0), commit(QUEUED, -60)] } });
    const { queuedMerge } = await sessions.includeNewerCommits(account.ownerId, first.id, { personId: account.ownerId });
    assert.deepEqual([queuedMerge!.sourceSha, queuedMerge!.newerCommits, queuedMerge!.position], [NEWER, 0, 1]);
    assert.equal((await row(first.id)).mergeHeldAt!.getTime(), queuedAt);
    await reported(first.id);
    await release(scene);
    await line.advance();
    assert.deepEqual(await pendingOf(account), [first.id], 'it is still first');
    assert.equal((await runnerMerges(account, first.id)).pinnedSourceSha, NEWER);
    assert.equal((await row(first.id)).branchMerged, true);
    assert.equal((await runnerMerges(account, second.id)).pinnedSourceSha, QUEUED);
  });

  await t.test('several go in one at a time in request order, and one that conflicts does not stop the rest', async () => {
    const scene = await held();
    const { account } = scene;
    const all = [await session(account), await session(account), await session(account)];
    // Asked for in another order than they were created in.
    const order = [all[2]!.id, all[0]!.id, all[1]!.id];
    for (const [index, id] of order.entries()) assert.equal(waits(await merge(account, id)).position, index + 1);
    await reported(...order);
    await release(scene);
    assert.equal((await holdOf(scene.hold.id)).state, 'DRAINING', 'the branch is not free while something waits');
    await line.advance();
    for (const [index, id] of order.entries()) {
      assert.deepEqual(await pendingOf(account), [id], `turn ${index + 1} is the only one under way`);
      await line.advance();
      assert.deepEqual(await pendingOf(account), [id], 'and another pass starts no other');
      await runnerMerges(account, id, index === 1 ? { status: 'conflict', conflicts: ['a.ts'] } : {});
    }
    assert.deepEqual(await Promise.all(order.map(async (id) => (await row(id)).mergeStatus)), ['merged', 'conflict', 'merged']);
    assert.equal((await holdOf(scene.hold.id)).state, 'FREE');
    assert.equal(told(account.ownerId).filter((one) => one.startsWith('Merge conflict with main')).length, 1, 'whoever asked for it is told');
  });

  await t.test('one no runner takes up in 90 seconds is passed over, keeps its place, and goes in later', async () => {
    const scene = await held();
    const { account } = scene;
    const [slow, next] = [await session(account), await session(account)];
    await merge(account, slow.id);
    await merge(account, next.id);
    const queuedAt = (await row(slow.id)).mergeHeldAt!.getTime();
    await reported(slow.id, next.id);
    await release(scene);
    await line.advance();
    await line.advance(seconds(85));
    assert.deepEqual(await pendingOf(account), [slow.id], 'it has 90 seconds');
    // The runner is there all the while; it has not taken the merge up.
    await prisma.runner.update({ where: { id: account.runnerId }, data: { lastHeartbeatAt: seconds(91) } });
    await line.advance(seconds(91));
    assert.deepEqual(await pendingOf(account), [next.id]);
    const back = await row(slow.id);
    assert.deepEqual([back.mergeStatus, back.mergeHeldAt!.getTime(), back.mergeHeldSkippedReason, back.mergeHeldSha],
      [null, queuedAt, 'NOT_CLAIMED', QUEUED]);
    assert.deepEqual(told(account.ownerId), [
      'Merge into main is still waiting: “session” was passed over because no machine took it up within 90 seconds. It keeps its place and Orbit tries it again.',
    ]);
    await runnerMerges(account, next.id);
    assert.equal((await holdOf(scene.hold.id)).state, 'FREE', 'it does not keep the branch');
    await line.advance();
    assert.deepEqual(await pendingOf(account), [slow.id], 'and is tried again after the line');
    await runnerMerges(account, slow.id);
    assert.equal((await row(slow.id)).mergeStatus, 'merged');
  });

  /** 90 seconds went by since this merge was sent, and no runner has taken it up. */
  async function lapse(scene: Scene, id: string) {
    await prisma.landingHold.updateMany({ where: { id: scene.hold.id, turnId: id }, data: { turnAt: seconds(-91) } });
    await prisma.session.update({ where: { id }, data: { mergeRequestedAt: seconds(-91) } });
  }
  const passedOver = (said: Array<string | null>) => said.filter((one) => one?.includes('passed over')).length;

  await t.test('one sent after the line and never taken up goes back to its place, and does not keep the others out', async () => {
    const scene = await held();
    const { account } = scene;
    const [dead, next] = [await session(account), await session(account)];
    await merge(account, dead.id);
    await merge(account, next.id);
    const queuedAt = (await row(dead.id)).mergeHeldAt!.getTime();
    await reported(dead.id, next.id);
    await release(scene);
    await line.advance();
    await lapse(scene, dead.id);
    await line.advance();
    assert.deepEqual(await pendingOf(account), [next.id]);
    await lapse(scene, next.id);
    await line.advance();
    assert.equal((await holdOf(scene.hold.id)).state, 'FREE', 'both were passed over in the line');
    assert.deepEqual(await pendingOf(account), [dead.id], 'the one asked for first is tried first');

    await line.advance();
    assert.deepEqual(await pendingOf(account), [dead.id], 'it has 90 seconds here too');
    await lapse(scene, dead.id);
    await line.advance();
    assert.deepEqual(await pendingOf(account), [next.id], 'then the next one goes');
    const back = await row(dead.id);
    assert.deepEqual([back.mergeStatus, back.mergeOperationId, back.mergeHeldAt?.getTime(), back.mergeHeldSkippedReason, back.mergeHeldSha],
      [null, null, queuedAt, 'NOT_CLAIMED', QUEUED], 'and it keeps its place and its commit');

    // Each is tried once before either is tried again.
    await lapse(scene, next.id);
    await line.advance();
    assert.deepEqual(await pendingOf(account), [dead.id]);
    await lapse(scene, dead.id);
    await line.advance();
    assert.deepEqual(await pendingOf(account), [next.id]);
    assert.equal(passedOver(told(account.ownerId)), 2, 'whoever asked is told once for each, however often it is tried');

    await runnerMerges(account, next.id);
    assert.deepEqual(await pendingOf(account), [dead.id]);
    assert.equal((await runnerMerges(account, dead.id)).pinnedSourceSha, QUEUED);
    assert.deepEqual([(await row(next.id)).mergeStatus, (await row(dead.id)).mergeStatus], ['merged', 'merged']);
    assert.equal((await row(dead.id)).mergeHeldSkippedAt, null, 'nothing is left of it on the session');
  });

  await t.test('whoever asked is told the first time also when that is after the line, and it is not sent again in the same pass', async () => {
    const scene = await held();
    const { account } = scene;
    const { id } = await session(account);
    waits(await agentMerge(account, id, id));
    await reported(id);
    // As when the repository is taken off the switch: its hold is over, and nobody passed the merge over.
    await prisma.landingHold.update({ where: { id: scene.hold.id }, data: { state: 'FREE', outcome: 'RELEASED', endedAt: new Date(), freedAt: new Date() } });
    await line.advance();
    assert.deepEqual([await pendingOf(account), await wokenWith(id)], [[id], []]);
    for (const attempt of [1, 2]) {
      await lapse(scene, id);
      await line.advance();
      assert.deepEqual(await pendingOf(account), [], `attempt ${attempt} is over`);
      assert.equal(passedOver(await wokenWith(id)), 1);
      await line.advance();
      assert.deepEqual(await pendingOf(account), [id]);
    }
    assert.equal(told(account.ownerId).length, 0, 'the agent asked, so the person is not told');
  });

  await t.test('one whose machine is offline is passed over once, and goes in when the machine is back', async () => {
    const scene = await held();
    const { account } = scene;
    const { id } = await session(account);
    await merge(account, id);
    await reported(id);
    await release(scene);
    const seen = async (at: Date) => { await prisma.runner.update({ where: { id: account.runnerId }, data: { lastHeartbeatAt: at } }); };
    await seen(seconds(-600));
    await line.advance();
    await line.advance();
    assert.deepEqual([(await row(id)).mergeHeldSkippedReason, (await holdOf(scene.hold.id)).state], ['RUNNER_OFFLINE', 'FREE']);
    assert.equal(told(account.ownerId).length, 1);
    await seen(new Date());
    await line.advance();
    assert.deepEqual(await pendingOf(account), [id]);
    await runnerMerges(account, id);
  });

  await t.test('a second project goes on being checked, waits, and lands after the hold', async () => {
    const scene = await held();
    const other = await judged(await submitted(await newProject(scene.repo, scene.account)));
    const { id } = await session(scene.account);
    await merge(scene.account, id);
    await reported(id);
    await pass(other);
    assert.equal((await rowOf(other.id)).state, 'QUEUED_TO_LAND', 'checked and judged while the branch is held');
    await line.advance();
    assert.equal((await rowOf(other.id)).state, 'QUEUED_TO_LAND');
    await release(scene);
    await line.advance();
    assert.equal((await rowOf(other.id)).state, 'QUEUED_TO_LAND', 'the merge asked for first goes first');
    await runnerMerges(scene.account, id);
    assert.equal((await rowOf(other.id)).state, 'LANDING');
    await land(other);
    await line.advance();
    assert.deepEqual([(await rowOf(other.id)).state, (await holdOf(scene.hold.id)).state], ['LANDED', 'FREE']);
  });

  await t.test('a landing no runner takes up in 90 seconds goes back to its place and lands later', async () => {
    const scene = await held();
    const other = await judged(await submitted(await newProject(scene.repo, scene.account)));
    await pass(other);
    const { queuedToLandAt } = await rowOf(other.id);
    await release(scene);
    await line.advance();
    assert.equal((await rowOf(other.id)).state, 'LANDING');
    await line.advance(seconds(91));
    const back = await rowOf(other.id);
    assert.deepEqual([back.state, back.queuedToLandAt], ['QUEUED_TO_LAND', queuedToLandAt]);
    assert.equal((await holdOf(scene.hold.id)).state, 'FREE');
    assert.equal(told(scene.account.ownerId).filter((one) => one.startsWith('Merge into main is still waiting')).length, 1);
    await world.candidates.promoteQueue(back.serialKey);
    assert.equal((await rowOf(other.id)).state, 'LANDING');
    // A second landing job, which is the one that counts from now on.
    const jobs = await prisma.projectIntegrationJob.findMany({
      where: { landingId: back.landingId, kind: 'LAND_CANDIDATE' }, orderBy: { generation: 'asc' }, select: { generation: true, state: true },
    });
    assert.deepEqual(jobs, [{ generation: 1, state: 'CANCELLED' }, { generation: 2, state: 'QUEUED' }]);
    await world.candidates.reconcileCandidateJobs(seconds(3600));
    assert.equal((await rowOf(other.id)).state, 'LANDING', 'the cancelled one does not end the landing');
  });

  await t.test('the holder lands first, also behind an earlier number', async () => {
    const scene = await held();
    const other = await judged(await submitted(await newProject(scene.repo, scene.account)));
    await pass(other);
    await pass(scene.holder);
    const [first, second] = [await rowOf(other.id), await rowOf(scene.holder.id)];
    assert.ok(first.queuedToLandAt! < second.queuedToLandAt!);
    assert.deepEqual([first.state, second.state], ['QUEUED_TO_LAND', 'LANDING']);
    await land(scene.holder);
    await line.advance();
    assert.deepEqual([(await rowOf(scene.holder.id)).state, (await rowOf(other.id)).state], ['LANDED', 'LANDING']);
    const hold = await holdOf(scene.hold.id);
    assert.deepEqual([hold.state, hold.outcome], ['DRAINING', 'LANDED']);
    await land(other);
    await line.advance();
    assert.equal((await holdOf(scene.hold.id)).state, 'FREE');
  });

  await t.test('another branch, repository or account does not wait', async () => {
    const scene = await held();
    const { account } = scene;
    const elsewhere = await session(account);
    await merge(account, elsewhere.id, 'release');
    assert.equal((await row(elsewhere.id)).mergeStatus, 'pending', 'another branch');

    const other = await held({ hold: false });
    const same = await session(other.account);
    await merge(other.account, same.id);
    assert.equal((await row(same.id)).mergeStatus, 'pending', 'another repository');

    const theirs = await world.newAccount();
    await prisma.workspace.update({ where: { id: theirs.workspaceId }, data: { repoUrl: scene.repo } });
    const [their, landing] = [await session(theirs), await judged(await submitted(await newProject(scene.repo, theirs)))];
    await merge(theirs, their.id);
    assert.equal((await row(their.id)).mergeStatus, 'pending', 'another account');
    await pass(landing);
    assert.equal((await rowOf(landing.id)).state, 'LANDING', 'nor does its landing');
  });

  await t.test('a merge that names no branch waits until the runner has named it', async () => {
    const scene = await held();
    const { account } = scene;
    const [toMain, toMaster] = [await session(account, { mergeDefaultTarget: null }), await session(account, { mergeDefaultTarget: null })];
    for (const { id } of [toMain, toMaster]) {
      const answer = waits(await sessions.mergeToMain(account.ownerId, id, undefined, undefined, { requestedBy: 'USER', requestedById: account.ownerId }));
      assert.equal(answer.branch, null);
    }
    await reported(toMain.id, toMaster.id);
    await line.advance();
    assert.deepEqual(await pendingOf(account), [], 'neither goes before it is known where');
    const names = async (id: string, defaultMergeTarget: string) => {
      const turnId = randomUUID();
      await prisma.conversationTurn.create({ data: {
        id: turnId, sessionId: id, seq: 50, clientTurnId: `message:${turnId}`, kind: 'message', content: 'work', status: 'IN_FLIGHT', deliveredAt: new Date(),
      } });
      await prisma.session.update({ where: { id }, data: { turnState: 'IN_FLIGHT' } });
      await api.turnComplete({ id: account.runnerId } as never, id,
        { turnId, leaseOwner: lease, status: RunStatus.SUCCEEDED, isolationStatus: 'worktree', defaultMergeTarget } as never);
    };
    await names(toMain.id, 'main');
    await names(toMaster.id, 'master');
    await line.advance();
    assert.deepEqual(await pendingOf(account), [toMaster.id], 'the one that goes to another branch goes at once');
    assert.equal((await row(toMain.id)).mergeHeldAt !== null, true, 'the one that goes to the held branch keeps waiting');
    await runnerMerges(account, toMaster.id, { targetBranch: 'master' });
    await release(scene);
    await line.advance();
    assert.deepEqual(await pendingOf(account), [toMain.id]);
    await runnerMerges(account, toMain.id);
  });

  await t.test('a session in the trash or on another machine leaves the line, and a completed one still merges', async () => {
    const scene = await held();
    const { account } = scene;
    const secondWorkspace = await prisma.workspace.create({ data: {
      ownerId: account.ownerId, runnerId: account.runnerId, name: 'second', enabled: true, workDir: '/srv/second', repoUrl: scene.repo,
    } });
    await reconcileMachineFromWorkspace(prisma, secondWorkspace.id);
    const secondRunner = await prisma.runner.create({ data: { ownerId: account.ownerId, name: 'second', tokenHash: randomUUID() } });
    const [trashed, moved, elsewhere, completed] = [
      await session(account), await session(account, { finishedAt: new Date() }), await session(account), await session(account, { finishedAt: new Date() }),
    ];
    for (const { id } of [trashed, moved, elsewhere, completed]) await merge(account, id);
    await reported(trashed.id, moved.id, elsewhere.id, completed.id);
    await sessions.remove(account.ownerId, trashed.id);
    await sessions.move(account.ownerId, moved.id, { workspaceId: secondWorkspace.id } as never);
    await sessions.complete(account.ownerId, completed.id);
    assert.deepEqual([(await row(trashed.id)).mergeHeldAt, (await row(moved.id)).mergeHeldAt], [null, null]);
    // Found on another machine when its turn comes, however it got there.
    await prisma.session.update({ where: { id: elsewhere.id }, data: { assignedRunnerId: secondRunner.id } });
    await release(scene);
    await line.advance();
    assert.deepEqual(await pendingOf(account), [completed.id]);
    assert.deepEqual([(await row(elsewhere.id)).mergeHeldAt, (await row(elsewhere.id)).mergeStatus], [null, null]);
    await runnerMerges(account, completed.id);
    const done = await row(completed.id);
    assert.deepEqual([done.mergeStatus, done.completedAt !== null], ['merged', true]);
    assert.equal((await holdOf(scene.hold.id)).state, 'FREE');
  });

  await t.test('a waiting merge can be cancelled, by whoever asked and by nobody else', async () => {
    const scene = await held();
    const { account } = scene;
    const [asker, stranger, target] = [await session(account), await session(account), await session(account)];
    waits(await agentMerge(account, target.id, asker.id));
    await assert.rejects(sessions.cancelQueuedMerge(account.ownerId, target.id, { sessionId: stranger.id }), /Only the session that asked/);
    assert.deepEqual(await sessions.cancelQueuedMerge(account.ownerId, target.id, { sessionId: asker.id }), { ok: true, cancelled: true });
    assert.equal((await row(target.id)).mergeHeldAt, null);
    await assert.rejects(sessions.cancelQueuedMerge(account.ownerId, target.id, { personId: account.ownerId }), /No merge of this session is waiting/);
    await merge(account, target.id);
    await sessions.cancelQueuedMerge(account.ownerId, target.id, { personId: account.ownerId });
    await release(scene);
    await line.advance();
    assert.deepEqual([await pendingOf(account), (await holdOf(scene.hold.id)).state], [[], 'FREE']);
    assert.deepEqual([told(account.ownerId), await wokenWith(asker.id)], [[], []], 'nobody is told about a merge taken back');
  });

  await t.test('a session accepts a new turn while its merge waits', async () => {
    const scene = await held();
    const { account } = scene;
    const { id } = await session(account);
    await merge(account, id);
    await sessions.createTurn(account.ownerId, id, { clientTurnId: randomUUID(), content: 'Go on with the next part.' });
    const after = await row(id);
    assert.deepEqual([after.turnState, after.mergeHeldAt !== null, after.mergeStatus], ['QUEUED', true, null]);
    await reported(id);
    await release(scene);
    await line.advance();
    assert.deepEqual(await pendingOf(account), [id], 'and its merge goes in beside the turn');
  });

  await t.test('a recovery Apply waits like any other merge, and says that it may have to be checked again', async () => {
    const scene = await held();
    const { account } = scene;
    const { id } = await session(account);
    const candidate: MergeRecovery = {
      code: 'READY', targetBranch: 'main', previewId: 'checked-1', sourceSha: QUEUED, localSha: BASE, remoteSha: BASE, candidateSha: NEWER,
      candidateTreeSha: NEWEST, patch: 'diff', check: { status: 'passed' },
    };
    await prisma.session.update({ where: { id }, data: { mergeStatus: 'conflict', mergeTarget: 'main', mergeRecovery: { ...candidate } as never } });
    const recover = (recoveryAction: 'apply' | 'preview') => sessions.mergeToMain(account.ownerId, id, 'main', undefined,
      { recoveryAction, previewId: recoveryAction === 'apply' ? 'checked-1' : undefined, requestedBy: 'USER', requestedById: account.ownerId });
    const answer = waits(await recover('apply'));
    assert.deepEqual([answer.sourceSha, answer.mayNeedRecheck], [QUEUED, true]);
    assert.equal((await row(id)).mergeStatus, 'conflict', 'what the last attempt left stays until its turn');
    await release(scene);
    await line.advance();
    const sent = await row(id);
    assert.deepEqual([sent.mergeStatus, sent.mergeRecoveryAction], ['pending', 'apply']);
    await runnerMerges(account, id, { mergedSha: NEWER, recovery: { ...candidate, code: 'DONE' } });
    assert.equal((await holdOf(scene.hold.id)).state, 'FREE');

    // A check writes no branch, so it does not wait.
    const other = await held();
    const checked = await session(other.account);
    await sessions.mergeToMain(other.account.ownerId, checked.id, 'main', undefined, { recoveryAction: 'preview', requestedBy: 'USER' });
    assert.deepEqual([(await row(checked.id)).mergeStatus, (await row(checked.id)).mergeHeldAt], ['pending', null]);
  });

  await t.test('a merge a session asks for during its own turn joins the line at once, and one asked for before the hold when the turn ends', async () => {
    const scene = await held({ hold: false });
    const { account } = scene;
    // A runner that cannot merge beside a turn: such a merge otherwise waits for the turn to end.
    await prisma.runner.update({ where: { id: account.runnerId }, data: { capabilities: [] } });
    const [before, during] = [await session(account, { turnState: 'IN_FLIGHT' }), await session(account, { turnState: 'IN_FLIGHT' })];
    assert.equal((await agentMerge(account, before.id, before.id) as { mergeAfterTurn?: boolean }).mergeAfterTurn, true);
    const hold = await world.start(scene.holder, new Date());
    waits(await agentMerge(account, during.id, during.id));
    assert.deepEqual([(await row(during.id)).mergeAfterTurnAt, (await row(during.id)).turnState], [null, 'IN_FLIGHT']);
    await prisma.session.update({ where: { id: before.id }, data: { turnState: null } });
    assert.equal(await sessions.mergeAfterOwnTurn(before.id), 'QUEUED');
    const queued = await row(before.id);
    assert.deepEqual([queued.mergeHeldHoldId, queued.mergeStatus, queued.mergeAfterTurnAt], [hold.id, null, null]);
    // The turn of the other is still running when its own turn in the line comes.
    await reported(before.id, during.id);
    await releaseHold(db, { ownerId: account.ownerId, holdId: hold.id });
    await line.advance();
    assert.deepEqual([(await row(during.id)).mergeHeldSkippedReason, await pendingOf(account)], ['TURN_RUNNING', [before.id]]);
    assert.match((await wokenWith(during.id))[0]!, /is still waiting|was passed over because the session was working/);
  });

  await t.test('an agent is answered at once and woken for its own merge, and no other agent is', async () => {
    const scene = await held();
    const { account } = scene;
    const [asker, asked, pressed] = [await session(account), await session(account), await session(account)];
    const before = Date.now();
    const answer = waits(await agentMerge(account, asked.id, asker.id, 300));
    assert.ok(Date.now() - before < 5_000, 'waitSeconds does not hold the call open');
    assert.match(answer.next, /^End your turn\. Orbit merges this commit when its turn comes and wakes you with the receipt\./);
    waits(await agentMerge(account, asker.id, asker.id));
    await merge(account, pressed.id);
    await reported(asker.id, asked.id, pressed.id);
    await release(scene);
    await line.advance();
    await runnerMerges(account, asked.id);
    const [woken, ...more] = await wokenWith(asker.id);
    assert.match(woken!, new RegExp(`^Your queued merge of “session” is in main now with commit ${QUEUED.slice(0, 7)}\\. main is at [0-9a-f]{7}\\. The receipt is in merge_receipts\\.$`));
    assert.deepEqual(more, []);
    await runnerMerges(account, asker.id, { status: 'conflict', conflicts: ['a.ts'] });
    assert.match((await wokenWith(asker.id))[1]!, /conflicts with main, so nothing was merged\. Rebase your branch onto main/);
    await runnerMerges(account, pressed.id);
    assert.deepEqual([await wokenWith(asked.id), await wokenWith(pressed.id)], [[], []], 'the sessions that did not ask are left alone');
    assert.deepEqual(told(account.ownerId).map((one) => one.split(':')[0]), ['Merged into main'], 'and the person hears of their own merge only');
  });

  await t.test('“main is free” comes once, when the line is empty', async () => {
    const scene = await held();
    const { account, hold } = scene;
    const [observer, waiting] = [await session(account), await session(account)];
    const watches = new WatchesService(db);
    const evaluator = new WatchEvaluatorService(db, realtime, { reconcileIntervalMs: 3_600_000, pollIntervalMs: 3_600_000 });
    t.after(() => evaluator.stop());
    await merge(account, waiting.id);
    await reported(waiting.id);
    const { id: watchId } = await watches.create(account.ownerId, {
      predicateVersion: 5, action: 'RESUME_SESSION', observerSessionId: observer.id,
      predicate: { kind: 'ALL', over: 'ALL_TARGETS', leaf: 'LANDING_HOLD_FREE' }, targets: [{ kind: 'LANDING_HOLD', id: hold.id }],
    } as never);
    /** The next look at it, whenever that is due. */
    const looked = async () => {
      await prisma.watch.updateMany({ where: { id: watchId, state: 'ACTIVE' }, data: { nextEvaluateAt: new Date(Date.now() - 1000) } });
      await evaluator.drain();
      return { state: (await prisma.watch.findUniqueOrThrow({ where: { id: watchId } })).state, firings: await prisma.watchDelivery.count({ where: { match: { watchId } } }) };
    };
    assert.deepEqual(await looked(), { state: 'ACTIVE', firings: 0 });
    await release(scene);
    await line.advance();
    assert.equal((await holdOf(hold.id)).state, 'DRAINING');
    assert.deepEqual(await looked(), { state: 'ACTIVE', firings: 0 }, 'the hold has ended and a merge is still going in');
    await runnerMerges(account, waiting.id);
    assert.deepEqual(await looked(), { state: 'MATCHED', firings: 1 });
    assert.deepEqual(await looked(), { state: 'MATCHED', firings: 1 });
  });

  await t.test('a hold that cannot be read, or a repository that cannot be matched, keeps nothing waiting', async () => {
    const scene = await held();
    const { account } = scene;
    const [unread, unmatched, off] = [await session(account), await session(account), await session(account)];
    await prisma.$executeRaw`ALTER TABLE "landing_hold" RENAME TO "landing_hold_gone"`;
    try {
      await merge(account, unread.id);
    } finally {
      await prisma.$executeRaw`ALTER TABLE "landing_hold_gone" RENAME TO "landing_hold"`;
    }
    assert.equal((await row(unread.id)).mergeStatus, 'pending');
    await prisma.workspace.update({ where: { id: account.workspaceId }, data: { repoUrl: null } });
    await merge(account, unmatched.id);
    assert.equal((await row(unmatched.id)).mergeStatus, 'pending');
    await prisma.workspace.update({ where: { id: account.workspaceId }, data: { repoUrl: scene.repo } });
    const repos = process.env.ORBIT_LANDING_HOLD_REPOS;
    delete process.env.ORBIT_LANDING_HOLD_REPOS;
    await merge(account, off.id);
    process.env.ORBIT_LANDING_HOLD_REPOS = repos;
    assert.equal((await row(off.id)).mergeStatus, 'pending', 'and with the switch off a merge goes in as before');
  });

  // ── Merge now ──────────────────────────────────────────────────────────────────────────────────

  const letFirst = (scene: Scene, kind: 'SESSION_MERGE' | 'PROJECT_LANDING', id: string) =>
    line.letFirst({ ownerId: scene.account.ownerId, holdId: scene.hold.id, kind, id, allowedById: scene.account.ownerId });
  const refusal = (code: string) => (error: unknown) => {
    assert.equal(((error as { getResponse?(): { code?: string } }).getResponse?.())?.code, code, String(error));
    return true;
  };
  const GOING_IN = { outcome: 'GOING_IN', reason: null, message: null };

  await t.test('a queued merge let in first goes in at once with its commit, and the hold goes on', async () => {
    const scene = await held();
    const { account, hold } = scene;
    const [first, second, unqueued] = [await session(account), await session(account), await session(account)];
    await merge(account, first.id);
    await merge(account, second.id);
    await reported(first.id, second.id);
    await prisma.session.update({ where: { id: second.id }, data: { branchSha: NEWER, branchCommits: [commit(NEWER, 0), commit(QUEUED, -60)] } });
    await assert.rejects(letFirst(scene, 'SESSION_MERGE', unqueued.id), refusal('LANDING_HOLD_ITEM_NOT_READY'));

    assert.deepEqual(await letFirst(scene, 'SESSION_MERGE', second.id), GOING_IN, 'past the one asked for earlier');
    assert.deepEqual(await letFirst(scene, 'SESSION_MERGE', second.id), GOING_IN, 'pressed twice, it goes in once');
    assert.deepEqual(await pendingOf(account), [second.id]);
    await assert.rejects(letFirst(scene, 'SESSION_MERGE', first.id), refusal('LANDING_HOLD_BUSY'));
    // The holder passes meanwhile: one write at a time, so it waits for this one.
    await pass(scene.holder);
    assert.equal((await rowOf(scene.holder.id)).state, 'QUEUED_TO_LAND');

    assert.equal((await runnerMerges(account, second.id)).pinnedSourceSha, QUEUED, 'the later commit is not included');
    assert.equal((await row(second.id)).mergeStatus, 'merged');
    const after = await holdOf(hold.id);
    assert.deepEqual([after.state, after.expiresAt, after.extensionCount, after.turnKind], ['HELD', hold.expiresAt, 0, null]);
    const { letFirst: allowed } = after.figures as { letFirst: Array<Record<string, string>> };
    assert.deepEqual(allowed.map(({ allowedAt, ...one }) => [one, Number.isFinite(Date.parse(allowedAt!))]),
      [[{ kind: 'SESSION_MERGE', id: second.id, allowedById: account.ownerId }, true]]);
    await line.advance();
    assert.deepEqual([await pendingOf(account), (await row(first.id)).mergeHeldAt !== null], [[], true], 'everything else still waits');

    await world.candidates.promoteQueue((await rowOf(scene.holder.id)).serialKey);
    assert.equal((await rowOf(scene.holder.id)).state, 'LANDING', 'the holder goes on');
    await assert.rejects(letFirst(scene, 'SESSION_MERGE', first.id), refusal('LANDING_HOLD_BUSY'));
    await land(scene.holder);
    await line.advance();
    await runnerMerges(account, first.id);
    await assert.rejects(letFirst(scene, 'SESSION_MERGE', first.id), refusal('LANDING_HOLD_OUTDATED'));
  });

  await t.test('a landing goes in first once it has passed its checks, and not before', async () => {
    const scene = await held();
    const other = await submitted(await newProject(scene.repo, scene.account));
    const refused = async (state: string) => {
      assert.equal((await rowOf(other.id)).state, state);
      const before = await holdOf(scene.hold.id);
      await assert.rejects(letFirst(scene, 'PROJECT_LANDING', other.id), refusal('LANDING_HOLD_ITEM_NOT_READY'));
      assert.deepEqual([await holdOf(scene.hold.id), (await rowOf(other.id)).state], [before, state]);
    };
    await refused('PREPARING');
    const { candidate, stepJobIds } = await world.planned(other);
    await refused('VERIFYING');
    await world.stepDone(candidate, stepJobIds[0]!);
    await refused('JUDGING');
    await prisma.projectIntegrationJob.updateMany({
      where: { landingId: (await rowOf(other.id)).landingId, state: { in: ['QUEUED', 'RUNNING'] } }, data: { state: 'READY', finishedAt: new Date() },
    });
    await pass(candidate);
    await assert.rejects(letFirst(scene, 'PROJECT_LANDING', scene.holder.id), refusal('LANDING_HOLD_ITEM_NOT_READY'), 'the holder has the branch already');

    assert.deepEqual(await letFirst(scene, 'PROJECT_LANDING', other.id), GOING_IN);
    assert.equal((await rowOf(other.id)).state, 'LANDING');
    await land(candidate);
    await line.advance();
    const landed = await rowOf(other.id);
    assert.deepEqual([landed.state, landed.candidateTreeSha], ['LANDED', candidate.tree], 'the tree that was checked');
    const after = await holdOf(scene.hold.id);
    assert.deepEqual([after.state, after.expiresAt, after.turnKind], ['HELD', scene.hold.expiresAt, null]);
  });

  await t.test('Merge now skips the hold and no other gate', async () => {
    const scene = await held();
    const { account } = scene;
    // Its agent may not merge into main: the project has a landing policy.
    const project = await newProject(scene.repo, account);
    const forbidden = await session(account);
    waits(await agentMerge(account, forbidden.id, forbidden.id));
    await prisma.session.update({ where: { id: forbidden.id }, data: { taskId: project.taskId } });
    // A runner that cannot merge beside a turn, and a turn that runs; then a runner that is away.
    const working = await session(account);
    await merge(account, working.id);
    await reported(forbidden.id, working.id);
    const refused = await letFirst(scene, 'SESSION_MERGE', forbidden.id);
    assert.equal(refused.outcome, 'REFUSED');
    assert.match(refused.message!, /sealed PLATFORM landing policy/);
    assert.deepEqual([(await row(forbidden.id)).mergeStatus, (await row(forbidden.id)).mergeHeldAt], ['error', null]);

    await prisma.session.update({ where: { id: working.id }, data: { turnState: 'IN_FLIGHT' } });
    const { capabilities } = await prisma.runner.findUniqueOrThrow({ where: { id: account.runnerId } });
    await prisma.runner.update({ where: { id: account.runnerId }, data: { capabilities: capabilities.filter((one) => one !== SESSION_MERGE_BESIDE_TURN_V1) } });
    assert.deepEqual(await letFirst(scene, 'SESSION_MERGE', working.id), { outcome: 'STILL_WAITING', reason: 'TURN_RUNNING', message: null });
    await prisma.runner.update({ where: { id: account.runnerId }, data: { capabilities, lastHeartbeatAt: seconds(-600) } });
    assert.deepEqual(await letFirst(scene, 'SESSION_MERGE', working.id), { outcome: 'STILL_WAITING', reason: 'RUNNER_OFFLINE', message: null });
    await prisma.runner.update({ where: { id: account.runnerId }, data: { lastHeartbeatAt: new Date() } });

    // A landing that passed on its own, in a project that has asked for the owner's approval since.
    const other = await judged(await submitted(project));
    await pass(other);
    await prisma.projectLandingPolicy.updateMany({ where: { projectId: project.projectId }, data: { authority: 'ASK_OWNER' } });
    const landing = await letFirst(scene, 'PROJECT_LANDING', other.id);
    assert.equal(landing.outcome, 'REFUSED');
    assert.equal((await rowOf(other.id)).state, 'AWAITING_OWNER');
    const after = await holdOf(scene.hold.id);
    assert.deepEqual([after.state, after.expiresAt, after.turnKind], ['HELD', scene.hold.expiresAt, null], 'none of them keeps the turn');
  });

  await t.test('while waiting merges go in nobody is offered a new hold, and once the branch is free they are', async () => {
    const scene = await held();
    const { account, hold } = scene;
    const [asking, plain] = [await judged(await submitted(await newProject(scene.repo, account))), await judged(await submitted(await newProject(scene.repo, account)))];
    const by = { ownerId: account.ownerId, approvedById: account.ownerId };
    const request = await requestHold(db, { ownerId: account.ownerId, projectId: asking.project.projectId, candidateId: asking.id, requestedById: account.ownerId });
    const { id } = await session(account);
    await merge(account, id);
    await reported(id);
    const offered = async () => {
      const reader = await personReading(prisma, account.ownerId, account.ownerId);
      const [dto] = await landingHoldDtos(prisma, account.ownerId, [await holdOf(request.id)], reader);
      const canHold = (await candidateHolds(prisma, account.ownerId, [await rowOf(plain.id)], () => reader)).get(plain.id)!.canHold;
      return { state: (await holdOf(hold.id)).state, approve: dto!.actions.approve, waitsFor: dto!.request!.waitsFor, takenBy: dto!.request!.takenBy?.candidateId, canHold };
    };
    const taken = { approve: false, takenBy: scene.holder.id, canHold: undefined };
    assert.deepEqual(await offered(), { state: 'HELD', waitsFor: 'HOLD', ...taken });
    await release(scene);
    assert.deepEqual(await offered(), { state: 'DRAINING', waitsFor: 'QUEUED_MERGES', ...taken }, 'the merge has yet to go');
    await line.advance();
    assert.deepEqual(await offered(), { state: 'DRAINING', waitsFor: 'QUEUED_MERGES', ...taken }, 'it is going in');
    await assert.rejects(approveHold(db, { ...by, holdId: request.id }), refusal('LANDING_HOLD_TAKEN'));
    await runnerMerges(account, id);
    assert.deepEqual(await offered(), { state: 'FREE', approve: true, waitsFor: null, takenBy: undefined, canHold: true });

    // Ended with nothing in line, and not yet declared free: approving works, so it is offered.
    await prisma.landingHold.update({ where: { id: hold.id }, data: { state: 'DRAINING', freedAt: null } });
    assert.deepEqual(await offered(), { state: 'DRAINING', approve: true, waitsFor: null, takenBy: undefined, canHold: true });
    assert.equal((await approveHold(db, { ...by, holdId: request.id })).state, 'HELD');
  });

  await t.test('a merge already queued when the branch is held joins the line before a runner starts it', async () => {
    const scene = await held({ hold: false });
    const { account } = scene;
    const [swept, claimed] = [await session(account), await session(account)];
    await merge(account, swept.id);
    const operation = (await row(swept.id)).mergeRequestedAt!;
    const hold = await world.start(scene.holder, new Date());
    await line.advance();
    assert.deepEqual([(await row(swept.id)).mergeStatus, (await row(swept.id)).mergeHeldAt], [null, operation], 'in the place it was asked for');
    // Queued as if nothing were held, and found by the heartbeat that would hand it out.
    await prisma.session.update({ where: { id: claimed.id }, data: {
      mergeStatus: 'pending', mergeTarget: 'main', mergeOperationId: randomUUID(), mergeRequestedAt: new Date(), mergeRequestedBy: 'USER',
    } });
    assert.deepEqual(await realtime.drainMergeRequests(account.runnerId, lease, true), [], 'the runner is not given it');
    assert.equal((await row(claimed.id)).mergeHeldHoldId, hold.id);
  });

  assert.deepEqual(world.warnings, []);
});
