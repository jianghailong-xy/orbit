import { createHmac, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import type { LookupAddress } from 'node:dns';

import { isPublicIp } from './service-domain-host';

/** The path on an owner's domain that proves traffic reaches THIS app's Orbit route (§4.2). */
export const DOMAIN_CHECK_PATH = '/.orbit/domain-check';

const PROBE_TIMEOUT_MS = 15_000;
const PROBE_MAX_BYTES = 8 * 1024;

/**
 * Classifies a failed HTTPS probe (§4.2):
 * - `'NO_ANSWER'`: timeout, connection refused, DNS resolution failure, TLS/network error, HTTP 5xx,
 *   or interrupted stream. An outage is NEVER treated as a DNS change.
 * - `'WRONG_TARGET'`: a remote server actually answered and proved it is not this app (HTTP 2xx/3xx/4xx
 *   with a redirect, non-matching proof, or blocked private IP). May leave LIVE after confirmation.
 */
export type ServiceDomainProbeFailureKind = 'NO_ANSWER' | 'WRONG_TARGET';

export type ServiceDomainProbeResult =
  | { ok: true; via: 'cloudflare' | 'entry' }
  | { ok: false; kind?: ServiceDomainProbeFailureKind; reason: string; blockedPrivateIp?: boolean };

export interface ServiceDomainProber {
  probe(host: string, expectedProof: string): Promise<ServiceDomainProbeResult>;
}

/** Computes the HMAC proof returned by `GET https://<host>/.orbit/domain-check` for a specific app and host. */
export function computeDomainCheckProof(hmacKey: Buffer, serviceId: string, host: string): string {
  return createHmac('sha256', hmacKey)
    .update('orbit:domain-check:v1\n')
    .update(serviceId)
    .update('\n')
    .update(host.toLowerCase())
    .digest('base64url');
}

/** Constant-time proof comparison. */
export function domainCheckProofMatches(actual: unknown, expected: string): boolean {
  if (typeof actual !== 'string' || actual.length === 0) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type ProbeAddressLookup = (host: string) => Promise<LookupAddress[]>;

/**
 * Opens `https://<host>/.orbit/domain-check` through the hostname itself, verifies TLS, refuses redirects,
 * and refuses to connect if ANY resolved IP is private/loopback/link-local/metadata (SSRF defense).
 */
export class HttpsServiceDomainProber implements ServiceDomainProber {
  constructor(
    private readonly lookupHost: ProbeAddressLookup = (host) => dnsLookup(host, { all: true }),
    private readonly port = 443,
    private readonly rejectUnauthorized = true,
  ) {}

  async probe(host: string, expectedProof: string): Promise<ServiceDomainProbeResult> {
    let addresses: LookupAddress[];
    try {
      addresses = await this.lookupHost(host);
    } catch {
      return { ok: false, kind: 'NO_ANSWER', reason: `Could not resolve ${host}.` };
    }
    if (!addresses || addresses.length === 0) {
      return { ok: false, kind: 'NO_ANSWER', reason: `Could not resolve ${host}.` };
    }
    // Reject if ANY returned IP is non-public (prevents split-horizon / dual-record SSRF).
    for (const entry of addresses) {
      if (!isPublicIp(entry.address)) {
        return {
          ok: false,
          kind: 'WRONG_TARGET',
          reason: `${host} resolves to a private or reserved address and cannot be probed.`,
          blockedPrivateIp: true,
        };
      }
    }
    const chosen = addresses[0]!;

    return new Promise<ServiceDomainProbeResult>((resolve) => {
      let settled = false;
      const done = (result: ServiceDomainProbeResult) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const req = httpsRequest(
        {
          hostname: host,
          port: this.port,
          path: DOMAIN_CHECK_PATH,
          method: 'GET',
          servername: host,
          rejectUnauthorized: this.rejectUnauthorized,
          headers: {
            Host: host,
            Accept: 'application/json',
            'User-Agent': 'Orbit-Domain-Check/1.0',
          },
          timeout: PROBE_TIMEOUT_MS,
          // Pin the TCP connection to the exact validated public IP (prevents DNS rebinding).
          lookup: (_hostname, options, cb) => {
            if (options && typeof options === 'object' && 'all' in options && options.all) {
              cb(null, [{ address: chosen.address, family: chosen.family }]);
            } else {
              cb(null, chosen.address, chosen.family);
            }
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          // 5xx responses (e.g. 502/503/504/52x/530) indicate an outage or upstream issue, not another site (§4.2).
          if (status >= 500 && status <= 599) {
            res.resume();
            done({ ok: false, kind: 'NO_ANSWER', reason: `${host} returned HTTP ${status}.` });
            return;
          }
          // Never follow redirects (prevents redirect-to-private-IP SSRF); a 3xx is another server answering.
          if (status >= 300 && status < 400) {
            res.resume();
            done({ ok: false, kind: 'WRONG_TARGET', reason: `${host} redirected instead of serving this app (HTTP ${status}).` });
            return;
          }
          if (status !== 200) {
            res.resume();
            done({ ok: false, kind: 'WRONG_TARGET', reason: `${host} answered HTTP ${status} instead of this app.` });
            return;
          }
          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > PROBE_MAX_BYTES) {
              req.destroy();
              done({ ok: false, kind: 'WRONG_TARGET', reason: `${host} returned an unexpected response.` });
              return;
            }
            chunks.push(chunk);
          });
          res.on('error', () => done({ ok: false, kind: 'NO_ANSWER', reason: `Connection to ${host} was interrupted.` }));
          res.on('end', () => {
            try {
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                ok?: unknown;
                proof?: unknown;
                via?: unknown;
              };
              const via = body.via === 'cloudflare' || body.via === 'entry' ? body.via : null;
              if (body.ok === true && via && domainCheckProofMatches(body.proof, expectedProof)) {
                done({ ok: true, via });
              } else {
                done({ ok: false, kind: 'WRONG_TARGET', reason: `${host} answered, but not for this app.` });
              }
            } catch {
              done({ ok: false, kind: 'WRONG_TARGET', reason: `${host} did not return a valid Orbit check response.` });
            }
          });
        },
      );
      req.on('timeout', () => {
        req.destroy();
        done({ ok: false, kind: 'NO_ANSWER', reason: `Timed out connecting to https://${host}.` });
      });
      req.on('error', (err) => {
        done({ ok: false, kind: 'NO_ANSWER', reason: `Could not open https://${host}: ${err.message}` });
      });
      req.end();
    });
  }
}
