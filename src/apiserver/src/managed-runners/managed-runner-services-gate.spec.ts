import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Global, Module, type LoggerService } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';

import { MANAGED_RUNNERS_ENABLED_ENV, ManagedRunnerGateModule } from './managed-runner-gate';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from './managed-runner-runtime';
import { ManagedRunnerSandboxGateModule } from './managed-runner-sandbox-gate';
import {
  MANAGED_RUNNER_SERVICES_ENABLED_ENV,
  MANAGED_RUNNER_SERVICES_GATE,
  ManagedRunnerServicesGateModule,
  accountServicesEnabled,
  managedRunnerServicesGateFrom,
  readManagedRunnerServicesGate,
  servicesClaimFields,
  type ManagedRunnerServicesGate,
} from './managed-runner-services-gate';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';

// ORBIT_MANAGED_RUNNER_SERVICES_ENABLED, row by row: the sandbox and preview switches' strict table,
// and on only with the sandbox switch on.

const ON = { enabled: true };
const OFF = { enabled: false };

const TABLE: ReadonlyArray<{ said: string | undefined; sandbox: { enabled: boolean }; enabled: boolean; warns: RegExp | null }> = [
  { said: undefined, sandbox: ON, enabled: false, warns: null },
  { said: '', sandbox: ON, enabled: false, warns: null },
  { said: '   ', sandbox: ON, enabled: false, warns: null },
  { said: 'false', sandbox: ON, enabled: false, warns: null },
  { said: ' FALSE ', sandbox: ON, enabled: false, warns: null },
  { said: 'true', sandbox: ON, enabled: true, warns: null },
  { said: ' TRUE ', sandbox: ON, enabled: true, warns: null },
  { said: '\tTrUe\n', sandbox: ON, enabled: true, warns: null },
  { said: '1', sandbox: ON, enabled: false, warns: /neither true nor false: hosted services are off/ },
  { said: 'yes', sandbox: ON, enabled: false, warns: /neither true nor false/ },
  { said: 'on', sandbox: ON, enabled: false, warns: /neither true nor false/ },
  { said: 'truee', sandbox: ON, enabled: false, warns: /neither true nor false/ },
  { said: '"true"', sandbox: ON, enabled: false, warns: /neither true nor false/ },
  // The sandbox switch off: no hosted services, whatever this says, and no new warning of its own.
  { said: 'true', sandbox: OFF, enabled: false, warns: null },
  { said: ' TRUE ', sandbox: OFF, enabled: false, warns: null },
  { said: undefined, sandbox: OFF, enabled: false, warns: null },
  { said: 'yes', sandbox: OFF, enabled: false, warns: /neither true nor false/ },
  // No sandbox gate provided: off.
  { said: 'true', sandbox: undefined as unknown as { enabled: boolean }, enabled: false, warns: null },
  { said: undefined, sandbox: undefined as unknown as { enabled: boolean }, enabled: false, warns: null },
];

for (const row of TABLE) {
  const name = `${MANAGED_RUNNER_SERVICES_ENABLED_ENV}=${JSON.stringify(row.said)} with sandboxes ${row.sandbox?.enabled ? 'on' : 'off'}`
    + ` is ${row.enabled ? 'on' : 'off'}${row.warns ? ', with one warning' : ''}`;
  test(name, () => {
    const gate = readManagedRunnerServicesGate(row.said, row.sandbox);
    assert.equal(gate.enabled, row.enabled);
    assert.equal(gate.problem !== null, row.warns !== null);
    if (row.warns) assert.match(gate.problem!, row.warns);

    const warnings: string[] = [];
    const read = managedRunnerServicesGateFrom(
      { get: () => row.said as never },
      row.sandbox,
      { warn: (message: string) => void warnings.push(message) },
    );
    assert.deepEqual(read, gate);
    assert.equal(warnings.length, row.warns ? 1 : 0, 'an unreadable value is logged exactly once, a readable one never');
  });
}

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
  sandboxEnv: string | undefined,
): Promise<{ gate: ManagedRunnerServicesGate; warnings: string[] }> {
  @Global()
  @Module({
    providers: [{ provide: MANAGED_RUNNER_RUNTIME, useValue: runtime }],
    exports: [MANAGED_RUNNER_RUNTIME],
  })
  class RuntimeModule {}
  @Module({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      ManagedRunnerGateModule,
      RuntimeModule,
      ManagedRunnerSandboxGateModule,
      ManagedRunnerServicesGateModule,
    ],
  })
  class Harness {}
  const warnings: string[] = [];
  const logger: LoggerService = { log: () => undefined, error: () => undefined, warn: (m: unknown) => void warnings.push(String(m)) };
  return withEnv({ ...env, ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED: sandboxEnv }, async () => {
    const app = await NestFactory.createApplicationContext(Harness, { logger, abortOnError: false });
    try {
      return {
        gate: app.get<ManagedRunnerServicesGate>(MANAGED_RUNNER_SERVICES_GATE),
        warnings: warnings.filter((w) => w.includes(MANAGED_RUNNER_SERVICES_ENABLED_ENV)),
      };
    } finally {
      await app.close();
    }
  });
}

