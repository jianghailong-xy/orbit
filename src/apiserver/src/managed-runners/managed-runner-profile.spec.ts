import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { TEST_VM_CONFIG, testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { capacityBudget, NO_LIMIT_AMOUNT, NO_LIMIT_COUNT, storageShare } from './managed-runner-capacity';
import {
  MANAGED_RUNNER_DISK_GIB_PER_CORE,
  MANAGED_VOLUME_POOL_MAX,
  loadManagedRunnerProfile,
  parseManagedRunnerProfile,
  type ManagedRunnerProfile,
} from './managed-runner-profile';

// The environment profile is the only door to an enabled manager: one explicit file naming the
// kubeconfig, context, API server and namespace, and every budget. Anything placeholder-shaped,
// missing or loose leaves the feature unavailable.

const EXAMPLE = path.resolve(__dirname, '../../../../deploy/managed-runner/manager-profile.example.json');

const withChange = (change: (profile: Record<string, any>) => void) => {
  const profile = structuredClone(testManagedRunnerProfile()) as unknown as Record<string, any>;
  change(profile);
  return parseManagedRunnerProfile(profile);
};

test('a complete actual profile is accepted as it is', () => {
  const profile = testManagedRunnerProfile();
  assert.deepEqual(parseManagedRunnerProfile(structuredClone(profile)), { ok: true, profile });
});

test('every field a manager acts on is required and checked', () => {
  const cases: Array<[string, (p: Record<string, any>) => void, RegExp]> = [
    ['an example profile', (p) => (p.valueKind = 'example'), /valueKind must be "actual"/],
    ['another schema', (p) => (p.schemaVersion = 2), /schemaVersion must be 1/],
    ['no context', (p) => delete p.kubernetes.context, /kubernetes\.context must be a non-empty string/],
    ['no namespace', (p) => (p.kubernetes.namespace = ''), /kubernetes\.namespace must be a non-empty string/],
    ['a namespace that is no DNS label', (p) => (p.kubernetes.namespace = 'Orbit_Test'), /kubernetes\.namespace must be a DNS label/],
    ['a relative kubeconfig', (p) => (p.kubernetes.kubeconfig = 'kube/config.json'), /kubernetes\.kubeconfig must be an absolute path/],
    ['a plain-http API server', (p) => (p.kubernetes.apiServer = 'http://kube.invalid:6443'), /kubernetes\.apiServer must be an https URL/],
    ['an API server with credentials', (p) => (p.kubernetes.apiServer = 'https://u:p@kube.invalid'), /must not carry credentials/],
    ['a placeholder', (p) => (p.clusterKey = 'REPLACE_ME'), /clusterKey is still a placeholder/],
    ['a template token', (p) => (p.storage.className = '${storage.className}'), /storage\.className is still a placeholder/],
    ['an image by tag', (p) => (p.runner.image = 'registry.invalid/orbit-cloud-runner:latest'), /runner\.image must be pinned by digest/],
    ['a remote plain-http Orbit server', (p) => (p.runner.serverUrl = 'http://orbit.invalid'), /runner\.serverUrl must be an https URL/],
    ['a capacity that is no quantity', (p) => (p.storage.capacity = 'twenty gigs'), /storage\.capacity is not a quantity/],
    ['no attempt budget', (p) => delete p.lifecycle.maxAttempts, /lifecycle\.maxAttempts must be an integer/],
    ['a fractional deadline', (p) => (p.lifecycle.startupDeadlineSeconds = 90.5), /lifecycle\.startupDeadlineSeconds must be an integer/],
    ['a backoff ceiling below its base', (p) => (p.lifecycle.backoffMaxSeconds = 1), /backoffMaxSeconds must not be below/],
    ['surrounding whitespace', (p) => (p.environmentId = ' orbit-mr-fake'), /environmentId must be a non-empty string without surrounding whitespace/],
  ];
  for (const [what, change, expected] of cases) {
    const result = withChange(change);
    assert.equal(result.ok, false, what);
    assert.ok(!result.ok && result.problems.some((p) => expected.test(p)), `${what}: ${JSON.stringify(!result.ok && result.problems)}`);
  }
});

test('a runner\'s volume follows its cores at storage.diskGiBPerCore, 128 unless the profile says, and never under storage.capacity', () => {
  const GiB = 2 ** 30;
  const absent = withChange((p) => delete p.storage.diskGiBPerCore);
  assert.ok(absent.ok);
  assert.equal(absent.ok && (absent.profile as ManagedRunnerProfile).storage.diskGiBPerCore, MANAGED_RUNNER_DISK_GIB_PER_CORE);
  assert.equal(MANAGED_RUNNER_DISK_GIB_PER_CORE, 128);
  const profile = testManagedRunnerProfile({ diskGiBPerCore: 128 });
  assert.equal(storageShare(profile, 1000).durableBytes, 128 * GiB, '1 core: 128 GiB');
  assert.equal(storageShare(profile, 2000).durableBytes, 256 * GiB, '2 cores: 256 GiB');
  assert.equal(storageShare(profile).durableBytes, 256 * GiB, 'by default, the profile\'s size: its 2-core limit');
  assert.equal(storageShare(profile, 8000).durableBytes, 1024 * GiB, '8 cores: 1 TiB');
  assert.equal(storageShare(profile, 10).durableBytes, 20 * GiB, '0.01 core: storage.capacity, the floor');
  assert.equal(storageShare(testManagedRunnerProfile({ diskGiBPerCore: 3 }), 1500).durableBytes, 20 * GiB, 'below the floor: the floor');
  assert.equal(storageShare(testManagedRunnerProfile({ diskGiBPerCore: 15 }), 1500).durableBytes, 23 * GiB, '22.5 GiB rounds up to a whole GiB');

  for (const bad of [0, 1.5, -1, '128', 1025]) {
    const result = withChange((p) => (p.storage.diskGiBPerCore = bad));
    assert.ok(!result.ok && result.problems.some((p) => /storage\.diskGiBPerCore must be an integer from 1 to 1024/.test(p)), `${String(bad)}: ${JSON.stringify(!result.ok && result.problems)}`);
  }
  // The pool must hold one volume of the default size: 2 cores × 128 GiB is more than 200 GiB less 10.
  const small = withChange((p) => {
    p.storage.diskGiBPerCore = 128;
    p.capacity.storage = { usable: '200Gi', headroom: '10Gi' };
  });
  assert.ok(!small.ok && small.problems.some((p) => /below one data volume \(the default size's cores × storage\.diskGiBPerCore/.test(p)), JSON.stringify(!small.ok && small.problems));
});

test('a limit on storage is optional, and both of its figures are needed when it is given', () => {
  const absent = withChange((p) => delete p.capacity.storage);
  assert.ok(absent.ok, JSON.stringify(absent));
  const { capacity } = absent.profile as ManagedRunnerProfile;
  assert.equal('storage' in capacity, false);
  assert.deepEqual([capacityBudget({ capacity }).storageUsableBytes, capacityBudget({ capacity }).storageHeadroomBytes], [NO_LIMIT_AMOUNT, 0]);
  for (const storage of [null, {}, { usable: '9Ti' }]) {
    const result = withChange((p) => (p.capacity.storage = storage));
    assert.ok(!result.ok && result.problems.some((p) => /capacity\.storage\.headroom must be/.test(p)), JSON.stringify(result));
  }
});

test('limits on compute and on active users are optional, each on its own, and compute is whole when given', () => {
  const budgetOf = (result: ReturnType<typeof withChange>) => {
    assert.ok(result.ok, JSON.stringify(result));
    return capacityBudget(result.profile as ManagedRunnerProfile);
  };
  const NONE = { cpuMillis: NO_LIMIT_AMOUNT, memoryBytes: NO_LIMIT_AMOUNT, ephemeralBytes: NO_LIMIT_AMOUNT, pods: NO_LIMIT_COUNT, attachments: NO_LIMIT_COUNT };
  const stated = budgetOf(withChange(() => undefined));
  assert.deepEqual(budgetOf(withChange((p) => delete p.capacity.compute)), { ...stated, ...NONE });
  assert.deepEqual(budgetOf(withChange((p) => delete p.capacity.maxActiveUsers)), { ...stated, activeUsers: NO_LIMIT_COUNT });
  assert.deepEqual(budgetOf(withChange((p) => delete p.capacity)), { ...NONE, activeUsers: NO_LIMIT_COUNT, storageUsableBytes: NO_LIMIT_AMOUNT, storageHeadroomBytes: 0 });
  for (const compute of [null, {}, { cpu: '4', memory: '16Gi', ephemeralStorage: '24Gi', pods: 24 }]) {
    const result = withChange((p) => (p.capacity.compute = compute));
    assert.ok(!result.ok && result.problems.some((p) => /capacity\.compute\.attachments must be/.test(p)), JSON.stringify(result));
  }
});

test('the drive is optional, and its Secrets never share the runner namespace', () => {
  const profile = testManagedRunnerProfile({ files: true });
  assert.deepEqual(parseManagedRunnerProfile(structuredClone(profile)), { ok: true, profile });
  assert.equal(parseManagedRunnerProfile(structuredClone(testManagedRunnerProfile())).ok, true, 'absent: no drive');
  const refused = (change: (p: Record<string, any>) => void, expected: RegExp) => {
    const p = structuredClone(profile) as unknown as Record<string, any>;
    change(p);
    const result = parseManagedRunnerProfile(p);
    assert.ok(!result.ok && result.problems.some((problem) => expected.test(problem)), JSON.stringify(result));
  };
  refused((p) => (p.files.namespace = p.kubernetes.namespace), /files\.namespace must not be kubernetes\.namespace/);
  refused((p) => (p.files.namespace = 'Orbit_Files'), /files\.namespace must be a DNS label/);
  refused((p) => (p.files = {}), /files\.namespace must be a non-empty string/);
});

test('the current image\'s revision and release version are optional, and checked when given', () => {
  const build = (result: ReturnType<typeof withChange>) => {
    assert.equal(result.ok, true);
    const runner = (result.ok ? result.profile.runner : {}) as { imageRevision?: string; imageVersion?: string };
    return [runner.imageRevision, runner.imageVersion];
  };
  assert.deepEqual(build(withChange((p) => Object.assign(p.runner, { imageRevision: 'a800ca3973', imageVersion: '0.1.261-beta.84' }))),
    ['a800ca3973', '0.1.261-beta.84']);
  assert.deepEqual(build(withChange(() => undefined)), [undefined, undefined]);
  for (const version of ['v0.1.261-beta.84', 'managed-a800ca3973', '0.1', '']) {
    const result = withChange((p) => (p.runner.imageVersion = version));
    assert.equal(result.ok, false, version);
    assert.match(JSON.stringify(result), /runner\.imageVersion/, version);
  }
});

test('the previous image is optional, and pinned by digest when given', () => {
  const previousImage = `registry.invalid/orbit-cloud-runner@sha256:${'b'.repeat(64)}`;
  const given = withChange((p) => (p.runner.previousImage = previousImage));
  assert.equal(given.ok && (given.profile.runner as { previousImage?: string }).previousImage, previousImage);
  const absent = withChange(() => undefined);
  assert.equal(absent.ok && 'previousImage' in absent.profile.runner, false);
  for (const image of ['registry.invalid/orbit-cloud-runner:latest', `sha256:${'b'.repeat(64)}`, '']) {
    const result = withChange((p) => (p.runner.previousImage = image));
    assert.equal(result.ok, false, image);
    assert.match(JSON.stringify(result), /runner\.previousImage/, image);
  }
});

test('the stable image is optional, pinned by digest when given, and its revision and stable version only beside it', () => {
  const stableImage = `registry.invalid/orbit-cloud-runner@sha256:${'d'.repeat(64)}`;
  const given = withChange((p) => Object.assign(p.runner, { stableImage, stableImageRevision: 'a800ca3973', stableImageVersion: '0.2.0' }));
  assert.equal(given.ok, true);
  const runner = (given.ok ? given.profile.runner : {}) as { stableImage?: string; stableImageRevision?: string; stableImageVersion?: string };
  assert.deepEqual([runner.stableImage, runner.stableImageRevision, runner.stableImageVersion], [stableImage, 'a800ca3973', '0.2.0']);
  const alone = withChange((p) => (p.runner.stableImage = stableImage));
  assert.equal(alone.ok && (alone.profile.runner as { stableImage?: string }).stableImage, stableImage, 'the image alone');
  const absent = withChange(() => undefined);
  assert.equal(absent.ok && ['stableImage', 'stableImageRevision', 'stableImageVersion'].some((key) => key in absent.profile.runner), false);
  const refused: Array<[string, (p: Record<string, any>) => void, RegExp]> = [
    ['an image by tag', (p) => (p.runner.stableImage = 'registry.invalid/orbit-cloud-runner:0.2.0'), /runner\.stableImage must be pinned by digest/],
    ['an empty image', (p) => (p.runner.stableImage = ''), /runner\.stableImage must be a non-empty string/],
    ['a prerelease', (p) => Object.assign(p.runner, { stableImage, stableImageVersion: '0.2.0-beta.1' }), /runner\.stableImageVersion must be a stable release version/],
    ['a tag for a version', (p) => Object.assign(p.runner, { stableImage, stableImageVersion: 'v0.2.0' }), /runner\.stableImageVersion must be a stable release version/],
    ['no commit', (p) => Object.assign(p.runner, { stableImage, stableImageRevision: 'v0.2.0' }), /runner\.stableImageRevision must be a git commit SHA/],
    ['a version without the image', (p) => (p.runner.stableImageVersion = '0.2.0'), /runner\.stableImageVersion is given without runner\.stableImage/],
    ['a revision without the image', (p) => (p.runner.stableImageRevision = 'a800ca3973'), /runner\.stableImageRevision is given without runner\.stableImage/],
  ];
  for (const [what, change, expected] of refused) {
    const result = withChange(change);
    assert.ok(!result.ok && result.problems.some((problem) => expected.test(problem)), `${what}: ${JSON.stringify(result)}`);
  }
});

test('a pinned stable image may carry a prerelease version, and malformed versions are still refused', () => {
  const stableImage = `registry.invalid/orbit-cloud-runner@sha256:${'d'.repeat(64)}`;
  const pin = { stableImage, stableImageRevision: '731de09bfb', stableImagePinned: true };
  for (const version of ['0.2.2-beta.17', '0.2.2']) {
    const given = withChange((p) => Object.assign(p.runner, pin, { stableImageVersion: version }));
    assert.equal(given.ok, true, `${version}: ${JSON.stringify(given)}`);
    const runner = (given.ok ? given.profile.runner : {}) as { stableImagePinned?: boolean; stableImageVersion?: string };
    assert.deepEqual([runner.stableImagePinned, runner.stableImageVersion], [true, version]);
  }
  const unpinned = withChange((p) => Object.assign(p.runner, pin, { stableImagePinned: false, stableImageVersion: '0.2.0' }));
  assert.equal(unpinned.ok && 'stableImagePinned' in unpinned.profile.runner, false, 'false is the same as absent');
  const refused: Array<[string, (p: Record<string, any>) => void, RegExp]> = [
    ['a prerelease unpinned', (p) => Object.assign(p.runner, pin, { stableImagePinned: false, stableImageVersion: '0.2.2-beta.17' }), /runner\.stableImageVersion must be a stable release version, such as 0\.2\.0 \(a prerelease only with runner\.stableImagePinned\)/],
    ['a tag for a version', (p) => Object.assign(p.runner, pin, { stableImageVersion: 'v0.2.2-beta.17' }), /runner\.stableImageVersion must be a release version/],
    ['an empty prerelease', (p) => Object.assign(p.runner, pin, { stableImageVersion: '0.2.2-' }), /runner\.stableImageVersion must be a release version/],
    ['two parts', (p) => Object.assign(p.runner, pin, { stableImageVersion: '0.2-beta.17' }), /runner\.stableImageVersion must be a release version/],
    ['a space', (p) => Object.assign(p.runner, pin, { stableImageVersion: '0.2.2 beta' }), /runner\.stableImageVersion must be a release version/],
    ['a string for the pin', (p) => Object.assign(p.runner, pin, { stableImagePinned: 'true' }), /runner\.stableImagePinned must be true or false/],
    ['a pin without the image', (p) => (p.runner.stableImagePinned = true), /runner\.stableImagePinned is given without runner\.stableImage/],
  ];
  for (const [what, change, expected] of refused) {
    const result = withChange(change);
    assert.ok(!result.ok && result.problems.some((problem) => expected.test(problem)), `${what}: ${JSON.stringify(result)}`);
  }
});

test('host aliases are optional, and checked when given', () => {
  const hostAliases = [{ ip: '10.66.0.4', hostnames: ['orbit.invalid', 'c1.link.orbit.invalid'] }];
  const given = withChange((p) => (p.runner.hostAliases = structuredClone(hostAliases)));
  assert.deepEqual(given.ok && (given.profile.runner as { hostAliases?: unknown }).hostAliases, hostAliases);
  const absent = withChange(() => undefined);
  assert.equal(absent.ok && 'hostAliases' in absent.profile.runner, false);

  const cases: Array<[string, (p: Record<string, any>) => void, RegExp]> = [
    ['a public ip', (p) => (p.runner.hostAliases[0].ip = '8.8.8.8'), /hostAliases\[0\]\.ip must be a private IPv4/],
    ['a loopback ip', (p) => (p.runner.hostAliases[0].ip = '127.0.0.1'), /hostAliases\[0\]\.ip must be a private IPv4/],
    ['an uppercase name', (p) => (p.runner.hostAliases[0].hostnames[1] = 'C1.link.orbit.invalid'), /hostnames\[1\] must be a lowercase DNS name/],
    ['a single-label name', (p) => (p.runner.hostAliases[0].hostnames[1] = 'orbit'), /hostnames\[1\] must be a lowercase DNS name with a dot/],
    ['an address as a name', (p) => (p.runner.hostAliases[0].hostnames[1] = '10.66.0.4'), /hostnames\[1\] must be a lowercase DNS name with a dot, not an address/],
    ['a placeholder name', (p) => (p.runner.hostAliases[0].hostnames[1] = '__ORBIT_HOST__'), /hostnames\[1\] must be a host name, not a placeholder/],
    ['a repeated name', (p) => p.runner.hostAliases.push({ ip: '10.66.0.5', hostnames: ['orbit.invalid'] }), /must not name orbit\.invalid twice/],
    ['a repeated ip', (p) => p.runner.hostAliases.push({ ip: '10.66.0.4', hostnames: ['other.invalid'] }), /must not name 10\.66\.0\.4 twice/],
    ['an empty list', (p) => (p.runner.hostAliases = []), /runner\.hostAliases must be a list of 1 to 4 entries/],
    ['five entries', (p) => (p.runner.hostAliases = [1, 2, 3, 4, 5].map((n) => ({ ip: `10.66.0.${n}`, hostnames: [`h${n}.orbit.invalid`] }))), /runner\.hostAliases must be a list of 1 to 4 entries/],
    ['no names', (p) => (p.runner.hostAliases[0].hostnames = []), /hostnames must be a list of 1 to 4 names/],
    ['an extra key', (p) => (p.runner.hostAliases[0].port = 443), /hostAliases\[0\] must have exactly ip and hostnames/],
    ['a list that misses the server', (p) => (p.runner.hostAliases[0].hostnames = ['c1.link.orbit.invalid']), /must name runner\.serverUrl's host \(orbit\.invalid\)/],
    ['a plain-http server', (p) => (p.runner.serverUrl = 'http://127.0.0.1:3000'), /needs an https runner\.serverUrl/],
  ];
  for (const [name, change, problem] of cases) {
    const result = withChange((p) => {
      p.runner.hostAliases = structuredClone(hostAliases);
      change(p);
    });
    assert.equal(result.ok, false, name);
    assert.ok(!result.ok && result.problems.some((line) => problem.test(line)), `${name}: ${JSON.stringify(result)}`);
  }
});

test('http to a loopback Orbit server is allowed for a local fake control plane, as the image allows it', () => {
  assert.equal(withChange((p) => (p.runner.serverUrl = 'http://127.0.0.1:3000')).ok, true);
});

test('the shipped example is refused as it stands, and validates once an operator fills it in', () => {
  const example = JSON.parse(readFileSync(EXAMPLE, 'utf8'));
  const refused = parseManagedRunnerProfile(example);
  assert.equal(refused.ok, false);
  assert.ok(!refused.ok && refused.problems.some((p) => /valueKind must be "actual"/.test(p)));
  assert.ok(!refused.ok && refused.problems.some((p) => /placeholder/.test(p)));

  // Same keys as the fixture with every optional section, nothing missing and nothing extra: the example is the
  // contract's shape.
  const keys = (value: unknown, prefix = ''): string[] =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value).flatMap(([k, v]) => keys(v, `${prefix}${k}.`))
      : [prefix.slice(0, -1)];
  const fixture = testManagedRunnerProfile({ files: true });
  fixture.runner.vm = TEST_VM_CONFIG;
  fixture.capacity.compute!.kvmSlots = 1;
  assert.deepEqual(keys(example).sort(), keys(fixture).sort());
});

test('the loader reads only the explicit path, and refuses none, a relative one, or an unreadable one', () => {
  const read: string[] = [];
  const reader = (file: string) => {
    read.push(file);
    if (file === '/etc/orbit/profile.json') return JSON.stringify(testManagedRunnerProfile());
    throw new Error('ENOENT');
  };
  assert.deepEqual(loadManagedRunnerProfile(undefined, reader), { ok: false, problems: ['ORBIT_MANAGED_RUNNERS_PROFILE names no profile file'] });
  assert.deepEqual(loadManagedRunnerProfile('profile.json', reader), { ok: false, problems: ['ORBIT_MANAGED_RUNNERS_PROFILE must be an absolute path'] });
  assert.equal(loadManagedRunnerProfile('/etc/orbit/missing.json', reader).ok, false);
  assert.equal(loadManagedRunnerProfile('/etc/orbit/profile.json', reader).ok, true);
  assert.deepEqual(read, ['/etc/orbit/missing.json', '/etc/orbit/profile.json']);
});

// The sandbox section (docs/sandbox-design.md §3-§5): optional, and when present every field is checked.

test('the sandbox section is optional, and a complete one is accepted as it is', () => {
  const profile = testManagedRunnerProfile({ sandbox: true });
  assert.deepEqual(parseManagedRunnerProfile(structuredClone(profile)), { ok: true, profile });
  // Its deadlines are optional too, whole or in part: what is absent is §6's default where it is read.
  const { deadlines: _all, ...noDeadlines } = profile.sandbox!;
  const withoutDeadlines = { ...profile, sandbox: noDeadlines };
  assert.deepEqual(parseManagedRunnerProfile(structuredClone(withoutDeadlines)), { ok: true, profile: withoutDeadlines });
  const someDeadlines = { ...profile, sandbox: { ...noDeadlines, deadlines: { unpacking: { megabytesPerSecond: 34.8 } } } };
  assert.deepEqual(parseManagedRunnerProfile(structuredClone(someDeadlines)), { ok: true, profile: someDeadlines });
  // So are its sizes: absent, today's figures apply (sandbox-sizes.ts); a part is accepted as written.
  const { sizes: _sizes, ...noSizes } = noDeadlines;
  const withoutSizes = { ...profile, sandbox: noSizes };
  assert.deepEqual(parseManagedRunnerProfile(structuredClone(withoutSizes)), { ok: true, profile: withoutSizes });
  const someSizes = { ...profile, sandbox: { ...noSizes, sizes: { memoryGiBPerCore: 2 } } };
  assert.deepEqual(parseManagedRunnerProfile(structuredClone(someSizes)), { ok: true, profile: someSizes });
  const without = parseManagedRunnerProfile(structuredClone(testManagedRunnerProfile()));
  assert.ok(without.ok && without.profile.backend !== 'docker' && without.profile.sandbox === undefined, 'absent: no sandboxes');
});

test('the sandbox section holds no total: no budget, and a size is not held to one', () => {
  // The sandboxes' totals are the namespace's ResourceQuota, which the operator sets and Orbit never reads (§5).
  const profile = testManagedRunnerProfile({ sandbox: true });
  assert.equal('budget' in profile.sandbox!, false, 'the section has no budget');
  const parsed = parseManagedRunnerProfile(structuredClone(profile));
  assert.ok(parsed.ok && parsed.profile.backend !== 'docker' && parsed.profile.sandbox && !('budget' in parsed.profile.sandbox), 'and none is read');
  // A size as large as the operator writes it is accepted: no total of Orbit's caps it, and no CPU or memory ceiling.
  const large = { ...profile, sandbox: { ...profile.sandbox!, sizes: { memoryGiBPerCore: 1024, cpuMillis: { default: 1_000_000 }, diskGiBPerCore: 1024, ephemeralMiB: 1024 * 1024 } } };
  assert.deepEqual(parseManagedRunnerProfile(structuredClone(large)), { ok: true, profile: large });
});

test('every sandbox field is checked, and a malformed value is refused', () => {
  const withSandbox = (change: (sandbox: Record<string, any>, profile: Record<string, any>) => void) => {
    const profile = structuredClone(testManagedRunnerProfile({ sandbox: true })) as unknown as Record<string, any>;
    change(profile.sandbox, profile);
    return parseManagedRunnerProfile(profile);
  };
  const cases: Array<[string, (s: Record<string, any>, p: Record<string, any>) => void, RegExp]> = [
    ['not an object', (_s, p) => (p.sandbox = 'on'), /sandbox\.context\.kubeconfig must be a non-empty string/],
    ['a relative kubeconfig', (s) => (s.context.kubeconfig = 'kube.json'), /sandbox\.context\.kubeconfig must be an absolute path/],
    ['no context', (s) => delete s.context.context, /sandbox\.context\.context must be a non-empty string/],
    ['a plain-http API server', (s) => (s.context.apiServer = 'http://kube.invalid'), /sandbox\.context\.apiServer must be an https URL/],
    ['another namespace', (s) => (s.context.namespace = 'sandboxes'), /sandbox\.context\.namespace must be orbit-cloud-sandboxes/],
    ['the runners\' namespace', (_s, p) => (p.kubernetes.namespace = 'orbit-cloud-sandboxes'), /must not be kubernetes\.namespace/],
    ['no identity', (s) => (s.context.username = ''), /sandbox\.context\.username must be a non-empty string/],
    ['the runner manager\'s identity', (s, p) => (s.context.username = p.admission.managerUsername), /must not be admission\.managerUsername/],
    ['no runtime class', (s) => delete s.runtimeClass, /sandbox\.runtimeClass must be a non-empty string/],
    ['a runtime class that is no DNS subdomain', (s) => (s.runtimeClass = 'G Visor'), /sandbox\.runtimeClass must be a DNS subdomain/],
    ['no base image', (s) => delete s.baseImage, /sandbox\.baseImage must be a non-empty string/],
    ['a base image by tag', (s) => (s.baseImage = 'registry.invalid/orbit-sandbox-base:latest'), /sandbox\.baseImage must be pinned by digest/],
    ['another StorageClass', (s) => (s.storageClass = 'runner-data'), /sandbox\.storageClass must be sandbox-data-xfs/],
    ['a placeholder', (s) => (s.runtimeClass = 'REPLACE_ME'), /sandbox\.runtimeClass is still a placeholder/],
    // The sandboxes' totals are the namespace's ResourceQuota (§5): a budget left in the profile is refused, not read.
    ['a budget left in the profile', (s) => (s.budget = { cpu: '16', memory: '24Gi', ephemeralStorage: '100Gi', pods: 8, attachments: 8, storage: '2Ti' }), /sandbox\.budget is not read: the sandboxes' totals are the ResourceQuota sandbox-budget in orbit-cloud-sandboxes/],
    ['an empty budget', (s) => (s.budget = {}), /sandbox\.budget is not read/],
    ['no blocked CIDRs', (s) => (s.sandboxBlockedCidrs = []), /sandbox\.sandboxBlockedCidrs must be a list of 1 to 256 entries/],
    ['a CIDR without a prefix', (s) => (s.sandboxBlockedCidrs = ['203.0.113.10']), /sandboxBlockedCidrs\[0\] is not an IPv4 CIDR/],
    ['a CIDR with a prefix past 32', (s) => (s.sandboxBlockedCidrs = ['10.0.0.0/33']), /sandboxBlockedCidrs\[0\] is not an IPv4 CIDR/],
    ['an IPv6 CIDR', (s) => (s.sandboxBlockedCidrs = ['fd00::/8']), /sandboxBlockedCidrs\[0\] is not an IPv4 CIDR/],
    ['a repeated CIDR', (s) => (s.sandboxBlockedCidrs = ['203.0.113.10/32', '203.0.113.10/32']), /sandboxBlockedCidrs must not repeat/],
    ['a CIDR that is not a string', (s) => (s.sandboxBlockedCidrs = [7]), /sandboxBlockedCidrs\[0\] must be a non-empty string/],
    ['no probe targets', (s) => delete s.sandboxProbeTargets, /sandbox\.sandboxProbeTargets must be a list/],
    ['a probe target without a port', (s) => (s.sandboxProbeTargets = ['10.0.0.1']), /sandboxProbeTargets\[0\] is not host:port/],
    ['a probe target with a port of 0', (s) => (s.sandboxProbeTargets = ['10.0.0.1:0']), /sandboxProbeTargets\[0\] is not host:port/],
    ['a probe target with a port past 65535', (s) => (s.sandboxProbeTargets = ['10.0.0.1:65536']), /sandboxProbeTargets\[0\] is not host:port/],
    ['a public probe target', (s) => (s.sandboxProbeTargets = ['8.8.8.8:53']), /sandboxProbeTargets\[0\] must name a private/],
    ['no resolvers', (s) => (s.sandboxResolvers = []), /sandbox\.sandboxResolvers must be a list of 1 to 3 entries/],
    ['four resolvers', (s) => (s.sandboxResolvers = ['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4']), /sandbox\.sandboxResolvers must be a list of 1 to 3 entries/],
    ['a private resolver', (s) => (s.sandboxResolvers = ['10.0.0.2']), /sandboxResolvers\[0\] is not a public IPv4 address/],
    ['a resolver by name', (s) => (s.sandboxResolvers = ['dns.google']), /sandboxResolvers\[0\] is not a public IPv4 address/],
    ['no default image', (s) => delete s.defaultImage, /sandbox\.defaultImage must be an object/],
    ['a default image by tag', (s) => (s.defaultImage.image = 'registry.invalid/orbit-sandbox:latest'), /sandbox\.defaultImage\.image must be pinned by digest/],
    ['a default image Env that is no list', (s) => (s.defaultImage.env = 'PATH=/bin'), /sandbox\.defaultImage\.env must be a list of NAME=value/],
    ['a default image Env entry without a value', (s) => (s.defaultImage.env = ['PATH']), /sandbox\.defaultImage\.env must be a list of NAME=value/],
    ['a relative default WorkingDir', (s) => (s.defaultImage.workingDir = 'work'), /sandbox\.defaultImage\.workingDir must be an absolute path/],
    ['a default image over the 4 GiB ceiling', (s) => (s.defaultImage.sizeBytes = 4 * 2 ** 30 + 1), /sandbox\.defaultImage\.sizeBytes must be/],
    ['a default image of no size', (s) => (s.defaultImage.sizeBytes = 0), /sandbox\.defaultImage\.sizeBytes must be/],
    ['deadlines that are no object', (s) => (s.deadlines = 600), /sandbox\.deadlines must be an object/],
    ['an unknown deadline', (s) => (s.deadlines.runningSeconds = 60), /sandbox\.deadlines\.runningSeconds is not a sandbox deadline/],
    ['a deadline of no time', (s) => (s.deadlines.startingSeconds = 0), /sandbox\.deadlines\.startingSeconds must be a whole number of seconds/],
    ['a fractional deadline', (s) => (s.deadlines.wakingSeconds = 1.5), /sandbox\.deadlines\.wakingSeconds must be a whole number of seconds/],
    // S35: the queue has no limit, and a profile that still names one is refused in §16.4's words, whatever its value.
    ['the queue\'s removed limit', (s) => (s.deadlines.queuedSeconds = 1800), /^sandbox\.deadlines\.queuedSeconds was removed on 2026-12-05 \(S35\): a queued sandbox waits until room frees or it is stopped\.$/m],
    ['a deadline past a day', (s) => (s.deadlines.seeding.capSeconds = 86_401), /sandbox\.deadlines\.seeding\.capSeconds must be a whole number/],
    ['an unpack rate of zero', (s) => (s.deadlines.unpacking.megabytesPerSecond = 0), /sandbox\.deadlines\.unpacking\.megabytesPerSecond must be a positive number/],
    ['an unknown unpack field', (s) => (s.deadlines.unpacking.copySeconds = 60), /sandbox\.deadlines\.unpacking\.copySeconds is not one of/],
    ['sizes that are no object', (s) => (s.sizes = 4), /sandbox\.sizes must be an object/],
    ['an unknown size', (s) => (s.sizes.gpus = 1), /sandbox\.sizes\.gpus is not a sandbox size/],
    ['a zero default CPU', (s) => (s.sizes.cpuMillis.default = 0), /sandbox\.sizes\.cpuMillis\.default must be a positive whole number of half cores/],
    ['a default CPU that is no half core', (s) => (s.sizes.cpuMillis.default = 750), /sandbox\.sizes\.cpuMillis\.default must be a positive whole number of half cores \(a multiple of 500\)/],
    ['a CPU ceiling', (s) => (s.sizes.cpuMillis.ceiling = 2000), /sandbox\.sizes\.cpuMillis\.ceiling is not read: the largest sandbox is set in Admin → Sandboxes; remove it/],
    ['a memory figure', (s) => (s.sizes.memoryMiB = { default: 4096, ceiling: 8192 }), /sandbox\.sizes\.memoryMiB is not read: a sandbox's memory follows its CPU at sandbox\.sizes\.memoryGiBPerCore/],
    ['a memory ratio of zero', (s) => (s.sizes.memoryGiBPerCore = 0), /sandbox\.sizes\.memoryGiBPerCore must be a positive whole number/],
    ['a fractional memory ratio', (s) => (s.sizes.memoryGiBPerCore = 2.5), /sandbox\.sizes\.memoryGiBPerCore must be a positive whole number/],
    ['a disk figure', (s) => (s.sizes.diskGiB = { default: 10, ceiling: 20 }), /sandbox\.sizes\.diskGiB is not read: a sandbox's disk follows its CPU at sandbox\.sizes\.diskGiBPerCore/],
    ['a disk ratio of zero', (s) => (s.sizes.diskGiBPerCore = 0), /sandbox\.sizes\.diskGiBPerCore must be a positive whole number/],
    ['a fractional disk ratio', (s) => (s.sizes.diskGiBPerCore = 2.5), /sandbox\.sizes\.diskGiBPerCore must be a positive whole number/],
    ['a zero ephemeral figure', (s) => (s.sizes.ephemeralMiB = 0), /sandbox\.sizes\.ephemeralMiB must be a positive whole number/],
    ['a CPU request factor of zero', (s) => (s.sizes.cpuRequestFactor = 0), /sandbox\.sizes\.cpuRequestFactor must be a number greater than 0 and at most 1/],
    ['a CPU request factor above 1', (s) => (s.sizes.cpuRequestFactor = 1.25), /sandbox\.sizes\.cpuRequestFactor must be a number greater than 0 and at most 1/],
    ['a CPU limit factor of zero', (s) => (s.sizes.cpuLimitFactor = 0), /sandbox\.sizes\.cpuLimitFactor must be a number of at least 1/],
    ['a memory request factor of zero', (s) => (s.sizes.memoryRequestFactor = 0), /sandbox\.sizes\.memoryRequestFactor must be a number greater than 0 and at most 1/],
    ['a memory request factor above 1', (s) => (s.sizes.memoryRequestFactor = 1.25), /sandbox\.sizes\.memoryRequestFactor must be a number greater than 0 and at most 1/],
    ['a size that is no object', (s) => (s.sizes.cpuMillis = 1000), /sandbox\.sizes\.cpuMillis must be an object \(default\)/],
    ['a seeding that is no object', (s) => (s.deadlines.seeding = 120), /sandbox\.deadlines\.seeding must be an object/],
  ];
  for (const [what, change, expected] of cases) {
    const result = withSandbox(change);
    assert.equal(result.ok, false, what);
    assert.ok(!result.ok && result.problems.some((p) => expected.test(p)), `${what}: ${JSON.stringify(!result.ok && result.problems)}`);
  }
});

test('the sandbox preview section is optional, and a complete one is accepted as it is', () => {
  const profile = testManagedRunnerProfile({ sandbox: true });
  assert.ok(profile.sandbox?.preview, 'the fixture carries a preview section');
  assert.deepEqual(parseManagedRunnerProfile(structuredClone(profile)), { ok: true, profile });
  const { preview: _preview, ...noPreview } = profile.sandbox!;
  const without = { ...profile, sandbox: noPreview };
  assert.deepEqual(parseManagedRunnerProfile(structuredClone(without)), { ok: true, profile: without }, 'absent: no previews');
});

test('every sandbox preview field is checked, and a malformed value is refused', () => {
  const withPreview = (change: (sandbox: Record<string, any>) => void) => {
    const profile = structuredClone(testManagedRunnerProfile({ sandbox: true })) as unknown as Record<string, any>;
    change(profile.sandbox);
    return parseManagedRunnerProfile(profile);
  };
  const cases: Array<[string, (s: Record<string, any>) => void, RegExp]> = [
    ['not an object', (s) => (s.preview = 'on'), /sandbox\.preview must be an object with domain, edgeNamespace, hmacKey and edgePublicKey/],
    ['an unknown field', (s) => (s.preview.edge = 'orbit-cloud-ingress'), /sandbox\.preview\.edge is not a preview field/],
    ['no domain', (s) => delete s.preview.domain, /sandbox\.preview\.domain must be a non-empty string/],
    ['a bare label', (s) => (s.preview.domain = 'preview'), /sandbox\.preview\.domain must name a registrable domain with a dot/],
    ['no dot', (s) => (s.preview.domain = 'LOCALHOST'), /sandbox\.preview\.domain must be a DNS subdomain/],
    ['orbitd.io', (s) => (s.preview.domain = 'tenant.orbitd.io'), /sandbox\.preview\.domain must not be orbitd\.io/],
    ['no edge namespace', (s) => delete s.preview.edgeNamespace, /sandbox\.preview\.edgeNamespace must be a non-empty string/],
    ['a namespace that is no label', (s) => (s.preview.edgeNamespace = 'Orbit_Preview'), /sandbox\.preview\.edgeNamespace must be a DNS label/],
    ['no HMAC key', (s) => delete s.preview.hmacKey, /sandbox\.preview\.hmacKey must be a non-empty string/],
    ['a short HMAC key', (s) => (s.preview.hmacKey = 'abc'), /sandbox\.preview\.hmacKey must be the 64 lowercase hex digits/],
    ['an HMAC key that is no hex', (s) => (s.preview.hmacKey = 'g'.repeat(64)), /sandbox\.preview\.hmacKey must be the 64 lowercase hex digits/],
    ['no edge public key', (s) => delete s.preview.edgePublicKey, /sandbox\.preview\.edgePublicKey must be a non-empty string/],
    ['a short edge public key', (s) => (s.preview.edgePublicKey = 'abc'), /sandbox\.preview\.edgePublicKey must be the 64 lowercase hex digits/],
    ['a placeholder domain', (s) => (s.preview.domain = 'REPLACE_ME'), /sandbox\.preview\.domain is still a placeholder/],
  ];
  for (const [what, change, expected] of cases) {
    const result = withPreview(change);
    assert.equal(result.ok, false, what);
    assert.ok(!result.ok && result.problems.some((p) => expected.test(p)), `${what}: ${JSON.stringify(!result.ok && result.problems)}`);
  }
});

test('the optional sandbox example is the section\'s shape, and is refused as it stands', () => {
  const example = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../deploy/managed-runner/manager-profile-sandbox.example.json'), 'utf8'));
  const keys = (value: unknown, prefix = ''): string[] =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value).flatMap(([k, v]) => keys(v, `${prefix}${k}.`))
      : [prefix.slice(0, -1)];
  assert.deepEqual(keys(example).sort(), keys(testManagedRunnerProfile({ sandbox: true }).sandbox).sort());
  const refused = withChange((p) => (p.sandbox = example));
  assert.equal(refused.ok, false);
  assert.ok(!refused.ok && refused.problems.some((p) => /sandbox\.runtimeClass is still a placeholder/.test(p)));
});

test('the volume pool is optional and off unless sized: absent or 0 keeps every volume on demand, and a size is bounded', () => {
  const parsed = parseManagedRunnerProfile(structuredClone(testManagedRunnerProfile()));
  assert.ok(parsed.ok);
  assert.equal((parsed.profile as ManagedRunnerProfile).volumePool, undefined, 'absent: no pool');
  for (const size of [0, 1, MANAGED_VOLUME_POOL_MAX]) {
    const result = withChange((p) => (p.volumePool = { size }));
    assert.ok(result.ok, `size ${size}: ${JSON.stringify(result)}`);
    assert.deepEqual((result.profile as ManagedRunnerProfile).volumePool, { size });
  }
  for (const size of [-1, 1.5, MANAGED_VOLUME_POOL_MAX + 1, '2', null]) {
    const result = withChange((p) => (p.volumePool = { size }));
    assert.equal(result.ok, false, `size ${JSON.stringify(size)} accepted`);
    assert.ok(!result.ok && result.problems.some((problem) => /volumePool\.size must be an integer from 0 to \d+/.test(problem)), JSON.stringify(result));
  }
  const missing = withChange((p) => (p.volumePool = {}));
  assert.equal(missing.ok, false, 'a section without a size is a mistake, not a pool of 0');
});

test('storage.previousClassNames is optional and validates DNS subdomains without repeating className', () => {
  const valid = withChange((p) => {
    p.storage.className = 'runner-data-xfs-ssd';
    p.storage.previousClassNames = ['runner-data-xfs'];
  });
  assert.ok(valid.ok, JSON.stringify(valid));
  assert.deepEqual((valid.profile as ManagedRunnerProfile).storage.previousClassNames, ['runner-data-xfs']);

  const cases: Array<[string, (p: Record<string, any>) => void, RegExp]> = [
    ['not an array', (p) => (p.storage.previousClassNames = 'runner-data-xfs'), /storage\.previousClassNames must be a list of 1 to 8/],
    ['empty array', (p) => (p.storage.previousClassNames = []), /storage\.previousClassNames must be a list of 1 to 8/],
    ['too many entries', (p) => (p.storage.previousClassNames = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']), /storage\.previousClassNames must be a list of 1 to 8/],
    ['invalid DNS subdomain', (p) => (p.storage.previousClassNames = ['Bad_Class']), /storage\.previousClassNames\[0\] must be a DNS subdomain/],
    ['placeholder', (p) => (p.storage.previousClassNames = ['REPLACE_ME']), /storage\.previousClassNames\[0\] is still a placeholder/],
    ['repeats className', (p) => (p.storage.previousClassNames = [p.storage.className]), /storage\.previousClassNames\[0\] must not repeat storage\.className/],
    ['duplicate entry', (p) => (p.storage.previousClassNames = ['old-a', 'old-a']), /storage\.previousClassNames must not repeat old-a/],
  ];
  for (const [what, change, expected] of cases) {
    const result = withChange(change);
    assert.equal(result.ok, false, what);
    assert.ok(!result.ok && result.problems.some((problem) => expected.test(problem)), `${what}: ${JSON.stringify(result)}`);
  }
});
