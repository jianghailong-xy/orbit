/**
 * Team Cloud Machine default placement, team-keys-only dispatch, no browser, and private-session notice metadata
 * (docs/team-design.md §6.1, §6.2, §7.3; board 14 frames 75-79), end to end against real PostgreSQL and NestJS:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/team-cloud-machine-dispatch.pg.spec.ts
 *
 * Verified here:
 *   (1) New work (Drive chats, new-folder agents, GitHub clones) of a member without a Cloud Machine lands on the
 *       Team Cloud Machine; a member with their own lands on their own; among the machines of an agent the
 *       requester's own still comes first; a viewer starts nothing.
 *   (2) Starting an engine sign-in on the Team Cloud Machine is refused (409 TEAM_CLOUD_MACHINE_NO_SIGN_IN) for
 *       MEMBER, ADMIN, and OWNER (and 403 for VIEWER), and dispatch never uses a member's login there even when
 *       one is present in `runner_login` and reported `auth: 'yes'`. Team providers and team pools work as on
 *       other team runners, and other team runners / seat machines still accept sign-ins.
 *   (3) A session without a team key for its engine waits with `waitingOn: 'HOLD'`, `holdReason: 'NO_TEAM_KEY'`,
 *       and the board-14 sentence, and starts by itself once an enabled team key is added without being sent again.
 *   (4) No browser is offered on the Team Cloud Machine (Welcome.browser false, claim omits browserEnabled, browser
 *       HTTP & runner routes refused, landing verifier falls back to SANDBOX_BROWSER), while seat machines and
 *       personal Cloud Machines keep theirs.
 *   (5) Clients receive `teamShared` and `canEnsureOwnMachine` on resolve-machine, runners, workspaces, and Drive
 *       chat cloud views for the private-session notice.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import {
  AgentProvider, BROWSER_CLEAR_V1, CREATE_WORKDIR_CAPABILITY, DRIVE_CHAT_CWD_V1, LOGIN_CLOUD_BROWSER_V1,
  MANAGED_RUNNER_GENERATION_HEADER, MANAGED_RUNNER_INSTANCE_CAPABILITY, MANAGED_RUNNER_POD_UID_HEADER,
  MANAGED_RUNNER_SLEEP_CAPABILITY, TEAM_CLOUD_MACHINE_NO_SIGN_IN, toUuid,
} from '@orbit/shared';
import { Prisma, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { BILLING_ENABLED_ENV } from '../accounts/billing-switch';
import { call, type Reply } from '../auth/pat-test-apiserver';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { OAUTH_USAGE_URL } from '../providers/plan-usage';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { LandingVerifierService } from '../projects/landing-verifier.service';
import { ORBIT_MODELS_FLAG, ORBIT_MODELS_PROVIDER_SLUG } from '../providers/orbit-models';
import { RealtimeService } from '../realtime/realtime.service';
import '../test-support/daemon-routes-over-http';
import { bootDriveChatApp, type DriveChatApp } from '../test-support/drive-chat-cloud-app';
import { homeOf, signedIn, signedInReport, slotOf } from '../test-support/runner-logins';
import type { ManagedKubeClient } from './kube-client';
import {
  bootstrapCredentialOf, GENERATION_ANNOTATION, managedPodName, managedSecretName,
} from './managed-runner-resources';
import { MANAGED_RUNNER_KUBE_CLIENT_FACTORY, MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from './managed-runner-runtime';
import { ManagedRunnerService } from './managed-runner.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const IDLE = { activeTurns: 0, backgroundJobs: 0, operations: 0, unflushedEvents: 0, idleSeconds: 1 };
const DECLARES = [
  MANAGED_RUNNER_INSTANCE_CAPABILITY, MANAGED_RUNNER_SLEEP_CAPABILITY, 'session-terminal-handoff-v1',
  'source-pin/v1', 'account-sign-out/v1', 'no-machine-login/v1', 'claude-account-login/v1', 'codex-account-login/v1',
  CREATE_WORKDIR_CAPABILITY, 'clone-workdir/v1', DRIVE_CHAT_CWD_V1, BROWSER_CLEAR_V1, LOGIN_CLOUD_BROWSER_V1,
];

test('Team Cloud Machine: default placement, team-keys-only dispatch, no browser, and private-session notice', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let booted: DriveChatApp | undefined;
  // Anthropic is not asked what this spec's made-up subscription token has used: it refuses the token, and a pool then
  // starts nothing on it. Unanswered, the usage is unknown, which holds nothing back.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    (String(input) === OAUTH_USAGE_URL ? Promise.resolve(new Response('', { status: 503 })) : realFetch(input, init));
  t.after(async () => {
    globalThis.fetch = realFetch;
    await booted?.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const secret = `tcm-dispatch-${randomUUID()}`;
  booted = await bootDriveChatApp({
    url, scratch: __dirname, label: 'tcm-dispatch-app', cloud: 'on', prisma: db as unknown as PrismaService,
    env: {
      JWT_SECRET: secret, PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
      ORBIT_MANAGED_RUNNER_BROWSER_ENABLED: 'true', ORBIT_MULTI_MACHINE_READS: 'true', ORBIT_MULTI_MACHINE_ATTACH: 'true',
    },
  });
  const { server, app } = booted;
  const { manager } = app.get<Extract<ManagedRunnerRuntime, { available: true }>>(MANAGED_RUNNER_RUNTIME, { strict: false });
  const kube = app.get<() => ManagedKubeClient>(MANAGED_RUNNER_KUBE_CLIENT_FACTORY, { strict: false })();
  const { api, ok, idOf, account, team } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });

  const people = Object.fromEntries(await Promise.all((
    ['olga', 'adam', 'alice', 'blair', 'vera', 'dana'].map(async (name) => [name, await account(name, 'MEMBER')] as const)
  ))) as Record<'olga' | 'adam' | 'alice' | 'blair' | 'vera' | 'dana', CensusAccount>;

  // Create team named "Acme" so wait sentences match board 14 verbatim.
  const acme = await team('acme', [
    [people.olga, 'OWNER'], [people.adam, 'ADMIN'], [people.alice, 'MEMBER'], [people.blair, 'MEMBER'], [people.vera, 'VIEWER'],
  ]);
  await db.account.update({ where: { id: acme }, data: { name: 'Acme', seats: 2 } });
  const inAcme = (who: CensusAccount): CensusAccount => ({ ...who, accountId: acme });
  const [olga, adam, alice, blair, vera] = [people.olga, people.adam, people.alice, people.blair, people.vera].map(inAcme);

  const managedService = app.get(ManagedRunnerService, { strict: false });
  await managedService.teamMade(acme, olga.userId);
  const teamMachineRow = await db.managedRunner.findFirstOrThrow({ where: { ownerId: acme, teamShared: true } });
  const teamMachine = teamMachineRow.runnerId;

  // Alice gets her own seat machine; Blair has none; Dana gets a personal Cloud Machine.
  const ensure = (who: CensusAccount) => api(who, 'POST', '/api/managed-runner/ensure', { idempotencyKey: randomUUID() });
  const alices = toUuid(ok(await ensure(alice), "Alice's seat machine").json.runnerId);
  const danas = toUuid(ok(await ensure(people.dana), "Dana's personal machine").json.runnerId);

  // Also a self-managed runner in Acme to confirm other team runners are unchanged.
  const labToken = `tcm-lab-${randomUUID()}`;
  const lab = (await db.runner.create({
    data: {
      ownerId: acme, name: 'acme-lab', displayName: 'acme-lab',
      tokenHash: createHash('sha256').update(labToken).digest('hex'),
      status: 'ONLINE', lastHeartbeatAt: new Date(), reposRoot: '/srv/lab',
      capabilities: DECLARES, capabilitiesReportedAt: new Date(),
    },
  })).id;

  const mapping = (runnerId: string) => db.managedRunner.findUniqueOrThrow({ where: { runnerId } });
  const pass = async (runnerId: string) => manager.reconcile((await mapping(runnerId)).id);
  const reports = new Map<string, Record<string, string[]>>();
  async function daemon(runnerId: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const [pod, credential] = [await kube.pods.get(managedPodName(runnerId)), await kube.secrets.get(managedSecretName(runnerId))];
    return call(server, method, `/api/runner/${path}`, bootstrapCredentialOf(credential!)!, body, {
      'x-orbit-runner-capabilities': DECLARES.join(), 'x-orbit-supported-providers': Object.values(AgentProvider).join(),
      [MANAGED_RUNNER_GENERATION_HEADER]: pod!.metadata.annotations![GENERATION_ANNOTATION],
      [MANAGED_RUNNER_POD_UID_HEADER]: pod!.metadata.uid!, ...headers,
    });
  }
  const beat = async (runnerId: string, more: Record<string, unknown> = {}) => {
    const byEngine = reports.get(runnerId) ?? {};
    const engines = [
      ...['claude', 'codex', 'kimi'].map((engine) => signedInReport(engine, byEngine[engine] ?? [], 'yes')),
      { engine: 'opencode', installed: true, auth: 'unknown' },
    ];
    return ok(await daemon(runnerId, 'POST', 'heartbeat', {
      status: 'ONLINE', version: '0.1.0', reposRoot: '/home/orbit/orbit-repos', managedWorkload: IDLE, engines,
      modelCatalog: { opencode: [{ value: 'opencode/big-pickle', label: 'Big Pickle' }] },
      ...more,
    }), `beat ${runnerId}`).json;
  };
  async function bringUp(runnerId: string): Promise<void> {
    for (let i = 0; i < 10 && (await mapping(runnerId)).managementState !== 'STARTING'; i += 1) await pass(runnerId);
    await beat(runnerId);
    await pass(runnerId);
  }
  async function signInSeat(who: CensusAccount, runnerId: string, engine = 'claude'): Promise<void> {
    await signedIn(db, runnerId, acme, engine, [who.userId]);
    const current = reports.get(runnerId) ?? {};
    reports.set(runnerId, { ...current, [engine]: [...(current[engine] ?? []), who.userId] });
    await beat(runnerId);
    await pass(runnerId);
  }
  async function claim(runnerId: string) {
    const { json } = ok(await daemon(runnerId, 'GET', 'sessions/claim'), `claim ${runnerId}`);
    return json?.sessionId ? json as {
      sessionId: string; provider: string; browserEnabled?: boolean; noMachineLogin?: boolean;
      agent: { provider: string; model: string; env?: Record<string, string> };
    } : null;
  }
  const over = (...ids: string[]) => db.session.updateMany({ where: { id: { in: ids } }, data: { turnState: null, deletedAt: new Date() } });

  await bringUp(teamMachine);
  await bringUp(alices);
  await bringUp(danas);
  await signInSeat(alice, alices, 'claude');
  await beat(danas);
  await db.managedRunner.update({ where: { runnerId: danas }, data: { managementState: 'READY', desiredState: 'RUNNING', lastError: Prisma.DbNull } });

  await t.test('Orbit models on the Team Cloud Machine use only the team balance', async (part) => {
    const billing = process.env[BILLING_ENABLED_ENV];
    part.after(() => {
      delete process.env[ORBIT_MODELS_FLAG];
      if (billing === undefined) delete process.env[BILLING_ENABLED_ENV];
      else process.env[BILLING_ENABLED_ENV] = billing;
    });

    const agent = ok(await api(adam, 'POST', '/api/workspaces', {
      name: 'first-message', newFolder: 'first-message',
    }), 'team agent on the shared machine').json;
    assert.equal(toUuid(agent.runnerId), teamMachine);
    const offer = async (who: CensusAccount) => api(who, 'GET', `/api/free-model-trial?workspaceId=${agent.id}&runnerId=${teamMachine}`);
    const providers = async () => ok(await api(blair, 'GET', '/api/providers'), 'team picker').json as { slug: string }[];
    const create = (provider: string) => api(blair, 'POST', '/api/sessions', { workspaceId: agent.id, provider, prompt: 'x' });
    const baseline = ok(await offer(blair), 'first-message eligibility with the switch unset').json;
    assert.equal(baseline.eligible, false);
    assert.equal('orbitModels' in baseline, false);

    process.env[ORBIT_MODELS_FLAG] = 'true';
    ok(await api(people.blair, 'POST', '/api/orbit-models/credit'), 'member accepts personal credit');
    const teamCredit = await api(blair, 'POST', '/api/orbit-models/credit');
    assert.deepEqual([teamCredit.status, teamCredit.json.code], [403, 'ORBIT_MODELS_CREDIT_PERSONAL_ONLY']);
    const { orbitModels, ...legacyTrial } = ok(await offer(blair), 'team first-message eligibility').json;
    assert.deepEqual(legacyTrial, baseline);
    assert.deepEqual([orbitModels.eligible, orbitModels.accepted, orbitModels.reason], [false, false, 'TEAM_ACCOUNT']);
    assert.equal((await offer(people.blair)).status, 404);
    assert.equal((await providers()).some(row => row.slug === ORBIT_MODELS_PROVIDER_SLUG), false);
    const unpaid = await create(ORBIT_MODELS_PROVIDER_SLUG);
    assert.deepEqual([unpaid.status, unpaid.json.code], [400, 'ORBIT_MODELS_CREDIT_NONE']);

    const queued = idOf(await create('claude'), 'first message without a team key');
    const pending = ok(await api(blair, 'GET', `/api/sessions/${queued}`), 'first message waits on the server').json;
    assert.deepEqual([pending.waitingOn, pending.holdReason], ['HOLD', 'NO_TEAM_KEY']);
    assert.equal(await claim(teamMachine), null);
    await over(queued);

    process.env[BILLING_ENABLED_ENV] = 'true';
    const billingAdmin = await account('model-billing-admin', 'ADMIN');
    ok(await api(billingAdmin, 'POST', `/api/admin/accounts/${acme}/grants`, {
      amount: 100, currency: 'USD', reason: 'test grant',
    }), 'fund the team balance');
    ok(await api(billingAdmin, 'POST', `/api/admin/accounts/${acme}/plan`, {
      plan: 'TEAM', seats: 4, currency: 'USD',
    }), 'start the team plan');
    const paying = { paying: true, monthlyLimit: 5, continueOnQuota: false };
    ok(await api(olga, 'PUT', '/api/account/orbit-models', paying), 'team owner enables payment');
    assert.equal((await providers()).some(row => row.slug === ORBIT_MODELS_PROVIDER_SLUG), true);
    assert.equal(ok(await offer(blair), 'paid models are a picker choice').json.orbitModels.eligible, false);
    const paid = idOf(await create(ORBIT_MODELS_PROVIDER_SLUG), 'explicit paid session');
    const claimed = await claim(teamMachine);
    assert.ok(claimed);
    assert.equal(toUuid(claimed.sessionId), paid);
    assert.equal(claimed.agent.provider, AgentProvider.OPENCODE);
    const token = await db.orbitModelToken.findFirstOrThrow({
      where: { sessionId: paid }, select: { accountId: true, userId: true },
    });
    assert.deepEqual(token, { accountId: acme, userId: blair.userId });
    const remembered = async () => ok(await api(blair, 'GET', `/api/workspaces/${agent.id}`), 'agent default provider').json.lastProvider;
    assert.equal(await remembered(), ORBIT_MODELS_PROVIDER_SLUG);
    await over(paid);

    delete process.env[ORBIT_MODELS_FLAG];
    assert.deepEqual(ok(await offer(blair), 'first-message eligibility after switching off').json, baseline);
    assert.equal((await providers()).some(row => row.slug === ORBIT_MODELS_PROVIDER_SLUG), false);
    assert.equal(await remembered(), 'claude');
    assert.equal((await create(ORBIT_MODELS_PROVIDER_SLUG)).status, 400);
  });

  // ── (1) Default machine for new work ──────────────────────────────────────────────────────────────────────────────

  await t.test('(1) new work of a member without a Cloud Machine lands on the Team Cloud Machine; own comes first; viewer starts nothing', async () => {
    // Drive chat: Alice (has own) -> Alice's Cloud Machine; Blair (no own) -> Team Cloud Machine; Vera (viewer) -> UNAVAILABLE & 403.
    const aliceChat = ok(await api(alice, 'POST', '/api/drive/chats', { clientTurnId: randomUUID(), text: 'Sort Alice files' }), 'Alice chat').json;
    const aliceSession = await db.session.findUniqueOrThrow({ where: { id: toUuid(aliceChat.sessionId) }, include: { workspace: true } });
    assert.deepEqual([aliceSession.assignedRunnerId, aliceSession.workspace?.runnerId], [alices, alices]);

    const blairChatsBefore = ok(await api(blair, 'GET', '/api/drive/chats'), 'Blair drive list').json;
    assert.equal(toUuid(blairChatsBefore.cloud.runnerId), teamMachine);
    assert.equal(blairChatsBefore.cloud.teamShared, true);
    assert.equal(blairChatsBefore.cloud.canEnsureOwnMachine, true);

    const blairChat = ok(await api(blair, 'POST', '/api/drive/chats', { clientTurnId: randomUUID(), text: 'Sort team files' }), 'Blair chat').json;
    const blairSession = await db.session.findUniqueOrThrow({ where: { id: toUuid(blairChat.sessionId) }, include: { workspace: true } });
    assert.deepEqual([blairSession.assignedRunnerId, blairSession.workspace?.runnerId], [teamMachine, teamMachine]);
    // No team key yet -> waits with NO_TEAM_KEY.
    assert.equal(blairSession.error, "Team Cloud Machine uses only the team's keys, and Acme has none for Claude Code.");

    const veraList = ok(await api(vera, 'GET', '/api/drive/chats'), 'Vera drive list').json;
    assert.equal(veraList.cloud.state, 'UNAVAILABLE');
    assert.equal(veraList.cloud.runnerId, null);
    const veraCreate = await api(vera, 'POST', '/api/drive/chats', { clientTurnId: randomUUID(), text: 'nope' });
    assert.deepEqual([veraCreate.status, veraCreate.json.code], [403, 'TEAM_ROLE_REQUIRED']);

    // New-folder workspace without runnerId: Adam (ADMIN, no own Cloud Machine) -> Team Cloud Machine!
    const adamAgent = ok(await api(adam, 'POST', '/api/workspaces', { name: 'team-scratch', newFolder: 'team-scratch' }), 'Adam new-folder agent').json;
    assert.equal(toUuid(adamAgent.runnerId), teamMachine);
    const adamAgentRead = ok(await api(adam, 'GET', `/api/workspaces/${adamAgent.id}`), 'Adam new-folder read').json;
    assert.equal(adamAgentRead.runner?.teamShared, true);

    // Multi-machine agent: Team Cloud Machine at position 0, Alice's at position 1 -> Alice's session STILL lands on Alice's first.
    const multi = (await db.workspace.create({
      data: { ownerId: acme, runnerId: teamMachine, name: 'shared-repo', enabled: true, workDir: '/srv/shared-repo' },
    })).id;
    await db.workspaceMachine.create({ data: { ownerId: acme, workspaceId: multi, runnerId: teamMachine, position: 0, workDir: '/srv/shared-repo' } });
    await db.workspaceMachine.create({ data: { ownerId: acme, workspaceId: multi, runnerId: alices, position: 1, workDir: '/srv/shared-repo' } });

    const aliceMulti = idOf(await api(alice, 'POST', '/api/sessions', { prompt: 'hi', workspaceId: multi, provider: 'claude' }), 'Alice on multi');
    const blairMulti = idOf(await api(blair, 'POST', '/api/sessions', { prompt: 'hi', workspaceId: multi, provider: 'claude' }), 'Blair on multi');
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: aliceMulti } })).assignedRunnerId, alices);
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: blairMulti } })).assignedRunnerId, teamMachine);

    await over(aliceSession.id, blairSession.id, aliceMulti, blairMulti);
  });

  // ── (2) Engine sign-ins refused & member logins never used on Team Cloud Machine ──────────────────────────────────

  await t.test('(2) engine sign-in refused for MEMBER, ADMIN, OWNER; dispatch never uses a member login even when present', async () => {
    for (const [who, label] of [[blair, 'MEMBER'], [adam, 'ADMIN'], [olga, 'OWNER']] as const) {
      for (const engine of ['claude', 'codex']) {
        const res = await api(who, 'POST', `/api/runners/${teamMachine}/login`, { engine });
        assert.deepEqual([res.status, res.json.code], [409, TEAM_CLOUD_MACHINE_NO_SIGN_IN], `${label} ${engine}: ${res.text}`);
        assert.match(res.json.message, /own Cloud Machine/i, res.text);
      }
    }
    const viewerLogin = await api(vera, 'POST', `/api/runners/${teamMachine}/login`, { engine: 'claude' });
    assert.deepEqual([viewerLogin.status, viewerLogin.json.code], [403, 'TEAM_ROLE_REQUIRED']);

    // Seat machine and self-managed team runner STILL allow starting a sign-in.
    ok(await api(alice, 'POST', `/api/runners/${alices}/login`, { engine: 'codex' }), 'seat machine still allows sign-in');
    ok(await api(blair, 'POST', `/api/runners/${lab}/login`, { engine: 'claude' }), 'other team runner still allows sign-in');

    // Even if a member login row AND an auth=yes engine account are somehow present on the Team Cloud Machine,
    // dispatch NEVER uses it and runner views expose no member login.
    await signedIn(db, teamMachine, acme, 'codex', [blair.userId]);
    await signedIn(db, teamMachine, acme, 'claude', [blair.userId]);
    reports.set(teamMachine, { codex: [blair.userId], claude: [blair.userId] });
    await beat(teamMachine);

    const teamRunnerView = ok(await api(adam, 'GET', `/api/runners/${teamMachine}`), 'admin views Team Cloud Machine').json;
    assert.deepEqual(teamRunnerView.memberLogins, []);
    const reportedCodex = (teamRunnerView.engines as Array<{ engine: string; auth: string; accounts?: unknown[] }>)
      .find((e) => e.engine === 'codex');
    assert.equal(reportedCodex?.auth, 'no');
    assert.equal(reportedCodex?.accounts, undefined);

    const teamWs = (await db.workspace.create({
      data: { ownerId: acme, runnerId: teamMachine, name: 'nightly', enabled: true, workDir: '/srv/nightly' },
    })).id;
    await db.workspaceMachine.create({ data: { ownerId: acme, workspaceId: teamWs, runnerId: teamMachine, position: 0, workDir: '/srv/nightly' } });

    const pinned = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Run nightly with member slot', workspaceId: teamWs, engine: 'codex', codexAccount: slotOf(blair.userId),
    }), 'Blair codex session with member login present');
    assert.equal(await claim(teamMachine), null, 'dispatch never uses a member login on Team Cloud Machine');
    const detail = ok(await api(blair, 'GET', `/api/sessions/${pinned}`), 'waiting session detail').json;
    assert.equal(detail.phase, 'PENDING');
    assert.equal(detail.waitingOn, 'HOLD');
    assert.equal(detail.holdReason, 'NO_TEAM_KEY');
    assert.equal(detail.error, "Team Cloud Machine uses only the team's keys, and Acme has none for Codex.");

    await over(pinned);
  });

  // ── (3) Waiting for a team key & auto-starting once a key is added ────────────────────────────────────────────────

  await t.test('(3) session without a team key waits with NO_TEAM_KEY and starts by itself once a key is added', async () => {
    const teamWs = (await db.workspace.findFirstOrThrow({ where: { ownerId: acme, name: 'nightly' } })).id;
    const waitingId = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Run the nightly checks with Codex.', workspaceId: teamWs, engine: 'codex',
    }), 'waiting Codex session');

    const beforeClaim = ok(await api(blair, 'GET', `/api/sessions/${waitingId}`), 'detail before claim').json;
    assert.equal(beforeClaim.phase, 'PENDING');
    assert.equal(beforeClaim.waitingOn, 'HOLD');
    assert.equal(beforeClaim.holdReason, 'NO_TEAM_KEY');
    assert.equal(beforeClaim.error, "Team Cloud Machine uses only the team's keys, and Acme has none for Codex.");
    assert.equal(await claim(teamMachine), null, 'stays queued without a Codex team key');

    // Adding a Claude key does NOT unblock the Codex session, and a new Claude session runs on that Claude key.
    ok(await api(adam, 'POST', '/api/providers/mine', {
      label: "Acme's Anthropic key",
      runtime: 'claude',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-api03-team-claude-key-1234567890',
      models: [{ value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }],
      defaultModel: 'claude-sonnet-5-5',
      enabled: true,
    }), 'add Claude team key');
    assert.equal(await claim(teamMachine), null, 'Anthropic key does not unblock Codex session');

    const claudeSession = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Say hi with Claude', workspaceId: teamWs, engine: 'claude',
    }), 'Claude session on Team Cloud Machine');
    const claimedClaude = await claim(teamMachine);
    assert.ok(claimedClaude, 'Claude session claims on the team Anthropic key');
    assert.equal(toUuid(claimedClaude!.sessionId), claudeSession);
    assert.equal(claimedClaude!.agent.provider, 'claude');
    assert.equal(claimedClaude!.agent.env?.ANTHROPIC_AUTH_TOKEN, 'sk-ant-api03-team-claude-key-1234567890');
    assert.equal(claimedClaude!.agent.env?.ANTHROPIC_API_KEY, '');
    assert.equal(claimedClaude!.agent.env?.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST, '1');
    assert.equal(claimedClaude!.noMachineLogin, true);
    assert.equal(claimedClaude!.browserEnabled, undefined);
    await over(claudeSession);

    // Adding a DISABLED OpenAI/Codex key keeps the Codex session waiting.
    const disabledCodex = ok(await api(adam, 'POST', '/api/providers/mine', {
      label: "Acme's OpenAI key",
      runtime: 'codex',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-proj-team-codex-key-1234567890abcdef',
      models: [{ value: 'gpt-5.4', label: 'GPT-5.4' }],
      defaultModel: 'gpt-5.4',
      enabled: false,
    }), 'add disabled Codex key').json;
    assert.equal(await claim(teamMachine), null, 'disabled key does not unblock Codex session');

    // Spy on RealtimeService.notifyRunnerWake to confirm enabling/adding the key wakes the Team Cloud Machine.
    const realtime = app.get(RealtimeService, { strict: false });
    const woken: string[] = [];
    const origWake = realtime.notifyRunnerWake.bind(realtime);
    realtime.notifyRunnerWake = (id: string) => { woken.push(id); origWake(id); };
    try {
      // Enable the Codex key — WITHOUT re-sending or modifying the waiting session!
      ok(await api(adam, 'PATCH', `/api/providers/mine/${disabledCodex.id}`, { enabled: true }), 'enable Codex key');
    } finally {
      realtime.notifyRunnerWake = origWake;
    }
    assert.ok(woken.includes(teamMachine), 'enabling a team key wakes the Team Cloud Machine');

    const claimedCodex = await claim(teamMachine);
    assert.ok(claimedCodex, 'waiting Codex session starts by itself once key is enabled');
    assert.equal(toUuid(claimedCodex!.sessionId), waitingId);
    assert.equal(claimedCodex!.agent.provider, 'codex');
    assert.equal(claimedCodex!.agent.env?.OPENAI_API_KEY, 'sk-proj-team-codex-key-1234567890abcdef');
    assert.equal(claimedCodex!.agent.env?.CODEX_HOME, undefined, 'never uses member CODEX_HOME');
    assert.equal(claimedCodex!.noMachineLogin, true);
    assert.equal(claimedCodex!.browserEnabled, undefined);

    const afterClaim = await db.session.findUniqueOrThrow({ where: { id: waitingId } });
    assert.equal(afterClaim.error, null, 'NO_TEAM_KEY hold cleared on claim');
    assert.equal(afterClaim.provider, disabledCodex.slug);
    assert.equal(afterClaim.providerBuiltin, false);
    await over(waitingId);

    // Team pool works on Team Cloud Machine as on other team runners.
    const claudeSubKey = ok(await api(adam, 'POST', '/api/providers/mine', {
      label: "Acme's Claude Subscription",
      runtime: 'claude',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-oat01-team-claude-sub-1234567890',
      models: [{ value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }],
      defaultModel: 'claude-sonnet-5-5',
      enabled: true,
    }), 'add Claude subscription key for pool').json;
    const pool = ok(await api(adam, 'POST', '/api/providers/pools', {
      label: 'Acme Claude Pool',
      engine: 'claude',
      providerIds: [claudeSubKey.id],
    }), 'create Claude team pool').json;
    const poolSession = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Run on team pool', workspaceId: teamWs, provider: pool.slug,
    }), 'session on team pool');
    const claimedPool = await claim(teamMachine);
    assert.ok(claimedPool && toUuid(claimedPool.sessionId) === poolSession);
    assert.equal(claimedPool!.agent.env?.ANTHROPIC_AUTH_TOKEN, 'sk-ant-oat01-team-claude-sub-1234567890');
    assert.equal(claimedPool!.agent.env?.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST, '1');
    assert.equal(claimedPool!.noMachineLogin, true);
    await over(poolSession);
  });

  // ── (4) No browser offered on Team Cloud Machine ──────────────────────────────────────────────────────────────────

  await t.test('(4) no browser is offered on Team Cloud Machine; seat and personal Cloud Machines keep theirs', async () => {
    const welcome = async (runnerId: string) =>
      ok(await daemon(runnerId, 'POST', 'link/welcome', { leaseOwner: randomUUID(), sessionIds: [] }), `welcome ${runnerId}`).json;
    assert.equal((await welcome(teamMachine)).browser, false, 'Welcome.browser is false for Team Cloud Machine');
    assert.equal((await welcome(alices)).browser, true, 'Welcome.browser stays true for seat Cloud Machine');
    assert.equal((await welcome(danas)).browser, true, 'Welcome.browser stays true for personal Cloud Machine');

    // Browser HTTP routes return 404 on Team Cloud Machine for every role.
    for (const who of [blair, adam, olga]) {
      assert.equal((await api(who, 'GET', `/api/runners/${teamMachine}/browser`)).status, 404);
      assert.equal((await api(who, 'POST', `/api/runners/${teamMachine}/browser/clear`)).status, 404);
      assert.equal((await api(who, 'POST', `/api/runners/${teamMachine}/browser/sign-in`)).status, 404);
    }
    // Seat machine & personal account browsers still work.
    ok(await api(alice, 'GET', `/api/runners/${alices}/browser`), 'seat browser works');
    ok(await api(people.dana, 'GET', `/api/runners/${danas}/browser`), 'personal browser works');

    // Claim on seat machine still offers browserEnabled for Alice, while Team Cloud Machine never does.
    const aliceWs = (await db.workspace.create({
      data: { ownerId: acme, runnerId: alices, name: 'alice-ws', enabled: true, workDir: '/srv/alice' },
    })).id;
    await db.workspaceMachine.create({ data: { ownerId: acme, workspaceId: aliceWs, runnerId: alices, position: 0, workDir: '/srv/alice' } });
    const aliceSess = idOf(await api(alice, 'POST', '/api/sessions', { prompt: 'hi', workspaceId: aliceWs, provider: 'claude' }), 'Alice session');
    const claimedAlice = await claim(alices);
    assert.equal(claimedAlice?.browserEnabled, true);
    assert.equal(claimedAlice?.agent.env?.CLAUDE_CONFIG_DIR, homeOf('claude', alice.userId));
    await over(aliceSess);

    // Runner browser sign-in-requests & sign-in-result are refused on Team Cloud Machine.
    const teamWs = (await db.workspace.findFirstOrThrow({ where: { ownerId: acme, name: 'nightly' } })).id;
    const blairOnTeam = idOf(await api(blair, 'POST', '/api/sessions', { prompt: 'hi', workspaceId: teamWs, engine: 'claude' }), 'Blair on team');
    const reqSignIn = await daemon(teamMachine, 'POST', 'browser/sign-in-requests', { site: 'example.com', reason: 'sign in' }, {
      'x-orbit-session-id': blairOnTeam,
    });
    assert.deepEqual([reqSignIn.status, reqSignIn.json.code], [403, 'BROWSER_SIGN_IN_NOT_ORBIT_CLOUD']);
    const reportSignIn = await daemon(teamMachine, 'POST', 'browser/sign-in-result', {
      runnerId: lab, attempt: new Date().toISOString(), browser: 'code-taken', code: 'x',
    });
    assert.equal(reportSignIn.status, 403);
    await over(blairOnTeam);

    // LandingVerifierService: Blair (only Team Cloud Machine) falls back to SANDBOX_BROWSER; Alice gets CLEARED_HOST_BROWSER.
    const verifier = app.get(LandingVerifierService, { strict: false });
    assert.equal(await verifier.prepareBrowserVisualIsolation(acme, blair.userId), 'SANDBOX_BROWSER');
    assert.equal(await verifier.prepareBrowserVisualIsolation(acme, alice.userId), 'CLEARED_HOST_BROWSER');
  });

  // ── (5) Private-session notice metadata ───────────────────────────────────────────────────────────────────────────

  await t.test('(5) clients receive teamShared and canEnsureOwnMachine for the private-session notice', async () => {
    const teamWs = (await db.workspace.findFirstOrThrow({ where: { ownerId: acme, name: 'nightly' } })).id;
    const aliceWs = (await db.workspace.findFirstOrThrow({ where: { ownerId: acme, name: 'alice-ws' } })).id;

    // Blair has no own machine, and Acme has 2 seats with 1 used (Alice) -> canEnsureOwnMachine = true.
    const blairResolve = ok(await api(blair, 'POST', `/api/workspaces/${teamWs}/resolve-machine`, { engine: 'claude' }), 'Blair resolve').json;
    assert.deepEqual([toUuid(blairResolve.runnerId), blairResolve.teamShared, blairResolve.canEnsureOwnMachine], [teamMachine, true, true]);

    // Alice already has her own machine -> canEnsureOwnMachine = false on Team Cloud Machine, and teamShared = false on her own.
    const aliceOnTeam = ok(await api(alice, 'POST', `/api/workspaces/${teamWs}/resolve-machine`, { engine: 'claude' }), 'Alice resolve team').json;
    assert.deepEqual([aliceOnTeam.teamShared, aliceOnTeam.canEnsureOwnMachine], [true, false]);
    const aliceOnOwn = ok(await api(alice, 'POST', `/api/workspaces/${aliceWs}/resolve-machine`, { engine: 'claude' }), 'Alice resolve own').json;
    assert.deepEqual([aliceOnOwn.teamShared, aliceOnOwn.canEnsureOwnMachine], [false, false]);

    // Viewer cannot set up a Cloud Machine -> canEnsureOwnMachine = false.
    const veraResolve = ok(await api(vera, 'POST', `/api/workspaces/${teamWs}/resolve-machine`, { engine: 'claude' }), 'Vera resolve').json;
    assert.deepEqual([veraResolve.teamShared, veraResolve.canEnsureOwnMachine], [true, false]);

    // GET /runners/:teamMachine also exposes teamShared, sharedNotice, and canEnsureOwnMachine.
    const runnerAsBlair = ok(await api(blair, 'GET', `/api/runners/${teamMachine}`), 'runner as Blair').json;
    assert.equal(runnerAsBlair.teamShared, true);
    assert.equal(runnerAsBlair.canEnsureOwnMachine, true);
    assert.ok(typeof runnerAsBlair.sharedNotice === 'string' && runnerAsBlair.sharedNotice.length > 0);
    const runnerAsAlice = ok(await api(alice, 'GET', `/api/runners/${teamMachine}`), 'runner as Alice').json;
    assert.equal(runnerAsAlice.canEnsureOwnMachine, false);

    // Once all seats are taken (seats = 1, Alice holds the 1 seat), canEnsureOwnMachine turns false everywhere.
    await db.account.update({ where: { id: acme }, data: { seats: 1 } });
    const blairFull = ok(await api(blair, 'POST', `/api/workspaces/${teamWs}/resolve-machine`, { engine: 'claude' }), 'Blair full').json;
    assert.deepEqual([blairFull.teamShared, blairFull.canEnsureOwnMachine], [true, false]);
    const blairRunnerFull = ok(await api(blair, 'GET', `/api/runners/${teamMachine}`), 'Blair runner full').json;
    assert.equal(blairRunnerFull.canEnsureOwnMachine, false);
    const blairDriveFull = ok(await api(blair, 'GET', '/api/drive/chats'), 'Blair drive full').json;
    assert.deepEqual([blairDriveFull.cloud.teamShared, blairDriveFull.cloud.canEnsureOwnMachine], [true, false]);

    // Workspace read carries runner.teamShared and machines[0].runner.teamShared.
    const wsRead = ok(await api(blair, 'GET', `/api/workspaces/${teamWs}`), 'workspace read').json;
    assert.equal(wsRead.runner?.teamShared, true);
    assert.equal(wsRead.machines?.[0]?.runner?.teamShared, true);
  });

  // ── (6) Sessions with their own credential stay untouched, and team key choice prefers a key listing the model ────

  await t.test('(6) dispatch keeps sessions with their own credential untouched and prefers the team key listing the requested model', async () => {
    const teamWs = (await db.workspace.findFirstOrThrow({ where: { ownerId: acme, name: 'nightly' } })).id;
    // Remove earlier Claude keys/pools so we have a clean, deterministic two-key setup:
    // First key lists only claude-sonnet-5-5; Second key lists only claude-opus-5-5.
    await db.providerPool.deleteMany({ where: { ownerId: acme, engine: 'claude' } });
    await db.modelProvider.deleteMany({ where: { ownerId: acme, runtime: 'claude' } });

    const firstKey = ok(await api(adam, 'POST', '/api/providers/mine', {
      label: 'First Claude Key',
      runtime: 'claude',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-api03-first-sonnet-only-123456',
      models: [{ value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }],
      defaultModel: 'claude-sonnet-5-5',
      enabled: true,
    }), 'create first Claude key').json;
    const secondKey = ok(await api(adam, 'POST', '/api/providers/mine', {
      label: 'Second Claude Key',
      runtime: 'claude',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-api03-second-opus-only-987654',
      models: [{ value: 'claude-opus-5-5', label: 'Opus 5.5' }],
      defaultModel: 'claude-opus-5-5',
      enabled: true,
    }), 'create second Claude key').json;

    // (a) Built-in OpenCode free model ("opencode/big-pickle") runs as OpenCode's free model and leaves the row unchanged.
    const freeOc = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Run free OpenCode model',
      workspaceId: teamWs,
      engine: 'opencode',
      provider: 'opencode',
      model: 'opencode/big-pickle',
    }), 'OpenCode free model session');
    const claimedFreeOc = await claim(teamMachine);
    assert.ok(claimedFreeOc && toUuid(claimedFreeOc.sessionId) === freeOc, 'free OpenCode session claimed');
    assert.equal(claimedFreeOc!.agent.provider, 'opencode');
    assert.equal(claimedFreeOc!.agent.model, 'opencode/big-pickle');
    assert.equal(claimedFreeOc!.agent.env?.OPENCODE_CONFIG_CONTENT, undefined);
    const freeOcRow = await db.session.findUniqueOrThrow({ where: { id: freeOc } });
    assert.equal(freeOcRow.provider, 'opencode');
    assert.equal(freeOcRow.providerBuiltin, true);
    await over(freeOc);

    // (b) Built-in Claude session in an agent whose env carries ANTHROPIC_API_KEY stays on the agent's own credential.
    const envWs = (await db.workspace.create({
      data: {
        ownerId: acme,
        runnerId: teamMachine,
        name: 'env-key-agent',
        enabled: true,
        workDir: '/srv/env-key-agent',
        env: { ANTHROPIC_API_KEY: 'sk-ant-agent-own-env-key-111111' },
      },
    })).id;
    await db.workspaceMachine.create({
      data: { ownerId: acme, workspaceId: envWs, runnerId: teamMachine, position: 0, workDir: '/srv/env-key-agent' },
    });
    const envClaude = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Use workspace env key',
      workspaceId: envWs,
      engine: 'claude',
      provider: 'claude',
    }), 'Claude session with workspace ANTHROPIC_API_KEY');
    const claimedEnvClaude = await claim(teamMachine);
    assert.ok(claimedEnvClaude && toUuid(claimedEnvClaude.sessionId) === envClaude, 'workspace env Claude session claimed');
    assert.equal(claimedEnvClaude!.agent.provider, 'claude');
    assert.equal(claimedEnvClaude!.agent.env?.ANTHROPIC_API_KEY, 'sk-ant-agent-own-env-key-111111');
    assert.equal(claimedEnvClaude!.agent.env?.ANTHROPIC_AUTH_TOKEN, '', 'team key ANTHROPIC_AUTH_TOKEN is not injected');
    const envClaudeRow = await db.session.findUniqueOrThrow({ where: { id: envClaude } });
    assert.equal(envClaudeRow.provider, 'claude');
    assert.equal(envClaudeRow.providerBuiltin, true);
    await over(envClaude);

    // (c) OpenCode session naming "orbit-<secondKey.slug>/claude-opus-5-5":
    //   1. Via API: resolveEngineProvider normalizes it onto secondKey (never firstKey).
    //   2. As a built-in OpenCode row (provider='opencode', providerBuiltin=true, model='orbit-<secondKey.slug>/claude-opus-5-5'):
    //      buildSession leaves the row unchanged and injects secondKey's secret (never rebinding to firstKey).
    const keyedOcModel = `orbit-${secondKey.slug}/claude-opus-5-5`;
    const keyedOcApi = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Use second key via OpenCode API',
      workspaceId: teamWs,
      engine: 'opencode',
      provider: 'opencode',
      model: keyedOcModel,
    }), 'OpenCode explicit key model session (API)');
    const claimedKeyedOcApi = await claim(teamMachine);
    assert.ok(claimedKeyedOcApi && toUuid(claimedKeyedOcApi.sessionId) === keyedOcApi, 'API explicit-key OpenCode session claimed');
    assert.equal(claimedKeyedOcApi!.agent.provider, 'opencode');
    assert.equal(claimedKeyedOcApi!.agent.model, keyedOcModel);
    const ocConfigApi = JSON.parse(claimedKeyedOcApi!.agent.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as {
      provider?: Record<string, { options?: { apiKey?: string } }>;
    };
    assert.equal(ocConfigApi.provider?.[`orbit-${secondKey.slug}`]?.options?.apiKey, 'sk-ant-api03-second-opus-only-987654');
    assert.equal(ocConfigApi.provider?.[`orbit-${firstKey.slug}`], undefined);
    const keyedOcApiRow = await db.session.findUniqueOrThrow({ where: { id: keyedOcApi } });
    assert.equal(keyedOcApiRow.provider, secondKey.slug);
    assert.equal(keyedOcApiRow.providerBuiltin, false);
    await over(keyedOcApi);

    const keyedOcBuiltin = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Use second key via built-in OpenCode row',
      workspaceId: teamWs,
      engine: 'opencode',
      provider: 'opencode',
      model: 'opencode/big-pickle',
    }), 'built-in OpenCode row seed');
    await db.session.update({ where: { id: keyedOcBuiltin }, data: { model: keyedOcModel } });
    const claimedKeyedOcBuiltin = await claim(teamMachine);
    assert.ok(claimedKeyedOcBuiltin && toUuid(claimedKeyedOcBuiltin.sessionId) === keyedOcBuiltin, 'built-in explicit-key OpenCode session claimed');
    assert.equal(claimedKeyedOcBuiltin!.agent.provider, 'opencode');
    assert.equal(claimedKeyedOcBuiltin!.agent.model, keyedOcModel);
    const ocConfigBuiltin = JSON.parse(claimedKeyedOcBuiltin!.agent.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as {
      provider?: Record<string, { options?: { apiKey?: string } }>;
    };
    assert.equal(ocConfigBuiltin.provider?.[`orbit-${secondKey.slug}`]?.options?.apiKey, 'sk-ant-api03-second-opus-only-987654');
    assert.equal(ocConfigBuiltin.provider?.[`orbit-${firstKey.slug}`], undefined);
    const keyedOcBuiltinRow = await db.session.findUniqueOrThrow({ where: { id: keyedOcBuiltin } });
    assert.equal(keyedOcBuiltinRow.provider, 'opencode');
    assert.equal(keyedOcBuiltinRow.providerBuiltin, true);
    await over(keyedOcBuiltin);

    // (d) Model-aware key choice: asking for claude-opus-5-5 picks Second key (both directly and on deferred claim);
    // asking for a model neither key lists falls back to First key.
    const modelWs = (await db.workspace.create({
      data: { ownerId: acme, runnerId: teamMachine, name: 'model-choice', enabled: true, workDir: '/srv/model-choice' },
    })).id;
    await db.workspaceMachine.create({
      data: { ownerId: acme, workspaceId: modelWs, runnerId: teamMachine, position: 0, workDir: '/srv/model-choice' },
    });
    const opusDirect = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Need Opus directly',
      workspaceId: modelWs,
      engine: 'claude',
      provider: 'claude',
      model: 'claude-opus-5-5',
    }), 'direct Opus session');
    const claimedOpusDirect = await claim(teamMachine);
    assert.ok(claimedOpusDirect && toUuid(claimedOpusDirect.sessionId) === opusDirect);
    assert.equal(claimedOpusDirect!.agent.env?.ANTHROPIC_AUTH_TOKEN, 'sk-ant-api03-second-opus-only-987654');
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: opusDirect } })).provider, secondKey.slug);
    await over(opusDirect);

    // Deferred claim path (queued while keys disabled, then both enabled before claim): still picks Second key for Opus.
    ok(await api(adam, 'PATCH', `/api/providers/mine/${firstKey.id}`, { enabled: false }), 'disable first key');
    ok(await api(adam, 'PATCH', `/api/providers/mine/${secondKey.id}`, { enabled: false }), 'disable second key');
    const opusQueued = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Need Opus once keys arrive',
      workspaceId: modelWs,
      engine: 'claude',
      provider: 'claude',
      model: 'claude-opus-5-5',
    }), 'queued Opus session');
    assert.equal(await claim(teamMachine), null, 'waits while both keys are disabled');
    ok(await api(adam, 'PATCH', `/api/providers/mine/${firstKey.id}`, { enabled: true }), 'enable first key');
    ok(await api(adam, 'PATCH', `/api/providers/mine/${secondKey.id}`, { enabled: true }), 'enable second key');
    const claimedOpusQueued = await claim(teamMachine);
    assert.ok(claimedOpusQueued && toUuid(claimedOpusQueued.sessionId) === opusQueued);
    assert.equal(claimedOpusQueued!.agent.env?.ANTHROPIC_AUTH_TOKEN, 'sk-ant-api03-second-opus-only-987654');
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: opusQueued } })).provider, secondKey.slug);
    await over(opusQueued);

    // Unlisted model falls back to First key (position / createdAt order).
    const fallbackSession = idOf(await api(blair, 'POST', '/api/sessions', {
      prompt: 'Unlisted model falls back',
      workspaceId: modelWs,
      engine: 'claude',
      provider: 'claude',
      model: 'claude-haiku-5-5',
    }), 'fallback model session');
    const claimedFallback = await claim(teamMachine);
    assert.ok(claimedFallback && toUuid(claimedFallback.sessionId) === fallbackSession);
    assert.equal(claimedFallback!.agent.env?.ANTHROPIC_AUTH_TOKEN, 'sk-ant-api03-first-sonnet-only-123456');
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: fallbackSession } })).provider, firstKey.slug);
    await over(fallbackSession);
  });
});
