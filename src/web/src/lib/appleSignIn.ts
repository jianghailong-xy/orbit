import { ApiError } from '../api';
import { codeChallengeOf, createCodeVerifier } from './googleSignIn';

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

const TOO_MANY = 'Too many Apple sign-ins from your network. Wait a minute, then continue with Apple again.';

/**
 * What to tell someone a Sign in with Apple failed for, by the code it failed with — an `apple_error`
 * from /start or /callback, or a refusal from /exchange — aligned with iPhone's LoginFailure.swift
 * and googleSignIn.ts.
 */
const FAILURES: Record<string, string> = {
  APPLE_NOT_CONFIGURED:
    'Sign in with Apple is turned off on this Orbit server. Sign in with your email and password, or ask an administrator to turn it on.',
  APPLE_RATE_LIMITED: TOO_MANY,
  APPLE_SIGN_IN_BUSY:
    'Too many Apple sign-ins are in progress on this Orbit server. Wait a few minutes, then continue with Apple again, or sign in with your password.',
  APPLE_BAD_REQUEST:
    "Orbit couldn't start Sign in with Apple from this page. Reload the page, then continue with Apple again; if it keeps failing, sign in with your password.",
  APPLE_FLOW_EXPIRED:
    'That Sign in with Apple expired or was finished in a different browser. Continue with Apple again from this page.',
  APPLE_CANCELLED: 'Sign in with Apple was cancelled. Continue with Apple to try again, or sign in with your password.',
  APPLE_SIGN_IN_FAILED:
    "Orbit couldn't confirm your sign-in with Apple. Try again in a moment, or sign in with your password.",
  APPLE_FLOW_MISMATCH: 'This Sign in with Apple expired or was already used. Continue with Apple again from this page.',
  SETUP_REQUIRED:
    'This Orbit server has no accounts yet. Create its first administrator at /setup with an email and password.',
  APPLE_EMAIL_MISSING:
    "Apple didn't share an email address for this Apple ID. Sign in with your password or Google instead.",
  APPLE_EMAIL_AMBIGUOUS:
    "More than one Orbit account uses your Apple ID's email address, differing only in capital letters. Ask an administrator to remove the duplicate, or sign in with your password.",
  APPLE_ACCOUNT_MISMATCH:
    'The Orbit account with this email address is connected to a different Apple ID. Sign in with that Apple ID, or with your password.',
  APPLE_EMAIL_NOT_AUTHORITATIVE:
    "Apple can't confirm that this email address is still yours. Sign in with your password or Google instead.",
  APPLE_ACCOUNT_NOT_FOUND:
    'No Orbit account uses this Apple ID yet. Ask an administrator to create one for your email address, or sign in another way.',
  ACCOUNT_DISABLED: 'This Orbit account is disabled. Ask an administrator to enable it again.',
};

const UNKNOWN = "Couldn't sign in with Apple. Continue with Apple to try again, or sign in with your password.";

/** Apple's answer came to a tab that holds no verifier for it: the ticket was spent unused. */
export const APPLE_SIGN_IN_NOT_FROM_THIS_TAB =
  "This Sign in with Apple didn't start in this browser tab, so it can't finish here. Continue with Apple again from this page.";

/** The page could not leave for Apple at all (see startAppleSignIn). */
export const APPLE_SIGN_IN_UNSTARTABLE =
  "Couldn't start Sign in with Apple in this browser. Make sure Orbit is open over HTTPS, then try again.";

/** The sentence for an `apple_error` code — which arrives in the URL, so anything at all may be in it. */
export function appleErrorMessage(code: string): string {
  return Object.hasOwn(FAILURES, code) ? FAILURES[code] : UNKNOWN;
}

/** The sentence for an exchange that failed: by its code, by its status for the rate limit, else general. */
export function appleExchangeFailure(error: unknown): string {
  if (!(error instanceof ApiError)) return UNKNOWN;
  if (error.code !== undefined && Object.hasOwn(FAILURES, error.code)) return FAILURES[error.code];
  return error.status === 429 ? TOO_MANY : UNKNOWN;
}
