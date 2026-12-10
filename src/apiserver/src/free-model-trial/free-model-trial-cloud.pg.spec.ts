/**
 * The Cloud switch of the OpenCode free-model trial (ORBIT_OPENCODE_FREE_TRIAL_CLOUD, free-model-trial-cloud-switch.ts)
 * over a managed runner whose only engine is OpenCode, with nothing signed in and no key: the manager on the test's
 * clock over the fake cluster, as managed-runner-sign-in.pg.spec.ts (C) drives it, and the eligibility read
 * (freeModelTrialEligibility) and the first-session check (assertManagedFirstSessionRuntime) over the rows it leaves.
 *
 *   1. off — unset, then explicitly `false` — nothing changes: MODEL_UNAVAILABLE, not READY, no initial provider;
 *      the eligibility read answers MANAGED_RUNNER; a trial session is refused like any other;
 *   2. on: READY at the next pass, recording OpenCode (MANAGED_TRIAL_SUPPLY) as its initial provider; the
 *      eligibility read answers eligible; a free-trial session on OpenCode is taken, and a session that is not a
 *      trial is still refused MODEL_UNAVAILABLE, on OpenCode and on every login engine;
 *   3. on, for an owner with a key of their own: READY on the key, not on the trial, and not eligible (MODEL_KEY);
 *   4. turned off again: the eligibility read answers MANAGED_RUNNER and a trial session is refused.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/free-model-trial/free-model-trial-cloud.pg.spec.ts
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { ConflictException } from '@nestjs/common';
import { MODEL_UNAVAILABLE, OPENCODE_FREE_DEFAULT_MODEL } from '@orbit/shared';
import type { ManagedRunner, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { ManagedRunnerManager } from '../managed-runners/managed-runner-manager';
import type { ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import { MANAGED_TRIAL_SUPPLY, assertManagedFirstSessionRuntime } from '../managed-runners/managed-runner-supply';
import { ManagedRunnerWorker } from '../managed-runners/managed-runner-worker';
import { ManagedRunnerService } from '../managed-runners/managed-runner.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { installManagedRunnerAdmission } from '../test-support/managed-runner-admission.fixture';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { lastProviderByWorkspace } from '../workspaces/workspace-provider';
import { freeModelTrialEligibility } from './free-model-trial';
import { OPENCODE_FREE_TRIAL_CLOUD_ENV } from './free-model-trial-cloud-switch';

const PG_URL = process.env.COORDINATOR_PG_URL;
const quiet = { warn: () => undefined, error: () => undefined, log: () => undefined };

const engine = (name: string, change: Record<string, unknown> = {}) => ({ engine: name, installed: true, auth: 'yes', ...change });
/** The managed image's report with nothing signed in: Claude Code signed out, Codex's probe without an answer, OpenCode. */
const NOTHING_SIGNED_IN = [engine('claude', { auth: 'no' }), engine('codex', { auth: 'unknown' }), engine('opencode', { auth: 'unknown' })];

const refused = (error: unknown) =>
  error instanceof ConflictException && (error.getResponse() as { code: string }).code === MODEL_UNAVAILABLE;

