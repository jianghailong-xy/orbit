import { parseImageReference } from './sandbox-registry';

export const androidProfiles = ['api36-phone', 'api36-tablet'] as const;
export type AndroidProfileName = typeof androidProfiles[number];

export const androidSandboxSize = { cpuMillis: 2000, cpuLimitMillis: 4000, memoryMiB: 8192, ephemeralMiB: 2048 } as const;
type AndroidImage = typeof androidSandboxSize & { image: string; adbKeySecret: string };
export interface AndroidConfig {
  enabled: true;
  kvmGid: number;
  kvmResourceName: string;
  nodeSelector: Record<string, string>;
  profiles: Record<AndroidProfileName, AndroidImage>;
  canary: { intervalSeconds: number; deadlineSeconds: number; bootTimeoutSeconds: number };
}
export type AndroidSection = AndroidConfig | { enabled: false; error?: string };

const dnsLabel = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/;
const label = /^[a-zA-Z0-9](?:[-a-zA-Z0-9_.]*[a-zA-Z0-9])?$/;
function domain(value: string): boolean {
  return value.length <= 253 && value.split('.').every(part => part.length <= 63 && dnsLabel.test(part));
}

function invalid(field: string, why: string): never {
  throw new Error(`sandbox.android.${field} ${why}`);
}
function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field, 'must be an object');
  return value as Record<string, unknown>;
}
function positive(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid(field, 'must be a positive integer');
  return value;
}

function imageProfile(value: unknown, name: AndroidProfileName): AndroidImage {
  const path = 'profiles.' + name;
  const item = record(value, path);
  const image = item.image;
  if (typeof image !== 'string' || !/^[^\s@]+\/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$/.test(image)) invalid(path + '.image', 'must be a repository pinned by digest');
  try { parseImageReference(image); } catch { invalid(path + '.image', 'must be a valid image reference'); }
  const secret = item.adbKeySecret;
  if (typeof secret !== 'string' || !domain(secret)) invalid(path + '.adbKeySecret', 'must be a Secret name');
  for (const [key, expected] of Object.entries(androidSandboxSize)) {
    if (item[key] !== expected) invalid(path + '.' + key, 'must be ' + expected);
  }
  return { ...androidSandboxSize, image, adbKeySecret: secret };
}

export function parseAndroidSection(raw: unknown): AndroidSection {
  try {
    const cfg = record(raw, 'configuration');
    if (cfg.enabled === false) return { enabled: false };
    if (cfg.enabled !== true) invalid('enabled', 'must be boolean');
    const selector = record(cfg.nodeSelector, 'nodeSelector');
    const nodeSelector: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(selector)) {
      const parts = key.split('/');
      const name = parts.pop()!;
      if (parts.length > 1 || (parts.length && !domain(parts[0])) || name.length > 63 || !label.test(name)
          || typeof value !== 'string' || value.length > 63 || (value !== '' && !label.test(value))) invalid('nodeSelector', 'contains an invalid Kubernetes label');
      nodeSelector[key] = value;
    }
    if (!nodeSelector['kubernetes.io/hostname'] || !domain(nodeSelector['kubernetes.io/hostname'])) invalid('nodeSelector', 'must identify the approved Node by hostname');
    const resource = cfg.kvmResourceName;
    const [prefix, device, ...extra] = typeof resource === 'string' ? resource.split('/') : [];
    if (typeof resource !== 'string' || !prefix || !domain(prefix) || /(^|\.)(kubernetes|k8s)\.io$/.test(prefix)
        || !device || device.length > 63 || !label.test(device) || extra.length) invalid('kvmResourceName', 'must be a qualified extended resource');
    const profiles = record(cfg.profiles, 'profiles');
    if (Object.keys(profiles).some(key => !androidProfiles.some(name => name === key))) invalid('profiles', 'contains an unknown profile');
    const canary = cfg.canary === undefined ? {} : record(cfg.canary, 'canary');
    const seconds = (key: string, fallback: number) => positive(canary[key] === undefined ? fallback : canary[key], 'canary.' + key);
    const deadlineSeconds = seconds('deadlineSeconds', 180);
    const bootTimeoutSeconds = seconds('bootTimeoutSeconds', 120);
    if (deadlineSeconds <= bootTimeoutSeconds) invalid('canary.deadlineSeconds', 'must exceed bootTimeoutSeconds');
    return {
      enabled: true, nodeSelector, kvmResourceName: resource, kvmGid: positive(cfg.kvmGid, 'kvmGid'),
      profiles: { 'api36-phone': imageProfile(profiles['api36-phone'], 'api36-phone'), 'api36-tablet': imageProfile(profiles['api36-tablet'], 'api36-tablet') },
      canary: { intervalSeconds: seconds('intervalSeconds', 600), deadlineSeconds, bootTimeoutSeconds },
    };
  } catch (error) {
    return { enabled: false, error: (error as Error).message };
  }
}
