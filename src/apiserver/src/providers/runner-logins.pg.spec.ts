/**
 * Whose engine login a team's session runs on (docs/team-design.md §6.2), from end to end: the production apiserver
 * (`build/main.js`) on a PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/runner-logins.pg.spec.ts
 *
 * Members ask for sessions over HTTP, and each machine beats, claims, starts again and fetches its turns with its own
 * credential, as the daemon does. What it is held to:
 *
 *   (1) on a team's runner a session runs on a login of the one who asked for it; another member's waits with that reason
 *       and is never handed the login that is there, by any name it is asked for with;
 *   (2) it starts once they sign in, on their own;
 *   (3) a folder in the agent's environment lends nobody's login, whatever the session runs on, and a key there needs none;
 *   (4) what nobody asked for runs on nobody's login, and a session handed over runs on its requester's still;
 *   (5) an engine that is already running takes no further message once the login is gone;
 *   (6) a daemon that starts again is handed no login for a session but its requester's;
 *   (7) a SubAgent runs on the login of the one who asked for the session it is in, on another machine too;
 *   (8) of two machines, a session starts where its requester is signed in;
 *   (9) a member's own runner, open to the team, lends the machine and never the member's logins;
 *   and with each session the machine is told what of its own is not the requester's: its logins (`noMachineLogin`), what
 *       OpenCode is set up with on a member's own machine (`noMachineSetup`), both held to by the runner's
 *       no_machine_login_test.go and no_machine_login_engines_test.go, by an empty value over each, the credentials
 *       its environment may hold, and what Claude Code would find in a folder of the machine's (`apart`).
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { AgentProvider, toUuid } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { NO_MACHINE_LOGIN_V1 } from '../runners/added-runners.service';
import '../test-support/daemon-routes-over-http';
import { sessionLease } from '../test-support/dequeue-under-lease';
import { homeOf, signedIn, signedInReport, slotOf, teamKey } from '../test-support/runner-logins';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const DECLARES = ['create-workdir/v1', 'clone-workdir/v1', 'source-pin/v1', NO_MACHINE_LOGIN_V1];
const PROVIDERS = Object.values(AgentProvider).join(',');
const SONNET = 'claude-sonnet-5-5';

const NOT_SIGNED_IN = (engine: string) => `Not signed in to ${engine} on this runner. A session runs only on a login of the member who asked `
  + "for it, never on another member's. It starts once they sign in on the runner's page, or with one of the team's keys.";
const NOBODY_ASKED = 'Not signed in to Claude Code on this runner. A session runs only on a login of the member who asked for it, and nobody '
  + "asked for this one. It starts with one of the team's keys.";
const MEMBERS_OWN = 'Not signed in to Claude Code on this runner. A session runs only on a login of the member who asked for it, and this runner '
  + "is another member's own. It starts with one of the team's keys, or on another machine.";

test("a team's session runs on its requester's login and on nobody else's", { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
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
  const secret = `runner-logins-${randomUUID()}`;
  process.env.PROVIDER_SECRET_KEY = secret;
  server = await startApiserver(url, secret, {
    PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_MULTI_MACHINE_READS: 'true', ORBIT_MULTI_MACHINE_ATTACH: 'true',
  });
  const { api, ok, idOf, account, team } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });

  const olga = await account('olga', 'MEMBER');
  const alice = await account('alice', 'MEMBER');
  const blair = await account('blair', 'MEMBER');
  const harbor = await team('harbor', [[olga, 'OWNER'], [alice, 'MEMBER'], [blair, 'MEMBER']]);
  const inTeam = (who: CensusAccount): CensusAccount => ({ ...who, accountId: harbor });
  const KEY = await teamKey(db, harbor, `team-key-${RUN}`);

  const tokenOf = (id: string) => `orbit_runner_${id}_${RUN}`;
  async function machine(ownerId: string, name: string): Promise<string> {
    const id = randomUUID();
    await db.runner.create({ data: {
      id, ownerId, name, displayName: name, tokenHash: createHash('sha256').update(tokenOf(id)).digest('hex'), status: 'ONLINE', lastHeartbeatAt: new Date(),
      reposRoot: `/srv/${name}`, capabilities: DECLARES, capabilitiesReportedAt: new Date(), maxConcurrent: 20,
    } });
    return id;
  }
  const [lab, bench, laptop] = [await machine(harbor, 'lab'), await machine(harbor, 'bench'), await machine(alice.userId, 'laptop')];

  /** The engines each machine reports: Default signed in everywhere, by somebody at the machine, and the members' own beside it. */
  const reports: Record<string, Record<string, string[]>> = { [lab]: { claude: [], codex: [] }, [bench]: { claude: [] }, [laptop]: { claude: [] } };
  const beat = async (runner: string) => ok(await call(server!, 'POST', '/api/runner/heartbeat', tokenOf(runner), {
    status: 'ONLINE', idleCapacity: 9, reposRoot: `/srv/${runner === lab ? 'lab' : runner === bench ? 'bench' : 'laptop'}`,
    engines: [
      ...Object.entries(reports[runner]).map(([engine, people]) => signedInReport(engine, people, 'yes')),
      { engine: 'opencode', installed: true, auth: 'yes', version: '1.19.6' },
    ],
    modelCatalog: { claude: [{ value: SONNET, label: 'Sonnet 5.5' }] },
  }, { 'x-orbit-runner-capabilities': DECLARES.join(), 'x-orbit-supported-providers': PROVIDERS }), 'a heartbeat');
  async function signIn(who: CensusAccount, runner: string, engine = 'claude'): Promise<void> {
    await signedIn(db, runner, harbor, engine, [who.userId]);
    reports[runner][engine].push(who.userId);
    await beat(runner);
  }
  async function signOut(who: CensusAccount, runner: string, engine = 'claude'): Promise<void> {
    await db.runnerLogin.delete({ where: { runnerId_engine_slot: { runnerId: runner, engine, slot: slotOf(who.userId) } } });
    reports[runner][engine] = reports[runner][engine].filter((id) => id !== who.userId);
    await beat(runner);
  }
  for (const runner of [lab, bench, laptop]) await beat(runner);

  const repo = (await db.workspace.create({ data: {
    ownerId: harbor, runnerId: lab, name: 'repo', enabled: true, source: 'GITHUB', githubRepoId: 1n, repoUrl: 'https://github.com/octo/repo.git',
    workDir: '/srv/lab/repo', cloneState: 'READY',
  } })).id;
  const at = async (runner: string, position: number) => (await db.workspaceMachine.create({ data: {
    ownerId: harbor, workspaceId: repo, runnerId: runner, position, workDir: '/srv/repo', cloneState: 'READY',
    ...(runner === laptop && { personId: alice.userId }),
  } })).id;
  await at(lab, 0);

  const ask = async (who: CensusAccount, more: Record<string, unknown> = {}) =>
    idOf(await api(inTeam(who), 'POST', '/api/sessions', { prompt: 'Look at the failing build', workspaceId: repo, provider: 'claude', ...more }), 'a session');
  const row = (id: string) => db.session.findUniqueOrThrow({ where: { id } });
  interface Claimed { sessionId: string; noMachineLogin?: boolean; noMachineSetup?: boolean; agent: { env?: Record<string, string> } }
  /** What this machine is handed next, or null. */
  async function claim(runner: string): Promise<Claimed | null> {
    const reply = await call(server!, 'GET', '/api/runner/sessions/claim', tokenOf(runner), undefined, {
      'x-orbit-runner-capabilities': DECLARES.join(), 'x-orbit-supported-providers': PROVIDERS,
    });
    assert.ok(reply.status === 200 || reply.status === 204, reply.text);
    return reply.json?.sessionId ? { ...reply.json, sessionId: toUuid(reply.json.sessionId) } : null;
  }
  const rest = (id: string) => sql.query('UPDATE "session" SET "turn_state" = NULL WHERE "id" = $1::uuid', [id]);
  const drop = (...ids: string[]) => db.session.updateMany({ where: { id: { in: ids } }, data: { turnState: null, deletedAt: new Date() } });
  /** The folder of the login a session starts on: undefined for Default, whose the machine's own environment says. */
  const folder = ({ agent }: Claimed, name = 'CLAUDE_CONFIG_DIR') => agent.env?.[name];
  const holds = (value: unknown, who: CensusAccount) => JSON.stringify(value).includes(slotOf(who.userId));
  /** The credentials of the machine's own environment that a session is kept from: those it is handed an empty value over. */
  const kept = (env: Record<string, string> | undefined) => Object.keys(env ?? {}).filter((name) => env![name] === '').sort();
  const CLAUDE_CREDENTIALS = [
    'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_FEDERATION_RULE_ID', 'ANTHROPIC_PROFILE',
    'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_VERTEX',
  ];
  const allBut = (...names: string[]) => CLAUDE_CREDENTIALS.filter((other) => !names.includes(other));
  /** What keeps Claude Code off the rest: on a key, that its provider is given; on a login, that login's folder to look for an
   *  Anthropic profile in. */
  const apart = (env: Record<string, string> | undefined) => [env?.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST, env?.ANTHROPIC_CONFIG_DIR];
  /** It started, on `who`'s own login. */
  async function startsOn(runner: string, id: string, who: CensusAccount, engine = 'claude'): Promise<void> {
    const got = await claim(runner);
    assert.equal(got?.sessionId, id, (await row(id)).error ?? 'nothing was claimed');
    assert.equal(folder(got!, engine === 'codex' ? 'CODEX_HOME' : undefined), homeOf(engine, who.userId));
    assert.equal(got!.noMachineLogin, true, "and what the runner writes for it is not written on the machine's own login");
    assert.deepEqual(kept(got!.agent.env), engine === 'codex' ? ['CODEX_ACCESS_TOKEN'] : CLAUDE_CREDENTIALS, 'nor does one in its environment take over');
    assert.deepEqual(apart(got!.agent.env), [undefined, engine === 'codex' ? undefined : homeOf(engine, who.userId)], 'nor one in a folder of the machine');
    assert.equal((await row(id)).error, null);
  }
  /** It waits, and says `why`, however often the machine asks; and it is neither claimed nor written over and over. */
  async function waits(runner: string, id: string, why: string): Promise<void> {
    const { runClaimedAt: before } = await row(id);
    assert.equal(await claim(runner), null);
    const { turnState, error, runClaimedAt, updatedAt } = await row(id);
    assert.deepEqual([turnState, error, runClaimedAt], ['QUEUED', why, before]);
    for (let n = 0; n < 3; n += 1) assert.equal(await claim(runner), null);
    assert.deepEqual((await row(id)).updatedAt, updatedAt);
  }

  await t.test("(1) where only Alice is signed in, her session starts on her login and nobody else's starts", async () => {
    await signIn(alice, lab);
    await signIn(alice, lab, 'codex');
    const alices = await ask(alice);
    await startsOn(lab, alices, alice);
    const codex = await ask(alice, { provider: 'codex' });
    await startsOn(lab, codex, alice, 'codex');

    const blairs = await ask(blair);
    await waits(lab, blairs, NOT_SIGNED_IN('Claude Code'));
    assert.equal((await row(blairs)).claudeAccount, null, 'and is on no account');
    const olgas = await ask(olga);
    await waits(lab, olgas, NOT_SIGNED_IN('Claude Code'));
    const blairsCodex = await ask(blair, { provider: 'codex' });
    await waits(lab, blairsCodex, NOT_SIGNED_IN('Codex'));
    // Asked for on Alice's account by its id, as the one it can never be asked to run on, or on the machine's Default.
    const named = await ask(blair, { claudeAccount: slotOf(alice.userId) });
    const byDefault = await ask(blair, { claudeAccount: 'default' });
    for (const id of [named, byDefault]) await waits(lab, id, NOT_SIGNED_IN('Claude Code'));
    await drop(alices, codex, olgas, blairsCodex, named, byDefault);

    // Nobody at the machine signed OpenCode in from Orbit: on a team's runner it is the team's, as its terminal is.
    const open = await ask(blair, { provider: 'opencode' });
    const got = await claim(lab);
    assert.deepEqual([got?.sessionId, got?.noMachineSetup, kept(got?.agent.env)], [open, undefined, []]);
    await drop(open);
  });

  await t.test('(2) it starts once its requester signs in, on their own login', async () => {
    const waiting = await db.session.findFirstOrThrow({ where: { ownerId: harbor, requestedById: blair.userId, deletedAt: null, turnState: 'QUEUED' } });
    await signIn(blair, lab);
    await startsOn(lab, waiting.id, blair);
    await rest(waiting.id);
    // Asked for on Alice's account, it runs on Blair's.
    const named = await ask(blair, { claudeAccount: slotOf(alice.userId) });
    await startsOn(lab, named, blair);
    await drop(waiting.id, named);
  });

  await t.test("(3) a folder in the agent's environment lends nobody's login, and a key there needs none", async () => {
    const agentEnv = (env: Record<string, string> | null) => db.workspace.update({ where: { id: repo }, data: { env: env ?? {} } })
      .then(() => db.workspaceMachine.updateMany({ where: { workspaceId: repo }, data: { env: {} } }));
    await signOut(blair, lab);
    const alices = { CLAUDE_CONFIG_DIR: homeOf('claude', alice.userId), ANTHROPIC_CONFIG_DIR: homeOf('claude', alice.userId), CODEX_HOME: homeOf('codex', alice.userId) };
    await agentEnv({ ...alices, OPENAI_API_KEY: 'sk-bare' });
    const [claude, codex] = [await ask(blair), await ask(blair, { provider: 'codex' })];
    await waits(lab, claude, NOT_SIGNED_IN('Claude Code'));
    await waits(lab, codex, NOT_SIGNED_IN('Codex'));
    await signIn(blair, lab);
    await startsOn(lab, claude, blair);
    await agentEnv({ ...alices, ANTHROPIC_API_KEY: 'sk-ant-team', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '' });
    await signOut(blair, lab);
    await drop(claude, codex);

    const keyed = await ask(blair);
    const got = await claim(lab);
    assert.equal(got?.sessionId, keyed);
    assert.deepEqual([got!.agent.env?.ANTHROPIC_API_KEY, folder(got!), holds(got, alice)], ['sk-ant-team', undefined, false]);
    assert.deepEqual(kept(got!.agent.env), allBut('ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK'));
    assert.deepEqual([...apart(got!.agent.env), got!.agent.env?.DISABLE_TELEMETRY], ['1', undefined, '1'], "on a cloud's models it still reports nothing");
    await agentEnv(alices);
    const onTeamKey = await ask(blair, { provider: KEY });
    const other = await claim(lab);
    assert.equal(other?.sessionId, onTeamKey, "one of the team's keys");
    assert.deepEqual([folder(other!), holds(other, alice), other!.noMachineLogin], [undefined, false, true]);
    assert.deepEqual(kept(other!.agent.env), allBut('ANTHROPIC_AUTH_TOKEN'));
    assert.deepEqual([...apart(other!.agent.env), other!.agent.env?.DISABLE_TELEMETRY], ['1', undefined, undefined]);
    await agentEnv(null);
    await drop(keyed, onTeamKey);
  });

  await t.test("(4) what nobody asked for runs on nobody's login, and one handed over runs on its requester's still", async () => {
    const nobodys = await ask(alice);
    await db.session.update({ where: { id: nobodys }, data: { requestedById: null } });
    await waits(lab, nobodys, NOBODY_ASKED);
    await drop(nobodys);
    const handed = await ask(alice);
    await db.session.update({ where: { id: handed }, data: { responsibleId: blair.userId } });
    await startsOn(lab, handed, alice);
    await drop(handed);
  });

  /** A session with its engine running, at rest between two turns, and its runner's lease on it. */
  async function warm(who: CensusAccount): Promise<string> {
    const id = await ask(who);
    await startsOn(lab, id, who);
    await db.conversationTurn.updateMany({ where: { sessionId: id }, data: { status: 'ANSWERED', answeredAt: new Date() } });
    await db.session.update({ where: { id }, data: { runtimeSessionId: randomUUID(), numTurns: 1 } });
    return id;
  }
  const fetchTurn = async (id: string) => {
    const lease = await sessionLease(db as never, id);
    return call(server!, 'GET', `/api/runner/sessions/${id}/inbox?leaseGeneration=${lease}`, tokenOf(lab));
  };
  const say = async (who: CensusAccount, id: string, content: string) =>
    ok(await api(inTeam(who), 'POST', `/api/sessions/${id}/turns`, { content, clientTurnId: randomUUID() }), 'a message');

  await t.test('(5) an engine that is already running takes no further message once the login is gone', async () => {
    await signIn(blair, lab);
    const [alices, blairs] = [await warm(alice), await warm(blair)];
    await say(alice, alices, 'And now?');
    assert.equal((await fetchTurn(alices)).json.content, 'And now?');
    await say(blair, blairs, 'And now?');
    await signOut(blair, lab);
    const refused = await fetchTurn(blairs);
    assert.equal(refused.status, 409, refused.text);
    assert.equal(await db.conversationTurn.count({ where: { sessionId: blairs, status: 'PENDING' } }), 1, 'the message is kept');
    await waits(lab, blairs, NOT_SIGNED_IN('Claude Code'));
    await signIn(blair, lab);
    await startsOn(lab, blairs, blair);
    assert.equal((await fetchTurn(blairs)).json.content, 'And now?', 'and is delivered once they are signed in again');
    await drop(alices, blairs);
    await signOut(blair, lab);
  });

  /** What a machine that starts again is handed for the sessions it has. */
  async function told(runner: string): Promise<Record<string, Claimed>> {
    const { sessions } = ok(await call(server!, 'GET', '/api/runner/sessions/reclaim', tokenOf(runner), undefined, {
      'x-orbit-runner-capabilities': DECLARES.join(), 'x-orbit-supported-providers': PROVIDERS,
    }), 'its sessions').json as { sessions: Claimed[] };
    return Object.fromEntries(sessions.map((session) => [toUuid(session.sessionId), session]));
  }

  await t.test("(6) a daemon that starts again is handed no login for a session but its requester's", async () => {
    await signIn(blair, lab);
    const [alices, blairs] = [await warm(alice), await warm(blair)];
    const both = await told(lab);
    assert.deepEqual([folder(both[alices]), folder(both[blairs])], [homeOf('claude', alice.userId), homeOf('claude', blair.userId)]);
    for (const { noMachineLogin, noMachineSetup, agent } of [both[alices], both[blairs]]) {
      assert.deepEqual([noMachineLogin, noMachineSetup, kept(agent.env), apart(agent.env)], [true, undefined, CLAUDE_CREDENTIALS, [undefined, agent.env?.CLAUDE_CONFIG_DIR]]);
    }
    await signOut(blair, lab);
    const after = await told(lab);
    assert.equal(folder(after[alices]), homeOf('claude', alice.userId));
    assert.equal(after[blairs]?.agent, undefined);
    assert.ok(!holds(after[blairs] ?? {}, alice));
    await drop(alices, blairs);
  });

  const delegate = async (sessionId: string, more: Record<string, unknown> = { provider: 'claude', model: SONNET }) => call(server!, 'POST', `/api/runner/sessions/${sessionId}/subagents`, tokenOf(lab), {
    toolUseId: `toolu_${randomUUID()}`, type: 'general', definitionSource: 'builtin', prompt: 'x', ...more,
  }, { 'x-orbit-session-id': sessionId, 'x-orbit-caller-session': sessionId });

  await t.test('(7) a SubAgent runs on the login of the one who asked for the session it is in', async () => {
    const [alices, blairs] = [await ask(alice, { provider: KEY }), await ask(blair, { provider: KEY })];
    for (const id of [await claim(lab), await claim(lab)].map((got) => got?.sessionId)) assert.ok(id === alices || id === blairs);
    const run = await delegate(alices);
    assert.ok(run.status < 300, run.text);
    assert.equal(run.json.exec.env?.CLAUDE_CONFIG_DIR, homeOf('claude', alice.userId), run.text.slice(0, 600));
    assert.deepEqual([kept(run.json.exec.env), apart(run.json.exec.env)], [CLAUDE_CREDENTIALS, [undefined, homeOf('claude', alice.userId)]]);
    const refused = await delegate(blairs);
    t.diagnostic(`Blair's SubAgent on Claude's own sign-in: ${refused.status} ${refused.json?.message}`);
    assert.equal(refused.status, 409, refused.text);
    assert.match(refused.json?.message, /whoever asked for this work is not signed in to claude on the parent's runner/);
    assert.ok(!refused.text.includes(slotOf(alice.userId)), refused.text);
    await drop(alices, blairs);
  });

  await t.test('(8) of two machines, a session starts where its requester is signed in', async () => {
    await at(bench, 1);
    await signIn(blair, bench);
    const placed = async (who: CensusAccount) => {
      const id = await ask(who);
      const { assignedRunnerId } = await row(id);
      await drop(id);
      return assignedRunnerId === lab ? 'lab' : assignedRunnerId === bench ? 'bench' : assignedRunnerId;
    };
    assert.deepEqual([await placed(alice), await placed(blair), await placed(olga)], ['lab', 'bench', 'lab'], 'and at the first where they are nowhere');
    await db.workspaceMachine.deleteMany({ where: { workspaceId: repo, runnerId: bench } });
  });

  await t.test("(9) a member's own runner, open to the team, lends the machine and never the member's logins", async () => {
    ok(await api(alice, 'PUT', `/api/runners/${laptop}/teams/${harbor}`, { opened: true }), 'the card');
    const machineId = await at(laptop, 1);
    const alices = await ask(alice, { machineId });
    const got = await claim(laptop);
    assert.deepEqual([got?.sessionId, folder(got!), got?.noMachineLogin, got?.noMachineSetup, kept(got?.agent.env), apart(got?.agent.env)],
      [alices, undefined, undefined, undefined, [], [undefined, undefined]], "its person's own starts on their Default, and on whatever the machine has");
    const blairs = await ask(blair, { machineId });
    await waits(laptop, blairs, MEMBERS_OWN);
    // Nor what they set up on the machine itself.
    const open = await ask(blair, { machineId, provider: 'opencode' });
    await waits(laptop, open, MEMBERS_OWN.replace('Claude Code', 'OpenCode'));
    const onKey = await ask(blair, { machineId, provider: KEY });
    const keyed = await claim(laptop);
    assert.deepEqual([keyed?.sessionId, keyed?.noMachineLogin, keyed?.noMachineSetup, apart(keyed?.agent.env)], [onKey, true, true, ['1', undefined]]);
    const onFree = await ask(blair, { machineId, provider: 'opencode', model: 'opencode/deepseek-v4-flash-free' });
    const free = await claim(laptop);
    assert.deepEqual([free?.sessionId, free?.noMachineSetup, kept(free?.agent.env)], [onFree, true, ['OPENCODE_API_KEY']]);
    const again = await told(laptop);
    assert.deepEqual([alices, onKey, onFree].map((id) => [again[id].noMachineLogin, again[id].noMachineSetup]),
      [[undefined, undefined], [true, true], [true, true]], 'and so it is once its daemon starts again');
    await drop(alices, blairs, open, onKey, onFree);

    // A SubAgent handed to that machine from a session on another is told the same.
    await db.workspace.create({ data: {
      ownerId: harbor, runnerId: laptop, name: 'on-the-laptop', enabled: true, source: 'GITHUB', githubRepoId: 1n, repoUrl: 'https://github.com/octo/repo.git',
      workDir: '/srv/laptop/repo', cloneState: 'READY',
    } });
    const parent = await ask(blair, { provider: KEY });
    assert.equal((await claim(lab))?.sessionId, parent);
    const run = await delegate(parent, { workspace: 'on-the-laptop', provider: KEY, model: 'deepseek-chat', readonly: true });
    assert.ok(run.status < 300, run.text);
    const handed = ok(await call(server!, 'POST', `/api/runner/subagent-runs/${run.json.runId}/claim`, tokenOf(laptop), {}), 'the run').json;
    assert.deepEqual([handed.noMachineLogin, handed.noMachineSetup, kept(handed.exec.env), apart(handed.exec.env)],
      [true, true, allBut('ANTHROPIC_AUTH_TOKEN'), ['1', undefined]]);
    await drop(parent);
  });
});
