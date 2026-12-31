/**
 * A session merge queued with a commit (`session.merge_pinned_sha`, docs/design/parallel-landing-queue.md §3.12.3),
 * through the real services on PostgreSQL. The runner's half — the refusal, and the merge of one commit — is
 * src/runner-go/merge_pinned_test.go; here its answers are the ones that code gives.
 *
 *   scripts/run-pg-spec.sh src/apiserver/src/sessions/pinned-merge.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ConflictException } from '@nestjs/common';
import { RunnerStatus } from '@prisma/client';
import {
  RunStatus, SESSION_MERGE_RECOVERY_V1, type MergeCommand, type SessionMergeResultRequest,
} from '@orbit/shared';
import { Client } from 'pg';
import { prismaClientFor } from '../prisma/prisma-client';
import { ConvergenceLedgerService } from '../projects/convergence-ledger.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { establishProjectContractForPgTest } from '../projects/project-contract-test-helper';
import { TaskCheckpointService } from '../projects/task-checkpoint.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { PINNED_MERGE_BRANCH_MOVED } from './pinned-merge';
import { SessionsService } from './sessions.service';

const URL = process.env.COORDINATOR_PG_URL;
/** The commit the merge is queued with, and a later one on the same branch. */
const QUEUED = 'a'.repeat(40);
const LATER = 'b'.repeat(40);
const BASE = 'c'.repeat(40);
const MERGED = 'd'.repeat(40);
const MERGED_LATER = 'e'.repeat(40);

