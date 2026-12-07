import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Global, Module, type LoggerService } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';

import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { MANAGED_RUNNERS_ENABLED_ENV, ManagedRunnerGateModule } from './managed-runner-gate';
import {
  MANAGED_RUNNER_SANDBOX_ENABLED_ENV,
  MANAGED_RUNNER_SANDBOX_GATE,
  ManagedRunnerSandboxGateModule,
  managedRunnerSandboxGateFrom,
  readManagedRunnerSandboxGate,
  sandboxBackendOf,
  sandboxClaimFields,
  type ManagedRunnerSandboxGate,
} from './managed-runner-sandbox-gate';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from './managed-runner-runtime';

// ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED, row by row (docs/sandbox-design.md §3): the browser switch's strict table,
// and on only with managed runners on and the Kubernetes backend.

const ON = { enabled: true };
const OFF = { enabled: false };
type Backend = 'kubernetes' | 'docker' | undefined;

const TABLE: ReadonlyArray<{ said: string | undefined; managed: { enabled: boolean }; backend: Backend; enabled: boolean; warns: RegExp | null }> = [
  { said: undefined, managed: ON, backend: 'kubernetes', enabled: false, warns: null },
  { said: '', managed: ON, backend: 'kubernetes', enabled: false, warns: null },
  { said: '   ', managed: ON, backend: 'kubernetes', enabled: false, warns: null },
  { said: 'false', managed: ON, backend: 'kubernetes', enabled: false, warns: null },
  { said: ' FALSE ', managed: ON, backend: 'kubernetes', enabled: false, warns: null },
  { said: 'true', managed: ON, backend: 'kubernetes', enabled: true, warns: null },
  { said: ' TRUE ', managed: ON, backend: 'kubernetes', enabled: true, warns: null },
  { said: '\tTrUe\n', managed: ON, backend: 'kubernetes', enabled: true, warns: null },
  { said: '1', managed: ON, backend: 'kubernetes', enabled: false, warns: /neither true nor false: sandboxes are off/ },
  { said: 'yes', managed: ON, backend: 'kubernetes', enabled: false, warns: /neither true nor false/ },
  { said: 'on', managed: ON, backend: 'kubernetes', enabled: false, warns: /neither true nor false/ },
  { said: 'truee', managed: ON, backend: 'kubernetes', enabled: false, warns: /neither true nor false/ },
  { said: '"true"', managed: ON, backend: 'kubernetes', enabled: false, warns: /neither true nor false/ },
  // Managed runners off: no sandboxes, whatever the switch says, and no profile to say the backend.
  { said: 'true', managed: OFF, backend: undefined, enabled: false, warns: null },
  { said: ' TRUE ', managed: OFF, backend: undefined, enabled: false, warns: null },
  { said: undefined, managed: OFF, backend: undefined, enabled: false, warns: null },
  { said: 'yes', managed: OFF, backend: undefined, enabled: false, warns: /neither true nor false/ },
  // Managed runners on but their profile unusable: no backend, no sandboxes.
  { said: 'true', managed: ON, backend: undefined, enabled: false, warns: null },
  // The Docker backend: on is off, with one warning (S14); anything else is as above.
  { said: 'true', managed: ON, backend: 'docker', enabled: false, warns: /needs the Kubernetes managed runner backend, and this deployment runs docker/ },
  { said: ' TRUE ', managed: ON, backend: 'docker', enabled: false, warns: /needs the Kubernetes/ },
  { said: undefined, managed: ON, backend: 'docker', enabled: false, warns: null },
  { said: 'false', managed: ON, backend: 'docker', enabled: false, warns: null },
  { said: 'on', managed: ON, backend: 'docker', enabled: false, warns: /neither true nor false/ },
];

for (const row of TABLE) {
  const name = `${MANAGED_RUNNER_SANDBOX_ENABLED_ENV}=${JSON.stringify(row.said)} with managed runners ${row.managed.enabled ? 'on' : 'off'}`
    + `, backend ${row.backend ?? 'none'} is ${row.enabled ? 'on' : 'off'}${row.warns ? ', with one warning' : ''}`;
  test(name, () => {
    const gate = readManagedRunnerSandboxGate(row.said, row.managed, row.backend);
    assert.equal(gate.enabled, row.enabled);
    assert.equal(gate.problem !== null, row.warns !== null);
    if (row.warns) assert.match(gate.problem!, row.warns);

    const warnings: string[] = [];
    const runtime = row.backend === undefined ? null : ({ available: true, profile: { backend: row.backend } } as unknown as ManagedRunnerRuntime);
    const read = managedRunnerSandboxGateFrom({ get: () => row.said as never }, row.managed, runtime,
      { warn: (message: string) => void warnings.push(message) });
    assert.deepEqual(read, gate);
    assert.equal(warnings.length, row.warns ? 1 : 0, 'an unreadable value is logged exactly once, a readable one never');
  });
}

