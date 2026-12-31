/**
 * With no repository switched on (`ORBIT_LANDING_HOLD_REPOS`, unset by default) nothing about holds exists: none can be
 * asked for or started, no route by which Orbit moves a branch waits, and no answer names one. Each route runs twice, once
 * where no hold was ever taken and once beside one that was HELD when the switch was turned off. A pull request Orbit
 * merges is the fifth route: (34) in github/pull-request-landing.pg.spec.ts, beside its GitHub.
 *
 * And with the switch on, what the check lets through because it cannot tell (docs/design/parallel-landing-queue.md
 * §3.12.2): a hold that cannot be read, and a repository that cannot be matched. A merge that names no branch waits.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-hold-switch-off.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  MAIN_CHECKOUT_GIT_CAPABILITY, RunStatus, SESSION_MERGE_BESIDE_TURN_V1, type MainCheckoutActionResult, type SessionMergeResultRequest,
} from '@orbit/shared';
import type { Prisma } from '@prisma/client';

import { sanitizeRunnerRepoHealth } from '../common/runner-repo-health';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { ScheduleRunsService } from '../schedules/schedule-runs.service';
import { SessionsScheduleRunPort } from '../schedules/schedule-run-sessions';
import { settleQueuedCommit } from '../sessions/queued-merge';
import { landingHoldWorld, sha, type HoldAccount, type HoldCandidate } from '../test-support/landing-hold-world';
import { MainCheckoutService } from '../workspaces/main-checkout.service';
import { approveHold, reapLandingHolds, releaseHold, requestHold } from './landing-hold';
import { LandingHoldService } from './landing-hold.service';

const URL = process.env.COORDINATOR_PG_URL;
const SWITCH = 'ORBIT_LANDING_HOLD_REPOS';
const ROOT = '/srv/hold';

/** Every name holds have added to a session, a merge, a landing, a pull request or a push. */
const HOLD_KEY = /^(queuedMerge|mergeHold|mergeHeld.*|mergeWaited.*|mergePinnedSha|mergeDefaultTarget|mergeRequestedBySessionId|pinnedSourceSha|landSkippedAt|mergeSkippedAt|mergingAt|hold|holdId|canHold|holdRequest.*|heldFor|heldUntil|heldBranches)$/;

function holdKeys(answer: unknown, at = ''): string[] {
  if (answer === null || typeof answer !== 'object') return [];
  return Object.entries(answer).flatMap(([key, value]) =>
    [...(HOLD_KEY.test(key) ? [`${at}${key}`] : []), ...holdKeys(value, `${at}${key}.`)]);
}
const saysNothingOfHolds = (answer: unknown, what: string) => assert.deepEqual(holdKeys(answer), [], what);

