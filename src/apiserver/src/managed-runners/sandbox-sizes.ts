import { quantityUnits } from './managed-runner-capacity';

/**
 * What one sandbox is made with, and the most it may ask for (docs/sandbox-design.md §4.3, §5). Every figure is a
 * profile value (`sandbox.sizes`, every field optional), so the owner can change the memory figures after the budget
 * decision without a code release. Where the profile names none, today's value applies.
 */

/** What a sandbox is made with, in the units its row keeps. */
export interface SandboxSize {
  cpuMillis: number;
  memoryMiB: number;
  diskGiB: number;
}

/** What a profile may say: any field, the rest from SANDBOX_SIZE_FALLBACKS. */
export interface SandboxSizeProfile {
  cpuMillis?: { default?: number; ceiling?: number };
  memoryMiB?: { default?: number; ceiling?: number };
  diskGiB?: { default?: number; ceiling?: number };
  /** The ephemeral storage each sandbox Pod requests and is limited to (§4.3). */
  ephemeralMiB?: number;
  /** A sandbox Pod's CPU limit, as a multiple of the CPU it reserves (managed-sandbox-pods.ts, `rowResources`). */
  cpuLimitFactor?: number;
}

/** Every figure, filled. */
export interface SandboxSizes {
  defaults: SandboxSize;
  ceilings: SandboxSize;
  ephemeralMiB: number;
  cpuLimitFactor: number;
}

/** §4.2 gives the disk's default and ceiling; the design names no CPU or memory figure, so these two are chosen here. */
export const SANDBOX_SIZE_DEFAULTS: Readonly<SandboxSize> = Object.freeze({ cpuMillis: 1000, memoryMiB: 4096, diskGiB: 10 });
export const SANDBOX_SIZE_CEILINGS: Readonly<SandboxSize> = Object.freeze({ cpuMillis: 2000, memoryMiB: 8192, diskGiB: 20 });
/** The ephemeral storage a sandbox Pod requests for its base root (§4.3). */
export const SANDBOX_EPHEMERAL_MIB = 1024;
/** The CPU limit above the request keeps the Pod out of the Guaranteed class. */
export const SANDBOX_CPU_LIMIT_FACTOR = 2;

/** The profile's figures with today's value wherever it names none: the one place both capacity and the Pods read. */
export function sandboxSizes(sandbox: { sizes?: SandboxSizeProfile } | undefined): SandboxSizes {
  const given = sandbox?.sizes ?? {};
  const pick = (key: keyof SandboxSize, which: 'default' | 'ceiling') =>
    given[key]?.[which] ?? (which === 'default' ? SANDBOX_SIZE_DEFAULTS : SANDBOX_SIZE_CEILINGS)[key];
  return {
    defaults: { cpuMillis: pick('cpuMillis', 'default'), memoryMiB: pick('memoryMiB', 'default'), diskGiB: pick('diskGiB', 'default') },
    ceilings: { cpuMillis: pick('cpuMillis', 'ceiling'), memoryMiB: pick('memoryMiB', 'ceiling'), diskGiB: pick('diskGiB', 'ceiling') },
    ephemeralMiB: given.ephemeralMiB ?? SANDBOX_EPHEMERAL_MIB,
    cpuLimitFactor: given.cpuLimitFactor ?? SANDBOX_CPU_LIMIT_FACTOR,
  };
}

/** The budget fields a ceiling is held under. */
interface SizeBudget {
  cpu: unknown;
  memory: unknown;
  ephemeralStorage: unknown;
  storage: unknown;
}

/**
 * Check `sandbox.sizes` as a profile gives it: absent, or an object of the fields above, each a positive whole number
 * (`cpuLimitFactor` any number of at least 1). A default may not exceed its ceiling, and a ceiling (and the ephemeral
 * figure) may not exceed the sandbox budget's total of its dimension. Every problem is reported; the value is returned
 * as written, for the fallbacks to be filled where it is read.
 */
export function parseSandboxSizes(value: unknown, budget: SizeBudget, problems: string[]): SandboxSizeProfile | undefined {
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
  const total = (quantity: unknown, scale: 'unit' | 'milli', per: number): number | null => {
    const units = typeof quantity === 'string' ? quantityUnits(quantity, scale) : null;
    return units === null ? null : Math.floor(units / per);
  };
  // Each dimension's budget total, in the unit its figure is written in; null where the budget is itself unreadable
  // (reported on its own path).
  const dimensions: Record<'cpuMillis' | 'memoryMiB' | 'diskGiB', { budgetPath: string; limit: number | null }> = {
    cpuMillis: { budgetPath: 'sandbox.budget.cpu', limit: total(budget.cpu, 'milli', 1) },
    memoryMiB: { budgetPath: 'sandbox.budget.memory', limit: total(budget.memory, 'unit', 2 ** 20) },
    diskGiB: { budgetPath: 'sandbox.budget.storage', limit: total(budget.storage, 'unit', 2 ** 30) },
  };
  const given = value as Record<string, unknown>;
  const known = [...Object.keys(dimensions), 'ephemeralMiB', 'cpuLimitFactor'];
  for (const key of Object.keys(given)) {
    if (!known.includes(key)) problems.push(`${where}.${key} is not a sandbox size (${known.join(', ')})`);
  }
  for (const [key, { budgetPath, limit }] of Object.entries(dimensions)) {
    const v = given[key];
    if (v === undefined) continue;
    const path = `${where}.${key}`;
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      problems.push(`${path} must be an object (default, ceiling)`);
      continue;
    }
    const fields = v as Record<string, unknown>;
    for (const inner of Object.keys(fields)) if (inner !== 'default' && inner !== 'ceiling') problems.push(`${path}.${inner} is not one of default, ceiling`);
    const def = fields.default === undefined ? undefined : positive(`${path}.default`, fields.default) ? fields.default : undefined;
    const ceiling = fields.ceiling === undefined ? undefined : positive(`${path}.ceiling`, fields.ceiling) ? fields.ceiling : undefined;
    const fallbackCeiling = (SANDBOX_SIZE_CEILINGS as unknown as Record<string, number>)[key];
    const fallbackDefault = (SANDBOX_SIZE_DEFAULTS as unknown as Record<string, number>)[key];
    if (ceiling !== undefined && limit !== null && ceiling > limit) problems.push(`${path}.ceiling must not exceed ${budgetPath} (${limit})`);
    if (def !== undefined && (ceiling ?? fallbackCeiling) < def) problems.push(`${path}.default must not exceed its ceiling (${ceiling ?? fallbackCeiling})`);
    if (def === undefined && ceiling !== undefined && ceiling < fallbackDefault) problems.push(`${path}.ceiling must not be below its default (${fallbackDefault})`);
  }
  if (given.ephemeralMiB !== undefined && positive(`${where}.ephemeralMiB`, given.ephemeralMiB)) {
    const limit = total(budget.ephemeralStorage, 'unit', 2 ** 20);
    if (limit !== null && given.ephemeralMiB > limit) problems.push(`${where}.ephemeralMiB must not exceed sandbox.budget.ephemeralStorage (${limit})`);
  }
  const factor = given.cpuLimitFactor;
  if (factor !== undefined && (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 1)) {
    problems.push(`${where}.cpuLimitFactor must be a number of at least 1`);
  }
  return value as SandboxSizeProfile;
}
