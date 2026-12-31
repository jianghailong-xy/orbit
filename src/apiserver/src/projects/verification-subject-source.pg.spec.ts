/**
 * Where a verification task's run starts in a project bound to a repository
 * (docs/project-source-contract.md §4.1 P1, v1.5).
 *
 * Every one of them used to be refused 503 "checkpoint resolution is not wired up yet", and marking the task
 * codeless was the only way to run it. Each case starts a verification through POST /tasks/:id/execute, as Run
 * does, and reads the session it made; none of the tasks is codeless:
 *
 *  (a) a subject that landed, by the line or through a landing candidate: REMOTE, on a commit the line holds;
 *  (b) a subject whose commit has not landed: RUNNER_LOCAL, on the machine that has it and no other;
 *  (c) a subject with no commit of its own here: the line's tip (P5), or what it depends on (P4);
 *  (d) a subject with no candidate yet: 409 BASE_SHA_UNAVAILABLE, and no session is made.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/verification-subject-source.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { uuidToBase62 } from '@orbit/shared';
import { Prisma } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { localAuthorityBindings, sessionSourceSnapshot } from './session-source';

const URL = process.env.COORDINATOR_PG_URL;
const REPO = 'https://github.com/acme/widgets';
const BRANCH = 'project/line';
const LINE = `refs/heads/${BRANCH}`;
const sha = () => randomUUID().replaceAll('-', '').padEnd(40, '0');

test('a verification starts from what its subject made', { skip: !URL, timeout: 300_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL! });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const servers: Apiserver[] = [];
  t.after(async () => {
    await Promise.all(servers.map((server) => server.stop()));
    await db.$disconnect();
    await sql.end();
  });

  const secret = randomUUID();
  servers.push(await startApiserver(URL!, secret, { ORBIT_MULTI_MACHINE_READS: 'true' }));
  const ownerId = randomUUID();
  const email = `${ownerId}@verification-subject.invalid`;
  await db.user.create({ data: { id: ownerId, email, name: 'owner', passwordHash: 'x' } });
  const login = await new JwtService({ secret }).signAsync({ sub: ownerId, email });

  const runner = (name = `r-${randomUUID()}`) => db.runner.create({
    data: { ownerId, name, tokenHash: randomUUID(), status: 'ONLINE', lastHeartbeatAt: new Date() },
  });
  async function workspace(runnerIds: string[], more: { repoUrl?: string; workDirIsGit?: boolean } = {}) {
    const probe = { workDirIsGit: more.workDirIsGit ?? true, workDirExists: true };
    const made = await db.workspace.create({
      data: {
        ownerId, runnerId: runnerIds[0]!, name: `w-${randomUUID()}`, workDir: '/repo', enableWorktree: true,
        repoUrl: more.repoUrl ?? null, ...probe,
      },
    });
    for (const [position, runnerId] of runnerIds.entries()) {
      await db.workspaceMachine.create({ data: { ownerId, workspaceId: made.id, runnerId, workDir: '/repo', position, ...probe } });
    }
    return made.id;
  }

  const [first, second] = [await runner(), await runner('build-box')];
  /** Both machines, `first` ahead of `second`: a run nothing constrains starts on `first`. */
  const both = await workspace([first.id, second.id]);
  const project = await db.project.create({ data: { ownerId, title: 'p', status: 'OPEN' } });
  await db.projectCodebase.create({
    data: {
      ownerId, projectId: project.id, canonicalRepoUrl: REPO, remoteName: 'origin', refAuthority: 'REMOTE',
      upstreamRef: 'refs/heads/main', integrationRef: LINE, integrationStartedAt: new Date(),
    },
  });

  const newTask = (more: Partial<Prisma.TaskUncheckedCreateInput> = {}) => db.task.create({
    data: {
      ownerId, creatorType: 'USER', creatorId: ownerId, completionCriterion: 'VERIFICATION', projectId: project.id,
      assigneeId: both, title: `t-${randomUUID()}`, engine: 'codex', ...more,
    },
  });

  let clock = Date.now() - 3_600_000;
  /** A finished work session of `taskId` on `second` that committed `tip`; `more` says what else happened. */
  const worked = (taskId: string, tip: string | null, more: Partial<Prisma.SessionUncheckedCreateInput> = {}) => {
    const baseSha = sha();
    const at = new Date(clock += 60_000);
    return db.session.create({
      data: {
        ownerId, creatorId: ownerId, taskId, workspaceId: both, assignedRunnerId: second.id, title: 'work', prompt: 'work',
        provider: 'codex', startsTaskWork: true, isolationStatus: 'worktree', branch: `orbit/${randomUUID()}`,
        baseSha, branchSha: tip ?? baseSha, turnState: null, createdAt: at, finishedAt: at, ...more,
      },
    });
  };
  /** Receipts as a landing job writes them. The line rebases what it takes, so `source` is on no branch afterwards. */
  const landing = async (
    subject: { taskId: string; sessionId: string }, source: string, to: string, from: string, landedSha: string,
  ) => MergeReceiptService.fromIntegrationJob(db, {
    ownerId, projectId: project.id, ...subject, jobId: randomUUID(), state: 'LANDED', sourceBranch: from, targetBranch: to,
    sourceSha: source, targetShaBefore: sha(), landedSha, rebaseBaseSha: sha(), testedTreeSha: null, landedTreeSha: null,
    mainSyncSha: null,
  });

  const execute = (taskId: string, server = servers[0]!) =>
    call(server, 'POST', `/api/tasks/${uuidToBase62(taskId)}/execute`, login, {});
  const verifierOf = (subjectId: string, more: Partial<Prisma.TaskUncheckedCreateInput> = {}) =>
    newTask({ verifiesTaskId: subjectId, ...more });

  /** Start a verification of `subjectId` and read its one session back. */
  async function verify(subjectId: string, more: { dependsOn?: string; server?: Apiserver } = {}) {
    const task = await verifierOf(subjectId);
    if (more.dependsOn) await db.taskDependency.create({ data: { taskId: task.id, dependsOnTaskId: more.dependsOn } });
    const reply = await execute(task.id, more.server);
    assert.ok(reply.status === 200 || reply.status === 201, reply.text);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: task.id } })).codeless, false);
    return db.session.findFirstOrThrow({ where: { taskId: task.id } });
  }
  type Run = Awaited<ReturnType<typeof verify>>;
  const pinned = (run: Run, commit: string, authority: 'REMOTE' | 'RUNNER_LOCAL') => {
    assert.deepEqual(
      [run.sourceState, run.sourceKind, run.sourceRevisionSha, run.sourceRef, run.sourceRefAuthority],
      ['SELECTED', 'VERIFICATION_SUBJECT', commit, null, authority],
    );
    assert.match(run.sourceReason ?? '', new RegExp(`it verifies commit ${commit.slice(0, 8)}`));
    assert.ok(run.branch, 'a pinned run has a branch of its own');
  };
  const refused = async (taskId: string, wanted: string, server?: Apiserver) => {
    const reply = await execute(taskId, server);
    assert.equal(reply.status, 409, reply.text);
    assert.equal(reply.json.code, wanted, reply.text);
    assert.equal(await db.session.count({ where: { taskId } }), 0);
    return reply.json.message as string;
  };

  // Before anything lands on the line, so its tip is still called main (§1.5 L10).
  await t.test('(c) a subject with no commit of its own here: the verification starts from the line', async () => {
    const elsewhere = await workspace([second.id], { repoUrl: 'https://github.com/acme/gadgets' });
    const folder = await workspace([second.id], { workDirIsGit: false });
    const cases: Array<[string, () => Promise<{ id: string }>]> = [
      ['a gate with no work of its own', () => newTask({ completionPolicy: 'VERIFICATION_PASSED' })],
      ['it finished and committed nothing', async () => {
        const subject = await newTask();
        await worked(subject.id, null);
        return subject;
      }],
      ['it worked in another repository', async () => {
        const subject = await newTask({ assigneeId: elsewhere });
        await worked(subject.id, sha(), { workspaceId: elsewhere });
        return subject;
      }],
      ['it worked in a folder that is no repository', async () => {
        const subject = await newTask({ assigneeId: folder });
        await worked(subject.id, null, { workspaceId: folder, isolationStatus: 'shared-nogit', branch: null, baseSha: null, branchSha: null });
        return subject;
      }],
    ];
    for (const [what, make] of cases) {
      const run = await verify((await make()).id);
      assert.deepEqual([run.sourceKind, run.sourceRef, run.sourceRefAuthority], ['PROJECT_UPSTREAM', 'refs/heads/main', 'REMOTE'], what);
      assert.equal(run.assignedRunnerId, first.id, `${what}: nothing ties the run to a machine`);
    }
  });

  await t.test('(a) a subject that landed on the line: its commit there, from any machine', async () => {
    const [source, landed] = [sha(), sha()];
    const subject = await newTask();
    const work = await worked(subject.id, source);
    await landing({ taskId: subject.id, sessionId: work.id }, source, BRANCH, work.branch!, landed);
    const run = await verify(subject.id);
    pinned(run, landed, 'REMOTE');
    assert.equal(run.assignedRunnerId, first.id, 'not the machine that made it: the remote has the commit');
  });

  for (const from of ['the project branch', 'the task branch'] as const) {
    await t.test(`(a) a subject a landing candidate took upstream (receipt from ${from})`, async () => {
      const [source, landed, upstream] = [sha(), sha(), sha()];
      const subject = await newTask();
      const work = await worked(subject.id, source);
      const ids = { taskId: subject.id, sessionId: work.id };
      await landing(ids, source, BRANCH, work.branch!, landed);
      await landing(ids, source, 'main', from === 'the project branch' ? BRANCH : work.branch!, upstream);
      pinned(await verify(subject.id), landed, 'REMOTE');
    });
  }

  /** A DONE task whose work was delivered and landed: what a dependent requires is its commit on the line. */
  async function delivered() {
    const [source, landed] = [sha(), sha()];
    const task = await newTask({ completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0 });
    const work = await worked(task.id, source);
    await db.task.update({
      where: { id: task.id },
      data: {
        status: 'DONE', deliveredSha: source, deliveredBaseSha: work.baseSha, deliveredBranch: work.branch,
        deliveredSessionId: work.id, deliveredAt: work.finishedAt,
      },
    });
    await landing({ taskId: task.id, sessionId: work.id }, source, BRANCH, work.branch!, landed);
    return { id: task.id, landed };
  }

  await t.test('(a) a delivered subject the verification also waits for: the pin contains what it requires', async () => {
    const subject = await delivered();
    const run = await verify(subject.id, { dependsOn: subject.id });
    pinned(run, subject.landed, 'REMOTE');
    assert.deepEqual(run.sourceRequiredContains, [subject.landed]);
  });

  await t.test('(c) a gate whose verification waits on landed work: the line that contains it', async () => {
    const prerequisite = await delivered();
    const gate = await newTask({ completionPolicy: 'VERIFICATION_PASSED' });
    const run = await verify(gate.id, { dependsOn: prerequisite.id });
    assert.deepEqual([run.sourceKind, run.sourceRef, run.sourceRequiredContains], ['DEPENDENCY_CLOSURE', LINE, [prerequisite.landed]]);
  });

  await t.test('(b) a subject whose commit has not landed: on the machine that has it', async () => {
    const tip = sha();
    const subject = await newTask();
    await worked(subject.id, tip);
    // A retry that died before it did anything does not stand in for the run that did the work.
    await worked(subject.id, null, { assignedRunnerId: first.id, lastTurnOutcome: 'FAILED' });
    const run = await verify(subject.id);
    pinned(run, tip, 'RUNNER_LOCAL');
    assert.equal(run.assignedRunnerId, second.id, 'not the first machine, which does not have the commit');
    const claimed = sessionSourceSnapshot(run, (await localAuthorityBindings(prisma, [run])).get(run.id));
    assert.deepEqual([claimed?.revisionSha, claimed?.refAuthority, claimed?.authorityRunnerId], [tip, 'RUNNER_LOCAL', second.id]);

    // With no such machine in the verification's workspace, the refusal says which one it needs.
    const stranded = await verifierOf(subject.id, { assigneeId: await workspace([first.id]) });
    assert.match(await refused(stranded.id, 'SUBJECT_RUNNER_REQUIRED'), /only on build-box,/);
  });

  await t.test('(b) work done after a landing is what is verified, not the old landing', async () => {
    const [source, again] = [sha(), sha()];
    const subject = await newTask();
    const work = await worked(subject.id, source);
    await landing({ taskId: subject.id, sessionId: work.id }, source, BRANCH, work.branch!, sha());
    await worked(subject.id, again, { finishedAt: new Date(Date.now() + 60_000) });
    pinned(await verify(subject.id), again, 'RUNNER_LOCAL');
  });

  await t.test('(b) the same where task runs still follow the workspace\'s own runner', async () => {
    const server = await startApiserver(URL!, secret, { ORBIT_MULTI_MACHINE_READS: 'false' });
    servers.push(server);
    const tip = sha();
    const subject = await newTask();
    await worked(subject.id, tip);
    const run = await verify(subject.id, { server });
    pinned(run, tip, 'RUNNER_LOCAL');
    assert.equal(run.assignedRunnerId, second.id);
    const stranded = await verifierOf(subject.id, { assigneeId: await workspace([first.id]) });
    assert.match(await refused(stranded.id, 'SUBJECT_RUNNER_REQUIRED', server), /only on build-box,/);
  });

  await t.test('(d) a subject with no candidate yet refuses, and never falls to the line', async () => {
    const cases: Array<[string, (subjectId: string) => Promise<unknown>]> = [
      ['it never ran', async () => undefined],
      ['it is still running', (id) => worked(id, sha(), { finishedAt: null, turnState: 'IN_FLIGHT' })],
      ['its only run failed with nothing committed', (id) => worked(id, null, { lastTurnOutcome: 'FAILED' })],
      ['it left changes no commit carries', (id) => worked(id, null, { worktreeDirty: true })],
    ];
    for (const [what, arrange] of cases) {
      const subject = await newTask();
      await arrange(subject.id);
      assert.match(await refused((await verifierOf(subject.id)).id, 'BASE_SHA_UNAVAILABLE'), /no finished commit yet/, what);
    }
  });
});
