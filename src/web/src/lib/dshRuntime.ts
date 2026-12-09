import type { RunnerEngineHealth } from '@orbit/shared';

/**
 * What the clients need to know about DeepSeek Harness (`dsh`) that no other engine shares.
 *
 * Harness has no sign-in on the runner: it runs on a DeepSeek key — the same key Claude Code and
 * OpenCode run on (docs/provider-engine-contract.md §2.1) — handed to the session at dispatch. So a
 * runner can only be asked whether it can START Harness — it declares `provider:dsh`, and its engine
 * report says the pinned CLI is installed on a platform it admits — never whether a key works: the
 * handshake and the model catalogue do not validate one (docs/deepseek-harness-runtime-
 * environment.md, "目录与健康状态"). An invalid key surfaces in the session that used it.
 */

/** The retired preset keys were connected from for Harness before it became an engine. A row made
 *  from it is a DeepSeek key like any other, and its old connect address leads to DeepSeek's. */
export const DSH_PRESET_SLUG = 'deepseek-harness';
/** Where the DeepSeek key Harness runs on is connected. */
export const DSH_CONNECT_HREF = '/settings/providers/new/deepseek';
/** The heartbeat capability the server requires before it creates, resumes or hands out a dsh
 *  session (sessions.service, queue.service). */
export const DSH_RUNNER_CAPABILITY = 'provider:dsh';

/** Why a runner can't start Harness, most fundamental first, or `ready`. */
export type DshRunnerState =
  | 'ready'
  | 'updateRunner'
  | 'unsupportedPlatform'
  | 'notInstalled'
  | 'unsupportedVersion';

export interface DshRunnerFacts {
  capabilities?: readonly string[] | null;
  engines?: RunnerEngineHealth[] | null;
}

/**
 * Whether this runner can start a Harness session. The capability is the server's own gate, so a
 * runner that doesn't declare it is `updateRunner` whatever else it reports. With it, the engine
 * report decides; a runner that declared Harness but hasn't reported its engines yet claims
 * nothing, and stays `ready` — the session itself will say if it can't start.
 */
export function dshRunnerState(runner: DshRunnerFacts | null | undefined): DshRunnerState {
  if (!runner?.capabilities?.includes(DSH_RUNNER_CAPABILITY)) return 'updateRunner';
  const health = runner.engines?.find((engine) => engine.engine === 'dsh');
  if (!health) return 'ready';
  if (/^DSH_(PLATFORM|NODE)_UNSUPPORTED/.test(health.installationError ?? '')) return 'unsupportedPlatform';
  if (!health.installed) return 'notInstalled';
  if (health.dsh && !health.dsh.versionCompatible) return 'unsupportedVersion';
  return 'ready';
}

/** The words a picker row or a runner line uses for a state that blocks a session. */
export const DSH_STATE_LABEL: Record<Exclude<DshRunnerState, 'ready'>, string> = {
  updateRunner: 'Update runner',
  unsupportedPlatform: 'Not supported here',
  notInstalled: 'Not installed',
  unsupportedVersion: 'Unsupported version',
};

/** One sentence on what to do about it. */
/** Under a ready row: why it says Uses API keys (docs/mocks/engine-api-key board 10). */
export const DSH_KEY_ONLY_HINT = 'Runs only on a DeepSeek key — it has no sign-in of its own.';

export const DSH_STATE_HINT: Record<Exclude<DshRunnerState, 'ready'>, string> = {
  updateRunner: 'This runner predates DeepSeek Harness. It updates itself when no session is running on it.',
  unsupportedPlatform: 'DeepSeek Harness 0.2.0-rc.2 runs on Linux, macOS and Windows runners with Node 26 only.',
  notInstalled: 'Install DeepSeek Harness on this runner from the Machines & models page.',
  unsupportedVersion: 'This runner has a DeepSeek Harness version Orbit does not support. Reinstall it from the Machines & models page.',
};

/**
 * Whether an approval card may offer "Always allow" on this runtime. Harness's approval bridge
 * (runner dsh_permissions.go) answers each ask once — allow-once or reject-once — and drops
 * remember rules; the server only forwards rules for the runner to apply, so on Harness the next
 * call would ask again. Offering it there would promise something nothing does.
 */
export const approvalRememberOffered = (runtime: string): boolean => runtime !== 'dsh';

/** What went wrong in a Harness session, when the runner's message says so. */
export type DshRepair = 'needsKey' | 'invalidKey' | 'updateRunner' | 'notInstalled' | 'unsupportedPlatform';

/** dsh_health.go's dshKeyRejectedPattern; OrbitKit's `DshRuntime.keyRejectedPattern`. */
export const DSH_KEY_REJECTED_PATTERN = /api key(?:: *\S+)? is invalid/;

/**
 * Read a runner or server message about a Harness session for the remedy it implies. The fixed
 * `DSH_*` codes come from the runner (dsh_environment.go, dsh_install.go, dsh_health.go); a
 * `DSH_REQUEST_FAILED` lead is the runner's verdict from an upstream status, and wins over any
 * wording. Without a code, the key-rejection phrases are the same evidence the runner's own
 * dshRequestValidation accepts as "invalid" — anything vaguer (a rate limit, a 5xx, a dropped
 * connection) is not treated as a bad key.
 */
export function dshRepair(message: string | null | undefined): DshRepair | null {
  const text = message ?? '';
  if (text.startsWith('DSH_REQUEST_FAILED')) return null;
  if (text.includes('DSH_CREDENTIAL_MISSING')) return 'needsKey';
  if (text.includes('DSH_CREDENTIAL_INVALID')) return 'invalidKey';
  if (text.startsWith('DeepSeek Harness requires a newer Orbit runner')) return 'updateRunner';
  if (text.includes('DSH_NOT_INSTALLED')) return 'notInstalled';
  if (/DSH_(PLATFORM|NODE)_UNSUPPORTED/.test(text)) return 'unsupportedPlatform';
  const lower = text.toLowerCase();
  if (!lower.startsWith('dsh ')) return null;
  if (lower.includes('no api key') || lower.includes('missing api key')) return 'needsKey';
  if (
    ['invalid api key', 'api key is invalid', 'authentication_error', 'authentication fails', 'unauthorized', 'status 401', 'status code 401', 'http 401', 'revoked api key', 'api key has been revoked', 'invalid credentials'].some(
      (evidence) => lower.includes(evidence),
    )
    // The real DeepSeek 401 puts the masked key in between: "Your api key: ****0000 is invalid".
    || DSH_KEY_REJECTED_PATTERN.test(lower)
  ) {
    return 'invalidKey';
  }
  return null;
}
