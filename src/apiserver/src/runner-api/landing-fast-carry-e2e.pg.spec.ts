/**
 * FAST_REBASE_AND_LAND end to end (docs/design/parallel-landing-queue.md §1.2, §3.9): the production apiserver over
 * PostgreSQL, this repository's Go runner, real git repositories, and this repository's own .orbit/landing-scopes.json.
 *
 * Every step goes through the door production uses. The coordinator's session submits a finished task; the runner
 * prepares, checks and lands what its heartbeats hand it; and the Policy Gate's two answers are given as its session.
 * Those answers are the only words a model would have written, and they are written here, so a candidate that lands
 * without another one landed without a model turn.
 *
 * Each case moves main between the checks and the verdict that lets the candidate land:
 *
 *   - past a tree nothing in the candidate depends on: it lands on the new main within the 90 seconds, on a tree of its
 *     own, with no second review;
 *   - past anything that could have spoilt its checks: nothing is pushed, the line is free at once, and the Policy Gate
 *     is asked again, about a candidate that keeps its place in the queue.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/landing-fast-carry-e2e.pg.spec.ts
 *
 * Needs COORDINATOR_PG_URL (the script provides a disposable one), git and Go. Nothing reaches the network or a model.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import { type PrismaClient, RunnerStatus, SessionDispatchOrigin, TaskCompletionCriterion, TaskStatus } from '@prisma/client';
import { AgentProvider } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver } from '../auth/pat-test-apiserver';
import { sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import '../test-support/daemon-routes-over-http';

const URL = process.env.COORDINATOR_PG_URL;
const REPO = path.resolve(__dirname, '../../../..');
const RUNNER_GO = path.join(REPO, 'src/runner-go');
const SCOPES_FILE = '.orbit/landing-scopes.json';
const SCOPES = readFileSync(path.join(REPO, SCOPES_FILE), 'utf8');
/** The rules with everything taken out that could stop a carry: what a candidate would write to let itself through. */
const NO_RULES = JSON.stringify({
  ...JSON.parse(SCOPES) as object, globalInvalidators: [], directoryCollisionPrefixes: [], scopes: [{ id: 'nothing', match: ['none/**'], dependsOn: [] }],
});

const KOTLIN = 'src/android/app/Theme.kt';
const SWIFT = 'src/macos/OrbitKit/Sources/OrbitKit/Theme.swift';
const WEB = 'src/web/src/theme.ts';
const GO = 'src/runner-go/main.go';
const MIGRATIONS = 'src/apiserver/prisma/migrations';

interface Case {
  what: string;
  /** What the candidate changes, and what main changes under it: a path to its new content. */
  candidate: Record<string, string>;
  main: Record<string, string>;
  /** Why it is not carried; null when it is. */
  refusal: string | null;
}
const lines = (first: string, last: string) => [first, ...Array.from({ length: 20 }, (_, i) => `line ${i}`), last, ''].join('\n');
const SEED: Record<string, string> = Object.fromEntries([KOTLIN, SWIFT, WEB, GO].map((file) => [file, lines('first', 'last')]));
const CASES: Case[] = [
  { what: 'a tree nothing of it depends on', candidate: { [KOTLIN]: lines('mine', 'last') }, main: { [GO]: lines('theirs', 'last') }, refusal: null },
  // Git would merge it without a conflict.
  { what: 'the same file', candidate: { [KOTLIN]: lines('mine', 'last') }, main: { [KOTLIN]: lines('first', 'theirs') }, refusal: 'FAST_CARRY_SCOPE_OVERLAP' },
  { what: 'the web tree that OrbitKit reads', candidate: { [SWIFT]: lines('mine', 'last') }, main: { [WEB]: lines('theirs', 'last') }, refusal: 'FAST_CARRY_SCOPE_OVERLAP' },
  { what: 'the shared package it builds against', candidate: { [KOTLIN]: lines('mine', 'last') }, main: { 'src/shared/src/enums.ts': 'theirs' }, refusal: 'FAST_CARRY_SCOPE_OVERLAP' },
  { what: 'a global invalidator', candidate: { [KOTLIN]: lines('mine', 'last') }, main: { 'contracts/wiki.contract.json': '{}' }, refusal: 'FAST_CARRY_GLOBAL_INVALIDATOR' },
  {
    what: 'another migration beside its own',
    candidate: { [`${MIGRATIONS}/9001_mine/migration.sql`]: 'SELECT 1;' },
    main: { [`${MIGRATIONS}/9002_theirs/migration.sql`]: 'SELECT 2;' },
    refusal: 'FAST_CARRY_COLLISION_DIR',
  },
  {
    what: 'the web tree, when the candidate rewrote the rules',
    candidate: { [SWIFT]: lines('mine', 'last'), [SCOPES_FILE]: NO_RULES },
    main: { [WEB]: lines('theirs', 'last') },
    refusal: 'FAST_CARRY_GLOBAL_INVALIDATOR',
  },
];

