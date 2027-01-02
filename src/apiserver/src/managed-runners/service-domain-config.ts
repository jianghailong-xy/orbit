import { isIPv4 } from 'node:net';

import { isPublicIp } from './service-domain-host';

/** Settings for custom domains on hosted apps (docs/app-domains-design.md §6.1, §6.5, §7). */
export interface ServiceDomainConfig {
  cloudflareZoneId: string;
  cloudflareApiToken: string;
  /** Public IPv4 address of Orbit's entry for bare domains whose DNS is outside Cloudflare; null when entry is off. */
  entryIp: string | null;
  /** Shared secret protecting GET /api/app-domains/entry/allowed; null when entry list endpoint is off. */
  entrySecret: string | null;
}

export const SERVICE_DOMAIN_ENV = {
  cloudflareZoneId: 'ORBIT_SERVICE_DOMAIN_CLOUDFLARE_ZONE_ID',
  cloudflareApiToken: 'ORBIT_SERVICE_DOMAIN_CLOUDFLARE_API_TOKEN',
  entryIp: 'ORBIT_SERVICE_DOMAIN_ENTRY_IP',
  entrySecret: 'ORBIT_SERVICE_DOMAIN_ENTRY_SECRET',
} as const;

/**
 * Returns null while app domains are off (neither Cloudflare zone nor token is configured, or only one is).
 * Without Cloudflare settings the feature is off and hidden (§7).
 * The entry IP is optional and enables bare domains whose DNS is outside Cloudflare (§6.5, §8.2).
 */
export function serviceDomainConfig(
  get: (name: string) => string | undefined,
  warn: (line: string) => void,
): ServiceDomainConfig | null {
  const zoneId = get(SERVICE_DOMAIN_ENV.cloudflareZoneId)?.trim() ?? '';
  const apiToken = get(SERVICE_DOMAIN_ENV.cloudflareApiToken)?.trim() ?? '';
  const rawEntryIp = get(SERVICE_DOMAIN_ENV.entryIp)?.trim() ?? '';
  const entrySecret = get(SERVICE_DOMAIN_ENV.entrySecret)?.trim() || null;

  if (!zoneId && !apiToken) {
    if (rawEntryIp) {
      warn(
        `App domains are off: ${SERVICE_DOMAIN_ENV.entryIp} is set, but `
        + `${SERVICE_DOMAIN_ENV.cloudflareZoneId} and ${SERVICE_DOMAIN_ENV.cloudflareApiToken} are not.`,
      );
    }
    return null;
  }
  const missing: string[] = [];
  if (!zoneId) missing.push(SERVICE_DOMAIN_ENV.cloudflareZoneId);
  if (!apiToken) missing.push(SERVICE_DOMAIN_ENV.cloudflareApiToken);
  if (missing.length > 0) {
    warn(`App domains are off: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set.`);
    return null;
  }
  let entryIp: string | null = null;
  if (rawEntryIp) {
    if (!isIPv4(rawEntryIp) || !isPublicIp(rawEntryIp)) {
      warn(`App domain entry is off: ${SERVICE_DOMAIN_ENV.entryIp} must be a public IPv4 address.`);
    } else {
      entryIp = rawEntryIp;
    }
  }
  return {
    cloudflareZoneId: zoneId,
    cloudflareApiToken: apiToken,
    entryIp,
    entrySecret,
  };
}
