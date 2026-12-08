import { parseImageReference } from './sandbox-registry';

/**
 * `sandbox.windows` of the managed-runner profile (docs/windows-sandbox-design.md §2). Parsed apart from
 * `sandbox.android` and the Linux fields: an invalid enabled block turns off Windows alone, and its error names the
 * field. Operators choose the images; the sizes are D3's and fixed, and a create may choose only a profile.
 */

/** The curated profiles (D2). `win2025-dev` is the default. */
export const windowsProfiles = ['win2025-dev', 'win11-dev'] as const;
export type WindowsProfileName = typeof windowsProfiles[number];
export const WINDOWS_DEFAULT_PROFILE: WindowsProfileName = 'win2025-dev';

/** D3: the outer Pod's requests and limits, and the guest's vCPUs and memory, the same for both profiles. */
export const windowsSandboxSize = {
  cpuMillis: 2000, cpuLimitMillis: 4000, memoryMiB: 8192, ephemeralMiB: 16384, guestCpus: 4, guestMemoryMiB: 6144,
} as const;
/** `win11-dev` boots with swtpm and OVMF Secure Boot; `win2025-dev` with neither. */
type WindowsImage = typeof windowsSandboxSize & { image: string; tpm: boolean; secureBoot: boolean };
export interface WindowsConfig {
  enabled: true;
  kvmGid: number;
  kvmResourceName: string;
  nodeSelector: Record<string, string>;
  profiles: Record<WindowsProfileName, WindowsImage>;
  canary: { intervalSeconds: number; deadlineSeconds: number; bootTimeoutSeconds: number };
}
export type WindowsSection = WindowsConfig | { enabled: false; error?: string };

const dnsLabel = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/;
const label = /^[a-zA-Z0-9](?:[-a-zA-Z0-9_.]*[a-zA-Z0-9])?$/;
function domain(value: string): boolean {
  return value.length <= 253 && value.split('.').every(part => part.length <= 63 && dnsLabel.test(part));
}

function invalid(field: string, why: string): never {
  throw new Error(`sandbox.windows.${field}: ${why}`);
}
function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field, 'must be an object');
  return value as Record<string, unknown>;
}
function positive(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid(field, 'must be a positive integer');
  return value;
}

function imageProfile(value: unknown, name: WindowsProfileName): WindowsImage {
  const path = 'profiles.' + name;
  const item = record(value, path);
  const image = item.image;
  if (typeof image !== 'string' || !/^[^\s@]+\/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$/.test(image)) invalid(path + '.image', 'must be a repository pinned by digest');
  try { parseImageReference(image); } catch { invalid(path + '.image', 'must be a valid image reference'); }
  for (const [key, expected] of Object.entries(windowsSandboxSize)) {
    if (item[key] !== expected) invalid(path + '.' + key, 'must be ' + expected);
  }
  const client = name === 'win11-dev';
  for (const key of ['tpm', 'secureBoot']) {
    if (client && item[key] !== true) invalid(path + '.' + key, 'must be true');
    if (!client && item[key] !== undefined) invalid(path + '.' + key, 'is not allowed on this profile');
  }
  return { ...windowsSandboxSize, image, tpm: client, secureBoot: client };
}

export function parseWindowsSection(raw: unknown): WindowsSection {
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
    if (nodeSelector['kubernetes.io/os'] !== 'linux' || nodeSelector['kubernetes.io/arch'] !== 'amd64') invalid('nodeSelector', 'must select kubernetes.io/os=linux and kubernetes.io/arch=amd64');
    const resource = cfg.kvmResourceName;
    const [prefix, device, ...extra] = typeof resource === 'string' ? resource.split('/') : [];
    if (typeof resource !== 'string' || !prefix || !domain(prefix) || /(^|\.)(kubernetes|k8s)\.io$/.test(prefix)
        || !device || device.length > 63 || !label.test(device) || extra.length) invalid('kvmResourceName', 'must be a qualified extended resource');
    const profiles = record(cfg.profiles, 'profiles');
    if (Object.keys(profiles).some(key => !windowsProfiles.some(name => name === key))) invalid('profiles', 'contains an unknown profile');
    const canary = cfg.canary === undefined ? {} : record(cfg.canary, 'canary');
    const seconds = (key: string, fallback: number) => positive(canary[key] === undefined ? fallback : canary[key], 'canary.' + key);
    const deadlineSeconds = seconds('deadlineSeconds', 180);
    const bootTimeoutSeconds = seconds('bootTimeoutSeconds', 60);
    if (deadlineSeconds <= bootTimeoutSeconds) invalid('canary.deadlineSeconds', 'must exceed bootTimeoutSeconds');
    return {
      enabled: true, nodeSelector, kvmResourceName: resource, kvmGid: positive(cfg.kvmGid, 'kvmGid'),
      profiles: { 'win2025-dev': imageProfile(profiles['win2025-dev'], 'win2025-dev'), 'win11-dev': imageProfile(profiles['win11-dev'], 'win11-dev') },
      canary: { intervalSeconds: seconds('intervalSeconds', 600), deadlineSeconds, bootTimeoutSeconds },
    };
  } catch (error) {
    return { enabled: false, error: (error as Error).message };
  }
}
