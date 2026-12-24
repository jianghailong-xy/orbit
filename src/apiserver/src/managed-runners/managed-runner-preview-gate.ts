import { Global, Logger, Module, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { MANAGED_RUNNER_GATE, type ManagedRunnerGate } from './managed-runner-gate';
import { MANAGED_RUNNER_SANDBOX_GATE, MANAGED_RUNNER_SANDBOX_OFF, type ManagedRunnerSandboxGate } from './managed-runner-sandbox-gate';

/**
 * The Orbit Cloud sandbox preview switch (docs/cloud-services-design.md §7.2, milestone P1), read with the
 * sandbox switch's strict table:
 *
 *   ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED absent, empty or `false`   off
 *   ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED=true                        on, if the sandbox switch is on
 *   anything else, `1`, `yes` and `on` included                     off, and one warning in the log
 *
 * Compared after trimming and lowercasing, and read once, when the module graph is built; a change takes effect on
 * restart. On only while the sandbox switch is on (which itself needs managed runners on with the Kubernetes
 * backend): with sandboxes off there is nothing to preview, so previews stay off whatever this says. With the
 * switch off no session is offered the preview claim field and no preview route is served. Neither the install
 * nor an upgrade writes it.
 */
export const MANAGED_RUNNER_PREVIEW_ENABLED_ENV = 'ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED';

export interface ManagedRunnerPreviewGate {
  /** On: the variable said `true` and the sandbox switch is on. */
  readonly enabled: boolean;
  /** What the environment said that could not be taken as written, or null. */
  readonly problem: string | null;
}

/** The DI token of the process's one effective preview gate. */
export const MANAGED_RUNNER_PREVIEW_GATE = Symbol('MANAGED_RUNNER_PREVIEW_GATE');

/** The gate a process without the provider has: off. */
export const MANAGED_RUNNER_PREVIEW_OFF: ManagedRunnerPreviewGate = Object.freeze({ enabled: false, problem: null });

/**
 * The design's table, as a pure function of the variable's value and the sandbox gate (which already folds in
 * the managed runner gate and the backend).
 */
export function readManagedRunnerPreviewGate(
  value: string | undefined,
  sandbox: Pick<ManagedRunnerSandboxGate, 'enabled'> | null | undefined,
): ManagedRunnerPreviewGate {
  const said = (value ?? '').trim().toLowerCase();
  if (said === 'true') {
    if (!sandbox?.enabled) return MANAGED_RUNNER_PREVIEW_OFF;
    return Object.freeze({ enabled: true, problem: null });
  }
  if (said === '' || said === 'false') return MANAGED_RUNNER_PREVIEW_OFF;
  return Object.freeze({
    enabled: false,
    problem: `${MANAGED_RUNNER_PREVIEW_ENABLED_ENV}=${JSON.stringify(value)} is neither true nor false: previews are off`,
  });
}

/** The effective preview gate of this process: read from configuration once, and its problem logged once. */
export function managedRunnerPreviewGateFrom(
  config: Pick<ConfigService, 'get'>,
  sandbox: Pick<ManagedRunnerSandboxGate, 'enabled'> | null | undefined,
  log: Pick<Logger, 'warn'> = new Logger('ManagedRunners'),
): ManagedRunnerPreviewGate {
  const gate = readManagedRunnerPreviewGate(config.get<string>(MANAGED_RUNNER_PREVIEW_ENABLED_ENV), sandbox);
  if (gate.problem) log.warn(gate.problem);
  return gate;
}

/** Provides the one preview gate to every module, over the global sandbox gate. */
@Global()
@Module({
  providers: [
    {
      provide: MANAGED_RUNNER_PREVIEW_GATE,
      inject: [ConfigService, { token: MANAGED_RUNNER_SANDBOX_GATE, optional: true }],
      useFactory: (config: ConfigService, sandbox?: ManagedRunnerSandboxGate | null) =>
        managedRunnerPreviewGateFrom(config, sandbox ?? MANAGED_RUNNER_SANDBOX_OFF),
    },
  ],
  exports: [MANAGED_RUNNER_PREVIEW_GATE],
})
export class ManagedRunnerPreviewGateModule {}

/**
 * What a claim says of the preview switch (ClaimedSession.previewEnabled): `previewEnabled` only while it is on. The
 * runner writes it into the engine's environment as ORBIT_PREVIEW=on, and `orbit mcp` and the CLI offer the preview
 * tools only then: off, they are absent rather than refused (§5.1). The one place a session learns whether the
 * preview tools exist.
 */
export function previewClaimFields(gate: Pick<ManagedRunnerPreviewGate, 'enabled'> | null | undefined): { previewEnabled?: true } {
  return gate?.enabled ? { previewEnabled: true } : {};
}
