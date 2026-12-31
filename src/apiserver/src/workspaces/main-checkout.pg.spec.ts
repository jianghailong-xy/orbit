/**
 * The main checkout relay on real PostgreSQL (docs/main-checkout-git-contract.md §2, §4–§7, §10).
 *
 * What is held here: the heartbeat's counts and fingerprint reach the workspace payload (Shared and Worktree alike);
 * the read goes through the runner and comes back; an action is the owner's, its target session this workspace's and
 * this runner's; one action per checkout is in flight; a repeated requestId answers the first; a request past its
 * deadline is TIMEOUT and never stays pending; a late result changes nothing the control plane decided; each outcome is
 * one system line in the initiating session — through a `notice` turn while that session is live on a capable runner,
 * as a run_event at max(seq)+1 otherwise; a commit writes no merge receipt and no landing; the managed-branch flag; and
 * an old runner's refusal. While a landing holds the branch, a push is refused with who holds it and until when, and the
 * owner's own push goes anyway (docs/design/parallel-landing-queue.md §3.12.6).
 *
 * WHY REAL POSTGRESQL: the rules are two unique indexes (requestId per owner, one in-flight action per runner and root)
 * and compare-and-sets on the request row; a Prisma double answers whatever it was built to.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/workspaces/main-checkout.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ProjectStatus, RunnerStatus, type PrismaClient } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import {
  MAIN_CHECKOUT_DISCARD_CAPABILITY,
  MAIN_CHECKOUT_GIT_CAPABILITY,
  MAIN_CHECKOUT_GIT_IDENTITY_CAPABILITY,
  MAIN_CHECKOUT_UNSUPPORTED_CODE,
  type MainCheckoutActionResult,
  type MainCheckoutResultNotice,
  type MainCheckoutRunnerRequest,
} from '@orbit/shared';
import { Client } from 'pg';

import { sanitizeRunnerRepoHealth } from '../common/runner-repo-health';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { reapLandingHolds, releaseHold } from '../projects/landing-hold';
import { SessionsService } from '../sessions/sessions.service';
import { landingHoldWorld } from '../test-support/landing-hold-world';
import { MainCheckoutService } from './main-checkout.service';
import { WorkspacesController } from './workspaces.controller';
import { WorkspacesService } from './workspaces.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const ROOT = '/srv/repo';
const HEAD = 'a'.repeat(40);
const FINGERPRINT = `mc1:${HEAD}:${'b'.repeat(64)}`;

interface World {
  prisma: PrismaClient;
  sessions: SessionsService;
  service: MainCheckoutService;
  workspaces: WorkspacesService;
  ownerId: string;
  runnerId: string;
  /** Worktree-isolated workspace on the runner. */
  workspaceId: string;
  /** A Shared workspace on the same runner and checkout. */
  sharedWorkspaceId: string;
  /** The session the person presses buttons in (not live). */
  sessionId: string;
  /** A worktree session of the workspace, to move files into. */
  targetId: string;
}

async function world(t: { after(fn: () => unknown): void }, opts: { capable?: boolean; branch?: string } = {}): Promise<World> {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  await prisma.user.create({ data: { id: ownerId, email: `mc-${ownerId}@main-checkout.invalid`, name: 'owner', passwordHash: 'x' } });
  const workspaceId = randomUUID();
  const sharedWorkspaceId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId, ownerId, name: 'orbit-hpc', tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
      lastHeartbeatAt: new Date(),
      capabilities: opts.capable === false ? [] : [MAIN_CHECKOUT_GIT_CAPABILITY], capabilitiesReportedAt: new Date(),
      // Written by the function the heartbeat stores `repos` with, so this is the stored shape a beat leaves.
      repoHealth: sanitizeRunnerRepoHealth([
        {
          root: ROOT, state: 'dirty', branch: opts.branch ?? 'main', paths: ['src/a.ts'],
          agentIds: [workspaceId, sharedWorkspaceId],
          head: HEAD, upstream: 'origin/main', ahead: 2, behind: 0, fileCount: 3, truncated: false, fingerprint: FINGERPRINT,
        },
      ]) as never,
    },
  });
  await prisma.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'worktree', workDir: ROOT, enableWorktree: true } });
  await prisma.workspace.create({ data: { id: sharedWorkspaceId, ownerId, runnerId, name: 'shared', workDir: ROOT, enableWorktree: false } });
  await prisma.workspaceMachine.createMany({
    data: [workspaceId, sharedWorkspaceId].map((id) => ({ workspaceId: id, ownerId, runnerId, workDir: ROOT })),
  });
  const session = (over: Record<string, unknown> = {}) =>
    prisma.session.create({
      data: { ownerId, creatorId: ownerId, workspaceId, title: 'a session', prompt: 'p', turnState: null, finishedAt: new Date(), ...over },
      select: { id: true },
    });
  const sessionId = (await session({ isolationStatus: 'worktree', branch: 'orbit/session-1' })).id;
  const targetId = (await session({ title: 'Retry work', isolationStatus: 'worktree', branch: 'orbit/session-2', assignedRunnerId: runnerId })).id;
  const db = prisma as unknown as PrismaService;
  const sessions = new SessionsService(db, { notifySessionQueued() {} } as never, { publishSessionCreated() {} } as never);
  return {
    prisma, sessions, service: new MainCheckoutService(db), workspaces: new WorkspacesService(db, sessions),
    ownerId, runnerId, workspaceId, sharedWorkspaceId, sessionId, targetId,
  };
}

function commit(w: World, requestId: string = randomUUID(), over: Record<string, unknown> = {}) {
  return w.service.act(w.ownerId, w.workspaceId, {
    kind: 'commit', root: ROOT, fingerprint: FINGERPRINT, files: ['src/a.ts'], message: 'Add retry backoff',
    requestId, initiatedFromSessionId: w.sessionId, ...over,
  } as never);
}

async function lines(w: World, sessionId = w.sessionId): Promise<MainCheckoutResultNotice[]> {
  const rows = await w.prisma.runEvent.findMany({ where: { sessionId, type: 'system' }, orderBy: { seq: 'asc' } });
  return rows.map((r) => r.payload as unknown as MainCheckoutResultNotice).filter((p) => p.noticeKind === 'main-checkout-action-result');
}

async function handOut(w: World): Promise<MainCheckoutRunnerRequest[]> {
  return w.service.dispatch({ runnerId: w.runnerId, capabilities: [MAIN_CHECKOUT_GIT_CAPABILITY] });
}

function done(requestId: string, over: Partial<MainCheckoutActionResult> = {}): MainCheckoutActionResult {
  return {
    requestId, kind: 'commit', root: ROOT, status: 'done', branch: 'main', fileCount: 1,
    head: 'c'.repeat(40), subject: 'Add retry backoff', upstream: 'origin/main', finishedAt: new Date().toISOString(), ...over,
  };
}

