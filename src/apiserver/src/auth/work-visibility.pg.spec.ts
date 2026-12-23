/**
 * Who sees a piece of team work (auth/work-visibility.ts, docs/team-design.md §7.1), over rows of every shape, on a
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/work-visibility.pg.spec.ts
 *
 * The rule is written twice there, as SQL and as a Prisma `where`. Both are held to a third reading of it, `sees` below,
 * for a member, another member, the two at once and one who sees only what is shared: every combination of the row's own columns, and
 * under each of them every way a task or a session can follow another piece of work.
 *
 * And who reads what Orbit or an agent writes at a piece of work (`readersOf`), and whom an agent reads for
 * (auth/agent-viewer.ts), over the same rows.
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { uuidToBase62 } from '@orbit/shared';
import { Prisma, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { AccountMemberships } from './account-memberships';
import { AgentViewers } from './agent-viewer';
import { reachesHidden, visibleUnderSql, workOver } from './work-places';
import { hiddenFromAll, hiddenFromReaders, hiddenWork, newWorkVisibility, NOBODY, readersOf, visibleSql, visibleWhere, type WorkKind, type WorkViewer } from './work-visibility';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

type Own = { visibility: 'PRIVATE' | 'TEAM'; requestedById: string | null; responsibleId: string | null };
/** A row as the spec made it: what it says of itself, and the rows it follows. */
type Row = { kind: WorkKind; id: string; what: string; own: Own; under: Row[]; landing?: true };

/** The rule, read off the design: a row that follows others is seen by whoever sees all of them, and any other by its own. */
const sees = (person: string, row: Row): boolean =>
  row.under.length > 0
    ? row.under.every((parent) => sees(person, parent))
    : row.own.visibility === 'TEAM' || [row.own.requestedById, row.own.responsibleId].includes(person);