test('through DI the services gate reads the switch and the sandbox gate, once', async () => {
  const kubernetes = { available: true, profile: testManagedRunnerProfile() } as unknown as ManagedRunnerRuntime;

  const on = await effective({ [MANAGED_RUNNERS_ENABLED_ENV]: 'true', [MANAGED_RUNNER_SERVICES_ENABLED_ENV]: ' TRUE ' }, kubernetes, 'true');
  assert.equal(on.gate.enabled, true);
  assert.equal(on.warnings.length, 0);

  const sandboxOff = await effective({ [MANAGED_RUNNERS_ENABLED_ENV]: 'true', [MANAGED_RUNNER_SERVICES_ENABLED_ENV]: 'true' }, kubernetes, 'false');
  assert.equal(sandboxOff.gate.enabled, false, 'no services without sandboxes');
  assert.equal(sandboxOff.warnings.length, 0);

  const absent = await effective({ [MANAGED_RUNNERS_ENABLED_ENV]: 'true', [MANAGED_RUNNER_SERVICES_ENABLED_ENV]: undefined }, kubernetes, 'true');
  assert.equal(absent.gate.enabled, false, 'off by default');
  assert.equal(absent.warnings.length, 0);

  const unreadable = await effective({ [MANAGED_RUNNERS_ENABLED_ENV]: 'true', [MANAGED_RUNNER_SERVICES_ENABLED_ENV]: 'yes' }, kubernetes, 'true');
  assert.equal(unreadable.gate.enabled, false);
  assert.equal(unreadable.warnings.length, 1, 'one warning for the process');
});

test('claim fields and account preference servicesEnabled', () => {
  assert.deepEqual(servicesClaimFields({ enabled: true }), { servicesEnabled: true });
  assert.deepEqual(servicesClaimFields({ enabled: false }), {});
  assert.deepEqual(servicesClaimFields(undefined), {});
  assert.deepEqual(servicesClaimFields(null), {});
  for (const row of TABLE) {
    const claim = servicesClaimFields(readManagedRunnerServicesGate(row.said, row.sandbox));
    assert.equal('servicesEnabled' in claim, row.enabled);
  }
  assert.equal(accountServicesEnabled(null), true);
  assert.equal(accountServicesEnabled({ preferences: null }), true);
  assert.equal(accountServicesEnabled({ preferences: {} }), true);
  assert.equal(accountServicesEnabled({ preferences: { servicesEnabled: true } }), true);
  assert.equal(accountServicesEnabled({ preferences: { servicesEnabled: false } }), false);
});

test('the services gate is off without the sandbox gate', async () => {
  @Module({ imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), ManagedRunnerServicesGateModule] })
  class Bare {}
  await withEnv({ [MANAGED_RUNNER_SERVICES_ENABLED_ENV]: 'true' }, async () => {
    const app = await NestFactory.createApplicationContext(Bare, { logger: false, abortOnError: false });
    try {
      assert.equal(app.get<ManagedRunnerServicesGate>(MANAGED_RUNNER_SERVICES_GATE).enabled, false);
    } finally {
      await app.close();
    }
  });
});
