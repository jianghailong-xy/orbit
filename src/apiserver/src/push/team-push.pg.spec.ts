/**
 * Who a team's work rings, and what the app's badge counts (docs/team-design.md §5, §8.2), over a real PostgreSQL and
 * the PushService of one apiserver, whose APNs requests are recorded instead of sent. A device is the person's, so each
 * alert says who got it, which account it named, and the badge it carried:
 *
 *   (1) a permission prompt rings the member whose turn is running, names the team, and its badge adds their other
 *       accounts;
 *   (2) the badge counts only what waits on its person: not a conversation of another member's, shared or private;
 *   (3) a question for the owner of a project's work rings the one who answers for the project, whose session it is asked
 *       in or not; an owner request the one who answers for the conversation; a conversation's end whoever sent the last
 *       message; a matched watch the one its session answers to;
 *   (4) somebody who only looks on, or has left, is told nothing;
 *   (5) an answer, and leaving the team, lower the badge to what waits on that person elsewhere;
 *   (6) a card about what the team shares rings every admin and not the one who asks: an admin who does not see the
 *       conversation is told what is asked and by whom, with nothing that leads there, and its switches are not theirs.
 *   (7) when a member leaves, or closes their account, each person their work passed to is told once how much, and
 *       nobody else is; no title is in it, and a leave that rolled back tells nobody;
 *   (8) an alert already on a member's devices stays when its conversation is hidden from them or shown to them while
 *       they still have to answer it, and is cleared once it is answered or no longer theirs;
 *   (9) somebody who asks to join by the team's link rings its owners and admins, and the tap opens that request, in the
 *       apps and in a browser.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/push/team-push.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { ConfigService } from '@nestjs/config';
import { type AccountRole, Prisma, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { Client } from 'pg';

import { uuidToBase62 } from '@orbit/shared';

import { AccountsService } from '../accounts/accounts.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { AccountClosure } from '../users/account-closure';
import { PushService } from './push.service';
import { webPushMessage } from './web-push-transport';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const TEAM = `Harbor ${RUN}`;
const CONFIG = {
  get: (key: string) => ({ APNS_KEY_ID: 'team-push', APNS_TEAM_ID: 'team-push', APNS_KEY: Buffer.from('unused').toString('base64') })[key],
} as unknown as ConfigService;

test("a team's work rings the member it waits on, and the badge adds up what waits on them", {
  skip: !URL_, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db = prismaClientFor(url);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  type Payload = { aps: { alert?: { title: string; body: string; subtitle?: string }; badge?: number }; accountID?: string; accountName?: string; kind?: string; sessionID?: string; approvalID?: string; joinRequestID?: string; clearSessions?: string[] };
  const sent: Array<{ to: string; payload: Payload }> = [];
  const push = new PushService(db as unknown as PrismaService, CONFIG);
  Object.assign(push as object, {
    authToken: () => 'unused',
    send: async (_host: string, token: string, body: string) => {
      sent.push({ to: token.split(':')[0]!, payload: JSON.parse(body) as Payload });
      return { status: 200 };
    },
  });
  /** What `act` sent: who got it, the account it named, and the badge it carried. */
  const rang = async (act: () => Promise<unknown>) => {
    sent.length = 0;
    await act();
    return sent.map(({ to, payload }) => [to, payload.aps.alert?.subtitle ?? null, payload.aps.badge ?? null]);
  };

  // ── the team, its members with a phone each, and where their work runs ────────────────────────────────────────────
  const teamId = randomUUID();
  await db.account.create({ data: { id: teamId, kind: 'TEAM', plan: 'TEAM', name: TEAM, slug: `harbor-${RUN}` } });
  const place = async (ownerId: string) => {
    const runnerId = randomUUID();
    await db.runner.create({ data: {
      id: runnerId, ownerId, name: 'runner', tokenHash: `team-push-${runnerId}`, status: RunnerStatus.ONLINE, capabilities: [], lastHeartbeatAt: new Date(),
    } });
    return { ownerId, runnerId, workspaceId: (await db.workspace.create({ data: { ownerId, runnerId, name: 'workspace', enabled: true } })).id };
  };
  const member = async (name: string, role: AccountRole) => {
    const id = randomUUID();
    await db.user.create({ data: { id, email: `${name}-${RUN}@team-push.invalid`, name, passwordHash: 'x' } });
    await db.accountMember.create({ data: { accountId: teamId, userId: id, role } });
    await db.deviceToken.create({ data: { userId: id, token: `${name}:${RUN}`, platform: 'ios', bundleId: 'io.orbitd.app', environment: 'sandbox' } });
    return id;
  };
  const olive = await member('olive', 'OWNER');
  const mina = await member('mina', 'MEMBER');
  const vera = await member('vera', 'VIEWER');
  const team = await place(teamId);
  const minasOwn = await place(mina);

  /** A conversation of `person`'s, running a turn `sender` sent. */
  const session = async (at: typeof team, person: string, data: Partial<Prisma.SessionUncheckedCreateInput> = {}, sender: string | null = person) => {
    const id = randomUUID();
    await db.session.create({ data: {
      id, ownerId: at.ownerId, creatorId: person, requestedById: person, responsibleId: person, workspaceId: at.workspaceId, assignedRunnerId: at.runnerId,
      title: 'Deploy the docs', prompt: 'the work', provider: 'claude', turnState: 'IN_FLIGHT', engineTurnActive: true,
      dispatchOrigin: SessionDispatchOrigin.USER, startedAt: new Date(), runtimeSessionId: randomUUID(), ...data,
    } });
    await db.conversationTurn.create({ data: {
      sessionId: id, seq: 1, clientTurnId: randomUUID(), content: 'the work', sentById: sender,
      status: 'IN_FLIGHT', deliveredAt: new Date(), leaseDeadlineAt: new Date(Date.now() + 3_600_000),
    } });
    return id;
  };
  /** A card as a runner files it: on the turn the session is running. */
  const ask = async (sessionId: string, toolName = 'Bash') => {
    const { id: turnId } = await db.conversationTurn.findFirstOrThrow({ where: { sessionId, status: 'IN_FLIGHT' }, select: { id: true } });
    return (await db.approval.create({ data: { sessionId, turnId, toolName, input: { command: 'ls' }, toolUseId: `tu-${randomUUID()}` }, select: { id: true } })).id;
  };
  const prompt = async (sessionId: string, toolName = 'Bash') => { const id = await ask(sessionId, toolName); return () => push.notifyApprovalRequest(sessionId, id, toolName); };
  const answer = (sessionId: string) => db.approval.updateMany({ where: { sessionId }, data: { status: 'ALLOWED', decidedAt: new Date() } });
  const reconcile = () => (push as unknown as { reconcileBadge(ownerId: string): Promise<void> }).reconcileBadge(teamId);

  // Mina has one thing waiting in their own account all along.
  await ask(await session(minasOwn, mina));
  let shared = '';

  await t.test('(1) a permission prompt rings the member whose turn is running', async () => {
    shared = await session(team, olive, { visibility: 'TEAM' }, mina);
    const ring = await prompt(shared);
    assert.deepEqual(await rang(ring), [['mina', TEAM, 2]], "one in the team, one in Mina's own account");
    assert.deepEqual([sent[0]!.payload.accountID, sent[0]!.payload.accountName], [teamId, TEAM]);
    assert.deepEqual(sent[0]!.payload.aps.alert, { title: 'Deploy the docs', body: 'Needs your reply · Bash', subtitle: TEAM });
  });

  await t.test('(2) the badge counts only what waits on its person', async () => {
    const privately = await session(team, olive);
    assert.deepEqual(await rang(await prompt(privately)), [['olive', TEAM, 1]], "not the one waiting on Mina's turn in Olive's conversation");
    const openly = await session(team, olive, { visibility: 'TEAM' });
    assert.deepEqual(await rang(await prompt(openly)), [['olive', TEAM, 2]]);
    const waiting = async (person: string) => (await push.needsYouSessions({ ownerId: teamId, people: [person] })).sort();
    assert.deepEqual(await waiting(mina), [shared]);
    assert.deepEqual(await waiting(olive), [privately, openly].sort());
    assert.deepEqual(await waiting(vera), []);
    await answer(privately);
    await answer(openly);
  });

  await t.test('(3) everything else rings the one it answers to', async () => {
    const coordinator = await session(team, olive, { visibility: 'TEAM', turnState: null });
    const projectId = randomUUID();
    await db.project.create({ data: {
      id: projectId, ownerId: teamId, title: 'Docs', requestedById: olive, responsibleId: mina, visibility: 'TEAM',
      coordinatorWorkspaceId: team.workspaceId, coordinatorSessionId: coordinator,
    } });
    await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    const { id: itemId } = await db.projectOpenItem.create({ data: {
      projectId, ownerId: teamId, kind: 'COORDINATOR_QUESTION', state: 'OPEN', assignee: 'OWNER', assigneeReason: 'DEFAULT',
      dedupeKey: `team-push-${projectId}`, title: 'Coordinator asks: Take the slower fix?',
      payload: { question: 'Take the slower fix?', options: [], blocksTaskIds: [], ifUnanswered: null }, waitingSince: new Date(), assignedAt: new Date(),
    } });
    assert.deepEqual(await rang(() => push.notifyOwnerItem(itemId)), [['mina', TEAM, null]], "the project's, not its coordinator session's");
    assert.deepEqual((await push.needsYouSessions({ ownerId: teamId, people: [mina] })).sort(), [shared, coordinator].sort());
    assert.deepEqual(await push.needsYouSessions({ ownerId: teamId, people: [olive] }), []);
    await db.projectOpenItem.update({ where: { id: itemId }, data: { state: 'RESOLVED', resolvedAt: new Date() } });

    const { id: requestId } = await db.ownerRequest.create({ data: {
      ownerId: teamId, askedBySessionId: shared, kind: 'SECRET', title: 'The deploy key', why: 'the deploy needs it',
      secretSpec: { name: 'deploy key', runnerId: team.runnerId, envVar: 'DEPLOY_KEY' },
    } });
    assert.deepEqual((await rang(() => push.notifyOwnerRequest(requestId))).map(([to, account]) => [to, account]), [['olive', TEAM]]);
    const key = process.env.DEEPSEEK_API_KEY;
    process.env.DEEPSEEK_API_KEY = 'test-key';
    try {
      await db.user.update({ where: { id: olive }, data: { preferences: { translationEnabled: true, translationLanguage: 'ja' } } });
      await db.ownerRequest.update({ where: { id: requestId }, data: {
        translation: { lang: 'zh-Hans', title: 'Other reader', others: [{ lang: 'ja', title: 'Translated key' }] },
      } });
      await rang(() => push.notifyOwnerRequest(requestId));
      assert.equal(sent[0]!.payload.aps.alert!.body, 'Translated key');
      await db.user.update({ where: { id: olive }, data: { preferences: { translationEnabled: false } } });
      await rang(() => push.notifyOwnerRequest(requestId));
      assert.equal(sent[0]!.payload.aps.alert!.body, 'The deploy key');
    } finally {
      if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = key;
    }
    await db.ownerRequest.delete({ where: { id: requestId } });

    const failed = await session(team, olive, { visibility: 'TEAM', turnState: null, engineTurnActive: false, finishedAt: new Date(), lastTurnOutcome: 'FAILED', error: 'x' }, mina);
    assert.deepEqual(await rang(() => push.notifySessionSettled(failed)), [['mina', TEAM, null]], 'who sent the message it ended on');

    const { id: watchId } = await db.watch.create({ data: {
      ownerId: teamId, observerType: 'SESSION', observerSessionId: shared, predicate: {}, action: 'NOTIFY_USER', expiresAt: new Date(Date.now() + 3_600_000),
    } });
    assert.deepEqual(await rang(() => push.notifyWatchMatched({ ownerId: teamId, watchId, generation: 1, reason: 'done' })), [['olive', TEAM, null]]);
  });

  await t.test('(4) somebody who only looks on, or has left, is told nothing', async () => {
    const role = (data: Prisma.AccountMemberUpdateInput) => db.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: mina } }, data });
    const asked = await session(team, mina);
    const ring = await prompt(asked);
    await role({ role: 'VIEWER' });
    assert.deepEqual(await rang(ring), []);
    await role({ role: 'MEMBER', removedAt: new Date() });
    assert.deepEqual(await rang(ring), []);
    await role({ removedAt: null });
    assert.deepEqual(await rang(ring), [['mina', TEAM, 3]], 'and is again once back');
    await answer(asked);
  });

  await t.test('(5) an answer, and leaving, lower the badge to what waits elsewhere', async () => {
    assert.deepEqual(await rang(reconcile), [['mina', null, 2], ['olive', null, 0]], 'silently, each their own count');
    await db.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: mina } }, data: { removedAt: new Date() } });
    assert.deepEqual(await rang(reconcile), [['mina', null, 1]], 'only what waits in their own account');
    assert.deepEqual(await rang(reconcile), [], 'once');
  });

  await t.test('(6) a card about what the team shares rings every admin, with who asks and nothing that leads to a conversation they do not see', async () => {
    await db.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: mina } }, data: { removedAt: null } });
    await member('ada', 'ADMIN');
    const privately = await session(team, mina, { notificationsMuted: true });
    const { id: requestId } = await db.ownerRequest.create({ data: {
      ownerId: teamId, askedBySessionId: privately, kind: 'SECRET', title: 'The deploy key', why: 'the deploy needs it',
      secretSpec: { name: 'deploy key', runnerId: team.runnerId, envVar: 'DEPLOY_KEY' },
    } });
    const { id: cardId } = await db.scheduleChangeRequest.create({ data: {
      ownerId: teamId, kind: 'CREATE', askedBy: 'SESSION', askedBySessionId: privately, proposed: { title: 'Nightly release' },
      envelopeAsked: { accessLevel: 'LAND' },
    } });
    const asks: Array<[() => Promise<unknown>, { title: string; body: string }]> = [
      [await prompt(privately, 'orbit_provider_create'), { title: 'mina asks', body: 'Needs your reply · orbit_provider_create' }],
      [() => push.notifyOwnerRequest(requestId), { title: 'Secret needed · mina', body: 'The deploy key' }],
      [() => push.notifyScheduleCard(cardId), { title: 'Nightly release · mina', body: 'Create scheduled task?' }],
    ];
    for (const [ring, words] of asks) {
      assert.deepEqual((await rang(ring)).map(([to, account]) => [to, account]).sort(), [['ada', TEAM], ['olive', TEAM]]);
      for (const { payload } of sent) assert.deepEqual([payload.aps.alert, payload.sessionID], [{ ...words, subtitle: TEAM }, undefined]);
    }
    assert.deepEqual(await rang(await prompt(privately)), [], 'what its own person answers is as silent as they made it');
  });

  await t.test('(7) work that passes on when a member goes rings each person who receives some, once', async () => {
    // The word goes out after the leave has answered, so it is waited for here.
    const told: Array<Promise<void>> = [];
    const word = {
      scheduleBadgeSync: () => undefined,
      notifyWorkPassedOn: (input: Parameters<PushService['notifyWorkPassedOn']>[0]) => { const telling = push.notifyWorkPassedOn(input); told.push(telling); return telling; },
    } as unknown as PushService;
    const memberships = { changed: () => undefined } as never;
    const accounts = new AccountsService(db as unknown as PrismaService, word, memberships, { publishForUser: () => undefined, markRunnerChanged: () => undefined } as never);
    const heard = async (act: () => Promise<unknown>) => {
      const rung = await rang(async () => { await act(); await Promise.all(told.splice(0)); });
      return rung.map(([to], at) => [to, sent[at]!.payload.aps.alert]).sort();
    };
    const SECRET = 'Buy the competitor';
    const task = (requestedById: string, responsibleId: string, projectId?: string) => db.task.create({ data: {
      ownerId: teamId, title: SECRET, creatorType: 'USER', creatorId: requestedById, requestedById, responsibleId, projectId, completionCriterion: 'EVIDENCE_JUDGMENT',
    } });
    const passed = (body: string) => ({ title: 'Work passed to you', body, subtitle: TEAM });

    const lee = await member('lee', 'MEMBER');
    const { id: projectId } = await db.project.create({ data: { ownerId: teamId, title: SECRET, requestedById: lee, responsibleId: lee } });
    for (let i = 0; i < 3; i += 1) await task(lee, lee, projectId);
    const alone = await task(lee, lee);
    await task(mina, lee);

    const failing = new AccountsService(
      db.$extends({ query: { activity: { create: async () => { throw new Error('the record failed'); } } } }) as unknown as PrismaService, word, memberships,
      { publishForUser: () => undefined, markRunnerChanged: () => undefined } as never,
    );
    assert.deepEqual(await heard(() => assert.rejects(failing.leave(teamId, lee), /the record failed/)), [], 'a leave that rolled back');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: alone.id } })).responsibleId, lee);

    assert.deepEqual(await heard(() => accounts.leave(teamId, lee)), [
      ['mina', passed(`lee left ${TEAM}. 1 piece of their work passed to you.`)],
      ['olive', passed(`lee left ${TEAM}. 2 pieces of their work passed to you.`)],
    ], 'not the admin, not the viewer, and not who left');
    assert.ok(!JSON.stringify(sent).includes(SECRET), 'nothing private is named');

    const kim = await member('kim', 'MEMBER');
    assert.deepEqual(await heard(() => accounts.removeMember(teamId, olive, kim)), [], 'with no work to pass on, nobody');

    const noor = await member('noor', 'MEMBER');
    await task(noor, noor);
    assert.deepEqual(await heard(() => new AccountClosure(db as unknown as PrismaService, undefined, undefined, word).close(noor)), [
      ['olive', passed(`noor left ${TEAM}. 1 piece of their work passed to you.`)],
    ], 'closing an account, by the name they had');
  });

  await t.test('(8) an alert stays for as long as its card is theirs to answer, whoever sees the conversation', async () => {
    const ines = await member('ines', 'ADMIN');
    const show = (id: string, visibility: 'PRIVATE' | 'TEAM') => db.session.update({ where: { id }, data: { visibility } });
    const decide = (id: string) => db.approval.update({ where: { id }, data: { status: 'ALLOWED', decidedAt: new Date() } });
    /** What a reconcile takes off Ines's devices. */
    const cleared = async () => {
      sent.length = 0;
      await reconcile();
      return sent.filter(({ to }) => to === 'ines').flatMap(({ payload }) => payload.clearSessions ?? []).sort();
    };
    /** Rings about one of Mina's cards that Ines answers, and the id the alert is cleared by on a device. */
    const alerted = async (visibility: 'PRIVATE' | 'TEAM', toolName = 'orbit_provider_create', sender = mina) => {
      const sessionId = await session(team, mina, { visibility }, sender);
      const approvalId = await ask(sessionId, toolName);
      await rang(() => push.notifyApprovalRequest(sessionId, approvalId, toolName));
      const { payload } = sent.find(({ to }) => to === 'ines')!;
      const id = visibility === 'TEAM' ? sessionId : approvalId;
      assert.deepEqual([payload.sessionID, payload.approvalID], visibility === 'TEAM' ? [id, undefined] : [undefined, id]);
      return { sessionId, approvalId, id };
    };
    await reconcile();

    for (const [from, to] of [['TEAM', 'PRIVATE'], ['PRIVATE', 'TEAM']] as const) {
      const card = await alerted(from);
      await show(card.sessionId, to);
      assert.deepEqual(await cleared(), [], `${from} to ${to}: still theirs to answer`);
      await show(card.sessionId, from);
      assert.deepEqual(await cleared(), [], 'and back');
      await show(card.sessionId, to);
      await cleared();
      await decide(card.approvalId);
      assert.ok((await cleared()).includes(card.id), `${from} to ${to}, then answered`);
      assert.deepEqual(await cleared(), [], 'once');
    }

    const turn = await alerted('TEAM', 'Bash', ines);
    await show(turn.sessionId, 'PRIVATE');
    assert.deepEqual(await cleared(), [], "a permission prompt of their own turn in another's conversation");
    await decide(turn.approvalId);
    assert.ok((await cleared()).includes(turn.id));

    // An alert about other work comes between the change and the reconcile.
    const hidden = await alerted('TEAM');
    await show(hidden.sessionId, 'PRIVATE');
    const other = await alerted('TEAM');
    assert.deepEqual(await cleared(), []);
    await decide(hidden.approvalId);
    const gone = await cleared();
    assert.ok(gone.includes(hidden.id) && !gone.includes(other.id), 'only the one that was answered');

    const shown = await alerted('PRIVATE');
    await show(shown.sessionId, 'TEAM');
    assert.deepEqual(await cleared(), []);
    await db.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: ines } }, data: { role: 'MEMBER' } });
    const lost = await cleared();
    assert.ok(lost.includes(shown.id) && lost.includes(other.id), 'no longer an admin, so neither is theirs');
  });

  await t.test('(9) a request to join rings the owners and admins, and opens on that request', async () => {
    const wang = randomUUID();
    await db.user.create({ data: { id: wang, email: `wang-${RUN}@team-push.invalid`, name: 'Wang', passwordHash: 'x' } });
    const requestId = randomUUID();
    const rung = await rang(() => push.notifyJoinAsked({ accountId: teamId, userId: wang, requestId }));
    assert.deepEqual(rung.map(([to, team]) => [to, team]).sort(), [['ada', TEAM], ['olive', TEAM]], 'not a member, not the viewer');
    for (const { payload } of sent) {
      assert.equal(payload.kind, 'agent-message', 'the kind every version of the Android app shows');
      assert.deepEqual([payload.joinRequestID, payload.accountID], [requestId, teamId]);
      const web = webPushMessage(JSON.stringify(payload), 'alert');
      const url = new URL(web?.type === 'alert' ? web.url : '');
      assert.equal(url.pathname + url.hash, `/a/harbor-${RUN}/account/waiting#join-${uuidToBase62(requestId)}`);
    }
  });
});
