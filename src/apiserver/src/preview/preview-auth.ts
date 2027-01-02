import { createHmac, timingSafeEqual } from 'node:crypto';

import { escapeHtml } from '../email/welcome-email.template';

export const PREVIEW_COOKIE = '__Host-orbit_preview';
export const PREVIEW_NONCE_COOKIE = '__Host-orbit_preview_nonce';
/** No longer set. A browser may still hold one for up to 30 days, and it must not reach tenant code. */
const RETIRED_PUBLIC_ACK_COOKIE = '__Host-orbit_public_ack';
export const PREVIEW_COOKIE_SECONDS = 8 * 60 * 60;
export const PREVIEW_NONCE_SECONDS = 5 * 60;
export const PREVIEW_CODE_MS = 45_000;
export const PREVIEW_TARGET_SECONDS = 30;

const HASH = /^[0-9a-f]{64}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Only a canonical DNS hostname can select a route; Host's case and a final dot do not make another one. */
export function normalizePreviewHost(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let host = value.trim().toLowerCase();
  if (host.endsWith(':443')) host = host.slice(0, -4);
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host.length === 0 || host.length > 253 || !/^[a-z0-9.-]+$/.test(host) || host.includes('..')) return null;
  return host;
}

/** A path on the preview host, never a scheme, protocol-relative URL, backslash or browser-stripped control. */
export function previewReturnPath(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.length > 4096) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020\u007f]/.test(value)) return '/';
  try {
    const base = 'https://preview.invalid';
    const parsed = new URL(value, base);
    return parsed.origin === base ? value : '/';
  } catch {
    return '/';
  }
}

export function isPreviewHtmlNavigation(method: unknown, accept: unknown): boolean {
  return (method === 'GET' || method === 'HEAD') && typeof accept === 'string' && /(?:^|,|\s)text\/html(?:\s*[,;]|$)/i.test(accept);
}

export function isPreviewWebSocket(upgrade: unknown): boolean {
  return typeof upgrade === 'string' && upgrade.trim().toLowerCase() === 'websocket';
}

/** Every value sent under a cookie name. More than one is not a choice the server may make for the browser. */
export function previewCookieValues(header: unknown, name: string): string[] {
  if (typeof header !== 'string') return [];
  return header.split(';').flatMap((part) => {
    const trimmed = part.trim();
    return trimmed.startsWith(`${name}=`) ? [trimmed.slice(name.length + 1)] : [];
  });
}

/** Orbit's credentials stay on the control plane; neither handshake cookie reaches tenant code or its logs. */
export function sanitizedPreviewCookie(header: unknown): string {
  if (typeof header !== 'string') return '';
  return header.split(';').map((part) => part.trim()).filter((part) => {
    const name = part.slice(0, part.indexOf('='));
    return part !== '' && name !== PREVIEW_COOKIE && name !== PREVIEW_NONCE_COOKIE && name !== RETIRED_PUBLIC_ACK_COOKIE;
  }).join('; ');
}

export function previewNonceCookie(value: string | null): string {
  return `${PREVIEW_NONCE_COOKIE}=${value ?? ''}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${value === null ? 0 : PREVIEW_NONCE_SECONDS}`;
}

export function previewSessionCookie(value: string): string {
  return `${PREVIEW_COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${PREVIEW_COOKIE_SECONDS}`;
}

export interface PreviewState {
  v: 1;
  host: string;
  rt: string;
  nonceHash: string;
  exp: number;
  /** A direct client grant bootstraps the cookie on the preview host; a browser flow already has it. */
  nonce?: string;
}

interface PreviewCookieClaims {
  v: 1;
  routeId: string;
  userId: string;
  host: string;
  exp: number;
}

function signature(key: Buffer, domain: string, payload: string): string {
  return createHmac('sha256', key).update(domain).update('\n').update(payload).digest('base64url');
}