test('the Cloud free-model trial switch: off changes nothing; on, a runner with only OpenCode is READY for trial sessions alone', {
  skip: !PG_URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = PG_URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const saved = process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV];
  // As it ships: unset.
  delete process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV];
  t.after(async () => {
    if (saved === undefined) delete process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV];
    else process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV] = saved;
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const setSwitch = (value: string | undefined) => {
    if (value === undefined) delete process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV];
    else process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV] = value;
  };

  const RUN = randomUUID().slice(0, 8);
  let accounts = 0;
  const profile = testManagedRunnerProfile();
  const fake = installManagedRunnerAdmission(new FakeKubeCluster(profile.kubernetes.namespace), db as unknown as PrismaService, profile);
  const clock = { ms: Date.parse('2026-12-03T08:00:00.000Z') };
  const now = () => new Date(clock.ms);
  const manager = new ManagedRunnerManager(db as unknown as PrismaService, fake.client(), profile, { holder: 'trial-clock', now, random: () => 0.5, log: quiet });
  const runtime: ManagedRunnerRuntime = { available: true, profile, manager, worker: new ManagedRunnerWorker(manager, 60_000, quiet) };
  const service = new ManagedRunnerService(db as unknown as PrismaService, { enabled: true, problem: null }, runtime);

  const mappingOf = async (ownerId: string): Promise<ManagedRunner> => (await db.managedRunner.findUnique({ where: { ownerId } }))!;
  /** An account given its managed runner at sign-in, brought up to a running instance that has not reported yet. */
  async function cloudAccount(label: string): Promise<{ id: string; mapping: ManagedRunner; pass: () => Promise<string>; beat: () => Promise<unknown> }> {
    const email = `free-trial-cloud-${label}-${RUN}-${(accounts += 1)}@example.invalid`;
    const user = await db.user.create({ data: { email, name: label } });
    await service.signedIn({ id: user.id });
    const mapping = await mappingOf(user.id);
    const pass = () => manager.reconcile(mapping.id);
    for (let i = 0; i < 4 && !(await mappingOf(user.id)).podUid; i += 1) await pass();
    assert.ok((await mappingOf(user.id)).podUid, 'an instance was made');
    const beat = () => db.runner.update({
      where: { id: mapping.runnerId },
      data: { status: 'ONLINE', lastHeartbeatAt: now(), engines: NOTHING_SIGNED_IN as never, capabilities: ['provider:opencode'] },
    });
    return { id: user.id, mapping, pass, beat };
  }
  const runnerRow = (runnerId: string) =>
    db.runner.findUniqueOrThrow({ where: { id: runnerId }, select: { engines: true, defaultRemoved: true, capabilities: true } });
  const firstSession = async (runnerId: string, runtimeName: string, freeTrial: boolean) =>
    assertManagedFirstSessionRuntime(db as unknown as PrismaService, {
      runnerId, runtime: runtimeName, bringsOwnCredentials: false, freeTrial, runner: await runnerRow(runnerId),
    });

  let trialOwner: Awaited<ReturnType<typeof cloudAccount>> | undefined;

  await t.test('1. off — unset, then false: MODEL_UNAVAILABLE, not eligible, a trial session refused', async () => {
    const owner = await cloudAccount('off');
    for (const value of [undefined, 'false']) {
      setSwitch(value);
      clock.ms += 1_000;
      await owner.beat();
      assert.equal(await owner.pass(), 'WAITING', `${value}: still waiting`);
      const waiting = await mappingOf(owner.id);
      assert.equal(waiting.managementState, 'STARTING', `${value}: not READY`);
      assert.equal((waiting.lastError as { code: string }).code, MODEL_UNAVAILABLE);
      assert.equal(waiting.initialProvider, null);
      assert.equal((await service.status(owner.id)).reason?.code, MODEL_UNAVAILABLE);
      assert.deepEqual(await freeModelTrialEligibility(db, owner.id, owner.mapping.runnerId), { eligible: false, reason: 'MANAGED_RUNNER' });
      await assert.rejects(firstSession(owner.mapping.runnerId, 'opencode', true), refused, `${value}: a trial session`);
      await assert.rejects(firstSession(owner.mapping.runnerId, 'claude', false), refused, `${value}: a Claude Code session`);
    }
    trialOwner = owner;
  });

  await t.test('2. on: READY recording the trial supply, eligible, and only a trial session is taken', async () => {
    const owner = trialOwner!;
    setSwitch('true');
    clock.ms += 1_000;
    await owner.beat();
    assert.equal(await owner.pass(), 'READY', 'READY at the next pass, with no retry');
    const ready = await mappingOf(owner.id);
    assert.equal(ready.managementState, 'READY');
    assert.equal(ready.initialProvider, MANAGED_TRIAL_SUPPLY);
    assert.equal(ready.initialProvider, 'opencode');
    assert.equal(ready.lastError, null);
    assert.deepEqual(await freeModelTrialEligibility(db, owner.id, owner.mapping.runnerId), { eligible: true, reason: null });

    await firstSession(owner.mapping.runnerId, 'opencode', true);
    for (const name of ['opencode', 'claude', 'codex', 'kimi']) {
      await assert.rejects(firstSession(owner.mapping.runnerId, name, false), refused, `a session on ${name} that is not a trial`);
    }
  });

  await t.test("3. on, for an owner with a key of their own: READY on the key, not the trial; not eligible", async () => {
    setSwitch('true');
    const owner = await cloudAccount('key');
    const key = await db.modelProvider.create({
      data: {
        slug: `free-trial-cloud-key-${RUN}`, label: 'DeepSeek', runtime: 'claude', presetSlug: 'deepseek',
        baseUrl: 'https://api.deepseek.com/anthropic', apiKeyEnc: 'iv:tag:ct', ownerId: owner.id, enabled: true,
      },
    });
    clock.ms += 1_000;
    await owner.beat();
    assert.equal(await owner.pass(), 'READY');
    assert.equal((await mappingOf(owner.id)).initialProvider, key.slug, 'a real model comes first');
    assert.deepEqual(await freeModelTrialEligibility(db, owner.id, owner.mapping.runnerId), { eligible: false, reason: 'MODEL_KEY' });
  });

  await t.test('4. turned off again: not eligible, and a trial session is refused', async () => {
    const owner = trialOwner!;
    setSwitch(undefined);
    assert.deepEqual(await freeModelTrialEligibility(db, owner.id, owner.mapping.runnerId), { eligible: false, reason: 'MANAGED_RUNNER' });
    await assert.rejects(firstSession(owner.mapping.runnerId, 'opencode', true), refused);
  });

  await t.test('5. preparing runner (no heartbeat yet): seeds OpenCode free model, eligible and queueable while Cloud trial is on; strict after heartbeat', async () => {
    const fresh = await cloudAccount('preparing');
    const ws = await db.workspace.create({
      data: { ownerId: fresh.id, runnerId: fresh.mapping.runnerId, name: `test-${RUN}`, workDir: '/home/orbit/test' },
      select: { id: true },
    });
    setSwitch('false');
    assert.equal((await lastProviderByWorkspace(db, [ws.id])).get(ws.id), undefined, 'off: falls back to floor');
    assert.equal((await service.status(fresh.id)).firstSessionProvider, null, 'off: no firstSessionProvider');
    assert.deepEqual(await freeModelTrialEligibility(db, fresh.id, fresh.mapping.runnerId, { env: {} }), {
      eligible: false,
      reason: 'MANAGED_RUNNER',
    });
    await assert.rejects(firstSession(fresh.mapping.runnerId, 'opencode', true), refused, 'off: Preparing trial refused');

    setSwitch('true');
    assert.deepEqual((await lastProviderByWorkspace(db, [ws.id])).get(ws.id), {
      engine: 'opencode',
      provider: 'opencode',
      providerBuiltin: true,
      model: OPENCODE_FREE_DEFAULT_MODEL,
    });
    assert.equal((await service.status(fresh.id)).firstSessionProvider, MANAGED_TRIAL_SUPPLY);
    assert.deepEqual(await freeModelTrialEligibility(db, fresh.id, fresh.mapping.runnerId, { env: {} }), {
      eligible: true,
      reason: null,
    });
    await firstSession(fresh.mapping.runnerId, 'opencode', true);
    await assert.rejects(firstSession(fresh.mapping.runnerId, 'opencode', false), refused, 'non-trial OpenCode still refused while Preparing');
    await assert.rejects(firstSession(fresh.mapping.runnerId, 'claude', false), refused, 'Claude without key still refused while Preparing');
    assert.deepEqual(
      await freeModelTrialEligibility(db, fresh.id, fresh.mapping.runnerId, { env: { OPENAI_API_KEY: 'sk-test' } }),
      { eligible: false, reason: 'WORKSPACE_CREDENTIAL' },
      'workspace env credential still blocks trial while Preparing',
    );

    // Once a heartbeat reports engines without OpenCode, fall back strictly to the reported OpenCode state.
    await db.runner.update({
      where: { id: fresh.mapping.runnerId },
      data: {
        status: 'ONLINE',
        lastHeartbeatAt: now(),
        engines: [engine('claude', { auth: 'no' })] as never,
        capabilities: ['provider:opencode'],
      },
    });
    assert.deepEqual(await freeModelTrialEligibility(db, fresh.id, fresh.mapping.runnerId, { env: {} }), {
      eligible: false,
      reason: 'OPENCODE_NOT_INSTALLED',
    });
    await assert.rejects(firstSession(fresh.mapping.runnerId, 'opencode', true), refused, 'reported missing OpenCode refuses trial');
  });
});