/** The routes, over the real session, candidate, relay, push and schedule services. */
async function routes(t: Parameters<typeof landingHoldWorld>[0]) {
  const world = await landingHoldWorld(t, URL!, { line: true });
  const { prisma, db, sessions } = world;
  const realtime = new RealtimeService(db, new Proxy({}, { get: () => async () => undefined }) as never);
  const api = new RunnerApiController(
    db, { notifySessionQueued() {} } as never, realtime, {} as never, {} as never, {} as never, {} as never,
    undefined, undefined, undefined, undefined, sessions,
  );
  const checkout = new MainCheckoutService(db);
  const schedules = new ScheduleRunsService(db, new SessionsScheduleRunPort(sessions));
  const lease = randomUUID();

  /** An account whose workspace, projects and main checkout are all of `repoUrl`. */
  async function accountOf(repoUrl: string): Promise<HoldAccount> {
    const account = await world.newAccount();
    await prisma.workspace.update({ where: { id: account.workspaceId }, data: { repoUrl, workDir: ROOT, enableWorktree: true } });
    await prisma.workspaceMachine.updateMany({ where: { workspaceId: account.workspaceId }, data: { workDir: ROOT } });
    await prisma.runner.update({ where: { id: account.runnerId }, data: {
      capabilities: { push: [MAIN_CHECKOUT_GIT_CAPABILITY, SESSION_MERGE_BESIDE_TURN_V1] },
      repoHealth: sanitizeRunnerRepoHealth([{
        root: ROOT, state: 'dirty', branch: 'main', paths: ['a.ts'], agentIds: [account.workspaceId], head: sha(),
        upstream: 'origin/main', ahead: 1, behind: 0, fileCount: 1, truncated: false, fingerprint: 'mc1:x',
      }]) as never,
    } });
    return account;
  }
  const row = (id: string) => prisma.session.findUniqueOrThrow({ where: { id } });
  const stateOf = async (c: HoldCandidate) => (await world.rowOf(c.id)).state;
  const candidate = async (account: HoldAccount, repoUrl: string) => world.judged(await world.submitted(await world.newProject(repoUrl, account)));
  const session = (account: HoldAccount, data: Partial<Prisma.SessionUncheckedCreateInput> = {}) => world.newSession(account, {
    branch: `orbit/${randomUUID().slice(0, 8)}`, isolationStatus: 'worktree', baseSha: sha(), branchSha: sha(), inboxLeaseOwner: lease, ...data,
  });
  const merge = (account: HoldAccount, id: string, target?: string) =>
    sessions.mergeToMain(account.ownerId, id, target, undefined, { requestedBy: 'USER', requestedById: account.ownerId });
  const drain = (account: HoldAccount) => realtime.drainMergeRequests(account.runnerId, lease, true);
  /** What the Push button of the main checkout is answered. */
  const push = (account: HoldAccount, over: Record<string, unknown> = {}) => checkout.act(account.ownerId, account.workspaceId, {
    kind: 'push', root: ROOT, fingerprint: 'mc1:x', requestId: randomUUID(), ...over,
  } as never);
  const pushesFor = (account: HoldAccount) => checkout.dispatch({ runnerId: account.runnerId, capabilities: [MAIN_CHECKOUT_GIT_CAPABILITY] });
  const pushed = (account: HoldAccount, request: { id: string }, requestId: string) => checkout.actionResult(account.runnerId, request.id, {
    requestId, kind: 'push', root: ROOT, status: 'done', branch: 'main', upstream: 'origin/main', head: sha(), finishedAt: new Date().toISOString(),
  } as MainCheckoutActionResult);
  /** A schedule's run that has reported its commit and may land it. */
  async function reportedRun(account: HoldAccount) {
    const { id: sessionId } = await session(account);
    const schedule = await prisma.schedule.create({ data: {
      ownerId: account.ownerId, workspaceId: account.workspaceId, intent: 'land', title: 'land', prompt: 'land',
      rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', startAt: new Date(), accessLevel: 'LAND',
      envelopeWorkspaceId: account.workspaceId, envelopeAccessLevel: 'LAND', envelopeRunsPerWeek: 7,
    } });
    const run = await prisma.scheduleRun.create({ data: {
      scheduleId: schedule.id, scheduleRevision: 1, plannedAt: new Date(), trigger: 'MANUAL', state: 'CHANGED', endedAt: new Date(),
      sessionId, landingStatus: 'WAITING', accessLevel: 'LAND', summary: 'Bumped it.',
    } });
    return { sessionId, runId: run.id };
  }
  const runOf = (id: string) => prisma.scheduleRun.findUniqueOrThrow({ where: { id } });

  return { world, api, lease, schedules, accountOf, row, stateOf, candidate, session, merge, drain, push, pushesFor, pushed, reportedRun, runOf };
}

const refusal = (code: string) => (error: unknown) => {
  assert.equal((error as { getResponse?(): { code?: string } }).getResponse?.().code, code, String(error));
  return true;
};