function sign(key: Buffer, domain: string, value: object): string {
  const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${payload}.${signature(key, domain, payload)}`;
}

function read(key: Buffer, domain: string, value: unknown): unknown {
  if (typeof value !== 'string' || value.length > 4096) return null;
  const parts = value.split('.');
  if (parts.length !== 2 || parts.some((part) => part === '')) return null;
  const [payload, supplied] = parts;
  const expected = Buffer.from(signature(key, domain, payload));
  const actual = Buffer.from(supplied);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function signPreviewState(key: Buffer, state: PreviewState): string {
  return sign(key, 'orbit:preview:state:v1', state);
}

export function readPreviewState(key: Buffer, value: unknown, host: string, now: Date): PreviewState | null {
  const state = read(key, 'orbit:preview:state:v1', value) as Partial<PreviewState> | null;
  if (!state || state.v !== 1 || state.host !== host || typeof state.nonceHash !== 'string' || !HASH.test(state.nonceHash)) return null;
  if (!Number.isInteger(state.exp) || state.exp! <= Math.floor(now.getTime() / 1000)) return null;
  if (typeof state.rt !== 'string' || previewReturnPath(state.rt) !== state.rt) return null;
  if (state.nonce !== undefined && (typeof state.nonce !== 'string' || !TOKEN.test(state.nonce))) return null;
  return state as PreviewState;
}

export function signPreviewCookie(key: Buffer, claims: PreviewCookieClaims): string {
  return sign(key, 'orbit:preview:cookie:v1', claims);
}

export function previewCookieMatches(
  key: Buffer,
  value: string,
  expected: { routeId: string; userId: string; host: string },
  now: Date,
): boolean {
  const claims = read(key, 'orbit:preview:cookie:v1', value) as Partial<PreviewCookieClaims> | null;
  return claims?.v === 1 && claims.routeId === expected.routeId && claims.userId === expected.userId && claims.host === expected.host
    && Number.isInteger(claims.exp) && claims.exp! > Math.floor(now.getTime() / 1000);
}

/** The exact payload.signature encoding src/preview-edge/target.go verifies. */
export function signPreviewTarget(key: Buffer, target: {
  namespace: string;
  podIP: string;
  port: number;
  peerPubKey: string;
  routeId: string;
  exp: number;
  auth: 'owner' | 'public';
}): string {
  const payload = Buffer.from(JSON.stringify(target)).toString('base64url');
  const mac = createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${mac}`;
}

/**
 * How often an open stopped or could-not-start page asks again, so that it notices a start made elsewhere. The request
 * only reads what the preview is doing: it starts and wakes nothing.
 */
const SETTLED_REFRESH_SECONDS = 15;

/**
 * `startAgain`: the session lists the preview's sandbox, with its Start again button; `sessionEnded`: it was
 * deliberately ended, so its row offers that only once it is reopened.
 */
export function stoppedPreviewHtml(sessionUrl: string, startAgain: boolean, sessionEnded = false): string {
  const href = escapeHtml(sessionUrl);
  const how = startAgain
    ? sessionEnded
      ? 'This session was ended. Open it in Orbit on the web and send it a message to reopen it (restore it first if it is in Trash), then choose Start again under Sandboxes.'
      : 'The sandbox is not running. Open its session in Orbit on the web, then choose Start again under Sandboxes.'
    : 'It is not running. Ask an agent in Orbit to start it again.';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="${SETTLED_REFRESH_SECONDS}"><meta name="robots" content="noindex,nofollow,noarchive"><title>Preview stopped · Orbit</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f7f5;color:#20211f;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:32rem;padding:3rem;text-align:center}h1{font-size:1.75rem;line-height:1.2}p{color:#62655f}a{display:inline-block;margin-top:1rem;padding:.7rem 1rem;border-radius:.6rem;background:#20211f;color:#fff;text-decoration:none}</style>
</head><body><main><h1>This preview is stopped</h1><p>${how}</p><a href="${href}">Open the session</a></main></body></html>`;
}

/** Shown before sign-in while a sandbox preview is queued, waking, connecting files or starting its app; reloads itself. */
export function startingPreviewHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta http-equiv="refresh" content="3"><meta name="robots" content="noindex,nofollow,noarchive"><title>Preview starting · Orbit</title>
<style>:root{--bg:#fff;--fg:#1f2329;--muted:#62655f;--accent:#3370ff}@media(prefers-color-scheme:dark){:root{--bg:#16171a;--fg:#e6e8eb;--muted:#8b9097;--accent:#5b8bff}}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",Roboto,Helvetica,Arial,sans-serif}main{max-width:32rem;padding:3rem;text-align:center;display:flex;flex-direction:column;align-items:center;gap:1.25rem}.brand{display:flex;align-items:center;gap:10px}.brand-name{font-size:24px;font-weight:600;letter-spacing:.3px}.spinner{position:relative;display:inline-block;width:20px;height:20px;color:var(--accent);transform:rotate(45deg);animation:spin 1.2s infinite linear}.spinner i{position:absolute;display:block;width:9px;height:9px;border-radius:100%;background:currentColor;transform:scale(.75);opacity:.3;animation:pulse 1s infinite linear alternate}.spinner i:nth-child(1){top:0;left:0}.spinner i:nth-child(2){top:0;right:0;animation-delay:.4s}.spinner i:nth-child(3){bottom:0;right:0;animation-delay:.8s}.spinner i:nth-child(4){bottom:0;left:0;animation-delay:1.2s}@keyframes spin{to{transform:rotate(405deg)}}@keyframes pulse{to{opacity:1}}h1{margin:0;font-size:1.5rem;line-height:1.25}p{margin:.4rem 0 0;color:var(--muted)}</style>
</head><body><main><div class="brand" aria-hidden="true"><svg width="36" height="36" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="og-preview-boot" x1="14" y1="12" x2="50" y2="54" gradientUnits="userSpaceOnUse"><stop stop-color="#5b8bff"/><stop offset="1" stop-color="#3370ff"/></linearGradient></defs><g transform="rotate(-26 32 32)"><ellipse cx="32" cy="32" rx="28" ry="12.5" stroke="url(#og-preview-boot)" stroke-width="3.4" opacity="0.6"/><circle cx="56" cy="25.6" r="5.4" fill="url(#og-preview-boot)"/></g><rect x="19" y="20" width="26" height="24" rx="6" fill="url(#og-preview-boot)"/><path d="M25 27.5 L30 32 L25 36.5" stroke="#fff" stroke-width="2.9" stroke-linecap="round" stroke-linejoin="round"/><line x1="33" y1="35.8" x2="39.5" y2="35.8" stroke="#fff" stroke-width="2.9" stroke-linecap="round"/></svg><span class="brand-name">Orbit</span></div><span class="spinner" role="status" aria-label="Loading"><i></i><i></i><i></i><i></i></span><div><h1>This preview is starting</h1><p>This page opens it when it is ready.</p></div></main></body></html>`;
}

