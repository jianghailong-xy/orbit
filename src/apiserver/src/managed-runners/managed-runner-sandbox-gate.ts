import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { MANAGED_RUNNER_GATE, type ManagedRunnerGate } from './managed-runner-gate';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from './managed-runner-runtime';

/**
 * The Orbit Cloud sandbox switch (docs/sandbox-design.md §3), read with the browser switch's strict table:
 *
 *   ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED absent, empty or `false`   off
 *   ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=true                        on, if managed runners are on AND the profile's backend is Kubernetes
 *   anything else, `1`, `yes` and `on` included                     off, and one warning in the log
 *
 * Compared after trimming and lowercasing, and read once, when the module graph is built; a change takes effect on
 * restart. Under the Docker backend `true` is off with one warning that sandboxes need the Kubernetes backend (S14).
 * With the switch off no session is offered the sandbox tools and every sandbox route answers 404. Neither the install
 * nor an upgrade writes it.
 */
export const MANAGED_RUNNER_SANDBOX_ENABLED_ENV = 'ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED';

export interface ManagedRunnerSandboxGate {
  /** On: the variable said `true`, managed runners are enabled and their backend is Kubernetes. */
  readonly enabled: boolean;
  /** What the environment said that could not be taken as written, or null. */
  readonly problem: string | null;
}

/** The DI token of the process's one effective sandbox gate. */
export const MANAGED_RUNNER_SANDBOX_GATE = Symbol('MANAGED_RUNNER_SANDBOX_GATE');

/** The gate a process without the provider has: off. */
export const MANAGED_RUNNER_SANDBOX_OFF: ManagedRunnerSandboxGate = Object.freeze({ enabled: false, problem: null });

/**
 * The design's table, as a pure function of the variable's value, the managed runner gate and the backend of the
 * profile the manager runs on (`undefined`: none, because managed runners are off or their profile is unusable).
 */
export function readManagedRunnerSandboxGate(
  value: string | undefined,
  managed: Pick<ManagedRunnerGate, 'enabled'>,
  backend: 'kubernetes' | 'docker' | undefined,
): ManagedRunnerSandboxGate {
  const said = (value ?? '').trim().toLowerCase();
  if (said === 'true') {
    if (!managed.enabled || backend === undefined) return MANAGED_RUNNER_SANDBOX_OFF;
    if (backend !== 'kubernetes') {
      return Object.freeze({
        enabled: false,
        problem: `${MANAGED_RUNNER_SANDBOX_ENABLED_ENV}=true needs the Kubernetes managed runner backend, and this deployment runs ${backend}: sandboxes are off`,
      });
    }
    return Object.freeze({ enabled: true, problem: null });
  }
  if (said === '' || said === 'false') return MANAGED_RUNNER_SANDBOX_OFF;
  return Object.freeze({
    enabled: false,
    problem: `${MANAGED_RUNNER_SANDBOX_ENABLED_ENV}=${JSON.stringify(value)} is neither true nor false: sandboxes are off`,
  });
}

/** The backend a runtime runs on, or undefined while there is no usable one. */
export function sandboxBackendOf(runtime: ManagedRunnerRuntime | null | undefined): 'kubernetes' | 'docker' | undefined {
  return runtime?.available ? (runtime.profile.backend ?? 'kubernetes') : undefined;
}

/** The effective sandbox gate of this process: read from configuration once, and its problem logged once. */
export function managedRunnerSandboxGateFrom(
  config: Pick<ConfigService, 'get'>,
  managed: Pick<ManagedRunnerGate, 'enabled'>,
  runtime: ManagedRunnerRuntime | null | undefined,
  log: Pick<Logger, 'warn'> = new Logger('ManagedRunners'),
): ManagedRunnerSandboxGate {
  const gate = readManagedRunnerSandboxGate(config.get<string>(MANAGED_RUNNER_SANDBOX_ENABLED_ENV), managed, sandboxBackendOf(runtime));
  if (gate.problem) log.warn(gate.problem);
  return gate;
}

/** Provides the one sandbox gate to every module, over the global managed runner gate and runtime. */
@Global()
@Module({
  providers: [
    {
      provide: MANAGED_RUNNER_SANDBOX_GATE,
      inject: [ConfigService, MANAGED_RUNNER_GATE, { token: MANAGED_RUNNER_RUNTIME, optional: true }],
      useFactory: (config: ConfigService, managed: ManagedRunnerGate, runtime: ManagedRunnerRuntime | null | undefined) =>
        managedRunnerSandboxGateFrom(config, managed, runtime),
    },
  ],
  exports: [MANAGED_RUNNER_SANDBOX_GATE],
})
export class ManagedRunnerSandboxGateModule {}

/**
 * What a claim says of the sandbox switch (ClaimedSession.sandboxEnabled): `sandboxEnabled` only while it is on. The
 * runner writes it into the engine's environment as ORBIT_SANDBOX=on, and `orbit mcp` and the CLI offer the sandbox
 * tools only then: off, they are absent rather than refused (§12.13).
 */
export function sandboxClaimFields(gate: Pick<ManagedRunnerSandboxGate, 'enabled'> | undefined): { sandboxEnabled?: true } {
  return gate?.enabled ? { sandboxEnabled: true } : {};
}
