import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PermissionMode, toUuid, uuidToBase62 } from '@orbit/shared';
import { Prisma } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { sha256 } from '../common/crypto.util';
import { ManagedRunnerDemandService, type ManagedRunnerDemand } from '../managed-runners/managed-runner-demand';
import type { ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { encryptSecret } from '../providers/provider-crypto';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { createRunnerOrchestrationJwt, RunnerOrchestrationAuthorizer } from '../runner-api/runner-orchestration-authorizer';
import {
  CURSOR_NOT_INSTALLED_ERROR, CURSOR_RUNNER_UPGRADE_ERROR, DSH_NOT_INSTALLED_ERROR, DSH_PLATFORM_UNSUPPORTED_ERROR,
  DSH_RUNNER_UPGRADE_ERROR, DSH_VERSION_INCOMPATIBLE_ERROR, GROK_RUNNER_UPGRADE_ERROR,
} from '../runner-api/runner-provider-support';
import { SessionsService } from './sessions.service';

const url = process.env.COORDINATOR_PG_URL;
const signedOut = (engine: string) => [{ engine, installed: true, auth: 'no' }];
const freshRegion = () => ({
  verdict: 'blocked', country: 'CN', regionCode: null, name: 'mainland China', viaProxy: false,
  decidedAt: new Date().toISOString(), checkedAt: new Date().toISOString(), blockedChecks: 2,
});

test('workspace selection at POST /sessions on PostgreSQL', { skip: !url, timeout: 240_000 }, async t => {
  assertCoordinatorPgUrlIsIsolated(url!);
  const sql = new Client({ connectionString: url });
  await sql.connect();
  const db = prismaClientFor(url!);
  const servers: Apiserver[] = [];
  t.after(async () => {
    await Promise.all(servers.map(server => server.stop()));
    await db.$disconnect();
    await sql.end();
  });
  await verifyCoordinatorPgIdentity(sql);
  const secret = randomUUID();
  const keySecret = process.env.PROVIDER_SECRET_KEY;
  process.env.PROVIDER_SECRET_KEY = secret;
  t.after(() => {
    if (keySecret === undefined) delete process.env.PROVIDER_SECRET_KEY;
    else process.env.PROVIDER_SECRET_KEY = keySecret;
  });
  // For release verification the control may be an independently compiled pre-change revision.
  // CI compares the rolling-deployment door and the new door on precisely the same database rows.
  const baseline = process.env.MACHINE_SELECTION_BASELINE_BUILD;
  const startControl: typeof startApiserver = baseline
    ? require(path.resolve(baseline, 'auth/pat-test-apiserver')).startApiserver : startApiserver;
  const control = await startControl(url!, secret, { ORBIT_MULTI_MACHINE_READS: 'false', PROVIDER_SECRET_KEY: secret });
  servers.push(control);
  const selected = await startApiserver(url!, secret, { ORBIT_MULTI_MACHINE_READS: 'true', PROVIDER_SECRET_KEY: secret });
  servers.push(selected);
  const ownerId = randomUUID();
  const email = ownerId + '@selection.invalid';
  await db.user.create({ data: { id: ownerId, email, name: 'Owner', passwordHash: 'unused' } });
  const login = await new JwtService({ secret }).signAsync({ sub: ownerId, email });
  const runner = (name: string) => db.runner.create({ data: {
    ownerId, name, tokenHash: sha256(secret + name), status: 'ONLINE', lastHeartbeatAt: new Date(),
  } });
  const a = await runner('First');
  const b = await runner('Second');
  const workspace = await db.workspace.create({ data: { ownerId, runnerId: a.id, name: 'Main' } });
  const attach = (workspaceId: string, runnerId: string, position: number) => db.workspaceMachine.create({ data: {
    ownerId, workspaceId, runnerId, workDir: '/repo', position,
  } });
  const first = await attach(workspace.id, a.id, 0);
  const body = (overrides: Record<string, unknown>) => ({ prompt: 'Work here', workspaceId: workspace.id, ...overrides });
  const post = (server: Apiserver, overrides: Record<string, unknown>) =>
    call(server, 'POST', '/api/sessions', login, body(overrides));
  const workspaceRoute = '/api/workspaces/' + uuidToBase62(workspace.id);
  const preview = (dto: Record<string, unknown> = {}, server = selected) =>
    call(server, 'POST', workspaceRoute + '/resolve-machine', login, dto);
  const prisma = db as unknown as PrismaService;
  const sessionsOn = (Service = SessionsService, demand?: ManagedRunnerDemand) => new Service(prisma,
    { notifySessionQueued() {} } as unknown as QueueService, new Proxy({}, { get: () => () => undefined }) as RealtimeService, demand);
  const reset = (data: Prisma.RunnerUpdateInput = {}) => db.runner.update({ where: { id: a.id }, data: {
    status: 'ONLINE', lastHeartbeatAt: new Date(), capabilitiesReportedAt: new Date(), capabilities: [],
    engines: Prisma.DbNull, region: Prisma.DbNull, runsAsRoot: false, ...data,
  } });
  const compatible = async (
    name: string, dto: Record<string, unknown>, status: number, expected: string | RegExp, state?: Prisma.RunnerUpdateInput,
  ) => t.test(name, async () => {
    await reset(state);
    const old = await post(control, dto);
    const current = await post(selected, dto);
    assert.equal(old.status, status, old.text);
    if (typeof expected === 'string') assert.ok(old.json.code === expected || old.json.message === expected, old.text);
    else assert.match(old.json.message, expected);
    assert.equal(current.status, old.status);
    assert.equal(current.text, old.text, 'complete serialized HTTP body, including recovery actions and public IDs');
  });
  await compatible('unknown engine', { engine: 'unknown' }, 400, 'ENGINE_UNKNOWN');
  await compatible('incompatible engine and credential', { engine: 'claude', provider: 'opencode' }, 400, 'PROVIDER_ENGINE_INCOMPATIBLE');
  await compatible('unavailable provider', { provider: 'missing-key' }, 400, /not available/);
  await compatible('DSH without a DeepSeek key', { engine: 'dsh' }, 400, 'DEEPSEEK_KEY_REQUIRED');
  await compatible('root permission refusal', { engine: 'claude', permissionMode: PermissionMode.BYPASS }, 400, /runs as root/, { runsAsRoot: true });
  await compatible('free model outside the offer', { freeTrial: true, model: 'missing' }, 400, 'FREE_MODEL_NOT_OFFERED');
  await compatible('trial unavailable on this machine', { freeTrial: true }, 409, 'FREE_TRIAL_NOT_ELIGIBLE');
  await compatible('trial consent missing', { freeTrial: true }, 409, 'FREE_TRIAL_CONSENT_REQUIRED', {
    engines: [{ engine: 'opencode', installed: true, auth: 'unknown' }],
  });
  await compatible('Cursor upgrade', { engine: 'cursor' }, 409, CURSOR_RUNNER_UPGRADE_ERROR);
  await compatible('Cursor installation', { engine: 'cursor' }, 409, CURSOR_NOT_INSTALLED_ERROR, { capabilities: ['cursor-account-login/v1'] });
  await compatible('Cursor permission mode', { engine: 'cursor', permissionMode: 'default' }, 400, /permission mode/, { capabilities: ['provider:cursor'] });
  await compatible('Grok upgrade', { engine: 'grok' }, 409, GROK_RUNNER_UPGRADE_ERROR);
  for (const engine of ['claude', 'codex', 'kimi', 'antigravity', 'grok']) {
    await compatible(engine + ' signed out', { engine }, 409, 'ENGINE_SIGNED_OUT', {
      engines: signedOut(engine), capabilities: ['provider:grok', 'antigravity-google-login/v1'],
    });
  }
  await compatible('Claude region', { engine: 'claude' }, 409, 'CLAUDE_REGION_UNSUPPORTED', {
    region: freshRegion(), capabilities: ['claude-region/v1'],
  });
  const slug = 'harness-' + randomUUID();
  const key = await db.modelProvider.create({ data: {
    ownerId, slug, label: 'Test DeepSeek', runtime: 'dsh', baseUrl: 'https://api.deepseek.com/anthropic',
    apiKeyEnc: encryptSecret('test-key'),
  } });
  const dsh = { engine: 'dsh', provider: slug };
  await compatible('DSH upgrade', dsh, 409, DSH_RUNNER_UPGRADE_ERROR);
  await compatible('DSH installation', dsh, 409, DSH_NOT_INSTALLED_ERROR, { capabilities: ['provider:dsh'] });
  await compatible('DSH permission mode', { ...dsh, permissionMode: 'plan' }, 400, /permission mode/, { capabilities: ['provider:dsh'] });
  for (const [name, error, message] of [
    ['DSH platform', 'DSH_PLATFORM_UNSUPPORTED', DSH_PLATFORM_UNSUPPORTED_ERROR],
    ['DSH version', 'DSH_VERSION_INCOMPATIBLE', DSH_VERSION_INCOMPATIBLE_ERROR],
  ]) {
    await compatible(name, dsh, 409, message, { capabilities: ['provider:dsh'], engines: [
      { engine: 'dsh', installed: true, auth: 'unknown', installationError: error + ': test', dsh: { versionCompatible: false } },
    ] });
  }
  await db.modelProvider.delete({ where: { id: key.id } });
  const mapping = await db.managedRunner.create({ data: {
    ownerId, runnerId: a.id, managementState: 'READY', clusterKey: 'selection', namespace: 'selection', pvcName: 'mr-data-' + a.id,
  } });
  await compatible('Cloud first-session runtime unavailable', { engine: 'codex' }, 409, 'MODEL_UNAVAILABLE', { engines: [] });
  await compatible('Cloud first-session refusal naming an available runtime', { engine: 'codex' }, 409, 'MODEL_UNAVAILABLE', {
    engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
  });
  await t.test('wiki chat requires a worktree, including a Git checkout on the selected machine', async sub => {
    const oldFlag = process.env.ORBIT_MULTI_MACHINE_READS;
    sub.after(() => {
      if (oldFlag === undefined) delete process.env.ORBIT_MULTI_MACHINE_READS;
      else process.env.ORBIT_MULTI_MACHINE_READS = oldFlag;
    });
    const controlService = baseline ? require(path.resolve(baseline, 'sessions/sessions.service')).SessionsService : SessionsService;
    const wikiChat = { spaceId: randomUUID(), clientTurnId: randomUUID(), wikiContext: null,
      repository: { repoUrl: 'https://github.com/example/repo', rootCommitSha: null } };
    const refused = async (service: SessionsService) => {
      const error = await service.create(ownerId, { workspaceId: workspace.id, prompt: 'Ask the wiki' }, { wikiChat })
        .then(() => null, (e: unknown) => e);
      assert.ok(error instanceof HttpException);
      assert.equal(error.getStatus(), 409);
      assert.match(error.message, /wiki chat/);
      return JSON.stringify(error.getResponse());
    };
    await db.workspace.update({ where: { id: workspace.id }, data: { enableWorktree: false } });
    process.env.ORBIT_MULTI_MACHINE_READS = 'false';
    const before = await refused(sessionsOn(controlService));
    process.env.ORBIT_MULTI_MACHINE_READS = 'true';
    assert.equal(await refused(sessionsOn()), before);
    await db.workspace.update({ where: { id: workspace.id }, data: { enableWorktree: true } });
    await db.workspaceMachine.update({ where: { id: first.id }, data: { workDirIsGit: false } });
    assert.equal(await refused(sessionsOn()), before);
    await db.workspaceMachine.update({ where: { id: first.id }, data: { workDirIsGit: null } });
  });
  await t.test('hard refusals leave both the session and trial consent untouched', async () => {
    assert.equal(await db.session.count({ where: { ownerId } }), 0);
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: ownerId } })).freeModelTrialConsentedAt, null);
  });
  const second = await attach(workspace.id, b.id, 1);
  const placed = async (dto: Record<string, unknown>, expected: typeof first) => {
    const reply = await post(selected, dto);
    assert.equal(reply.status, 201, reply.text);
    const row = await db.session.findUniqueOrThrow({ where: { id: toUuid(reply.json.id) } });
    assert.equal(row.workspaceMachineId, expected.id);
    assert.equal(row.assignedRunnerId, expected.runnerId);
    return row;
  };
  await t.test('sleeping Cloud with its own seed wins over a later online runner and receives demand', async sub => {
    await reset({ status: 'OFFLINE', engines: [{ engine: 'codex', installed: true, auth: 'yes' }] });
    await db.managedRunner.update({ where: { id: mapping.id }, data: { managementState: 'SLEEPING', initialProvider: 'codex' } });
    const before = await db.managedRunner.findUniqueOrThrow({ where: { id: mapping.id } });
    const resolved = await preview();
    assert.equal(resolved.status, 200, resolved.text);
    assert.equal(toUuid(resolved.json.machineId), first.id);
    const after = await db.managedRunner.findUniqueOrThrow({ where: { id: mapping.id } });
    assert.equal(after.managementState, before.managementState);
    assert.deepEqual(after.lastDemandAt, before.lastDemandAt);
    const row = await placed({}, first);
    assert.equal(row.engine, 'codex');
    // The HTTP fixture has no Cloud backend. Drive the same create with the production demand writer
    // and its gate enabled; the worker kick is the boundary before provisioning a real machine.
    const old = process.env.ORBIT_MULTI_MACHINE_READS;
    process.env.ORBIT_MULTI_MACHINE_READS = 'true';
    sub.after(() => {
      if (old === undefined) delete process.env.ORBIT_MULTI_MACHINE_READS;
      else process.env.ORBIT_MULTI_MACHINE_READS = old;
    });
    let kicks = 0;
    const demand = new ManagedRunnerDemandService(prisma, { enabled: true, problem: null }, {
      available: true, worker: { kick: () => { kicks++; } },
    } as unknown as ManagedRunnerRuntime);
    const sessions = sessionsOn(SessionsService, demand);
    const queued = await sessions.create(ownerId, { workspaceId: workspace.id, prompt: 'Wake the selected machine' });
    assert.equal(queued.assignedRunnerId, a.id);
    const awake = await db.managedRunner.findUniqueOrThrow({ where: { id: mapping.id } });
    assert.ok(awake.lastDemandAt);
    assert.equal(kicks, 1);
  });
  await t.test('a failed Cloud machine is hard only until its scheduled retry can bring it back', async () => {
    const lastError = { code: 'START_FAILED', message: 'Could not start', retryable: false };
    await db.managedRunner.update({ where: { id: mapping.id }, data: { managementState: 'FAILED', nextAttemptAt: null, lastError } });
    const refused = await post(selected, { machineId: first.id, engine: 'codex' });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, 'MANAGED_RUNNER_FAILED');
    assert.ok(refused.json.recovery);
    await placed({ engine: 'codex' }, second);
    await db.managedRunner.update({ where: { id: mapping.id }, data: {
      nextAttemptAt: new Date(Date.now() + 60_000), lastError: { ...lastError, retryable: true },
    } });
    await placed({ engine: 'codex' }, first);
  });
  await db.managedRunner.delete({ where: { id: mapping.id } });
  await t.test('single-machine runner spawn keeps its exact offline and disk refusal bodies', async () => {
    const target = await db.workspace.create({ data: { ownerId, runnerId: b.id, name: 'Spawn target' } });
    const machine = await attach(target.id, b.id, 0);
    const parent = await db.session.findFirstOrThrow({ where: { assignedRunnerId: a.id, ownerId } });
    const authorizer = new RunnerOrchestrationAuthorizer(db as unknown as PrismaService,
      createRunnerOrchestrationJwt(new ConfigService({ JWT_SECRET: secret })));
    const headers = { 'x-orbit-session-id': parent.id, 'x-orbit-session-token': await authorizer.issue(a.id, parent.id) };
    const spawn = (server: Apiserver) => call(server, 'POST', '/api/runner/sessions', secret + a.name,
      { workspaceId: target.id, prompt: 'Start the child', engine: 'codex' }, headers);
    await db.runner.update({ where: { id: b.id }, data: { status: 'OFFLINE', minFreeDiskMb: 100 } });
    for (const code of ['SESSION_RUNNER_OFFLINE', 'RUNNER_DISK_BELOW_FLOOR']) {
      if (code === 'RUNNER_DISK_BELOW_FLOOR') {
        await db.runner.update({ where: { id: b.id }, data: { status: 'ONLINE', lastHeartbeatAt: new Date() } });
        await db.workspace.update({ where: { id: target.id }, data: { workDirFreeBytes: 1n } });
        await db.workspaceMachine.update({ where: { id: machine.id }, data: { workDirFreeBytes: 1n } });
      }
      const legacy = await spawn(control);
      const current = await spawn(selected);
      assert.equal(legacy.status, 409, legacy.text);
      assert.equal(legacy.json.code, code);
      assert.equal(current.status, legacy.status);
      assert.equal(current.text, legacy.text);
      assert.equal(await db.session.count({ where: { parentSessionId: parent.id } }), 0);
      assert.equal((await db.session.findUniqueOrThrow({ where: { id: parent.id } })).rootSessionId, parent.rootSessionId);
    }
  });
  await t.test('an online first machine with 16 GiB free loses to a ready machine only while below Keep Free', async () => {
    await reset({ minFreeDiskMb: 20 * 1024 });
    await db.workspaceMachine.update({ where: { id: first.id }, data: {
      cloneState: 'READY', workDirFreeBytes: 16n * 1024n ** 3n,
    } });
    const lowDisk = await preview({ engine: 'codex' });
    assert.equal(lowDisk.status, 200, lowDisk.text);
    assert.equal(toUuid(lowDisk.json.machineId), second.id);
    assert.deepEqual(lowDisk.json.machines.map((m: { pass: number }) => m.pass), [3, 1]);
    const session = await placed({ engine: 'codex' }, second);
    const reason = "The checkout has less free disk space than the runner's Keep Free setting (20480 MiB).";
    assert.equal(lowDisk.json.machines[0].reason, reason);
    assert.deepEqual(session.skippedMachines, [
      { machineId: first.id, runnerId: a.id, name: 'First', reason },
    ]);

    await reset({ minFreeDiskMb: 10 * 1024 });
    assert.equal((await placed({ engine: 'codex' }, first)).skippedMachines, null);
    const detail = await call(selected, 'GET', '/api/sessions/' + uuidToBase62(session.id), login);
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.json.skippedMachines[0].machineId, uuidToBase62(first.id));
    assert.equal(detail.json.skippedMachines[0].reason, reason, 'the record survives the change in readiness');
    await db.workspaceMachine.update({ where: { id: first.id }, data: {
      cloneState: null, workDirFreeBytes: null,
    } });
  });
  await t.test('runner session creation pins an AUTO machine and refuses low disk or MANUAL without falling back', async () => {
    await reset({ minFreeDiskMb: 20 * 1024 });
    await db.runner.update({ where: { id: b.id }, data: { lastHeartbeatAt: new Date() } });
    await db.workspaceMachine.update({ where: { id: first.id }, data: { workDirFreeBytes: 16n * 1024n ** 3n } });
    const parent = await placed({ machineId: second.id, engine: 'codex' }, second);
    const authorizer = new RunnerOrchestrationAuthorizer(prisma,
      createRunnerOrchestrationJwt(new ConfigService({ JWT_SECRET: secret })));
    const headers = { 'x-orbit-session-id': parent.id, 'x-orbit-session-token': await authorizer.issue(b.id, parent.id) };
    const request = (machineId?: string) => call(selected, 'POST', '/api/runner/sessions', secret + b.name,
      body({ machineId, engine: 'codex' }), headers);

    const lowDisk = await request(uuidToBase62(first.id));
    assert.equal(lowDisk.status, 409, lowDisk.text);
    assert.equal(lowDisk.json.code, 'RUNNER_DISK_BELOW_FLOOR');
    assert.match(lowDisk.json.message, /runner "First".*Keep Free/);
    assert.equal(await db.session.count({ where: { parentSessionId: parent.id } }), 0);

    const auto = await request();
    assert.equal(auto.status, 201, auto.text);
    assert.equal(auto.json.workspaceMachineId, uuidToBase62(second.id));
    assert.equal(auto.json.skippedMachines[0].machineId, uuidToBase62(first.id));
    assert.match(auto.json.skippedMachines[0].reason, /runner "First".*Keep Free/);

    await reset({ minFreeDiskMb: 10 * 1024 });
    await db.workspaceMachine.update({ where: { id: first.id }, data: { workDirFreeBytes: null } });
    const picked = await request(uuidToBase62(second.id));
    assert.equal(picked.status, 201, picked.text);
    assert.equal(picked.json.workspaceMachineId, uuidToBase62(second.id));
    assert.equal(picked.json.skippedMachines, undefined);
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: toUuid(picked.json.id) } })).assignedRunnerId, b.id);

    await db.workspaceMachine.update({ where: { id: second.id }, data: { schedulingMode: 'MANUAL' } });
    const manual = await request(uuidToBase62(second.id));
    assert.equal(manual.status, 409, manual.text);
    assert.equal(manual.json.code, 'MACHINE_MANUAL_ONLY');
    assert.match(manual.json.message, /Second is set to manual-only/);
    assert.equal(await db.session.count({ where: { parentSessionId: parent.id } }), 2);
    await db.workspaceMachine.update({ where: { id: second.id }, data: { schedulingMode: 'AUTO' } });
  });
  await t.test('live presence picks B when A is offline, and uses B’s environment for signed-out Claude', async () => {
    await reset({ status: 'OFFLINE' });
    await db.runner.update({ where: { id: b.id }, data: { lastHeartbeatAt: null, engines: signedOut('claude') } });
    await db.runnerPresence.create({ data: { runnerId: b.id, linkState: 'HTTP', lastBeatAt: new Date() } });
    await db.workspaceMachine.update({ where: { id: second.id }, data: { env: { ANTHROPIC_API_KEY: 'local-env' } } });
    await placed({ engine: 'claude' }, second);
  });
  await t.test('default preview and both workspace reads choose the later ready machine without starting a session', async () => {
    const count = await db.session.count({ where: { ownerId } });
    const resolved = await preview();
    const list = await call(selected, 'GET', '/api/workspaces', login);
    const detail = await call(selected, 'GET', workspaceRoute, login);
    for (const reply of [resolved, list, detail]) assert.equal(reply.status, 200, reply.text);
    const id = uuidToBase62(second.id);
    assert.equal(resolved.json.machineId, id);
    assert.equal(resolved.json.runnerId, uuidToBase62(b.id));
    assert.deepEqual(resolved.json.machines.map((m: { pass: number }) => m.pass), [3, 1]);
    assert.equal(list.json.find((w: { id: string }) => w.id === uuidToBase62(workspace.id)).recommendedMachineId, id);
    assert.equal(detail.json.recommendedMachineId, id);
    assert.equal(await db.session.count({ where: { ownerId } }), count);
    await placed({}, second);

    if (!baseline) {
      const legacy = await preview({}, control);
      assert.equal(legacy.status, 200, legacy.text);
      assert.equal(legacy.json.runnerId, uuidToBase62(a.id));
      const created = await post(control, {});
      assert.equal(created.status, 201, created.text);
      const session = await db.session.findUniqueOrThrow({ where: { id: toUuid(created.json.id) } });
      assert.equal(session.assignedRunnerId, a.id);
      assert.equal(toUuid(legacy.json.machineId), session.workspaceMachineId);
    }
  });
  await t.test('cloning alone beats offline, disk shortage and failed clone preserve the first queueable candidate', async () => {
    await db.workspaceMachine.update({ where: { id: second.id }, data: { cloneState: 'CLONING' } });
    const cloning = await preview({ engine: 'claude' });
    assert.equal(cloning.status, 200, cloning.text);
    assert.deepEqual(cloning.json.machines.map((m: { pass: number }) => m.pass), [3, 2]);
    assert.equal(toUuid(cloning.json.machineId), (await placed({ engine: 'claude' }, second)).workspaceMachineId);
    await db.runner.update({ where: { id: b.id }, data: { minFreeDiskMb: 100 } });
    await db.workspaceMachine.update({ where: { id: second.id }, data: { workDirFreeBytes: 1n } });
    await placed({ engine: 'claude' }, first);
    await db.workspaceMachine.update({ where: { id: second.id }, data: { cloneState: 'FAILED', workDirFreeBytes: null } });
    await placed({ engine: 'claude' }, first);
    await db.workspaceMachine.update({ where: { id: second.id }, data: { cloneState: null, env: Prisma.DbNull } });
  });
  await t.test('each machine is checked against its own account, pause, quota and model catalog', async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    await reset({ accountPauses: { codex: { default: until } } });
    const account = '3fa91c2e';
    await db.runner.update({ where: { id: b.id }, data: { defaultRemoved: ['codex'], engines: [{
      engine: 'codex', installed: true, auth: 'yes', accounts: [
        { id: 'default', home: '/home/runner/.codex', codexHome: '/home/runner/.codex', auth: 'yes' },
        { id: account, name: 'Work', home: '/home/runner/.orbit/codex-accounts/' + account, auth: 'yes' },
      ],
    }] } });
    assert.equal((await placed({ engine: 'codex' }, second)).codexAccount, account);
    await reset({ accountPauses: Prisma.DbNull, planUsage: { codex: {
      provider: 'codex', primary: { utilization: 100, resetsAt: until },
    } } });
    await placed({ engine: 'codex' }, second);
    await reset({ planUsage: Prisma.DbNull, modelCatalog: { codex: [{ value: 'model-a' }] } });
    await db.runner.update({ where: { id: b.id }, data: { modelCatalog: { codex: [{ value: 'model-b' }] } } });
    for (const [model, expected] of [['model-b', second], ['absent-everywhere', first]] as const) {
      const dto = { engine: 'codex', provider: 'codex', model };
      const reply = await preview(dto);
      assert.equal(reply.status, 200, reply.text);
      const session = await placed(dto, expected);
      assert.equal(toUuid(reply.json.machineId), session.workspaceMachineId);
      assert.equal(toUuid(reply.json.runnerId), session.assignedRunnerId);
    }
  });
  await t.test('fork creation follows its snapshot runner and refuses a detached fork machine', async () => {
    const parent = await db.session.findFirstOrThrow({ where: { ownerId, assignedRunnerId: b.id } });
    const fork = await db.task.create({ data: {
      ownerId, creatorId: ownerId, creatorType: 'USER', title: 'Fork on Second', assigneeId: workspace.id, completionCriterion: 'EVIDENCE_JUDGMENT',
      forkSessionId: parent.id, forkRunnerId: b.id, forkSha: 'a'.repeat(40), forkBaseHead: 'a'.repeat(40),
      forkIncludesUncommitted: false,
    } });
    const forked = await placed({ engine: 'codex', taskId: fork.id }, second);
    assert.equal(forked.sourceKind, 'SESSION_FORK');
    const redirectsFork = { engine: 'codex', taskId: fork.id, assignedRunnerId: a.id };
    const legacy = await post(control, redirectsFork);
    assert.equal(legacy.status, 409, legacy.text);
    assert.equal(legacy.json.code, 'FORK_SOURCE_NOT_REACHABLE');
    assert.equal((await post(selected, redirectsFork)).text, legacy.text);
    await db.workspaceMachine.update({ where: { id: second.id }, data: { deletedAt: new Date() } });
    const refused = await post(selected, { engine: 'codex', taskId: fork.id });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, 'FORK_RUNNER_NOT_ATTACHED');
    await db.workspaceMachine.update({ where: { id: second.id }, data: { deletedAt: null } });
  });
  await t.test('an empty workspace resolves the managed seed on the second machine independently', async () => {
    const empty = await db.workspace.create({ data: { ownerId, name: 'Independent seed', runnerId: a.id } });
    await attach(empty.id, a.id, 0);
    const cloud = await attach(empty.id, b.id, 1);
    await reset({ engines: signedOut('claude') });
    const managed = await db.managedRunner.create({ data: { ownerId, runnerId: b.id, initialProvider: 'codex',
      managementState: 'READY', clusterKey: 'selection', namespace: 'selection', pvcName: 'mr-data-' + b.id } });
    const chosen = await placed({ workspaceId: empty.id }, cloud);
    assert.equal(chosen.engine, 'codex');
    await db.managedRunner.delete({ where: { id: managed.id } });
  });
  await t.test('all hard refusals preserve the first actionable response and explain both machines', async () => {
    await reset({ engines: signedOut('claude') });
    await db.runner.update({ where: { id: b.id }, data: { region: freshRegion(), capabilities: ['claude-region/v1'] } });
    const reply = await post(selected, { engine: 'claude' });
    assert.equal(reply.status, 409, reply.text);
    assert.equal(reply.json.error, 'NO_MATCHING_MACHINE');
    assert.equal((await preview({ engine: 'claude' })).text, reply.text);
    assert.equal(reply.json.code, 'ENGINE_SIGNED_OUT');
    assert.ok(reply.json.recovery);
    assert.equal(reply.json.action, reply.json.requiredAction);
    assert.deepEqual(reply.json.machines.map((m: { machineId: string; code: string }) => [toUuid(m.machineId), m.code]), [
      [first.id, 'ENGINE_SIGNED_OUT'], [second.id, 'CLAUDE_REGION_UNSUPPORTED'],
    ]);
  });
  await t.test('explicit picks, MANUAL, absent and mismatched attachments', async () => {
    await reset();
    await db.workspaceMachine.updateMany({ where: { workspaceId: workspace.id }, data: { schedulingMode: 'MANUAL' } });
    assert.equal((await post(selected, { engine: 'codex' })).json.code, 'WORKSPACE_NO_MACHINE');
    const unavailable = await preview({ engine: 'codex' });
    assert.equal(unavailable.status, 409, unavailable.text);
    assert.equal(unavailable.json.code, 'WORKSPACE_NO_MACHINE');
    const detail = await call(selected, 'GET', workspaceRoute, login);
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.json.recommendedMachineId, null);
    await placed({ machineId: second.id, engine: 'codex' }, second);
    await placed({ assignedRunnerId: a.id, engine: 'codex' }, first);
    const minted = await call(selected, 'POST', '/api/runner/service-tokens', secret + a.name, {
      scopes: ['session:create'], workspaceId: workspace.id, ttlSeconds: 3600,
    });
    assert.equal(minted.status, 201, minted.text);
    const agent = await call(selected, 'POST', '/api/runner/sessions', minted.json.token, body({ machineId: first.id, engine: 'codex' }));
    assert.equal(agent.status, 409, agent.text);
    assert.equal(agent.json.code, 'MACHINE_MANUAL_ONLY');
    const other = await db.workspace.create({ data: { ownerId, runnerId: b.id, name: 'Other' } });
    const foreign = await attach(other.id, b.id, 0);
    for (const pin of [{ machineId: foreign.id }, { assignedRunnerId: randomUUID() }, { machineId: first.id, assignedRunnerId: b.id }]) {
      const reply = await post(selected, pin);
      assert.equal(reply.status, 409);
      assert.equal(reply.json.code, 'RUNNER_NOT_ATTACHED');
    }
    await db.workspaceMachine.update({ where: { id: second.id }, data: { deletedAt: new Date() } });
    assert.equal((await post(selected, { machineId: second.id })).json.code, 'RUNNER_NOT_ATTACHED');
  });
  await t.test('a full first machine sends a new session to the next machine only when it runs the same model', async () => {
    const online = (name: string) => db.runner.create({ data: {
      ownerId, name, tokenHash: sha256(secret + name), status: 'ONLINE', lastHeartbeatAt: new Date(),
      maxConcurrent: 1, runtimeDefaultModels: { codex: 'model-x' },
    } });
    const c = await online('Third');
    const d = await online('Fourth');
    const pair = await db.workspace.create({ data: { ownerId, runnerId: c.id, name: 'Overflow' } });
    const third = await attach(pair.id, c.id, 0);
    const fourth = await attach(pair.id, d.id, 1);
    const dto = { workspaceId: pair.id, engine: 'codex' };
    const full = { machineId: third.id, runnerId: c.id, name: 'Third', reason: 'All of its slots are busy.', fullSlots: 1 };
    const waits = (reason: string) => [full, { machineId: fourth.id, runnerId: d.id, name: 'Fourth', reason }];
    const lands = async (expected: typeof third, skipped: object[] | null) => {
      const resolved = await call(selected, 'POST', '/api/workspaces/' + uuidToBase62(pair.id) + '/resolve-machine', login, dto);
      assert.equal(resolved.status, 200, resolved.text);
      assert.equal(toUuid(resolved.json.machineId), expected.id);
      // The preview says the first machine is full only when the session would wait behind it.
      const waiting = expected.id === third.id && skipped !== null;
      assert.equal(resolved.json.full?.total ?? null, waiting ? 1 : null, resolved.text);
      if (waiting) assert.ok(resolved.json.full.busy + resolved.json.full.waiting >= 1, resolved.text);
      assert.deepEqual((await placed(dto, expected)).skippedMachines, skipped);
    };
    await lands(third, null);
    // Third's one slot is now taken by the session queued on it: the next one starts on Fourth instead.
    await lands(fourth, [full]);
    // Both full: wait on the first machine, as before, and record why Fourth could not take it.
    await lands(third, waits('All of its slots are busy.'));
    await db.runner.update({ where: { id: d.id }, data: { maxConcurrent: 5, runtimeDefaultModels: { codex: 'model-y' } } });
    await lands(third, waits('It would run a different model than the first machine.'));
    await db.runner.update({ where: { id: d.id }, data: { runtimeDefaultModels: { codex: 'model-x' } } });
    await lands(fourth, [full]);
    await db.runner.update({ where: { id: d.id }, data: { status: 'OFFLINE', lastHeartbeatAt: null } });
    await lands(third, waits('The runner is offline.'));
    await db.runner.update({ where: { id: d.id }, data: { status: 'ONLINE', lastHeartbeatAt: new Date() } });
    // An owner's explicit pick of the full machine stays there.
    await placed({ ...dto, machineId: third.id }, third);

    // A task's run is placed the same way, and its session keeps the placement's record: the run's plan names the
    // machine, so the create alone would read as an explicit pick and record nothing.
    const runTask = async (expected: typeof third, skipped: object[]) => {
      const task = await db.task.create({ data: {
        ownerId, assigneeId: pair.id, title: 'Overflow task ' + randomUUID(), creatorType: 'USER', creatorId: ownerId, engine: 'codex',
        completionCriterion: 'EVIDENCE_JUDGMENT',
      } });
      const ran = await call(selected, 'POST', '/api/tasks/' + uuidToBase62(task.id) + '/execute', login, {});
      assert.ok(ran.status === 200 || ran.status === 201, ran.text);
      const run = await db.session.findFirstOrThrow({ where: { taskId: task.id } });
      assert.equal(run.workspaceMachineId, expected.id);
      assert.deepEqual(run.skippedMachines, skipped);
    };
    // Fourth (5 slots, 2 queued) has room: the run starts there and says Third was full.
    await runTask(fourth, [full]);
    // Fourth full too: the run waits on Third and records why Fourth could not take it.
    await db.runner.update({ where: { id: d.id }, data: { maxConcurrent: 3 } });
    await runTask(third, waits('All of its slots are busy.'));
  });
  await t.test('project remote missing on a machine falls through, refuses when missing on all, and allows unknown', async sub => {
    const oldFlag = process.env.ORBIT_MULTI_MACHINE_READS;
    process.env.ORBIT_MULTI_MACHINE_READS = 'true';
    sub.after(() => {
      if (oldFlag === undefined) delete process.env.ORBIT_MULTI_MACHINE_READS;
      else process.env.ORBIT_MULTI_MACHINE_READS = oldFlag;
    });
    const online = (name: string) => db.runner.create({ data: {
      ownerId, name, tokenHash: sha256(secret + name), status: 'ONLINE', lastHeartbeatAt: new Date(),
      maxConcurrent: 5, runtimeDefaultModels: { codex: 'model-x' },
    } });
    const r1 = await online('RemoteFirst');
    const r2 = await online('RemoteSecond');
    const ws = await db.workspace.create({ data: { ownerId, runnerId: r1.id, name: 'RemoteCheck' } });
    const m1 = await attach(ws.id, r1.id, 0);
    const m2 = await attach(ws.id, r2.id, 1);
    const project = await db.project.create({ data: {
      ownerId, title: 'Remote Check Project', status: 'OPEN',
    } });
    await db.projectCodebase.create({ data: {
      ownerId, projectId: project.id, canonicalRepoUrl: 'https://github.com/acme/widgets',
      remoteName: 'origin', refAuthority: 'REMOTE', upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main',
    } });
    const task = await db.task.create({ data: {
      ownerId, creatorType: 'USER', creatorId: ownerId, completionCriterion: 'EVIDENCE_JUDGMENT',
      projectId: project.id, assigneeId: ws.id, title: 'Remote check task',
      description: 'Check remote', status: 'OPEN',
    } });

    const createForTask = () => sessionsOn().create(ownerId, {
      workspaceId: ws.id, taskId: task.id, prompt: 'Work here', engine: 'codex',
    });

    // 1. Missing on first machine, present on second -> starts on second.
    await db.workspaceMachine.update({ where: { id: m1.id }, data: { gitRemotes: {} } });
    await db.workspaceMachine.update({ where: { id: m2.id }, data: { gitRemotes: { origin: 'https://github.com/acme/widgets.git' } } });
    const onSecond = await createForTask();
    const secondRow = await db.session.findUniqueOrThrow({ where: { id: onSecond.id } });
    assert.equal(secondRow.workspaceMachineId, m2.id);

    // 2. Missing on all machines -> refused 409, no new session row, task still OPEN.
    const countBefore = await db.session.count({ where: { taskId: task.id } });
    await db.workspaceMachine.update({ where: { id: m2.id }, data: { gitRemotes: {} } });
    const refused = await createForTask().then(() => null, (e: unknown) => e);
    assert.ok(refused instanceof HttpException, `expected HttpException, got ${String(refused)}`);
    assert.equal(refused.getStatus(), 409);
    assert.equal((refused.getResponse() as { code?: string }).code, 'SOURCE_REMOTE_MISSING');
    assert.equal(await db.session.count({ where: { taskId: task.id } }), countBefore);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status, 'OPEN');

    // 3. Unknown on first machine (null) -> starts on first.
    const task2 = await db.task.create({ data: {
      ownerId, creatorType: 'USER', creatorId: ownerId, completionCriterion: 'EVIDENCE_JUDGMENT',
      projectId: project.id, assigneeId: ws.id, title: 'Remote check task 2',
      description: 'Check unknown remote', status: 'OPEN',
    } });
    await db.workspaceMachine.update({ where: { id: m1.id }, data: { gitRemotes: Prisma.DbNull } });
    const onUnknown = await sessionsOn().create(ownerId, {
      workspaceId: ws.id, taskId: task2.id, prompt: 'Work here', engine: 'codex',
    });
    const unknownRow = await db.session.findUniqueOrThrow({ where: { id: onUnknown.id } });
    assert.equal(unknownRow.workspaceMachineId, m1.id);
  });
  await t.test('project source placement skips non-git folders and allows unknown probes and codeless tasks', async () => {
    const r1 = await runner('SourceFirst');
    const r2 = await runner('SourceSecond');
    const ws = await db.workspace.create({ data: { ownerId, runnerId: r1.id, name: 'SourceCheck' } });
    const m1 = await attach(ws.id, r1.id, 0);
    const m2 = await attach(ws.id, r2.id, 1);
    const project = await db.project.create({ data: { ownerId, title: 'Source Check Project', status: 'OPEN' } });
    await db.projectCodebase.create({ data: {
      ownerId, projectId: project.id, canonicalRepoUrl: 'https://github.com/acme/widgets',
      remoteName: 'origin', refAuthority: 'REMOTE', upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main',
    } });
    const newTask = (codeless = false, pinnedRevision: string | null = null) => db.task.create({ data: {
      ownerId, creatorType: 'USER', creatorId: ownerId, completionCriterion: 'EVIDENCE_JUDGMENT',
      projectId: project.id, assigneeId: ws.id, title: 'Source check ' + randomUUID(), engine: 'codex', codeless, pinnedRevision,
    } });
    const probe = (id: string, isGit: boolean | null) => db.workspaceMachine.update({
      where: { id }, data: { workDirExists: true, workDirIsGit: isGit },
    });
    const run = async (expected: string, codeless = false) => {
      const task = await newTask(codeless);
      const reply = await call(selected, 'POST', '/api/tasks/' + uuidToBase62(task.id) + '/execute', login, {});
      assert.ok(reply.status === 200 || reply.status === 201, reply.text);
      const session = await db.session.findFirstOrThrow({ where: { taskId: task.id } });
      assert.equal(session.workspaceMachineId, expected);
    };
    await probe(m1.id, false);
    await probe(m2.id, true);
    await run(m2.id);

    // No machine has a checkout: an ordinary task runs in the folder, and one that names a commit is refused.
    await probe(m2.id, false);
    await run(m1.id);
    const task = await newTask(false, 'a'.repeat(40));
    const refused = await call(selected, 'POST', '/api/tasks/' + uuidToBase62(task.id) + '/execute', login, {});
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json.code, 'SOURCE_WORK_DIR_NOT_GIT');
    assert.match(refused.json.message, /SourceFirst/);
    assert.match(refused.json.message, /\/repo/);
    assert.match(refused.json.message, /Clone the project repository/);
    assert.equal(await db.session.count({ where: { taskId: task.id } }), 0);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status, 'OPEN');

    await run(m1.id, true);
    await probe(m1.id, null);
    await run(m1.id);
    // A known missing remote still has its own refusal, and falls through independently.
    await probe(m1.id, true);
    await probe(m2.id, true);
    await db.workspaceMachine.update({ where: { id: m1.id }, data: { gitRemotes: {} } });
    await run(m2.id);
  });
  // A folder holding several repositories, in a project bound to the one its workspace's old Repository URL named:
  // that binding is read as none (LIVE_BINDING_WHERE), so its tasks start in the folder.
  await t.test('a project whose folder is not a git repository starts its tasks there, whatever it was bound to', async () => {
    const r = await runner('ParentFolder');
    const ws = await db.workspace.create({ data: { ownerId, runnerId: r.id, name: 'ParentFolder' } });
    const machine = await attach(ws.id, r.id, 0);
    const probed = { workDirExists: true, workDirIsGit: false };
    await db.workspaceMachine.update({ where: { id: machine.id }, data: probed });
    await db.workspace.update({ where: { id: ws.id }, data: probed });
    const project = await db.project.create({ data: {
      ownerId, title: 'Parent Folder Project', status: 'OPEN', coordinatorWorkspaceId: ws.id,
    } });
    const codebase = await db.projectCodebase.create({ data: {
      ownerId, projectId: project.id, canonicalRepoUrl: 'https://github.com/acme/docs',
      remoteName: 'origin', refAuthority: 'REMOTE', upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main',
    } });
    const execute = async () => {
      const task = await db.task.create({ data: {
        ownerId, creatorType: 'USER', creatorId: ownerId, completionCriterion: 'EVIDENCE_JUDGMENT',
        projectId: project.id, assigneeId: ws.id, title: 'Parent folder ' + randomUUID(), engine: 'codex',
      } });
      const reply = await call(selected, 'POST', '/api/tasks/' + uuidToBase62(task.id) + '/execute', login, {});
      return { reply, session: await db.session.findFirst({ where: { taskId: task.id } }) };
    };
    const started = await execute();
    assert.ok(started.reply.status === 200 || started.reply.status === 201, started.reply.text);
    assert.equal(started.session?.workspaceMachineId, machine.id);
    assert.equal(started.session?.sourceState, 'UNBOUND');

    // With integrationStartedAt set the binding is in force under LIVE_BINDING_WHERE; offProjectCodebase finds
    // no git checkout on any of the workspace's machines, so the run resolves UNBOUND in that folder.
    await db.projectCodebase.update({ where: { id: codebase.id }, data: { integrationStartedAt: new Date() } });
    const stillUnbound = await execute();
    assert.ok(stillUnbound.reply.status === 200 || stillUnbound.reply.status === 201, stillUnbound.reply.text);
    assert.equal(stillUnbound.session?.workspaceMachineId, machine.id);
    assert.equal(stillUnbound.session?.sourceState, 'UNBOUND');
    assert.match(stillUnbound.session?.sourceReason ?? '', /not a git checkout on any of its machines/);
  });

});
