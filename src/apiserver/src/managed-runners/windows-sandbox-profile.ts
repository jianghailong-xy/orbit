import { parseImageReference } from './sandbox-registry';

/**
 * `sandbox.windows` of the managed-runner profile (docs/windows-sandbox-design.md §2). Parsed apart from
 * `sandbox.android` and the Linux fields: an invalid enabled block turns off Windows alone, and its error names the
 * field. Operators choose the images and which of D3's sizes they carry; a create may choose a profile and a size.
 */

/** The curated profiles (D2): `win11-dev` alone, the default. */
export const windowsProfiles = ['win11-dev'] as const;
export type WindowsProfileName = typeof windowsProfiles[number];
export const WINDOWS_DEFAULT_PROFILE: WindowsProfileName = 'win11-dev';

/** D3's 2-core size, which every image has: the outer Pod's requests and limits, and the guest's vCPUs and memory. */
export const windowsSandboxSize = {
  cpuMillis: 2000, cpuLimitMillis: 4000, memoryMiB: 8192, ephemeralMiB: 16384, guestCpus: 4, guestMemoryMiB: 6144,
} as const;
/**
 * D3's sizes by the cores a create asks for. Each has 4 GiB of memory a core, 2 GiB of it outside the guest, and may
 * burst to twice its cores. 4 cores requests 2 CPU, as Linux does (sandbox-sizes.ts), so that it leaves the node room.
 */
export const windowsSizes = {
  2: windowsSandboxSize,
  4: { cpuMillis: 2000, cpuLimitMillis: 8000, memoryMiB: 16384, ephemeralMiB: 16384, guestCpus: 8, guestMemoryMiB: 14336 },
} as const;
export type WindowsCores = keyof typeof windowsSizes;
/** The size at the root of an image, which PID 1 restores unless the Pod names another. */
export const WINDOWS_BASE_CORES: WindowsCores = 2;

/** What a create that names no cpu gets: 4 cores (the owner's decision of 2026-12-29), or 2 from an image without them. */
export function windowsDefaultCores(profile: { cores: readonly WindowsCores[] }): WindowsCores {
  return profile.cores.includes(4) ? 4 : WINDOWS_BASE_CORES;
}

/** The size `cpuMillis` names, or null when Windows has none of it. */
export function windowsCoresOf(cpuMillis: number | undefined): WindowsCores | null {
  return cpuMillis === 2000 ? 2 : cpuMillis === 4000 ? 4 : null;
}

/** `win11-dev` boots with swtpm and OVMF Secure Boot. `cores` are the sizes its image has a checkpoint of. */
type WindowsImage = typeof windowsSandboxSize & { image: string; tpm: boolean; secureBoot: boolean; cores: WindowsCores[] };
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
  for (const key of ['tpm', 'secureBoot']) {
    if (item[key] !== true) invalid(path + '.' + key, 'must be true');
  }
  // Absent from a profile whose image was published before 4 cores: it has 2 alone.
  const cores = item.cores === undefined ? [WINDOWS_BASE_CORES] : item.cores;
  if (!Array.isArray(cores) || cores[0] !== WINDOWS_BASE_CORES || cores.length > 2 || (cores.length === 2 && cores[1] !== 4)) invalid(path + '.cores', 'must be [2] or [2, 4]');
  return { ...windowsSandboxSize, image, tpm: true, secureBoot: true, cores: [...cores] };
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
      profiles: { 'win11-dev': imageProfile(profiles['win11-dev'], 'win11-dev') },
      canary: { intervalSeconds: seconds('intervalSeconds', 600), deadlineSeconds, bootTimeoutSeconds },
    };
  } catch (error) {
    return { enabled: false, error: (error as Error).message };
  }
}
