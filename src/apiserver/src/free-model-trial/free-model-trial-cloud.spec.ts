import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConflictException } from '@nestjs/common';
import { MODEL_UNAVAILABLE } from '@orbit/shared';

import {
  MANAGED_TRIAL_SUPPLY,
  assertManagedFirstSessionRuntime,
  managedFirstSessionProvider,
  managedRuntimeReady,
  managedRuntimeSupply,
  managedTrialSupply,
} from '../managed-runners/managed-runner-supply';
import { trialOnRunner, type OwnerModels } from './free-model-trial';
import { OPENCODE_FREE_TRIAL_CLOUD_ENV, openCodeFreeTrialCloudOn } from './free-model-trial-cloud-switch';

// The Cloud switch of the OpenCode free-model trial (free-model-trial-cloud-switch.ts) and what it changes in a
// managed runner's model supply (managed-runner-supply.ts). Off is how it ships: nothing changes. On: OpenCode is
// supply for a free-trial session alone.

const engine = (name: string, change: Record<string, unknown> = {}) => ({ engine: name, installed: true, auth: 'yes', ...change });
/** A managed runner with OpenCode and nothing signed in. */
const OPENCODE_ONLY = {
  defaultRemoved: [],
  engines: [engine('claude', { auth: 'no' }), engine('codex', { auth: 'unknown' }), engine('opencode', { auth: 'unknown' })],
  capabilities: ['provider:opencode'],
};
const noHistory = { session: { findFirst: async () => null } } as never;
const refused = (error: unknown) =>
  error instanceof ConflictException && (error.getResponse() as { code: string }).code === MODEL_UNAVAILABLE;

/** Runs `body` with the switch set to `value` (undefined: unset), and puts the environment back. */
async function withSwitch(value: string | undefined, body: () => unknown): Promise<void> {
  const saved = process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV];
  if (value === undefined) delete process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV];
  else process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV] = value;
  try {
    await body();
  } finally {
    if (saved === undefined) delete process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV];
    else process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV] = saved;
  }
}

test('the switch is off unless it says exactly true', () => {
  assert.equal(OPENCODE_FREE_TRIAL_CLOUD_ENV, 'ORBIT_OPENCODE_FREE_TRIAL_CLOUD');
  assert.equal(openCodeFreeTrialCloudOn({}), false, 'unset');
  for (const off of ['', '  ', 'false', 'FALSE', '0', '1', 'yes', 'on', 'enabled', 'truee']) {
    assert.equal(openCodeFreeTrialCloudOn({ [OPENCODE_FREE_TRIAL_CLOUD_ENV]: off }), false, JSON.stringify(off));
  }
  for (const on of ['true', 'TRUE', ' True ']) {
    assert.equal(openCodeFreeTrialCloudOn({ [OPENCODE_FREE_TRIAL_CLOUD_ENV]: on }), true, JSON.stringify(on));
  }
});

test('off (unset, or false): a runner with only OpenCode has no supply, and a trial session there is refused', async () => {
  for (const value of [undefined, 'false']) {
    await withSwitch(value, async () => {
      assert.equal(openCodeFreeTrialCloudOn(), false);
      assert.deepEqual(managedRuntimeSupply(OPENCODE_ONLY), []);
      assert.equal(managedTrialSupply(OPENCODE_ONLY), null, `${value}: no trial supply`);
      assert.equal(managedRuntimeReady(OPENCODE_ONLY, 'opencode', { freeTrial: true }), false);
      await assert.rejects(
        assertManagedFirstSessionRuntime(noHistory, { runnerId: 'r', runtime: 'opencode', bringsOwnCredentials: false, freeTrial: true, runner: OPENCODE_ONLY }),
        refused,
        `${value}: a trial session is refused MODEL_UNAVAILABLE`,
      );
    });
  }
});

