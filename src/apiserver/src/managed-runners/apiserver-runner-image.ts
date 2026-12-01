import type { ManagedRunnerRuntime } from './managed-runner-runtime';

/**
 * The runner image this apiserver process pins, as it reports it in its `apiserver_process` row
 * (`runner_image`, written by runners/runner-presence.ts; docs/managed-runner-image-skew-design.md). Every
 * process reports one, so that a process can see whether every live process pins the image it does before
 * it creates a runner Pod or starts an image roll.
 *
 * A leaf on purpose: runner-presence.ts reads the token, and the manager imports runner-presence.ts, so a
 * value import of the runtime from there would close an import cycle. Only types are imported here.
 */
export const APISERVER_RUNNER_IMAGE = Symbol('APISERVER_RUNNER_IMAGE');

/**
 * What a process pins:
 * - `off`: managed runners are switched off, or the profile could not be loaded. Such a process answers the
 *   admission webhook 404 or 503, which refuses every Pod while the gateway points at it.
 * - `none`: the Docker backend, a remote-host profile (`runner.image: "channel"`) included, where no
 *   admission guard reads the pin.
 * - otherwise the Kubernetes profile's `runner.image`, the one image its guard admits.
 * A row with no value at all is a process from a release before this one.
 */
export function apiserverRunnerImage(enabled: boolean, runtime: ManagedRunnerRuntime | null | undefined): string {
  if (!enabled || !runtime?.available) return 'off';
  if (runtime.profile.backend === 'docker') return 'none';
  return runtime.profile.runner.image;
}
