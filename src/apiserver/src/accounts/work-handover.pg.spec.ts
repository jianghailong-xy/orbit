/**
 * Putting someone else in charge of a piece of team work (docs/team-design.md §5; AccountsService.handOver, over
 * PATCH /account/work/:kind/:id/responsible): by the one in charge of it, or by an admin where it is shared with the
 * team, and recorded with who did it. An admin hands no private work on. What is under the work goes with it, whichever
 * way it follows it. And who is in charge once the one who was has left.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/work-handover.pg.spec.ts
 *
 * That the new person then decides, and nobody else, is auth/decisions.pg.spec.ts's. Not destructive: every row belongs to
 * an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Prisma } from '@prisma/client';

import { NOT_IN_CHARGE } from '../auth/work-decisions';
import { visibleSql, type WorkKind } from '../auth/work-visibility';
import type { PushService } from '../push/push.service';
import { privateWorkTeam, refusalOf } from '../test-support/private-work-team';
import { ACCOUNT_NOT_FOUND } from '../auth/jwt-auth.guard';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { AccountsService, TEAM_MEMBER_NOT_FOUND, TEAM_VIEWER_NOT_IN_CHARGE, WORK_PART_OF_OTHER_WORK } from './accounts.service';

const URL = process.env.COORDINATOR_PG_URL;

test('someone else is put in charge of a piece of team work', { skip: !URL, concurrency: 1, timeout: 180_000 }, async (t) => {
  // O's work is private and M's is shared, unless a case says otherwise. Both are a MEMBER.
  const { db, prisma, sql, o, m, ownerId, user, member, workspaceId, by, session, task, project } = await privateWorkTeam(t, URL);
  const [admin, owner, viewer, outsider] = [await member('ADMIN'), await member('OWNER'), await member('VIEWER'), await user()];
  const badges: string[] = [];
  type PassedOn = Parameters<PushService['notifyWorkPassedOn']>[0];
  /** What was said of work that passed on when somebody left. */
  const told: PassedOn[] = [];
  const accounts = new AccountsService(prisma, {
    scheduleBadgeSync: (id: string) => badges.push(id), notifyWorkPassedOn: async (word: PassedOn) => { told.push(word); },
  } as never, { changed: () => undefined } as never, { publishForUser: () => undefined, markRunnerChanged: () => undefined } as never);
  const schedule = async (person: string, what: string): Promise<string> =>
    (await db.schedule.create({ data: {
      ...by(person, what), intent: 'x', prompt: 'x', workspaceId, rule: {}, timezone: 'UTC', startAt: new Date(), accessLevel: 'CHECK_ONLY',
      envelopeWorkspaceId: workspaceId, envelopeAccessLevel: 'CHECK_ONLY', envelopeRunsPerWeek: 1, state: 'PAUSED',
    } })).id;
  const make: Readonly<Record<WorkKind, (person: string, what: string) => Promise<string>>> = { session, task, project, schedule };
  const KINDS = Object.keys(make) as WorkKind[];

  const hand = (actorId: string, kind: WorkKind, id: string, to: string) => accounts.handOver(ownerId, actorId, kind, id, to);
  const inChargeOf = async (kind: WorkKind, id: string): Promise<string> =>
    (await sql.query(`SELECT responsible_id FROM "${kind}" WHERE id = $1`, [id])).rows[0].responsible_id;
  /** What the handovers of one piece of work left in Activity, oldest first. */
  const recorded = async (id: string) =>
    (await db.activity.findMany({ where: { type: 'team.work_handed_over', payload: { path: ['id'], equals: id } }, orderBy: { createdAt: 'asc' } }))
      .map(({ actorId, payload }) => ({ actorId, ...(payload as object) }));
  const refusedAs = async (doing: Promise<unknown>) => (await refusalOf(doing)) as { code?: string; responsibleId?: string };

  await t.test('shared work, by an admin or an owner who is not in charge of it: recorded with them', async () => {
    for (const kind of KINDS) {
      const id = await make[kind](m, `shared ${kind}`);
      assert.deepEqual(await hand(admin, kind, id, o), { id, responsibleId: o });
      assert.equal(await inChargeOf(kind, id), o, kind);
      assert.deepEqual(await hand(owner, kind, id, owner), { id, responsibleId: owner }, 'an owner takes it on themselves');
      assert.deepEqual(await recorded(id), [
        { actorId: admin, accountId: ownerId, kind, id, from: m, to: o },
        { actorId: owner, accountId: ownerId, kind, id, from: o, to: owner },
      ]);
    }
    assert.ok(badges.length === 2 * KINDS.length && badges.every((id) => id === ownerId), "the team's badges are counted again");
  });

  await t.test('private work, by nobody but the one in charge of it', async () => {
    for (const kind of KINDS) {
      const id = await make[kind](o, `private ${kind}`);
      // One the admin asked for, and so sees.
      const asked = await make[kind](o, `asked for ${kind}`);
      await sql.query(`UPDATE "${kind}" SET requested_by_id = $2 WHERE id = $1`, [asked, admin]);
      for (const work of [id, asked]) {
        for (const other of [admin, owner, m]) {
          const { code, responsibleId } = await refusedAs(hand(other, kind, work, other));
          assert.deepEqual([code, responsibleId], [NOT_IN_CHARGE, o], kind);
        }
        assert.deepEqual([await inChargeOf(kind, work), await recorded(work)], [o, []], `${kind}: nothing was written`);
      }
      await hand(o, kind, id, m);
      assert.deepEqual([await inChargeOf(kind, id), await recorded(id)], [m, [{ actorId: o, accountId: ownerId, kind, id, from: o, to: m }]], kind);
    }
  });

  await t.test('by no other member, and to one who can decide', async () => {
    const id = await task(m, 'shared');
    const { code, responsibleId } = await refusedAs(hand(o, 'task', id, o));
    assert.deepEqual([code, responsibleId], [NOT_IN_CHARGE, m]);
    assert.equal((await refusedAs(hand(viewer, 'task', id, viewer))).code, TEAM_ROLE_REQUIRED);
    assert.equal((await refusedAs(hand(outsider, 'task', id, outsider))).code, ACCOUNT_NOT_FOUND);

    const left = await member('MEMBER');
    await db.accountMember.update({ where: { accountId_userId: { accountId: ownerId, userId: left } }, data: { removedAt: new Date() } });
    assert.equal((await refusedAs(hand(m, 'task', id, viewer))).code, TEAM_VIEWER_NOT_IN_CHARGE);
    for (const nobody of [outsider, left]) assert.equal((await refusedAs(hand(m, 'task', id, nobody))).code, TEAM_MEMBER_NOT_FOUND);
    await assert.rejects(hand(admin, 'task', randomUUID(), o), /task not found/);
    await assert.rejects(hand(admin, 'user' as WorkKind, id, o), /kind is one of/);
    assert.deepEqual([await inChargeOf('task', id), await recorded(id)], [m, []]);

    assert.deepEqual(await hand(m, 'task', id, m), { id, responsibleId: m }, 'to the one in charge already: answered, and nothing to record');
    assert.deepEqual(await recorded(id), []);
  });

  await t.test('what is under it goes with it when it answered to the same person, and is not handed over by itself', async () => {
    const repairOf = (parentSessionId: string) => session(m, 'repair', { source: 'merge-repair', parentSessionId });
    /** The conversations of one task: working on it, about it, and repairing the merge of the first. */
    const ofTask = async (taskId: string) => {
      const working = await session(m, 'working', { taskId });
      return [working, await session(m, 'about', { contextTaskId: taskId }), await repairOf(working)];
    };

    const projectId = await project(m, 'project');
    const inProject = await task(m, 'in the project', { projectId });
    const [coordinator, judging, landing, gate, verifier] = [
      await session(m, 'coordinator'), await session(m, 'judging', { openedBy: 'COORDINATOR_JUDGMENT' }), await session(m, 'landing', { sessionKind: 'LANDING' }),
      await session(m, 'gate', { openedBy: 'POLICY_GATE' }), await session(m, 'verifier', { openedBy: 'LANDING_VERIFIER' }),
    ];
    await db.project.update({ where: { id: projectId }, data: { coordinatorSessionId: coordinator } });
    await db.projectCoordinatorWake.create({ data: {
      id: randomUUID(), projectId, event: 'PROJECT_TASKS_SETTLED', subjectType: 'PROJECT', subjectId: projectId, subjectVersion: '1',
      idempotencyKey: `handover-${projectId}`, status: 'SESSION_OPENED', sessionId: judging,
    } });
    const { id: codebaseId } = await db.projectCodebase.create({ data: {
      projectId, ownerId, canonicalRepoUrl: `https://git.invalid/${projectId}`, upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main', refAuthority: 'REMOTE',
    } });
    const { id: landingId } = await db.projectLanding.create({ data: {
      id: randomUUID(), projectId, ownerId, codebaseId, subject: 'TASK', taskId: inProject, sessionId: landing,
    } });
    const { id: candidateId } = await db.projectLandingCandidate.create({ data: {
      projectId, ownerId, codebaseId, landingId, serialKey: projectId, policyRevision: 1, upstreamRef: 'refs/heads/main', state: 'JUDGING', policySessionId: gate,
    } });
    const { id: planId } = await db.projectLandingPlan.create({ data: {
      candidateId, ownerId, candidateCommitSha: 'a'.repeat(40), candidateTreeSha: 'b'.repeat(40), riskLevel: 'LOW', rationale: 'x',
    } });
    await db.projectLandingPlanStep.create({ data: { planId, candidateId, ownerId, kind: 'AGENT_CHECK', name: 'x', why: 'x', spec: {}, verifierSessionId: verifier } });

    const [alone, conversation, scheduleId] = [await task(m, 'alone'), await session(m, 'conversation'), await schedule(m, 'schedule')];
    const { id: scheduleRunId } = await db.scheduleRun.create({ data: { scheduleId, scheduleRevision: 1, plannedAt: new Date(), trigger: 'MANUAL', state: 'NO_CHANGE' } });
    const under: Array<[WorkKind, string, WorkKind, string[]]> = [
      ['project', projectId, 'task', [inProject]],
      ['project', projectId, 'session', [coordinator, judging, landing, gate, verifier, ...await ofTask(inProject)]],
      ['task', alone, 'session', await ofTask(alone)],
      ['schedule', scheduleId, 'session', [await session(m, 'run', { scheduleRunId }), await session(m, 'change', { changeScheduleId: scheduleId })]],
      ['session', conversation, 'session', [await repairOf(conversation)]],
    ];
    // Another member answers for a task of the project, and M has work of their own beside it all.
    const others = await task(owner, 'theirs', { projectId });
    const beside: Array<[WorkKind, string]> = [
      ['task', await task(m, 'beside')], ['session', await session(m, 'beside')], ['session', await session(m, 'started by it', { parentSessionId: conversation })],
      ['project', await project(m, 'beside')], ['task', await task(m, 'in the one beside', { projectId: await project(m, 'another') })],
    ];

    for (const [, , kind, ids] of under) {
      for (const id of ids) assert.equal((await refusedAs(hand(m, kind, id, o))).code, WORK_PART_OF_OTHER_WORK, `${kind} ${id}`);
    }
    for (const [id, of] of new Map(under.map(([of, id]) => [id, of] as const))) await hand(admin, of, id, o);
    for (const [of, , kind, ids] of under) {
      for (const [at, id] of ids.entries()) assert.equal(await inChargeOf(kind, id), o, `${kind} ${at} under the ${of}`);
    }
    assert.equal(await inChargeOf('task', others), owner, "another member's task of the project stays theirs");
    for (const [kind, id] of beside) assert.equal(await inChargeOf(kind, id), m, `${kind} beside it`);
  });

  await t.test('of what the old person asked for, the new one sees what they answer for and nothing else', async () => {
    // Two readings of what follows what: auth/work-visibility.ts says who sees a row, and the handover which rows go along.
    for (const kind of KINDS) await sql.query(`UPDATE "${kind}" SET visibility = 'PRIVATE' WHERE owner_id = $1`, [ownerId]);
    for (const kind of ['session', 'task'] as const) {
      const asked = await db.$queryRaw<Array<{ title: string; seen: boolean; theirs: boolean }>>(Prisma.sql`
        SELECT w.title, ${visibleSql({ ownerId, people: [o] }, kind, 'w')} AS seen, w.responsible_id = ${o}::uuid AS theirs
          FROM ${Prisma.raw(kind)} w WHERE w.owner_id = ${ownerId}::uuid AND w.requested_by_id = ${m}::uuid`);
      assert.deepEqual(asked.filter(({ seen, theirs }) => seen !== theirs), []);
      assert.deepEqual([asked.some(({ theirs }) => theirs), asked.some(({ theirs }) => !theirs)], [true, true], kind);
    }
  });

  await t.test('two at once leave one person in charge, handed on by the one before', async () => {
    const id = await task(m, 'contested');
    await Promise.all([hand(admin, 'task', id, o), hand(owner, 'task', id, owner)]);
    const both = (await recorded(id)) as unknown as Array<{ from: string; to: string }>;
    const [first, second] = both[0].from === m ? both : [...both].reverse();
    assert.deepEqual([both.length, first.from, second.from, second.to], [2, m, first.to, await inChargeOf('task', id)]);
  });

  /** Who is in charge, and whether it is the owners' together (§7.4). */
  const heldBy = async (kind: WorkKind, id: string): Promise<[string, boolean]> => {
    const { rows: [row] } = await sql.query(`SELECT responsible_id, handed_over_to_owners FROM "${kind}" WHERE id = $1`, [id]);
    return [row.responsible_id, row.handed_over_to_owners];
  };
  // The first of them by id is the one recorded.
  const [first, second] = [owner, await member('OWNER')].sort();

  await t.test("what passed to the owners is any owner's to hand on, private too, and theirs together until it is a member's", async () => {
    const leaving = await member('MEMBER');
    const ids: Array<[WorkKind, string]> = [];
    for (const kind of KINDS) {
      const id = await make[kind](leaving, `left behind: ${kind}`);
      await sql.query(`UPDATE "${kind}" SET visibility = 'PRIVATE' WHERE id = $1`, [id]);
      ids.push([kind, id]);
    }
    await accounts.leave(ownerId, leaving);
    for (const [kind, id] of ids) {
      assert.deepEqual(await heldBy(kind, id), [first, true], kind);
      const { code, responsibleId } = await refusedAs(hand(admin, kind, id, admin));
      assert.deepEqual([code, responsibleId], [NOT_IN_CHARGE, first], `${kind}: private, and no admin's`);
      await hand(second, kind, id, second);
      assert.deepEqual(await heldBy(kind, id), [second, true], `${kind}: another owner takes it on`);
      await hand(first, kind, id, m);
      assert.deepEqual(await heldBy(kind, id), [m, false], `${kind}: an owner who is not in charge of it gives it to a member`);
      assert.equal((await refusedAs(hand(first, kind, id, first))).code, NOT_IN_CHARGE, `${kind}: whose own it is then`);
      assert.deepEqual(await recorded(id), [
        { actorId: second, accountId: ownerId, kind, id, from: first, to: second }, { actorId: first, accountId: ownerId, kind, id, from: second, to: m },
      ]);
    }
  });

  await t.test('what a member who leaves was in charge of for another goes back to them, or to the owners once that one left too or only looks on', async () => {
    const [leaving, gone, looking] = [await member('MEMBER'), await member('MEMBER'), await member('MEMBER')];
    const goes: Array<[WorkKind, string, string, boolean]> = [];
    for (const kind of KINDS) {
      for (const [asker, to, together] of [[m, m, false], [gone, first, true], [looking, first, true], [leaving, first, true]] as const) {
        const id = await make[kind](asker, `for another: ${kind}`);
        if (asker !== leaving) await hand(asker, kind, id, leaving);
        goes.push([kind, id, to, together]);
      }
    }
    await accounts.leave(ownerId, gone);
    await db.accountMember.update({ where: { accountId_userId: { accountId: ownerId, userId: looking } }, data: { role: 'VIEWER' } });
    for (const [kind, id] of goes) assert.deepEqual(await heldBy(kind, id), [leaving, false], kind);
    told.length = 0;
    await accounts.leave(ownerId, leaving);
    for (const [at, [kind, id, to, together]] of goes.entries()) assert.deepEqual(await heldBy(kind, id), [to, together], `${kind} ${at % 4}`);
    const { name } = await db.user.findUniqueOrThrow({ where: { id: leaving } });
    assert.deepEqual(told, [{ accountId: ownerId, leaver: name, received: new Map([[m, KINDS.length], [first, 3 * KINDS.length]]) }], 'one word for the leave, with what each received');
  });

  await t.test('what moves with what it is under is one piece of work, and is counted by itself where that stays', async () => {
    const leaving = await member('MEMBER');
    const projectId = await project(leaving, 'project');
    const inside = await task(leaving, 'in it', { projectId });
    await session(leaving, 'working on it', { taskId: inside });
    await task(leaving, 'in another member\'s project', { projectId: await project(m, 'theirs') });
    told.length = 0;
    await accounts.leave(ownerId, leaving);
    assert.deepEqual(told.map(({ received }) => [...received]), [[[first, 2]]]);
  });

  await t.test('nobody is told of a leave that did not happen', async () => {
    const leaving = await member('MEMBER');
    const id = await task(leaving, 'stays');
    const failing = new AccountsService(
      db.$extends({ query: { activity: { create: async () => { throw new Error('the record failed'); } } } }) as never,
      { scheduleBadgeSync: () => undefined, notifyWorkPassedOn: async (word: PassedOn) => { told.push(word); } } as never, { changed: () => undefined } as never,
      { publishForUser: () => undefined, markRunnerChanged: () => undefined } as never,
    );
    told.length = 0;
    await assert.rejects(failing.leave(ownerId, leaving), /the record failed/);
    assert.deepEqual([await heldBy('task', id), told], [[leaving, false], []]);
  });

  await t.test("a person's own account has nobody else to hand work to", async () => {
    const id = await task(outsider, 'own', { ownerId: outsider });
    assert.deepEqual(await accounts.handOver(outsider, outsider, 'task', id, outsider), { id, responsibleId: outsider });
    assert.equal((await refusedAs(accounts.handOver(outsider, outsider, 'task', id, o))).code, TEAM_MEMBER_NOT_FOUND);
    assert.deepEqual([await inChargeOf('task', id), await recorded(id)], [outsider, []]);
  });
});
