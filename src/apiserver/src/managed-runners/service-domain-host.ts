import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';

import { BadRequestException } from '@nestjs/common';

import type { ServiceComponent } from './service-components';

/** Maximum allowed hostname length for an owner's custom app domain (docs/app-domains-design.md §7). */
export const SERVICE_DOMAIN_MAX_LENGTH = 64;

/** Orbit-owned and special-use domains that an owner may never add as a custom app domain (§7). */
const DEFAULT_RESERVED_DOMAINS = [
  'orbitd.app',
  'orbitd.cn',
  'orbitd.io',
  'orbitd.work',
  'localhost',
  'local',
  'internal',
  'invalid',
  'arpa',
];

/**
 * Common multi-label public suffixes (ICANN second-level registries and widely used hosting platforms).
 * A domain matching one of these exactly is a public suffix and cannot be registered as an app domain;
 * a domain one label under one of these is a bare registrable domain (e.g. `example.co.uk`).
 */
const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  'ac.uk', 'co.uk', 'gov.uk', 'ltd.uk', 'me.uk', 'net.uk', 'nhs.uk', 'org.uk', 'plc.uk', 'sch.uk',
  'asn.au', 'com.au', 'edu.au', 'gov.au', 'id.au', 'net.au', 'org.au',
  'ac.cn', 'com.cn', 'edu.cn', 'gov.cn', 'mil.cn', 'net.cn', 'org.cn',
  'ac.jp', 'ad.jp', 'co.jp', 'ed.jp', 'go.jp', 'gr.jp', 'lg.jp', 'ne.jp', 'or.jp',
  'com.br', 'net.br', 'org.br', 'gov.br', 'edu.br',
  'com.tw', 'net.tw', 'org.tw', 'gov.tw', 'edu.tw', 'idv.tw',
  'com.hk', 'net.hk', 'org.hk', 'gov.hk', 'edu.hk', 'idv.hk',
  'com.sg', 'net.sg', 'org.sg', 'gov.sg', 'edu.sg',
  'ac.nz', 'co.nz', 'gen.nz', 'geek.nz', 'govt.nz', 'kiwi.nz', 'maori.nz', 'net.nz', 'org.nz', 'school.nz',
  'ac.in', 'co.in', 'firm.in', 'gen.in', 'gov.in', 'ind.in', 'net.in', 'nic.in', 'org.in', 'res.in',
  'ac.kr', 'co.kr', 'go.kr', 'ne.kr', 'or.kr', 're.kr',
  'ac.za', 'co.za', 'gov.za', 'law.za', 'net.za', 'nom.za', 'org.za', 'web.za',
  'ac.il', 'co.il', 'gov.il', 'muni.il', 'net.il', 'org.il',
  'com.mx', 'gob.mx', 'net.mx', 'org.mx', 'edu.mx',
  'com.ar', 'gob.ar', 'net.ar', 'org.ar', 'edu.ar',
  'com.tr', 'gen.tr', 'gov.tr', 'net.tr', 'org.tr', 'web.tr',
  'com.ua', 'in.ua', 'kiev.ua', 'net.ua', 'org.ua',
  'com.pl', 'info.pl', 'net.pl', 'org.pl',
  'com.vn', 'edu.vn', 'gov.vn', 'net.vn', 'org.vn',
  'com.my', 'edu.my', 'gov.my', 'net.my', 'org.my',
  'com.ph', 'edu.ph', 'gov.ph', 'net.ph', 'org.ph',
  'com.pk', 'edu.pk', 'gov.pk', 'net.pk', 'org.pk',
  'com.eg', 'edu.eg', 'gov.eg', 'net.eg', 'org.eg',
  'com.ng', 'edu.ng', 'gov.ng', 'net.ng', 'org.ng',
  'com.sa', 'edu.sa', 'gov.sa', 'net.sa', 'org.sa',
  'com.co', 'edu.co', 'gov.co', 'net.co', 'org.co',
  'com.es', 'edu.es', 'gob.es', 'nom.es', 'org.es',
  'co.id', 'or.id', 'web.id', 'ac.id', 'go.id',
  'co.th', 'in.th', 'or.th', 'ac.th', 'go.th',
  'eu.org', 'uk.com', 'us.com', 'eu.com', 'de.com', 'gb.net', 'uk.net',
  // Common hosted-platform private public suffixes
  'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app',
  'fly.dev', 'herokuapp.com', 'appspot.com', 'web.app', 'firebaseapp.com',
  'onrender.com', 'railway.app', 'azurewebsites.net', 'cloudfront.net',
  'amazonaws.com', 's3.amazonaws.com', 'r2.dev', 'trycloudflare.com',
]);

