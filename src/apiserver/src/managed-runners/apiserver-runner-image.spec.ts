import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { testDockerRunnerProfile } from '../test-support/docker-runner-profile.fixture';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { apiserverRunnerImage, runnerImagePin } from './apiserver-runner-image';
import { DOCKER_IMAGE_FROM_CHANNEL, type AnyManagedRunnerProfile } from './managed-runner-profile';
import { createManagedRunnerRuntime, type ManagedRunnerRuntime } from './managed-runner-runtime';

// The pin each apiserver process reports in its apiserver_process row (docs/managed-runner-image-skew-plan.md, S1):
// the Kubernetes profile's runner.image, `none` on Docker, `off` when it cannot answer the admission webhook.

const available = (profile: AnyManagedRunnerProfile) => ({ available: true, profile } as unknown as ManagedRunnerRuntime);
const quiet = { error: () => undefined, log: () => undefined };

test('on Kubernetes the pin is the profile\'s runner.image', () => {
  const profile = testManagedRunnerProfile();
  assert.match(profile.runner.image, /@sha256:[0-9a-f]{64}$/);
  assert.equal(apiserverRunnerImage(true, available(profile)), profile.runner.image);
  assert.equal(apiserverRunnerImage(true, available({ ...profile, backend: 'kubernetes' })), profile.runner.image);
});

test('with runner.stableImage pinned on Kubernetes the pin names both images, so processes agree only on both', () => {
  const profile = testManagedRunnerProfile();
  const stableImage = `registry.invalid/orbit-cloud-runner@sha256:${'d'.repeat(64)}`;
  const pinned = { ...profile, runner: { ...profile.runner, stableImage, stableImageVersion: '0.2.0' } };
  assert.equal(apiserverRunnerImage(true, available(pinned)), `${profile.runner.image} stable ${stableImage}`);
  assert.equal(runnerImagePin(pinned.runner), `${profile.runner.image} stable ${stableImage}`);
  // A stable release that is the current one, as when the deployed commit is its tag: the pin of a profile without one.
  assert.equal(runnerImagePin({ ...pinned.runner, stableImage: profile.runner.image }), profile.runner.image);
  assert.equal(runnerImagePin(profile.runner), profile.runner.image);
  // Neither image alone agrees with the pair.
  assert.notEqual(runnerImagePin(pinned.runner), runnerImagePin({ image: stableImage }));
  assert.notEqual(runnerImagePin(pinned.runner), runnerImagePin({ image: profile.runner.image, stableImage: `registry.invalid/orbit-cloud-runner@sha256:${'e'.repeat(64)}` }));
});

test('on Docker with a pinned local image the pin is none', () => {
  const profile = testDockerRunnerProfile();
  assert.match(profile.runner.image, /^sha256:[0-9a-f]{64}$/);
  assert.equal(apiserverRunnerImage(true, available(profile)), 'none');
});

test('on Docker with runner.image "channel" (a remote host) the pin is none', () => {
  const base = testDockerRunnerProfile();
  const profile = { ...base, runner: { ...base.runner, image: DOCKER_IMAGE_FROM_CHANNEL } };
  assert.equal(apiserverRunnerImage(true, available(profile)), 'none');
});

test('with managed runners off the pin is off, whatever a runtime would say', () => {
  assert.equal(apiserverRunnerImage(false, null), 'off');
  assert.equal(apiserverRunnerImage(false, undefined), 'off');
  assert.equal(apiserverRunnerImage(false, available(testManagedRunnerProfile())), 'off');
});

test('with an invalid or missing profile the pin is off', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mr-pin-'));
  const file = path.join(dir, 'profile.json');
  const invalid = { ...testManagedRunnerProfile(), runner: { ...testManagedRunnerProfile().runner, image: 'registry.invalid/runner:latest' } };
  writeFileSync(file, JSON.stringify(invalid));
  const kubeClient = () => assert.fail('an invalid profile builds no Kubernetes client');
  const runtime = createManagedRunnerRuntime({ profilePath: file, prisma: {} as never, kubeClient, log: quiet });
  assert.equal(runtime.available, false);
  assert.equal(apiserverRunnerImage(true, runtime), 'off');

  const missing = createManagedRunnerRuntime({ profilePath: undefined, prisma: {} as never, kubeClient, log: quiet });
  assert.equal(missing.available, false);
  assert.equal(apiserverRunnerImage(true, missing), 'off');
});