test('with the switch unset every route goes as before, and no hold can be asked for', { skip: !URL, timeout: 600_000 }, async (t) => {
  const r = await routes(t);
  const { world, accountOf, row, stateOf, candidate, session, merge, drain } = r;
  const { prisma, db, sessions, candidates } = world;

  for (const beside of [false, true]) {
    const where = beside ? 'beside a hold from before it was turned off' : 'where no hold was ever taken';

    /** A repository of its own and the hold left on its main, if any; the switch is unset when this returns. */
    const scene = async () => {
      const repoUrl = world.newRepo();
      const account = await accountOf(repoUrl);
      const hold = beside ? await world.start(await candidate(account, repoUrl), new Date()) : null;
      if (hold) assert.equal(hold.state, 'HELD');
      delete process.env[SWITCH];
      const holds = JSON.stringify(await prisma.landingHold.findMany({ orderBy: { id: 'asc' } }));
      /** No hold was made, and the one left there was neither used nor changed. */
      const untouched = async () => assert.equal(JSON.stringify(await prisma.landingHold.findMany({ orderBy: { id: 'asc' } })), holds);
      return { repoUrl, account, untouched };
    };

    await t.test(`a project landing and its queued catch-up land in turn, ${where}`, async () => {
      const { repoUrl, account, untouched } = await scene();
      const [first, second] = [await candidate(account, repoUrl), await candidate(account, repoUrl)];
      await world.pass(first);
      assert.equal(await stateOf(first), 'LANDING', 'at once');
      await world.pass(second);
      assert.equal(await stateOf(second), 'QUEUED_TO_LAND', 'behind the one that lands');
      await world.targetMoved(first);
      assert.deepEqual([await stateOf(first), await stateOf(second)], ['SUPERSEDED', 'LANDING']);
      const catchUp = await world.judged(await world.childOf(first));
      await world.pass(catchUp);
      assert.equal(await stateOf(catchUp), 'QUEUED_TO_LAND');
      saysNothingOfHolds(await candidates.listLandings({ ownerId: account.ownerId, projectId: catchUp.project.projectId }), 'the landings of a project');
      await world.land(second);
      assert.deepEqual([await stateOf(second), await stateOf(catchUp)], ['LANDED', 'LANDING'], 'the catch-up is next');
      await world.land(catchUp);
      assert.equal(await stateOf(catchUp), 'LANDED');
      await untouched();
    });

    await t.test(`a session merge is queued, handed out and merged at once, ${where}`, async () => {
      const { account, untouched } = await scene();
      const { id } = await session(account);
      saysNothingOfHolds(await sessions.get(account.ownerId, id), 'a session with a branch to merge');
      assert.deepEqual(await merge(account, id, 'main'), { ok: true });
      const queued = await row(id);
      assert.deepEqual([queued.mergeStatus, queued.mergeTarget, queued.mergePinnedSha, queued.mergeHeldAt], ['pending', 'main', null, null]);
      const handed = await drain(account);
      assert.deepEqual(handed, [{
        sessionId: id, operationId: queued.mergeOperationId, leaseOwner: r.lease, branch: queued.branch, workDir: ROOT,
        targetBranch: 'main', createTarget: true, baseSha: queued.baseSha,
      }], 'exactly the command it was');
      assert.equal((await row(id)).mergeOperationOwner, r.lease);
      assert.deepEqual(await drain(account), handed, 'and again until the runner answers');
      const mergedSha = sha();
      await r.api.mergeResult({ id: account.runnerId } as never, id, {
        operationId: queued.mergeOperationId, leaseOwner: r.lease, targetBranch: 'main', status: 'merged', sourceSha: queued.branchSha,
        mergedSha, targetShaBefore: sha(),
      } as SessionMergeResultRequest);
      const merged = await row(id);
      assert.deepEqual([merged.mergeStatus, merged.branchMerged, merged.baseSha], ['merged', true, mergedSha]);
      saysNothingOfHolds(await sessions.get(account.ownerId, id), 'a merged session');

      // One that names no branch, asked for by an agent.
      const unnamed = await session(account);
      const answer = await sessions.mergeToMain(account.ownerId, unnamed.id, undefined, undefined, { requestedBy: 'AGENT', requestedBySessionId: id });
      assert.equal((answer as { outcome?: string }).outcome, 'PENDING');
      saysNothingOfHolds(answer, 'what session_merge answers');
      const [command] = await drain(account);
      assert.equal(command!.sessionId, unnamed.id);
      assert.equal('targetBranch' in command!, false);
      saysNothingOfHolds(command, 'the command to the runner');
      await untouched();
    });

    await t.test(`Push on the main checkout goes to the runner as it did, ${where}`, async () => {
      const { account, untouched } = await scene();
      for (const over of [{}, { overrideHold: true }]) {
        const answer = await r.push(account, over);
        assert.deepEqual(answer, { requestId: answer.requestId, status: 'pending' });
        const [request, ...more] = await r.pushesFor(account);
        assert.equal(more.length, 0);
        assert.ok(request?.op === 'action');
        assert.deepEqual(Object.keys(request.command).sort(), ['expiresAt', 'fingerprint', 'kind', 'requestId', 'requestedAt', 'root']);
        assert.deepEqual(await r.pushed(account, request, answer.requestId), { accepted: true });
        const stored = await prisma.mainCheckoutRequest.findFirstOrThrow({ where: { requestId: answer.requestId } });
        assert.deepEqual([stored.state, (stored.result as { status?: string }).status], ['finished', 'done']);
        saysNothingOfHolds([stored.input, stored.result], 'the stored request');
      }
      await untouched();
    });

    await t.test(`a schedule lands its commit through the ordinary merge, ${where}`, async () => {
      const { account, untouched } = await scene();
      const { sessionId, runId } = await r.reportedRun(account);
      await r.schedules.landReportedRuns();
      const queued = await row(sessionId);
      assert.deepEqual([queued.mergeStatus, queued.mergeTarget, queued.mergeHeldAt], ['pending', 'main', null]);
      assert.equal((await r.runOf(runId)).landingStatus, 'MERGING');
      assert.deepEqual((await drain(account)).map((one) => one.sessionId), [sessionId]);
      const landedAs = sha();
      await prisma.sessionMergeReceipt.create({ data: {
        ownerId: account.ownerId, sessionId, result: 'MERGED', sourceBranch: queued.branch!, sourceSha: queued.branchSha!, targetBranch: 'main',
        targetShaBefore: sha(), targetShaAfter: landedAs, recordedBy: 'RUNNER', idempotencyKey: `land-${runId}`,
      } });
      await prisma.session.update({ where: { id: sessionId }, data: { mergeStatus: 'merged' } });
      await r.schedules.landReportedRuns();
      const run = await r.runOf(runId);
      assert.deepEqual([run.state, run.landingStatus, run.landedSha], ['CHANGED', 'LANDED', landedAs]);
      await untouched();
    });
  }

  await t.test('no hold can be asked for, started or approved, and the list is empty', async () => {
    const repoUrl = world.newRepo();
    const account = await accountOf(repoUrl);
    const c = await candidate(account, repoUrl);
    // Asked for while it was on.
    const request = await requestHold(db, { ownerId: account.ownerId, projectId: c.project.projectId, candidateId: c.id });
    const count = await prisma.landingHold.count();
    delete process.env[SWITCH];
    const service = new LandingHoldService(db);
    const fresh = await candidate(account, repoUrl);
    const me = { ownerId: account.ownerId, actorId: account.ownerId, role: 'OWNER' } as never;
    const of = { projectId: fresh.project.projectId, candidateId: fresh.id };
    const { coordinatorSessionId } = await prisma.project.findUniqueOrThrow({ where: { id: of.projectId } });
    const agent = { ownerId: account.ownerId, sessionId: coordinatorSessionId!, viewer: { ownerId: account.ownerId, people: [account.ownerId] } };
    await assert.rejects(service.request(me, of), refusal('LANDING_HOLD_DISABLED'));
    await assert.rejects(service.start(me, of), refusal('LANDING_HOLD_DISABLED'));
    await assert.rejects(service.requestAsAgent(agent, of), refusal('LANDING_HOLD_DISABLED'));
    await assert.rejects(approveHold(db, { ownerId: account.ownerId, holdId: request.id, approvedById: account.ownerId }), refusal('LANDING_HOLD_DISABLED'));
    assert.equal(await prisma.landingHold.count(), count, 'none was written');
    assert.deepEqual(await service.list(me, of), { holds: [] });
    // The minute's pass closes the request left from before.
    await reapLandingHolds(db);
    const left = await world.holdOf(request.id);
    assert.deepEqual([left.state, left.reason], ['CLOSED', 'OUTDATED']);
  });

  await t.test('a new session is answered without a word about holds', async () => {
    delete process.env[SWITCH];
    const account = await accountOf('https://github.com/acme/plain');
    const clientRequestId = randomUUID();
    const make = () => sessions.create(account.ownerId, { workspaceId: account.workspaceId, title: 'new', prompt: 'work', clientRequestId } as never);
    saysNothingOfHolds(await make(), 'POST /sessions');
    saysNothingOfHolds(await make(), 'POST /sessions, sent again');
  });
});

