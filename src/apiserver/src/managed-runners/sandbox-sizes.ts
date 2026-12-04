/**
 * What one sandbox is made with (docs/sandbox-design.md §4.3, §5). CPU is the one size an agent chooses; memory
 * follows it at `memoryGiBPerCore` (the owner's decision of 2026-12-04), so a sandbox of 4 cores has 16 GiB. Every
 * figure is a profile value (`sandbox.sizes`, every field optional); where the profile names none, today's value
 * applies. Neither the profile nor this file holds a CPU or memory ceiling: the largest sandbox is an administrator's
 * setting (sandbox-admin-setting.ts), and how much all sandboxes may hold together is the namespace's ResourceQuota,
 * which the operator sets.
 */

/** What a sandbox is made with, in the units its row keeps. */
export interface SandboxSize {
  cpuMillis: number;
  memoryMiB: number;
  diskGiB: number;
}

/** What a profile may say: any field, the rest from the constants below. */
export interface SandboxSizeProfile {
  /** The CPU of a sandbox that asks for none, in millicores: a whole number of half cores. */
  cpuMillis?: { default?: number };
  /** The memory a sandbox has for each core of its CPU, in GiB. */
  memoryGiBPerCore?: number;
  diskGiB?: { default?: number; ceiling?: number };
  /** The ephemeral storage each sandbox Pod requests and is limited to (§4.3). */
  ephemeralMiB?: number;
  /** A sandbox Pod's CPU limit, as a multiple of the CPU it reserves (managed-sandbox-pods.ts, `rowResources`). */
  cpuLimitFactor?: number;
}

/** Every figure, filled. */
export interface SandboxSizes {
  /** The size of a sandbox that asks for none: its memory is its CPU's, at `memoryGiBPerCore`. */
  defaults: SandboxSize;
  memoryGiBPerCore: number;
  /** The largest volume a sandbox may ask for (§4.2). */
  diskCeilingGiB: number;
  ephemeralMiB: number;
  cpuLimitFactor: number;
}

/** A sandbox's CPU is asked for in half cores. */
export const SANDBOX_CPU_STEP_MILLIS = 500;
export const SANDBOX_DEFAULT_CPU_MILLIS = 1000;
/** The owner's ratio (2026-12-04): 4 GiB of memory for each core. */
export const SANDBOX_MEMORY_GIB_PER_CORE = 4;
/** §4.2 gives the disk's default and ceiling. */
export const SANDBOX_DISK_GIB = Object.freeze({ default: 10, ceiling: 20 });
/** The ephemeral storage a sandbox Pod requests for its base root (§4.3). */
export const SANDBOX_EPHEMERAL_MIB = 1024;
/** The CPU limit above the request keeps the Pod out of the Guaranteed class. */
export const SANDBOX_CPU_LIMIT_FACTOR = 2;

/** Whether `cpuMillis` is a CPU a sandbox can ask for: a positive whole number of half cores. */
export function isSandboxCpu(cpuMillis: unknown): cpuMillis is number {
  return typeof cpuMillis === 'number' && Number.isInteger(cpuMillis) && cpuMillis >= SANDBOX_CPU_STEP_MILLIS && cpuMillis % SANDBOX_CPU_STEP_MILLIS === 0;
}

/** The memory that follows a CPU, in MiB: a whole number for any half core and any whole ratio. */
export function memoryMiBOfCpu(cpuMillis: number, memoryGiBPerCore: number): number {
  return (cpuMillis / SANDBOX_CPU_STEP_MILLIS) * memoryGiBPerCore * 512;
}

/** "4 cores", "1 core", "0.5 cores": a CPU as a refusal and a notice say it. */
export function coresText(cpuMillis: number): string {
  const cores = cpuMillis / 1000;
  return `${cores} ${cores === 1 ? 'core' : 'cores'}`;
}

/** The profile's figures with today's value wherever it names none: the one place both capacity and the Pods read. */
export function sandboxSizes(sandbox: { sizes?: SandboxSizeProfile } | undefined): SandboxSizes {
  const given = sandbox?.sizes ?? {};
  const cpuMillis = given.cpuMillis?.default ?? SANDBOX_DEFAULT_CPU_MILLIS;
  const memoryGiBPerCore = given.memoryGiBPerCore ?? SANDBOX_MEMORY_GIB_PER_CORE;
  return {
    defaults: { cpuMillis, memoryMiB: memoryMiBOfCpu(cpuMillis, memoryGiBPerCore), diskGiB: given.diskGiB?.default ?? SANDBOX_DISK_GIB.default },
    memoryGiBPerCore,
    diskCeilingGiB: given.diskGiB?.ceiling ?? SANDBOX_DISK_GIB.ceiling,
    ephemeralMiB: given.ephemeralMiB ?? SANDBOX_EPHEMERAL_MIB,
    cpuLimitFactor: given.cpuLimitFactor ?? SANDBOX_CPU_LIMIT_FACTOR,
  };
}