export interface ParsedDomainHost {
  /** Normalized lowercase ASCII (punycode) hostname, e.g. `app.example.com` or `xn--r8jz45g.jp`. */
  host: string;
  /** Registrable apex domain, e.g. `example.com` or `example.co.uk`. */
  apex: string;
  /** Prefix labels before `apex`, e.g. `app` or `a.b`, or `''` for a bare domain. */
  prefix: string;
  /** True when `host === apex` (a bare domain such as `example.com`). */
  isBare: boolean;
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_TLD = /^\d+$/;

/**
 * Normalizes and validates an owner-supplied custom domain name or pasted URL (docs/app-domains-design.md §4.1, §7).
 * Rejects wildcards, IP addresses, Orbit's own domains, public suffixes, and names over 64 characters.
 */
export function parseServiceDomainHost(raw: unknown, extraReserved: readonly string[] = []): ParsedDomainHost {
  if (typeof raw !== 'string') {
    throw new BadRequestException('Enter a domain name such as app.example.com.');
  }
  let input = raw.trim();
  if (!input) {
    throw new BadRequestException('Enter a domain name such as app.example.com.');
  }
  // Cut a pasted URL down to its host (§4.1).
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    try {
      const parsed = new URL(input);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new BadRequestException('Enter a domain name or an http/https URL.');
      }
      input = parsed.hostname;
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException('Enter a valid domain name such as app.example.com.');
    }
  } else {
    // Strip path/query/fragment if someone pasted `app.example.com/login` without a scheme.
    input = input.split(/[/?#]/, 1)[0]!.trim();
    // Strip trailing port (only if not bracketed IPv6).
    if (!input.startsWith('[') && input.includes(':')) {
      const colonIdx = input.indexOf(':');
      const maybePort = input.slice(colonIdx + 1);
      if (/^\d+$/.test(maybePort)) input = input.slice(0, colonIdx);
    }
  }
  // Strip IPv6 brackets for IP detection.
  if (input.startsWith('[') && input.endsWith(']')) {
    throw new BadRequestException('IP addresses cannot be used as a custom domain.');
  }
  if (input.includes('*')) {
    throw new BadRequestException('Wildcard domains are not supported. Enter a single domain name.');
  }
  while (input.endsWith('.')) input = input.slice(0, -1);
  if (!input) {
    throw new BadRequestException('Enter a domain name such as app.example.com.');
  }
  if (isIP(input) !== 0) {
    throw new BadRequestException('IP addresses cannot be used as a custom domain.');
  }

  // Convert non-English Unicode names to ASCII punycode (§7).
  const ascii = domainToASCII(input).trim().toLowerCase();
  if (!ascii) {
    throw new BadRequestException('Enter a valid domain name such as app.example.com.');
  }
  if (isIP(ascii) !== 0) {
    throw new BadRequestException('IP addresses cannot be used as a custom domain.');
  }
  if (ascii.length > SERVICE_DOMAIN_MAX_LENGTH) {
    throw new BadRequestException(`Domain names may be at most ${SERVICE_DOMAIN_MAX_LENGTH} characters.`);
  }

  const labels = ascii.split('.');
  if (labels.length < 2) {
    throw new BadRequestException('Enter a full domain name such as app.example.com or example.com.');
  }
  for (const label of labels) {
    if (!LABEL.test(label)) {
      throw new BadRequestException('Domain names may contain only letters, digits, hyphens, and dots.');
    }
  }
  const tld = labels[labels.length - 1]!;
  if (NUMERIC_TLD.test(tld) || tld.length < 2) {
    throw new BadRequestException('Enter a domain name with a valid top-level domain.');
  }

  // Refuse Orbit's own domains and any configured preview/public-origin domains (§7).
  const reserved = new Set(
    [...DEFAULT_RESERVED_DOMAINS, ...extraReserved]
      .map((d) => d.trim().toLowerCase().replace(/^\.+|\.+$/g, ''))
      .filter(Boolean),
  );
  for (const forbidden of reserved) {
    if (ascii === forbidden || ascii.endsWith(`.${forbidden}`)) {
      throw new BadRequestException(`${ascii} is a reserved domain and cannot be added.`);
    }
  }

  // Refuse public suffixes (e.g. `co.uk`, `github.io`) and determine the registrable apex.
  const lastTwo = labels.slice(-2).join('.');
  const isMultiSuffix = MULTI_LABEL_PUBLIC_SUFFIXES.has(lastTwo);
  if (isMultiSuffix && labels.length === 2) {
    throw new BadRequestException(`${ascii} is a public suffix and cannot be added.`);
  }
  if (MULTI_LABEL_PUBLIC_SUFFIXES.has(ascii)) {
    throw new BadRequestException(`${ascii} is a public suffix and cannot be added.`);
  }

  const apexLabels = isMultiSuffix ? 3 : 2;
  const apex = labels.slice(-apexLabels).join('.');
  const prefix = labels.slice(0, -apexLabels).join('.');
  return {
    host: ascii,
    apex,
    prefix,
    isBare: prefix === '',
  };
}

/** Splits an already-validated ASCII hostname into apex/prefix/isBare without throwing. */
export function splitDomainHost(host: string): ParsedDomainHost {
  const labels = host.toLowerCase().split('.');
  const lastTwo = labels.slice(-2).join('.');
  const apexLabels = MULTI_LABEL_PUBLIC_SUFFIXES.has(lastTwo) && labels.length >= 3 ? 3 : 2;
  const apex = labels.slice(-apexLabels).join('.');
  const prefix = labels.slice(0, -apexLabels).join('.');
  return { host: host.toLowerCase(), apex, prefix, isBare: prefix === '' };
}

/** Token placed in `_orbit.<apex>` TXT record: `orbit-app=<serviceId without hyphens>` (§4.8). */
export function serviceDomainTxtToken(serviceId: string): string {
  return serviceId.replace(/-/g, '').toLowerCase();
}

export interface DetectedDnsProvider {
  id: 'cloudflare' | 'godaddy' | 'namecheap' | 'porkbun' | 'route53' | 'alibaba' | 'dnspod';
  name: string;
}

const DNS_PROVIDER_PATTERNS: ReadonlyArray<{ id: DetectedDnsProvider['id']; name: string; pattern: RegExp }> = [
  { id: 'cloudflare', name: 'Cloudflare', pattern: /\.ns\.cloudflare\.com$/i },
  { id: 'godaddy', name: 'GoDaddy', pattern: /\.domaincontrol\.com$/i },
  { id: 'namecheap', name: 'Namecheap', pattern: /\.(?:registrar-servers\.com|namecheaphosting\.com)$/i },
  { id: 'porkbun', name: 'Porkbun', pattern: /\.porkbun\.com$/i },
  { id: 'route53', name: 'Route 53', pattern: /\.awsdns-\d+\.(?:com|net|org|co\.uk)$/i },
  { id: 'alibaba', name: 'Alibaba Cloud', pattern: /\.(?:hichina\.com|alidns\.com)$/i },
  { id: 'dnspod', name: 'Tencent Cloud DNSPod', pattern: /\.(?:dnspod\.net|dnsv[1-5]\.com)$/i },
];

/** Identifies the DNS provider from a zone's authoritative NS hostnames (§4.9). */
export function detectDnsProvider(nameservers: readonly string[]): DetectedDnsProvider | null {
  for (const raw of nameservers) {
    const ns = raw.trim().toLowerCase().replace(/\.+$/, '');
    for (const entry of DNS_PROVIDER_PATTERNS) {
      if (entry.pattern.test(ns)) return { id: entry.id, name: entry.name };
    }
  }
  return null;
}

// ── IP / CIDR helpers (Cloudflare proxy detection + SSRF protection) ──────────────────────────

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    result = ((result << 8) | n) >>> 0;
  }
  return result;
}