test('the backend is the profile\'s, "kubernetes" when it says nothing, and none without a usable runtime', () => {
  const available = (profile: object) => ({ available: true, profile }) as unknown as ManagedRunnerRuntime;
  assert.equal(sandboxBackendOf(available(testManagedRunnerProfile())), 'kubernetes', 'a profile written before the field existed');
  assert.equal(sandboxBackendOf(available({ backend: 'kubernetes' })), 'kubernetes');
  assert.equal(sandboxBackendOf(available({ backend: 'docker' })), 'docker');
  assert.equal(sandboxBackendOf({ available: false, problems: ['no profile'] }), undefined);
  assert.equal(sandboxBackendOf(null), undefined);
  assert.equal(sandboxBackendOf(undefined), undefined);
});

async function withEnv<T>(env: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await run();
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function effective(
  env: Record<string, string | undefined>,
  runtime: ManagedRunnerRuntime | null,
): Promise<{ gate: ManagedRunnerSandboxGate; warnings: string[] }> {
  // Global, as ManagedRunnerModule is.
  @Global()
  @Module({
    providers: [{ provide: MANAGED_RUNNER_RUNTIME, useValue: runtime }],
    exports: [MANAGED_RUNNER_RUNTIME],
  })
  class RuntimeModule {}
  @Module({
    imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), ManagedRunnerGateModule, RuntimeModule, ManagedRunnerSandboxGateModule],
  })
  class Harness {}
  const warnings: string[] = [];
  const logger: LoggerService = { log: () => undefined, error: () => undefined, warn: (m: unknown) => void warnings.push(String(m)) };
  return withEnv(env, async () => {
    const app = await NestFactory.createApplicationContext(Harness, { logger, abortOnError: false });
    try {
      return { gate: app.get<ManagedRunnerSandboxGate>(MANAGED_RUNNER_SANDBOX_GATE), warnings: warnings.filter((w) => w.includes(MANAGED_RUNNER_SANDBOX_ENABLED_ENV)) };
    } finally {
      await app.close();
    }
  });
}

test('through DI the sandbox gate reads the switch, the managed runner gate and the runtime\'s backend, once', async () => {
  const kubernetes = { available: true, profile: testManagedRunnerProfile() } as unknown as ManagedRunnerRuntime;
  const docker = { available: true, profile: { backend: 'docker' } } as unknown as ManagedRunnerRuntime;

  const on = await effective({ [MANAGED_RUNNERS_ENABLED_ENV]: 'true', [MANAGED_RUNNER_SANDBOX_ENABLED_ENV]: ' TRUE ' }, kubernetes);
  assert.equal(on.gate.enabled, true);
  assert.equal(on.warnings.length, 0);

  const managedOff = await effective({ [MANAGED_RUNNERS_ENABLED_ENV]: undefined, [MANAGED_RUNNER_SANDBOX_ENABLED_ENV]: 'true' }, null);
  assert.equal(managedOff.gate.enabled, false, 'no sandboxes without managed runners');

  const absent = await effective({ [MANAGED_RUNNERS_ENABLED_ENV]: 'true', [MANAGED_RUNNER_SANDBOX_ENABLED_ENV]: undefined }, kubernetes);
  assert.equal(absent.gate.enabled, false, 'off by default');
  assert.equal(absent.warnings.length, 0);

  const underDocker = await effective({ [MANAGED_RUNNERS_ENABLED_ENV]: 'true', [MANAGED_RUNNER_SANDBOX_ENABLED_ENV]: 'true' }, docker);
  assert.equal(underDocker.gate.enabled, false);
  assert.equal(underDocker.warnings.length, 1, 'one warning for the process under Docker');
  assert.match(underDocker.warnings[0], /Kubernetes/);

  const unreadable = await effective({ [MANAGED_RUNNERS_ENABLED_ENV]: 'true', [MANAGED_RUNNER_SANDBOX_ENABLED_ENV]: 'on' }, kubernetes);
  assert.equal(unreadable.gate.enabled, false);
  assert.equal(unreadable.warnings.length, 1, 'one warning for the process');
});

test('a claim says sandboxEnabled only with the gate on, so the sandbox tools are absent otherwise (§12.13)', () => {
  assert.deepEqual(sandboxClaimFields({ enabled: true }), { sandboxEnabled: true });
  assert.deepEqual(sandboxClaimFields({ enabled: false }), {}, 'off: nothing said, so the runner spawns without the tools');
  assert.deepEqual(sandboxClaimFields(undefined), {}, 'no gate provided: off');
  for (const row of TABLE) {
    const claim = sandboxClaimFields(readManagedRunnerSandboxGate(row.said, row.managed, row.backend));
    assert.equal('sandboxEnabled' in claim, row.enabled, `${JSON.stringify(row.said)} / ${row.backend}`);
  }
});