/**
 * Check `sandbox.sizes` as a profile gives it: absent, or an object of the fields above. The default CPU is a whole
 * number of half cores, the other figures positive whole numbers (`cpuLimitFactor` any number of at least 1), and the
 * disk's default may not exceed its ceiling. A CPU ceiling or a memory figure, which a profile had before memory
 * followed CPU, is a problem that says what took its place: left unread it would look like a limit Orbit keeps.
 * Every problem is reported; the value is returned as written, for the fallbacks to be filled where it is read.
 */
export function parseSandboxSizes(value: unknown, problems: string[]): SandboxSizeProfile | undefined {
  if (value === undefined) return undefined;
  const where = 'sandbox.sizes';
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    problems.push(`${where} must be an object`);
    return undefined;
  }
  const positive = (path: string, v: unknown): v is number => {
    const ok = typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= Number.MAX_SAFE_INTEGER;
    if (!ok) problems.push(`${path} must be a positive whole number`);
    return ok;
  };
  const given = value as Record<string, unknown>;
  const known = ['cpuMillis', 'memoryGiBPerCore', 'diskGiB', 'ephemeralMiB', 'cpuLimitFactor'];
  const largestIsAdmins = 'the largest sandbox is set in Admin → Sandboxes';
  for (const key of Object.keys(given)) {
    if (key === 'memoryMiB') {
      problems.push(`${where}.memoryMiB is not read: a sandbox's memory follows its CPU at ${where}.memoryGiBPerCore, and ${largestIsAdmins}; remove it`);
    } else if (!known.includes(key)) {
      problems.push(`${where}.${key} is not a sandbox size (${known.join(', ')})`);
    }
  }
  /** One of the two sizes written as an object, with the fields it may hold; null when it is absent or no object. */
  const fieldsOf = (key: 'cpuMillis' | 'diskGiB', allowed: readonly string[]): Record<string, unknown> | null => {
    const v = given[key];
    if (v === undefined) return null;
    const path = `${where}.${key}`;
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      problems.push(`${path} must be an object (${allowed.join(', ')})`);
      return null;
    }
    const fields = v as Record<string, unknown>;
    for (const inner of Object.keys(fields)) {
      if (allowed.includes(inner)) continue;
      problems.push(key === 'cpuMillis' && inner === 'ceiling'
        ? `${path}.ceiling is not read: ${largestIsAdmins}; remove it`
        : `${path}.${inner} is not one of ${allowed.join(', ')}`);
    }
    return fields;
  };
  const cpu = fieldsOf('cpuMillis', ['default']);
  if (cpu && cpu.default !== undefined && !isSandboxCpu(cpu.default)) {
    problems.push(`${where}.cpuMillis.default must be a positive whole number of half cores (a multiple of ${SANDBOX_CPU_STEP_MILLIS})`);
  }
  const disk = fieldsOf('diskGiB', ['default', 'ceiling']);
  if (disk) {
    const path = `${where}.diskGiB`;
    const def = disk.default === undefined ? undefined : positive(`${path}.default`, disk.default) ? disk.default : undefined;
    const ceiling = disk.ceiling === undefined ? undefined : positive(`${path}.ceiling`, disk.ceiling) ? disk.ceiling : undefined;
    if (def !== undefined && (ceiling ?? SANDBOX_DISK_GIB.ceiling) < def) problems.push(`${path}.default must not exceed its ceiling (${ceiling ?? SANDBOX_DISK_GIB.ceiling})`);
    if (def === undefined && ceiling !== undefined && ceiling < SANDBOX_DISK_GIB.default) problems.push(`${path}.ceiling must not be below its default (${SANDBOX_DISK_GIB.default})`);
  }
  if (given.memoryGiBPerCore !== undefined) positive(`${where}.memoryGiBPerCore`, given.memoryGiBPerCore);
  if (given.ephemeralMiB !== undefined) positive(`${where}.ephemeralMiB`, given.ephemeralMiB);
  const factor = given.cpuLimitFactor;
  if (factor !== undefined && (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 1)) {
    problems.push(`${where}.cpuLimitFactor must be a number of at least 1`);
  }
  return value as SandboxSizeProfile;
}
