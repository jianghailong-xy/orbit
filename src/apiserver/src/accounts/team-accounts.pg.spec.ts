/**
 * A team from end to end (docs/team-design.md §4, §9 phase 3), against the production apiserver (`build/main.js`) on a
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/team-accounts.pg.spec.ts
 *
 * A person makes a team, invites somebody by email, and the invited person accepts from the link in the email that
 * Resend, a fake HTTP server here, was given. Each then makes a request in each of their accounts. Then each role rule of
 * §4 is asked for by somebody it lets through and by somebody it does not, the last OWNER's leaving among them.
 *
 * Which routes each role reaches is the census's (auth/tenant-isolation-census.spec.ts, auth/tenant-isolation.pg.spec.ts).
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import type { AccountRole, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { ACCOUNT_NOT_FOUND } from '../auth/jwt-auth.guard';
import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { censusFixtures, runnerTokenOf, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { INVITE_NO_LONGER_LIVE } from '../email/email-outbox';
import { RESEND_API_URL_ENV } from '../email/resend.client';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { SchedulesService } from '../schedules/schedules.service';
import {
  ACCOUNT_IS_PERSONAL,
  EXPIRED_INVITE_SHOWN_DAYS,
  INVITES_PER_DAY,
  TEAM_ALREADY_MADE,
  TEAM_ALREADY_MEMBER,
  TEAM_INVITE_EXPIRED,
  TEAM_INVITE_LIMIT,
  TEAM_INVITE_NOT_FOUND,
  TEAM_INVITE_OTHER_EMAIL,
  TEAM_MEMBER_NOT_FOUND,
} from './accounts.service';
import { TEAM_LAST_OWNER } from './last-team-owner';
import {
  JOIN_ASKS_PER_LINK_DAY,
  JOIN_ASKS_PER_PERSON_DAY,
  TEAM_JOIN_ANSWERED,
  TEAM_JOIN_DECLINED,
  TEAM_JOIN_LIMIT,
  TEAM_JOIN_NOT_FOUND,
  TEAM_LINK_NOT_FOUND,
} from './team-join.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const ORIGIN = 'https://orbit.example.test';
/** A row of GET /accounts. */
type AccountRow = { id: string; kind: string; name: string; role: AccountRole; memberCount: number; waitingCount: number };
/** The outbox worker looks every 15 seconds. */
const EMAILED_WITHIN_MS = 40_000;