(URL ? test : test.skip)('a merge queued with a commit merges that commit or nothing, on PostgreSQL', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL });
  await client.connect();
  const db = prismaClientFor(URL);
  t.after(async () => { await db.$disconnect(); await client.end(); });
  await verifyCoordinatorPgIdentity(client);
  const ownerId = randomUUID(), runnerId = randomUUID(), workspaceId = randomUUID();
  const leaseOwner = randomUUID();
  await db.user.create({ data: { id: ownerId, name: 'test', email: `${ownerId}@pinned-merge.invalid`, passwordHash: 'test' } });
  await db.runner.create({ data: { id: runnerId, ownerId, name: 'test', tokenHash: randomUUID(),
    status: RunnerStatus.ONLINE, capabilities: [SESSION_MERGE_RECOVERY_V1] } });
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'test', workDir: '/repo' } });
  const realtime = new RealtimeService(db as never, new Proxy({}, { get: () => async () => undefined }) as never);
  const queue = { notifySessionQueued() {} };
  const sessions = new SessionsService(db as never, queue as never, realtime as never);
  const api = new RunnerApiController(db as never, queue as never, realtime as never,
    {} as never, {} as never, {} as never, {} as never);

  const session = async (taskId?: string) => {
    const id = randomUUID();
    await db.session.create({ data: { id, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, taskId,
      title: 'test', prompt: 'test', turnState: null, finishedAt: new Date(), branch: `orbit/${id.slice(0, 8)}`,
      isolationStatus: 'worktree', baseSha: BASE, branchSha: QUEUED } });
    return id;
  };
  const row = (id: string) => db.session.findUniqueOrThrow({ where: { id } });
  const queueMerge = (id: string, pinnedSourceSha?: string) =>
    sessions.mergeToMain(ownerId, id, 'main', undefined, { requestedBy: 'USER', ...(pinnedSourceSha ? { pinnedSourceSha } : {}) });
  /** What the runner's next heartbeat hands it for this session. */
  const handed = async (id: string, mergesPinned: boolean): Promise<MergeCommand> => {
    const command = (await realtime.drainMergeRequests(runnerId, leaseOwner, mergesPinned)).find((c) => c.sessionId === id);
    assert.ok(command, 'the heartbeat hands out the queued merge');
    return command;
  };
  const answer = (id: string, command: MergeCommand, result: Partial<SessionMergeResultRequest>) =>
    api.mergeResult({ id: runnerId }, id, { operationId: command.operationId, leaseOwner, targetBranch: 'main', ...result } as SessionMergeResultRequest);
  const receipts = (id: string, result: string) => db.sessionMergeReceipt.findMany({ where: { sessionId: id, result } });

  await t.test('a runner without the capability merges nothing once the branch has moved, and the requester is told to queue it again', async () => {
    const id = await session();
    await queueMerge(id, QUEUED);
    const command = await handed(id, false);
    assert.equal(command.requiredSourceSha, QUEUED, 'the runner is held to the queued commit by the check it already has');
    assert.equal('pinnedSourceSha' in command, false, 'and is not sent a field it does not know');

    // mergeToMain in src/runner-go/worktree.go, for a tip that is not requiredSourceSha.
    await answer(id, command, {
      status: 'error', sourceSha: LATER,
      message: 'BRANCH_TIP_MISMATCH: orbit/x is at bbbbbbbbbbbb but the verified checkpoint is aaaaaaaaaaaa — the commits after it carry no test evidence',
    });
    const after = await row(id);
    assert.equal(after.mergeStatus, 'error');
    assert.equal(after.mergeError, PINNED_MERGE_BRANCH_MOVED);
    assert.match(after.mergeError ?? '', /Queue the merge again/);
    assert.notEqual(after.branchMerged, true);
    assert.equal(after.mergedSourceSha, null);
    assert.equal(after.baseSha, BASE);
    assert.equal((await receipts(id, 'MERGED')).length, 0, 'nothing is recorded as merged');
    assert.deepEqual((await receipts(id, 'ERROR')).map((r) => (r.detail as { message?: string }).message), [PINNED_MERGE_BRANCH_MOVED]);
    assert.equal((await realtime.drainMergeRequests(runnerId, leaseOwner, false)).length, 0, 'and it is not tried again by itself');

    // Queued again, for the branch as the runner has reported it since.
    await db.session.update({ where: { id }, data: { branchSha: LATER } });
    await queueMerge(id, LATER);
    const again = await handed(id, false);
    assert.equal(again.requiredSourceSha, LATER);
    await answer(id, again, { status: 'merged', sourceSha: LATER, mergedSha: MERGED_LATER });
    assert.equal((await row(id)).branchMerged, true);
  });

  await t.test('a runner without the capability merges a branch that has not moved, as today', async () => {
    const id = await session();
    await queueMerge(id, QUEUED);
    const command = await handed(id, false);
    await answer(id, command, { status: 'merged', sourceSha: QUEUED, mergedSha: MERGED, targetShaBefore: BASE });
    const after = await row(id);
    assert.equal(after.mergeStatus, 'merged');
    assert.equal(after.mergeError, null);
    assert.equal(after.branchMerged, true);
    assert.equal(after.mergedSourceSha, QUEUED);
    assert.equal(after.baseSha, MERGED);
    assert.equal((await receipts(id, 'MERGED')).length, 1);
  });

  await t.test('a runner with the capability is sent the commit, and later commits stay for the next merge', async () => {
    const id = await session();
    await queueMerge(id, QUEUED);
    await db.session.update({ where: { id }, data: { branchSha: LATER } });
    const command = await handed(id, true);
    assert.equal(command.pinnedSourceSha, QUEUED);
    assert.equal('requiredSourceSha' in command, false);
    await answer(id, command, { status: 'merged', sourceSha: QUEUED, mergedSha: MERGED, targetShaBefore: BASE });
    let after = await row(id);
    assert.equal(after.mergeStatus, 'merged');
    assert.equal(after.mergedSourceSha, QUEUED);
    assert.equal(after.branchMerged, false, 'the branch still holds a commit that is not in main');
    assert.equal(after.baseSha, BASE, 'and still forks from where it did');

    // Not answered with the first merge's receipt: the later commit still has to go in.
    await queueMerge(id);
    after = await row(id);
    assert.equal(after.mergeStatus, 'pending');
    assert.equal(after.mergePinnedSha, null, 'a merge that names no commit does not inherit one');
    const next = await handed(id, true);
    assert.equal('pinnedSourceSha' in next, false);
    await answer(id, next, { status: 'merged', sourceSha: LATER, mergedSha: MERGED_LATER, targetShaBefore: MERGED });
    after = await row(id);
    assert.equal(after.branchMerged, true);
    assert.equal(after.baseSha, MERGED_LATER);
    assert.equal((await receipts(id, 'MERGED')).length, 2);
  });

  await t.test('the refusal of a commit that is no longer on the branch reaches the requester in the runner\'s words', async () => {
    const id = await session();
    await queueMerge(id, QUEUED);
    const command = await handed(id, true);
    const message = 'commit aaaaaaaaaaaa, which this merge was queued with, is not on orbit/x, so nothing was merged. '
      + 'Queue the merge again to merge the branch as it is now.';
    await answer(id, command, { status: 'error', sourceSha: LATER, message });
    assert.equal((await row(id)).mergeError, message);
  });

  await t.test('a merge that names no commit is handed out as before, to either runner', async () => {
    const id = await session();
    await queueMerge(id);
    for (const mergesPinned of [false, true]) {
      const command = await handed(id, mergesPinned);
      assert.equal('pinnedSourceSha' in command, false);
      assert.equal('requiredSourceSha' in command, false);
    }
    // Its own tip refusal keeps its own words.
    const message = 'BRANCH_TIP_MISMATCH: orbit/x is at bbbbbbbbbbbb but the verified checkpoint is aaaaaaaaaaaa';
    await answer(id, await handed(id, true), { status: 'error', sourceSha: LATER, message });
    assert.equal((await row(id)).mergeError, message);
  });

  await t.test('a check of the target is about the branch as it is, so it carries no commit', async () => {
    const id = await session();
    await queueMerge(id, QUEUED);
    await answer(id, await handed(id, true), { status: 'conflict', sourceSha: QUEUED, conflicts: ['a.ts'] });
    await sessions.mergeToMain(ownerId, id, 'main', undefined, { recoveryAction: 'preview' });
    assert.equal((await row(id)).mergePinnedSha, null);
    assert.equal('pinnedSourceSha' in await handed(id, true), false);
  });

  await t.test('a pull request whose target moved is merged again with the same commit', async () => {
    const id = await session();
    await queueMerge(id, QUEUED);
    const prId = randomUUID();
    // The session row is all this path reads, so the pull request itself is left out.
    await client.query('SET session_replication_role = replica');
    await client.query(`UPDATE "session" SET merge_status = 'pull_request', merge_pull_request_id = $2, branch_sha = $3 WHERE id = $1`, [id, prId, LATER]);
    await client.query('SET session_replication_role = DEFAULT');
    assert.equal(await sessions.mergeAgainForPullRequest(id, prId, 'main'), 'QUEUED');
    assert.equal((await handed(id, true)).pinnedSourceSha, QUEUED);
  });

  await t.test('a verified checkpoint still decides which commit may be merged', async () => {
    const projectId = randomUUID(), taskId = randomUUID();
    await db.project.create({ data: { id: projectId, ownerId, title: 'pinned' } });
    await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    await establishProjectContractForPgTest(db, ownerId, projectId, 'pinned');
    await db.task.create({ data: { id: taskId, ownerId, title: 'pinned', creatorType: 'USER', creatorId: ownerId, projectId,
      completionCriterion: 'EVIDENCE_JUDGMENT' } });
    const checkpoints = new TaskCheckpointService(db as never, new ConvergenceLedgerService(db as never));
    const verify = async (commitSha: string) => {
      const treeSha = commitSha.replace(/./g, 'f');
      const recorded = await checkpoints.record({ ownerId, taskId, scopeRevision: 1,
        commit: { branch: 'orbit/x', commitSha, treeSha, baseSha: BASE },
        evidence: { suite: 'apiserver', treeSha, passed: 10, failed: 0, skipped: 0 }, artifact: null, recordedBy: 'WORKER' });
      assert.equal(typeof recorded === 'string' ? recorded : recorded.kind, 'ACCEPTED');
    };
    await verify(QUEUED);
    const id = await session(taskId);
    await assert.rejects(() => queueMerge(id, LATER),
      (error: unknown) => error instanceof ConflictException && /^BRANCH_TIP_MISMATCH: /.test(error.message));
    assert.equal((await row(id)).mergeStatus, null, 'refused before anything is queued');

    // With no commit named, the runner is held to the verified one as before.
    await queueMerge(id);
    const unpinned = await handed(id, true);
    assert.equal(unpinned.requiredSourceSha, QUEUED);
    await answer(id, unpinned, { status: 'error', sourceSha: LATER, message: 'BRANCH_TIP_MISMATCH: orbit/x' });

    // Work verified while the merge waits is about later commits: it neither replaces nor blocks this one.
    await queueMerge(id, QUEUED);
    await verify(LATER);
    assert.equal((await handed(id, false)).requiredSourceSha, QUEUED);
    const command = await handed(id, true);
    assert.equal(command.pinnedSourceSha, QUEUED);
    assert.equal('requiredSourceSha' in command, false);
    await answer(id, command, { status: 'merged', sourceSha: QUEUED, mergedSha: MERGED });
    assert.equal((await row(id)).mergedSourceSha, QUEUED);
  });

  await t.test('the branch a merge with no target would go to is stored from a turn\'s end and from a run\'s end', async () => {
    const id = await session();
    const turnId = randomUUID();
    await db.session.update({ where: { id }, data: { turnState: 'IN_FLIGHT', finishedAt: null, startedAt: new Date() } });
    await db.conversationTurn.create({ data: { id: turnId, sessionId: id, seq: 1, clientTurnId: `message:${turnId}`,
      kind: 'message', content: 'work', status: 'IN_FLIGHT', deliveredAt: new Date() } });
    await api.turnComplete({ id: runnerId }, id, { turnId, status: RunStatus.SUCCEEDED, isolationStatus: 'worktree', defaultMergeTarget: 'master' } as never);
    assert.equal((await row(id)).mergeDefaultTarget, 'master');
    await api.finalize({ id: runnerId }, id, { status: RunStatus.SUCCEEDED, numTurns: 1, costUsd: 0, defaultMergeTarget: 'main' } as never);
    assert.equal((await row(id)).mergeDefaultTarget, 'main');
  });
});