function inIpv4Cidr(ip: string, cidr: string): boolean {
  const [net, bitsStr] = cidr.split('/');
  const ipNum = ipv4ToInt(ip);
  const netNum = ipv4ToInt(net!);
  const bits = Number(bitsStr);
  if (ipNum === null || netNum === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

function ipv6ToBigInt(ip: string): bigint | null {
  // Handle IPv4-embedded IPv6 such as `::ffff:127.0.0.1`
  let normalized = ip.toLowerCase();
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) normalized = normalized.slice(0, zoneIdx);
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToInt(normalized.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;
  const groups = halves.length === 2 ? [...left, ...Array<string>(missing).fill('0'), ...right] : left;
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    value = (value << 16n) | BigInt(parseInt(g, 16));
  }
  return value;
}

function inIpv6Cidr(ip: string, cidr: string): boolean {
  const [net, bitsStr] = cidr.split('/');
  const ipNum = ipv6ToBigInt(ip);
  const netNum = ipv6ToBigInt(net!);
  const bits = Number(bitsStr);
  if (ipNum === null || netNum === null || !Number.isInteger(bits) || bits < 0 || bits > 128) return false;
  if (bits === 0) return true;
  const shift = BigInt(128 - bits);
  return (ipNum >> shift) === (netNum >> shift);
}

/** Cloudflare's published edge IPv4 ranges (https://www.cloudflare.com/ips-v4). */
const CLOUDFLARE_IPV4_CIDRS = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];