test('on: OpenCode is the trial supply, for a free-trial session only; every other session is refused as before', async () => {
  await withSwitch('true', async () => {
    assert.equal(managedTrialSupply(OPENCODE_ONLY), MANAGED_TRIAL_SUPPLY);
    assert.equal(MANAGED_TRIAL_SUPPLY, 'opencode');
    assert.deepEqual(managedRuntimeSupply(OPENCODE_ONLY), [], 'it is no sign-in: not runtime supply of its own');
    // The trial session on OpenCode is taken.
    await assertManagedFirstSessionRuntime(noHistory, { runnerId: 'r', runtime: 'opencode', bringsOwnCredentials: false, freeTrial: true, runner: OPENCODE_ONLY });
    // Any other session there still needs a sign-in or a key: OpenCode with no credential, and every login engine.
    for (const runtime of ['opencode', 'claude', 'codex', 'kimi']) {
      assert.equal(managedRuntimeReady(OPENCODE_ONLY, runtime), false, runtime);
      await assert.rejects(
        assertManagedFirstSessionRuntime(noHistory, { runnerId: 'r', runtime, bringsOwnCredentials: false, runner: OPENCODE_ONLY }),
        refused,
        `a non-trial session on ${runtime}`,
      );
    }
    // A trial session counts OpenCode only: marked free-trial on another engine, it is judged as any session is.
    await assert.rejects(
      assertManagedFirstSessionRuntime(noHistory, { runnerId: 'r', runtime: 'claude', bringsOwnCredentials: false, freeTrial: true, runner: OPENCODE_ONLY }),
      refused,
    );
  });
});

test('on: OpenCode must be reported installed, without an installation error, and advertised', async () => {
  await withSwitch('true', () => {
    const without = (engines: unknown[], capabilities = ['provider:opencode']) => managedTrialSupply({ defaultRemoved: [], engines, capabilities });
    assert.equal(without([engine('claude', { auth: 'no' })]), null, 'not reported');
    assert.equal(without([engine('opencode', { installed: false })]), null, 'not installed');
    assert.equal(without([engine('opencode', { installationError: 'broken' })]), null, 'installation error');
    assert.equal(without([engine('opencode')], []), null, 'not advertised to the claim');
    assert.equal(managedTrialSupply({ defaultRemoved: [], engines: null }), null, 'nothing reported yet');
  });
});

test('unready managed runner firstSessionProvider: OpenCode while Cloud trial is on and owner has no key', async () => {
  const preparing = { defaultRemoved: [], engines: null };
  const deepseek = { slug: 'deepseek', engine: 'claude' as const };
  await withSwitch('false', () => {
    assert.equal(managedFirstSessionProvider(null, null, preparing, true), null, 'switch off');
  });
  await withSwitch('true', () => {
    assert.equal(managedFirstSessionProvider(null, null, preparing, true), MANAGED_TRIAL_SUPPLY, 'preparing with no key');
    assert.equal(managedFirstSessionProvider(null, null, OPENCODE_ONLY, true), MANAGED_TRIAL_SUPPLY, 'reported OpenCode with no key');
    assert.equal(managedFirstSessionProvider(null, null, preparing, false), null, 'owner has a real model elsewhere');
    assert.equal(managedFirstSessionProvider(null, deepseek, preparing, true), 'deepseek', 'owner key wins over trial');
  });
});

