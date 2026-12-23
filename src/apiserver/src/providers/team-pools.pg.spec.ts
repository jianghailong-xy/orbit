/**
 * A team's providers, secrets and pools (docs/team-design.md §6.2, §6.3), over HTTP to the production apiserver and
 * through the production claim and gateways, on real PostgreSQL:
 *
 *  (1) An ADMIN adds a provider and types a secret; a MEMBER cannot. No route shows either back, to anybody.
 *  (2) A member's session runs on the team's provider, on a key gateway token that names the member.
 *  (3) A shared pool in a personal account works as it always has, and no team reaches it.
 *  (4) Its maker, an ADMIN of the team, moves it in after reading what that changes, and only as it was read. Its people
 *      are then the team's members: who else was in it is out with their keys, and no ChatGPT sign-in came along.
 *  (5) They stay the members, whoever joins, changes role or leaves, and nobody edits them on the pool.
 *  (6) A member's team session runs on the pool as that member; their personal ones do not. When they leave, what they
 *      were in charge of goes on as the person it was handed to.
 *  (7) A member who closes their account takes their own key, sign-in and tokens out of the team's pool then. What they
 *      spent on another's key is the team's record, and stays when they are erased; in a personal account's pool it goes.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/team-pools.pg.spec.ts
 *
 * Not destructive: every row belongs to a user or a team this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { ACCOUNT_IS_PERSONAL } from '../accounts/accounts.service';
import { POOL_MOVE_CHANGED } from '../accounts/pool-move';
import { DisabledAccounts } from '../auth/disabled-accounts';
import { startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { PROVIDER_UNAVAILABLE_ERROR } from '../runner-api/runner-provider-support';
import { FilesService } from '../files/files.service';
import { AccountClosure } from '../users/account-closure';
import { AccountPurge } from '../users/account-purge';
import { AnthropicGatewayService } from './anthropic-gateway.service';
import { ANTHROPIC_GATEWAY_FLAG } from './key-gateway';
import { ProviderPlanUsageService } from './plan-usage.service';
import { PoolGatewayService } from './pool-gateway.service';
import { PoolUsageLedger } from './pool-usage-ledger';
import { encryptSecret } from './provider-crypto';
import { TEAM_KEY_WRITE_ONLY } from './providers.service';
import { sharedPoolKeyCandidates } from './shared-pool';
import { TEAM_POOL_PEOPLE } from './shared-pools.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const hex = () => randomUUID().replace(/-/g, '');

test("a team's providers, secrets and pools", { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  const filesDir = mkdtempSync(path.join(tmpdir(), 'team-pools-files-'));
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = `team-pools-${RUN}`;
  process.env[ANTHROPIC_GATEWAY_FLAG] = 'true';
  const jwtSecret = `team-pools-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, {
    PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_DRIVE_DIR: filesDir,
    [ANTHROPIC_GATEWAY_FLAG]: 'true',
  });
  const { api, ok, idOf, account, team } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }) });

  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as RealtimeService;
  const queue = new QueueService(prisma, realtime, new ProviderPlanUsageService(realtime));
  const disabled = new DisabledAccounts(prisma);
  const ledger = new PoolUsageLedger(prisma);
  const poolGateway = new PoolGatewayService(prisma, {} as never, ledger, 'http://127.0.0.1:9/v1', disabled);
  const keyGateway = new AnthropicGatewayService(prisma, disabled);

  const [owner, admin, member, viewer, outsider, late] = [
    await account('owner', 'MEMBER'), await account('admin', 'MEMBER'), await account('member', 'MEMBER'),
    await account('viewer', 'MEMBER'), await account('outsider', 'MEMBER'), await account('late', 'MEMBER'),
  ];
  const teamId = await team('pools', [[owner, 'OWNER'], [admin, 'ADMIN'], [member, 'MEMBER'], [viewer, 'VIEWER']]);
  const inTeam = (who: CensusAccount): CensusAccount => ({ ...who, accountId: teamId });
  const send = (who: CensusAccount, method: string, at: string, body?: unknown): Promise<Reply> => api(who, method, `/api${at}`, body);
  const refused = async (reply: Promise<Reply>, status: number, code?: string) => {
    const { status: got, json, text } = await reply;
    assert.equal(got, status, text);
    if (code) assert.equal(json.code, code, text);
  };

  /** Somewhere for `ownerId`'s sessions to run. */
  const place = async (ownerId: string) => {
    const [runnerId, workspaceId] = [randomUUID(), randomUUID()];
    await db.runner.create({ data: {
      id: runnerId, ownerId, name: `runner ${runnerId}`, tokenHash: `x-${runnerId}`, status: 'ONLINE', maxConcurrent: 9, lastHeartbeatAt: new Date(),
    } });
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'an agent', enabled: true, workDir: '/tmp' } });
    return { ownerId, runnerId, workspaceId };
  };
  /** What the runner is handed for a session of `who`'s there, or null when it is handed none; and the session parked again. */
  const run = async (at: Awaited<ReturnType<typeof place>>, who: CensusAccount, provider: string, engine: string) => {
    const { id } = await db.session.create({ data: {
      title: 'a session', prompt: 'hello', turnState: 'QUEUED', ownerId: at.ownerId, creatorId: who.userId, requestedById: who.userId,
      workspaceId: at.workspaceId, assignedRunnerId: at.runnerId, provider, providerBuiltin: false, engine, permissionMode: 'default', usesRuntimeDefaultModel: true,
    } });
    const claimed = await queue.claimSessionForRunner({ id: at.runnerId });
    const { error } = await db.session.update({ where: { id }, data: { turnState: null }, select: { error: true } });
    return { id, env: claimed?.agent.env ?? null, error };
  };
  const teamPlace = await place(teamId);

  // ── providers and secrets ────────────────────────────────────────────────────────────────────

  const providerKey = `sk-${hex()}`;
  const secretValue = `secret-${hex()}`;
  const newProvider = { label: 'Team OpenAI', runtime: 'codex', presetSlug: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: providerKey };
  const provider = { id: '', slug: '' };
  let secretId = '';

  await t.test('a MEMBER cannot add a provider or type a secret, and an ADMIN can', async () => {
    for (const who of [member, viewer]) {
      await refused(send(inTeam(who), 'POST', '/providers/mine', newProvider), 403, TEAM_ROLE_REQUIRED);
      await refused(send(inTeam(who), 'POST', '/account-secrets', { label: 'A key', value: secretValue }), 403, TEAM_ROLE_REQUIRED);
    }
    assert.equal(await db.modelProvider.count({ where: { ownerId: teamId } }) + await db.accountSecret.count({ where: { ownerId: teamId } }), 0);
    const made = ok(await send(inTeam(admin), 'POST', '/providers/mine', newProvider), 'a provider');
    Object.assign(provider, { id: idOf(made, 'a provider'), slug: made.json.slug });
    secretId = idOf(await send(inTeam(admin), 'POST', '/account-secrets', { label: 'A key', value: secretValue }), 'a secret');
    for (const who of [member, viewer]) {
      await refused(send(inTeam(who), 'PATCH', `/providers/mine/${provider.id}`, { apiKey: 'sk-another-key-0123456789' }), 403, TEAM_ROLE_REQUIRED);
      await refused(send(inTeam(who), 'PUT', `/account-secrets/${secretId}`, { value: 'another' }), 403, TEAM_ROLE_REQUIRED);
      await refused(send(inTeam(who), 'DELETE', `/account-secrets/${secretId}`), 403, TEAM_ROLE_REQUIRED);
    }
    assert.deepEqual(await db.modelProvider.findMany({ where: { ownerId: teamId }, select: { id: true } }), [{ id: provider.id }]);
    assert.deepEqual(await db.accountSecret.findMany({ where: { ownerId: teamId }, select: { id: true } }), [{ id: secretId }]);
  });

  await t.test("nobody reads a team's key or secret back, and a person still reads their own", async () => {
    for (const who of [owner, admin]) await refused(send(inTeam(who), 'GET', `/providers/mine/${provider.id}/key`), 403, TEAM_KEY_WRITE_ONLY);
    for (const who of [member, viewer]) await refused(send(inTeam(who), 'GET', `/providers/mine/${provider.id}/key`), 403, TEAM_ROLE_REQUIRED);
    for (const who of [owner, admin, member, viewer]) {
      for (const at of ['/providers', '/providers/mine', `/providers/mine/${provider.id}/usage`, '/account-secrets', '/account-secrets/grants?removed=30d']) {
        const { status, text } = await send(inTeam(who), 'GET', at);
        assert.equal(status, 200, `${at}: ${text}`);
        assert.ok(!text.includes(providerKey) && !text.includes(secretValue), `${at} shows it`);
      }
    }
    const renamed = ok(await send(inTeam(admin), 'PATCH', `/providers/mine/${provider.id}`, { label: 'Team key' }), 'a rename');
    assert.ok(!renamed.text.includes(providerKey));
    const own = idOf(await send(admin, 'POST', '/providers/mine', { ...newProvider, label: 'Mine', apiKey: `sk-${hex()}` }), 'a personal provider');
    assert.match(ok(await send(admin, 'GET', `/providers/mine/${own}/key`), 'their own key').json.apiKey, /^sk-/);
  });

  await t.test("a member's session runs on the team's provider, and spends as that member", async () => {
    const onCodex = await run(teamPlace, member, provider.slug, 'codex');
    assert.equal(onCodex.error, null);
    assert.ok(JSON.stringify(onCodex.env).includes(providerKey), 'the runner is handed the key, for the session it redacts it from');
    const onClaude = await run(teamPlace, member, provider.slug, 'claude');
    const token = Object.values(onClaude.env ?? {}).find((value) => String(value).startsWith('orbit-gwk-'));
    assert.ok(token, 'Claude Code is handed a gateway token');
    assert.ok(!JSON.stringify(onClaude.env).includes(providerKey));
    const caller = await keyGateway.caller(token);
    assert.ok(caller && typeof caller === 'object');
    assert.deepEqual([caller.userId, caller.sessionId, caller.key.id], [member.userId, onClaude.id, provider.id]);
    // Nothing of the team's is anybody's in their own account.
    const personal = await run(await place(member.userId), member, provider.slug, 'codex');
    assert.deepEqual([personal.env, personal.error], [null, PROVIDER_UNAVAILABLE_ERROR]);
  });

  // ── a shared pool, and its move ──────────────────────────────────────────────────────────────

  const poolKeys = { admin: `sk-proj-${hex()}`, member: `sk-proj-${hex()}`, outsider: `sk-proj-${hex()}` };
  const newPool = async (who: CensusAccount, label: string) => {
    const { json } = ok(await send(who, 'POST', '/providers/shared-pools', { label }), label);
    return { id: idOf({ status: 201, json, text: '', headers: {} }, label), slug: json.slug as string };
  };
  const pool = await newPool(admin, 'Shared Codex');
  const kept = await newPool(admin, 'Kept personal');
  for (const { id } of [pool, kept]) {
    for (const who of [member, outsider]) ok(await send(admin, 'POST', `/providers/shared-pools/${id}/people`, { email: who.email }), 'a person');
  }
  for (const [name, who] of [['admin', admin], ['member', member], ['outsider', outsider]] as const) {
    ok(await send(who, 'POST', `/providers/shared-pools/${pool.id}/keys`, { label: `${name}'s`, apiKey: poolKeys[name] }), 'a key');
  }
  await db.poolCodexLogin.create({ data: {
    poolId: pool.id, userId: member.userId, accountId: `acct-${RUN}`, email: member.email, plan: 'plus', state: 'SIGNED_OUT',
    accessTokenEnc: encryptSecret('access'), refreshTokenEnc: encryptSecret('refresh'), expiresAt: new Date(Date.now() + 3_600_000),
  } });
  const peopleOf = async (poolId: string) =>
    Object.fromEntries((await db.providerPoolPerson.findMany({ where: { poolId } })).map((person) => [person.userId, person.role]));
  /** The people a team's pool is to have: its members as they are now, an ADMIN or OWNER as an ADMIN. */
  const membersNow = async () =>
    Object.fromEntries((await db.accountMember.findMany({ where: { accountId: teamId, removedAt: null } }))
      .map(({ userId, role }) => [userId, role === 'OWNER' || role === 'ADMIN' ? 'ADMIN' : 'MEMBER']));
  const keptPeople = { [admin.userId]: 'ADMIN', [member.userId]: 'MEMBER', [outsider.userId]: 'MEMBER' };
  const listed = async (who: CensusAccount): Promise<string[]> =>
    ok(await send(who, 'GET', '/providers/shared-pools'), 'the pools').json.map((one: { slug: string }) => one.slug);
  const [memberPlace, outsiderPlace] = [await place(member.userId), await place(outsider.userId)];

  await t.test('a shared pool in a personal account works as before, and only there', async () => {
    assert.deepEqual(await peopleOf(pool.id), keptPeople);
    for (const who of [admin, member, outsider]) assert.deepEqual(await listed(who), [pool.slug, kept.slug]);
    for (const [at, who] of [[memberPlace, member], [outsiderPlace, outsider]] as const) {
      const { id, env, error } = await run(at, who, pool.slug, 'codex');
      assert.equal(error, null);
      const caller = await poolGateway.caller(env?.OPENAI_API_KEY);
      assert.ok(caller && typeof caller === 'object');
      assert.deepEqual([caller.userId, caller.sessionId], [who.userId, id]);
    }
    for (const who of [owner, admin, member]) {
      assert.deepEqual(await listed(inTeam(who)), []);
      await refused(send(inTeam(who), 'GET', `/providers/shared-pools/${pool.id}`), 404);
    }
    const { env, error } = await run(teamPlace, member, pool.slug, 'codex');
    assert.deepEqual([env, error], [null, PROVIDER_UNAVAILABLE_ERROR]);
  });

  const moveIn = `/account/pools/${pool.id}/move-in`;
  await t.test('its maker, an admin of the team, moves it in behind a card, and only as the card was read', async () => {
    await refused(send(inTeam(member), 'GET', moveIn), 403, TEAM_ROLE_REQUIRED);
    await refused(send(inTeam(member), 'POST', moveIn, { confirm: 'x' }), 403, TEAM_ROLE_REQUIRED);
    await refused(send(inTeam(owner), 'GET', moveIn), 404);
    await refused(send(inTeam(owner), 'POST', moveIn, { confirm: 'x' }), 404);
    await refused(send(admin, 'POST', moveIn, { confirm: 'x' }), 409, ACCOUNT_IS_PERSONAL);
    const read = async () => ok(await send(inTeam(admin), 'GET', moveIn), 'the card').json as { title: string; lines: string[]; confirm: string };
    const card = await read();
    const said = card.lines.join('\n');
    assert.match(said, /become the 4 members of Team pools/);
    assert.match(said, /Tenant outsider is not in Team pools and will lose the pool, and 1 key they put in will be removed/);
    assert.match(said, /2 keys already in it will run the work of everyone/);
    assert.match(said, /1 ChatGPT account will be signed out/);
    await refused(send(inTeam(admin), 'POST', moveIn, { confirm: 'x' }), 409, POOL_MOVE_CHANGED);
    // Somebody joined since it was read: they would be given the pool, and nobody confirmed that.
    await db.accountMember.create({ data: { accountId: teamId, userId: late.userId, role: 'MEMBER' } });
    await refused(send(inTeam(admin), 'POST', moveIn, { confirm: card.confirm }), 409, POOL_MOVE_CHANGED);
    assert.deepEqual(await peopleOf(pool.id), keptPeople);
    ok(await send(inTeam(admin), 'POST', moveIn, { confirm: (await read()).confirm }), 'the move');
    await refused(send(inTeam(admin), 'POST', moveIn, { confirm: (await read().catch(() => card)).confirm }), 404);
  });

  await t.test("a migrated pool's people are the team's members, and nothing of anybody else's is in it", async () => {
    assert.deepEqual(await peopleOf(pool.id), await membersNow());
    assert.equal(Object.keys(await membersNow()).length, 5);
    assert.deepEqual((await db.poolApiKey.findMany({ where: { poolId: pool.id }, orderBy: { label: 'asc' }, select: { contributorId: true } })).map((key) => key.contributorId),
      [admin.userId, member.userId]);
    assert.equal(await db.poolCodexLogin.count({ where: { poolId: pool.id } }), 0);
    assert.equal(await db.poolGatewayToken.count({ where: { poolId: pool.id } }), 0);
    for (const who of [owner, admin, member, viewer, late]) {
      assert.deepEqual(await listed(inTeam(who)), [pool.slug]);
      const { text, json } = ok(await send(inTeam(who), 'GET', `/providers/shared-pools/${pool.id}`), 'the pool');
      assert.equal(json.team, true);
      for (const key of Object.values(poolKeys)) assert.ok(!text.includes(key));
    }
    for (const who of [admin, member, outsider]) {
      assert.deepEqual(await listed(who), [kept.slug]);
      await refused(send(who, 'GET', `/providers/shared-pools/${pool.id}`), 404);
    }
  });

  await t.test("nobody edits its people on the pool: they follow the team's", async () => {
    const people = `/providers/shared-pools/${pool.id}/people`;
    await refused(send(inTeam(admin), 'POST', people, { email: outsider.email }), 409, TEAM_POOL_PEOPLE);
    await refused(send(inTeam(admin), 'PATCH', `${people}/${member.userId}`, { role: 'ADMIN' }), 409, TEAM_POOL_PEOPLE);
    await refused(send(inTeam(admin), 'DELETE', `${people}/${member.userId}`), 409, TEAM_POOL_PEOPLE);
    await refused(send(inTeam(member), 'POST', `/providers/shared-pools/${pool.id}/leave`), 409, TEAM_POOL_PEOPLE);
    await refused(send(inTeam(member), 'DELETE', `/providers/shared-pools/${pool.id}`), 403, TEAM_ROLE_REQUIRED);
    await refused(send(inTeam(viewer), 'POST', `/providers/shared-pools/${pool.id}/keys`, { label: 'x', apiKey: `sk-proj-${hex()}` }), 403, TEAM_ROLE_REQUIRED);
    for (const role of ['ADMIN', 'VIEWER', 'MEMBER']) {
      ok(await send(inTeam(owner), 'PATCH', `/account/members/${late.userId}`, { role }), `late is ${role}`);
      assert.deepEqual(await peopleOf(pool.id), await membersNow());
      assert.equal((await peopleOf(pool.id))[late.userId], role === 'ADMIN' ? 'ADMIN' : 'MEMBER');
    }
    // One made in the team has them from the start, by either door.
    const made = [
      idOf(await send(inTeam(admin), 'POST', '/providers/shared-pools', { label: 'Made here' }), 'a pool'),
      idOf(await send(inTeam(admin), 'POST', '/providers/pools', { label: 'Made here too', engine: 'codex' }), 'a pool'),
    ];
    for (const id of made) {
      assert.deepEqual(await peopleOf(id), await membersNow());
      ok(await send(inTeam(admin), 'DELETE', `/providers/shared-pools/${id}`), 'its deletion');
    }
    await refused(send(inTeam(member), 'POST', '/providers/shared-pools', { label: 'x' }), 403, TEAM_ROLE_REQUIRED);
  });

  await t.test("a member's session in the team runs on it as that member, until they leave; a personal one does not", async () => {
    const personal = await run(memberPlace, member, pool.slug, 'codex');
    assert.deepEqual([personal.env, personal.error], [null, PROVIDER_UNAVAILABLE_ERROR]);
    const { id, env, error } = await run(teamPlace, member, pool.slug, 'codex');
    assert.equal(error, null);
    const token = env?.OPENAI_API_KEY;
    const caller = await poolGateway.caller(token);
    assert.ok(caller && typeof caller === 'object');
    assert.deepEqual([caller.userId, caller.sessionId, caller.poolId], [member.userId, id, pool.id]);
    // Their own key first, as in any shared pool.
    const own = await db.poolApiKey.findFirstOrThrow({ where: { poolId: pool.id, contributorId: member.userId } });
    assert.equal(caller.keyId, own.id);
    ledger.record({ poolId: pool.id, keyId: own.id, userId: caller.userId, inputTokens: 10, outputTokens: 5, costMicros: 7, at: new Date() });
    await ledger.flush();
    const { json: view } = ok(await send(inTeam(admin), 'GET', `/providers/shared-pools/${pool.id}`), 'the pool');
    const spent = view.people.map((person: { name: string; usage: { inputTokens: number } }) => [person.name, person.usage.inputTokens]);
    assert.deepEqual(spent.filter(([, tokens]: [string, number]) => tokens > 0), [['Tenant member', 10]]);

    ok(await send(inTeam(owner), 'DELETE', `/account/members/${member.userId}`), 'the removal');
    assert.deepEqual(await peopleOf(pool.id), await membersNow());
    assert.equal((await peopleOf(pool.id))[member.userId], undefined);
    assert.equal(await db.poolApiKey.count({ where: { poolId: pool.id, contributorId: member.userId } }), 0);
    const { responsibleId } = await db.session.findUniqueOrThrow({ where: { id }, select: { responsibleId: true } });
    const after = await poolGateway.caller(token);
    assert.ok(after && typeof after === 'object', 'an engine still running is not cut off');
    assert.equal(after.userId, responsibleId);
    assert.notEqual(after.userId, member.userId);
    // And the pool nobody moved is as it was.
    assert.deepEqual(await peopleOf(kept.id), keptPeople);
  });

  await t.test('a member who closes their account leaves the team its record of what they spent, and nothing of theirs', async () => {
    ok(await send(admin, 'POST', `/providers/shared-pools/${kept.id}/keys`, { label: "admin's", apiKey: `sk-proj-${hex()}` }), 'a key');
    ok(await send(inTeam(late), 'POST', `/providers/shared-pools/${pool.id}/keys`, { label: "late's", apiKey: `sk-proj-${hex()}` }), 'a key');
    const keyOf = async (poolId: string, who: CensusAccount) => (await db.poolApiKey.findFirstOrThrow({ where: { poolId, contributorId: who.userId } })).id;
    const [teamKey, keptKey, own] = [await keyOf(pool.id, admin), await keyOf(kept.id, admin), await keyOf(pool.id, late)];
    await db.poolCodexLogin.create({ data: {
      poolId: pool.id, userId: late.userId, accountId: `acct-late-${RUN}`, email: late.email, plan: 'plus', state: 'ACTIVE',
      accessTokenEnc: encryptSecret('access'), refreshTokenEnc: encryptSecret('refresh'), expiresAt: new Date(Date.now() + 3_600_000),
    } });
    const { env } = await run(teamPlace, late, pool.slug, 'codex');
    assert.ok(await poolGateway.caller(env?.OPENAI_API_KEY));
    for (const [poolId, keyId, costMicros] of [[pool.id, teamKey, 11], [pool.id, own, 13], [kept.id, keptKey, 17]] as const) {
      ledger.record({ poolId, keyId, userId: late.userId, inputTokens: 1, outputTokens: 1, costMicros, at: new Date() });
    }
    await ledger.flush();
    const spent = async () => (await db.poolUsage.findMany({ where: { userId: late.userId }, orderBy: { costMicros: 'asc' } }))
      .map((row) => [row.poolId, row.keyId, Number(row.costMicros)]);
    const othersOnTeamKey = async () => (await sharedPoolKeyCandidates(prisma, pool.id, new Date())).find(({ id }) => id === teamKey)?.othersCostMicros;
    assert.equal((await spent()).length, 3);
    assert.equal(await othersOnTeamKey(), 11);

    await new AccountClosure(prisma).close(late.userId);
    assert.deepEqual(await peopleOf(pool.id), await membersNow());
    const theirs = { userId: late.userId, poolId: pool.id };
    assert.deepEqual([
      await db.providerPoolPerson.count({ where: theirs }), await db.poolCodexLogin.count({ where: theirs }), await db.poolGatewayToken.count({ where: theirs }),
      await db.keyGatewayToken.count({ where: { userId: late.userId } }), await db.poolApiKey.count({ where: { id: own } }),
    ], [0, 0, 0, 0, 0]);
    // Their own key's record went with the key.
    assert.deepEqual(await spent(), [[pool.id, teamKey, 11], [kept.id, keptKey, 17]]);

    await sql.query(`UPDATE "user" SET closed_at = closed_at - interval '8 days' WHERE id = $1`, [late.userId]);
    assert.ok(await new AccountPurge(prisma, new FilesService(prisma, { dir: filesDir, storage: 'local' })).purge(late.userId), 'the account is erased');
    assert.equal(await db.user.count({ where: { id: late.userId } }), 0);
    assert.deepEqual(await spent(), [[pool.id, teamKey, 11]]);
    assert.equal(await othersOnTeamKey(), 11, "the key's share cap still counts it");
    const { text } = ok(await send(inTeam(admin), 'GET', `/providers/shared-pools/${pool.id}`), 'the pool');
    assert.ok(!text.includes(late.email) && !text.includes('Tenant late'));
  });
});
