import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { MANAGED_RUNNER_SANDBOX_GATE, MANAGED_RUNNER_SANDBOX_OFF, type ManagedRunnerSandboxGate } from './managed-runner-sandbox-gate';

/**
 * The Orbit Cloud hosted services switch (docs/cloud-services-design.md §5, §7.2, milestone S1), read with the
 * sandbox and preview switches' strict table:
 *
 *   ORBIT_MANAGED_RUNNER_SERVICES_ENABLED absent, empty or `false`   off
 *   ORBIT_MANAGED_RUNNER_SERVICES_ENABLED=true                       on, if the sandbox switch is on
 *   anything else, `1`, `yes` and `on` included                      off, and one warning in the log
 *
 * Compared after trimming and lowercasing, and read once, when the module graph is built; a change takes effect on
 * restart. On only while the sandbox switch is on (which itself needs managed runners on with the Kubernetes
 * backend): hosted services share gVisor, `orbit-sandbox-base`, and the edge ingress path with Linux sandboxes.
 * With the switch off no session is offered the service tools and every service route answers 404. Neither the
 * install nor an upgrade writes it.
 */
export const MANAGED_RUNNER_SERVICES_ENABLED_ENV = 'ORBIT_MANAGED_RUNNER_SERVICES_ENABLED';

export interface ManagedRunnerServicesGate {
  /** On: the variable said `true` and the sandbox switch is on. */
  readonly enabled: boolean;
  /** What the environment said that could not be taken as written, or null. */
  readonly problem: string | null;
}

/** The DI token of the process's one effective hosted services gate. */
export const MANAGED_RUNNER_SERVICES_GATE = Symbol('MANAGED_RUNNER_SERVICES_GATE');

/** The gate a process without the provider has: off. */
export const MANAGED_RUNNER_SERVICES_OFF: ManagedRunnerServicesGate = Object.freeze({ enabled: false, problem: null });

/**
 * The strict table, as a pure function of the variable's value and the sandbox gate (which already folds in
 * the managed runner gate and the Kubernetes backend).
 */
export function readManagedRunnerServicesGate(
  value: string | undefined,
  sandbox: Pick<ManagedRunnerSandboxGate, 'enabled'> | null | undefined,
): ManagedRunnerServicesGate {
  const said = (value ?? '').trim().toLowerCase();
  if (said === 'true') {
    if (!sandbox?.enabled) return MANAGED_RUNNER_SERVICES_OFF;
    return Object.freeze({ enabled: true, problem: null });
  }
  if (said === '' || said === 'false') return MANAGED_RUNNER_SERVICES_OFF;
  return Object.freeze({
    enabled: false,
    problem: `${MANAGED_RUNNER_SERVICES_ENABLED_ENV}=${JSON.stringify(value)} is neither true nor false: hosted services are off`,
  });
}

/** The effective services gate of this process: read from configuration once, and its problem logged once. */
export function managedRunnerServicesGateFrom(
  config: Pick<ConfigService, 'get'>,
  sandbox: Pick<ManagedRunnerSandboxGate, 'enabled'> | null | undefined,
  log: Pick<Logger, 'warn'> = new Logger('ManagedRunners'),
): ManagedRunnerServicesGate {
  const gate = readManagedRunnerServicesGate(config.get<string>(MANAGED_RUNNER_SERVICES_ENABLED_ENV), sandbox);
  if (gate.problem) log.warn(gate.problem);
  return gate;
}

/** Provides the one hosted services gate to every module, over the global sandbox gate. */
@Global()
@Module({
  providers: [
    {
      provide: MANAGED_RUNNER_SERVICES_GATE,
      inject: [ConfigService, { token: MANAGED_RUNNER_SANDBOX_GATE, optional: true }],
      useFactory: (config: ConfigService, sandbox?: ManagedRunnerSandboxGate | null) =>
        managedRunnerServicesGateFrom(config, sandbox ?? MANAGED_RUNNER_SANDBOX_OFF),
    },
  ],
  exports: [MANAGED_RUNNER_SERVICES_GATE],
})
export class ManagedRunnerServicesGateModule {}

/**
 * What a claim says of the hosted services switch: `servicesEnabled` only while it is on. Off, the service
 * tools are absent rather than refused (§5).
 */
export function servicesClaimFields(gate: Pick<ManagedRunnerServicesGate, 'enabled'> | null | undefined): { servicesEnabled?: true } {
  return gate?.enabled ? { servicesEnabled: true } : {};
}

/** The account's own switch (Settings → Services, `servicesEnabled`): on unless its owner turned it off. */
export function accountServicesEnabled(
  account: { preferences: unknown; user?: { preferences: unknown } | null } | null,
): boolean {
  const prefs = ((account?.user ?? account)?.preferences ?? {}) as { servicesEnabled?: unknown };
  return prefs.servicesEnabled !== false;
}