/** Cloudflare's published edge IPv6 ranges (https://www.cloudflare.com/ips-v6). */
const CLOUDFLARE_IPV6_CIDRS = [
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];

export function isCloudflareIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return CLOUDFLARE_IPV4_CIDRS.some((cidr) => inIpv4Cidr(ip, cidr));
  if (family === 6) return CLOUDFLARE_IPV6_CIDRS.some((cidr) => inIpv6Cidr(ip, cidr));
  return false;
}

const NON_PUBLIC_IPV4_CIDRS = [
  '0.0.0.0/8',          // "This" network (RFC 1122)
  '10.0.0.0/8',         // Private (RFC 1918)
  '100.64.0.0/10',      // Shared / CGNAT (RFC 6598)
  '127.0.0.0/8',        // Loopback (RFC 1122)
  '169.254.0.0/16',     // Link-local / cloud metadata (RFC 3927)
  '172.16.0.0/12',      // Private (RFC 1918)
  '192.0.0.0/24',       // IETF protocol assignments
  '192.0.2.0/24',       // TEST-NET-1
  '192.88.99.0/24',     // Deprecated 6to4 relay
  '192.168.0.0/16',     // Private (RFC 1918)
  '198.18.0.0/15',      // Benchmarking (RFC 2544)
  '198.51.100.0/24',    // TEST-NET-2
  '203.0.113.0/24',     // TEST-NET-3
  '224.0.0.0/4',        // Multicast
  '240.0.0.0/4',        // Reserved / broadcast
];

const NON_PUBLIC_IPV6_CIDRS = [
  '::/128',             // Unspecified
  '::1/128',            // Loopback
  '64:ff9b::/96',       // IPv4/IPv6 translation (RFC 6052)
  '64:ff9b:1::/48',     // Local-use translation (RFC 8215)
  '100::/64',           // Discard prefix
  '2001:db8::/32',      // Documentation
  'fc00::/7',           // Unique local address (ULA)
  'fe80::/10',          // Link-local
  'ff00::/8',           // Multicast
];

/**
 * True only for globally routable public IPv4/IPv6 addresses.
 * Used by the outbound HTTPS domain probe so it can never be steered to loopback, private, link-local, or metadata IPs.
 */
