import type { MessageKey } from '@orbit/shared';
import { ApiError } from '../api';
import { codeChallengeOf, createCodeVerifier } from './googleSignIn';
import { englishTranslator, type Translator } from './locale';

/**
 * Signing in to Orbit with Apple, the Web's half (mirroring googleSignIn.ts): the login page proves
 * it is the tab that started a sign-in by a PKCE pair of its own — the challenge goes to
 * /api/auth/apple/start, the verifier stays in this tab's sessionStorage beside `next` and is shown
 * only to POST /api/auth/apple/exchange, with the one-time ticket the callback brings back.
 */

export interface AppleSignInStart {
  verifier: string;
  /** The login page's own `next`, raw: loginDestination judges it on the way out. */
  next: string | null;
}

const STARTED_KEY = 'orbit_apple_sign_in';

/**
 * Leave for Apple: keep a fresh verifier and `next` in this tab, then send the browser to /start
 * with the verifier's challenge. Throws where it cannot (no WebCrypto off HTTPS, or storage refused).
 */
export async function startAppleSignIn(next: string | null): Promise<void> {
  const verifier = createCodeVerifier();
  const challenge = await codeChallengeOf(verifier);
  sessionStorage.setItem(STARTED_KEY, JSON.stringify({ verifier, next } satisfies AppleSignInStart));
  location.assign(`/api/auth/apple/start?client=web&code_challenge=${challenge}`);
}

/**
 * The sign-in this tab started, taken out as it is read so that it is used at most once; null when
 * this tab started none — Apple's answer arrived in another tab or browser, or the tab lost it.
 */
export function takeAppleSignIn(): AppleSignInStart | null {
  try {
    const raw = sessionStorage.getItem(STARTED_KEY);
    sessionStorage.removeItem(STARTED_KEY);
    const started = JSON.parse(raw ?? 'null') as Partial<AppleSignInStart> | null;
    if (typeof started?.verifier !== 'string') return null;
    return { verifier: started.verifier, next: typeof started.next === 'string' ? started.next : null };
  } catch {
    return null;
  }
}

const FAILURE_KEYS: Record<string, MessageKey> = {
  APPLE_NOT_CONFIGURED: 'auth.errorAppleNotConfiguredWeb',
  APPLE_RATE_LIMITED: 'auth.errorAppleRateLimitedWeb',
  APPLE_SIGN_IN_BUSY: 'auth.errorAppleSignInBusyWeb',
  APPLE_BAD_REQUEST: 'auth.errorAppleBadRequestWeb',
  APPLE_FLOW_EXPIRED: 'auth.errorAppleFlowExpiredWeb',
  APPLE_CANCELLED: 'auth.errorAppleCancelledWeb',
  APPLE_SIGN_IN_FAILED: 'auth.errorAppleSignInFailedWeb',
  APPLE_FLOW_MISMATCH: 'auth.errorAppleFlowMismatchWeb',
  SETUP_REQUIRED: 'auth.errorSetupRequiredWeb',
  APPLE_EMAIL_MISSING: 'auth.errorAppleEmailMissing',
  APPLE_EMAIL_AMBIGUOUS: 'auth.errorAppleEmailAmbiguous',
  APPLE_ACCOUNT_MISMATCH: 'auth.errorAppleAccountMismatch',
  APPLE_EMAIL_NOT_AUTHORITATIVE: 'auth.errorAppleEmailNotAuthoritative',
  APPLE_ACCOUNT_NOT_FOUND: 'auth.errorAppleAccountNotFound',
  ACCOUNT_DISABLED: 'auth.errorAccountDisabled',
};

/** Apple's answer came to a tab that holds no verifier for it: the ticket was spent unused. */
export const APPLE_SIGN_IN_NOT_FROM_THIS_TAB = englishTranslator.t('auth.errorAppleNotFromThisTab');

/** The page could not leave for Apple at all (see startAppleSignIn). */
export const APPLE_SIGN_IN_UNSTARTABLE = englishTranslator.t('auth.errorAppleUnstartable');

/** The sentence for an `apple_error` code — which arrives in the URL, so anything at all may be in it. */
export function appleErrorMessage(code: string, t: Translator['t'] = englishTranslator.t): string {
  const key = Object.hasOwn(FAILURE_KEYS, code) ? FAILURE_KEYS[code] : 'auth.errorAppleFailedWeb';
  return t(key as 'auth.errorAppleFailedWeb');
}

/** The sentence for an exchange that failed: by its code, by its status for the rate limit, else general. */
export function appleExchangeFailure(error: unknown, t: Translator['t'] = englishTranslator.t): string {
  if (!(error instanceof ApiError)) return t('auth.errorAppleFailedWeb');
  if (error.code !== undefined && Object.hasOwn(FAILURE_KEYS, error.code)) {
    return t(FAILURE_KEYS[error.code] as 'auth.errorAppleFailedWeb');
  }
  return error.status === 429 ? t('auth.errorAppleRateLimitedWeb') : t('auth.errorAppleFailedWeb');
}