/** Shown before sign-in when a sandbox preview could not start: names no reason, path or command. */
export function failedPreviewHtml(sessionUrl: string): string {
  const href = escapeHtml(sessionUrl);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="${SETTLED_REFRESH_SECONDS}"><meta name="robots" content="noindex,nofollow,noarchive"><title>Preview could not start · Orbit</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f7f5;color:#20211f;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:32rem;padding:3rem;text-align:center}h1{font-size:1.75rem;line-height:1.2}p{color:#62655f}a{display:inline-block;margin-top:1rem;padding:.7rem 1rem;border-radius:.6rem;background:#20211f;color:#fff;text-decoration:none}</style>
</head><body><main><h1>This preview could not start</h1><p>Open its session in Orbit to see why and try again.</p><a href="${href}">Open the session</a></main></body></html>`;
}

export function previewReportHtml(host: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><title>Report a preview · Orbit</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f7f5;color:#20211f;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{width:min(34rem,calc(100% - 4rem));padding:3rem 0}label{display:block;margin-top:1rem}input,textarea{box-sizing:border-box;width:100%;padding:.7rem;margin-top:.3rem}textarea{min-height:8rem}button{margin-top:1rem;padding:.7rem 1rem;border:0;border-radius:.6rem;background:#20211f;color:#fff}</style>
</head><body><main><h1>Report user-hosted content</h1><p>Report phishing, malware, or other abuse on <strong>${escapeHtml(host)}</strong>.</p><form method="post" action="/.orbit/report"><label>Reason<input name="reason" required maxlength="200" autocomplete="off"></label><label>Details<textarea name="details" maxlength="4000"></textarea></label><button type="submit">Send report</button></form></main></body></html>`;
}

export function previewReportReceivedHtml(): string {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow,noarchive"><title>Report received · Orbit</title></head><body><main><h1>Report received</h1><p>Thank you. Orbit administrators can review this report and revoke the preview.</p></main></body></html>';
}

/**
 * Neutral unavailable page shown on an owner's custom domain when the app is stopped, failed, or private (§4.6).
 * Contains no Orbit branding, no session link, and discloses nothing about whether a private app is running or stopped.
 */
export function neutralUnavailableHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><title>Site unavailable</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f7f5;color:#20211f;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:32rem;padding:3rem;text-align:center}h1{font-size:1.5rem;line-height:1.25}p{color:#62655f}</style>
</head><body><main><h1>This site is not available right now.</h1><p>Please try again later.</p></main></body></html>`;
}