test('preparing managed runner (engines: null): eligible and queueable for freeTrial while Cloud trial is on; strict after heartbeat', async () => {
  const preparing = { id: 'r-prep', engines: null, accountNames: null, defaultRemoved: [] };
  const ownerWith = (real: OwnerModels['real']): OwnerModels => ({ runners: [preparing], real });

  await withSwitch('false', async () => {
    assert.deepEqual(trialOnRunner(ownerWith(null), preparing, true), { eligible: false, reason: 'MANAGED_RUNNER' });
    await assert.rejects(
      assertManagedFirstSessionRuntime(noHistory, { runnerId: 'r', runtime: 'opencode', bringsOwnCredentials: false, freeTrial: true, runner: preparing }),
      refused,
      'switch off refuses freeTrial while Preparing',
    );
  });

  await withSwitch('true', async () => {
    // Brand-new managed runner before first heartbeat: eligible and queueable for freeTrial on OpenCode.
    assert.deepEqual(trialOnRunner(ownerWith(null), preparing, true), { eligible: true, reason: null });
    await assertManagedFirstSessionRuntime(noHistory, { runnerId: 'r', runtime: 'opencode', bringsOwnCredentials: false, freeTrial: true, runner: preparing });

    // Owner with a real model or workspace credential stays ineligible even while Preparing.
    assert.deepEqual(trialOnRunner(ownerWith('MODEL_KEY'), preparing, true), { eligible: false, reason: 'MODEL_KEY' });
    assert.deepEqual(trialOnRunner(ownerWith('ENGINE_SIGNED_IN'), preparing, true), { eligible: false, reason: 'ENGINE_SIGNED_IN' });
    assert.deepEqual(trialOnRunner(ownerWith('ACCOUNT_POOL'), preparing, true), { eligible: false, reason: 'ACCOUNT_POOL' });
    assert.deepEqual(trialOnRunner(ownerWith(null), preparing, true, { env: { OPENAI_API_KEY: 'sk-test' } }), {
      eligible: false,
      reason: 'WORKSPACE_CREDENTIAL',
    });

    // Unmanaged runner with engines: null is never assumed to have OpenCode.
    assert.deepEqual(trialOnRunner(ownerWith(null), preparing, false), { eligible: false, reason: 'OPENCODE_NOT_INSTALLED' });

    // Non-trial sessions or non-OpenCode engines are still refused while Preparing.
    await assert.rejects(
      assertManagedFirstSessionRuntime(noHistory, { runnerId: 'r', runtime: 'opencode', bringsOwnCredentials: false, freeTrial: false, runner: preparing }),
      refused,
    );
    await assert.rejects(
      assertManagedFirstSessionRuntime(noHistory, { runnerId: 'r', runtime: 'claude', bringsOwnCredentials: false, freeTrial: true, runner: preparing }),
      refused,
    );

    // Once a heartbeat reports engines (even an empty list, missing OpenCode, or installation error), fall back strictly.
    for (const reported of [
      { id: 'r-prep', engines: [], accountNames: null, defaultRemoved: [], capabilities: ['provider:opencode'] },
      { id: 'r-prep', engines: [engine('claude', { auth: 'no' })], accountNames: null, defaultRemoved: [], capabilities: ['provider:opencode'] },
      { id: 'r-prep', engines: [engine('opencode', { installed: false })], accountNames: null, defaultRemoved: [], capabilities: ['provider:opencode'] },
    ]) {
      assert.deepEqual(trialOnRunner({ runners: [reported], real: null }, reported, true), { eligible: false, reason: 'OPENCODE_NOT_INSTALLED' });
      await assert.rejects(
        assertManagedFirstSessionRuntime(noHistory, { runnerId: 'r', runtime: 'opencode', bringsOwnCredentials: false, freeTrial: true, runner: reported }),
        refused,
      );
    }
    const broken = {
      id: 'r-prep',
      engines: [engine('opencode', { installed: true, installationError: 'broken' })],
      accountNames: null,
      defaultRemoved: [],
      capabilities: ['provider:opencode'],
    };
    assert.deepEqual(trialOnRunner({ runners: [broken], real: null }, broken, true), { eligible: false, reason: 'OPENCODE_INSTALLATION_ERROR' });
    await assert.rejects(
      assertManagedFirstSessionRuntime(noHistory, { runnerId: 'r', runtime: 'opencode', bringsOwnCredentials: false, freeTrial: true, runner: broken }),
      refused,
    );
  });
});
