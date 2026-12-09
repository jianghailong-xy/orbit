import { Logger } from '@nestjs/common';
import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject, type webcrypto } from 'node:crypto';

/**
 * Sign in with Apple, for both the native Apple apps and the web login page:
 *  - Native iOS/macOS apps ask Apple with `ASAuthorizationAppleIDProvider` and send the identity
 *    token, raw nonce, authorization code and optional first-sign-in name to `POST /auth/apple`.
 *  - Web browsers run a server-driven OAuth/OIDC flow (`GET /auth/apple/start` → Apple's
 *    `form_post` to `POST /auth/apple/callback` → `POST /auth/apple/exchange`) using an Apple
 *    Services ID (`APPLE_SIGN_IN_WEB_CLIENT_ID`), with the same `oauth_login_flow` table, two-layer
 *    PKCE, binding cookie and one-time ticket pattern as Google sign-in.
 *
 * In both flows the server verifies the token against Apple's published keys — never trusting what
 * the client says about it — and, when it holds a Sign in with Apple key, trades the code for a
 * refresh token it keeps only to revoke at Apple when the account is deleted (App Store Review
 * Guideline 5.1.1(v)).
 *
 * Apple's endpoints are fixed: neither a setting nor a request can point a sign-in anywhere else.
 */
export const APPLE = 'apple';
export const APPLE_ISSUER = 'https://appleid.apple.com';
export const APPLE_AUTHORIZATION_URL = 'https://appleid.apple.com/auth/authorize';
export const APPLE_KEYS_URL = 'https://appleid.apple.com/auth/keys';
export const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
export const APPLE_REVOKE_URL = 'https://appleid.apple.com/auth/revoke';

/** How long past its `exp` an identity token is still taken, for clocks that differ. */
export const APPLE_CLOCK_SKEW_MS = 60_000;
/** Apple's keys are re-read at most this often, and at once only for a `kid` not seen yet (at most once a minute). */
const KEYS_TTL_MS = 60 * 60_000;
const KEYS_MISS_REFETCH_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

/** The key a server signs its client secret with, to talk to Apple's token and revoke endpoints. */
export interface AppleSigningKey {
  teamId: string;
  keyId: string;
  /** PKCS#8 PEM of the `.p8` Apple issued. */
  privateKeyPem: string;
}

/**
 * How this deployment offers Sign in with Apple. Read from the environment, and off unless
 * APPLE_SIGN_IN_CLIENT_IDS (native bundle ids) or APPLE_SIGN_IN_WEB_CLIENT_ID (web Services ID)
 * is set: an upgrade never turns it on by itself.
 *  - APPLE_SIGN_IN_CLIENT_IDS: comma-separated bundle ids a native identity token may be issued to (`aud`).
 *  - APPLE_SIGN_IN_WEB_CLIENT_ID: Apple Services ID for the web Sign in with Apple flow (registered
 *    with `${PUBLIC_ORIGIN}/api/auth/apple/callback` as its Return URL).
 *  - APPLE_SIGN_IN_SIGNUP: `open` lets an Apple ID with no Orbit account open one, as Google's OPEN
 *    policy does; anything else signs in only accounts that exist.
 *  - APPLE_SIGN_IN_TEAM_ID, APPLE_SIGN_IN_KEY_ID, APPLE_SIGN_IN_KEY (base64 of the `.p8`, as APNS_KEY):
 *    optional; with all three the server keeps a refresh token per identity and revokes it when the
 *    account is deleted.
 */
export interface AppleSignInConfig {
  clientIds: string[];
  webClientId: string | null;
  signup: boolean;
  signingKey: AppleSigningKey | null;
}

export function appleSignInConfig(env: NodeJS.ProcessEnv = process.env): AppleSignInConfig | null {
  const clientIds = (env.APPLE_SIGN_IN_CLIENT_IDS ?? '').split(',').map((id) => id.trim()).filter((id) => id !== '');
  const webClientId = env.APPLE_SIGN_IN_WEB_CLIENT_ID?.trim() || null;
  if (clientIds.length === 0 && !webClientId) return null;
  const teamId = env.APPLE_SIGN_IN_TEAM_ID?.trim() ?? '';
  const keyId = env.APPLE_SIGN_IN_KEY_ID?.trim() ?? '';
  const keyB64 = env.APPLE_SIGN_IN_KEY?.trim() ?? '';
  const signingKey = teamId && keyId && keyB64
    ? { teamId, keyId, privateKeyPem: Buffer.from(keyB64, 'base64').toString('utf8') }
    : null;
  return { clientIds, webClientId, signup: env.APPLE_SIGN_IN_SIGNUP?.trim().toLowerCase() === 'open', signingKey };
}

