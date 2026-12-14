import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Logger } from '@nestjs/common';
import type { RunnerBetaHeld } from '@orbit/shared';

/**
 * Which runner release each self-managed runner is to run: the staged rollout, the rollback, the minimum-version
 * floor and the per-account Beta updates hold of the binary /dl publishes (docs/release-process.md, "Runner rollout
 * and rollback"; docs/runner-beta-updates-design.md §2).
 *
 * /dl publishes at most two releases: the latest at /dl/version.json, and the one it replaced at
 * /dl/previous/version.json, which the web image carries over from the image before it (src/web/Dockerfile). A
 * runner reports both versions to GET /api/runner/release, and the release pointer — runner-release.json at the
 * repository root, baked into this image — says which of the two it gets:
 *
 *   rolloutPercent  0–100, default 100: the share of runners the latest release goes to, by a hash of the runner's
 *                   id. Every other runner is assigned the previous release, held back by the rollout.
 *   rollback        a release version, default null. Naming the latest release points the pointer back at the
 *                   previous one: every runner is assigned the previous release, marked as a rollback, so a runner
 *                   already on the latest installs the older one. Naming the previous release withdraws it — the
 *                   fix has shipped on top of a rolled-back release — so every runner is assigned the latest and
 *                   no runner is held on the withdrawn one. A version that is neither is ignored.
 *   minimumVersion  a release version, default null. A floor the operator owns: a runner whose last reported
 *                   version is below it is assigned as above even when its account has Beta updates off, so an
 *                   old runner is not stranded behind a breaking server change.
 *
 * Beta updates hold (User.preferences.acceptBetaUpdates; absent = off): after rollout and rollback pick a release,
 * if the account accepts betas, or the assigned release has no prerelease (stable), or it is a rollback, or the
 * runner's version is below minimumVersion, that assignment stands unchanged. Otherwise the server holds the
 * runner off the beta and answers, in order: (1) the newest published stable release, else (2) the newest published
 * release not newer than the runner's own version (so the runner does not move), else (3) 409
 * RUNNER_RELEASE_BETA_DECLINED over HTTPS (and no release over the runner link). Answers held in (1)–(3) carry
 * `betaDeclined: true` and `heldFrom: <latest>`; old runners ignore unknown fields.
 *
 * Changing the pointer is a commit and a deploy: the history of runner-release.json is the record of who moved it,
 * when and why.
 */

export interface RunnerReleasePolicy {
  rolloutPercent: number;
  rollback: string | null;
  minimumVersion: string | null;
}

/** What /dl publishes, as the runner asking read it. */
export interface PublishedRunnerReleases {
  latest: string;
  previous: string | null;
}

/** Account preference and runner state that gate whether a self-managed runner takes beta releases. */
export interface RunnerReleaseAccount {
  /** Whether the owner's account accepts beta updates (`User.preferences.acceptBetaUpdates === true`). */
  acceptBetaUpdates?: boolean;
  /** The runner's last reported version (`Runner.version`); null/undefined when unknown. */
  runnerVersion?: string | null;
}

export interface RunnerReleaseAssignment {
  /** The release this runner is to run: the latest or the previous one. */
  version: string;
  /** The release pointer was moved back to `version`: a runner on a newer release installs it anyway. */
  rollback: boolean;
  /** `version` is the previous release only because this runner is outside the latest release's rollout. */
  heldByRollout: boolean;
  /** True when the account has Beta updates off and the server held the runner back from a beta release. */
  betaDeclined?: true;
  /** The latest published release the runner was held back from when `betaDeclined` is true. */
  heldFrom?: string;
}

/**
 * Beta updates is off, the assigned release is a prerelease, and /dl publishes neither a stable release nor a
 * release not newer than the runner's own: GET /api/runner/release answers 409 RUNNER_RELEASE_BETA_DECLINED and
 * the runner link states no release.
 */
export interface RunnerReleaseBetaDeclined {
  version: null;
  betaDeclined: true;
  heldFrom: string;
}