test('the heartbeat counts and fingerprint reach both a Worktree and a Shared workspace', { skip }, async (t) => {
  const w = await world(t);
  for (const id of [w.workspaceId, w.sharedWorkspaceId]) {
    const ws = (await w.workspaces.get(w.ownerId, id)) as unknown as {
      repoHealth: Record<string, unknown>; mainCheckoutActions: boolean;
    };
    assert.equal(ws.repoHealth.state, 'dirty');
    assert.equal(ws.repoHealth.fingerprint, FINGERPRINT);
    assert.equal(ws.repoHealth.ahead, 2);
    assert.equal(ws.repoHealth.behind, 0);
    assert.equal(ws.repoHealth.fileCount, 3);
    assert.equal(ws.repoHealth.head, HEAD);
    assert.equal(ws.repoHealth.upstream, 'origin/main');
    assert.equal(ws.mainCheckoutActions, true);
  }
  const listed = (await w.workspaces.list(w.ownerId)) as unknown as Array<{ id: string; repoHealth: { fingerprint?: string } }>;
  assert.deepEqual(listed.map((x) => x.repoHealth.fingerprint), [FINGERPRINT, FINGERPRINT]);
});

test('the read goes through the runner: one snapshot request handed out once, its answer returned', { skip }, async (t) => {
  const w = await world(t);
  const reading = w.service.read(w.ownerId, w.workspaceId, ['src/a.ts']);
  let handed: MainCheckoutRunnerRequest[] = [];
  for (let i = 0; i < 100 && handed.length === 0; i++) {
    handed = await handOut(w);
    if (!handed.length) await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(handed.length, 1);
  const req = handed[0];
  assert.equal(req.op, 'snapshot');
  assert.ok(req.op === 'snapshot' && req.root === ROOT && req.diffPaths?.[0] === 'src/a.ts');
  assert.equal((await handOut(w)).length, 0, 'handed out once');
  const snapshot = {
    root: ROOT, branch: 'main', head: HEAD, state: 'dirty', upstream: 'origin/main', ahead: 2, behind: 0,
    files: [{ path: 'src/a.ts', status: 'M', contentHash: 'd'.repeat(40), additions: 1, deletions: 0 }],
    fileCount: 1, truncated: false, fingerprint: FINGERPRINT, checkedAt: new Date().toISOString(),
  };
  assert.deepEqual(
    await w.service.snapshotAnswer(w.runnerId, req.id, { snapshot: snapshot as never, diffs: [{ path: 'src/a.ts', binary: false, patch: '@@' }] }),
    { accepted: true },
  );
  const view = await reading;
  assert.equal(view.snapshot.fingerprint, FINGERPRINT);
  assert.equal(view.diffs?.[0]?.patch, '@@');
  assert.equal(view.actionsSupported, true);
  assert.equal(view.inFlight, null);
  // A second copy of the answer is accepted and stores nothing.
  assert.deepEqual(await w.service.snapshotAnswer(w.runnerId, req.id, { snapshot: snapshot as never }), { accepted: false });
  // Another runner cannot answer it.
  await assert.rejects(w.service.snapshotAnswer(randomUUID(), req.id, { snapshot: snapshot as never }), NotFoundException);
});

test('a commit read: `commit` reaches the runner, a 30-commit answer comes back as 20, a malformed one is 400', { skip }, async (t) => {
  const w = await world(t);
  const controller = new WorkspacesController(w.workspaces, w.service);
  const get = (commit: string | string[]) =>
    controller.mainCheckoutRead({ ownerId: w.ownerId, actorId: w.ownerId } as never, w.workspaceId, 'src/a.ts', commit);
  const commits = Array.from({ length: 30 }, (_, i) => ({
    sha: i.toString(16).padStart(40, '0'), subject: `commit ${i}`, committedAt: new Date().toISOString(), files: [],
  }));
  const snapshot = {
    root: ROOT, branch: 'main', head: HEAD, state: 'clean', upstream: 'origin/main', ahead: 30, behind: 0,
    files: [], fileCount: 0, truncated: false, fingerprint: FINGERPRINT, checkedAt: new Date().toISOString(),
  };
  const roundTrip = async (sha: string, extra: Record<string, unknown>) => {
    const reading = get(sha);
    let handed: MainCheckoutRunnerRequest[] = [];
    for (let i = 0; i < 100 && handed.length === 0; i += 1) {
      handed = await handOut(w);
      if (!handed.length) await new Promise((r) => setTimeout(r, 20));
    }
    const req = handed[0];
    assert.ok(req?.op === 'snapshot');
    assert.equal(req.commit, sha);
    assert.deepEqual(req.diffPaths, ['src/a.ts']);
    await w.service.snapshotAnswer(w.runnerId, req.id, { snapshot: { ...snapshot, ...extra } as never });
    return (await reading).snapshot;
  };

  const bounded = await roundTrip(commits[0].sha, { commits, commitsTruncated: true });
  assert.deepEqual(bounded.commits, commits.slice(0, 20));
  assert.equal(bounded.commitsTruncated, true);
  // A sha-256 repository's sha; and an answer whose two fields are the wrong shape loses both.
  const dropped = await roundTrip('f'.repeat(64), { commits: 'many', commitsTruncated: 'yes' });
  assert.equal('commits' in dropped, false);
  assert.equal('commitsTruncated' in dropped, false);

  const before = await w.prisma.mainCheckoutRequest.count({ where: { ownerId: w.ownerId } });
  for (const bad of ['', 'HEAD', 'abc1234', 'g'.repeat(40), 'a'.repeat(41), 'a'.repeat(63), 'A'.repeat(40), `${HEAD}^`, [HEAD, HEAD]]) {
    await assert.rejects(get(bad), (e: unknown) => e instanceof BadRequestException && e.getStatus() === 400, String(bad));
  }
  assert.equal(await w.prisma.mainCheckoutRequest.count({ where: { ownerId: w.ownerId } }), before, 'nothing queued');
});

test('a read and an action say who asked: a member\'s own runner that is not open is handed only what they did', { skip }, async (t) => {
  const w = await world(t);
  const controller = new WorkspacesController(w.workspaces, w.service);
  const member = { ownerId: w.ownerId, actorId: randomUUID() } as never;
  const requestId = randomUUID();
  await controller.mainCheckoutAct(member, w.workspaceId, { kind: 'push', root: ROOT, fingerprint: FINGERPRINT, requestId } as never);
  const reading = controller.mainCheckoutRead(member, w.workspaceId).catch(() => undefined);
  const asked = () => w.prisma.mainCheckoutRequest.findMany({ where: { ownerId: w.ownerId }, orderBy: { op: 'asc' }, select: { op: true, askedById: true } });
  for (let i = 0; i < 100 && (await asked()).length < 2; i += 1) await new Promise((r) => setTimeout(r, 20));
  const { actorId } = member as { actorId: string };
  assert.deepEqual(await asked(), [{ op: 'action', askedById: actorId }, { op: 'snapshot', askedById: actorId }]);
  for (const { id } of await handOut(w)) await w.service.snapshotAnswer(w.runnerId, id, { error: 'gone' } as never).catch(() => undefined);
  await reading;
});

test('actions are the owner\'s: another owner, or another owner\'s session, is refused', { skip }, async (t) => {
  const w = await world(t);
  const other = await world(t);
  await assert.rejects(w.service.act(other.ownerId, w.workspaceId, {
    kind: 'push', root: ROOT, fingerprint: FINGERPRINT, requestId: randomUUID(),
  } as never), NotFoundException);
  await assert.rejects(w.service.read(other.ownerId, w.workspaceId), NotFoundException);
  await assert.rejects(commit(w, randomUUID(), { initiatedFromSessionId: other.sessionId }), NotFoundException);
  // A malformed request writes nothing.
  await assert.rejects(commit(w, randomUUID(), { message: '   ' }), BadRequestException);
  await assert.rejects(w.service.act(w.ownerId, w.workspaceId, {
    kind: 'push', root: ROOT, fingerprint: FINGERPRINT, files: ['x'], requestId: randomUUID(),
  } as never), BadRequestException);
  assert.equal(await w.prisma.mainCheckoutRequest.count({ where: { ownerId: { in: [w.ownerId, other.ownerId] } } }), 0);
});

test('move: the target must be a worktree session of this workspace and runner', { skip }, async (t) => {
  const w = await world(t);
  const move = (targetSessionId: string) => w.service.act(w.ownerId, w.workspaceId, {
    kind: 'move', root: ROOT, fingerprint: FINGERPRINT, files: ['src/a.ts'], targetSessionId, requestId: randomUUID(),
    initiatedFromSessionId: w.sessionId,
  } as never);
  const elsewhere = await w.prisma.session.create({
    data: { ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.sharedWorkspaceId, title: 's', prompt: 'p', isolationStatus: 'worktree', branch: 'b' },
  });
  await assert.rejects(move(elsewhere.id), /not a session of this workspace/);
  const otherRunner = await w.prisma.runner.create({ data: { ownerId: w.ownerId, name: 'other', tokenHash: `h-${randomUUID()}` } });
  const onOtherRunner = await w.prisma.session.create({
    data: { ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, title: 's', prompt: 'p', isolationStatus: 'worktree', branch: 'b', assignedRunnerId: otherRunner.id },
  });
  await assert.rejects(move(onOtherRunner.id), /another runner/);
  const shared = await w.prisma.session.create({
    data: { ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, title: 's', prompt: 'p', isolationStatus: 'shared-nogit' },
  });
  await assert.rejects(move(shared.id), /no worktree/);
  await assert.rejects(move(randomUUID()), NotFoundException);
  const ok = await move(w.targetId);
  assert.equal(ok.status, 'pending');
  const [handed] = await handOut(w);
  assert.ok(handed.op === 'action' && handed.command.targetBranch === 'orbit/session-2' && handed.command.targetSessionId === w.targetId);
});

test('one action in flight per checkout: the second is ACTION_IN_FLIGHT, with its line, and its requestId keeps it', { skip }, async (t) => {
  const w = await world(t);
  const first = await commit(w);
  assert.equal(first.status, 'pending');
  const secondId = randomUUID();
  const second = await w.service.act(w.ownerId, w.workspaceId, {
    kind: 'push', root: ROOT, fingerprint: FINGERPRINT, requestId: secondId, initiatedFromSessionId: w.sessionId,
  } as never);
  assert.equal(second.status, 'finished');
  assert.equal(second.result?.code, 'ACTION_IN_FLIGHT');
  assert.equal(second.result?.status, 'refused');
  const written = await lines(w);
  assert.equal(written.length, 1);
  assert.equal(written[0].notice, 'Nothing pushed: another action on this main checkout is still running. Try again when it finishes.');
  // The same requestId again answers the same, and writes nothing more.
  assert.deepEqual((await w.service.act(w.ownerId, w.workspaceId, {
    kind: 'push', root: ROOT, fingerprint: FINGERPRINT, requestId: secondId, initiatedFromSessionId: w.sessionId,
  } as never)).result?.code, 'ACTION_IN_FLIGHT');
  assert.equal((await lines(w)).length, 1);
  // Only the first is handed to the runner.
  const handed = await handOut(w);
  assert.equal(handed.length, 1);
  assert.ok(handed[0].op === 'action' && handed[0].command.requestId === first.requestId);
});

test('a checkout the runner has not reported yet: the action is CHECKOUT_NOT_REPORTED, written as a line, never queued', { skip }, async (t) => {
  // A workspace made after its runner started: the runner's heartbeat carries no entry for it yet, but the turn that
  // just ended put a card with Move in front of the person.
  const w = await world(t);
  await w.prisma.runner.update({ where: { id: w.runnerId }, data: { repoHealth: [] as never } });
  const requestId = randomUUID();
  const move = () =>
    w.service.act(w.ownerId, w.workspaceId, {
      kind: 'move', root: ROOT, fingerprint: FINGERPRINT, files: ['src/a.ts'], targetSessionId: w.targetId,
      requestId, initiatedFromSessionId: w.sessionId,
    } as never);
  const answer = await move();
  assert.equal(answer.status, 'finished');
  assert.equal(answer.result?.code, 'CHECKOUT_NOT_REPORTED');
  assert.equal(answer.result?.status, 'refused');
  assert.equal(answer.result?.root, ROOT);
  assert.equal(answer.result?.runnerName, 'orbit-hpc');
  const written = await lines(w);
  assert.equal(written.length, 1);
  assert.equal(written[0].notice, "Nothing moved: orbit-hpc hasn't reported this main checkout yet. Try again in a minute.");
  // The same requestId again answers the same and writes nothing more; nothing is handed to the runner.
  assert.equal((await move()).result?.code, 'CHECKOUT_NOT_REPORTED');
  assert.equal((await lines(w)).length, 1);
  assert.equal((await handOut(w)).length, 0);
  // Once a heartbeat reports it, the same press goes to the runner.
  await w.prisma.runner.update({
    where: { id: w.runnerId },
    data: {
      repoHealth: sanitizeRunnerRepoHealth([
        { root: ROOT, state: 'dirty', branch: 'main', agentIds: [w.workspaceId], head: HEAD, fileCount: 1, truncated: false, fingerprint: FINGERPRINT },
      ]) as never,
    },
  });
  assert.equal((await commit(w)).status, 'pending');
  // The read still has nothing to show before then: a 404 in a sentence, not raw server text.
  await w.prisma.runner.update({ where: { id: w.runnerId }, data: { repoHealth: [] as never } });
  await assert.rejects(w.service.read(w.ownerId, w.workspaceId), (e: unknown) =>
    e instanceof NotFoundException && /hasn't reported its main checkout yet/.test(e.message));
});

test('a repeated requestId answers the first request, before and after its result', { skip }, async (t) => {
  const w = await world(t);
  const requestId = randomUUID();
  assert.deepEqual(await commit(w, requestId), { requestId, status: 'pending' });
  assert.deepEqual(await commit(w, requestId, { message: 'something else entirely' }), { requestId, status: 'pending' });
  assert.equal(await w.prisma.mainCheckoutRequest.count({ where: { ownerId: w.ownerId } }), 1);
  const [handed] = await handOut(w);
  await w.service.actionResult(w.runnerId, handed.id, done(requestId));
  const again = await commit(w, requestId);
  assert.equal(again.status, 'finished');
  assert.equal(again.result?.head, 'c'.repeat(40));
  // The same requestId from another workspace of the owner is not the same request.
  await assert.rejects(w.service.act(w.ownerId, w.sharedWorkspaceId, {
    kind: 'commit', root: ROOT, fingerprint: FINGERPRINT, files: ['src/a.ts'], message: 'm', requestId,
  } as never), ConflictException);
});

test('past its deadline an action is TIMEOUT — never left pending — and is not handed out', { skip }, async (t) => {
  const w = await world(t);
  const claimed = await commit(w);
  const [handed] = await handOut(w);
  // A queued one too: on another root, so it is not refused as in flight.
  await w.prisma.mainCheckoutRequest.create({
    data: {
      ownerId: w.ownerId, workspaceId: w.workspaceId, runnerId: w.runnerId, root: '/srv/other', op: 'action', kind: 'push',
      requestId: randomUUID(), input: {}, expiresAt: new Date(Date.now() + 300_000), initiatedFromSessionId: w.sessionId,
    },
  });
  const later = new Date(Date.now() + 301_000);
  assert.equal(await w.service.expire({ runnerId: w.runnerId, now: later }), 2);
  const rows = await w.prisma.mainCheckoutRequest.findMany({ where: { ownerId: w.ownerId } });
  assert.ok(rows.every((r) => r.state === 'finished'));
  assert.ok(rows.every((r) => (r.result as { code?: string }).code === 'TIMEOUT'));
  const timeoutLine = (await lines(w)).find((l) => l.result.requestId === claimed.requestId);
  assert.ok(timeoutLine);
  assert.match(timeoutLine.notice, /^Timed out: orbit-hpc didn't answer within 5 min, so Orbit stopped waiting\./);
  assert.equal((await handOut(w)).length, 0);
  assert.equal(handed.op, 'action');
  // A sweep again finds nothing.
  assert.equal(await w.service.expire({ runnerId: w.runnerId, now: later }), 0);
});

test('a late result never replaces TIMEOUT; it is kept and written once as its own line', { skip }, async (t) => {
  const w = await world(t);
  const { requestId } = await commit(w);
  const [handed] = await handOut(w);
  await w.service.expire({ runnerId: w.runnerId, now: new Date(Date.now() + 301_000) });
  assert.equal((await lines(w)).length, 1);
  assert.deepEqual(await w.service.actionResult(w.runnerId, handed.id, done(requestId)), { accepted: false });
  assert.deepEqual(await w.service.actionResult(w.runnerId, handed.id, done(requestId)), { accepted: false });
  const row = await w.prisma.mainCheckoutRequest.findFirstOrThrow({ where: { requestId } });
  assert.equal((row.result as { code?: string }).code, 'TIMEOUT');
  assert.equal((row.lateResult as { status?: string }).status, 'done');
  const written = await lines(w);
  assert.equal(written.length, 2, 'the TIMEOUT line and the late result, once');
  assert.match(written[1].notice, /^Committed 1 file to main in the main checkout as ccccccc/);
  assert.equal((await commit(w, requestId)).result?.code, 'TIMEOUT');
  // A repeat of the runner's own result is ignored as well.
  const second = await commit(w);
  const [h2] = await handOut(w);
  assert.deepEqual(await w.service.actionResult(w.runnerId, h2.id, done(second.requestId)), { accepted: true });
  assert.deepEqual(await w.service.actionResult(w.runnerId, h2.id, done(second.requestId, { head: 'e'.repeat(40) })), { accepted: false });
  const kept = await w.prisma.mainCheckoutRequest.findFirstOrThrow({ where: { requestId: second.requestId } });
  assert.equal((kept.result as { head?: string }).head, 'c'.repeat(40));
  assert.equal(kept.lateResult, null);
  assert.equal((await lines(w)).length, 3);
});

test('a result is a system line in the initiating session: a run_event at max(seq)+1 when it is not live', { skip }, async (t) => {
  const w = await world(t);
  await w.prisma.runEvent.createMany({
    data: [1, 2, 3].map((seq) => ({ sessionId: w.sessionId, seq, type: 'assistant', payload: { text: `${seq}` } })),
  });
  const { requestId } = await commit(w);
  const [handed] = await handOut(w);
  await w.service.actionResult(w.runnerId, handed.id, {
    ...done(requestId), status: 'refused', code: 'FINGERPRINT_STALE', paths: ['src/api/retry.ts'],
  } as MainCheckoutActionResult);
  const events = await w.prisma.runEvent.findMany({ where: { sessionId: w.sessionId }, orderBy: { seq: 'asc' } });
  assert.deepEqual(events.map((e) => e.seq), [1, 2, 3, 4]);
  const line = events[3].payload as unknown as MainCheckoutResultNotice;
  assert.equal(events[3].type, 'system');
  assert.equal(events[3].turnId, null);
  assert.equal(line.noticeKind, 'main-checkout-action-result');
  assert.equal(line.notice, 'Nothing committed: the main checkout changed since you looked (src/api/retry.ts).');
  assert.equal(line.result.code, 'FINGERPRINT_STALE');
  assert.equal(await w.prisma.conversationTurn.count({ where: { sessionId: w.sessionId, kind: 'notice' } }), 0);
});

test('a runner\'s ACTION_FAILED is accepted and written as its line; a control-plane code from the runner is not', { skip }, async (t) => {
  const w = await world(t);
  const { requestId } = await commit(w);
  const [handed] = await handOut(w);
  await assert.rejects(
    w.service.actionResult(w.runnerId, handed.id, { ...done(requestId), status: 'refused', code: 'TIMEOUT' } as MainCheckoutActionResult),
    BadRequestException,
  );
  await w.service.actionResult(w.runnerId, handed.id, {
    ...done(requestId), status: 'refused', code: 'ACTION_FAILED', gitMessage: 'no email was given and auto-detection is disabled',
  } as MainCheckoutActionResult);
  const [line] = await lines(w);
  assert.equal(line.result.code, 'ACTION_FAILED');
  assert.equal(
    line.notice,
    'Nothing committed: git couldn\'t commit (“no email was given and auto-detection is disabled”). The main checkout was left as it was.',
  );
  const answer = await commit(w, requestId);
  assert.equal(answer.result?.code, 'ACTION_FAILED');
});

test('a live session on a capable runner gets the line as a `notice` turn for the runner to number', { skip }, async (t) => {
  const w = await world(t);
  await w.prisma.session.update({ where: { id: w.sessionId }, data: { turnState: null, finishedAt: null, assignedRunnerId: w.runnerId } });
  await w.prisma.runEvent.create({ data: { sessionId: w.sessionId, seq: 1, type: 'assistant', payload: { text: 'hi' } } });
  const { requestId } = await commit(w);
  const [handed] = await handOut(w);
  await w.service.actionResult(w.runnerId, handed.id, done(requestId));
  // Nothing written into run_event, where it would take the seq the runner is about to use.
  assert.equal(await w.prisma.runEvent.count({ where: { sessionId: w.sessionId } }), 1);
  const turns = await w.prisma.conversationTurn.findMany({ where: { sessionId: w.sessionId, kind: 'notice' } });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].status, 'PENDING');
  assert.match(turns[0].clientTurnId, /^main-checkout:v1:/);
  const payload = JSON.parse(turns[0].content!) as MainCheckoutResultNotice;
  assert.equal(payload.noticeKind, 'main-checkout-action-result');
  assert.match(payload.notice, /^Committed 1 file to main in the main checkout as ccccccc “Add retry backoff”\. Not pushed yet\. This session's branch is unchanged\.$/);
  // The same session on a runner without the capability is written directly: that runner would not know the kind.
  await w.prisma.runner.update({ where: { id: w.runnerId }, data: { capabilities: [] } });
  await w.prisma.runner.update({ where: { id: w.runnerId }, data: { capabilities: [MAIN_CHECKOUT_GIT_CAPABILITY] } });
  const other = await w.prisma.runner.create({ data: { ownerId: w.ownerId, name: 'old', tokenHash: `h-${randomUUID()}`, capabilities: [] } });
  await w.prisma.session.update({ where: { id: w.sessionId }, data: { assignedRunnerId: other.id } });
  const second = await commit(w);
  const [h2] = await handOut(w);
  await w.service.actionResult(w.runnerId, h2.id, done(second.requestId));
  assert.equal(await w.prisma.conversationTurn.count({ where: { sessionId: w.sessionId, kind: 'notice' } }), 1);
  assert.deepEqual((await w.prisma.runEvent.findMany({ where: { sessionId: w.sessionId }, orderBy: { seq: 'asc' } })).map((e) => e.seq), [1, 2]);
});

test('a commit writes no merge receipt and no landing', { skip }, async (t) => {
  const w = await world(t);
  const count = () => Promise.all([
    w.prisma.sessionMergeReceipt.count(),
    w.prisma.projectLanding.count(),
    w.prisma.projectIntegrationJob.count(),
  ]);
  const before = await count();
  const { requestId } = await commit(w);
  const [handed] = await handOut(w);
  await w.service.actionResult(w.runnerId, handed.id, done(requestId));
  assert.deepEqual(await count(), before);
  const session = await w.prisma.session.findUniqueOrThrow({ where: { id: w.sessionId }, select: { mergeStatus: true } });
  assert.equal(session.mergeStatus, null);
});

test('the managed-branch flag: a project\'s integration line, its landing target, or nothing', { skip }, async (t) => {
  const w = await world(t, { capable: false, branch: 'project/abc' });
  const projectId = (await w.prisma.project.create({
    data: { ownerId: w.ownerId, title: 'Retry backoff', coordinatorWorkspaceId: w.workspaceId, status: ProjectStatus.OPEN },
  })).id;
  await w.prisma.projectCodebase.create({
    data: {
      projectId, ownerId: w.ownerId, canonicalRepoUrl: 'https://github.com/orbit/repo', upstreamRef: 'refs/heads/main',
      integrationRef: 'refs/heads/project/abc', refAuthority: 'REMOTE',
    },
  });
  // Old runner: the read is answered from the heartbeat, and carries the flag.
  const view = await w.service.read(w.ownerId, w.workspaceId);
  assert.equal(view.actionsSupported, false);
  assert.equal(view.snapshot.fingerprint, FINGERPRINT);
  assert.equal(view.snapshot.ahead, 2);
  assert.deepEqual(view.managedBranch, { projectId, projectTitle: 'Retry backoff', role: 'integration-line' });
  assert.deepEqual(await w.service.managedBranch(w.ownerId, w.workspaceId, 'main'),
    { projectId, projectTitle: 'Retry backoff', role: 'landing-target' });
  assert.equal(await w.service.managedBranch(w.ownerId, w.workspaceId, 'feature/x'), null);
  // Not tied to this workspace: no flag.
  assert.equal(await w.service.managedBranch(w.ownerId, w.sharedWorkspaceId, 'project/abc'), null);
  // A settled project lands nothing any more.
  await w.prisma.project.update({ where: { id: projectId }, data: { status: ProjectStatus.DONE } });
  assert.equal(await w.service.managedBranch(w.ownerId, w.workspaceId, 'project/abc'), null);
});

test('an old runner: actions refused with MAIN_CHECKOUT_UNSUPPORTED, nothing queued, the read still works', { skip }, async (t) => {
  const w = await world(t, { capable: false });
  await assert.rejects(commit(w), (error: unknown) => {
    assert.ok(error instanceof ConflictException);
    assert.equal((error.getResponse() as { code?: string }).code, MAIN_CHECKOUT_UNSUPPORTED_CODE);
    return true;
  });
  assert.equal(await w.prisma.mainCheckoutRequest.count({ where: { ownerId: w.ownerId } }), 0);
  const view = await w.service.read(w.ownerId, w.workspaceId);
  assert.equal(view.actionsSupported, false);
  assert.equal(view.snapshot.root, ROOT);
  assert.equal(view.snapshot.fileCount, 3);
  const ws = (await w.workspaces.get(w.ownerId, w.workspaceId)) as unknown as { mainCheckoutActions: boolean };
  assert.equal(ws.mainCheckoutActions, false);
  // Nor does a heartbeat without the capability hand anything out.
  assert.deepEqual(await w.service.dispatch({ runnerId: w.runnerId, capabilities: [] }), []);
});

test('discard: needs files, and a runner that declared the discard capability', { skip }, async (t) => {
  const w = await world(t);
  const discard = (over: Record<string, unknown> = {}) =>
    w.service.act(w.ownerId, w.workspaceId, {
      kind: 'discard', root: ROOT, fingerprint: FINGERPRINT, files: ['src/a.ts'], requestId: randomUUID(), ...over,
    } as never);
  // The git capability alone is a runner from before Discard: refused, nothing queued.
  await assert.rejects(discard(), (error: unknown) => {
    assert.ok(error instanceof ConflictException);
    assert.equal((error.getResponse() as { code?: string }).code, MAIN_CHECKOUT_UNSUPPORTED_CODE);
    return true;
  });
  assert.equal(await w.prisma.mainCheckoutRequest.count({ where: { ownerId: w.ownerId } }), 0);
  await w.prisma.runner.update({
    where: { id: w.runnerId },
    data: { capabilities: [MAIN_CHECKOUT_GIT_CAPABILITY, MAIN_CHECKOUT_DISCARD_CAPABILITY] },
  });
  await assert.rejects(discard({ files: [] }), BadRequestException);
  await assert.rejects(discard({ message: 'x' }), BadRequestException);
  assert.equal((await discard()).status, 'pending');
  const [handed] = await handOut(w);
  assert.equal(handed.op, 'action');
  assert.deepEqual(handed.op === 'action' && handed.command.files, ['src/a.ts']);
  assert.equal(handed.op === 'action' && handed.command.kind, 'discard');
});

test('an offline runner: the action waits with a RUNNER_OFFLINE line, and Cancel ends it before it is handed out', { skip }, async (t) => {
  const w = await world(t);
  await w.prisma.runner.update({ where: { id: w.runnerId }, data: { lastHeartbeatAt: new Date(Date.now() - 3 * 60_000) } });
  const { requestId } = await commit(w);
  let written = await lines(w);
  assert.equal(written.length, 1);
  assert.equal(written[0].result.status, 'waiting');
  assert.match(written[0].notice, /^Waiting for the runner — orbit-hpc hasn't checked in for 3 min\./);
  const cancelled = await w.service.cancel(w.ownerId, w.workspaceId, requestId);
  assert.equal(cancelled.result?.code, 'CANCELLED');
  written = await lines(w);
  assert.equal(written.at(-1)?.notice, 'Cancelled: nothing was changed.');
  assert.equal((await handOut(w)).length, 0);
});

test('set_identity: relayed only to a runner that declared git-identity/v1, with one-line name and email', { skip }, async (t) => {
  const w = await world(t);
  const setIdentity = (over: Record<string, unknown> = {}) =>
    w.service.act(w.ownerId, w.workspaceId, {
      kind: 'set_identity', root: ROOT, fingerprint: FINGERPRINT, name: 'Ada Lovelace', email: 'ada@example.com',
      requestId: randomUUID(), initiatedFromSessionId: w.sessionId, ...over,
    } as never);
  // The git capability alone is a runner from before set_identity: refused with the usual code, nothing queued.
  await assert.rejects(setIdentity(), (error: unknown) => {
    assert.ok(error instanceof ConflictException);
    assert.equal((error.getResponse() as { code?: string }).code, MAIN_CHECKOUT_UNSUPPORTED_CODE);
    assert.match((error.getResponse() as { message?: string }).message ?? '', /too old to set the git name and email/);
    return true;
  });
  assert.equal(await w.prisma.mainCheckoutRequest.count({ where: { ownerId: w.ownerId } }), 0);
  await w.prisma.runner.update({
    where: { id: w.runnerId },
    data: { capabilities: [MAIN_CHECKOUT_GIT_CAPABILITY, MAIN_CHECKOUT_GIT_IDENTITY_CAPABILITY] },
  });
  await assert.rejects(setIdentity({ name: '  ' }), BadRequestException);
  await assert.rejects(setIdentity({ email: 'ada@example.com\nx' }), BadRequestException);
  await assert.rejects(setIdentity({ email: undefined }), BadRequestException);
  await assert.rejects(setIdentity({ files: ['src/a.ts'] }), BadRequestException);
  await assert.rejects(commit(w, randomUUID(), { name: 'Ada' }), BadRequestException);
  assert.equal(await w.prisma.mainCheckoutRequest.count({ where: { ownerId: w.ownerId } }), 0);

  const asked = await setIdentity({ name: ' Ada Lovelace ' });
  assert.equal(asked.status, 'pending');
  const [handed] = await handOut(w);
  assert.equal(handed.op, 'action');
  const command = handed.op === 'action' ? handed.command : null;
  assert.equal(command?.kind, 'set_identity');
  assert.equal(command?.requestId, asked.requestId);
  assert.equal(command?.name, 'Ada Lovelace');
  assert.equal(command?.email, 'ada@example.com');
  assert.equal(command?.files, undefined);

  await w.service.actionResult(w.runnerId, handed.id, {
    requestId: asked.requestId, kind: 'set_identity', root: ROOT, status: 'done', finishedAt: new Date().toISOString(),
  });
  const [line] = await lines(w);
  assert.equal(line.notice, "Saved the git name and email for /srv/repo on orbit-hpc to that repository's .git/config only.");
  assert.equal(line.retry, undefined);
});

test('GIT_IDENTITY_MISSING: the line names the repository and runner and carries the action to send again', { skip }, async (t) => {
  const w = await world(t);
  await w.prisma.runner.update({
    where: { id: w.runnerId },
    data: { capabilities: [MAIN_CHECKOUT_GIT_CAPABILITY, MAIN_CHECKOUT_GIT_IDENTITY_CAPABILITY] },
  });
  const { requestId } = await commit(w);
  const [handed] = await handOut(w);
  await w.service.actionResult(w.runnerId, handed.id, {
    requestId, kind: 'commit', root: ROOT, status: 'refused', code: 'GIT_IDENTITY_MISSING', branch: 'main',
    identityName: 'Ada Lovelace', finishedAt: new Date().toISOString(),
  } as MainCheckoutActionResult);
  const [line] = await lines(w);
  assert.equal(
    line.notice,
    "Nothing committed: git on orbit-hpc has no name or email for /srv/repo, so Orbit couldn't commit. Nothing was changed. Add a name and email to continue.",
  );
  assert.equal(line.result.code, 'GIT_IDENTITY_MISSING');
  assert.equal(line.result.runnerName, 'orbit-hpc');
  assert.equal(line.result.identityName, 'Ada Lovelace');
  assert.equal(line.result.identityEmail, undefined);
  assert.deepEqual(line.retry, {
    kind: 'commit', root: ROOT, fingerprint: FINGERPRINT, files: ['src/a.ts'], message: 'Add retry backoff',
  });
  // The answer to the action's requestId is the refusal; its retry is a new request.
  const again = await commit(w, requestId);
  assert.equal(again.result?.code, 'GIT_IDENTITY_MISSING');
});

// The shared fixture's `identityNotice.payload` is this service's own output: the native clients decode that exact JSON and build
// their set_identity and retry bodies from it (OrbitKit MainCheckoutTests, Android MainCheckoutTest).
test('GIT_IDENTITY_MISSING: the stored notice is the shared fixture identityNotice payload', { skip }, async (t) => {
  const fixture = JSON.parse(
    readFileSync(path.resolve(__dirname, '../../../shared/src/main-checkout-git.fixture.json'), 'utf8'),
  ).identityNotice as { payload: MainCheckoutResultNotice };
  const w = await world(t);
  await w.prisma.runner.update({
    where: { id: w.runnerId },
    data: { capabilities: [MAIN_CHECKOUT_GIT_CAPABILITY, MAIN_CHECKOUT_GIT_IDENTITY_CAPABILITY] },
  });
  const { requestId } = await commit(w);
  const [handed] = await handOut(w);
  await w.service.actionResult(w.runnerId, handed.id, {
    requestId, kind: 'commit', root: ROOT, status: 'refused', code: 'GIT_IDENTITY_MISSING', branch: 'main',
    identityName: 'Ada Lovelace', identityEmail: 'ada@old.example', finishedAt: '2026-11-12T08:00:00.000Z',
  } as MainCheckoutActionResult);
  const [line] = await lines(w);
  assert.deepEqual({ ...line, result: { ...line.result, requestId: 'req-1' } }, fixture.payload);
});


test('R9 checkout routes to the primary AUTO machine unless explicitly selected, and imports by reporting runner', { skip }, async (t) => {
  const w = await world(t, { capable: false });
  const manual = await w.prisma.workspaceMachine.findFirstOrThrow({ where: { workspaceId: w.workspaceId } });
  await w.prisma.workspaceMachine.update({ where: { id: manual.id }, data: { schedulingMode: 'MANUAL' } });
  const runnerB = randomUUID();
  const rootB = '/srv/secondary';
  const repoHealth = sanitizeRunnerRepoHealth([{ root: rootB, state: 'dirty', agentIds: [w.workspaceId] }]) as never;
  await w.prisma.runner.create({ data: { id: runnerB, ownerId: w.ownerId, name: 'runner-b', tokenHash: runnerB, repoHealth } });
  const machineB = await w.prisma.workspaceMachine.create({
    data: { workspaceId: w.workspaceId, ownerId: w.ownerId, runnerId: runnerB, workDir: rootB, position: 1 },
  });

  assert.equal((await w.service.read(w.ownerId, w.workspaceId)).snapshot.root, rootB);
  assert.equal((await w.service.read(w.ownerId, w.workspaceId, [], undefined, manual.id)).snapshot.root, ROOT);
  await w.prisma.runner.updateMany({
    where: { id: { in: [w.runnerId, runnerB] } },
    data: { capabilities: [MAIN_CHECKOUT_GIT_CAPABILITY] },
  });
  const primaryRequest = randomUUID();
  const explicitRequest = randomUUID();
  await commit(w, primaryRequest, { root: rootB });
  await w.service.act(w.ownerId, w.workspaceId, {
    kind: 'commit', root: ROOT, fingerprint: FINGERPRINT, files: ['src/a.ts'], message: 'Save work', requestId: explicitRequest,
  }, manual.id);
  const actions = await w.prisma.mainCheckoutRequest.findMany({
    where: { ownerId: w.ownerId, requestId: { in: [primaryRequest, explicitRequest] } },
  });
  assert.equal(actions.find((row) => row.requestId === primaryRequest)?.runnerId, runnerB);
  assert.equal(actions.find((row) => row.requestId === explicitRequest)?.runnerId, w.runnerId);
  await assert.rejects(w.service.cancel(w.ownerId, w.workspaceId, explicitRequest, machineB.id), NotFoundException);
  assert.equal((await w.service.cancel(w.ownerId, w.workspaceId, explicitRequest, manual.id)).result?.code, 'CANCELLED');
  // A becomes primary while B's action is queued. The unqualified cancel still reaches B's request.
  await w.prisma.workspaceMachine.update({ where: { id: manual.id }, data: { schedulingMode: 'AUTO' } });
  await assert.rejects(w.service.cancel(w.ownerId, w.workspaceId, primaryRequest, manual.id), NotFoundException);
  assert.equal((await w.service.cancel(w.ownerId, w.workspaceId, primaryRequest)).result?.code, 'CANCELLED');

  await w.prisma.workspaceMachine.update({ where: { id: machineB.id }, data: { schedulingMode: 'MANUAL' } });
  const sourceCwd = rootB + '/packages';
  const result = await w.sessions.importSession(w.ownerId, { claudeSessionId: randomUUID(), sourceCwd }, { assignedRunnerId: runnerB });
  assert.equal(result.workspace.id, w.workspaceId);
  assert.equal(result.assignedRunnerId, runnerB);
  assert.equal(result.workspaceMachineId, machineB.id);
  assert.equal(result.importSourceCwd, sourceCwd);
  await assert.rejects(
    w.sessions.importSession(w.ownerId, { claudeSessionId: randomUUID(), sourceCwd }, { assignedRunnerId: w.runnerId }),
    /no workspace of yours on this machine contains/,
  );
});

/** The checkout's repository, another landing that can hold its main, and pushes into it. */
async function pushWorld(t: Parameters<typeof landingHoldWorld>[0]) {
  const w = await world(t);
  const holds = await landingHoldWorld(t, URL!, { line: true });
  const repoUrl = holds.newRepo();
  await w.prisma.workspace.update({ where: { id: w.workspaceId }, data: { repoUrl: `git@github.com:${repoUrl.split('github.com/')[1]}.git` } });
  const project = await holds.newProject(repoUrl, { ownerId: w.ownerId, runnerId: w.runnerId, workspaceId: w.workspaceId });
  const holder = await holds.judged(await holds.submitted(project));
  const push = (over: Record<string, unknown> = {}) => w.service.act(w.ownerId, w.workspaceId, {
    kind: 'push', root: ROOT, fingerprint: FINGERPRINT, requestId: randomUUID(), initiatedFromSessionId: w.sessionId, ...over,
  } as never);
  /** What the runner is handed. */
  const handed = async () => (await handOut(w)).map((one) => {
    assert.ok(one.op === 'action');
    return one;
  });
  const pushed = (request: { id: string; command: { requestId: string } }, over: Partial<MainCheckoutActionResult> = {}) =>
    w.service.actionResult(w.runnerId, request.id, done(request.command.requestId, { kind: 'push', ...over }));
  const stateOf = async (requestId: string) => (await w.prisma.mainCheckoutRequest.findFirstOrThrow({ where: { requestId } })).state;
  return { w, holds, holder, push, handed, pushed, stateOf };
}

test('push while main is held: refused with who holds it and until when; normal again afterwards', { skip }, async (t) => {
  const { w, holds, holder, push, handed, pushed, stateOf } = await pushWorld(t);
  const hold = await holds.start(holder, new Date());
  const requestId = randomUUID();
  const refused = await push({ requestId });
  assert.equal(refused.status, 'finished', 'it does not queue');
  const { code, status, upstream, heldFor, heldUntil } = refused.result!;
  assert.deepEqual([code, status, upstream, heldFor?.title, heldUntil], ['BRANCH_HELD', 'refused', 'origin/main', 'hold', hold.expiresAt!.toISOString()]);
  assert.equal((await push({ requestId })).result?.code, 'BRANCH_HELD', 'the same request answers the same');
  assert.deepEqual(await handed(), [], 'and no runner is given it');
  const [line, ...more] = await lines(w);
  assert.equal(more.length, 0);
  assert.equal(line!.notice, `Nothing pushed: main is held for “hold” until ${hold.expiresAt!.toISOString().slice(11, 16)} UTC, unless extended.`);
  // Nothing else on the checkout waits for it.
  const committed = await commit(w);
  assert.equal(committed.status, 'pending');
  const [request] = await handed();
  await w.service.actionResult(w.runnerId, request!.id, done(committed.requestId));

  await releaseHold(holds.db, { ownerId: w.ownerId, holdId: hold.id });
  const after = await push();
  assert.equal(after.status, 'pending');
  const [normal] = await handed();
  assert.equal(normal!.command.heldBranches, undefined);
  // Who holds a branch is the control plane's to say, not a runner's.
  await pushed(normal!, { heldFor: { projectId: randomUUID(), candidateId: randomUUID(), title: 'made up', private: false }, heldUntil: new Date().toISOString() });
  assert.equal(await stateOf(after.requestId), 'finished');
  const { result } = await w.prisma.mainCheckoutRequest.findFirstOrThrow({ where: { requestId: after.requestId } });
  assert.deepEqual([(result as { heldFor?: unknown }).heldFor, (result as { heldUntil?: unknown }).heldUntil], [undefined, undefined]);
});

test('push asked for before main was held: refused when it is handed out, and by the runner when its upstream is held', { skip }, async (t) => {
  const { w, holds, holder, push, handed, pushed, stateOf } = await pushWorld(t);
  const early = await push();
  assert.equal(early.status, 'pending');
  const hold = await holds.start(holder, new Date());
  assert.equal(hold.state, 'HELD', 'a push no runner has claimed moves nothing yet');
  assert.deepEqual(await handed(), []);
  assert.equal(await stateOf(early.requestId), 'finished');
  assert.equal((await lines(w)).at(-1)!.result.code, 'BRANCH_HELD');

  // The heartbeat said another upstream than the checkout has: only the runner finds out where the push goes.
  const health = (await w.prisma.runner.findUniqueOrThrow({ where: { id: w.runnerId } })).repoHealth as unknown as Array<Record<string, unknown>>;
  await w.prisma.runner.update({ where: { id: w.runnerId }, data: { repoHealth: health.map((one) => ({ ...one, upstream: 'origin/release' })) as never } });
  const elsewhere = await push();
  assert.equal(elsewhere.status, 'pending', 'another branch is not held');
  const [request] = await handed();
  assert.deepEqual([request!.command.targetBranch, request!.command.heldBranches], ['release', ['main']]);
  await pushed(request!, { status: 'refused', code: 'BRANCH_HELD', upstream: 'origin/main' });
  const said = (await lines(w)).at(-1)!.result;
  assert.deepEqual([said.code, said.heldFor?.title, said.heldUntil], ['BRANCH_HELD', 'hold', hold.expiresAt!.toISOString()], 'with who holds it');
});

test('push anyway: the owner\'s push goes into a held branch, alone, and the branch stays held', { skip }, async (t) => {
  const { w, holds, holder, push, handed, pushed, stateOf } = await pushWorld(t);
  const hold = await holds.start(holder, new Date());
  const turn = async () => {
    const { state, turnKind, turnId } = await holds.holdOf(hold.id);
    return [state, turnKind, turnId];
  };
  assert.equal((await push()).result?.code, 'BRANCH_HELD');
  const anyway = await push({ overrideHold: true });
  assert.equal(anyway.status, 'pending');
  const row = await w.prisma.mainCheckoutRequest.findFirstOrThrow({ where: { requestId: anyway.requestId } });
  assert.deepEqual(await turn(), ['HELD', 'PUSH', row.id]);
  const { letFirst } = (await holds.holdOf(hold.id)).figures as { letFirst: Array<Record<string, string>> };
  assert.deepEqual(letFirst.map(({ allowedAt: _, ...one }) => one), [{ kind: 'PUSH', id: row.id, allowedById: w.ownerId }], 'who let it in is written down');
  await holds.line.advance();
  assert.deepEqual(await turn(), ['HELD', 'PUSH', row.id], 'the turn lasts as long as the push');
  // The holder's landing does not go in at the same moment.
  await holds.pass(holder);
  assert.equal((await holds.rowOf(holder.id)).state, 'QUEUED_TO_LAND');
  const [request] = await handed();
  assert.equal(request?.command.requestId, anyway.requestId);
  await pushed(request!);
  assert.equal(await stateOf(anyway.requestId), 'finished');
  assert.deepEqual(await turn(), ['HELD', null, null], 'and the branch is still held');

  // Something is moving the branch already: the push does not go beside it, and leaves nothing behind.
  await holds.candidates.promoteQueue((await holds.rowOf(holder.id)).serialKey);
  assert.equal((await holds.rowOf(holder.id)).state, 'LANDING');
  const refusedId = randomUUID();
  await assert.rejects(push({ overrideHold: true, requestId: refusedId }), (error: { getResponse(): { code?: string } }) => {
    assert.equal(error.getResponse().code, 'LANDING_HOLD_BUSY');
    return true;
  });
  assert.equal(await w.prisma.mainCheckoutRequest.count({ where: { requestId: refusedId } }), 0);

  // Only push takes it.
  await assert.rejects(commit(w, randomUUID(), { overrideHold: true }), BadRequestException);
});

/**
 * A held branch whose landing has passed and waits for its turn, with nothing moving the branch; and a way to stop a
 * transaction half way: `freeze` locks a table against writes from another connection, `waiting` lists what waits for a lock.
 */
async function aboutToLand(t: Parameters<typeof landingHoldWorld>[0]) {
  const p = await pushWorld(t);
  const { w, holds, holder, push, handed, pushed } = p;
  const hold = await holds.start(holder, new Date());
  await push({ overrideHold: true });
  await holds.pass(holder);
  await pushed((await handed())[0]!);
  const stands = async () => {
    const { turnKind } = await holds.holdOf(hold.id);
    return { landing: (await holds.rowOf(holder.id)).state, turn: turnKind };
  };
  assert.deepEqual(await stands(), { landing: 'QUEUED_TO_LAND', turn: null });
  const { serialKey } = await holds.rowOf(holder.id);
  const lands = () => holds.candidates.promoteQueue(serialKey);
  const freeze = async (table: 'landing_hold' | 'project_integration_job') => {
    await holds.side.query('BEGIN');
    await holds.side.query(`LOCK TABLE "${table}" IN SHARE MODE`);
    return async () => void await holds.side.query('ROLLBACK');
  };
  const waiting = async () => (await w.prisma.$queryRaw<Array<{ query: string }>>`
    SELECT "query" FROM pg_stat_activity
     WHERE "wait_event_type" = 'Lock' AND "datname" = current_database() ORDER BY "query_start"`).map((one) => one.query);
  /** Until `count` statements wait for a lock, or `call` has ended. */
  const until = async (count: number, call?: Promise<unknown>) => {
    let ended = false;
    void call?.then(() => { ended = true; }, () => { ended = true; });
    for (const deadline = Date.now() + 15_000; Date.now() < deadline;) {
      if (ended || (await waiting()).length >= count) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return { ended, waiting: await waiting() };
  };
  return { ...p, stands, lands, freeze, until };
}
const BRANCH_LOCK = /pg_advisory_xact_lock\(4002522/;

test('push anyway while the holder is beginning to land: it waits for that, and is refused', { skip }, async (t) => {
  const { w, push, stands, lands, freeze, until } = await aboutToLand(t);
  // The landing has seen that nobody has the turn, and stops where it writes its job.
  const thaw = await freeze('project_integration_job');
  const landing = lands();
  assert.match((await until(1, landing)).waiting[0] ?? '', /project_integration_job/);
  const requestId = randomUUID();
  const pushing = push({ overrideHold: true, requestId });
  const refused = assert.rejects(pushing, (error: { getResponse(): { code?: string } }) => {
    assert.equal(error.getResponse().code, 'LANDING_HOLD_BUSY');
    return true;
  });
  refused.catch(() => undefined);
  const seen = await until(2, pushing);
  await thaw();
  assert.equal(seen.ended, false, 'the push does not go beside it');
  assert.match(seen.waiting[1] ?? '', BRANCH_LOCK);
  assert.ok(await landing);
  await refused;
  assert.deepEqual(await stands(), { landing: 'LANDING', turn: null });
  assert.equal(await w.prisma.mainCheckoutRequest.count({ where: { requestId } }), 0, 'and leaves nothing behind');
});

test('push anyway just before the holder lands: the landing waits until the push has finished', { skip }, async (t) => {
  const { push, handed, pushed, stands, lands, freeze, until } = await aboutToLand(t);
  // The push has seen that the holder is not landing, and stops where it takes the turn.
  const thaw = await freeze('landing_hold');
  const pushing = push({ overrideHold: true });
  assert.match((await until(1, pushing)).waiting[0] ?? '', /landing_hold/);
  const landing = lands();
  const seen = await until(2, landing);
  const meanwhile = await stands();
  await thaw();
  assert.deepEqual([meanwhile.landing, seen.ended], ['QUEUED_TO_LAND', false], 'the landing does not begin beside it');
  assert.match(seen.waiting[1] ?? '', BRANCH_LOCK);
  assert.equal((await pushing).status, 'pending');
  assert.equal(await landing, null);
  assert.deepEqual(await stands(), { landing: 'QUEUED_TO_LAND', turn: 'PUSH' });
  await lands();
  assert.equal((await stands()).landing, 'QUEUED_TO_LAND', 'nor before the push has finished');
  await pushed((await handed())[0]!);
  await lands();
  assert.deepEqual(await stands(), { landing: 'LANDING', turn: null });
});

test('push claimed as main is taken: the hold waits for it, and the next one is refused', { skip }, async (t) => {
  const { w, holds, holder, push, handed, pushed } = await pushWorld(t);
  await push();
  const [request] = await handed();
  const hold = await holds.start(holder, new Date());
  assert.equal(hold.state, 'TAKING');
  // While it is being taken there is no end time to name yet.
  const refused = await push();
  assert.deepEqual([refused.result?.code, refused.result?.heldFor?.title, refused.result?.heldUntil], ['BRANCH_HELD', 'hold', undefined]);
  await pushed(request!);
  await reapLandingHolds(holds.db);
  assert.equal((await holds.holdOf(hold.id)).state, 'HELD');
});
