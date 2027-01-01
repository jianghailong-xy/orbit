import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  PREVIEW_COOKIE,
  PREVIEW_NONCE_COOKIE,
  isPreviewHtmlNavigation,
  normalizePreviewHost,
  previewCookieMatches,
  previewNonceCookie,
  previewReturnPath,
  previewSessionCookie,
  readPreviewState,
  sanitizedPreviewCookie,
  signPreviewCookie,
  signPreviewState,
  signPreviewTarget,
  startingPreviewHtml,
  stoppedPreviewHtml,
  failedPreviewHtml,
  type PreviewState,
} from './preview-auth';

const KEY = Buffer.from('ab'.repeat(32), 'hex');
const NOW = new Date('2026-12-24T10:00:00.000Z');
const EXP = Math.floor(NOW.getTime() / 1000) + 300;
const STATE: PreviewState = { v: 1, host: 'p-3000-id.preview.invalid', rt: '/app?tab=one', nonceHash: 'a'.repeat(64), exp: EXP };

test('signed browser state is bound to its host, nonce hash, return path and expiry', () => {
  const signed = signPreviewState(KEY, STATE);
  assert.deepEqual(readPreviewState(KEY, signed, STATE.host, NOW), STATE);
  assert.equal(readPreviewState(KEY, signed, `other.${STATE.host}`, NOW), null);
  assert.equal(readPreviewState(KEY, signed, STATE.host, new Date(EXP * 1000)), null);
  assert.equal(readPreviewState(KEY, `${signed.slice(0, -1)}x`, STATE.host, NOW), null);
  assert.equal(readPreviewState(Buffer.from('cd'.repeat(32), 'hex'), signed, STATE.host, NOW), null);
  for (const rt of ['//evil.invalid', '/\\evil.invalid', 'https://evil.invalid', '/\n/evil.invalid']) {
    assert.equal(readPreviewState(KEY, signPreviewState(KEY, { ...STATE, rt }), STATE.host, NOW), null, JSON.stringify(rt));
    assert.equal(previewReturnPath(rt), '/');
  }
  for (const rt of ['/', '/app', '/app?x=1#top']) assert.equal(previewReturnPath(rt), rt);
});

test('the owner cookie is bound to route, account and host, and expires after eight hours', () => {
  const bound = { routeId: randomUUID(), userId: randomUUID(), host: STATE.host };
  const signed = signPreviewCookie(KEY, { v: 1, ...bound, exp: EXP });
  assert.equal(previewCookieMatches(KEY, signed, bound, NOW), true);
  for (const changed of [
    { ...bound, routeId: randomUUID() }, { ...bound, userId: randomUUID() }, { ...bound, host: 'other.preview.invalid' },
  ]) assert.equal(previewCookieMatches(KEY, signed, changed, NOW), false);
  assert.equal(previewCookieMatches(KEY, signed, bound, new Date(EXP * 1000)), false);
  assert.equal(previewCookieMatches(KEY, `${signed}x`, bound, NOW), false);
  assert.match(previewSessionCookie(signed), new RegExp(`^${PREVIEW_COOKIE}=.*; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800$`));
  assert.match(previewNonceCookie('n'.repeat(43)), new RegExp(`^${PREVIEW_NONCE_COOKIE}=.*; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=300$`));
  assert.match(previewNonceCookie(null), /Max-Age=0$/);
});

test('only Orbit cookies are stripped, all of their copies, while application cookies survive in order', () => {
  const header = `app=one; ${PREVIEW_COOKIE}=first; theme=dark; ${PREVIEW_NONCE_COOKIE}=nonce; __Host-orbit_public_ack=1; ${PREVIEW_COOKIE}=second; empty=`;
  assert.equal(sanitizedPreviewCookie(header), 'app=one; theme=dark; empty=');
  assert.equal(sanitizedPreviewCookie(undefined), '');
  assert.equal(normalizePreviewHost(` ${STATE.host.toUpperCase()}.:443 `), STATE.host);
  for (const host of ['', 'evil.invalid/path', 'evil..invalid', 'evil_invalid', 'evil.invalid:8443']) assert.equal(normalizePreviewHost(host), null);
});

test('the target uses the edge proxy’s payload.signature HMAC encoding', () => {
  const target = { namespace: 'orbit-cloud-sandboxes', podIP: '10.42.0.17', port: 3000, peerPubKey: 'd'.repeat(64), routeId: randomUUID(), exp: EXP, auth: 'owner' as const };
  const signed = signPreviewTarget(KEY, target);
  const [payload, mac] = signed.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')), target);
  assert.equal(mac, createHmac('sha256', KEY).update(payload).digest('base64url'));
});

test('HTML navigation and the stopped page have their own explicit behavior', () => {
  assert.equal(isPreviewHtmlNavigation('GET', 'text/html,application/xhtml+xml'), true);
  assert.equal(isPreviewHtmlNavigation('GET', 'application/json'), false);
  assert.equal(isPreviewHtmlNavigation('POST', 'text/html'), false);
  const html = stoppedPreviewHtml('https://orbit.invalid/sessions/a?x=<bad>&y="quoted"', true);
  assert.match(html, /This preview is stopped/);
  assert.match(html, /choose Start again under Sandboxes/);
  // A hosted service, or a sandbox no session lists: nothing there offers Start again.
  assert.doesNotMatch(stoppedPreviewHtml('https://orbit.invalid/', false), /Start again/);
  assert.ok(html.includes('https://orbit.invalid/sessions/a?x=&lt;bad&gt;&amp;y=&quot;quoted&quot;'));
  assert.doesNotMatch(html, /<bad>/);

  const starting = startingPreviewHtml();
  assert.match(starting, /<meta http-equiv="refresh" content="3">/);
  assert.match(starting, /<meta name="color-scheme" content="light dark">/);
  assert.match(starting, /@media\(prefers-color-scheme:dark\)/);
  assert.match(starting, /id="og-preview-boot"/);
  assert.match(starting, /class="spinner" role="status"/);
  assert.match(starting, /This preview is starting/);
  assert.match(starting, /This page opens it when it is ready\./);
  assert.doesNotMatch(starting, /\/mnt\/worktree/);

  const failed = failedPreviewHtml('https://orbit.invalid/sessions/a?x=<bad>');
  assert.match(failed, /This preview could not start/);
  assert.ok(failed.includes('https://orbit.invalid/sessions/a?x=&lt;bad&gt;'));
  assert.doesNotMatch(failed, /<bad>/);
});
