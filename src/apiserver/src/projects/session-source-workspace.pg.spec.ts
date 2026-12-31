/**
 * Where a project task's run starts is decided from its workspace, not from a codeless mark
 * (docs/project-source-contract.md v1.5, SR5 and P0').
 *
 * Seen on project Reforge: it was bound to a repository although its folder only holds several of them, and
 * every task was refused SOURCE_WORK_DIR_NOT_GIT until somebody marked it codeless. Each case starts a task
 * through POST /tasks/:id/execute, as Run does, and none of the tasks is codeless:
 *
 *  (a) a project whose folder is not a git repository, with an old binding nothing landed through;
 *  (b) a workspace that names another repository;
 *  (c) a git project's task on a workspace with no git checkout on any machine;
 *  (d) an unprobed folder is still pinned, and one git machine among others takes the run;
 *  (e) a task that names a commit still needs a checkout;
 *  (f) a fork is let into a project with such an old binding, and a refusal recorded on it no longer stands.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/session-source-workspace.pg.spec.ts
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
import { FORK_REFUSAL_STANDS_SQL, recordForkDispatchRefusal } from '../tasks/task-dispatch-refusal';
import { assertForkPlacement } from '../tasks/task-fork';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { offProjectCodebase } from './session-source';

const URL = process.env.COORDINATOR_PG_URL;
const REPO = 'https://github.com/acme/widgets';
const LINE = 'refs/heads/project/line';

test("a project task's run starts from what its workspace holds", { skip: !URL, timeout: 300_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL! });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  let server: Apiserver | undefined;
  t.after(async () => { await server?.stop(); await db.$disconnect(); await sql.end(); });

  const secret = randomUUID();
  server = await startApiserver(URL!, secret, { ORBIT_MULTI_MACHINE_READS: 'true' });
  const ownerId = randomUUID();
  const email = `${ownerId}@source-workspace.invalid`;
  await db.user.create({ data: { id: ownerId, email, name: 'owner', passwordHash: 'x' } });
  const login = await new JwtService({ secret }).signAsync({ sub: ownerId, email });

  /** A workspace with one machine per entry, each probed as that entry says (null: nobody has looked). */
  async function workspace(machines: Array<boolean | null>, more: { repoUrl?: string; source?: 'GITHUB' } = {}) {
    const ids: string[] = [];
    const runners: string[] = [];
    for (const _ of machines) {
      const runner = await db.runner.create({
        data: { ownerId, name: `r-${randomUUID()}`, tokenHash: randomUUID(), status: 'ONLINE', lastHeartbeatAt: new Date() },
      });
      runners.push(runner.id);
    }
    const probe = (isGit: boolean | null) => ({ workDirIsGit: isGit, workDirExists: isGit === null ? null : true });
    const made = await db.workspace.create({
      data: {
        ownerId, runnerId: runners[0]!, name: `w-${randomUUID()}`, workDir: '/repo', enableWorktree: true, ...probe(machines[0]!),
        repoUrl: more.repoUrl ?? null, ...(more.source ? { source: more.source, githubRepoId: 1n } : {}),
      },
    });
    for (const [position, isGit] of machines.entries()) {
      const machine = await db.workspaceMachine.create({
        data: { ownerId, workspaceId: made.id, runnerId: runners[position]!, workDir: '/repo', position, ...probe(isGit) },
      });
      ids.push(machine.id);
    }
    return { id: made.id, machines: ids, runners };
  }

  /** A project bound to REPO; `folder` is its coordination workspace, `started` whether its line ever landed anything. */
  async function project(folder?: string, started = false) {
    const row = await db.project.create({ data: { ownerId, title: 'p', status: 'OPEN', coordinatorWorkspaceId: folder ?? null } });
    const codebase = await db.projectCodebase.create({
      data: {
        ownerId, projectId: row.id, canonicalRepoUrl: REPO, remoteName: 'origin', refAuthority: 'REMOTE',
        upstreamRef: 'refs/heads/main', integrationRef: LINE, integrationStartedAt: started ? new Date() : null,
      },
    });
    return { id: row.id, codebaseId: codebase.id };
  }

  const newTask = (projectId: string, assigneeId: string, more: Partial<Prisma.TaskUncheckedCreateInput> = {}) => db.task.create({
    data: {
      ownerId, creatorType: 'USER', creatorId: ownerId, completionCriterion: 'EVIDENCE_JUDGMENT', projectId, assigneeId,
      title: `t-${randomUUID()}`, engine: 'codex', ...more,
    },
  });

  const execute = (taskId: string) => call(server!, 'POST', `/api/tasks/${uuidToBase62(taskId)}/execute`, login, {});

  /** Run a new task there and read its one session back. */
  async function run(projectId: string, assigneeId: string, more: Partial<Prisma.TaskUncheckedCreateInput> = {}) {
    const task = await newTask(projectId, assigneeId, more);
    const reply = await execute(task.id);
    assert.ok(reply.status === 200 || reply.status === 201, reply.text);
    const after = await db.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(after.codeless, false);
    assert.equal(after.dispatchRefusal, null);
    return db.session.findFirstOrThrow({ where: { taskId: task.id } });
  }
  const unbound = (session: Awaited<ReturnType<typeof run>>, why: RegExp) => {
    assert.equal(session.sourceState, 'UNBOUND');
    assert.equal(session.sourceKind, null);
    assert.equal(session.sourceRepoUrl, null);
    assert.match(session.sourceReason ?? '', why);
  };
  const detail = async (sessionId: string) => {
    const reply = await call(server!, 'GET', `/api/sessions/${uuidToBase62(sessionId)}`, login);
    assert.equal(reply.status, 200, reply.text);
    return reply.json as { mergeTarget: string | null; sourceReason: string | null };
  };

  await t.test('(a) a folder that is no repository, bound before that was refused: the run starts there', async () => {
    const folder = await workspace([false], { repoUrl: `${REPO}.git` });
    const old = await project(folder.id);
    const session = await run(old.id, folder.id);
    unbound(session, /belongs to no project code line/);
    const read = await detail(session.id);
    assert.equal(read.mergeTarget, 'main', 'not project/line: the line of a binding not in force is no merge target');
    assert.equal(read.sourceReason, session.sourceReason);
  });

  await t.test('(b) a workspace that names another repository', async () => {
    const elsewhere = await workspace([true], { repoUrl: 'git@github.com:acme/gadgets.git' });
    const bound = await project();
    unbound(await run(bound.id, elsewhere.id), /repository is ssh:\/\/github\.com\/acme\/gadgets, not this project's/);
    // Another spelling of the project's own repository, or none recorded, is still its codebase.
    for (const repoUrl of ['git@github.com:Acme/widgets.git', undefined]) {
      const session = await run(bound.id, (await workspace([true], { repoUrl })).id);
      assert.equal(session.sourceState, 'SELECTED', String(repoUrl));
      assert.equal(session.sourceRef, 'refs/heads/main');
      assert.match(session.sourceReason ?? '', /ordinary task of this project's code line/);
    }
    const pinned = await run(bound.id, elsewhere.id, { pinnedRevision: 'a'.repeat(40) });
    assert.equal(pinned.sourceKind, 'PINNED_REVISION', 'a task that names a commit of the codebase keeps it');
  });

  await t.test('(c) no machine of the workspace holds a git checkout', async () => {
    const bound = await project((await workspace([true])).id, true);
    const one = await workspace([false]);
    unbound(await run(bound.id, one.id), /not a git checkout on any of its machines/);
    const two = await workspace([false, false]);
    const session = await run(bound.id, two.id);
    unbound(session, /not a git checkout on any of its machines/);
    assert.equal(session.workspaceMachineId, two.machines[0]);
  });

  await t.test('(d) an unknown folder is still pinned, and the git machine takes the run', async () => {
    const bound = await project();
    const unknown = await run(bound.id, (await workspace([null])).id);
    assert.equal(unknown.sourceState, 'SELECTED');
    const mixed = await workspace([false, true]);
    const onGit = await run(bound.id, mixed.id);
    assert.equal(onGit.sourceState, 'SELECTED');
    assert.equal(onGit.workspaceMachineId, mixed.machines[1]);
    const maybe = await workspace([false, null]);
    const onUnknown = await run(bound.id, maybe.id);
    assert.equal(onUnknown.sourceState, 'SELECTED');
    assert.equal(onUnknown.workspaceMachineId, maybe.machines[1]);
    // A clone's folder is its repository, whatever the last probe found.
    const clone = await workspace([false], { source: 'GITHUB' });
    assert.equal(await offProjectCodebase(prisma, clone.id, { canonicalRepoUrl: REPO }), null);
  });

  await t.test('(e) a task that names a commit is refused where there is no checkout, and no session is made', async () => {
    const task = await newTask((await project()).id, (await workspace([false])).id, { pinnedRevision: 'a'.repeat(40) });
    const refused = await execute(task.id);
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json.code, 'SOURCE_WORK_DIR_NOT_GIT');
    assert.equal(await db.session.count({ where: { taskId: task.id } }), 0);
  });

  await t.test('(f) a fork reads the same binding, and so does a refusal recorded on it', async () => {
    const folder = await workspace([false]);
    const other = await workspace([true]);
    const old = await project(folder.id);
    const live = await project(folder.id, true);
    const fork = { forkRunnerId: folder.runners[0]!, forkSessionId: randomUUID() };
    await assertForkPlacement(prisma, ownerId, fork, { projectId: old.id, assigneeId: folder.id });
    await assert.rejects(
      assertForkPlacement(prisma, ownerId, fork, { projectId: live.id, assigneeId: folder.id }),
      (error: { getResponse?: () => { code?: string } }) => error.getResponse?.().code === 'FORK_IN_BOUND_PROJECT',
    );
    const task = await newTask(old.id, other.id, {
      ...fork, forkSha: 'a'.repeat(40), forkBaseHead: 'a'.repeat(40), forkIncludesUncommitted: false,
    });
    const stands = async () => (await db.$queryRaw<Array<{ stands: boolean }>>`
      SELECT ${FORK_REFUSAL_STANDS_SQL} AS stands FROM task t WHERE t.id = ${task.id}::uuid`)[0]!.stands;
    const recorded = await recordForkDispatchRefusal(prisma, task.id, { code: 'FORK_SOURCE_NOT_REACHABLE', message: 'x' }, new Date());
    assert.equal(recorded?.placement?.codebaseId, null);
    assert.equal(await stands(), true, 'recorded and judged on the same facts');
    // As the refusal was recorded while the old binding still counted.
    await db.task.update({
      where: { id: task.id },
      data: { dispatchRefusal: { ...recorded, code: 'FORK_IN_BOUND_PROJECT', placement: { ...recorded!.placement, codebaseId: old.codebaseId } } as never },
    });
    assert.equal(await stands(), false, 'the task is offered again');
  });
});