/**
 * The one address Apple's web `form_post` sends a browser back to: this deployment's PUBLIC_ORIGIN,
 * read as `googleRedirectUri()` reads it, and the Apple callback route.
 */
export function appleRedirectUri(env: NodeJS.ProcessEnv = process.env): string {
  const origin = (env.PUBLIC_ORIGIN?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
  return `${origin}/api/auth/apple/callback`;
}

/**
 * Apple's web authorization URL: `code id_token` with `form_post` (required whenever `name` or
 * `email` scope is requested) and the sha256 of the flow's raw nonce, which Apple puts into the
 * identity token's `nonce` claim verbatim.
 */
export function appleAuthorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonceHash: string;
}): string {
  const query = new URLSearchParams({
    response_type: 'code id_token',
    response_mode: 'form_post',
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    scope: 'name email',
    state: input.state,
    nonce: input.nonceHash,
  });
  return `${APPLE_AUTHORIZATION_URL}?${query}`;
}

/**
 * Extract the display name from Apple's `form_post` `user` field — sent only on an Apple ID's first
 * sign-in, as a JSON string `{"name":{"firstName":"...","lastName":"..."},"email":"..."}`. Malformed
 * or empty input returns undefined and never blocks sign-in.
 */
export function parseAppleCallbackName(raw: unknown): string | undefined {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return undefined;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const name = (parsed as { name?: unknown }).name;
  if (name === null || typeof name !== 'object' || Array.isArray(name)) return undefined;
  const { firstName, lastName } = name as { firstName?: unknown; lastName?: unknown };
  const parts = [firstName, lastName]
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter((value) => value !== '');
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/** An Apple identity whose token passed every check. */
export interface VerifiedAppleIdentity {
  sub: string;
  /** Null when the token carries none (Apple sends it whenever the email scope was granted). */
  email: string | null;
  emailVerified: boolean;
  /** A Hide My Email relay address (`privaterelay.appleid.com`). */
  isPrivateEmail: boolean;
  /** The bundle id the token was issued to. */
  clientId: string;
}

export type AppleTokenVerdict = { ok: true; identity: VerifiedAppleIdentity } | { ok: false; reason: string };

/** The hex sha256 the app puts into the request as `nonce`, of the raw nonce it sends the server. */
export function appleNonceHash(rawNonce: string): string {
  return createHash('sha256').update(rawNonce, 'utf8').digest('hex');
}

/** Apple writes booleans as JSON booleans or as the strings "true"/"false". */
function flag(value: unknown): boolean {
  return value === true || value === 'true';
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function decodePart(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Verify an identity token: an RS256 JWT signed by one of Apple's keys (`keyFor(kid)`), issued by
 * Apple to one of `clientIds`, unexpired, and carrying the hash of `rawNonce`. Pure but for `keyFor`.
 */
export async function verifyAppleIdentityToken(
  token: string,
  expected: { clientIds: string[]; rawNonce: string; now: number; keyFor: (kid: string) => Promise<KeyObject | null> },
): Promise<AppleTokenVerdict> {
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed' };
  const header = decodePart(parts[0]);
  const claims = decodePart(parts[1]);
  if (!header || !claims) return { ok: false, reason: 'malformed' };
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return { ok: false, reason: 'alg' };
  const key = await expected.keyFor(header.kid);
  if (!key) return { ok: false, reason: 'kid' };
  const signed = verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  if (!signed) return { ok: false, reason: 'signature' };
  if (claims.iss !== APPLE_ISSUER) return { ok: false, reason: 'iss' };
  if (typeof claims.aud !== 'string' || !expected.clientIds.includes(claims.aud)) return { ok: false, reason: 'aud' };
  if (typeof claims.exp !== 'number' || claims.exp * 1000 + APPLE_CLOCK_SKEW_MS <= expected.now) return { ok: false, reason: 'exp' };
  if (typeof claims.nonce !== 'string' || claims.nonce !== appleNonceHash(expected.rawNonce)) return { ok: false, reason: 'nonce' };
  const sub = text(claims.sub);
  if (!sub) return { ok: false, reason: 'sub' };
  return {
    ok: true,
    identity: {
      sub,
      email: text(claims.email),
      emailVerified: flag(claims.email_verified),
      isPrivateEmail: flag(claims.is_private_email),
      clientId: claims.aud,
    },
  };
}

/** The addresses Apple itself hosts: for these, a verified email is the Apple ID's own. */
const APPLE_MAIL_DOMAINS: readonly string[] = ['icloud.com', 'me.com', 'mac.com', 'privaterelay.appleid.com'];

/**
 * Whether Apple is authoritative for the email it gave, which is what lets a first Apple sign-in link
 * itself to the Orbit account that has that email — the same rule as Google's (google-login.service.ts
 * `googleIsAuthoritative`): verified, and an address Apple hosts. An Apple ID registered with any other
 * address had it verified once; Apple does not say the person still holds it.
 */
export function appleIsAuthoritative(identity: Pick<VerifiedAppleIdentity, 'email' | 'emailVerified'>): boolean {
  if (!identity.emailVerified || !identity.email) return false;
  const at = identity.email.lastIndexOf('@');
  return at > 0 && APPLE_MAIL_DOMAINS.includes(identity.email.slice(at + 1).toLowerCase());
}

/** The client secret Apple's token and revoke endpoints take: an ES256 JWT, valid five minutes. */
export function appleClientSecret(key: AppleSigningKey, clientId: string, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${part({ alg: 'ES256', kid: key.keyId })}.${part({ iss: key.teamId, iat, exp: iat + 300, aud: APPLE_ISSUER, sub: clientId })}`;
  const signature = sign('sha256', Buffer.from(input), { key: createPrivateKey(key.privateKeyPem), dsaEncoding: 'ieee-p1363' });
  return `${input}.${signature.toString('base64url')}`;
}

type Fetch = typeof fetch;

/**
 * Apple's side of signing in: its public keys, cached, and — with a signing key — the code exchange
 * and the revocation. Speaks with the global `fetch` unless it is handed another (tests); provided by
 * a factory in AuthModule, as GoogleOAuthClient is.
 */
export class AppleSignInClient {
  private readonly log = new Logger('AppleSignIn');
  private keys = new Map<string, KeyObject>();
  private keysReadAt = 0;
  private reading: Promise<void> | null = null;

  constructor(private readonly fetchFn: Fetch = (...args) => fetch(...args)) {}

  config(): AppleSignInConfig | null {
    return appleSignInConfig();
  }

  /** Apple's key `kid`: from the cache while it is fresh, read again when stale or when `kid` is new. */
  async keyFor(kid: string, now = Date.now()): Promise<KeyObject | null> {
    const stale = now - this.keysReadAt > KEYS_TTL_MS;
    const missing = !this.keys.has(kid) && now - this.keysReadAt > KEYS_MISS_REFETCH_MS;
    if (stale || missing) await this.readKeys(now);
    return this.keys.get(kid) ?? null;
  }

  private readKeys(now: number): Promise<void> {
    this.reading ??= (async () => {
      try {
        const reply = await this.fetchFn(APPLE_KEYS_URL, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
        const body = (await reply.json()) as { keys?: Array<webcrypto.JsonWebKey & { kid?: string }> };
        const next = new Map<string, KeyObject>();
        for (const jwk of body.keys ?? []) {
          if (typeof jwk.kid === 'string' && jwk.kty === 'RSA') next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
        }
        this.keys = next;
        this.keysReadAt = now;
      } catch (error) {
        // The keys read last stay in use; the next sign-in tries again.
        this.log.warn(`could not read Apple's sign-in keys: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.reading = null;
      }
    })();
    return this.reading;
  }

  /** Trade a one-time authorization code for Apple's refresh token; null when Apple refuses or does not answer. */
  async refreshTokenFor(code: string, clientId: string, key: AppleSigningKey, redirectUri?: string): Promise<string | null> {
    try {
      const params = new URLSearchParams({
        client_id: clientId,
        client_secret: appleClientSecret(key, clientId),
        code,
        grant_type: 'authorization_code',
      });
      // Web OAuth code exchanges require the exact redirect_uri passed to /auth/authorize.
      if (redirectUri) params.set('redirect_uri', redirectUri);
      const reply = await this.fetchFn(APPLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: params,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!reply.ok) {
        this.log.warn(`Apple refused the authorization code: HTTP ${reply.status}`);
        return null;
      }
      const body = (await reply.json()) as { refresh_token?: unknown };
      return typeof body.refresh_token === 'string' && body.refresh_token !== '' ? body.refresh_token : null;
    } catch (error) {
      this.log.warn(`could not trade the authorization code: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /** Revoke a refresh token at Apple. False when Apple refuses or does not answer; never throws. */
  async revoke(refreshToken: string, clientId: string, key: AppleSigningKey): Promise<boolean> {
    try {
      const reply = await this.fetchFn(APPLE_REVOKE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: appleClientSecret(key, clientId),
          token: refreshToken,
          token_type_hint: 'refresh_token',
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!reply.ok) this.log.warn(`Apple refused to revoke a token: HTTP ${reply.status}`);
      return reply.ok;
    } catch (error) {
      this.log.warn(`could not revoke a token at Apple: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}