test('a checked candidate lands on a main that moved, or is checked again, through the real server, runner and git', {
  skip: !URL,
  timeout: 600_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const side = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
  await side.connect();
  await verifyCoordinatorPgIdentity(side);
  await side.end();
  const prisma: PrismaClient = prismaClientFor(URL);
  t.after(() => prisma.$disconnect().catch(() => undefined));
  const scratch = mkdtempSync(path.join(tmpdir(), 'fast-carry-e2e-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));

  const binary = path.join(scratch, 'runner.test');
  const [server] = await Promise.all([
    startApiserver(URL, `fast-carry-e2e-${randomUUID()}`),
    promisify(execFile)('go', ['test', '-c', '-tags', 'landingfastcarrye2e', '-o', binary, '.'], { cwd: RUNNER_GO, maxBuffer: 32 * 1024 * 1024 }),
  ]);
  t.after(() => server.stop());

  // ── one account, one machine, and a repository and project of its own for each case ─────────────
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const token = `fast-carry-e2e-${randomUUID()}`;
  await prisma.user.create({ data: { id: ownerId, email: `${ownerId}@test.invalid`, name: 'fast-carry', passwordHash: 'x' } });
  await prisma.runner.create({
    data: { id: runnerId, ownerId, name: 'fast-carry', tokenHash: sha256(token), status: RunnerStatus.ONLINE, maxConcurrent: 8 },
  });

  const home = path.join(scratch, 'home');
  mkdirSync(home);
  writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Fast Carry\n\temail = fast-carry@test.invalid\n[init]\n\tdefaultBranch = main\n');
  const env = { PATH: process.env.PATH, TMPDIR: tmpdir(), HOME: home, ORBIT_HOME: path.join(home, 'orbit'), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (dir: string, ...args: string[]) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
  /** Commit `files` on `from` in a checkout of its own beside the runner's, and push the commit as `ref`. */
  function push(origin: string, from: string, ref: string, files: Record<string, string>): string {
    const dir = mkdtempSync(path.join(scratch, 'author-'));
    git(dir, 'init', '--quiet');
    git(dir, 'remote', 'add', 'origin', origin);
    if (from) {
      git(dir, 'fetch', '--quiet', 'origin', from);
      git(dir, 'checkout', '--quiet', '--detach', from);
    }
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), content);
    }
    git(dir, 'add', '--all', '--force');
    git(dir, 'commit', '--quiet', '-m', `Change ${Object.keys(files).join(', ')}`);
    git(dir, 'push', '--quiet', 'origin', `HEAD:${ref}`);
    return git(dir, 'rev-parse', 'HEAD');
  }

  let runnerLog = '';
  const runner = spawn(binary, ['-test.run', '^TestLandingFastCarryRunnerProcess$', '-test.v', '-test.timeout', '590s'], {
    cwd: RUNNER_GO, env: { ...env, ORBIT_FAST_CARRY_E2E_URL: `http://127.0.0.1:${server.port}`, ORBIT_FAST_CARRY_E2E_TOKEN: token },
  });
  for (const stream of [runner.stdout, runner.stderr]) stream.on('data', (chunk: Buffer) => { runnerLog += chunk.toString('utf8'); });
  t.after(async () => {
    const ended = new Promise((resolve) => { runner.once('exit', resolve); });
    runner.stdin.end();
    if (runner.exitCode === null) await Promise.race([ended, sleep(20_000).then(() => runner.kill('SIGKILL'))]);
  });

  async function until<T>(what: string, read: () => Promise<T | null | false>): Promise<T> {
    for (const deadline = Date.now() + 120_000; Date.now() < deadline; await sleep(100)) {
      const value = await read();
      if (value) return value;
      assert.equal(runner.exitCode, null, `the runner ended:\n${runnerLog.slice(-4_000)}`);
    }
    throw new Error(`${what} never came\n--- runner\n${runnerLog.slice(-4_000)}\n--- server\n${server.output().slice(-4_000)}`);
  }
  async function post(route: string, sessionId: string, body: unknown) {
    const answer = await call(server, 'POST', `/api/runner/projects/${route}`, token, body, { 'x-orbit-session-id': sessionId });
    assert.ok(answer.status >= 200 && answer.status < 300, `${route} answered ${answer.status}: ${answer.text}`);
    return answer.json;
  }

  const candidateOf = (id: string) => prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id } });
  const reach = (id: string, state: string) => until(`${id} at ${state}`, async () => {
    const candidate = await candidateOf(id);
    assert.ok(!candidate.settledAt || candidate.state === state, `${id} ended ${candidate.state} on its way to ${state}\n${runnerLog.slice(-4_000)}`);
    return candidate.state === state && candidate;
  });
  /** The session that reviews the candidate, once it is there: the candidate says PLANNING just before it is opened. */
  const reviewOf = async (id: string) => {
    const { policySessionId } = await reach(id, 'PLANNING');
    return (await until(`the review of ${id}`, () => prisma.session.findFirst({
      where: { id: policySessionId!, openedBy: 'POLICY_GATE' }, select: { id: true },
    }))).id;
  };
  const reviewsIn = async (projectId: string) => (await prisma.projectLandingCandidate.findMany({
    where: { projectId, policySessionId: { not: null } }, select: { policySessionId: true }, orderBy: { createdAt: 'asc' },
  })).map((candidate) => candidate.policySessionId);

  async function run(one: Case) {
    const place = mkdtempSync(path.join(scratch, 'case-'));
    const origin = path.join(place, 'origin.git');
    const workDir = path.join(place, 'checkout');
    git(place, 'init', '--quiet', '--bare', origin);
    const root = push(origin, '', 'refs/heads/main', { ...SEED, [SCOPES_FILE]: SCOPES });
    git(place, 'clone', '--quiet', origin, workDir);

    const [workspaceId, coordinatorSessionId, projectId, taskId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const [repoUrl, taskRef] = [`https://git.test.invalid/fast-carry/${projectId}`, `refs/heads/orbit/task/${taskId}`];
    const change = push(origin, root, taskRef, one.candidate);
    await prisma.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: one.what, enabled: true, workDir, repoUrl } });
    await reconcileMachineFromWorkspace(prisma, workspaceId);
    await prisma.session.create({
      data: {
        id: coordinatorSessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, title: 'coordinator',
        prompt: 'coordinate', provider: AgentProvider.CODEX, engine: AgentProvider.CODEX, model: 'gpt-5-codex', numTurns: 1,
        dispatchOrigin: SessionDispatchOrigin.USER, startedAt: new Date(), runtimeSessionId: `rt-${coordinatorSessionId}`,
      },
    });
    await prisma.project.create({ data: { id: projectId, ownerId, title: one.what, coordinatorWorkspaceId: workspaceId, coordinatorSessionId } });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    const codebase = await prisma.projectCodebase.create({
      data: {
        projectId, ownerId, canonicalRepoUrl: repoUrl, rootCommitSha: root, upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main',
        integrationRefSource: 'EXPLICIT', deliveryMode: 'PLATFORM', refAuthority: 'REMOTE', integrationStartedAt: new Date(),
      },
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId, ownerId, authority: 'AUTOMATIC', policyText: 'Look at the change.', hardGuardrails: [], policyRevision: 1,
        confirmedAt: new Date(), confirmedByUserId: ownerId,
      },
    });
    await prisma.task.create({
      data: {
        id: taskId, ownerId, projectId, creatorType: 'USER', creatorId: ownerId, title: one.what, status: TaskStatus.DONE,
        completionCriterion: TaskCompletionCriterion.OWNER_CONFIRMED, deliveredSha: change, deliveredBaseSha: root,
        deliveredBranch: `orbit/task/${taskId}`, deliveredAt: new Date(),
      },
    });
    await prisma.projectIntegrationJob.create({
      data: {
        projectId, ownerId, codebaseId: codebase.id, taskId, kind: 'STAGE_TASK', state: 'LANDED', serialKey: `${repoUrl}#${taskRef}`,
        targetRef: taskRef, upstreamRef: 'refs/heads/main', sourceRef: taskRef, sourceSha: change, landedSha: change,
        testedTreeSha: git(origin, 'rev-parse', `${change}^{tree}`), landedTreeSha: git(origin, 'rev-parse', `${change}^{tree}`),
        idempotencyKey: `staged-${taskId}`, finishedAt: new Date(),
      },
    });

    // Submitted, prepared, planned and checked, with main where it was.
    await post(`${projectId}/landings/candidates`, coordinatorSessionId, { taskIds: [taskId] });
    const { id } = await prisma.projectLandingCandidate.findFirstOrThrow({ where: { projectId } });
    const policySessionId = await reviewOf(id);
    await post(`${projectId}/landings/${id}/policy-gate/plan`, policySessionId, {
      riskLevel: 'LOW', rationale: 'One look at the change.', staticDiffFindings: ['Reads well.'], wikiSourcesUsed: [], explicitlySkipped: [],
      stages: [{ stageIndex: 0, steps: [{ kind: 'SHELL', id: 'seen', name: 'The change is there', command: `test -f ${Object.keys(one.candidate)[0]}`, why: 'It is the change' }] }],
    });
    const checked = await reach(id, 'JUDGING');

    const moved = push(origin, root, 'refs/heads/main', one.main);
    await post(`${projectId}/landings/${id}/policy-gate/verdict`, policySessionId, { verdict: 'PASS', summary: 'Green.' });
    const parent = await reach(id, 'SUPERSEDED');
    const child = await prisma.projectLandingCandidate.findFirstOrThrow({ where: { catchUpFromId: id } });
    assert.deepEqual([parent.candidateTreeSha, child.baseSha, child.fastCarried], [checked.candidateTreeSha, moved, one.refusal === null]);
    assert.ok(parent.queuedToLandAt);
    assert.deepEqual(child.queuedToLandAt, parent.queuedToLandAt, 'it keeps its place in the queue');
    return { projectId, origin, taskId, root, moved, parent, childId: child.id };
  }

  await Promise.all(CASES.map((one) => t.test(`main moved past ${one.what}: ${one.refusal ?? 'carried'}`, async () => {
    const { projectId, origin, taskId, root, moved, parent, childId } = await run(one);

    if (one.refusal !== null) {
      const job = await prisma.projectIntegrationJob.findFirstOrThrow({ where: { landingId: parent.landingId, kind: 'LAND_CANDIDATE' } });
      assert.deepEqual([job.state, job.errorCode, (job.errorDetail as { fastCarryRefusal?: string }).fastCarryRefusal], ['ERROR', 'TARGET_MOVED', one.refusal]);
      assert.equal(git(origin, 'rev-parse', 'refs/heads/main'), moved, 'nothing was pushed');
      // The runner prepares it on the new main, and the Policy Gate is asked about it.
      const again = await reviewOf(childId);
      assert.deepEqual(await reviewsIn(projectId), [parent.policySessionId, again]);
      return;
    }

    const landed = await reach(childId, 'LANDED');
    const main = git(origin, 'rev-parse', 'refs/heads/main');
    assert.deepEqual([landed.candidateCommitSha, landed.landedSha, landed.candidateTreeSha], [main, main, git(origin, 'rev-parse', `${main}^{tree}`)]);
    git(origin, 'merge-base', '--is-ancestor', moved, main);
    // Byte for byte the change that was checked, on a tree that is not the one it was checked on.
    const delta = (from: string, to: string) => git(origin, 'diff-tree', '-r', '-z', '--no-renames', from, to);
    assert.equal(delta(moved, main), delta(root, parent.candidateCommitSha!));
    assert.notEqual(landed.candidateTreeSha, parent.candidateTreeSha);

    const job = await prisma.projectIntegrationJob.findFirstOrThrow({ where: { landingId: landed.landingId, kind: 'LAND_CANDIDATE' } });
    assert.deepEqual([job.state, job.testedTreeSha, job.landedTreeSha], ['LANDED', landed.candidateTreeSha, landed.candidateTreeSha]);
    assert.ok(job.finishedAt!.getTime() - job.claimedAt!.getTime() < 90_000);
    const plan = await prisma.projectLandingPlan.findUniqueOrThrow({ where: { candidateId: childId } });
    const steps = await prisma.projectLandingPlanStep.findMany({ where: { candidateId: childId } });
    assert.deepEqual([plan.origin, plan.candidateTreeSha, steps.map((step) => [step.status, step.originalReceiptBaseSha])], [
      'FAST_CARRY_ATTESTED', landed.candidateTreeSha, [['FAST_CARRIED', root]],
    ]);
    const proof = landed.fastCarryProof as Record<string, unknown>;
    assert.deepEqual([landed.fastCarryFromBaseSha, proof.verifiedCommitSha, proof.verifiedTreeSha, proof.scopesBlobSha, proof.upstreamPaths], [
      root, parent.candidateCommitSha, parent.candidateTreeSha, git(origin, 'rev-parse', `${root}:${SCOPES_FILE}`), Object.keys(one.main),
    ]);
    const receipt = await prisma.sessionMergeReceipt.findFirstOrThrow({ where: { taskId, targetBranch: 'main' } });
    const { testedTreeSha, landedTreeSha, fastCarry } = receipt.detail as Record<string, unknown>;
    assert.deepEqual([receipt.result, receipt.targetShaAfter, testedTreeSha, landedTreeSha, fastCarry], [
      'MERGED', main, landed.candidateTreeSha, landed.candidateTreeSha, { verifiedTreeSha: parent.candidateTreeSha, fromBaseSha: root },
    ]);
    assert.deepEqual(await reviewsIn(projectId), [parent.policySessionId], 'its one review is the one before main moved');
  })));
});