test('a team: made, its people invited by email, and each role held to what it may do', {
  skip: !URL_, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const emails: Array<{ to: string[]; subject: string; html: string; text: string }> = [];
  const resend = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      emails.push(JSON.parse(raw));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: randomUUID() }));
    });
  });
  await new Promise<void>((resolve) => resend.listen(0, '127.0.0.1', resolve));
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    resend.closeAllConnections();
    resend.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = `team-accounts-${RUN}`;
  const jwtSecret = `team-accounts-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, {
    PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY,
    MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
    PUBLIC_ORIGIN: ORIGIN,
    [RESEND_API_URL_ENV]: `http://127.0.0.1:${(resend.address() as AddressInfo).port}/emails`,
  });
  const { api, ok, idOf, account, workspace, runner, session } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }) });

  const inTeam = (who: CensusAccount, accountId: string): CensusAccount => ({ ...who, accountId });
  const refusedAs = (reply: Reply, status: number, code: string, what?: string) =>
    assert.deepEqual([reply.status, reply.json?.code], [status, code], `${what ?? ''} ${reply.text.slice(0, 300)}`);
  const newTeam = async (who: CensusAccount, name: string) => idOf(await api(who, 'POST', '/api/accounts', { name }), 'a team');
  const accountsOf = async (who: CensusAccount) =>
    (ok(await api(who, 'GET', '/api/accounts'), 'the accounts').json as AccountRow[]).map((row) => ({ ...row, id: toUuid(row.id) }));
  const invite = (who: CensusAccount, email: string, role: AccountRole) => api(who, 'POST', '/api/account/invites', { email, role });
  const tokenOf = (reply: Reply) => (ok(reply, 'an invitation').json.link as string).split('#')[1];
  /** Accepted in their own account, as somebody who is not in the team yet. */
  const accept = (who: CensusAccount, token: string) => api({ ...who, accountId: undefined }, 'POST', '/api/accounts/invites/accept', { token });
  const setRole = (who: CensusAccount, of: CensusAccount, role: AccountRole) => api(who, 'PATCH', `/api/account/members/${of.userId}`, { role });
  const remove = (who: CensusAccount, of: CensusAccount) => api(who, 'DELETE', `/api/account/members/${of.userId}`);
  const leave = (who: CensusAccount) => api(who, 'POST', '/api/account/leave');
  const rolesIn = async (accountId: string) =>
    Object.fromEntries((await db.accountMember.findMany({ where: { accountId, removedAt: null } })).map((row) => [row.userId, row.role]));
  const newTask = (title: string) => ({
    title, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false,
  });
  /** Somebody new, in the team by invitation, acting in it. */
  const joined = async (name: string, role: AccountRole, by: CensusAccount): Promise<CensusAccount> => {
    const who = await account(name, 'MEMBER');
    ok(await accept(who, tokenOf(await invite(by, who.email, role))), `${name} accepts`);
    return inTeam(who, by.accountId!);
  };

  const alex = await account('alex', 'MEMBER');
  const blair = await account('blair', 'MEMBER');
  // User.role ADMIN: the server's operator.
  const operator = await account('operator', 'ADMIN');
  ok(await api(operator, 'PUT', '/api/admin/email', {
    enabled: true, apiKey: `re_${RUN}`, fromAddress: 'Orbit <orbit@example.test>', replyTo: '', welcomeEnabled: false,
  }), 'the email settings');

  const teamName = `Harbor <${RUN}> & Sons`;
  let teamId = '';
  let teamSession = '';

  await t.test('a person makes a team and is its OWNER; another of the same name gets an address of its own', async () => {
    const reply = ok(await api(alex, 'POST', '/api/accounts', { name: `  ${teamName}  ` }), 'a team');
    teamId = toUuid(reply.json.id);
    const { kind, name: called, slug, role, memberCount } = reply.json;
    assert.deepEqual([kind, called, slug, role, memberCount], ['TEAM', teamName, `harbor-${RUN}-sons`, 'OWNER', 1]);
    assert.deepEqual(await rolesIn(teamId), { [alex.userId]: 'OWNER' });
    const again = ok(await api(alex, 'POST', '/api/accounts', { name: teamName }), 'a second team').json;
    assert.match(again.slug, new RegExp(`^harbor-${RUN}-sons-[0-9a-f]{6}$`));
    ok(await api(inTeam(alex, toUuid(again.id)), 'PATCH', '/api/account', { name: 'Second' }), 'a new name');
    assert.equal((await db.account.findUniqueOrThrow({ where: { id: toUuid(again.id) } })).name, 'Second');
    for (const name of ['', '   ', 'two\nlines', 'x'.repeat(81), 7]) assert.equal((await api(alex, 'POST', '/api/accounts', { name })).status, 400, JSON.stringify(name));
  });

  await t.test('a press of Create team sent twice makes one team, and it is its maker\'s alone', async () => {
    const key = randomUUID();
    const make = (who: CensusAccount, name = 'Twice') => api(who, 'POST', '/api/accounts', { name, key });
    const [first, second] = (await Promise.all([make(alex), make(alex)])).map((reply) => ok(reply, 'a team').json);
    assert.deepEqual(second, first);
    assert.deepEqual(ok(await make(alex, 'Another name'), 'later').json, first);
    assert.equal(await db.account.count({ where: { name: 'Twice', members: { some: { userId: alex.userId } } } }), 1);
    const blairs = ok(await make(blair), 'the same key of somebody else').json;
    const another = ok(await api(alex, 'POST', '/api/accounts', { name: 'Twice', key: randomUUID() }), 'another press').json;
    assert.equal(new Set([first.id, blairs.id, another.id]).size, 3);
    for (const [who, team] of [[alex, first], [alex, another], [blair, blairs]] as const) {
      ok(await api(inTeam(who, toUuid(team.id)), 'DELETE', '/api/account', { name: 'Twice' }), 'deleted');
    }
    refusedAs(await make(alex), 409, TEAM_ALREADY_MADE);
    assert.equal((await api(alex, 'POST', '/api/accounts', { name: 'Twice', key: 'not a uuid' })).status, 400);
  });

  await t.test('an invitation says what it is for to whoever holds the link, and hides the address', async () => {
    const boss = inTeam(alex, await newTeam(alex, `View ${RUN}`));
    const view = (token: string) => call(server!, 'POST', '/api/accounts/invites/view', '', { token });
    const address = `mei.${RUN}@example.test`;
    const invited = ok(await invite(boss, address, 'VIEWER'), 'an invitation');
    const said = ok(await view(tokenOf(invited)), 'the view');
    assert.deepEqual(said.json, {
      teamName: `View ${RUN}`, invitedBy: 'Tenant alex', role: 'VIEWER', email: 'm•••@example.test', expiresAt: invited.json.expiresAt,
    });
    refusedAs(await view('made-up'), 404, TEAM_INVITE_NOT_FOUND);

    // Expired, it is still listed, to be sent again; long expired, it is not.
    const id = toUuid(invited.json.id);
    const listed = async () => (ok(await api(boss, 'GET', '/api/account/members'), 'the members').json.invites as Array<{ email: string }>).map(({ email }) => email);
    const expire = (days: number) => db.accountInvite.update({ where: { id }, data: { expiresAt: new Date(Date.now() - days * 86_400_000) } });
    await expire(1);
    refusedAs(await view(tokenOf(invited)), 410, TEAM_INVITE_EXPIRED);
    assert.deepEqual(await listed(), [address]);
    await expire(EXPIRED_INVITE_SHOWN_DAYS + 1);
    assert.deepEqual(await listed(), []);

    // Sent again, the new link takes the old one's place.
    const again = ok(await invite(boss, address, 'VIEWER'), 'sent again');
    refusedAs(await view(tokenOf(invited)), 404, TEAM_INVITE_NOT_FOUND);
    assert.deepEqual(await listed(), [address]);
    ok(await view(tokenOf(again)), 'the new link');
    ok(await api(boss, 'DELETE', `/api/account/invites/${again.json.id}`), 'withdrawn');
    refusedAs(await view(tokenOf(again)), 404, TEAM_INVITE_NOT_FOUND);
    ok(await api(boss, 'DELETE', '/api/account', { name: `View ${RUN}` }), 'deleted');
  });

  await t.test('an invitation is emailed, and the invited person accepts it from the link', async () => {
    const reply = ok(await invite(inTeam(alex, teamId), blair.email.toUpperCase(), 'MEMBER'), 'an invitation').json;
    assert.deepEqual([reply.email, reply.role, reply.emailQueued], [blair.email, 'MEMBER', true]);
    const members = ok(await api(inTeam(alex, teamId), 'GET', '/api/account/members'), 'the members').json;
    assert.deepEqual(members.members.map((m: { email: string; role: string }) => [m.email, m.role]), [[alex.email, 'OWNER']]);
    assert.deepEqual(members.invites.map((i: { email: string; role: string }) => [i.email, i.role]), [[blair.email, 'MEMBER']]);
    assert.ok(!JSON.stringify(members).includes(reply.link.split('#')[1]), 'the list never shows the token');
    const stored = await db.accountInvite.findUniqueOrThrow({ where: { id: toUuid(reply.id) } });
    assert.ok(!JSON.stringify(stored).includes(reply.link.split('#')[1]), 'nor does the row');

    const by = Date.now() + EMAILED_WITHIN_MS;
    while (!emails.some((email) => email.to[0] === blair.email)) {
      assert.ok(Date.now() < by, 'the email was sent');
      await sleep(200);
    }
    const [email] = emails;
    assert.equal(emails.length, 1);
    assert.equal(email.subject, `Tenant alex invited you to ${teamName} on Orbit`);
    assert.ok(email.html.includes('Harbor &lt;') && !email.html.includes(`<${RUN}>`), 'the name is escaped');
    const link = /https:\/\/\S+/.exec(email.text)![0];
    assert.equal(link, reply.link);
    assert.ok(link.startsWith(`${ORIGIN}/team-invite#`));

    const token = link.split('#')[1];
    refusedAs(await accept(operator, token), 403, TEAM_INVITE_OTHER_EMAIL, 'a forwarded link');
    refusedAs(await accept(blair, `${token}x`), 404, TEAM_INVITE_NOT_FOUND, 'a made-up token');
    const team = ok(await accept(blair, token), 'accepting').json;
    assert.deepEqual([toUuid(team.id), team.name, team.role, team.memberCount], [teamId, teamName, 'MEMBER', 2]);
    assert.deepEqual(ok(await accept(blair, token), 'accepting again').json, team, 'a second press answers as the first');
    assert.deepEqual(await rolesIn(teamId), { [alex.userId]: 'OWNER', [blair.userId]: 'MEMBER' });
  });

  await t.test('each of them makes a request in each of their accounts, and it is that account\'s', async () => {
    for (const who of [alex, blair]) {
      const own = idOf(await api(who, 'POST', '/api/tasks', newTask('mine')), 'a task of their own');
      const teams = idOf(await api(inTeam(who, teamId), 'POST', '/api/tasks', newTask("the team's")), 'a task of the team');
      const owners = await db.task.findMany({ where: { id: { in: [own, teams] } }, select: { id: true, ownerId: true } });
      assert.deepEqual(new Map(owners.map((task) => [task.id, task.ownerId])), new Map([[own, who.userId], [teams, teamId]]));
      const statuses = async (as: CensusAccount) => Promise.all([own, teams].map(async (id) => (await api(as, 'GET', `/api/tasks/${id}`)).status));
      assert.deepEqual(await statuses(who), [200, 404], 'in their own account');
      assert.deepEqual(await statuses(inTeam(who, teamId)), [404, 200], 'in the team');
    }
  });

  await t.test('the list of accounts has each one\'s role, size and what waits there on them', async () => {
    const runnerId = await runner(teamId, 'waiting-runner');
    const workspaceId = await workspace(teamId, runnerId, 'waiting-workspace');
    teamSession = await session(teamId, workspaceId, runnerId, 'waits', alex.userId);
    await db.session.update({ where: { id: teamSession }, data: { visibility: 'TEAM', requestedById: alex.userId, responsibleId: alex.userId } });
    // Blair's own: what waits on Alex is not counted for Blair, in the open or not.
    const blairsSession = await session(teamId, workspaceId, runnerId, 'waits on blair', blair.userId);
    await db.session.update({ where: { id: blairsSession }, data: { visibility: 'TEAM', requestedById: blair.userId, responsibleId: blair.userId } });
    const privateSession = await session(teamId, workspaceId, runnerId, 'waits in private', alex.userId);
    await db.session.update({ where: { id: privateSession }, data: { requestedById: alex.userId, responsibleId: alex.userId } });
    for (const sessionId of [teamSession, privateSession, blairsSession]) {
      await db.session.update({ where: { id: sessionId }, data: { turnState: 'IN_FLIGHT' } });
      await db.approval.create({ data: { sessionId, toolName: 'Bash', input: { command: 'true' } } });
    }
    assert.equal((await accountsOf(alex)).find(({ id }) => id === teamId)?.waitingCount, 2);
    const list = await accountsOf(blair);
    assert.deepEqual(list.map(({ id, kind, name, role, memberCount, waitingCount }) => ({ id, kind, name, role, memberCount, waitingCount })), [
      { id: blair.userId, kind: 'PERSONAL', name: 'Tenant blair', role: 'OWNER', memberCount: 1, waitingCount: 0 },
      { id: teamId, kind: 'TEAM', name: teamName, role: 'MEMBER', memberCount: 2, waitingCount: 1 },
    ]);
  });

  await t.test('User.role ADMIN gives no team membership', async () => {
    refusedAs(await api(inTeam(operator, teamId), 'GET', '/api/account/members'), 404, ACCOUNT_NOT_FOUND);
    refusedAs(await invite(inTeam(operator, teamId), operator.email, 'OWNER'), 404, ACCOUNT_NOT_FOUND);
    assert.deepEqual((await accountsOf(operator)).map(({ kind }) => kind), ['PERSONAL']);
  });

  const owner = inTeam(alex, teamId);
  const admin = await joined('admin', 'ADMIN', owner);
  const member = inTeam(blair, teamId);
  const viewer = await joined('viewer', 'VIEWER', owner);

  await t.test('new work is private by default, each member chooses their own default, and list badges count Mine', async () => {
    const create = async (who: CensusAccount, title: string) =>
      idOf(await api(who, 'POST', '/api/tasks', newTask(title)), title);
    const change = (who: CensusAccount, target: CensusAccount, visibility: string) =>
      api(who, 'PATCH', `/api/account/members/${target.userId}/visibility-default`, { visibility });
    const share = (who: CensusAccount, kind: string, id: string, visibility: string) =>
      api(who, 'PATCH', `/api/account/work/${kind}/${id}/visibility`, { visibility });
    const privateTask = await create(member, 'private default');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: privateTask } })).visibility, 'PRIVATE');
    assert.equal((await change(admin, member, 'TEAM')).status, 403);
    ok(await change(member, member, 'TEAM'), 'member sets their own default');
    const otherTeam = await newTeam(member, 'Another team for the same member');
    assert.equal(ok(await api(inTeam(member, otherTeam), 'GET', '/api/account/visibility-default'), 'another team default').json.visibility, 'PRIVATE');
    const sharedTask = await create(member, 'shared default');
    const ownerPrivate = await create(owner, 'owner still private');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: sharedTask } })).visibility, 'TEAM');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: ownerPrivate } })).visibility, 'PRIVATE');
    const ids = async (who: CensusAccount, scope = '') => {
      const reply = ok(await api(who, 'GET', `/api/tasks${scope}`), 'list');
      return (reply.json as Array<{ id: string }>).map((row) => toUuid(row.id));
    };
    assert.ok((await ids(member)).includes(privateTask));
    assert.ok((await ids(member)).includes(sharedTask));
    assert.ok(!(await ids(owner)).includes(sharedTask));
    assert.ok((await ids(owner, '?scope=team')).includes(sharedTask));
    assert.ok(!(await ids(owner, '?scope=team')).includes(privateTask));
    assert.equal((await share(admin, 'task', sharedTask, 'PRIVATE')).status, 403);
    ok(await share(member, 'task', privateTask, 'TEAM'), 'share');
    assert.ok((await ids(owner, '?scope=team')).includes(privateTask));
    ok(await share(member, 'task', privateTask, 'PRIVATE'), 'make private');
    assert.ok(!(await ids(owner, '?scope=team')).includes(privateTask));
    ok(await setRole(owner, member, 'VIEWER'), 'member becomes a viewer');
    assert.ok((await ids(member)).includes(sharedTask), 'a viewer still sees their own shared task in Mine');
    assert.ok(!(await ids(member)).includes(privateTask), 'a viewer cannot read their private task');
    ok(await setRole(owner, member, 'MEMBER'), 'restore member role');
    const mine = ok(await api(member, 'GET', '/api/tasks/counts'), 'Mine counts').json;
    const teamPage = ok(await api(member, 'GET', '/api/tasks/page?scope=team'), 'Team page').json;
    assert.equal(teamPage.counts.total, mine.total);
    const project = idOf(await api(member, 'POST', '/api/projects', { title: 'Shared project', acceptanceCriteriaItems: [{ text: 'it holds', verificationMethod: 'read it' }] }), 'project');
    const projectList = ok(await api(owner, 'GET', '/api/projects?scope=team'), 'Team projects').json as Array<{ id: string }>;
    assert.ok(projectList.some((row) => toUuid(row.id) === project));
    const myProjects = ok(await api(owner, 'GET', '/api/projects'), 'Mine projects').json as Array<{ id: string }>;
    assert.ok(!myProjects.some((row) => toUuid(row.id) === project));
    const question = await db.projectOpenItem.create({ data: {
      projectId: project, ownerId: teamId, kind: 'COORDINATOR_QUESTION', assignee: 'OWNER', assigneeReason: 'DEFAULT',
      dedupeKey: 'CQ:visibility-test', title: 'A shared question', waitingSince: new Date(), assignedAt: new Date(),
      payload: { question: 'Which option?', options: [], recommendedOption: null, blocksTaskIds: [], ifUnanswered: null },
    } });
    const open = async (who: CensusAccount, scope = '') =>
      ok(await api(who, 'GET', `/api/projects/${project}/open-items${scope}`), 'open items').json.needsYou as Array<{ itemId: string }>;
    assert.ok((await open(owner, '?scope=team')).some((row) => toUuid(row.itemId) === question.id));
    assert.ok(!(await open(owner)).some((row) => toUuid(row.itemId) === question.id));
    const inside = idOf(await api(owner, 'POST', '/api/tasks', { ...newTask('owner task'), projectId: project }), 'project task');
    assert.equal((await share(member, 'project', project, 'PRIVATE')).status, 409);
    await db.task.update({ where: { id: inside }, data: { responsibleId: member.userId } });
    ok(await share(member, 'project', project, 'PRIVATE'), 'project private');
    assert.equal((await api(owner, 'GET', `/api/projects/${project}`)).status, 404);
    const activity = await db.activity.findFirst({ where: { actorId: member.userId, type: 'team.work_visibility_changed' } });
    assert.ok(activity);
    ok(await change(member, member, 'PRIVATE'), 'restore default');
  });

  await t.test('each member is asked once per team before Push as me uses their GitHub connection, and answers for themselves alone', async () => {
    const boss = inTeam(alex, await newTeam(alex, `Push ${RUN}`));
    const [mina, lead, watcher] = [await joined('mina', 'MEMBER', boss), await joined('lead', 'ADMIN', boss), await joined('watcher', 'VIEWER', boss)];
    const PATH = '/api/account/push-as-me';
    const read = async (who: CensusAccount) => ok(await api(who, 'GET', PATH), 'the answer').json;
    const answer = (who: CensusAccount, given: unknown, more: object = {}) => api(who, 'PUT', PATH, { answer: given, ...more });
    const stored = async (who: CensusAccount) => {
      const row = await db.accountMember.findUniqueOrThrow({ where: { accountId_userId: { accountId: who.accountId!, userId: who.userId } } });
      return [row.pushAsMeAnswer, row.pushAsMeAnsweredAt?.toISOString() ?? null];
    };
    const connect = (who: CensusAccount) => db.githubConnection.create({ data: {
      ownerId: who.userId, githubUserId: BigInt(Math.floor(Math.random() * 1e12)), login: 'login', accessTokenEnc: 'x', refreshTokenEnc: 'x',
      accessExpiresAt: new Date(Date.now() + 3_600_000), refreshExpiresAt: new Date(Date.now() + 86_400_000),
    } });
    const [UNASKED, ASKED] = [{ answer: null, answeredAt: null, ask: false }, { answer: null, answeredAt: null, ask: true }];
    const runnerId = await runner(boss.accountId!, 'push-runner');
    const workspaceId = await workspace(boss.accountId!, runnerId, 'push-workspace');
    const change = (data: Parameters<typeof db.workspace.update>[0]['data']) => db.workspace.update({ where: { id: workspaceId }, data });

    // Asked only with a live connection and a workspace of the team that lands this way.
    await change({ source: 'GITHUB', githubRepoId: 77n, githubInstallationId: 78n, landingMode: 'PUSH_AS_ME' });
    assert.deepEqual(await read(mina), UNASKED, 'not connected');
    for (const who of [mina, watcher]) await connect(who);
    assert.deepEqual(await read(mina), ASKED);
    await change({ landingMode: 'PULL_REQUEST' });
    assert.deepEqual(await read(mina), UNASKED, 'no workspace pushes as anybody');
    await change({ landingMode: 'PUSH_AS_ME', deletedAt: new Date() });
    assert.deepEqual(await read(mina), UNASKED, 'the workspace is deleted');
    await change({ deletedAt: null });
    assert.deepEqual(await read(watcher), UNASKED, 'a VIEWER is not asked');
    refusedAs(await answer(watcher, 'ALLOWED'), 403, TEAM_ROLE_REQUIRED, 'nor answers');
    for (const reply of [await api(inTeam(operator, boss.accountId!), 'GET', PATH), await answer(inTeam(operator, boss.accountId!), 'ALLOWED')]) {
      refusedAs(reply, 404, ACCOUNT_NOT_FOUND, 'somebody not in the team');
    }
    const home = { ...mina, accountId: undefined };
    assert.deepEqual(await read(home), UNASKED, 'a personal account asks nothing');
    refusedAs(await answer(home, 'ALLOWED'), 409, ACCOUNT_IS_PERSONAL);

    // Nobody else answers for her: what an OWNER or an ADMIN sends is their own answer, whoever it names.
    for (const who of [boss, lead]) {
      ok(await answer(who, 'ALLOWED', { userId: mina.userId, actorId: mina.userId }), 'their own answer');
      assert.equal((await stored(who))[0], 'ALLOWED');
      assert.equal((await api(who, 'PUT', `/api/account/members/${mina.userId}/push-as-me`, { answer: 'ALLOWED' })).status, 404);
      ok(await api(who, 'PATCH', `/api/account/members/${mina.userId}`, { role: 'MEMBER', pushAsMeAnswer: 'ALLOWED' }), 'the role alone');
    }
    const sessionId = await session(boss.accountId!, workspaceId, runnerId, 'an agent of hers', mina.userId);
    const agents = await call(server!, 'PUT', PATH, runnerTokenOf(runnerId, RUN), { answer: 'ALLOWED' }, { 'x-orbit-session-id': sessionId });
    assert.equal(agents.status, 401, "an agent's session");
    const token = ok(await api(mina, 'POST', '/api/access-tokens', { name: 'script', scopes: ['tasks:write', 'tasks:read'] }), 'a token').json.token as string;
    refusedAs(await call(server!, 'PUT', PATH, undefined, { answer: 'ALLOWED' }, { authorization: `Bearer ${token}` }), 403, 'PAT_FORBIDDEN', 'an access token');
    assert.deepEqual(await stored(mina), [null, null]);
    assert.deepEqual(await read(mina), ASKED, 'she is still the one to ask');

    // Her own answer, and then another one; asked again after neither, and each on record as hers.
    for (const bad of ['MAYBE', null, undefined]) assert.equal((await answer(mina, bad)).status, 400);
    for (const given of ['REFUSED', 'ALLOWED', 'REFUSED', 'ALLOWED']) {
      const reply = ok(await answer(mina, given), given).json;
      assert.deepEqual([reply.answer, reply.ask], [given, false]);
      assert.deepEqual(await read(mina), reply);
      assert.deepEqual(await stored(mina), [given, reply.answeredAt]);
    }
    const recorded = await db.activity.findMany({
      where: { type: 'team.push_as_me_answered', payload: { path: ['accountId'], equals: boss.accountId } }, orderBy: { createdAt: 'asc' },
    });
    const by = (who: CensusAccount) => recorded.filter((row) => row.actorId === who.userId).map((row) => (row.payload as { answer: string }).answer);
    assert.deepEqual([by(boss), by(lead), by(mina)], [['ALLOWED'], ['ALLOWED'], ['REFUSED', 'ALLOWED', 'REFUSED', 'ALLOWED']]);

    // In another team she is asked for that team.
    const other = inTeam(mina, await newTeam(mina, `Other ${RUN}`));
    const otherWorkspace = await workspace(other.accountId!, await runner(other.accountId!, 'other-runner'), 'other-workspace');
    await db.workspace.update({ where: { id: otherWorkspace }, data: { source: 'GITHUB', githubRepoId: 79n, githubInstallationId: 78n, landingMode: 'PUSH_AS_ME' } });
    assert.deepEqual(await read(other), ASKED);

    // Whoever leaves or is removed is asked again if they join again, and closing an account ends the answer too.
    for (const end of [() => leave(mina), () => remove(boss, mina)]) {
      ok(await end(), 'the end of the membership');
      assert.deepEqual(await stored(mina), [null, null]);
      ok(await accept(mina, tokenOf(await invite(boss, mina.email, 'MEMBER'))), 'joining again');
      assert.deepEqual(await read(mina), ASKED);
      ok(await answer(mina, 'ALLOWED'), 'answering again');
    }
    ok(await answer(lead, 'REFUSED'), 'an answer');
    ok(await api({ ...lead, accountId: undefined }, 'DELETE', '/api/users/me'), 'closing');
    assert.deepEqual(await stored(lead), [null, null]);
  });

  await t.test('sessions and schedules take the member default, and an unattended agent takes its session visibility', async () => {
    const runnerId = await runner(teamId, 'visibility-runner');
    const workspaceId = await workspace(teamId, runnerId, 'visibility-workspace');
    const personalDefault = (visibility: 'PRIVATE' | 'TEAM') =>
      api(member, 'PATCH', `/api/account/members/${member.userId}/visibility-default`, { visibility });
    const createSession = async (title: string, visibility?: string) =>
      idOf(await api(member, 'POST', '/api/sessions', { title, prompt: title, workspaceId, engine: 'codex', provider: 'codex', visibility }), 'new session');
    const createSchedule = async (title: string) => {
      const result = await new SchedulesService(db as unknown as PrismaService).create({ kind: 'OWNER', ownerId: teamId, actorId: member.userId }, {
        workspaceId, title, intent: title, prompt: title, rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', accessLevel: 'CHECK_ONLY',
      });
      assert.equal(result.outcome, 'CREATED');
      if (result.outcome !== 'CREATED') throw new Error('schedule was not created');
      return result.schedule.id;
    };
    const privateSession = await createSession('Private member session');
    const privateSchedule = await createSchedule('Private member schedule');
    ok(await personalDefault('TEAM'), 'change default');
    const sharedSession = await createSession('Shared member session');
    const sharedSchedule = await createSchedule('Shared member schedule');
    // What the composer chose holds over the default, from the session's first moment.
    const chosen = async (id: string) => (await db.session.findUniqueOrThrow({ where: { id } })).visibility;
    assert.equal(await chosen(await createSession('Chosen private', 'PRIVATE')), 'PRIVATE');
    ok(await personalDefault('PRIVATE'), 'default back to private');
    assert.equal(await chosen(await createSession('Chosen shared', 'TEAM')), 'TEAM');
    const wrong = await api(member, 'POST', '/api/sessions', { prompt: 'x', workspaceId, visibility: 'EVERYONE' });
    assert.equal(wrong.status, 400);
    ok(await personalDefault('TEAM'), 'default to the team again');
    for (const [id, visibility] of [[privateSession, 'PRIVATE'], [sharedSession, 'TEAM']] as const) {
      assert.equal((await db.session.findUniqueOrThrow({ where: { id } })).visibility, visibility);
    }
    for (const [id, visibility] of [[privateSchedule, 'PRIVATE'], [sharedSchedule, 'TEAM']] as const) {
      assert.equal((await db.schedule.findUniqueOrThrow({ where: { id } })).visibility, visibility);
    }
    const teamSessions = ok(await api(owner, 'GET', '/api/sessions?view=all&scope=team'), 'Team sessions').json as Array<{ id: string; visibility: string }>;
    assert.ok(teamSessions.some((row) => toUuid(row.id) === sharedSession && row.visibility === 'TEAM'));
    assert.ok(!teamSessions.some((row) => toUuid(row.id) === privateSession));
    const privateCard = await db.ownerRequest.create({ data: { ownerId: teamId, askedBySessionId: privateSession, kind: 'MANUAL_STEP', title: 'Private card', why: 'private' } });
    const sharedCard = await db.ownerRequest.create({ data: { ownerId: teamId, askedBySessionId: sharedSession, kind: 'MANUAL_STEP', title: 'Shared card', why: 'shared' } });
    const teamCards = ok(await api(owner, 'GET', '/api/owner-requests?scope=team'), 'Team cards').json.requests as Array<{ id: string }>;
    assert.ok(teamCards.some((row) => toUuid(row.id) === sharedCard.id));
    assert.ok(!teamCards.some((row) => toUuid(row.id) === privateCard.id));
    const mineCards = ok(await api(owner, 'GET', '/api/owner-requests'), 'Mine cards').json.requests as Array<{ id: string }>;
    assert.ok(!mineCards.some((row) => toUuid(row.id) === sharedCard.id));
    const teamSchedules = ok(await api(owner, 'GET', '/api/schedules?scope=team'), 'Team schedules').json.schedules as Array<{ id: string; visibility: string }>;
    assert.ok(teamSchedules.some((row) => toUuid(row.id) === sharedSchedule && row.visibility === 'TEAM'));
    assert.ok(!teamSchedules.some((row) => toUuid(row.id) === privateSchedule));
    for (const [kind, id] of [['session', sharedSession], ['schedule', sharedSchedule]] as const) {
      ok(await api(member, 'PATCH', `/api/account/work/${kind}/${id}/visibility`, { visibility: 'PRIVATE' }), 'make private');
      ok(await api(member, 'PATCH', `/api/account/work/${kind}/${id}/visibility`, { visibility: 'TEAM' }), 'share again');
    }

    // The card gate is still required for a runner write. Each caller has a normal allowed task-create card.
    const token = runnerTokenOf(runnerId, RUN);
    const headers = (sessionId: string) => ({ 'x-orbit-session-id': sessionId, 'x-orbit-workspace-id': workspaceId });
    const agentCreates = async (sessionId: string, title: string) => {
      const body = newTask(title);
      await db.approval.create({ data: { sessionId, toolName: 'orbit_task_create', input: body, status: 'ALLOWED', decidedAt: new Date(), decidedById: member.userId } });
      return idOf(await call(server!, 'POST', '/api/runner/tasks', token, body, headers(sessionId)), 'task created by agent');
    };
    const privateMade = await agentCreates(privateSession, 'made by a private session');
    ok(await personalDefault('PRIVATE'), 'change default again');
    const sharedMade = await agentCreates(sharedSession, 'made by a shared session');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: privateMade } })).visibility, 'PRIVATE');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: sharedMade } })).visibility, 'TEAM');
    const later = ok(await call(server!, 'GET', '/api/runner/tasks', token, undefined, headers(sharedSession)), 'later unattended read').json as Array<{ id: string }>;
    assert.ok(later.some((row) => toUuid(row.id) === sharedMade));
    assert.ok(!later.some((row) => toUuid(row.id) === privateMade));
  });

  await t.test('settings tools distinguish person and account settings, and only that person confirms the default', async () => {
    const runnerId = await runner(teamId, 'settings-runner');
    const workspaceId = await workspace(teamId, runnerId, 'settings-workspace');
    const sessionId = await session(teamId, workspaceId, runnerId, 'settings session', member.userId);
    await db.session.update({ where: { id: sessionId }, data: { visibility: 'TEAM' } });
    const headers = { 'x-orbit-session-id': sessionId };
    const token = runnerTokenOf(runnerId, RUN);
    const settings = ok(await call(server!, 'GET', '/api/runner/settings', token, undefined, headers), 'settings').json.settings;
    assert.equal(settings.find((row: { key: string }) => row.key === 'theme').scope, 'person');
    assert.equal(settings.find((row: { key: string }) => row.key === 'defaultModel').scope, 'account');
    assert.equal(settings.find((row: { key: string }) => row.key === 'newWorkVisibility').value, 'PRIVATE');
    const propose = async (changes: Record<string, unknown>) =>
      idOf(await call(server!, 'POST', '/api/runner/settings-proposals', token, { changes, why: 'The member asked.' }, headers), 'proposal');
    const apply = (who: CensusAccount, id: string) => api(who, 'POST', `/api/owner-requests/${id}/apply-settings`);
    const visibility = await propose({ newWorkVisibility: 'TEAM' });
    assert.equal((await apply(admin, visibility)).status, 403);
    ok(await apply(member, visibility), 'member alone applies their default');
    assert.equal((await db.accountMember.findUniqueOrThrow({ where: { accountId_userId: { accountId: teamId, userId: member.userId } } })).newWorkVisibility, 'TEAM');
    await db.session.update({ where: { id: sessionId }, data: { visibility: 'PRIVATE' } });
    const accountSetting = await propose({ coordinatorLivenessWindowSeconds: 3600 });
    assert.equal((await apply(member, accountSetting)).status, 403);
    const proposals = ok(await api(admin, 'GET', '/api/owner-requests/account-settings'), 'account proposals').json as Array<{ id: string; requestedById: string }>;
    const visible = proposals.find((row) => toUuid(row.id) === accountSetting)!;
    assert.equal(toUuid(visible.requestedById), member.userId);
    assert.ok(!JSON.stringify(visible).includes('settings session'));
    ok(await api(admin, 'POST', `/api/owner-requests/${accountSetting}/apply-account-settings`), 'admin applies the account setting');
    const preferences = (await db.account.findUniqueOrThrow({ where: { id: teamId } })).preferences as Record<string, unknown>;
    assert.equal(preferences.coordinatorLivenessWindowSeconds, 3600);
    // The team's DingTalk bot is the account's too: a member asks, an admin decides.
    const slug = `team-gateway-${randomUUID().slice(0, 8)}`;
    const key = await db.modelProvider.create({ data: { slug, label: 'Team gateway', runtime: 'claude', baseUrl: 'https://gateway.invalid', apiKeyEnc: 'not read here', models: [{ value: 'glm-5.3', label: 'GLM 5.3' }], defaultModel: 'glm-5.3', ownerId: teamId } });
    const app = await db.dingTalkApp.create({ data: { ownerId: teamId, clientId: `team-${randomUUID()}`, clientSecretEnc: 'not read here' } });
    const botModel = await propose({ dingtalkSessionModel: { provider: slug } });
    assert.equal((await apply(member, botModel)).status, 403);
    assert.equal((await db.dingTalkApp.findUniqueOrThrow({ where: { id: app.id } })).defaultProvider, null);
    ok(await api(admin, 'POST', `/api/owner-requests/${botModel}/apply-account-settings`), 'admin applies the bot model');
    assert.equal((await db.dingTalkApp.findUniqueOrThrow({ where: { id: app.id } })).defaultProvider, slug);
    await db.dingTalkApp.delete({ where: { id: app.id } });
    await db.modelProvider.delete({ where: { id: key.id } });
    ok(await api(member, 'PATCH', `/api/account/members/${member.userId}/visibility-default`, { visibility: 'PRIVATE' }), 'restore default');
  });

  await t.test('a member moves a standalone task in privately and an admin approves its move out without seeing content', async () => {
    const personal = { ...member, accountId: undefined };
    const title = 'Personal content for move';
    const task = idOf(await api(personal, 'POST', '/api/tasks', newTask(title)), 'personal task');
    ok(await api(member, 'POST', `/api/account/work/task/${task}/move-in`), 'move in');
    const moved = await db.task.findUniqueOrThrow({ where: { id: task } });
    assert.deepEqual([moved.ownerId, moved.visibility], [teamId, 'PRIVATE']);
    assert.equal((await api(admin, 'GET', `/api/tasks/${task}`)).status, 404);
    const request = idOf(await api(member, 'POST', `/api/account/work/task/${task}/move-out`), 'request move out');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: task } })).ownerId, teamId, 'the request moves nothing');
    const cards = ok(await api(admin, 'GET', '/api/account/move-requests'), 'admin cards').json as Array<{ id: string; requestedById: string; kind: string }>;
    const card = cards.find((row) => toUuid(row.id) === request)!;
    assert.equal(toUuid(card.requestedById), member.userId);
    assert.equal(card.kind, 'task');
    assert.ok(!JSON.stringify(card).includes(title));
    assert.equal((await api(member, 'POST', `/api/account/move-requests/${request}/approve`)).status, 403);
    ok(await api(admin, 'POST', `/api/account/move-requests/${request}/approve`), 'approve move out');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: task } })).ownerId, member.userId);
    assert.equal((await api(member, 'GET', `/api/tasks/${task}`)).status, 404);
    assert.equal((await api(personal, 'GET', `/api/tasks/${task}`)).status, 200);
  });

  await t.test('an ADMIN manages members up to ADMIN; only an OWNER makes, changes or removes an OWNER', async () => {
    const casey = await joined('casey', 'MEMBER', admin);
    assert.equal((await setRole(admin, casey, 'VIEWER')).status, 200);
    assert.equal((await setRole(admin, casey, 'ADMIN')).status, 200, 'up to ADMIN');
    assert.equal((await setRole(admin, casey, 'MEMBER')).status, 200, 'and an ADMIN back down');
    refusedAs(await setRole(admin, casey, 'OWNER'), 403, TEAM_ROLE_REQUIRED, 'an ADMIN making an OWNER');
    refusedAs(await setRole(admin, admin, 'OWNER'), 403, TEAM_ROLE_REQUIRED, 'an ADMIN making themselves one');
    refusedAs(await setRole(admin, owner, 'MEMBER'), 403, TEAM_ROLE_REQUIRED, 'an ADMIN changing an OWNER');
    refusedAs(await remove(admin, owner), 403, TEAM_ROLE_REQUIRED, 'an ADMIN removing an OWNER');
    refusedAs(await invite(admin, `new-${RUN}@tenant-isolation.invalid`, 'OWNER'), 403, TEAM_ROLE_REQUIRED, 'an ADMIN inviting an OWNER');
    const ownersInvite = toUuid(ok(await invite(owner, `new-${RUN}@tenant-isolation.invalid`, 'OWNER'), "an OWNER's").json.id);
    refusedAs(await api(admin, 'DELETE', `/api/account/invites/${ownersInvite}`), 403, TEAM_ROLE_REQUIRED, "an ADMIN withdrawing an OWNER's invitation");
    assert.equal((await api(owner, 'DELETE', `/api/account/invites/${ownersInvite}`)).status, 200);

    assert.equal((await setRole(owner, casey, 'OWNER')).status, 200, 'an OWNER makes an OWNER');
    refusedAs(await setRole(admin, casey, 'MEMBER'), 403, TEAM_ROLE_REQUIRED, 'who is out of an ADMIN\'s reach');
    assert.equal((await remove(owner, casey)).status, 200, 'and an OWNER removes one');
    refusedAs(await api(casey, 'GET', '/api/account/members'), 404, ACCOUNT_NOT_FOUND, 'somebody removed');
    refusedAs(await remove(owner, casey), 404, TEAM_MEMBER_NOT_FOUND);
  });

  await t.test('a MEMBER works and manages nobody; a VIEWER reads and comments, and writes nothing else', async () => {
    for (const who of [member, viewer]) {
      const what = who === member ? 'a MEMBER' : 'a VIEWER';
      assert.equal((await api(who, 'GET', '/api/account/members')).status, 200);
      refusedAs(await invite(who, `x-${RUN}@tenant-isolation.invalid`, 'VIEWER'), 403, TEAM_ROLE_REQUIRED, `${what} inviting`);
      refusedAs(await setRole(who, who, 'ADMIN'), 403, TEAM_ROLE_REQUIRED, `${what} raising themselves`);
      refusedAs(await remove(who, admin), 403, TEAM_ROLE_REQUIRED, `${what} removing`);
      refusedAs(await api(who, 'PATCH', '/api/account', { name: 'Mine' }), 403, TEAM_ROLE_REQUIRED, `${what} renaming`);
      refusedAs(await api(who, 'POST', '/api/runners/enrollment-tokens', {}), 403, TEAM_ROLE_REQUIRED, `${what} adding a runner`);
    }
    const task = idOf(await api(member, 'POST', '/api/tasks', newTask('a task to talk about')), "a MEMBER's task");
    await db.task.update({ where: { id: task }, data: { visibility: 'TEAM' } });
    refusedAs(await api(viewer, 'POST', '/api/tasks', newTask("a VIEWER's")), 403, TEAM_ROLE_REQUIRED);
    refusedAs(await api(viewer, 'PATCH', `/api/tasks/${task}`, { title: 'renamed' }), 403, TEAM_ROLE_REQUIRED);
    refusedAs(await api(viewer, 'DELETE', `/api/tasks/${task}`), 403, TEAM_ROLE_REQUIRED);
    assert.equal((await api(viewer, 'GET', `/api/tasks/${task}`)).status, 200);
    ok(await api(viewer, 'POST', `/api/tasks/${task}/comments`, { body: 'looks right' }), "a VIEWER's comment");
    const agent = (await db.workspace.findFirstOrThrow({ where: { ownerId: teamId } })).id;
    refusedAs(await api(viewer, 'POST', `/api/tasks/${task}/comments`, { body: 'do it', mentions: [agent] }), 403, TEAM_ROLE_REQUIRED, 'a VIEWER mentioning an agent');
    const comments = await db.taskComment.findMany({ where: { taskId: task } });
    assert.deepEqual(comments.map(({ authorType, authorId, body }) => [authorType, authorId, body]), [['USER', viewer.userId, 'looks right']]);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: task } })).title, 'a task to talk about');
    assert.equal((await api({ ...viewer, accountId: undefined }, 'POST', '/api/tasks', newTask('in their own account'))).status, 201, 'a VIEWER there is the OWNER at home');
  });

  await t.test('a scheduled task that may land is allowed by an ADMIN, and not by a MEMBER', async () => {
    const schedules = new SchedulesService(db as unknown as PrismaService);
    const found = await db.workspace.findFirstOrThrow({ where: { ownerId: teamId } });
    const made = await schedules.create({ kind: 'OWNER', ownerId: teamId }, {
      workspaceId: found.id, intent: 'every morning', title: 'lands', prompt: 'Look.', rule: { kind: 'DAILY', time: '10:00' },
      timezone: 'UTC', accessLevel: 'CHECK_ONLY',
    });
    assert.ok(made.outcome === 'CREATED', JSON.stringify(made));
    const { schedule } = made;
    await db.schedule.update({ where: { id: schedule.id }, data: { visibility: 'TEAM' } });
    // A session asks for more than was allowed, which leaves a card.
    const asked = await schedules.update({ kind: 'SESSION', ownerId: teamId, sessionId: teamSession }, schedule.id, { accessLevel: 'LAND' });
    assert.ok(asked.outcome === 'PENDING', JSON.stringify(asked));
    const { id } = asked.request;
    refusedAs(await api(member, 'POST', `/api/schedule-requests/${id}/allow`, {}), 403, TEAM_ROLE_REQUIRED, 'a MEMBER');
    assert.equal((await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).accessLevel, 'CHECK_ONLY');
    ok(await api(admin, 'POST', `/api/schedule-requests/${id}/allow`, {}), 'an ADMIN');
    assert.equal((await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).accessLevel, 'LAND');
    ok(await api(member, 'POST', `/api/schedules/${schedule.id}/pause`, {}), 'a MEMBER pausing it');
  });

  await t.test("an access token made in the team follows its person's role as it is now", async () => {
    const token = ok(await api(member, 'POST', '/api/access-tokens', { name: 'script', scopes: ['tasks:write', 'tasks:read'] }), 'a token').json.token as string;
    const write = () => call(server!, 'POST', '/api/tasks', undefined, newTask('by a token'), { authorization: `Bearer ${token}` });
    const list = async () => (await call(server!, 'GET', '/api/tasks', undefined, undefined, { authorization: `Bearer ${token}` })).status;
    ok(await write(), "a MEMBER's token");
    ok(await setRole(owner, member, 'VIEWER'), 'the demotion');
    refusedAs(await write(), 403, TEAM_ROLE_REQUIRED, "a VIEWER's token");
    assert.equal(await list(), 200, 'it still reads');
    // Written by something other than this apiserver: the trigger's announcement drops the role held here.
    await sql.query(`UPDATE account_member SET role = 'MEMBER' WHERE account_id = $1 AND user_id = $2`, [teamId, member.userId]);
    for (const by = Date.now() + 5_000; (await write()).status !== 201;) {
      assert.ok(Date.now() < by, 'the role given back is heard');
      await sleep(50);
    }
  });

  await t.test('a team keeps at least one OWNER: the last cannot leave, be demoted, close or be deleted', async () => {
    refusedAs(await leave(owner), 409, TEAM_LAST_OWNER, 'leaving');
    refusedAs(await setRole(owner, owner, 'ADMIN'), 409, TEAM_LAST_OWNER, 'stepping down');
    refusedAs(await remove(owner, owner), 409, TEAM_LAST_OWNER, 'removing themselves');
    refusedAs(await api(alex, 'DELETE', '/api/users/me'), 409, TEAM_LAST_OWNER, 'closing their account');
    refusedAs(await api(operator, 'DELETE', `/api/admin/users/${alex.userId}`), 409, TEAM_LAST_OWNER, "the server's operator deleting them");
    assert.equal((await rolesIn(teamId))[alex.userId], 'OWNER');

    // Two owners who both go at once: one does, and the team keeps the other.
    ok(await setRole(owner, admin, 'OWNER'), 'a second OWNER');
    const both = await Promise.all([leave(owner), leave(admin)]);
    assert.deepEqual(both.map((reply) => reply.status).sort(), [200, 409], both.map((reply) => reply.text).join('\n'));
    assert.equal(Object.values(await rolesIn(teamId)).filter((role) => role === 'OWNER').length, 1);
    const [stays, left] = both[0].status === 409 ? [owner, admin] : [admin, owner];
    refusedAs(await api(left, 'GET', '/api/account/members'), 404, ACCOUNT_NOT_FOUND, 'who left');
    ok(await accept(left, tokenOf(await invite(stays, left.email, 'OWNER'))), 'invited back');
    assert.equal((await rolesIn(teamId))[left.userId], 'OWNER', 'with the new role, on the old row');
  });

  await t.test('leaving hands private work to the owners', async () => {
    const leaving = await joined('leaving', 'MEMBER', owner);
    const id = idOf(await api(leaving, 'POST', '/api/tasks', newTask('private work before leaving')), 'task');
    const projectId = idOf(await api(leaving, 'POST', '/api/projects', {
      title: 'Project before leaving', acceptanceCriteriaItems: [{ text: 'it holds', verificationMethod: 'read it' }],
    }), 'project');
    const inside = idOf(await api(leaving, 'POST', '/api/tasks', { ...newTask('task inside'), projectId }), 'project task');
    assert.equal((await api(owner, 'GET', `/api/tasks/${id}`)).status, 404);
    ok(await leave(leaving), 'leave');
    const task = await db.task.findUniqueOrThrow({ where: { id } });
    assert.ok([owner.userId, admin.userId].includes(task.responsibleId!));
    assert.equal(task.requestedById, leaving.userId);
    assert.equal(task.handedOverToOwners, true);
    assert.equal((await api(admin, 'GET', `/api/tasks/${id}`)).status, 200);
    assert.equal((await api(owner, 'GET', `/api/tasks/${id}`)).status, 200);
    const project = await db.project.findUniqueOrThrow({ where: { id: projectId } });
    assert.equal(project.handedOverToOwners, true);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: inside } })).handedOverToOwners, true);
    const otherOwner = project.responsibleId === owner.userId ? admin : owner;
    const change = (visibility: 'PRIVATE' | 'TEAM') => api(otherOwner, 'PATCH', `/api/account/work/project/${projectId}/visibility`, { visibility });
    ok(await change('TEAM'), 'the other OWNER shares the inherited project');
    ok(await change('PRIVATE'), 'the other OWNER makes the inherited project private again');
    for (const who of [owner, admin]) assert.equal((await api(who, 'GET', `/api/tasks/${inside}`)).status, 200);
    ok(await change('TEAM'), 'share again');
    idOf(await api(member, 'POST', '/api/tasks', { ...newTask('task of a current member'), projectId }), 'member task');
    assert.equal((await change('PRIVATE')).status, 409, 'a task still belonging to another member prevents making private');
  });

  await t.test('a VIEWER leaves; nobody leaves or manages their own account', async () => {
    ok(await leave(viewer), 'leaving');
    refusedAs(await api(viewer, 'GET', '/api/tasks'), 404, ACCOUNT_NOT_FOUND);
    for (const reply of [await leave(alex), await api(alex, 'PATCH', '/api/account', { name: 'x' }), await invite(alex, blair.email, 'MEMBER'), await remove(alex, alex)]) {
      refusedAs(reply, 409, ACCOUNT_IS_PERSONAL);
    }
  });

  await t.test('an invitation ends: replaced, withdrawn, expired, or with its sender\'s role', async () => {
    const drew = await account('drew', 'MEMBER');
    const first = tokenOf(await invite(owner, drew.email, 'MEMBER'));
    const second = ok(await invite(admin, drew.email, 'VIEWER'), 'invited again').json;
    refusedAs(await accept(drew, first), 404, TEAM_INVITE_NOT_FOUND, 'the one replaced');
    ok(await setRole(owner, admin, 'MEMBER'), "the sender's demotion");
    refusedAs(await accept(drew, second.link.split('#')[1]), 404, TEAM_INVITE_NOT_FOUND, 'sent by somebody who no longer could');
    ok(await setRole(owner, admin, 'ADMIN'), 'and back');
    await db.accountInvite.update({ where: { id: toUuid(second.id) }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    refusedAs(await accept(drew, second.link.split('#')[1]), 410, TEAM_INVITE_EXPIRED);
    const third = ok(await invite(owner, drew.email, 'VIEWER'), 'a third').json;
    ok(await api(owner, 'DELETE', `/api/account/invites/${toUuid(third.id)}`), 'withdrawing it');
    refusedAs(await accept(drew, third.link.split('#')[1]), 404, TEAM_INVITE_NOT_FOUND, 'withdrawn');
    assert.deepEqual((await accountsOf(drew)).map(({ kind }) => kind), ['PERSONAL']);
    refusedAs(await invite(owner, blair.email, 'VIEWER'), 409, TEAM_ALREADY_MEMBER);
    for (const [email, role] of [['nobody', 'MEMBER'], [drew.email, 'KING']]) assert.equal((await invite(owner, email, role as AccountRole)).status, 400);
    const by = Date.now() + EMAILED_WITHIN_MS;
    const theirs = () => db.emailOutbox.findMany({ where: { toAddress: drew.email }, select: { status: true, lastError: true } });
    while ((await theirs()).some(({ status }) => status === 'PENDING')) {
      assert.ok(Date.now() < by, 'their emails were settled');
      await sleep(200);
    }
    // Whichever were still queued when they ended were not sent; the last ended at once.
    for (const row of (await theirs()).filter(({ status }) => status !== 'SENT')) assert.deepEqual(row, { status: 'SKIPPED', lastError: INVITE_NO_LONGER_LIVE });
  });

  await t.test('closing an account ends its place in every team, and one person sends so many invitations a day', async () => {
    const ellis = await joined('ellis', 'MEMBER', owner);
    const privateTask = idOf(await api(ellis, 'POST', '/api/tasks', newTask('private work before closing')), 'task');
    ok(await api({ ...ellis, accountId: undefined }, 'DELETE', '/api/users/me'), 'closing');
    assert.equal((await rolesIn(teamId))[ellis.userId], undefined);
    const handedOver = await db.task.findUniqueOrThrow({ where: { id: privateTask } });
    assert.equal(handedOver.handedOverToOwners, true);
    assert.equal((await api(owner, 'GET', `/api/tasks/${privateTask}`)).status, 200);
    assert.equal(await db.accountInvite.count({ where: { email: ellis.email } }), 0, 'their address goes with it');

    const spare = await newTeam(blair, `Busy ${RUN}`);
    await db.accountInvite.createMany({ data: Array.from({ length: INVITES_PER_DAY }, (_, i) => ({
      accountId: spare, email: `${i}-${RUN}@tenant-isolation.invalid`, role: 'VIEWER' as const, invitedById: blair.userId,
      tokenHash: `${RUN}-${i}`, tokenEnc: 'x', expiresAt: new Date(),
    })) });
    refusedAs(await invite(inTeam(blair, spare), `more-${RUN}@tenant-isolation.invalid`, 'VIEWER'), 429, TEAM_INVITE_LIMIT);
  });

  await t.test('a link lets nobody in: a person asks by it, and an owner or admin lets them in as they choose', async () => {
    const boss = inTeam(alex, await newTeam(alex, `Link ${RUN}`));
    const admin = await joined('link-admin', 'ADMIN', boss);
    const member = await joined('link-member', 'MEMBER', boss);
    const linkOf = async (who: CensusAccount, replace?: boolean) => ok(await api(who, 'POST', '/api/account/join-link', { replace }), 'the link').json.link as string;
    const tokenIn = (link: string) => link.split('#')[1];
    const view = (token: string) => call(server!, 'POST', '/api/accounts/join/view', '', { token });
    const ask = (who: CensusAccount, token: string) => api(who, 'POST', '/api/accounts/join', { token });
    const mine = async (who: CensusAccount, token: string) => ok(await api(who, 'POST', '/api/accounts/join/mine', { token }), 'where they stand').json;
    const waiting = async () => (ok(await api(admin, 'GET', '/api/account/join-requests'), 'who asks').json as Array<{ id: string; email: string }>);
    const answer = (who: CensusAccount, id: string, what: 'approve' | 'decline', role = 'MEMBER') =>
      api(who, 'POST', `/api/account/join-requests/${id}/${what}`, what === 'approve' ? { role } : undefined);
    const emailTo = async (address: string, subject: RegExp) => {
      for (const by = Date.now() + EMAILED_WITHIN_MS; ; await sleep(200)) {
        const found = emails.find((email) => email.to[0] === address && subject.test(email.subject));
        if (found) return found;
        assert.ok(Date.now() < by, `the email to ${address}`);
      }
    };

    // One link, made when it is first asked for, the same for every owner and admin, and shown to nobody else.
    assert.equal(ok(await api(boss, 'GET', '/api/account/join-link'), 'none yet').json.link, null);
    const link = await linkOf(admin);
    assert.ok(link.startsWith(`${ORIGIN}/join#`));
    assert.deepEqual([await linkOf(boss), ok(await api(boss, 'GET', '/api/account/join-link'), 'read').json.link], [link, link]);
    for (const [method, path] of [['GET', 'join-link'], ['POST', 'join-link'], ['DELETE', 'join-link'], ['GET', 'join-requests']]) {
      refusedAs(await api(member, method, `/api/account/${path}`, method === 'POST' ? {} : undefined), 403, TEAM_ROLE_REQUIRED, path);
    }
    assert.deepEqual(ok(await view(tokenIn(link)), 'the view').json, { teamName: `Link ${RUN}`, invitedBy: 'Tenant link-admin' });
    refusedAs(await view('made-up'), 404, TEAM_LINK_NOT_FOUND);

    // Asked, they are in nothing yet, and it is one request however often it is sent.
    const wang = await account('wang', 'MEMBER');
    assert.deepEqual(await mine(wang, tokenIn(link)), { account: null, request: null });
    const [first, second] = (await Promise.all([ask(wang, tokenIn(link)), ask(wang, tokenIn(link))])).map((reply) => ok(reply, 'asked').json);
    assert.deepEqual(second, first);
    assert.deepEqual([first.request.state, first.request.teamName, first.account], ['PENDING', `Link ${RUN}`, null]);
    refusedAs(await api(inTeam(wang, boss.accountId!), 'GET', '/api/account/members'), 404, ACCOUNT_NOT_FOUND);
    assert.deepEqual((await waiting()).map(({ email }) => email), [wang.email]);
    const counted = async (who: CensusAccount) => (ok(await api(who, 'GET', '/api/accounts'), 'the accounts').json as Array<{ id: string; joinRequests: number }>).find(({ id }) => toUuid(id) === boss.accountId)!.joinRequests;
    assert.deepEqual([await counted(boss), await counted(member)], [1, 0]);

    // Only an owner or admin answers, with a role an invitation could give, and the first answer counts.
    refusedAs(await answer(member, first.request.id, 'approve'), 403, TEAM_ROLE_REQUIRED);
    assert.equal((await answer(admin, first.request.id, 'approve', 'ADMIN')).status, 400);
    refusedAs(await answer(inTeam(alex, teamId), first.request.id, 'approve'), 404, TEAM_JOIN_NOT_FOUND, "another team's");
    ok(await answer(admin, first.request.id, 'approve', 'VIEWER'), 'let in');
    refusedAs(await answer(boss, first.request.id, 'decline'), 409, TEAM_JOIN_ANSWERED);
    assert.equal((await rolesIn(boss.accountId!))[wang.userId], 'VIEWER');
    assert.equal((await mine(wang, tokenIn(link))).account.role, 'VIEWER');
    refusedAs(await ask(wang, tokenIn(link)), 409, TEAM_ALREADY_MEMBER);
    const { slug } = await db.account.findUniqueOrThrow({ where: { id: boss.accountId! } });
    assert.ok((await emailTo(wang.email, /^You are in /)).text.includes(`${ORIGIN}/a/${slug}/welcome`));

    // Declined, they are told, and only a new link lets them ask again.
    const casey = await account('link-casey', 'MEMBER');
    const asked = ok(await ask(casey, tokenIn(link)), 'asked').json.request;
    ok(await answer(boss, asked.id, 'decline'), 'declined');
    assert.equal((await mine(casey, tokenIn(link))).request.state, 'DECLINED');
    refusedAs(await ask(casey, tokenIn(link)), 403, TEAM_JOIN_DECLINED);
    await emailTo(casey.email, /declined your request to join$/);
    const replaced = await linkOf(boss, true);
    refusedAs(await view(tokenIn(link)), 404, TEAM_LINK_NOT_FOUND);
    refusedAs(await ask(casey, tokenIn(link)), 404, TEAM_LINK_NOT_FOUND);
    const again = ok(await ask(casey, tokenIn(replaced)), 'asked by the new link').json.request;

    // Withdrawn by the person who asked, and by nobody else.
    refusedAs(await api(wang, 'DELETE', `/api/accounts/join/${again.id}`), 404, TEAM_JOIN_NOT_FOUND);
    ok(await api(casey, 'DELETE', `/api/accounts/join/${again.id}`), 'withdrawn');
    refusedAs(await answer(boss, again.id, 'approve'), 409, TEAM_JOIN_ANSWERED);
    assert.deepEqual(await waiting(), []);

    // A person asks so many times a day; a link brings so many.
    await db.accountJoinRequest.updateMany({ where: { userId: casey.userId }, data: { state: 'WITHDRAWN' } });
    const { linkId } = await db.accountJoinRequest.findUniqueOrThrow({ where: { id: toUuid(again.id) } });
    const row = { accountId: boss.accountId!, linkId, state: 'WITHDRAWN' };
    await db.accountJoinRequest.createMany({ data: Array.from({ length: JOIN_ASKS_PER_PERSON_DAY - 2 }, () => ({ ...row, userId: casey.userId })) });
    refusedAs(await ask(casey, tokenIn(replaced)), 429, TEAM_JOIN_LIMIT, 'a person');
    await db.accountJoinRequest.createMany({ data: Array.from({ length: JOIN_ASKS_PER_LINK_DAY }, () => ({ ...row, userId: wang.userId })) });
    const dana = await account('link-dana', 'MEMBER');
    refusedAs(await ask(dana, tokenIn(replaced)), 429, TEAM_JOIN_LIMIT, 'a link');
    await db.accountJoinRequest.deleteMany({ where: { linkId, state: 'WITHDRAWN' } });

    // It ends with its maker's word, and a request made by it does not.
    const byAdmin = await linkOf(admin, true);
    const waits = ok(await ask(dana, tokenIn(byAdmin)), 'asked').json.request;
    ok(await setRole(boss, admin, 'MEMBER'), 'demoted');
    refusedAs(await view(tokenIn(byAdmin)), 404, TEAM_LINK_NOT_FOUND);
    assert.equal(ok(await api(boss, 'GET', '/api/account/join-link'), 'none').json.link, null);
    assert.equal((await mine(dana, tokenIn(byAdmin))).request.state, 'PENDING');
    // Seats: letting them in as a member takes one, as a viewer none.
    await db.account.update({ where: { id: boss.accountId! }, data: { seats: 3 } });
    refusedAs(await answer(boss, waits.id, 'approve'), 409, 'TEAM_SEATS_FULL');
    ok(await answer(boss, waits.id, 'approve', 'VIEWER'), 'a viewer');
    ok(await api(boss, 'DELETE', '/api/account/join-link'), 'turned off, with none that works');

    const last = await linkOf(boss);
    const eli = await account('link-eli', 'MEMBER');
    ok(await ask(eli, tokenIn(last)), 'asked');
    ok(await api(boss, 'DELETE', '/api/account', { name: `Link ${RUN}` }), 'deleted');
    refusedAs(await view(tokenIn(last)), 404, TEAM_LINK_NOT_FOUND);
    assert.deepEqual(await mine(eli, tokenIn(last)), { account: null, request: null });
  });

  await t.test('an invitation to the address of somebody who has an account is theirs to find and take up', async () => {
    const boss = inTeam(alex, await newTeam(alex, `Found ${RUN}`));
    const fay = await account('fay', 'MEMBER');
    const mine = async (who: CensusAccount) => ok(await api(who, 'GET', '/api/accounts/invites'), 'their invitations').json as Array<Record<string, string>>;
    const { id, expiresAt } = ok(await invite(boss, fay.email, 'VIEWER'), 'an invitation').json;
    assert.deepEqual(await mine(fay), [{ id, publicId: id, role: 'VIEWER', expiresAt, teamName: `Found ${RUN}`, invitedBy: 'Tenant alex', email: fay.email }]);
    assert.deepEqual(await mine(blair), []);
    const take = (who: CensusAccount) => api(who, 'POST', `/api/accounts/invites/${id}/accept`);
    refusedAs(await take(blair), 404, TEAM_INVITE_NOT_FOUND);
    // They had asked by the link too: in, they are no longer asking.
    const token = (ok(await api(boss, 'POST', '/api/account/join-link', {}), 'the link').json.link as string).split('#')[1];
    ok(await api(fay, 'POST', '/api/accounts/join', { token }), 'asked');
    assert.equal(ok(await take(fay), 'joined').json.role, 'VIEWER');
    assert.deepEqual([await mine(fay), ok(await api(boss, 'GET', '/api/account/join-requests'), 'who asks').json], [[], []]);
    ok(await api(boss, 'DELETE', '/api/account', { name: `Found ${RUN}` }), 'deleted');
  });
});