export type RunnerReleaseOutcome = RunnerReleaseAssignment | RunnerReleaseBetaDeclined | null;

export const RUNNER_RELEASE_BETA_DECLINED = 'RUNNER_RELEASE_BETA_DECLINED';

export function runnerReleaseBetaDeclinedMessage(runnerVersion: string | null | undefined): string {
  const on = runnerVersion && runnerVersion.trim() ? runnerVersion.trim() : 'its current version';
  return `This account does not take beta updates, so this runner stays on ${on} until a stable release ships. Turn on Beta updates in Settings → General to update it now.`;
}

/**
 * A runner release version: one or more numeric parts, an optional SemVer prerelease ("0.1.257-beta.1") and
 * optional build metadata. The syntax and its ordering are pinned by contracts/release-versions.json, which
 * runner-go reads too (selfupdate.go).
 */
const RELEASE_VERSION = /^\d+(?:\.\d+)*(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function isRunnerReleaseVersion(value: unknown): value is string {
  return typeof value === 'string' && RELEASE_VERSION.test(value);
}

/** The parts of a release version that order it: the numeric core and the prerelease identifiers, if any. */
function parseRunnerReleaseVersion(value: string): { core: number[]; pre: string[] | null } | null {
  if (!isRunnerReleaseVersion(value)) return null;
  const build = value.indexOf('+');
  const version = build < 0 ? value : value.slice(0, build);
  const prerelease = version.indexOf('-');
  const core = (prerelease < 0 ? version : version.slice(0, prerelease)).split('.').map(Number);
  return { core, pre: prerelease < 0 ? null : version.slice(prerelease + 1).split('.') };
}

function compareReleaseIdentifier(a: string, b: string): number {
  const numeric = (id: string) => /^\d+$/.test(id);
  if (numeric(a) && numeric(b)) return Math.sign(Number(a) - Number(b));
  if (numeric(a)) return -1; // numeric identifiers sort below alphanumeric ones
  if (numeric(b)) return 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * How the runner orders releases (runner-go compareReleaseVersions): SemVer precedence — numeric parts, then a
 * release outranks its prereleases, then prerelease identifiers. A string that is not a release version falls
 * back to the legacy dot-by-dot numeric comparison this function replaced.
 */
export function compareRunnerReleaseVersions(a: string, b: string): number {
  const x = parseRunnerReleaseVersion(a);
  const y = parseRunnerReleaseVersion(b);
  if (!x || !y) return compareLegacyRunnerReleaseVersions(a, b);
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i += 1) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (!x.pre && !y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i += 1) {
    const d = compareReleaseIdentifier(x.pre[i], y.pre[i]);
    if (d !== 0) return d;
  }
  return Math.sign(x.pre.length - y.pre.length);
}

/** The ordering used before the SemVer parser: a non-numeric component reads as 0. */
function compareLegacyRunnerReleaseVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/** Whether `value` is a release version carrying a SemVer prerelease suffix (e.g. `0.1.261-beta.150`). */
export function isPrereleaseRunnerVersion(value: string): boolean {
  const parsed = parseRunnerReleaseVersion(value);
  return parsed !== null && parsed.pre !== null;
}

/**
 * The policy runner-release.json states, or the problems that keep it from being read. Nothing in a pointer that
 * cannot be read is guessed at: the caller assigns no runner anything until it is fixed.
 */
export function readRunnerReleasePolicy(raw: unknown): { policy: RunnerReleasePolicy } | { problems: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { problems: ['it is not a JSON object'] };
  const { rolloutPercent = 100, rollback = null, minimumVersion = null } = raw as Record<string, unknown>;
  const problems: string[] = [];
  if (typeof rolloutPercent !== 'number' || !Number.isInteger(rolloutPercent) || rolloutPercent < 0 || rolloutPercent > 100) {
    problems.push(`rolloutPercent ${JSON.stringify(rolloutPercent)} is not a whole number from 0 to 100`);
  }
  if (rollback !== null && !isRunnerReleaseVersion(rollback)) {
    problems.push(`rollback ${JSON.stringify(rollback)} is neither null nor a release version`);
  }
  if (minimumVersion !== null && !isRunnerReleaseVersion(minimumVersion)) {
    problems.push(`minimumVersion ${JSON.stringify(minimumVersion)} is neither null nor a release version`);
  }
  return problems.length
    ? { problems }
    : {
        policy: {
          rolloutPercent: rolloutPercent as number,
          rollback: rollback as string | null,
          minimumVersion: minimumVersion as string | null,
        },
      };
}

/**
 * Where a runner falls in a rollout, 0–99: the first four bytes of the SHA-256 of its id, mod 100. It depends on
 * nothing else, so a runner keeps its place from release to release, and raising rolloutPercent only adds runners.
 */
export function rolloutBucket(runnerId: string): number {
  return createHash('sha256').update(runnerId).digest().readUInt32BE(0) % 100;
}

/**
 * The release `runnerId` is to run, or:
 *   - `null` when the pointer is rolled back with no previous release to go to (no runner is moved at all);
 *   - `{ version: null, betaDeclined: true, heldFrom }` when Beta updates is off, the base assignment is a beta,
 *     and /dl publishes neither a stable release nor a release not newer than the runner's own.
 */
export function assignRunnerRelease(
  runnerId: string,
  published: PublishedRunnerReleases,
  policy: RunnerReleasePolicy,
  account: RunnerReleaseAccount = {},
): RunnerReleaseOutcome {
  const { latest } = published;
  let previous = published.previous;
  // Only an older release can be held at or rolled back to: anything else is not a previous release.
  if (previous !== null && compareRunnerReleaseVersions(previous, latest) >= 0) previous = null;

  // (a) Assign as today: rollback, then staged rollout.
  let base: RunnerReleaseAssignment | null;
  if (policy.rollback === latest) {
    base = previous === null ? null : { version: previous, rollback: true, heldByRollout: false };
  } else if (previous === null || policy.rollback === previous || rolloutBucket(runnerId) < policy.rolloutPercent) {
    base = { version: latest, rollback: false, heldByRollout: false };
  } else {
    base = { version: previous, rollback: false, heldByRollout: true };
  }
  if (base === null) return null;

  // (b) Leave unchanged when the account accepts betas, the assigned version is stable, it is a rollback,
  //     or the runner's reported version is below the operator's minimumVersion floor.
  const runnerVersion = account.runnerVersion ?? null;
  const belowMinimum =
    policy.minimumVersion != null &&
    isRunnerReleaseVersion(runnerVersion) &&
    compareRunnerReleaseVersions(runnerVersion, policy.minimumVersion) < 0;
  if (account.acceptBetaUpdates === true || !isPrereleaseRunnerVersion(base.version) || base.rollback || belowMinimum) {
    return base;
  }

  // (c) Hold off betas: newest published stable release, else newest published release not newer than the
  //     runner's own version (so it does not move), else decline (409 over HTTPS, null over link).
  const candidates = previous !== null && policy.rollback !== previous ? [latest, previous] : [latest];
  const stable = candidates.find((v) => !isPrereleaseRunnerVersion(v));
  if (stable !== undefined) {
    return { version: stable, rollback: false, heldByRollout: false, betaDeclined: true, heldFrom: latest };
  }
  if (isRunnerReleaseVersion(runnerVersion)) {
    const notNewer = candidates.find((v) => compareRunnerReleaseVersions(v, runnerVersion) <= 0);
    if (notNewer !== undefined) {
      return { version: notNewer, rollback: false, heldByRollout: false, betaDeclined: true, heldFrom: latest };
    }
  }
  return { version: null, betaDeclined: true, heldFrom: latest };
}

/**
 * Whether Beta updates off is holding this self-managed runner back from a newer published beta release,
 * for the runner status (`betaHeld`) that clients read without any runner change.
 */
export function betaHeldRelease(
  runnerId: string,
  published: PublishedRunnerReleases,
  policy: RunnerReleasePolicy,
  account: RunnerReleaseAccount = {},
): RunnerBetaHeld | null {
  const outcome = assignRunnerRelease(runnerId, published, policy, account);
  if (!outcome || !outcome.betaDeclined) return null;
  const heldFrom = outcome.heldFrom;
  if (!heldFrom || !isPrereleaseRunnerVersion(heldFrom)) return null;
  const runnerVersion = account.runnerVersion ?? null;
  if (!isRunnerReleaseVersion(runnerVersion)) return null;
  if (compareRunnerReleaseVersions(heldFrom, runnerVersion) <= 0) return null;
  return { latest: heldFrom };
}

/** The pointer in one line, for the log: what every runner is assigned, as /dl publishes the releases now. */
export function describeRunnerRelease(published: PublishedRunnerReleases, policy: RunnerReleasePolicy): string {
  const { latest, previous } = published;
  const older = previous !== null && compareRunnerReleaseVersions(previous, latest) < 0 ? previous : null;
  const floor = policy.minimumVersion != null ? ` (minimum version ${policy.minimumVersion})` : '';
  if (policy.rollback === latest) {
    return older === null
      ? `runner-release.json rolls back ${latest}, but /dl keeps no release before it: no runner is moved`
      : `runner release ${latest} is rolled back: every runner is assigned ${older}${floor}`;
  }
  const ignored =
    policy.rollback !== null && policy.rollback !== older
      ? `runner-release.json rolls back ${policy.rollback}, which /dl no longer publishes: ignored. `
      : '';
  if (older === null || policy.rollback === older || policy.rolloutPercent === 100) {
    const withdrawn = older !== null && policy.rollback === older ? ` (${older} is withdrawn)` : '';
    return `${ignored}runner release ${latest} to every runner${withdrawn}${floor}`;
  }
  return `${ignored}runner release ${latest} to ${policy.rolloutPercent}% of runners; the rest are held at ${older}${floor}`;
}

// From dist/runner-api (or the specs' build/runner-api) back to the repository root, where the image keeps it too.
export const RUNNER_RELEASE_POLICY_FILE = path.resolve(__dirname, '../../../../runner-release.json');

const log = new Logger('RunnerRelease');
let loaded: { policy: RunnerReleasePolicy } | { problems: string[] } | undefined;
let announced: string | undefined;

/**
 * The pointer in `file`. A missing file is a deployment without one, which publishes the way every release did before
 * it: the latest release to every runner.
 */
export function loadRunnerReleasePolicy(file: string): { policy: RunnerReleasePolicy } | { problems: string[] } {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    log.warn(`${file} is missing: every runner is assigned the latest release`);
    return { policy: { rolloutPercent: 100, rollback: null, minimumVersion: null } };
  }
  try {
    return readRunnerReleasePolicy(JSON.parse(text));
  } catch {
    return { problems: ['it is not JSON'] };
  }
}

/** The pointer this image ships, read once: it changes only with the image. */
export function currentRunnerReleasePolicy(): { policy: RunnerReleasePolicy } | { problems: string[] } {
  if (!loaded) {
    loaded = loadRunnerReleasePolicy(RUNNER_RELEASE_POLICY_FILE);
    if ('problems' in loaded) {
      log.error(`${RUNNER_RELEASE_POLICY_FILE} cannot be read (${loaded.problems.join('; ')}): no runner is assigned a release`);
    }
  }
  return loaded;
}

/** Says what the pointer does once in the log, and again whenever that changes. */
export function announceRunnerRelease(published: PublishedRunnerReleases, policy: RunnerReleasePolicy): void {
  const said = describeRunnerRelease(published, policy);
  if (said !== announced) {
    announced = said;
    log.log(said);
  }
}