test('both forms of the rule show each reader the same work, whatever it follows', { skip: !URL, timeout: 180_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(URL);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const [m, n] = [randomUUID(), randomUUID()];
  for (const id of [m, n]) await db.user.create({ data: { id, email: `${id}@work-visibility.invalid`, name: id.slice(0, 4), passwordHash: 'x' } });
  const ownerId = randomUUID();
  await db.account.create({ data: {
    id: ownerId, kind: 'TEAM', name: 'Team', slug: `visibility-${RUN}`, plan: 'TEAM',
    members: { create: [{ userId: m, role: 'OWNER' }, { userId: n, role: 'MEMBER' }] },
  } });
  const workspaceId = randomUUID();
  await db.workspace.create({ data: { id: workspaceId, ownerId, name: 'Workspace', enabled: true } });

  const owns: Own[] = (['PRIVATE', 'TEAM'] as const).flatMap((visibility) =>
    [null, m, n].flatMap((requestedById) => [null, m, n].map((responsibleId) => ({ visibility, requestedById, responsibleId }))));
  /** What a row that follows another says of itself: the opposite of it, so a reader of the wrong columns is caught. */
  const opposite = (parent: Row): Own =>
    ({ visibility: sees(NOBODY, parent) ? 'PRIVATE' : 'TEAM', requestedById: null, responsibleId: null });
  const rows: Row[] = [];
  const row = (kind: WorkKind, what: string, own: Own, under: Row[] = []): Row => {
    const made: Row = { kind, id: randomUUID(), what, own, under };
    rows.push(made);
    return made;
  };
  const says = (own: Own) => `${own.visibility}/${own.requestedById?.slice(0, 4) ?? '-'}/${own.responsibleId?.slice(0, 4) ?? '-'}`;
  const session = async (what: string, own: Own, under: Row[], data: Partial<Prisma.SessionUncheckedCreateInput> = {}) => {
    const made = row('session', what, own, under);
    await db.session.create({ data: { id: made.id, title: what, prompt: what, ownerId, creatorId: m, ...own, ...data } });
    return made;
  };

  const [projects, schedules, tasks] = [[] as Row[], [] as Row[], [] as Row[]];
  for (const own of owns) {
    const project = row('project', `project ${says(own)}`, own);
    await db.project.create({ data: { id: project.id, title: project.what, ownerId, ...own } });
    projects.push(project);
    const schedule = row('schedule', `schedule ${says(own)}`, own);
    await db.schedule.create({ data: {
      id: schedule.id, title: schedule.what, intent: 'x', prompt: 'x', ownerId, workspaceId, rule: {}, timezone: 'UTC', startAt: new Date(),
      accessLevel: 'CHECK_ONLY', envelopeWorkspaceId: workspaceId, envelopeAccessLevel: 'CHECK_ONLY', envelopeRunsPerWeek: 1, state: 'PAUSED', ...own,
    } });
    schedules.push(schedule);
    for (const [what, taskOwn, under] of [
      [`task ${says(own)}`, own, []], [`task in ${project.what}`, opposite(project), [project]],
    ] as Array<[string, Own, Row[]]>) {
      const task = row('task', what, taskOwn, under);
      await db.task.create({ data: {
        id: task.id, title: what, ownerId, creatorType: 'USER', creatorId: m, completionCriterion: 'EVIDENCE_JUDGMENT',
        projectId: under[0]?.id ?? null, ...taskOwn,
      } });
      tasks.push(task);
    }
    await session(`session ${says(own)}`, own, []);
  }

  for (const project of projects) {
    const own = opposite(project);
    const coordinator = await session(`coordinator of ${project.what}`, own, [project]);
    await db.project.update({ where: { id: project.id }, data: { coordinatorSessionId: coordinator.id } });
    const judging = await session(`judgment for ${project.what}`, own, [project], { openedBy: 'COORDINATOR_JUDGMENT' });
    await db.projectCoordinatorWake.create({ data: {
      id: randomUUID(), projectId: project.id, event: 'PROJECT_TASKS_SETTLED', subjectType: 'PROJECT', subjectId: project.id, subjectVersion: '1',
      idempotencyKey: `visibility-${project.id}`, status: 'SESSION_OPENED', sessionId: judging.id,
    } });
    const landing = await session(`landing of ${project.what}`, own, [project], { sessionKind: 'LANDING' });
    const gate = await session(`policy gate of ${project.what}`, own, [project], { openedBy: 'POLICY_GATE' });
    const verifier = await session(`landing verifier of ${project.what}`, own, [project], { openedBy: 'LANDING_VERIFIER' });
    for (const each of [landing, gate, verifier]) each.landing = true;
    const { id: codebaseId } = await db.projectCodebase.create({ data: {
      projectId: project.id, ownerId, canonicalRepoUrl: `https://git.invalid/${project.id}`, upstreamRef: 'refs/heads/main',
      integrationRef: 'refs/heads/main', refAuthority: 'REMOTE',
    } });
    const { id: landingId } = await db.projectLanding.create({ data: {
      id: randomUUID(), projectId: project.id, ownerId, codebaseId, subject: 'TASK', taskId: tasks.find((task) => task.under[0] === project)!.id, sessionId: landing.id,
    } });
    const { id: candidateId } = await db.projectLandingCandidate.create({ data: {
      projectId: project.id, ownerId, codebaseId, landingId, serialKey: project.id, policyRevision: 1, upstreamRef: 'refs/heads/main',
      state: 'JUDGING', policySessionId: gate.id,
    } });
    const { id: planId } = await db.projectLandingPlan.create({ data: {
      candidateId, ownerId, candidateCommitSha: 'a'.repeat(40), candidateTreeSha: 'b'.repeat(40), riskLevel: 'LOW', rationale: 'x',
    } });
    await db.projectLandingPlanStep.create({ data: {
      planId, candidateId, ownerId, kind: 'AGENT_CHECK', name: 'x', why: 'x', spec: {}, verifierSessionId: verifier.id,
    } });
  }
  for (const task of tasks) {
    const own = opposite(task);
    const executing = await session(`session of ${task.what}`, own, [task], { taskId: task.id });
    await session(`session about ${task.what}`, own, [task], { contextTaskId: task.id });
    await session(`merge repair of the session of ${task.what}`, own, [executing], { source: 'merge-repair', parentSessionId: executing.id });
  }
  for (const schedule of schedules) {
    const own = opposite(schedule);
    const { id: scheduleRunId } = await db.scheduleRun.create({ data: {
      scheduleId: schedule.id, scheduleRevision: 1, plannedAt: new Date(), trigger: 'SCHEDULED',
    } });
    await session(`run of ${schedule.what}`, own, [schedule], { scheduleRunId, runSource: 'SCHEDULE' });
    await session(`change of ${schedule.what}`, own, [schedule], { changeScheduleId: schedule.id, runSource: 'SCHEDULE_CHANGE' });
  }
  for (const parent of rows.filter((each) => each.what.startsWith('session ') && each.under.length === 0)) {
    await session(`merge repair of ${parent.what}`, opposite(parent), [parent], { source: 'merge-repair', parentSessionId: parent.id });
    // One session starting another puts nothing under it: the new one goes by its own columns.
    await session(`started by ${parent.what}`, opposite(parent), [], { parentSessionId: parent.id });
  }
  // Under two at once: seen by whoever sees both.
  const alone = (own: Own, among: Row[]) => among.find((each) => each.under.length === 0 && says(each.own) === says(own))!;
  const [shared, mine, theirs]: Own[] = [
    { visibility: 'TEAM', requestedById: null, responsibleId: null }, { visibility: 'PRIVATE', requestedById: m, responsibleId: m },
    { visibility: 'PRIVATE', requestedById: n, responsibleId: n },
  ];
  for (const [ofTask, ofSchedule] of [[shared, mine], [mine, shared], [mine, theirs], [mine, mine], [shared, shared]]) {
    const [task, schedule] = [alone(ofTask, tasks), alone(ofSchedule, schedules)];
    await session(`session about ${task.what} that changes ${schedule.what}`, opposite(task), [task, schedule], { contextTaskId: task.id, changeScheduleId: schedule.id });
  }
  // The trigger of migration 2360 names the requester responsible when nobody is, so what each row says is set again.
  for (const { kind, id, own } of rows) {
    await sql.query(`UPDATE "${kind}" SET requested_by_id = $2, responsible_id = $3, visibility = $4::work_visibility WHERE id = $1`,
      [id, own.requestedById, own.responsibleId, own.visibility]);
  }

  const kinds: WorkKind[] = ['session', 'task', 'project', 'schedule'];
  const read = {
    sql: async (viewer: WorkViewer, kind: WorkKind) =>
      (await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT x.id FROM ${Prisma.raw(kind)} x
        WHERE x.owner_id = ${ownerId}::uuid AND ${visibleSql(viewer, kind, 'x')}`)).map(({ id }) => id),
    where: async (viewer: WorkViewer, kind: WorkKind): Promise<string[]> => {
      const select = { id: true } as const;
      const found = {
        session: () => db.session.findMany({ where: { ownerId, AND: [visibleWhere(viewer, 'session')] }, select }),
        task: () => db.task.findMany({ where: { ownerId, AND: [visibleWhere(viewer, 'task')] }, select }),
        project: () => db.project.findMany({ where: { ownerId, AND: [visibleWhere(viewer, 'project')] }, select }),
        schedule: () => db.schedule.findMany({ where: { ownerId, AND: [visibleWhere(viewer, 'schedule')] }, select }),
      };
      return (await found[kind]()).map(({ id }) => id);
    },
  };
  const named = (ids: Iterable<string>) => {
    const asked = new Set(ids);
    return rows.filter(({ id }) => asked.has(id)).map(({ what }) => what).sort();
  };

  for (const [who, people] of [['a member', [m]], ['another member', [n]], ['the two at once', [m, n]], ['a viewer', [NOBODY]]] as const) {
    const viewer: WorkViewer = { ownerId, people };
    const seenByAll = (each: Row) => people.every((person) => sees(person, each));
    const seen = rows.filter(seenByAll);
    for (const kind of kinds) {
      const expected = seen.filter((each) => each.kind === kind);
      assert.ok(expected.length > 0 && expected.length < rows.filter((each) => each.kind === kind).length, `${who}: some ${kind}s and not others`);
      await t.test(`${who} sees ${expected.length} ${kind}s in SQL`, async () => {
        assert.deepEqual(named(await read.sql(viewer, kind)), named(expected.map(({ id }) => id)));
      });
      await t.test(`${who} sees the same ${kind}s through a where, less the sessions a landing runs in`, async () => {
        assert.deepEqual(named(await read.where(viewer, kind)), named(expected.filter((each) => !each.landing).map(({ id }) => id)));
      });
    }
    await t.test(`${who} is told which ids are hidden, and nothing of an id that is no work of the account's`, async () => {
      const hidden = await hiddenWork(db, viewer, [...rows.map(({ id }) => id), randomUUID(), workspaceId]);
      assert.deepEqual(named(hidden), named(rows.filter((each) => !seenByAll(each)).map(({ id }) => id)));
      assert.equal(hidden.size, rows.length - seen.length);
    });
  }

  await t.test('a row under a piece of work is traced to it by its own id, whatever table it is in', async () => {
    const [session, task] = [rows.find((each) => each.kind === 'session')!, tasks[0]];
    const { id: approvalId } = await db.approval.create({ data: { sessionId: session.id, toolName: 'Bash', input: {} } });
    const { id: turnId } = await db.conversationTurn.create({ data: { sessionId: session.id, seq: 1, clientTurnId: 'c', content: 'x' } });
    const { id: commentId } = await db.taskComment.create({ data: { taskId: task.id, authorType: 'USER', authorId: m, body: 'x', sessionId: session.id } });
    const { id: watchId } = await db.watch.create({ data: {
      ownerId, observerType: 'SESSION', observerSessionId: session.id, predicate: {}, action: 'RESUME_SESSION', expiresAt: new Date(),
      targets: { create: [{ targetKind: 'TASK', targetResourceId: task.id }] },
    } });
    const over = async (...ids: string[]) => named(await workOver(db, ownerId, ids));
    assert.deepEqual(await over(approvalId, turnId), [session.what]);
    assert.deepEqual(await over(commentId), [task.what], "a comment is its task's, not the session's that wrote it");
    assert.deepEqual(await over(watchId), named([session.id, task.id]), 'a watch is under who asked for it and what it watches');
    assert.deepEqual(await over(randomUUID(), session.id, workspaceId), []);
  });

  const seenBy = async (viewer: WorkViewer | string, table: string, ids: string[]) => (await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT w.id FROM ${Prisma.raw(table)} w WHERE w.id = ANY(${ids}::uuid[]) AND ${visibleUnderSql(viewer, table, 'w')}`)).map(({ id }) => id).sort();
  const as = (...people: string[]): WorkViewer => ({ ownerId, people });

  await t.test('a row that outlives the session it was under is nobody\'s once that is deleted for good', async () => {
    const session = await db.session.create({ data: { title: 'x', prompt: 'x', ownerId, creatorId: m, visibility: 'TEAM', requestedById: m } });
    const { id } = await db.ownerCardPush.create({ data: { ownerId, cardKey: `gone-${RUN}`, kind: 'EVIDENCE', sessionId: session.id } });
    assert.deepEqual(await seenBy(as(n), 'owner_card_push', [id]), [id]);
    assert.equal(await reachesHidden(db, as(n), [id]), false);
    await db.session.delete({ where: { id: session.id } });
    for (const person of [m, n, NOBODY]) {
      assert.deepEqual(await seenBy(as(person), 'owner_card_push', [id]), [], 'nothing says any more whose it was');
      assert.equal(await reachesHidden(db, as(person), [id]), true);
    }
    assert.deepEqual(await seenBy(ownerId, 'owner_card_push', [id]), [id], 'a person in their own account keeps it');
    const other = await db.project.create({ data: { title: 'x', ownerId: m } });
    const { id: elsewhere } = await db.ownerCardPush.create({ data: { ownerId: m, cardKey: `elsewhere-${RUN}`, kind: 'EVIDENCE', sessionId: other.id } });
    assert.deepEqual(await workOver(db, ownerId, [elsewhere]), [], "another account's row is its own account's to answer for");
  });

  await t.test('a sandbox goes with the session it works for, and one that runs a landing step with that project', async () => {
    // Written past the foreign key: managed_sandbox.account_id still names a person.
    const sandbox = async (columns: Record<string, string>) => {
      const id = randomUUID();
      const names = Object.keys(columns);
      await sql.query('SET session_replication_role = replica');
      await sql.query(`INSERT INTO managed_sandbox (id, account_id, deployment_id, image_ref, pvc_name, cpu, memory_mib, disk_gib${names.map((name) => `, ${name}`).join('')})
        VALUES ($1::uuid, $2, 'spec', 'x', $1::text, 1000, 1024, 10${names.map((_, index) => `, $${index + 3}`).join('')})`, [id, ownerId, ...Object.values(columns)]);
      await sql.query('RESET session_replication_role');
      return id;
    };
    const step = async (project: Row) => (await db.$queryRaw<Array<{ id: string }>>`
      SELECT s.id FROM project_landing_plan_step s JOIN project_landing_candidate k ON k.id = s.candidate_id WHERE k.project_id = ${project.id}::uuid`)[0].id;
    const sessions = rows.filter(({ kind }) => kind === 'session');
    const [ofMine, ofTheirs, ofShared] = [
      await sandbox({ runs_for_session_id: alone(mine, sessions).id }),
      await sandbox({ runs_for_session_id: alone(shared, sessions).id, created_by_session_id: alone(mine, sessions).id }),
      await sandbox({ created_by_session_id: alone(shared, sessions).id }),
    ];
    const [atMine, atShared, terminal] = [
      await sandbox({ purpose: `[landingStep:${await step(alone(mine, projects))}] landing shell attempt 1: checks` }),
      await sandbox({ purpose: `[landingStep:${await step(alone(shared, projects))}] landing shell attempt 1: checks` }),
      await sandbox({ purpose: '[landingStep:not a step] made in a terminal' }),
    ];
    const all = [ofMine, ofTheirs, ofShared, atMine, atShared, terminal];
    assert.deepEqual(await seenBy(as(m), 'managed_sandbox', all), [...all].sort());
    assert.deepEqual(await seenBy(as(n), 'managed_sandbox', all), [ofTheirs, ofShared, atShared, terminal].sort());
  });

  await t.test('a list of rows under work leaves out those a reader does not see, and of a watch any that is under one', async () => {
    const [mySession, theirTask, sharedTask] = [alone(mine, rows.filter(({ kind }) => kind === 'session')), alone(theirs, tasks), alone(shared, tasks)];
    const watchOn = async (task: Row) => (await db.watch.create({ data: {
      ownerId, observerType: 'SESSION', observerSessionId: mySession.id, predicate: {}, action: 'RESUME_SESSION', expiresAt: new Date(),
      targets: { create: [{ targetKind: 'TASK', targetResourceId: task.id }] },
    } })).id;
    const [onTheirs, onShared] = [await watchOn(theirTask), await watchOn(sharedTask)];
    const commentOn = async (task: Row) => (await db.taskComment.create({ data: { taskId: task.id, authorType: 'USER', authorId: m, body: 'x' } })).id;
    const [atTheirs, atShared] = [await commentOn(theirTask), await commentOn(sharedTask)];
    assert.deepEqual(await seenBy(as(m), 'watch', [onTheirs, onShared]), [onShared]);
    assert.deepEqual(await seenBy(as(n), 'watch', [onTheirs, onShared]), [], 'neither is asked for by a session of theirs');
    assert.deepEqual(await seenBy(as(n), 'task_comment', [atTheirs, atShared]), [atTheirs, atShared].sort());
    assert.deepEqual(await seenBy(as(NOBODY), 'task_comment', [atTheirs, atShared]), [atShared]);
    assert.deepEqual(await seenBy(ownerId, 'watch', [onTheirs, onShared]), [onTheirs, onShared].sort());

    const ids = [theirTask.id, sharedTask.id, alone(mine, tasks).id, workspaceId];
    assert.deepEqual([...await hiddenFromAll(db, ownerId, [m, m], ids)], [theirTask.id]);
    assert.deepEqual([...await hiddenFromAll(db, ownerId, [m, n], ids)], [], 'one of them sees each');
    assert.deepEqual([...await hiddenFromAll(db, ownerId, [null, null], ids)].sort(), [theirTask.id, alone(mine, tasks).id].sort());
    assert.deepEqual([...await hiddenFromAll(db, ownerId, [ownerId], ids)], [], 'a person in their own account');
  });

  await t.test('the readers of a piece of work are the members who see it, and nobody in particular once the team does or none of them is left', async () => {
    for (const each of rows) {
      const members = [m, n].filter((person) => sees(person, each));
      assert.deepEqual((await readersOf(db, ownerId, each.id, each.kind)).sort(), sees(NOBODY, each) || members.length === 0 ? [NOBODY] : members.sort(), each.what);
    }
    for (const id of [null, randomUUID()]) assert.deepEqual(await readersOf(db, ownerId, id), [NOBODY], 'no work of the team\'s');
    assert.deepEqual(await readersOf(db, m, rows[0].id), [m], 'a person in their own account reads all of it');

    const ids = [theirs, shared, mine].map((own) => alone(own, tasks).id);
    const hiddenAt = async (own: Own, among: Row[], kind?: WorkKind) => named(await hiddenFromReaders(db, ownerId, alone(own, among).id, ids, kind));
    assert.deepEqual(await hiddenAt(mine, rows.filter(({ kind }) => kind === 'session')), [alone(theirs, tasks).what]);
    assert.deepEqual(await hiddenAt(shared, projects, 'project'), named([ids[0], ids[2]]), 'whoever joins the team reads what is written at shared work');
  });

  await t.test('an agent reads for whoever sent the message it answers, and otherwise for everybody who reads its session', async () => {
    const memberships = new AccountMemberships(db as unknown as PrismaService);
    const agents = new AgentViewers(db as unknown as PrismaService, memberships);
    const newRunner = async () => (await db.runner.create({ data: { id: randomUUID(), ownerId, name: 'x', tokenHash: randomUUID() } })).id;
    const [here, there] = [await newRunner(), await newRunner()];
    const newSession = async (own: Own) => (await db.session.create({ data: { title: 'x', prompt: 'x', ownerId, creatorId: m, assignedRunnerId: here, ...own } })).id;
    const [inMine, inShared] = [await newSession(mine), await newSession(shared)];
    const reads = async (runnerId: string, caller: unknown) => [...(await agents.viewerFor({ id: runnerId, ownerId }, caller)).people].sort();
    let seq = 0;
    const turn = async (sessionId: string, sentById: string | null) =>
      (await db.conversationTurn.create({ data: { sessionId, seq: ++seq, clientTurnId: `turn-${seq}`, content: 'x', status: 'IN_FLIGHT', sentById } })).id;

    await turn(inMine, null);
    const nobodys = await turn(inShared, null);
    assert.deepEqual(await reads(here, inMine), [m], 'nobody sent the turn, and one member reads the session');
    assert.deepEqual(await reads(here, inShared), [NOBODY], 'the team reads it');
    // The member's own default is independent of what their agent makes during an unattended turn.
    assert.equal(await newWorkVisibility(db, ownerId, m), 'PRIVATE');
    await db.accountMember.update({ where: { accountId_userId: { accountId: ownerId, userId: m } }, data: { newWorkVisibility: 'TEAM' } });
    assert.equal(await newWorkVisibility(db, ownerId, m), 'TEAM');
    assert.equal(await newWorkVisibility(db, ownerId, n), 'PRIVATE');
    assert.equal(await newWorkVisibility(db, ownerId, m, inMine), 'PRIVATE');
    const made = await db.task.create({ data: {
      ownerId, creatorId: here, creatorType: 'AGENT', requestedById: m, title: 'made in shared conversation',
      visibility: await newWorkVisibility(db, ownerId, m, inShared), completionCriterion: 'EVIDENCE_JUDGMENT',
    } });
    assert.equal(made.visibility, 'TEAM');
    assert.deepEqual([...await hiddenWork(db, await agents.viewerFor({ id: here, ownerId }, inShared), [made.id])], [], 'later unattended read sees the work');
    const inherited = rows.find((row) => row.kind === 'session' && row.under.length > 0 && sees(NOBODY, row) && row.own.visibility === 'PRIVATE')!;
    assert.equal(await newWorkVisibility(db, ownerId, m, inherited.id), 'TEAM');
    await db.accountMember.update({ where: { accountId_userId: { accountId: ownerId, userId: m } }, data: { newWorkVisibility: 'PRIVATE' } });
    const makes = async (sessionId: string) => [...(await agents.makerFor({ id: here, ownerId }, sessionId)).people];
    const inTheirs = await newSession({ visibility: 'TEAM', requestedById: n, responsibleId: m });
    assert.deepEqual([await reads(here, inTheirs), await makes(inTheirs)], [[NOBODY], [m]], 'what it makes there is for the one who answers for the session');
    await turn(inTheirs, n);
    assert.deepEqual([await reads(here, inTheirs), await makes(inTheirs)], [[n], [n]]);
    const theirMessage = await turn(inShared, n);
    assert.deepEqual(await reads(here, uuidToBase62(inShared)), [n], 'they asked');
    await turn(inShared, m);
    assert.deepEqual(await reads(here, inShared), [m, n].sort(), 'both did, and both read the answer');
    assert.deepEqual([...(await agents.viewerOfTurn(ownerId, inShared, theirMessage)).people], [n]);
    assert.deepEqual([...(await agents.viewerOfTurn(ownerId, inShared, nobodys)).people], [NOBODY]);
    await db.conversationTurn.updateMany({ where: { sessionId: inShared, sentById: { not: null } }, data: { status: 'ANSWERED' } });
    assert.deepEqual(await reads(here, inShared), [NOBODY], 'a message answered is no longer asking');

    // What a call names is taken from a session this runner hosts, or runs a SubAgent for.
    for (const caller of [undefined, '', 'not an id', randomUUID()]) assert.deepEqual(await reads(here, caller), [NOBODY]);
    assert.deepEqual(await reads(there, inMine), [NOBODY], 'it runs on another machine');
    const { id: runId } = await db.subagentRun.create({ data: {
      ownerId, sessionId: inMine, toolUseId: 'x', type: 'general', definitionSource: 'builtin', decision: {}, status: 'RUNNING', targetRunnerId: there,
    } });
    assert.deepEqual(await reads(there, inMine), [m]);
    await db.subagentRun.update({ where: { id: runId }, data: { status: 'DONE' } });
    assert.deepEqual(await reads(there, inMine), [NOBODY]);

    // The sender as they are in the team now.
    await turn(inShared, n);
    await db.accountMember.updateMany({ where: { accountId: ownerId, userId: n }, data: { role: 'VIEWER' } });
    assert.deepEqual(await reads(here, inShared), [NOBODY], 'a viewer sees what is shared');
    await db.accountMember.updateMany({ where: { accountId: ownerId, userId: n }, data: { role: 'MEMBER', removedAt: new Date() } });
    assert.deepEqual(await reads(here, inShared), [NOBODY], 'and so does one who has left');
    await db.accountMember.updateMany({ where: { accountId: ownerId, userId: n }, data: { removedAt: null } });

    assert.deepEqual((await agents.viewerFor({ id: here, ownerId: m }, undefined)).people, [m], 'in a person\'s own account an agent sees all of it');
  });

  await t.test('the account itself, as a person in their own is, sees every row and has nothing added to a query', async () => {
    for (const reader of [ownerId, { ownerId, people: [ownerId] }]) {
      assert.equal(visibleSql(reader, 'session', 's').sql, 'TRUE');
      assert.deepEqual(visibleWhere(reader, 'session'), {});
      assert.equal((await hiddenWork(db, reader, rows.map(({ id }) => id))).size, 0);
    }
  });
});