export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    return !NON_PUBLIC_IPV4_CIDRS.some((cidr) => inIpv4Cidr(ip, cidr));
  }
  if (family === 6) {
    // Check IPv4-mapped IPv6 (`::ffff:0:0/96`) against the IPv4 blocklist!
    if (inIpv6Cidr(ip, '::ffff:0:0/96')) {
      const v6 = ipv6ToBigInt(ip);
      if (v6 === null) return false;
      const v4Num = Number(v6 & 0xffffffffn);
      const v4 = `${(v4Num >>> 24) & 255}.${(v4Num >>> 16) & 255}.${(v4Num >>> 8) & 255}.${v4Num & 255}`;
      return !NON_PUBLIC_IPV4_CIDRS.some((cidr) => inIpv4Cidr(v4, cidr));
    }
    return !NON_PUBLIC_IPV6_CIDRS.some((cidr) => inIpv6Cidr(ip, cidr));
  }
  return false;
}

// ── §4.4: Scan environment variables for other addresses of this app ──────────────────────────

export interface ServiceAddressVariable {
  component: string;
  name: string;
  currentValue: string;
  /**
   * Suggested replacement URL when `currentValue` is a single URL at another address of this app (preserving path,
   * query and fragment). Null when the old address appears embedded in a larger value (e.g. a comma-separated list).
   */
  suggestedValue: string | null;
}

/**
 * Finds environment variables across the app's components that hold another known address of this app
 * instead of `shownHost` (docs/app-domains-design.md §4.4).
 *
 * - Variables already holding `shownHost` (and no other app address) are left alone.
 * - A variable whose entire value is one `http://` or `https://` URL at an old address gets `suggestedValue`
 *   pointing at `https://${shownHost}` with its original path/query/hash preserved.
 * - A variable holding an old address among other text (e.g. `ALLOWED_ORIGINS=https://old,https://other`)
 *   is reported with `suggestedValue: null`.
 */
export function findServiceAddressVariables(
  components: readonly Pick<ServiceComponent, 'name' | 'preset' | 'environment'>[],
  shownHost: string,
  otherAppHosts: readonly string[],
): ServiceAddressVariable[] {
  const shown = shownHost.trim().toLowerCase();
  const others = [...new Set(otherAppHosts.map((h) => h.trim().toLowerCase()).filter((h) => h && h !== shown))];
  if (!shown || others.length === 0) return [];
  const otherSet = new Set(others);
  const results: ServiceAddressVariable[] = [];

  for (const component of components) {
    if (component.preset) continue;
    for (const [name, currentValue] of Object.entries(component.environment)) {
      if (!currentValue) continue;
      const single = tryReplaceSingleUrl(currentValue, otherSet, shown);
      if (single !== null) {
        results.push({ component: component.name, name, currentValue, suggestedValue: single });
        continue;
      }
      // Check if any old host appears inside a larger value (comma list, JSON, etc.).
      const lower = currentValue.toLowerCase();
      if (others.some((host) => containsHostToken(lower, host))) {
        results.push({ component: component.name, name, currentValue, suggestedValue: null });
      }
    }
  }
  return results;
}

function tryReplaceSingleUrl(value: string, otherHosts: ReadonlySet<string>, shownHost: string): string | null {
  // Must be a single URL with no surrounding whitespace, commas, or spaces.
  if (value !== value.trim() || /[\s,]/.test(value)) return null;
  if (!/^https?:\/\//i.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  // Do not rewrite URLs with explicit non-default ports or embedded credentials.
  if (parsed.port || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!otherHosts.has(host)) return null;
  // Check whether the original string had an explicit trailing slash on the root path.
  const schemeAndHost = value.slice(0, value.indexOf('://') + 3 + parsed.host.length);
  const rest = value.slice(schemeAndHost.length);
  return `https://${shownHost}${rest}`;
}

function containsHostToken(haystackLower: string, hostLower: string): boolean {
  let idx = haystackLower.indexOf(hostLower);
  while (idx !== -1) {
    const before = idx > 0 ? haystackLower[idx - 1]! : '';
    const after = idx + hostLower.length < haystackLower.length ? haystackLower[idx + hostLower.length]! : '';
    const beforeOk = !before || !/[a-z0-9.-]/.test(before);
    const afterOk = !after || !/[a-z0-9.-]/.test(after);
    if (beforeOk && afterOk) return true;
    idx = haystackLower.indexOf(hostLower, idx + 1);
  }
  return false;
}
