/**
 * Who signs in and out on a team's runner (docs/team-design.md §6.2), from end to end: the production apiserver
 * (`build/main.js`) on a PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runners/team-logins.pg.spec.ts
 *
 * Members ask over HTTP, each with their own sign-in, and the machine is this file: it beats with its own credential, does
 * what the beat hands it and reports back, as the daemon does. What it is held to:
 *
 *   (1) a member signs in for themselves, to an account of their own, and only they see that sign-in, paste its code and
 *       cancel it; another waits until it is over;
 *   (2) it is theirs from the first report that names it, to rename, pause and remove, and nobody else's, an admin
 *       included; what no member signed in is an admin's to sign out;
 *   (3) an admin sees that a login is there and whose, and nobody sees another's account, sign-out or private session;
 *   (4) no login becomes the team's: none is made the Default there;
 *   (5) Grok, which keeps one login on a machine, is one member's at a time;
 *   (6) a member who leaves, is removed or closes their account is signed out of the team's runners, which stay the
 *       team's: every login of theirs, one still signing in too, and nobody runs on it from that moment;
 *   (7) a machine that cannot sign out is not asked to, and one that failed to goes on with the rest;
 *   (8) whatever else reads a login reads it for the one who asks: a session's page and its agent, a blocked account's
 *       check, a Codex reset.
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import {
  type AccountRemoveCommand, AgentProvider, CODEX_RATE_LIMIT_RESET_CAPABILITY_V1, CODEX_RATE_LIMIT_RESET_CAPABILITY_V2, type LoginCommand, type LoginResult,
  type RunnerEngineHealth, toUuid,
} from '@orbit/shared';
import type { AccountRole, Prisma, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { managedRunnerWork } from '../managed-runners/managed-runner-work';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { readLinkReconcilePending } from '../runner-api/link-heartbeat';
import '../test-support/daemon-routes-over-http';
import { teamKey } from '../test-support/runner-logins';
import { NO_MACHINE_LOGIN_V1 } from './added-runners.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PROVIDERS = Object.values(AgentProvider).join(',');
const OLDER = [
  'create-workdir/v1', 'clone-workdir/v1', 'source-pin/v1',
  ...['claude', 'codex'].flatMap((engine) => [`${engine}-account-login/v1`, `${engine}-account-remove/v1`, `${engine}-default-sign-out/v1`]),
];
const DECLARES = [...OLDER, 'account-sign-out/v1', NO_MACHINE_LOGIN_V1];
const LINK = 'https://claude.ai/oauth/authorize?code=true';

const NOT_THEIRS = 'Only the member who signed in can change this login. It is signed out when they leave the team.';
const HOUR = 3_600_000;

type Beat = { loginRequest?: LoginCommand; accountRemoveRequest?: AccountRemoveCommand; codexAccountRemoveRequest?: { account: string; attempt?: string } };

test("a member's login on a team's runner is theirs to make and to end, and goes when they do", { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL!;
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
  const secret = `team-logins-${randomUUID()}`;
  process.env.PROVIDER_SECRET_KEY = secret;
  server = await startApiserver(url, secret, { MODEL_CATALOG_URL: 'http://127.0.0.1:9/' });
  const { api, ok, idOf, account, team } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });

  const people = Object.fromEntries(await Promise.all((
    ['olga', 'adam', 'alice', 'blair', 'casey', 'vera'].map(async (name) => [name, await account(name, 'MEMBER')] as const)
  ))) as Record<'olga' | 'adam' | 'alice' | 'blair' | 'casey' | 'vera', CensusAccount>;
  const ROLES: Array<readonly [CensusAccount, AccountRole]> = [
    [people.olga, 'OWNER'], [people.adam, 'ADMIN'], [people.alice, 'MEMBER'], [people.blair, 'MEMBER'], [people.casey, 'MEMBER'], [people.vera, 'VIEWER'],
  ];
  const harbor = await team('harbor', ROLES);
  const [olga, adam, alice, blair, casey, vera] = ROLES.map(([who]): CensusAccount => ({ ...who, accountId: harbor }));

  // ── The machine ──────────────────────────────────────────────────────────────────────────────────────────────────

  const tokenOf = (id: string) => `orbit_runner_${id}_${RUN}`;
  type Slot = { id: string; name?: string; auth: 'yes' | 'no' };
  /** What is on each machine, by engine: Default, and the accounts added beside it. */
  const machines = new Map<string, { declares: string[]; engines: Record<string, Slot[]> }>();
  async function machine(name: string, declares = DECLARES): Promise<string> {
    const id = randomUUID();
    await db.runner.create({ data: {
      id, ownerId: harbor, name, displayName: name, tokenHash: createHash('sha256').update(tokenOf(id)).digest('hex'), status: 'ONLINE', lastHeartbeatAt: new Date(),
      reposRoot: `/srv/${name}`, maxConcurrent: 20,
    } });
    machines.set(id, { declares, engines: { claude: [{ id: 'default', auth: 'yes' }], codex: [{ id: 'default', auth: 'no' }], grok: [{ id: 'default', auth: 'no' }] } });
    await beat(id);
    return id;
  }
  const daemon = (id: string) => ({ 'x-orbit-runner-capabilities': machines.get(id)!.declares.join(), 'x-orbit-supported-providers': PROVIDERS });
  const post = (id: string, path: string, body: unknown) => call(server!, 'POST', `/api/runner/${path}`, tokenOf(id), body, daemon(id));
  const report = (id: string): RunnerEngineHealth[] => Object.entries(machines.get(id)!.engines).map(([engine, slots]) => ({
    engine: engine as AgentProvider, installed: true, version: '2.3.0', auth: slots[0].auth,
    ...(engine !== 'grok' && {
      accounts: slots.map((slot) => ({ ...slot, home: slot.id === 'default' ? `/root/.${engine}` : `/srv/.orbit/${engine}/${slot.id}`, email: `${slot.id}@login.invalid` })),
    }),
  }));
  /** One beat, and what it asked of the machine. */
  async function beat(id: string): Promise<Beat> {
    return ok(await post(id, 'heartbeat', { status: 'ONLINE', idleCapacity: 9, reposRoot: '/srv', engines: report(id) }), 'a beat').json;
  }
  /** What the daemon does with a start it was handed: the account it names, or a new one under the name given. */
  const slotFor = (command: LoginCommand) => command.account ?? createHash('sha256').update(command.attempt!).digest('hex').slice(0, 8);
  const says = async (id: string, command: LoginCommand, result: Partial<LoginResult> & Pick<LoginResult, 'status'>) =>
    ok(await post(id, 'login-result', { attempt: command.attempt, account: command.engine === 'grok' ? undefined : slotFor(command), ...result }), 'a report').json.applied as boolean;
  /** The machine signs in as it was asked, all the way, and its next beat says so. Answers the account it did it on. */
  async function signsIn(id: string): Promise<string> {
    const { loginRequest: command } = await beat(id);
    assert.ok(command?.action === 'start', 'a sign-in was asked for');
    assert.ok(await says(id, command, { status: 'awaiting_code', url: LINK }));
    assert.ok(await says(id, command, { status: 'done' }));
    const slots = machines.get(id)!.engines[command.engine!];
    const slot = command.engine === 'grok' ? 'default' : slotFor(command);
    const known = slots.find((each) => each.id === slot);
    if (known) known.auth = 'yes';
    else slots.push({ id: slot, name: command.accountName, auth: 'yes' });
    await beat(id);
    return slot;
  }
  /** The machine does the removal or sign-out it is handed, and reports. Answers what it was handed. */
  async function signsOut(id: string, status: 'done' | 'failed' = 'done'): Promise<AccountRemoveCommand | undefined> {
    // The removal of a Codex account has a field of its own, older than the one for every engine.
    const { accountRemoveRequest, codexAccountRemoveRequest: ofCodex } = await beat(id);
    const command = accountRemoveRequest ?? (ofCodex && { ...ofCodex, engine: AgentProvider.CODEX as const });
    if (!command) return undefined;
    const slots = machines.get(id)!.engines[command.engine!];
    if (status === 'done') {
      if (command.action === 'sign-out') slots.find((slot) => slot.id === command.account)!.auth = 'no';
      else slots.splice(slots.findIndex((slot) => slot.id === command.account), 1);
    }
    ok(await post(id, 'account-remove-result', {
      engine: command.engine, account: command.account, attempt: command.attempt, status, ...(status === 'failed' && { message: 'the file is in use' }),
    }), 'its report');
    return command;
  }
  const rows = async (id: string) => (await db.runnerLogin.findMany({ where: { runnerId: id }, orderBy: [{ engine: 'asc' }, { signedInAt: 'asc' }] }))
    .map(({ engine, slot, userId, accountId }) => { assert.equal(accountId, harbor); return [engine, slot, userId]; });

  // ── The members ──────────────────────────────────────────────────────────────────────────────────────────────────

  const start = (who: CensusAccount, id: string, body: Record<string, unknown> = { engine: 'claude' }) => api(who, 'POST', `/api/runners/${id}/login`, body);
  const refused = async (reply: ReturnType<typeof api>, status: number, said: string | RegExp, code?: string) => {
    const { status: got, json, text } = await reply;
    assert.equal(got, status, text);
    if (typeof said === 'string') assert.equal(json.message, said);
    else assert.match(String(json.message), said);
    if (code) assert.equal(json.code, code);
  };
  /** A member signs in from start to end. */
  async function member(who: CensusAccount, id: string, engine = 'claude'): Promise<string> {
    ok(await start(who, id, { engine }), 'a sign-in');
    return signsIn(id);
  }
  interface View { memberLogins?: Array<{ engine: string; member: { id: string; name: string } | null }>; accountRemove?: { status: string | null; account?: string }; engines: RunnerEngineHealth[]; updateTurns?: Array<{ title: string }> }
  const view = async (who: CensusAccount, id: string): Promise<View> => {
    const one = ok(await api(who, 'GET', `/api/runners/${id}`), 'the runner').json;
    const { json: all } = ok(await api(who, 'GET', '/api/runners'), 'the runners');
    assert.deepEqual((all as View[]).find((each) => toUuid((each as unknown as { id: string }).id) === id)?.memberLogins, one.memberLogins);
    return one;
  };
  const accountsOf = async (who: CensusAccount, id: string, engine = 'claude') =>
    (await view(who, id)).engines.find((entry) => entry.engine === engine)?.accounts?.map((entry) => entry.id) ?? [];
  const nameOf = async ({ userId }: CensusAccount) => (await db.user.findUniqueOrThrow({ where: { id: userId } })).name;
  /** Whose the logins on it are, as one of the team's admins reads them. */
  const listed = async (who: CensusAccount, id: string) => (await view(who, id)).memberLogins?.map(({ engine, member: whose }) => `${engine} ${whose?.name ?? '-'}`);

  const lab = await machine('lab');
  /** An agent there, and a session of somebody's on it as the machine takes it: its id, and the login it is given. */
  const repo = (await db.workspace.create({ data: {
    ownerId: harbor, runnerId: lab, name: 'repo', enabled: true, source: 'GITHUB', githubRepoId: 1n, repoUrl: 'https://github.com/octo/repo.git', workDir: '/srv/lab/repo', cloneState: 'READY',
  } })).id;
  await db.workspaceMachine.create({ data: { ownerId: harbor, workspaceId: repo, runnerId: lab, position: 0, workDir: '/srv/lab/repo', cloneState: 'READY' } });
  async function taken(who: CensusAccount): Promise<{ id: string; login?: string }> {
    const id = idOf(await api(who, 'POST', '/api/sessions', { prompt: 'x', workspaceId: repo, provider: 'claude' }), 'a session');
    const claimed: { sessionId: string; agent: { env?: Record<string, string> } } = ok(await call(server!, 'GET', '/api/runner/sessions/claim', tokenOf(lab), undefined, daemon(lab)), 'the machine takes it').json;
    assert.equal(toUuid(claimed.sessionId), id);
    return { id, login: claimed.agent.env?.CLAUDE_CONFIG_DIR };
  }

  await t.test('(1) a member signs in for themselves, and only they see it, paste its code and cancel it', async () => {
    ok(await start(alice, lab), "Alice's");
    const { loginRequest: first } = await beat(lab);
    assert.deepEqual([first?.action, first?.account, first?.accountName], ['start', undefined, await nameOf(alice)], 'to a new account with her name');
    assert.equal(first?.team, true, 'as an account of a team');
    const slot = slotFor(first!);
    assert.deepEqual(await rows(lab), []);
    assert.ok(await says(lab, first!, { status: 'awaiting_code', url: LINK }));
    assert.deepEqual(await rows(lab), [['claude', slot, alice.userId]], 'hers from the first word of it');

    const seen = async (who: CensusAccount) => ok(await api(who, 'GET', `/api/runners/${lab}/login`), 'its sign-in').json;
    const hers = await seen(alice);
    assert.deepEqual([hers.status, hers.url, hers.engine], ['awaiting_code', LINK, 'claude']);
    for (const who of [olga, adam, blair, vera]) {
      const nothing = await seen(who);
      assert.deepEqual([nothing.status, JSON.stringify(nothing).includes(LINK)], [null, false]);
      const { json, text } = ok(await api(who, 'GET', `/api/runners/${lab}`), 'the runner');
      assert.ok(!text.includes(LINK) && !text.includes(slot), JSON.stringify(json.engines));
    }
    for (const who of [adam, blair]) {
      await refused(api(who, 'POST', `/api/runners/${lab}/login/code`, { code: 'not-theirs' }), 400, 'This runner is not waiting for a sign-in code');
      ok(await api(who, 'DELETE', `/api/runners/${lab}/login`), 'nothing of theirs to cancel');
      await refused(start(who, lab), 409, 'Another member is signing in on this runner. Try again when they are done.', 'RUNNER_RELAY_BUSY');
    }
    await refused(start(vera, lab), 403, /member/);
    assert.equal((await seen(alice)).status, 'awaiting_code', 'hers is as it was');
    ok(await api(alice, 'POST', `/api/runners/${lab}/login/code`, { code: 'a-code' }), 'her code');
    const { loginRequest: code } = await beat(lab);
    assert.deepEqual([code?.action, code?.code, code?.account], ['code', 'a-code', slot]);

    // Cancelled, and asked for again: the slot stays hers, so no account of hers is left that is nobody's.
    ok(await api(alice, 'DELETE', `/api/runners/${lab}/login`), 'her cancel');
    assert.equal(await says(lab, first!, { status: 'done' }), false);
    assert.deepEqual(await rows(lab), [['claude', slot, alice.userId]]);
    machines.get(lab)!.engines.claude.push({ id: slot, name: await nameOf(alice), auth: 'no' });
    await beat(lab);
    assert.equal(await member(alice, lab), slot, 'her signed-out account, not another one beside it');

    // Then it is another's turn. Two asked for at once are one that starts and one that waits.
    const both = await Promise.all([start(blair, lab), start(casey, lab)]);
    assert.deepEqual(both.map(({ status }) => status).sort(), [201, 409], both.map(({ text }) => text).join());
    const [won, lost] = both[0].status === 201 ? [blair, casey] : [casey, blair];
    const wons = await signsIn(lab);
    const losts = await member(lost, lab);
    assert.deepEqual(await rows(lab), [['claude', slot, alice.userId], ['claude', wons, won.userId], ['claude', losts, lost.userId]]);
    // A second account of one's own, by name, and Alice's cannot be asked for by its id.
    ok(await start(alice, lab, { engine: 'claude', accountName: 'Second' }), 'a second one');
    const second = await signsIn(lab);
    assert.deepEqual((await accountsOf(alice, lab)).sort(), [slot, second].sort());
    assert.deepEqual(await accountsOf(lost, lab), [losts]);
    for (const who of [blair, adam]) await refused(start(who, lab, { engine: 'claude', account: slot }), 403, NOT_THEIRS, 'LOGIN_NOT_YOURS');
    ok(await api(alice, 'DELETE', `/api/runners/${lab}/accounts/claude/${second}`), 'and it goes');
    assert.deepEqual(await signsOut(lab).then((command) => [command?.account, command?.action]), [second, undefined]);
    assert.deepEqual((await rows(lab)).map(([, id]) => id), [slot, wons, losts]);
  });

  await t.test('(2) a login is its member’s to rename, pause and remove, and nobody else’s', async () => {
    const [hers] = await accountsOf(alice, lab);
    const at = `/api/runners/${lab}/accounts/claude/${hers}`;
    for (const who of [olga, adam, blair]) {
      await refused(api(who, 'PATCH', at, { name: 'Mine now' }), 403, NOT_THEIRS, 'LOGIN_NOT_YOURS');
      await refused(api(who, 'POST', `${at}/pause`, { durationMinutes: 60 }), 403, NOT_THEIRS, 'LOGIN_NOT_YOURS');
      await refused(api(who, 'DELETE', at), 403, NOT_THEIRS, 'LOGIN_NOT_YOURS');
    }
    // The answer to a member does not say whether there is such an account, on the older route neither.
    await refused(api(blair, 'DELETE', `/api/runners/${lab}/accounts/claude/0badcafe`), 403, NOT_THEIRS, 'LOGIN_NOT_YOURS');
    await refused(api(blair, 'DELETE', `/api/runners/${lab}/codex-accounts/0badcafe`), 403, NOT_THEIRS, 'LOGIN_NOT_YOURS');
    assert.equal(ok(await api(alice, 'PATCH', at, { name: 'Alice on Max' }), 'her name for it').json.name, 'Alice on Max');
    ok(await api(alice, 'POST', `${at}/pause`, { durationMinutes: 60 }), 'her pause');
    ok(await api(alice, 'POST', `${at}/pause`, { durationMinutes: null }), 'and on again');

    // None is made everybody's.
    await refused(api(adam, 'POST', `${at}/set-default`), 409, "Every login on a team's runner is one member's, so none can be made the Default there");
    await refused(api(alice, 'POST', `${at}/set-default`), 403, /admin/);

    // The one made in the machine's terminal is nobody's: an admin signs it out, and no member.
    const out = `/api/runners/${lab}/accounts/claude/default/sign-out`;
    await refused(api(alice, 'POST', out, {}), 403, NOT_THEIRS, 'LOGIN_NOT_YOURS');
    ok(await api(adam, 'POST', out, {}), "the terminal's");
    assert.deepEqual(await signsOut(lab).then((command) => [command?.account, command?.action, command?.force]), ['default', 'sign-out', undefined]);

    // Whoever may only look by now still takes their own away. A page shows the removal to them alone.
    const before = await rows(lab);
    const [own] = await accountsOf(casey, lab);
    ok(await api(adam, 'PATCH', `/api/account/members/${casey.userId}`, { role: 'VIEWER' }), 'Casey only views the team now');
    await refused(start(casey, lab), 403, /member/);
    ok(await api(casey, 'DELETE', `/api/runners/${lab}/accounts/claude/${own}`), 'their own');
    assert.deepEqual([(await view(casey, lab)).accountRemove?.status, (await view(adam, lab)).accountRemove?.status], ['pending', null]);
    await refused(api(alice, 'DELETE', at), 409, 'This runner is still signing another account out. Try again in a few minutes.', 'RUNNER_RELAY_BUSY');
    assert.equal((await signsOut(lab))?.account, own);
    assert.deepEqual([(await view(casey, lab)).accountRemove?.status, (await view(adam, lab)).accountRemove?.status], ['done', 'done'], 'gone, it is nobody’s to hide');
    assert.deepEqual(await rows(lab), before.filter(([, slot]) => slot !== own));
    ok(await api(adam, 'PATCH', `/api/account/members/${casey.userId}`, { role: 'MEMBER' }), 'and is a member again');
  });

  await t.test('(3) an admin sees that a login is there and whose, and nobody sees more', async () => {
    const [names, hers] = [[`claude ${await nameOf(alice)}`, `claude ${await nameOf(blair)}`].sort(), (await accountsOf(alice, lab))[0]];
    for (const who of [olga, adam]) assert.deepEqual((await listed(who, lab))?.sort(), names);
    for (const who of [alice, casey, vera]) assert.equal(await listed(who, lab), undefined);
    for (const who of [olga, adam, blair, vera]) {
      const text = JSON.stringify(await view(who, lab));
      assert.ok(!text.includes(hers) && !text.includes('Alice on Max'), 'neither its id, its folder, its address nor its name');
    }
    const { text } = ok(await api(adam, 'GET', '/api/account/audit-log'), "the team's log");
    const { entries } = JSON.parse(text) as { entries: Array<{ text: string; actor: { name: string } }> };
    const said = entries.map((entry) => `${entry.actor.name} ${entry.text}`);
    const name = await nameOf(alice);
    assert.ok(said.some((line) => line.startsWith(`${name} `) && / started signing in to Claude Code /.test(line)), said.join('\n'));
    assert.ok(!text.includes('Alice on Max') && !text.includes(hers), 'nor there');

    // A machine that waits to update names the sessions it waits for: to somebody else, only those they see.
    for (const [title, visibility] of [['Everybody’s', 'TEAM'], ['Hers alone', 'PRIVATE']] as const) {
      const { id, login } = await taken(alice);
      assert.equal(login, `/srv/.orbit/claude/${hers}`);
      await db.session.update({ where: { id }, data: { title, visibility } });
    }
    await db.runner.update({ where: { id: lab }, data: { heartbeatDraining: true } });
    const waitsFor = async (who: CensusAccount) => (await view(who, lab)).updateTurns?.map((turn) => turn.title).sort();
    assert.deepEqual([await waitsFor(alice), await waitsFor(adam), await waitsFor(vera)], [['Everybody’s', 'Hers alone'], ['Everybody’s'], ['Everybody’s']]);
    await db.session.updateMany({ where: { workspaceId: repo }, data: { turnState: null, deletedAt: new Date() } });
    await db.runner.update({ where: { id: lab }, data: { heartbeatDraining: false } });
  });

  await t.test('(8) whatever else reads a login reads it for the one who asks', async () => {
    const [[hers], codex] = [await accountsOf(alice, lab), await member(alice, lab, 'codex')];
    const unseen = (text: string, ...more: string[]) => assert.deepEqual(['Alice on Max', '@login.invalid', '/srv/.orbit', ...more].filter((part) => text.includes(part)), []);
    const [{ id: asked }, { id: blairs }] = [await taken(alice), await taken(blair)];
    await db.session.update({ where: { id: asked }, data: { visibility: 'TEAM' } });

    // A session's page: the accounts of its machine to the one who asked for it, and to the rest that it is signed in. The
    // session's own row says which slot it ran in, an id that names nothing to anybody else.
    const page = async (who: CensusAccount) => {
      const { json, text } = ok(await api(who, 'GET', `/api/sessions/${asked}`), 'the session');
      return { text, claude: (json.assignedRunner.engines as RunnerEngineHealth[]).find(({ engine }) => engine === 'claude') };
    };
    assert.deepEqual((await page(alice)).claude?.accounts?.map(({ id, name }) => [id, name]), [[hers, 'Alice on Max']]);
    for (const who of [adam, blair, vera]) {
      const { claude, text } = await page(who);
      assert.deepEqual([claude?.auth, claude?.accounts], ['yes', undefined]);
      unseen(text);
    }

    // The machines its agent reads: signed in for what the session would start there, and nobody named.
    const signedInFor = async (sessionId: string) => {
      const { orchestrationToken } = ok(await post(lab, `sessions/${sessionId}/orchestration-credential`, undefined), 'its credential').json;
      const { json, text } = ok(await call(server!, 'GET', '/api/runner/runners', tokenOf(lab), undefined,
        { ...daemon(lab), 'x-orbit-session-id': sessionId, 'x-orbit-session-token': orchestrationToken }), 'its machines');
      unseen(text, hers, codex);
      const { engines } = (json as Array<{ id: string; engines: RunnerEngineHealth[] }>).find((each) => toUuid(each.id) === lab)!;
      return engines.filter(({ auth }) => auth === 'yes').map(({ engine }) => engine).sort();
    };
    assert.deepEqual([await signedInFor(asked), await signedInFor(blairs)], [['claude', 'codex'], ['claude']]);

    // A blocked account is checked again by its member, and a key of the team's by an admin.
    const blocked = async (part: Prisma.AccountHealthUncheckedCreateInput) => (await db.accountHealth.create({ data: part })).id;
    const block = { ownerId: harbor, state: 'BLOCKED', kind: 'CREDENTIAL_REFUSED', said: 'Sign in again', trips: 1, blockedUntil: new Date(Date.now() + HOUR) };
    const providerId = (await db.modelProvider.findFirstOrThrow({ where: { ownerId: harbor, slug: await teamKey(db, harbor, `key-${RUN}`) } })).id;
    const login = await blocked({ ...block, subjectKey: `runner:${lab}:claude:${hers}`, runnerId: lab, engine: 'claude', account: hers });
    const key = await blocked({ ...block, subjectKey: `provider:${providerId}`, providerId });
    const shown = async (who: CensusAccount) =>
      (ok(await api(who, 'GET', '/api/account-health'), 'what is blocked').json.blocks as Array<{ id: string }>).map(({ id }) => toUuid(id)).sort();
    assert.deepEqual(await shown(alice), [login, key].sort());
    for (const who of [adam, blair, vera]) assert.deepEqual(await shown(who), [key]);
    const check = (who: CensusAccount, id: string) => api(who, 'POST', `/api/account-health/${id}/check`);
    for (const who of [adam, blair]) await refused(check(who, login), 404, 'That account is not blocked.');
    await refused(check(alice, key), 403, /^Only an admin/);
    ok(await check(alice, login), 'hers');
    ok(await check(adam, key), "the team's");
    assert.deepEqual(await shown(alice), []);

    // The resets a ChatGPT plan has earned are spent, and seen, by the member whose account it is.
    const accountFingerprint = `cxa1_${createHash('md5').update(RUN).digest('hex')}`;
    machines.get(lab)!.declares = [...DECLARES, CODEX_RATE_LIMIT_RESET_CAPABILITY_V1, CODEX_RATE_LIMIT_RESET_CAPABILITY_V2];
    const leaseOwner = randomUUID();
    ok(await post(lab, 'heartbeat', { status: 'ONLINE', idleCapacity: 9, reposRoot: '/srv', engines: report(lab), leaseOwner, planUsage: { codex: { provider: 'codex', accounts: { [codex]: {
      provider: 'codex', primary: { utilization: 100, resetsAt: '2099-01-01T08:00:00Z', label: '5h limit', windowDurationMins: 300 },
      rateLimitReset: {
        protocolVersion: 1, support: 'SUPPORTED', accountFingerprint, rateLimitResetCredits: { availableCount: 2, credits: null }, fetchedAt: new Date().toISOString(), generation: leaseOwner, sequence: 1,
      },
    } } } } }), 'a beat with her plan');
    const resets = `/api/runners/${lab}/codex-rate-limit-reset`;
    const spend = (who: CensusAccount) => api(who, 'POST', resets, { clientRequestId: randomUUID(), accountFingerprint });
    const nothing = await spend(vera);
    assert.equal(nothing.status, 403, nothing.text);
    for (const who of [adam, blair]) assert.deepEqual([(await spend(who)).status, await db.codexRateLimitResetOperation.count({ where: { runnerId: lab } })], [409, 0]);
    const { operation } = ok(await spend(alice), 'hers').json;
    const read = async (who: CensusAccount) => {
      const [all, one] = [ok(await api(who, 'GET', resets), 'the resets').json, await api(who, 'GET', `${resets}/${operation.id}`)];
      return [all.active?.id ?? null, all.latest?.id ?? null, one.status];
    };
    assert.deepEqual(await read(alice), [operation.id, operation.id, 200]);
    for (const who of [adam, blair, vera]) assert.deepEqual(await read(who), [null, null, 404]);

    machines.get(lab)!.declares = DECLARES;
    await db.codexRateLimitResetOperation.deleteMany({ where: { runnerId: lab } });
    await db.session.updateMany({ where: { workspaceId: repo }, data: { turnState: null, deletedAt: new Date() } });
    ok(await api(alice, 'DELETE', `/api/runners/${lab}/accounts/codex/${codex}`), 'and it goes');
    assert.equal((await signsOut(lab))?.account, codex);
  });

  await t.test('(5) Grok, which keeps one login on a machine, is one member’s at a time', async () => {
    machines.get(lab)!.declares = OLDER;
    await beat(lab);
    await refused(start(alice, lab, { engine: 'grok' }), 400, 'Update this runner to sign in to Grok Build');
    machines.get(lab)!.declares = DECLARES;
    await beat(lab);
    assert.equal(await member(alice, lab, 'grok'), 'default');
    assert.deepEqual((await rows(lab)).filter(([engine]) => engine === 'grok'), [['grok', 'default', alice.userId]]);
    await refused(start(blair, lab, { engine: 'grok' }), 409, 'Grok Build keeps one login on a machine, and somebody is already signed in to it on this runner.', 'LOGIN_TAKEN');
    const authOf = async (who: CensusAccount) => (await view(who, lab)).engines.find(({ engine }) => engine === 'grok')?.auth;
    assert.deepEqual([await authOf(alice), await authOf(blair)], ['yes', 'no'], 'which to Blair is not signed in');
    const out = `/api/runners/${lab}/accounts/grok/default/sign-out`;
    await refused(api(adam, 'POST', out, {}), 403, NOT_THEIRS, 'LOGIN_NOT_YOURS');
    ok(await api(alice, 'POST', out, {}), 'her own');
    assert.deepEqual(await signsOut(lab).then((command) => [command?.engine, command?.account, command?.action]), ['grok', 'default', 'sign-out']);
    await beat(lab);
    assert.equal(await member(blair, lab, 'grok'), 'default', 'free again');
    assert.deepEqual((await rows(lab)).filter(([engine]) => engine === 'grok'), [['grok', 'default', blair.userId]]);
  });

  /** What the machine still owes, as the link's check for a full beat and a sleeping Cloud Machine's work both read it. */
  const owes = async (id: string) => {
    const [link, cloud] = [await readLinkReconcilePending(db as never, id), (await managedRunnerWork(db as never, id)).includes('RUNNER_OPERATION')];
    assert.equal(link, cloud);
    return link;
  };

  await t.test('(6) a member who leaves is signed out of the team’s runners, which stay the team’s', async () => {
    const [bench, old] = [await machine('bench'), await machine('old', OLDER)];
    await member(alice, bench, 'codex');
    await member(alice, old);
    await member(blair, bench);
    const [labs, benchs] = [await rows(lab), await rows(bench)];
    const [hers] = await accountsOf(alice, lab);
    for (const id of [lab, bench, old]) assert.equal(await owes(id), false);
    // One she is in the middle of when she goes.
    ok(await start(alice, bench, { engine: 'claude' }), 'one more');
    const { loginRequest: late } = await beat(bench);

    ok(await api(alice, 'POST', '/api/account/leave'), 'she leaves');
    const nobodys = (of: string[][]) => of.map(([engine, slot, userId]) => [engine, slot, userId === alice.userId ? null : userId]);
    assert.deepEqual([await rows(lab), await rows(bench)], [nobodys(labs as string[][]), nobodys(benchs as string[][])]);
    assert.deepEqual([await owes(lab), await owes(bench), await owes(old)], [true, true, false], 'each machine that can has it to do');
    assert.ok((await listed(adam, lab))?.includes('claude -'), 'there still, and nobody’s');
    await refused(api(alice, 'GET', `/api/runners/${lab}`), 404, 'account not found', 'ACCOUNT_NOT_FOUND');

    const command = await signsOut(lab);
    assert.deepEqual([command?.engine, command?.account, command?.action, command?.force], ['claude', hers, 'sign-out', true]);
    assert.equal(await signsOut(lab), undefined, 'once');
    assert.deepEqual([await owes(lab), (await rows(lab)).some(([, slot]) => slot === hers)], [false, false]);
    assert.ok(!(await listed(adam, lab))?.includes('claude -'));

    // The sign-in she had under way ends as nobody's, to be signed out like the rest.
    assert.ok(await says(bench, late!, { status: 'awaiting_code', url: LINK }));
    assert.deepEqual((await rows(bench)).find(([, slot]) => slot === slotFor(late!)), ['claude', slotFor(late!), null]);
    machines.get(bench)!.engines.claude.push({ id: slotFor(late!), auth: 'yes' });
    const both = [await signsOut(bench), await signsOut(bench)].map((each) => each?.engine).sort();
    assert.deepEqual(both, ['claude', 'codex']);
    assert.equal(await signsOut(bench), undefined);
    // And if she finishes it in her browser after that, once more.
    assert.ok(await says(bench, late!, { status: 'done' }));
    assert.deepEqual(await signsOut(bench).then((again) => [again?.engine, again?.account]), ['claude', slotFor(late!)]);
    assert.deepEqual([await signsOut(bench), await owes(bench)], [undefined, false]);
    assert.deepEqual((await rows(bench)).map(([engine, , userId]) => [engine, userId]), [['claude', blair.userId]], 'and Blair’s is as it was');

    // (7) A machine too old to sign out is not asked, and does it once it can.
    assert.equal(await signsOut(old), undefined);
    assert.equal((await rows(old)).length, 1, 'nobody’s, and nobody runs on it');
    machines.get(old)!.declares = DECLARES;
    assert.equal((await signsOut(old))?.action, 'sign-out');
    assert.deepEqual(await rows(old), []);

    const kept = await db.runner.findMany({ where: { id: { in: [lab, bench, old] } }, select: { ownerId: true } });
    assert.deepEqual(kept.map(({ ownerId }) => ownerId), [harbor, harbor, harbor]);
  });

  await t.test('(6) so is one who is removed, and one who closes their account', async () => {
    const bay = await machine('bay');
    const [caseys, blairs] = [await member(casey, bay), await member(blair, bay)];
    await member(casey, bay, 'codex');
    ok(await api(adam, 'DELETE', `/api/account/members/${casey.userId}`), 'removed');
    assert.deepEqual((await rows(bay)).filter(([, , userId]) => userId === null).map(([engine]) => engine).sort(), ['claude', 'codex']);

    // (7) One that will not go does not hold up the next, and is asked for again an hour later.
    const failed = await signsOut(bay, 'failed');
    assert.deepEqual([failed?.engine, failed?.account], ['claude', caseys]);
    assert.deepEqual([(await view(adam, bay)).accountRemove?.status, await signsOut(bay), await owes(bay)], [null, undefined, false]);
    const anHour = () => db.runner.update({ where: { id: bay }, data: { codexAccountRemoveAt: new Date(Date.now() - HOUR - 60_000) } });
    await anHour();
    assert.equal((await signsOut(bay))?.engine, 'codex');
    assert.deepEqual(await signsOut(bay).then((again) => [again?.engine, again?.account]), ['claude', caseys]);
    assert.deepEqual(await rows(bay), [['claude', blairs, blair.userId]]);

    // Somebody else's removal is not run over by it, nor it by theirs.
    ok(await api({ ...blair, accountId: undefined }, 'DELETE', '/api/users/me'), 'closed');
    assert.equal(await db.runnerLogin.count({ where: { userId: blair.userId } }), 0);
    assert.deepEqual(await rows(bay), [['claude', blairs, null]]);
    assert.equal((await signsOut(bay))?.account, blairs);
    assert.deepEqual([await rows(bay), await owes(bay)], [[], false]);
  });
});
