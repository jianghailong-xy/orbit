import type { MessageKey } from '@orbit/shared';
import { ApiError } from '../api';
import { englishTranslator, type Translator } from './locale';

/**
 * Signing in to Orbit with Google, the Web's half (docs/google-sign-in-design.md §3.2, §8.1): the
 * login page proves it is the tab that started a sign-in by a PKCE pair of its own — the challenge
 * goes to /api/auth/google/start, the verifier stays in this tab's sessionStorage beside `next` and
 * is shown only to POST /api/auth/google/exchange, with the ticket the callback brings back. The
 * server never hears `next`: it sends every Web sign-in back to /login, and the page itself goes on.
 */

/** GET /api/auth/methods (§6): which sign-in methods this server offers and whether they open accounts. */
export interface SignInMethods {
  password: boolean;
  google: boolean;
  googleSignup: boolean;
  apple?: boolean;
  appleWeb?: boolean;
  appleSignup?: boolean;
  emailSignup?: boolean;
  passwordReset?: boolean;
}

/** One started sign-in, as this tab keeps it until Google sends it back. */
export interface GoogleSignInStart {
  verifier: string;
  /** The login page's own `next`, raw: loginDestination judges it on the way out, as it does a password login's. */
  next: string | null;
}

const STARTED_KEY = 'orbit_google_sign_in';

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A PKCE code verifier (RFC 7636 §4.1): 32 random bytes, 43 base64url characters. */
export function createCodeVerifier(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Its S256 challenge (RFC 7636 §4.2): base64url of the verifier's SHA-256, the 43 characters /start takes. */
export async function codeChallengeOf(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

/**
 * Leave for Google: keep a fresh verifier and `next` in this tab, then send the browser to /start
 * with the verifier's challenge. Throws where it cannot — WebCrypto's digest exists only on a secure
 * page (HTTPS or localhost), and a browser may refuse sessionStorage.
 */
export async function startGoogleSignIn(next: string | null): Promise<void> {
  const verifier = createCodeVerifier();
  const challenge = await codeChallengeOf(verifier);
  sessionStorage.setItem(STARTED_KEY, JSON.stringify({ verifier, next } satisfies GoogleSignInStart));
  location.assign(`/api/auth/google/start?client=web&code_challenge=${challenge}`);
}

/**
 * The sign-in this tab started, taken out as it is read so that it is used at most once; null when
 * this tab started none — Google's answer arrived in another tab or browser, or the tab lost it.
 */
export function takeGoogleSignIn(): GoogleSignInStart | null {
  try {
    const raw = sessionStorage.getItem(STARTED_KEY);
    sessionStorage.removeItem(STARTED_KEY);
    const started = JSON.parse(raw ?? 'null') as Partial<GoogleSignInStart> | null;
    if (typeof started?.verifier !== 'string') return null;
    return { verifier: started.verifier, next: typeof started.next === 'string' ? started.next : null };
  } catch {
    return null;
  }
}

const FAILURE_KEYS: Record<string, MessageKey> = {
  GOOGLE_NOT_CONFIGURED: 'auth.errorGoogleNotConfiguredWeb',
  GOOGLE_RATE_LIMITED: 'auth.errorGoogleRateLimited',
  GOOGLE_SIGN_IN_BUSY: 'auth.errorGoogleSignInBusy',
  GOOGLE_BAD_REQUEST: 'auth.errorGoogleBadRequestWeb',
  GOOGLE_FLOW_EXPIRED: 'auth.errorGoogleFlowExpiredWeb',
  GOOGLE_CANCELLED: 'auth.errorGoogleCancelled',
  GOOGLE_EXCHANGE_FAILED: 'auth.errorGoogleExchangeFailed',
  GOOGLE_EMAIL_UNVERIFIED: 'auth.errorGoogleEmailUnverified',
  GOOGLE_FLOW_MISMATCH: 'auth.errorGoogleFlowMismatchWeb',
  SETUP_REQUIRED: 'auth.errorSetupRequiredWeb',
  GOOGLE_EMAIL_AMBIGUOUS: 'auth.errorGoogleEmailAmbiguous',
  GOOGLE_ACCOUNT_MISMATCH: 'auth.errorGoogleAccountMismatch',
  GOOGLE_EMAIL_NOT_AUTHORITATIVE: 'auth.errorGoogleEmailNotAuthoritativeWeb',
  GOOGLE_ACCOUNT_NOT_FOUND: 'auth.errorGoogleAccountNotFound',
  ACCOUNT_DISABLED: 'auth.errorAccountDisabled',
};

/** Google's answer came to a tab that holds no verifier for it: the ticket was spent unused (§3.2 rule 2). */
export const GOOGLE_SIGN_IN_NOT_FROM_THIS_TAB = englishTranslator.t('auth.errorGoogleNotFromThisTab');

/** The page could not leave for Google at all (see startGoogleSignIn). */
export const GOOGLE_SIGN_IN_UNSTARTABLE = englishTranslator.t('auth.errorGoogleUnstartable');

/** The sentence for a `google_error` code — which arrives in the URL, so anything at all may be in it. */
export function googleErrorMessage(code: string, t: Translator['t'] = englishTranslator.t): string {
  const key = Object.hasOwn(FAILURE_KEYS, code) ? FAILURE_KEYS[code] : 'auth.errorGoogleFailed';
  return t(key as 'auth.errorGoogleFailed');
}

/** The sentence for an exchange that failed: by its code, by its status for the rate limit (which has none), else general. */
export function googleExchangeFailure(error: unknown, t: Translator['t'] = englishTranslator.t): string {
  if (!(error instanceof ApiError)) return t('auth.errorGoogleFailed');
  if (error.code !== undefined && Object.hasOwn(FAILURE_KEYS, error.code)) {
    return t(FAILURE_KEYS[error.code] as 'auth.errorGoogleFailed');
  }
  return error.status === 429 ? t('auth.errorGoogleRateLimited') : t('auth.errorGoogleFailed');
}
