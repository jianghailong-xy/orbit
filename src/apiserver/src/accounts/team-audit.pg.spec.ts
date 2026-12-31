/**
 * A team's audit log (docs/team-design.md §8), against the production apiserver (`build/main.js`) on a PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/team-audit.pg.spec.ts
 *
 * One change of each kind is made by the person who may make it, through the door they make it at. Each leaves exactly
 * one new entry, with their name on it. An OWNER and an ADMIN read the log and a MEMBER is refused, and nothing in it is
 * a secret's value, an email address the reader could not see among the members, or a title of private work.
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid, type TeamAuditCategory, type TeamAuditEntry, type TeamAuditPage } from '@orbit/shared';
import type { AccountRole, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { censusFixtures, runnerTokenOf, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { CALLER_SESSION_HEADER } from '../auth/agent-viewer';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RUNNER_CALLER_HEADER } from '../runner-api/runner-link-required';
import { NO_MACHINE_LOGIN_V1 } from '../runners/added-runners.service';
import { SchedulesService } from '../schedules/schedules.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** In every value a secret of this run has. */
const VALUE = `hush${RUN}`;
/** In every title of private work. */
const PRIVATE = `narwhal${RUN}`;

test("a team's audit log: one entry for each change, by the person who made it, read by its owners and admins", {
  skip: !URL_, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = `team-audit-${RUN}`;
  const jwtSecret = `team-audit-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, {
    PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY, OWNER_SECRET_KEY: Buffer.alloc(32, 7).toString('base64'), MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
  });
  const { api, ok, idOf, account, workspace, runner, session } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }) });

  const owner0 = await account('olive', 'MEMBER');
  const teamId = idOf(await api(owner0, 'POST', '/api/accounts', { name: `Harbor ${RUN}` }), 'a team');
  const owner: CensusAccount = { ...owner0, accountId: teamId };
  const home = (who: CensusAccount): CensusAccount => ({ ...who, accountId: undefined });
  const log = async (who: CensusAccount, before?: string) =>
    ok(await api(who, 'GET', `/api/account/audit-log${before ? `?before=${before}` : ''}`), 'the log').json as TeamAuditPage;
  const everything = async (): Promise<TeamAuditEntry[]> => {
    const all: TeamAuditEntry[] = [];
    for (let page = await log(owner); ; page = await log(owner, page.nextBefore!)) {
      all.push(...page.entries);
      if (!page.nextBefore) return all;
    }
  };
  let last = (await log(owner)).entries[0].id;
  /** What `doing` adds to the log: one entry for each `[category, text]`, oldest first, all by `who`. */
  const adds = async <T>(who: CensusAccount, doing: () => Promise<T>, ...expected: Array<readonly [TeamAuditCategory, RegExp]>): Promise<T> => {
    const from = Date.now();
    const answer = await doing();
    const { entries } = await log(owner);
    const added = entries.slice(0, entries.findIndex((entry) => entry.id === last)).reverse();
    last = entries[0].id;
    const said = added.map((entry) => `${entry.category} ${entry.actor.name} ${entry.text}`).join('\n');
    assert.equal(added.length, expected.length, `one entry each:\n${said}`);
    for (const [i, [category, text]] of expected.entries()) {
      assert.equal(added[i].category, category, said);
      assert.match(added[i].text, text);
      assert.equal(added[i].actor.id && toUuid(added[i].actor.id!), who.userId, `by whom:\n${said}`);
      assert.ok(Math.abs(new Date(added[i].at).getTime() - from) < 60_000, 'when');
    }
    return answer;
  };
  const done = (who: CensusAccount, method: string, path: string, body?: unknown) => async (): Promise<Reply> => ok(await api(who, method, `/api${path}`, body), `${method} ${path}`);
  const newTask = (title: string) => ({
    title, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false,
  });
  const invited = async (who: CensusAccount, email: string, role: AccountRole) => {
    const reply = await adds(who, done(who, 'POST', '/account/invites', { email, role }), ['MEMBERS', new RegExp(`^invited ${email} as an? ${role.toLowerCase()}$`)]);
    return { id: toUuid(reply.json.id), token: (reply.json.link as string).split('#')[1] };
  };
  const joins = async (name: string, role: AccountRole, by: CensusAccount): Promise<CensusAccount> => {
    const who = await account(name, 'MEMBER');
    const { token } = await invited(by, who.email, role);
    await adds(who, done(who, 'POST', '/accounts/invites/accept', { token }), ['MEMBERS', /^joined the team as an? /]);
    return { ...who, accountId: teamId };
  };

  const admin = await joins('ada', 'ADMIN', owner);
  const member = await joins('mel', 'MEMBER', admin);
  const other = await joins('otto', 'MEMBER', admin);

  await t.test('membership, roles and invitations', async () => {
    await adds(admin, done(admin, 'PATCH', '/account', { name: `Pier ${RUN}` }), ['MEMBERS', new RegExp(`^renamed the team from “Harbor ${RUN}” to “Pier ${RUN}”$`)]);
    const { id } = await invited(admin, `late-${RUN}@tenant-isolation.invalid`, 'VIEWER');
    await adds(owner, done(owner, 'DELETE', `/account/invites/${id}`), ['MEMBERS', /^withdrew the invitation to late-/]);
    const link = (await adds(admin, done(admin, 'POST', '/account/join-link', {}), ['MEMBERS', /^made a link by which people ask to join$/])).json.link as string;
    await adds(admin, done(admin, 'POST', '/account/join-link', {}));
    for (const [name, answer, told] of [['ivy', 'approve', /^let Tenant ivy in as a viewer$/], ['jo', 'decline', /^declined Tenant jo, who asked to join$/]] as const) {
      const asker = await account(name, 'MEMBER');
      const { request } = (await adds(admin, done(asker, 'POST', '/accounts/join', { token: link.split('#')[1] }))).json;
      await adds(admin, done(admin, 'POST', `/account/join-requests/${request.id}/${answer}`, answer === 'approve' ? { role: 'VIEWER' } : undefined), ['MEMBERS', told]);
    }
    await adds(owner, done(owner, 'DELETE', '/account/join-link'), ['MEMBERS', /^turned off the team's link$/]);
    const casey = await joins('casey', 'MEMBER', admin);
    await adds(admin, done(admin, 'PATCH', `/account/members/${casey.userId}`, { role: 'VIEWER' }), ['MEMBERS', /^made Tenant casey a viewer, who was a member$/]);
    // Asked for what they are already: nothing changed, and nothing is said.
    await adds(admin, done(admin, 'PATCH', `/account/members/${casey.userId}`, { role: 'VIEWER' }));
    await adds(admin, done(admin, 'DELETE', `/account/members/${casey.userId}`), ['MEMBERS', /^removed Tenant casey from the team$/]);
    const lee = await joins('lee', 'MEMBER', admin);
    ok(await api(lee, 'POST', '/api/tasks', newTask(`${PRIVATE} left behind`)), 'private work');
    await adds(lee, done(lee, 'POST', '/account/leave'), ['MEMBERS', /^left the team\. Their work passed on: 1 to Tenant olive$/]);
    const cleo = await joins('cleo', 'MEMBER', admin);
    await adds(cleo, done(home(cleo), 'DELETE', '/users/me'), ['MEMBERS', /^closed their Orbit account and left the team$/]);
  });

  const runnerId = await runner(teamId, 'crane');
  const workspaceId = await workspace(teamId, runnerId, 'Quay');

  await t.test('runners', async () => {
    const made = await adds(admin, done(admin, 'POST', '/runners/enrollment-tokens', { label: 'dock' }), ['RUNNERS', /^made an enrollment token called “dock”/]);
    const register = { enrollmentToken: made.json.token, name: 'tug', hostname: 'tug' };
    const tug = await adds(admin, async () => ok(await call(server!, 'POST', '/api/runner/register', undefined, register), 'registering'), ['RUNNERS', /^registered the runner “tug”$/]);
    await adds(owner, done(owner, 'PATCH', `/runners/${tug.json.runnerId}`, { displayName: 'Tug', maxConcurrent: 3 }), ['RUNNERS', /^changed the runner “Tug”: name, max concurrent$/]);
    await adds(owner, done(owner, 'POST', `/runners/${tug.json.runnerId}/rotate-token`), ['RUNNERS', /^gave the runner “Tug” a new token$/]);
    await adds(admin, done(admin, 'DELETE', `/runners/${tug.json.runnerId}`), ['RUNNERS', /^deleted the runner “Tug”$/]);
    const started = ok(await call(server!, 'POST', '/api/runner/device/start', undefined, { name: 'barge', hostname: 'barge' }), 'asking').json;
    await adds(admin, done(admin, 'POST', `/runners/device/${started.userCode}/approve`), ['RUNNERS', /^registered the runner “barge”$/]);
    // A machine that removes itself does it with its own token, which is no person's: whoever registered it answers for it.
    const leaves = (token: string) => async () => ok(await call(server!, 'POST', '/api/runner/deregister', token, undefined, { [RUNNER_CALLER_HEADER]: 'cli' }), 'leaving');
    const more = await adds(admin, done(admin, 'POST', '/runners/enrollment-tokens', { label: 'pier' }), ['RUNNERS', /^made an enrollment token called “pier”/]);
    const punt = await adds(admin, async () => ok(await call(server!, 'POST', '/api/runner/register', undefined, { enrollmentToken: more.json.token, name: 'punt', hostname: 'punt' }), 'registering'), ['RUNNERS', /^registered the runner “punt”$/]);
    await adds(admin, leaves(punt.json.runnerToken), ['RUNNERS', /^answers for the runner “punt”, which removed itself with its own token$/]);
    // One registered before the log is the team's first owner's.
    const skiff = await runner(teamId, 'skiff');
    await adds(owner, leaves(runnerTokenOf(skiff, RUN)), ['RUNNERS', /^answers for the runner “skiff”, which removed itself with its own token$/]);
    // A member's own, which its team loses with it, is the member's.
    const theirOwn = async (name: string) => {
      const id = await runner(member.userId, name);
      await db.runner.update({ where: { id }, data: { capabilities: [NO_MACHINE_LOGIN_V1] } });
      return id;
    };
    const raft = await theirOwn('raft');
    await adds(member, done(home(member), 'PUT', `/runners/${raft}/teams/${teamId}`, { opened: true }), ['RUNNERS', /^added their own runner “raft”, open to the whole team$/]);
    await adds(member, leaves(runnerTokenOf(raft, RUN)), ['RUNNERS', /^answers for the runner “raft”, which removed itself with its own token$/]);

    // A member's own, by the member.
    const own = await theirOwn('dinghy');
    const teams = (body?: object) => done(home(member), body ? 'PUT' : 'DELETE', `/runners/${own}/teams/${teamId}`, body);
    await adds(member, teams({ opened: false }), ['RUNNERS', /^added their own runner “dinghy” for the work they ask for$/]);
    await adds(member, teams({ opened: true }), ['RUNNERS', /^opened their own runner “dinghy” to the whole team$/]);
    await adds(member, teams({ opened: false }), ['RUNNERS', /^closed their own runner “dinghy” to the rest of the team$/]);
    await adds(member, teams(), ['RUNNERS', /^took the runner “dinghy” of Tenant mel out of the team$/]);
  });

  await t.test('the engines of a runner, and the accounts signed in to them', async () => {
    const account = (id: string) => ({ id, name: `${PRIVATE}@example.invalid`, auth: 'yes', home: `/root/${id}` });
    await db.runner.update({
      where: { id: runnerId },
      data: {
        status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() + 3_600_000), capabilitiesReportedAt: new Date(),
        capabilities: ['claude-account-login/v1', 'claude-default-sign-out/v1', 'claude-account-remove/v1'],
        engines: [{ engine: 'claude', installed: true, auth: 'yes', accounts: [account('default'), account('5ba4e000')] }],
      },
    });
    const accounts = `/runners/${runnerId}/accounts/claude`;
    const steps: Array<readonly [CensusAccount, string, string, object | undefined, RegExp]> = [
      [admin, 'POST', `/runners/${runnerId}/login`, { engine: 'claude' }, /^started signing in to Claude Code on the runner “crane”$/],
      [owner, 'POST', `${accounts}/default/sign-out`, {}, /^asked for the default Claude Code account to be signed out on the runner “crane”$/],
      [admin, 'PATCH', `${accounts}/5ba4e000`, { name: `${PRIVATE} renamed` }, /^renamed a Claude Code account on the runner “crane”$/],
      [owner, 'POST', `${accounts}/5ba4e000/pause`, { durationMinutes: 60 }, /^paused a Claude Code account on the runner “crane”$/],
      [owner, 'POST', `${accounts}/5ba4e000/pause`, { durationMinutes: null }, /^resumed a Claude Code account on the runner “crane”$/],
      [admin, 'DELETE', `${accounts}/5ba4e000`, undefined, /^asked for a Claude Code account to be removed from the runner “crane”$/],
      [admin, 'DELETE', `${accounts}/default`, undefined, /^took the default Claude Code account out of use on the runner “crane”$/],
      [admin, 'POST', `${accounts}/default/restore`, undefined, /^put the default Claude Code account back in use on the runner “crane”$/],
      [owner, 'POST', `/runners/${runnerId}/install`, { engine: 'codex' }, /^asked for Codex to be installed on the runner “crane”$/],
    ];
    for (const [who, method, path, body, text] of steps) await adds(who, done(who, method, path, body), ['RUNNERS', text]);
    // A member may do none of it but sign in, for themselves (runners/team-logins.pg.spec.ts).
    for (const [, method, path, body] of steps.slice(1)) assert.equal((await api(member, method, `/api${path}`, body)).status, 403, `${method} ${path}`);
    await adds(member, async () => undefined);
    ok(await api(admin, 'DELETE', `/api/runners/${runnerId}/login`), 'their own sign-in');
    await adds(member, done(member, 'POST', `/runners/${runnerId}/login`, { engine: 'claude' }), ['RUNNERS', /^started signing in to Claude Code on the runner “crane”$/]);
  });

  await t.test('providers and pools', async () => {
    const provider = (label: string) => ({ label, baseUrl: 'https://api.anthropic.com', runtime: 'claude', apiKey: `sk-ant-oat01-${VALUE}`, models: [{ value: 'm', label: 'M' }] });
    const id = idOf(await adds(admin, done(admin, 'POST', '/providers/mine', provider('Anthropic A')), ['PROVIDERS', /^added the provider “Anthropic A”$/]), 'a provider');
    await adds(owner, done(owner, 'PATCH', `/providers/mine/${id}`, { ...provider('Anthropic B'), apiKey: `sk-ant-oat01-${VALUE}-2` }), ['PROVIDERS', /^changed the provider “Anthropic B”: name, key$/]);
    await adds(owner, done(owner, 'PATCH', `/providers/mine/${id}/model-tier`, { model: 'm', tier: 'S' }), ['PROVIDERS', /^changed the provider “Anthropic B”: tier of m$/]);
    const pool = idOf(await adds(admin, done(admin, 'POST', '/providers/pools', { label: 'Shoal' }), ['PROVIDERS', /^created the pool “Shoal”$/]), 'a pool');
    await adds(admin, done(admin, 'POST', `/providers/pools/${pool}/members`, { providerId: id }), ['PROVIDERS', /^put “Anthropic B” in the pool “Shoal”$/]);
    await adds(owner, done(owner, 'POST', `/providers/pools/${pool}/members/${id}/pause`, { durationMinutes: 60 }), ['PROVIDERS', /^changed an account in the pool “Shoal”: paused$/]);
    await adds(admin, done(admin, 'DELETE', `/providers/pools/${pool}/members/${id}`), ['PROVIDERS', /^took “Anthropic B” out of the pool “Shoal”$/]);
    await adds(admin, done(admin, 'DELETE', `/providers/pools/${pool}`), ['PROVIDERS', /^deleted the pool “Shoal”$/]);
    await adds(owner, done(owner, 'DELETE', `/providers/mine/${id}`), ['PROVIDERS', /^deleted the provider “Anthropic B”$/]);

    const shared = idOf(await adds(admin, done(admin, 'POST', '/providers/shared-pools', { label: 'Codex' }), ['PROVIDERS', /^created the pool “Codex”$/]), 'a shared pool');
    await adds(owner, done(owner, 'PATCH', `/providers/shared-pools/${shared}`, { label: 'Codex', ownKeyFirst: false }), ['PROVIDERS', /^changed the pool “Codex”: which key is used first$/]);
    // A member's own key in it is the member's change.
    const keyed = await adds(member, done(member, 'POST', `/providers/shared-pools/${shared}/keys`, { label: "Mel's", apiKey: `sk-proj-${VALUE}${'k'.repeat(40)}` }), ['PROVIDERS', /^put “Mel's” in the pool “Codex”$/]);
    const key = toUuid(keyed.json.keys[0].id);
    await adds(member, done(member, 'PATCH', `/providers/shared-pools/${shared}/keys/${key}`, { enabled: false }), ['PROVIDERS', /^changed “Mel's” in the pool “Codex”: turned off$/]);
    await adds(member, done(member, 'PUT', `/providers/shared-pools/${shared}/keys/${key}/secret`, { apiKey: `sk-proj-${VALUE}${'j'.repeat(40)}` }), ['PROVIDERS', /^changed “Mel's” in the pool “Codex”: key$/]);
    await adds(admin, done(admin, 'DELETE', `/providers/shared-pools/${shared}/keys/${key}`), ['PROVIDERS', /^took “Mel's” out of the pool “Codex”$/]);
    await adds(admin, done(admin, 'DELETE', `/providers/shared-pools/${shared}`), ['PROVIDERS', /^deleted the pool “Codex”$/]);

    const token = ok(await api(admin, 'POST', '/api/access-tokens', { name: 'script', scopes: ['workspaces:write'] }), 'a token').json.token as string;
    const byToken = await adds(admin, async () => ok(await call(server!, 'POST', '/api/providers/mine', undefined, provider('Scripted'), { authorization: `Bearer ${token}` }), 'by a token'), ['PROVIDERS', /^added the provider “Scripted”$/]);
    const row = await db.activity.findFirstOrThrow({ where: { type: 'team.provider_added', payload: { path: ['providerId'], equals: toUuid(byToken.json.id) } } });
    assert.equal(row.credentialKind, 'PAT', 'and it says the token made it');
  });

  // Open to the team, so that an admin may answer a member's cards; what it says is still nobody's to read in the log.
  const asking = await session(teamId, workspaceId, runnerId, `${PRIVATE} conversation`, member.userId);
  await db.session.update({ where: { id: asking }, data: { visibility: 'TEAM' } });
  const card = async (toolName: string, input: object) =>
    (await db.approval.create({ data: { sessionId: asking, toolName, input } })).id;
  const allow = (who: CensusAccount, id: string, more: object = {}) => done(who, 'POST', `/sessions/${asking}/approvals/${id}/decision`, { behavior: 'allow', ...more });
  const request = async (data: object) => (await db.ownerRequest.create({
    data: { ownerId: teamId, askedBySessionId: asking, state: 'PENDING', title: `${PRIVATE} request`, why: `${PRIVATE} why`, ...data } as never, select: { id: true },
  })).id;

  await t.test('secrets', async () => {
    const id = idOf(await adds(admin, done(admin, 'POST', '/account-secrets', { label: 'Deploy key', value: `${VALUE}-1` }), ['SECRETS', /^saved the secret “Deploy key”$/]), 'a secret');
    await adds(owner, done(owner, 'PUT', `/account-secrets/${id}`, { value: `${VALUE}-2` }), ['SECRETS', /^replaced the value of the secret “Deploy key”$/]);
    await adds(admin, done(admin, 'DELETE', `/account-secrets/${id}`), ['SECRETS', /^deleted the secret “Deploy key”$/]);
    // A key given to an agent is a card, and one kept as well is two changes.
    const asked = await request({ kind: 'SECRET', secretSpec: { name: 'npm', runnerId, envVar: 'NPM_TOKEN' } });
    await adds(admin, done(admin, 'POST', `/owner-requests/${asked}/secret`, { value: `${VALUE}-3`, saveAs: 'npm' }),
      ['SECRETS', /^saved the secret “npm”$/], ['CARDS', /^gave an agent the keys it asked for on the runner “crane”: NPM_TOKEN$/]);
    await adds(owner, done(owner, 'POST', `/owner-requests/${asked}/secret/cancel`), ['SECRETS', /^took back a key given to an agent on the runner “crane”: NPM_TOKEN$/]);
  });

  let projectId = '';
  await t.test('landing rules', async () => {
    projectId = idOf(await api(member, 'POST', '/api/projects', {
      title: `${PRIVATE} project`, acceptanceCriteriaItems: [{ text: 'it holds', verificationMethod: 'read it' }],
    }), 'a project');
    await adds(member, done(member, 'PATCH', `/projects/${projectId}/landing-policy`, { policyText: `${PRIVATE} rule` }), ['LANDING', /^changed the landing rules of a project$/]);
    await adds(member, done(member, 'PATCH', `/projects/${projectId}/integration`, { exceptionEscalationSeconds: 3600 }), ['LANDING', /^changed the landing rules of a project$/]);
    const { policyRevision } = await db.projectLandingPolicy.findUniqueOrThrow({ where: { projectId } });
    const asked = await request({ kind: 'LANDING_POLICY_CHANGE', projectId, payload: { basePolicyRevision: policyRevision, proposedAuthority: 'AUTOMATIC' } });
    await adds(member, done(member, 'POST', `/owner-requests/${asked}/apply-landing-policy`), ['LANDING', /^changed the landing rules of a project$/]);
    await db.workspace.update({ where: { id: workspaceId }, data: { source: 'GITHUB', githubRepoId: 7n, landingMode: 'PUSH_AS_ME' } });
    await adds(admin, done(admin, 'PATCH', `/workspaces/${workspaceId}`, { landingMode: 'PULL_REQUEST' }), ['LANDING', /^changed the landing rules of the agent “Quay”$/]);
    // The rest of an agent's settings are not landing rules.
    await adds(admin, done(admin, 'PATCH', `/workspaces/${workspaceId}`, { description: 'by the water', landingMode: 'PULL_REQUEST' }));
  });

  await t.test("what an agent changes is its person's, and what a runner does on its own whoever registered it answers for", async () => {
    // Landing settings are refused to an agent in a conversation, and taken from the machine's own terminal.
    const shared = idOf(await api(member, 'POST', '/api/projects', {
      title: 'Harbor wall', acceptanceCriteriaItems: [{ text: 'it holds', verificationMethod: 'read it' }],
    }), 'a project');
    ok(await api(member, 'PATCH', `/api/account/work/project/${shared}/visibility`, { visibility: 'TEAM' }), 'shared');
    const lands = (headers: Record<string, string>) =>
      call(server!, 'PATCH', `/api/runner/projects/${shared}`, runnerTokenOf(runnerId, RUN), { integration: { exceptionEscalationSeconds: 7200 } }, headers);
    await adds(member, async () => assert.equal((await lands({ 'x-orbit-session-id': asking })).status, 403));
    await adds(owner, async () => ok(await lands({}), 'landing rules'), ['LANDING', /^answers for the runner “crane”, which changed the landing rules of the project “Harbor wall” with its own token$/]);
    await adds(owner, async () => ok(await call(server!, 'POST', '/api/runner/providers', runnerTokenOf(runnerId, RUN), {
      label: 'Headless', baseUrl: 'https://api.anthropic.com', runtime: 'claude', apiKey: `sk-${VALUE}`, models: [{ value: 'm', label: 'M' }],
    }), 'a provider'), ['PROVIDERS', /^answers for the runner “crane”, which added the provider “Headless” with its own token$/]);
    await db.session.update({ where: { id: asking }, data: { runtimeSessionId: randomUUID(), startedAt: new Date(), runClaimedAt: new Date() } });
    const token = ok(await call(server!, 'POST', `/api/runner/sessions/${asking}/orchestration-credential`, runnerTokenOf(runnerId, RUN), undefined, { [RUNNER_CALLER_HEADER]: 'mcp' }), 'a credential').json.orchestrationToken as string;
    await adds(member, async () => ok(await call(server!, 'POST', `/api/runner/runners/${runnerId}/engine-install`, runnerTokenOf(runnerId, RUN), { engine: 'codex', mode: 'install' },
      { 'x-orbit-session-id': asking, 'x-orbit-session-token': token }), 'an install'), ['RUNNERS', /^asked for Codex to be installed on the runner “crane”$/]);
  });

  await t.test('handovers, and work moved in and out', async () => {
    await adds(member, done(member, 'PATCH', `/account/work/project/${projectId}/responsible`, { userId: other.userId }), ['WORK', /^put Tenant otto in charge of a project in place of Tenant mel$/]);
    const title = `${PRIVATE} chores`;
    const task = idOf(await api(home(member), 'POST', '/api/tasks', newTask(title)), 'a task');
    await adds(member, done(member, 'POST', `/account/work/task/${task}/move-in`), ['WORK', /^moved a task into the team$/]);
    const out = async () => idOf(await api(member, 'POST', `/api/account/work/task/${task}/move-out`), 'asking to move it out');
    await adds(admin, done(admin, 'POST', `/account/move-requests/${await out()}/decline`), ['WORK', /^declined to let Tenant mel move a task out of the team$/]);
    await adds(owner, done(owner, 'POST', `/account/move-requests/${await out()}/approve`), ['WORK', /^let Tenant mel move a task out of the team$/]);
    // Work everybody reads is called by its name, for as long as they do.
    const open = idOf(await api(member, 'POST', '/api/tasks', newTask('Paint the railing')), 'a task');
    ok(await api(member, 'PATCH', `/api/account/work/task/${open}/visibility`, { visibility: 'TEAM' }), 'shared');
    await adds(admin, done(admin, 'PATCH', `/account/work/task/${open}/responsible`, { userId: other.userId }), ['WORK', /^put Tenant otto in charge of the task “Paint the railing” in place of Tenant mel$/]);
    ok(await api(other, 'PATCH', `/api/account/work/task/${open}/visibility`, { visibility: 'PRIVATE' }), 'private again');
    assert.match((await log(owner)).entries[0].text, /in charge of a task in place/);
  });

  await t.test('a pool of a person\'s own moved into the team', async () => {
    const pool = idOf(await api(home(owner), 'POST', '/api/providers/shared-pools', { label: 'Mine' }), 'a pool');
    const { confirm } = ok(await api(owner, 'GET', `/api/account/pools/${pool}/move-in`), 'its card').json;
    await adds(owner, done(owner, 'POST', `/account/pools/${pool}/move-in`, { confirm }), ['PROVIDERS', /^moved the pool “Mine” into the team$/]);
  });

  await t.test('cards that widened access', async () => {
    const adding = await card('orbit_provider_create', { label: 'Agent key', apiKey: `sk-${VALUE}` });
    await adds(admin, allow(admin, adding), ['CARDS', /^let an agent add the provider “Agent key”$/]);
    // What the agent then does is the change of the admin who allowed it.
    await adds(admin, async () => ok(await call(server!, 'POST', '/api/runner/providers', runnerTokenOf(runnerId, RUN), {
      label: 'Agent key', baseUrl: 'https://api.anthropic.com', runtime: 'claude', apiKey: `sk-${VALUE}`, models: [{ value: 'm', label: 'M' }],
    }, { [CALLER_SESSION_HEADER]: asking }), 'the agent adding it'), ['PROVIDERS', /^added the provider “Agent key”$/]);
    await adds(admin, allow(admin, await card('orbit_agent_update', { name: 'Quay', env: { TOKEN: VALUE } })), ['CARDS', /^let an agent change the agent “Quay”$/]);
    const refused = await card('orbit_runner_delete', { runnerId, name: 'crane' });
    await adds(admin, done(admin, 'POST', `/sessions/${asking}/approvals/${refused}/decision`, { behavior: 'deny' }));
    // One tool call allowed is the member's own turn; Always allow reaches everybody's, and is an admin's.
    await adds(member, allow(member, await card('Bash', { command: `echo ${PRIVATE}` })));
    const own = await session(teamId, workspaceId, runnerId, `${PRIVATE} of an admin`, admin.userId);
    const { id: asked } = await db.approval.create({ data: { sessionId: own, toolName: 'Bash', input: { command: `echo ${PRIVATE}` } } });
    await adds(admin, done(admin, 'POST', `/sessions/${own}/approvals/${asked}/decision`, { behavior: 'allow', rememberRules: [{ toolName: 'Bash', ruleContent: `echo ${PRIVATE}` }] }),
      ['CARDS', /^chose Always allow, so agents no longer ask before using these tools in the agent “Quay”: Bash$/]);

    const change = await request({ kind: 'CHANGE', changeSpec: { runnerId, field: 'maxConcurrent', requested: 5, before: 4 } });
    await adds(owner, done(owner, 'POST', `/owner-requests/${change}/apply`, { maxConcurrent: 5 }), ['CARDS', /^allowed a change to the settings of the runner “crane”: max concurrent$/]);
    const proposed = idOf(await call(server!, 'POST', '/api/runner/settings-proposals', runnerTokenOf(runnerId, RUN),
      { changes: { coordinatorLivenessWindowSeconds: 3600 }, why: PRIVATE }, { 'x-orbit-session-id': asking }), 'a proposal');
    await adds(admin, done(admin, 'POST', `/owner-requests/${proposed}/apply-account-settings`), ['CARDS', /^allowed a change to the team's settings: \w/]);

    const schedules = new SchedulesService(db as unknown as PrismaService);
    const made = await schedules.create({ kind: 'OWNER', ownerId: teamId }, {
      workspaceId, intent: 'every morning', title: `${PRIVATE} watch`, prompt: 'Look.', rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', accessLevel: 'CHECK_ONLY',
    });
    assert.ok(made.outcome === 'CREATED', JSON.stringify(made));
    const wider = await schedules.update({ kind: 'SESSION', ownerId: teamId, sessionId: asking }, made.schedule.id, { accessLevel: 'LAND' });
    assert.ok(wider.outcome === 'PENDING', JSON.stringify(wider));
    await adds(admin, done(admin, 'POST', `/schedule-requests/${wider.request.id}/allow`, {}), ['CARDS', /^allowed a scheduled task to land changes in the agent “Quay”$/]);
  });

  await t.test('an OWNER and an ADMIN read it, page by page; a MEMBER, a VIEWER and another team do not', async () => {
    assert.deepEqual(await log(admin), await log(owner));
    for (const role of ['MEMBER', 'VIEWER'] as const) {
      await db.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: other.userId } }, data: { role } });
      const reply = await api(other, 'GET', '/api/account/audit-log');
      assert.deepEqual([reply.status, reply.json?.code], [403, TEAM_ROLE_REQUIRED], `a ${role}: ${reply.text}`);
    }
    assert.deepEqual((await log(home(member))).entries, [], 'nothing is kept of a personal account');
    const all = await everything();
    assert.ok(all.length > 50, 'more than a page');
    assert.equal(new Set(all.map((entry) => entry.id)).size, all.length);
    assert.equal(all.at(-1)!.text, 'created the team');
    const rows = await db.activity.count({ where: { type: { startsWith: 'team.' }, payload: { path: ['accountId'], equals: teamId } } });
    assert.ok(rows >= all.length);
    assert.deepEqual(all.filter((entry) => !entry.actor.id), [], 'every entry of this run names a person');
  });

  await t.test("it holds no secret's value and nothing of private work", async () => {
    const { rows } = await sql.query<{ payload: string }>(`SELECT payload::text FROM activity WHERE type LIKE 'team.%' AND payload->>'accountId' = $1`, [teamId]);
    for (const text of [JSON.stringify(await everything()), rows.map((row) => row.payload).join('\n')]) {
      assert.ok(!text.includes(VALUE), "a secret's value");
      assert.ok(!text.includes(PRIVATE), 'private work');
    }
  });
});