test('with the switch on, what cannot be told keeps nothing waiting, and a branch nobody named does', { skip: !URL, timeout: 600_000 }, async (t) => {
  const r = await routes(t);
  const { world, accountOf, row, stateOf, candidate, session, merge, drain } = r;
  const { prisma } = world;

  /** Every route that reaches PostgreSQL alone goes through at once. */
  async function goesThrough(account: HoldAccount, landing: HoldCandidate, sessionMerge: string) {
    await merge(account, sessionMerge, 'main');
    assert.equal((await row(sessionMerge)).mergeStatus, 'pending', 'a session merge is queued');
    const [command, ...more] = await drain(account);
    assert.deepEqual([command?.sessionId, more.length], [sessionMerge, 0], 'and handed out');
    await r.api.mergeResult({ id: account.runnerId } as never, sessionMerge, {
      operationId: command!.operationId, leaseOwner: r.lease, targetBranch: 'main', status: 'merged',
      sourceSha: (await row(sessionMerge)).branchSha, mergedSha: sha(), targetShaBefore: sha(),
    } as SessionMergeResultRequest);
    assert.equal((await row(sessionMerge)).mergeStatus, 'merged', 'and its result is taken');
    const asked = await r.push(account);
    assert.equal(asked.status, 'pending', 'a push is taken');
    const [request] = await r.pushesFor(account);
    assert.ok(request?.op === 'action', 'and handed out');
    await r.pushed(account, request, asked.requestId);
    const { sessionId, runId } = await r.reportedRun(account);
    await r.schedules.landReportedRuns();
    assert.deepEqual([(await row(sessionId)).mergeStatus, (await r.runOf(runId)).landingStatus], ['pending', 'MERGING'], 'a schedule lands');
    await world.pass(landing);
    assert.equal(await stateOf(landing), 'LANDING', 'a project landing begins');
    await world.targetMoved(landing);
    const catchUp = await world.judged(await world.childOf(landing));
    await world.pass(catchUp);
    assert.equal(await stateOf(catchUp), 'LANDING', 'its catch-up too');
    await world.land(catchUp);
    assert.equal(await stateOf(catchUp), 'LANDED');
  }

  await t.test('a hold that cannot be read', async () => {
    const repoUrl = world.newRepo();
    const account = await accountOf(repoUrl);
    const hold = await world.start(await candidate(account, repoUrl), new Date());
    assert.equal(hold.state, 'HELD');
    const landing = await candidate(account, repoUrl);
    const { id: sessionMerge } = await session(account);
    await prisma.$executeRaw`ALTER TABLE "landing_hold" RENAME TO "landing_hold_gone"`;
    try {
      await goesThrough(account, landing, sessionMerge);
    } finally {
      await prisma.$executeRaw`ALTER TABLE "landing_hold_gone" RENAME TO "landing_hold"`;
    }
    assert.deepEqual(await world.holdOf(hold.id), hold, 'the hold is as it was');
  });

  await t.test('a repository that cannot be matched', async () => {
    const repoUrl = world.newRepo();
    const held = await accountOf(repoUrl);
    assert.equal((await world.start(await candidate(held, repoUrl), new Date())).state, 'HELD');
    // The same account, with a workspace that names no repository and a project whose address is not one of GitHub's.
    await prisma.workspace.update({ where: { id: held.workspaceId }, data: { repoUrl: null } });
    await goesThrough(held, await candidate(held, repoUrl.replace('github.com', 'mirror.example')), (await session(held)).id);
  });

  await t.test('a merge that names no branch waits all the same, until the runner has named it', async () => {
    const repoUrl = world.newRepo();
    const account = await accountOf(repoUrl);
    const hold = await world.start(await candidate(account, repoUrl), new Date());
    const [toMain, toMaster] = [await session(account), await session(account)];
    for (const { id } of [toMain, toMaster]) {
      const answer = await merge(account, id) as { outcome?: string; branch?: string | null };
      assert.deepEqual([answer.outcome, answer.branch], ['QUEUED_BEHIND_HOLD', null]);
      await settleQueuedCommit(world.db, id, new Date(Date.now() + 11_000));
    }
    const waiting = async () => (await Promise.all([toMain, toMaster].map(({ id }) => row(id)))).map((one) => [one.mergeStatus, one.mergeHeldAt !== null]);
    await world.line.advance();
    assert.deepEqual(await waiting(), [[null, true], [null, true]]);
    assert.deepEqual(await drain(account), [], 'no runner is given either');
    for (const [{ id }, defaultMergeTarget] of [[toMain, 'main'], [toMaster, 'master']] as const) {
      const turnId = randomUUID();
      await prisma.conversationTurn.create({ data: {
        id: turnId, sessionId: id, seq: 50, clientTurnId: `message:${turnId}`, kind: 'message', content: 'work', status: 'IN_FLIGHT', deliveredAt: new Date(),
      } });
      await prisma.session.update({ where: { id }, data: { turnState: 'IN_FLIGHT' } });
      await r.api.turnComplete({ id: account.runnerId } as never, id,
        { turnId, leaseOwner: r.lease, status: RunStatus.SUCCEEDED, isolationStatus: 'worktree', defaultMergeTarget } as never);
    }
    await world.line.advance();
    assert.deepEqual(await waiting(), [[null, true], ['pending', false]], 'the one for a branch nobody holds goes, the one for main waits on');
    assert.deepEqual((await drain(account)).map((one) => one.sessionId), [toMaster.id]);
    await prisma.session.update({ where: { id: toMaster.id }, data: { mergeStatus: 'merged' } });
    await releaseHold(world.db, { ownerId: account.ownerId, holdId: hold.id });
    await world.line.advance();
    assert.deepEqual((await drain(account)).map((one) => one.sessionId), [toMain.id], 'after the hold');
  });
});
