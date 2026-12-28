import { toUuid } from '@orbit/shared';

import { parseImageReference } from './sandbox-registry';

/**
 * `sandbox.macos` of the managed-runner profile (docs/macos-sandbox-plan.md §4). Parsed apart from `sandbox.android`,
 * `sandbox.windows` and the Linux fields: an invalid enabled block turns off macOS alone, and its error names the field.
 * Operators choose the Macs, the images and whose account may use them; a create may choose only a profile.
 */

/** The curated profiles: `macos26-dev` alone, the default. */
export const macosProfiles = ['macos26-dev'] as const;
export type MacosProfileName = typeof macosProfiles[number];
export const MACOS_DEFAULT_PROFILE: MacosProfileName = 'macos26-dev';

/** The guest's vCPUs; its memory is one of the two sizes a Mac is planned with (§5). */
const GUEST_CPUS = 4;
const GUEST_MEMORY_MIB = [4096, 6144];

export interface MacosImage {
  /** `<repository>@sha256:<64 hex>`: the Mac serves it by the digest, from the clean state it baked of it. */
  image: string;
  guestCpus: number;
  guestMemoryMiB: number;
}
export interface MacosHost {
  /** The `instanceId` of the Mac's channel, which a sandbox's row keeps (`mac_host`): never given to another Mac. */
  name: string;
  /** `http(s)://host[:port]`; plain HTTP only to a private address, as the token travels in it. */
  url: string;
  /** The file the channel's bearer token is mounted at, read again for every request. */
  tokenSecret: string;
}
export interface MacosConfig {
  enabled: true;
  /**
   * The one account that may create macOS sandboxes (M4). Stated rather than taken from a role: the licence of the
   * Macs' VM manager allows the owner's own use alone (§1), and a deployment may have several administrators.
   */
  ownerAccountId: string;
  hosts: MacosHost[];
  profiles: Record<MacosProfileName, MacosImage>;
  canary: { intervalSeconds: number; deadlineSeconds: number };
}
export type MacosSection = MacosConfig | { enabled: false; error?: string };

/** What a sandbox of this profile holds: its guest's size. It takes nothing of the cluster. */
export function macosSandboxSize(image: MacosImage): { cpuMillis: number; memoryMiB: number; ephemeralMiB: number } {
  return { cpuMillis: image.guestCpus * 1000, memoryMiB: image.guestMemoryMiB, ephemeralMiB: 0 };
}

/** Loopback, RFC 1918 and shared addresses (WireGuard's 10.66.0.x among them). */
const PRIVATE_IPV4 = /^(?:127|10)(?:\.\d{1,3}){3}$|^192\.168(?:\.\d{1,3}){2}$|^172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}$|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2}$/;

function invalid(field: string, why: string): never {
  throw new Error(`sandbox.macos.${field}: ${why}`);
}
function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field, 'must be an object');
  return value as Record<string, unknown>;
}
function positive(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid(field, 'must be a positive integer');
  return value;
}

function hostOf(value: unknown, path: string): MacosHost {
  const { name, url, tokenSecret } = record(value, path);
  if (typeof name !== 'string' || !/^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/.test(name)) invalid(path + '.name', "must be the channel's instanceId, a DNS label");
  let parsed: URL | null = null;
  try { parsed = new URL(typeof url === 'string' ? url : ''); } catch { /* said below */ }
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    invalid(path + '.url', 'must be http(s)://host[:port] alone');
  }
  if (parsed.protocol === 'http:' && !PRIVATE_IPV4.test(parsed.hostname)) invalid(path + '.url', 'must use https, or name a private IPv4 address');
  if (typeof tokenSecret !== 'string' || !tokenSecret.startsWith('/')) invalid(path + '.tokenSecret', "must be the absolute path of the file that holds the channel's token");
  return { name, url: parsed.origin, tokenSecret };
}

function imageProfile(value: unknown, name: MacosProfileName): MacosImage {
  const path = 'profiles.' + name;
  const { image, guestCpus, guestMemoryMiB } = record(value, path);
  if (typeof image !== 'string' || !/^[^\s@]+\/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$/.test(image)) invalid(path + '.image', 'must be a repository pinned by digest');
  try { parseImageReference(image); } catch { invalid(path + '.image', 'must be a valid image reference'); }
  if (guestCpus !== GUEST_CPUS) invalid(path + '.guestCpus', 'must be ' + GUEST_CPUS);
  if (typeof guestMemoryMiB !== 'number' || !GUEST_MEMORY_MIB.includes(guestMemoryMiB)) invalid(path + '.guestMemoryMiB', 'must be ' + GUEST_MEMORY_MIB.join(' or '));
  return { image, guestCpus, guestMemoryMiB };
}

export function parseMacosSection(raw: unknown): MacosSection {
  try {
    const cfg = record(raw, 'configuration');
    if (cfg.enabled === false) return { enabled: false };
    if (cfg.enabled !== true) invalid('enabled', 'must be boolean');
    let ownerAccountId = '';
    try { ownerAccountId = toUuid(cfg.ownerAccountId as string); } catch { /* said below */ }
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ownerAccountId)) invalid('ownerAccountId', "must be the owner's account id");
    if (!Array.isArray(cfg.hosts) || cfg.hosts.length === 0) invalid('hosts', 'must be a list of at least one Mac');
    const hosts = cfg.hosts.map((host, i) => hostOf(host, `hosts[${i}]`));
    for (const key of ['name', 'url'] as const) {
      if (new Set(hosts.map(host => host[key])).size !== hosts.length) invalid('hosts', `must not repeat a ${key}`);
    }
    const profiles = record(cfg.profiles, 'profiles');
    if (Object.keys(profiles).some(key => !macosProfiles.some(name => name === key))) invalid('profiles', 'contains an unknown profile');
    const canary = cfg.canary === undefined ? {} : record(cfg.canary, 'canary');
    const seconds = (key: string, fallback: number) => positive(canary[key] === undefined ? fallback : canary[key], 'canary.' + key);
    return {
      enabled: true, ownerAccountId, hosts,
      profiles: { 'macos26-dev': imageProfile(profiles['macos26-dev'], 'macos26-dev') },
      canary: { intervalSeconds: seconds('intervalSeconds', 600), deadlineSeconds: seconds('deadlineSeconds', 180) },
    };
  } catch (error) {
    return { enabled: false, error: (error as Error).message };
  }
}
