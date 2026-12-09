import type { AntigravityGoogleLogin, RunnerAntigravityState } from '@orbit/shared';
import { sanitizeRunnerEngines } from './runner-engines';
import { runnerOs } from './runner-platform';

/** Runner relays an Antigravity Google sign-in (src/runner-go/login.go). One that does not has no
 *  such sign-in at all, so a start would only ever come back failed. */
export const ANTIGRAVITY_GOOGLE_LOGIN_V1 = 'antigravity-google-login/v1';

/** Runner also relays it on macOS, where agy is kept to a token file per account the way it is on
 *  Linux (src/runner-go/antigravity_google_pty_darwin.go). A Mac runner without it refuses the sign-in
 *  itself, and is one an update fixes. */
export const ANTIGRAVITY_GOOGLE_LOGIN_MACOS_V1 = 'antigravity-google-login-macos/v1';

/** Runner also relays it on Windows, in a pseudoconsole it hosts itself
 *  (src/runner-go/pty_host_windows.go). A Windows runner without it refuses the sign-in itself, and
 *  is one an update fixes. */
export const ANTIGRAVITY_GOOGLE_LOGIN_WINDOWS_V1 = 'antigravity-google-login-windows/v1';

/** The relay each platform that came after Linux declares, by the OS a runner names. */
const PLATFORM_RELAY: Readonly<Record<string, string>> = {
  darwin: ANTIGRAVITY_GOOGLE_LOGIN_MACOS_V1,
  windows: ANTIGRAVITY_GOOGLE_LOGIN_WINDOWS_V1,
};

/** The refusal for a runner that does not declare it, from the start and from the heartbeat alike. */
export const ANTIGRAVITY_GOOGLE_LOGIN_TOO_OLD =
  'This runner is too old to sign Antigravity in with Google — update it, then try again.';

export function hasGeminiEnvKey(env: unknown): boolean {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return false;
  const key = (env as Record<string, unknown>).GEMINI_API_KEY;
  return typeof key === 'string' && key.trim() !== '';
}

/**
 * Whether Orbit can sign this runner's Antigravity into Google, from what its last heartbeat
 * declared: the relay itself, then the platform's own — a Mac runner declares the macOS relay too,
 * a Windows runner the Windows one (an older runner there refuses the sign-in, so it needs
 * updating). The runner is built for Linux, macOS and Windows, and signs in on all three; a runner
 * that relays it but has not named its platform is let through, as a Linux one is.
 */
export function antigravityGoogleLogin(runner: { capabilities?: readonly string[] }): AntigravityGoogleLogin {
  if (!runner.capabilities?.includes(ANTIGRAVITY_GOOGLE_LOGIN_V1)) return 'needs_update';
  const relay = PLATFORM_RELAY[runnerOs(runner.capabilities) ?? ''];
  return relay && !runner.capabilities.includes(relay) ? 'needs_update' : 'available';
}

/** An Antigravity sign-in still running on the machine: started, waiting for its code, or dismissed
 *  with its cancel not yet handed over (RunnersService.cancelLogin). */
export function antigravitySignInUnderWay(runner: { loginEngine?: string | null; loginStatus?: string | null }): boolean {
  return (
    runner.loginEngine === 'antigravity' &&
    (runner.loginStatus === 'pending' || runner.loginStatus === 'awaiting_code' || runner.loginStatus === 'cancelling')
  );
}

/** Why a Google sign-in is not started on this runner, in words for whoever asked — or null when
 *  it can be. */
export function antigravityGoogleLoginRefusal(runner: { capabilities?: readonly string[] }): string | null {
  return antigravityGoogleLogin(runner) === 'needs_update' ? ANTIGRAVITY_GOOGLE_LOGIN_TOO_OLD : null;
}

/** Persisted provider declarations share Runner.capabilities with named protocol capabilities. */
export function antigravityState(runner: { capabilities?: readonly string[]; engines: unknown }): RunnerAntigravityState {
  const health = sanitizeRunnerEngines(runner.engines)?.find((entry) => entry.engine === 'antigravity');
  // A runner from before Google sign-in names no source, and the env key is all its yes can mean.
  const authSource = health?.authSource ?? (health?.auth === 'yes' ? 'env_key' : null);
  return {
    supported: runner.capabilities?.includes('provider:antigravity') ?? false,
    installed: health?.installed ?? null,
    version: health?.version ?? null,
    // A Google sign-in the probe could not read still counts: only a definite `no` takes it away,
    // as only a definite `no` refuses a session (signedOutEngineRefusal). So does any Google account
    // the runner added: a session can start on it (automaticAccount) whatever Default's says.
    envKeyAvailable:
      health?.auth === 'yes' ||
      (health?.auth === 'unknown' && authSource === 'google') ||
      (health?.accounts ?? []).some((account) => account.id !== 'default' && account.auth !== 'no'),
    authSource,
    googleLogin: antigravityGoogleLogin(runner),
  };
}
