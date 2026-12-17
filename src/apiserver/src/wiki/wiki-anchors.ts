import { Prisma } from '@prisma/client';
import {
  WIKI_ANCHOR_RULES,
  WIKI_ANCHOR_SPECS,
  WIKI_GIT_ANCHOR_TYPES,
  WIKI_LIMITS,
  toUuid,
  type WikiAnchor,
  type WikiAnchorCheck,
  type WikiAnchorCheckInput,
  type WikiAnchorInput,
  type WikiAnchorList,
  type WikiAnchorState,
  type WikiDueAnchor,
  type WikiFieldError,
  type WikiGitAnchorType,
  type WikiRepoSnapshotSource,
} from '@orbit/shared';

/**
 * The anchor re-verification's side of the server (design §4.4, contracts/wiki.contract.json
 * `anchorRules.verify`, criterion 4): which anchors a Wiki maintenance run re-verifies, what a report
 * of them may say, and what the entry's anchors read as afterwards.
 *
 * GIT RUNS ON THE RUNNER, NEVER HERE. A path, a symbol and a commit are checked by the anchors repository
 * operation (`repoOps`; `orbit wiki anchors verify` before P11) in the runner's own checkout, on the commit
 * origin/main names after a fetch; this file hands the maintenance run the anchors to send it, and reads
 * back what it found. What the server decides for itself is what a finding MEANS: a symbol is
 * held to its baseline — its own `regionSha256`, or the region its first check found — so a region that
 * moved reads `changed` whatever the runner thought, and only the owner's Re-confirm moves the baseline.
 *
 * WHAT IS WRITTEN, AND BY WHOM. Everything here is pure or a read. The check itself, the entry's
 * `anchor_state` and the system challenge a broken anchor files are written by `WikiService`
 * (`recordAnchorChecks`, through `applyOp` and `recordChangeset`), which is the one writer of an
 * entry (design §3); this file does not import it, so the service can import this one.
 */

/** Reads the anchors list needs: the entries. */
type AnchorReader = Pick<Prisma.TransactionClient, '$queryRaw'>;

const GIT_TYPES: ReadonlySet<string> = new Set(WIKI_GIT_ANCHOR_TYPES);

/** A 40-character lowercase commit sha: what `ref` must be. */
const COMMIT_SHA = /^[0-9a-f]{40}$/u;
const REGION_SHA = /^[0-9a-f]{64}$/u;

// ── What an anchor is, and what its checks make of it ───────────────────────────────────────────

/** An entry's anchors as the column holds them: a list of objects, whatever else was stored. */
export function storedAnchors(value: unknown): WikiAnchor[] {
  return Array.isArray(value) ? (value.filter((anchor) => anchor !== null && typeof anchor === 'object') as WikiAnchor[]) : [];
}

/**
 * The region hash a symbol anchor is held to: its own `regionSha256` when the proposer gave one, else
 * the one its first check found (kept as the check's `baselineSha256`). Null before any check found it.
 */
export function symbolBaseline(anchor: WikiAnchor): string | null {
  if (anchor.type !== 'symbol') return null;
  return anchor.regionSha256 ?? anchor.check?.baselineSha256 ?? null;
}

/**
 * The git anchors of one entry, each with its place in the entry's list, as the runner is handed them. On a folder
 * (docs/wiki-repo-tiers-design.md §5.1) a commit anchor is not among them: a folder keeps no history to check it in, and
 * it keeps its last check.
 */
export function dueAnchors(anchors: readonly WikiAnchor[], source: WikiRepoSnapshotSource = 'git'): WikiDueAnchor[] {
  const due: WikiDueAnchor[] = [];
  anchors.forEach((anchor, index) => {
    if (anchor.type === 'path') due.push({ index, type: 'path', path: anchor.path });
    else if (anchor.type === 'symbol') {
      due.push({ index, type: 'symbol', path: anchor.path, symbol: anchor.symbol, regionSha256: symbolBaseline(anchor) });
    } else if (anchor.type === 'commit' && source === 'git') due.push({ index, type: 'commit', sha: anchor.sha });
  });
  return due;
}

/**
 * Whether an anchor's last check still holds for `ref` (`anchorRules.verify.skip`): the check was made on
 * exactly that commit — `check.ref` character for character — and, for a symbol, the baseline it was
 * compared against is still the anchor's own. A check's answer depends on the anchor and the commit
 * alone, so a second one at the same commit could only write what the first wrote.
 *
 * A symbol is the one anchor whose answer depends on more than the commit: its baseline may have been
 * moved by the owner's Re-confirm without the commit moving. What a check knows is the baseline it
 * USED, and it records one only when it adopted it (`check.baselineSha256`, written by `anchorsChecked`
 * for an anchor that names no `regionSha256` of its own). An anchor that names its own baseline — a
 * proposer's, or the region a Re-confirm wrote into it — records no such thing, and nothing on the
 * anchor tells a Re-confirm's write from a plain check's: `rebaselinedAnchors` leaves exactly the shape
 * the check leaves. So that anchor is re-checked rather than trusted, as the contract says.
 */
export function anchorCheckedAt(anchor: WikiAnchor, ref: string, source: WikiRepoSnapshotSource = 'git'): boolean {
  const check = anchor.check;
  // A folder's check is of the files at one tree hash, a git check of one commit: neither stands for the other.
  if (!check || check.ref !== ref || (check.source ?? 'git') !== source) return false;
  if (anchor.type !== 'symbol') return true;
  return baselineIsTheChecks(anchor);
}

/** A symbol held to the baseline its check adopted and recorded, the one baseline a check can vouch for. */
function baselineIsTheChecks(anchor: WikiAnchor): boolean {
  return anchor.type === 'symbol' && anchor.regionSha256 === undefined
    && typeof anchor.check?.baselineSha256 === 'string' && anchor.check.baselineSha256 === symbolBaseline(anchor);
}

/**
 * What a run knows about the commit it checks at, enough to let an anchor's last check stand without making
 * it again (contract `anchorRules.verify.skip`): the commit, every commit it reaches, and the names of a diff
 * to it from each commit the run diffed, keyed by that commit.
 */
export interface WikiAnchorProof {
  /** The commit the run checks at: the snapshot's — on a folder, its tree hash. */
  sha: string;
  /** What the snapshot was read from: git (absent), or a folder, which has no commits and no diffs. */
  source?: WikiRepoSnapshotSource;
  /** Every commit `sha` reaches: the snapshot's `commits`, `git rev-list <sha>`. */
  reaches: ReadonlySet<string>;
  /** By commit `c`: what `git diff --name-status -M <c> <sha>` names (`anchorDiffNames`). */
  changed: ReadonlyMap<string, WikiAnchorDiffNames>;
}

/** The names one diff gives, each with every directory above it, so that an anchor naming a directory is touched by what happened under it. */
export interface WikiAnchorDiffNames {
  /** Every entry's names, both sides of a rename or a copy: what a symbol's region could have moved with. */
  any: ReadonlySet<string>;
  /** Every entry's but a modification's (`M`), and of a copy only its new side: what can change whether a path is there. */
  placement: ReadonlySet<string>;
}

/** The names of a diff as the runner's `diff` operation lists them (`path` the new name, `from` the old one of a rename or copy). */
export function anchorDiffNames(files: ReadonlyArray<{ status: string; path: string; from: string | null }>): WikiAnchorDiffNames {
  const any = new Set<string>();
  const placement = new Set<string>();
  const add = (into: Set<string>, name: string | null): void => {
    if (!name) return;
    for (let end = name.length; end > 0; end = name.lastIndexOf('/', end - 1)) into.add(name.slice(0, end));
  };
  for (const file of files) {
    add(any, file.path);
    add(any, file.from);
    const kind = file.status.charAt(0);
    if (kind === 'M') continue;
    add(placement, file.path);
    // A rename took its old name away; a copy left its source where it was.
    if (kind !== 'C') add(placement, file.from);
  }
  return { any, placement };
}

/** Go's unicode.IsSpace, which `strings.TrimSpace` trims: not quite what String.prototype.trim does. */
const GO_SPACE = '\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const GO_TRIM = new RegExp(`^[${GO_SPACE}]+|[${GO_SPACE}]+$`, 'gu');

/**
 * An anchor's path as the runner checks it (wiki_anchors.go `wikiAnchorPath`): trimmed, no doubled slash, no
 * leading ./ or /, no trailing / — the spelling a diff's names are in. Null when that leaves nothing, or a `.` or
 * `..` part, which a diff never names: such an anchor is checked again every run.
 */
export function anchorGitPath(path: string): string | null {
  let name = path.replace(GO_TRIM, '');
  while (name.includes('//')) name = name.replaceAll('//', '/');
  while (name.startsWith('./') || name.startsWith('/')) name = name.startsWith('./') ? name.slice(2) : name.slice(1);
  if (name.endsWith('/')) name = name.slice(0, -1);
  if (name === '' || name.split('/').some((part) => part === '.' || part === '..')) return null;
  return name;
}

/**
 * Whether an anchor's last check still holds at `proof.sha` (`anchorRules.verify.skip`): it was made there
 * (`anchorCheckedAt`), or it found the anchor verified on another commit since which nothing the answer depends
 * on can have moved —
 *  - a path: the runner asks only whether it is there (`git cat-file -e`), so the diff from that commit names
 *    the path, or anything under it, as nothing but a modification;
 *  - a symbol held to the baseline its check adopted: the diff names neither its file nor anything under it,
 *    whatever the change, since the region is read from the content;
 *  - a commit: the snapshot reaches it, so `git merge-base --is-ancestor` answers it is an ancestor.
 * A check that found an anchor missing or changed is made again: a missing path or commit may come back, and
 * the challenge a broken entry files is the check's to file. So is any check whose ref is not a commit sha, a
 * check from a commit the run has no diff from, and a symbol that names its own baseline (`anchorCheckedAt`).
 */
export function anchorHoldsAt(anchor: WikiAnchor, proof: WikiAnchorProof): boolean {
  if (proof.source === 'folder') {
    // On a folder (docs/wiki-repo-tiers-design.md §5.1): a commit anchor is not checked and keeps its last check, and a
    // path's or a symbol's holds only when it was checked on a folder at this very tree hash.
    return anchor.type === 'commit' || anchorCheckedAt(anchor, proof.sha, 'folder');
  }
  if (anchorCheckedAt(anchor, proof.sha)) return true;
  const check = anchor.check;
  if (!check || check.state !== 'verified' || typeof check.ref !== 'string' || !COMMIT_SHA.test(check.ref)) return false;
  // A folder's check names a tree hash, which no diff starts from and no commit reaches.
  if (check.source === 'folder') return false;
  if (anchor.type === 'commit') return proof.reaches.has(anchor.sha);
  if (anchor.type !== 'path' && !baselineIsTheChecks(anchor)) return false;
  const path = anchorGitPath((anchor as { path: string }).path);
  const names = proof.changed.get(check.ref);
  if (path === null || names === undefined) return false;
  return !(anchor.type === 'path' ? names.placement : names.any).has(path);
}

/**
 * The git anchors of one entry that a check at `proof.sha` still owes: all of them when any one's last check
 * does not hold there — one anchor out of date is the whole entry's re-check, as it always was — and none when
 * every one of them holds (`anchorHoldsAt`).
 */
export function anchorsDueAt(anchors: readonly WikiAnchor[], proof: WikiAnchorProof): WikiDueAnchor[] {
  const held = anchors.filter((anchor) => GIT_TYPES.has(anchor.type));
  if (held.length > 0 && held.every((anchor) => anchorHoldsAt(anchor, proof))) return [];
  return dueAnchors(anchors, proof.source ?? 'git');
}

/**
 * An entry's anchor state from its anchors' last checks (contract `anchorRules.verify.aggregate`):
 * `missing` when any is missing, else `changed` when any changed, else `unchecked` when any anchor has
 * no check yet — or the entry has none at all — else `verified`.
 */
export function entryAnchorState(anchors: readonly WikiAnchor[]): WikiAnchorState {
  const states = anchors.map((anchor) => anchor.check?.state ?? 'unchecked');
  if (states.includes('missing')) return 'missing';
  if (states.includes('changed')) return 'changed';
  if (states.length === 0 || states.some((state) => state !== 'verified')) return 'unchecked';
  return 'verified';
}

/**
 * An entry's anchors with one report's checks laid over them: each reported anchor's last check
 * replaced, every other anchor as it was.
 *
 * A check is laid on the anchor its index names only when the identity it carries is that anchor's
 * (`anchorIdentityMatches`): a check naming another anchor — another path, another symbol, another
 * commit — is not written at all, and a caller that must not lose it reports it instead of passing
 * it here silently.
 *
 * A path or a commit is what the runner found. A symbol the runner found is held to its baseline here,
 * not there: equal is `verified`, anything else `changed` — and a symbol that has no baseline yet
 * takes the region this check found as one (`baselineSha256`), which is how an anchor nobody hashed
 * by hand gets held to something. A `missing` or `changed` check keeps the baseline where it was:
 * only the owner's Re-confirm moves it.
 */
export function anchorsChecked(
  anchors: readonly WikiAnchor[],
  checks: readonly WikiAnchorCheckInput[],
  ref: string,
  at: string,
  /** A folder's checks say so (`check.source`), and their ref is its tree hash. */
  source: WikiRepoSnapshotSource = 'git',
): WikiAnchor[] {
  const from = source === 'folder' ? { source: 'folder' as const } : {};
  const next = anchors.map((anchor) => ({ ...anchor }) as WikiAnchor);
  for (const reported of checks) {
    const anchor = next[reported.index];
    if (!anchor || !anchorIdentityMatches(anchor, reported)) continue;
    let check: WikiAnchorCheck;
    if (anchor.type !== 'symbol') {
      check = { state: reported.state === 'verified' ? 'verified' : 'missing', ref, at, ...from };
    } else {
      // Kept only while the baseline is one a check adopted: an anchor that names its own is held to that.
      const adopted = anchor.regionSha256 ? null : (anchor.check?.baselineSha256 ?? null);
      const found = reported.state !== 'missing' ? reported.regionSha256 ?? null : null;
      if (found === null) {
        check = { state: 'missing', ref, at, ...(adopted ? { baselineSha256: adopted } : {}), ...from };
      } else {
        const baseline = anchor.regionSha256 ?? adopted ?? found;
        check = {
          state: found === baseline ? 'verified' : 'changed',
          ref,
          at,
          regionSha256: found,
          ...(anchor.regionSha256 ? {} : { baselineSha256: baseline }),
          ...from,
        };
      }
    }
    // Checked on a tree at last: no longer deferred (`anchorRules.deferred`).
    const { deferred: _deferred, ...held } = anchor as WikiAnchor & { deferred?: true };
    next[reported.index] = { ...held, check } as WikiAnchor;
  }
  return next;
}

/** A code anchor learned when no code could be read and not checked on any tree since (contract `anchorRules.deferred`). */
export function anchorDeferred(anchor: WikiAnchor): boolean {
  return GIT_TYPES.has(anchor.type) && (anchor as { deferred?: unknown }).deferred === true && anchor.check === undefined;
}

/** The challenge's words when the first check of an entry's deferred code anchors finds none of them (`anchorRules.deferred`). */
export const WIKI_DEFERRED_NONE_EXIST = 'None of its code anchors exist in this repository';

/**
 * Whether this check is the first of an entry whose code anchors were all deferred, and found every one of them
 * missing: the knowledge is another repository's, as the extraction would have said had it read the code. The owner
 * already accepted it, so it is challenged, never dropped.
 */
export function deferredAnchorsAllMissing(before: readonly WikiAnchor[], after: readonly WikiAnchor[]): boolean {
  const code = before.map((anchor, index) => ({ anchor, index })).filter(({ anchor }) => GIT_TYPES.has(anchor.type));
  return code.length > 0
    && code.every(({ anchor }) => anchorDeferred(anchor))
    && code.every(({ index }) => after[index]?.check?.state === 'missing');
}

/**
 * Whether a reported check is the check of the anchor it would be laid on: the type is the anchor's,
 * and every identity field the check carries equals the anchor's own — a path anchor's `path`, a
 * symbol's `path` and `symbol`, a commit's `sha`. A check that carries no identity at all (the
 * runner's own CLI reported none before P11) matches on the type alone; one that carries a wrong identity
 * matches nothing, and the server refuses the entry rather than write it on the wrong anchor
 * (contract `anchorRules.verify.identity`).
 */
export function anchorIdentityMatches(anchor: WikiAnchor | undefined, check: WikiAnchorCheckInput): boolean {
  if (!anchor || anchor.type !== check.type) return false;
  switch (anchor.type) {
    case 'path':
      return check.path === undefined || check.path === anchor.path;
    case 'symbol':
      return (check.path === undefined || check.path === anchor.path)
        && (check.symbol === undefined || check.symbol === anchor.symbol);
    case 'commit':
      return check.sha === undefined || check.sha === anchor.sha;
    default:
      return false;
  }
}

/**
 * The anchors Re-confirm leaves an entry with (contract `anchorRules.verify.answers.reconfirm`): the
 * entry as it stands on the ref it was last checked on. A symbol whose region changed is held to the
 * region that check found, written into the anchor as its own `regionSha256`; an anchor that check
 * found missing is dropped, because there is nothing left for it to hold to; every other anchor is
 * kept as it is, last check and all. `changed` says whether any of that was needed.
 */
export function rebaselinedAnchors(anchors: readonly WikiAnchor[]): { anchors: WikiAnchor[]; changed: boolean } {
  let changed = false;
  const kept: WikiAnchor[] = [];
  for (const anchor of anchors) {
    const check = anchor.check;
    if (check?.state === 'missing') {
      changed = true;
      continue;
    }
    if (anchor.type === 'symbol' && check?.state === 'changed' && check.regionSha256) {
      changed = true;
      kept.push({
        ...anchor,
        regionSha256: check.regionSha256,
        check: {
          state: 'verified', ref: check.ref, at: check.at, regionSha256: check.regionSha256,
          ...(check.source === 'folder' ? { source: 'folder' as const } : {}),
        },
      });
      continue;
    }
    kept.push(anchor);
  }
  return { anchors: kept, changed };
}

/**
 * A confirmed entry's anchors once a keep repairs the file reference the anchor check found gone (contract
 * `reviewModes.challenge.triage.repair`): each missing anchor pointed at the one file the evidence found its lines in
 * now, or else dropped, and — were none left — the file the keep quoted as it is now. Null when that leaves no anchor.
 */
export function repairedAnchors(anchors: readonly WikiAnchor[], found: { moved: Record<string, string[]>; quoted: string[] }): WikiAnchor[] | null {
  const kept: WikiAnchor[] = [];
  const same = (one: WikiAnchor, other: WikiAnchor) => JSON.stringify(anchorsWithoutChecks([one])) === JSON.stringify(anchorsWithoutChecks([other]));
  const add = (anchor: WikiAnchor) => { if (!kept.some((one) => same(one, anchor))) kept.push(anchor); };
  for (const anchor of anchors) {
    if (anchor.check?.state !== 'missing') add(anchor);
    else if (anchor.type === 'path' || anchor.type === 'symbol') {
      const to = found.moved[anchor.path] ?? [];
      if (to.length === 1) add(anchor.type === 'path' ? { type: 'path', path: to[0]! } : { type: 'symbol', path: to[0]!, symbol: anchor.symbol });
    }
  }
  if (kept.length === 0 && found.quoted.length > 0) kept.push({ type: 'path', path: found.quoted[0]! });
  return kept.length > 0 ? kept : null;
}

/** Anchors as a revision stores them and a proposer writes them: without the server's last check. */
export function anchorsWithoutChecks(anchors: unknown): WikiAnchorInput[] {
  return storedAnchors(anchors).map((anchor) => {
    const { check: _check, ...input } = anchor;
    return input as WikiAnchorInput;
  });
}

/**
 * Why a system challenge was filed, as Review shows it beside the entry: each anchor that no longer
 * holds, and the commit it was checked on.
 */
export function anchorChallengeReason(anchors: readonly WikiAnchor[], ref: string, source: WikiRepoSnapshotSource = 'git'): string {
  const broken = anchors
    .filter((anchor) => anchor.check?.state === 'changed' || anchor.check?.state === 'missing')
    .map((anchor) => `${describeAnchor(anchor)} ${anchor.check?.state === 'changed' ? 'has changed' : 'is missing'}`);
  const where = source === 'folder' ? `the repository's folder at tree ${ref}` : `the repository's default branch at ${ref}`;
  const text = `Anchor re-verification on ${where}: ${broken.join('; ')}. `
    + 'Quarantined from default search for machine entries (or shown with a warning if confirmed) until it is re-confirmed, amended or retired.';
  const chars = [...text];
  return chars.length <= WIKI_LIMITS.fieldTextMaxChars ? text : `${chars.slice(0, WIKI_LIMITS.fieldTextMaxChars - 1).join('')}…`;
}

function describeAnchor(anchor: WikiAnchor): string {
  switch (anchor.type) {
    case 'path':
      return `path ${anchor.path}`;
    case 'symbol':
      return `symbol ${anchor.symbol} in ${anchor.path}`;
    case 'commit':
      return `commit ${anchor.sha}`;
    default:
      return `${anchor.type} anchor`;
  }
}

// ── What a report may say (contract `anchorRules.verify.report`) ────────────────────────────────

/** One entry of a report, as the service records it. */
export interface AnchorReportEntry {
  entryId: string;
  revision: number;
  checks: WikiAnchorCheckInput[];
}

/**
 * The report as a whole: the ref every check was made on, and the entries, at most
 * `rules.reportEntriesMax` of them. Anything else is refused before an entry is read.
 */
export function anchorReportShape(body: unknown): { ref: string; entries: unknown[]; source: WikiRepoSnapshotSource } | { errors: WikiFieldError[] } {
  const value = (body ?? {}) as Record<string, unknown>;
  const errors: WikiFieldError[] = [];
  if (typeof value.ref !== 'string' || !COMMIT_SHA.test(value.ref)) {
    errors.push({ path: 'ref', message: 'is required: the 40-character sha the default branch named when the anchors were checked' });
  }
  if (value.source !== undefined && value.source !== 'git' && value.source !== 'folder') {
    errors.push({ path: 'source', message: 'is git or folder: what the anchors were checked on' });
  }
  if (!Array.isArray(value.entries) || value.entries.length === 0) {
    errors.push({ path: 'entries', message: 'must hold at least one entry' });
  } else if (value.entries.length > WIKI_ANCHOR_RULES.reportEntriesMax) {
    errors.push({ path: 'entries', message: `must hold at most ${WIKI_ANCHOR_RULES.reportEntriesMax}: report the rest in another` });
  }
  return errors.length > 0
    ? { errors }
    : { ref: value.ref as string, entries: value.entries as unknown[], source: value.source === 'folder' ? 'folder' : 'git' };
}

/** One entry of a report, checked for the shape the contract gives it; every failing field is named. */
export function anchorReportEntry(raw: unknown, index: number): AnchorReportEntry | { errors: WikiFieldError[] } {
  const at = (field: string): string => `entries[${index}]${field === '' ? '' : `.${field}`}`;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { errors: [{ path: at(''), message: 'must be an object' }] };
  const value = raw as Record<string, unknown>;
  const errors: WikiFieldError[] = [];
  let entryId = '';
  if (typeof value.entryId !== 'string') errors.push({ path: at('entryId'), message: 'is required' });
  else {
    try {
      entryId = toUuid(value.entryId);
    } catch {
      errors.push({ path: at('entryId'), message: 'names no entry: hand back the entryId the anchors list gave' });
    }
  }
  if (typeof value.revision !== 'number' || !Number.isInteger(value.revision) || value.revision < 1) {
    errors.push({ path: at('revision'), message: 'is required: the revision the anchors list gave with the entry' });
  }
  const checks: WikiAnchorCheckInput[] = [];
  if (!Array.isArray(value.checks) || value.checks.length === 0) {
    errors.push({ path: at('checks'), message: 'must hold at least one check' });
  } else if (value.checks.length > WIKI_LIMITS.listMaxItems) {
    errors.push({ path: at('checks'), message: `must hold at most ${WIKI_LIMITS.listMaxItems}: an entry has no more anchors than that` });
  } else {
    const seen = new Set<number>();
    value.checks.forEach((rawCheck, n) => {
      const where = (field: string): string => at(`checks[${n}]${field === '' ? '' : `.${field}`}`);
      if (rawCheck === null || typeof rawCheck !== 'object' || Array.isArray(rawCheck)) {
        errors.push({ path: where(''), message: 'must be an object' });
        return;
      }
      const check = rawCheck as Record<string, unknown>;
      const before = errors.length;
      if (typeof check.index !== 'number' || !Number.isInteger(check.index) || check.index < 0) {
        errors.push({ path: where('index'), message: 'is required: the anchor\'s place in the entry, as the list gave it' });
      } else if (seen.has(check.index)) {
        errors.push({ path: where('index'), message: 'names an anchor this entry already reported' });
      } else {
        seen.add(check.index);
      }
      const type = typeof check.type === 'string' && GIT_TYPES.has(check.type) ? (check.type as WikiGitAnchorType) : null;
      if (!type) errors.push({ path: where('type'), message: `must be one of ${WIKI_GIT_ANCHOR_TYPES.join(', ')}` });
      const states = type ? WIKI_ANCHOR_SPECS[type].states : [];
      if (typeof check.state !== 'string' || !(states as readonly string[]).includes(check.state)) {
        errors.push({ path: where('state'), message: `must be one of the states a ${type ?? 'git'} anchor has: ${states.join(', ')}` });
      }
      const found = type === 'symbol' && check.state !== 'missing';
      if (found && (typeof check.regionSha256 !== 'string' || !REGION_SHA.test(check.regionSha256))) {
        errors.push({ path: where('regionSha256'), message: 'is required of a symbol found: the sha256 of its region, in lowercase hex' });
      } else if (!found && check.regionSha256 !== undefined && check.regionSha256 !== null) {
        errors.push({ path: where('regionSha256'), message: 'is only for a symbol that was found' });
      }
      // The identity the check says it belongs to: only the fields its type names, each only when it
      // is the right shape. The server applies the check to the anchor this names and to no other
      // (`anchorIdentityMatches`); a report may leave the identity out, and is then held to the type
      // at the index alone.
      if (check.path !== undefined && typeof check.path !== 'string') {
        errors.push({ path: where('path'), message: 'must be a string: the path of the anchor this check says it checked' });
      }
      if (check.symbol !== undefined && typeof check.symbol !== 'string') {
        errors.push({ path: where('symbol'), message: 'must be a string: the symbol of the anchor this check says it checked' });
      }
      if (check.sha !== undefined && (typeof check.sha !== 'string' || !COMMIT_SHA.test(check.sha))) {
        errors.push({ path: where('sha'), message: 'must be the 40-character sha of the commit anchor this check says it checked' });
      }
      if (type === 'path' && (check.symbol !== undefined || check.sha !== undefined)) {
        errors.push({ path: where(''), message: 'a path check names a path and nothing else' });
      } else if (type === 'symbol' && check.sha !== undefined) {
        errors.push({ path: where('sha'), message: 'a symbol check names no sha' });
      } else if (type === 'commit' && (check.path !== undefined || check.symbol !== undefined)) {
        errors.push({ path: where(''), message: 'a commit check names a sha and nothing else' });
      }
      if (errors.length > before) return;
      checks.push({
        index: check.index as number,
        type: type!,
        state: check.state as WikiAnchorCheckInput['state'],
        ...(found ? { regionSha256: check.regionSha256 as string } : {}),
        ...(typeof check.path === 'string' ? { path: check.path } : {}),
        ...(typeof check.symbol === 'string' ? { symbol: check.symbol } : {}),
        ...(typeof check.sha === 'string' ? { sha: check.sha } : {}),
      });
    });
  }
  return errors.length > 0 ? { errors } : { entryId, revision: value.revision as number, checks };
}

// ── The list a maintenance run re-verifies (contract `anchorRules.verify.list`) ──────────────────

/**
 * One page of the space's active entries that carry a git anchor, in id order, each with its current revision
 * and the git anchors a check still owes — the list the server's own maintenance run re-verifies (contract
 * `maintenance.job.server`, P8). Only ACTIVE entries: they are what the push reads and what a challenge takes
 * out of it; a proposal waiting in Review is checked once it applies. There is no session and no runner on this
 * side — the checks travel as a `wiki_repo_op` the space's workspace routes — so it returns the entries alone,
 * with no checkout for the caller to name.
 *
 * Each entry carries only the anchors a check at `proof.sha` still owes (`anchorsDueAt`): an entry every anchor
 * of which still holds there — checked at exactly this commit, or verified on one since which nothing its answer
 * depends on has moved — comes back with none, and the run leaves it alone rather than re-check what only the
 * same answer can come of.
 */
export async function listWikiAnchorsForJob(
  reader: AnchorReader,
  input: { ownerId: string; spaceId: string; after: string | null; limit: number | null; proof: WikiAnchorProof },
): Promise<{ spaceId: string; entries: WikiAnchorList['entries']; next: string | null }> {
  const limit = Math.min(Math.max(input.limit ?? WIKI_ANCHOR_RULES.listEntriesDefault, 1), WIKI_ANCHOR_RULES.listEntriesMax);
  const page = await anchorPage(reader, input, limit, input.proof);
  return { spaceId: input.spaceId, entries: page.entries, next: page.next };
}

/**
 * The commits the space's anchors were last checked at, other than `sha`, from which a diff to `sha` could vouch
 * for a check (`anchorHoldsAt`) — a path's, or a symbol's held to the baseline its check adopted, that found it
 * verified — each with how many such anchors were checked there, the most first and then by sha.
 */
export async function anchorCheckRefs(
  reader: Pick<Prisma.TransactionClient, '$queryRaw'>,
  input: { ownerId: string; spaceId: string; sha: string },
): Promise<Array<{ ref: string; anchors: number }>> {
  const rows = await reader.$queryRaw<Array<{ ref: string; anchors: number }>>`
    SELECT a."value"->'check'->>'ref' AS "ref", count(*)::int AS "anchors"
      FROM "wiki_entry" e CROSS JOIN LATERAL jsonb_array_elements(e."anchors") AS a("value")
     WHERE e."owner_id" = ${input.ownerId}::uuid
       AND e."space_id" = ${input.spaceId}::uuid
       AND e."status" = 'active'
       AND a."value"->'check'->>'state' = 'verified'
       AND a."value"->'check'->>'ref' ~ '^[0-9a-f]{40}$'
       AND a."value"->'check'->>'ref' <> ${input.sha}
       AND (a."value"->>'type' = 'path'
            OR (a."value"->>'type' = 'symbol' AND a."value"->>'regionSha256' IS NULL AND a."value"->'check'->>'baselineSha256' IS NOT NULL))
     GROUP BY 1
     ORDER BY 2 DESC, 1 ASC`;
  return rows.map((row) => ({ ref: row.ref, anchors: Number(row.anchors) }));
}

/** The page's rows as entries, each with the anchors a check at `proof.sha` still owes. */
async function anchorPage(
  reader: AnchorReader,
  input: { ownerId: string; spaceId: string; after: string | null },
  limit: number,
  proof: WikiAnchorProof,
): Promise<Pick<WikiAnchorList, 'entries' | 'next'>> {
  const rows = await reader.$queryRaw<Array<{ id: string; currentRevision: number; anchors: unknown }>>`
    SELECT e."id" AS "id", e."current_revision" AS "currentRevision", e."anchors" AS "anchors"
      FROM "wiki_entry" e
     WHERE e."owner_id" = ${input.ownerId}::uuid
       AND e."space_id" = ${input.spaceId}::uuid
       AND e."status" = 'active'
       AND (${input.after}::uuid IS NULL OR e."id" > ${input.after}::uuid)
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(e."anchors") AS a("value")
                    WHERE a."value"->>'type' IN (${Prisma.join([...WIKI_GIT_ANCHOR_TYPES])}))
     ORDER BY e."id" ASC
     LIMIT ${limit + 1}::int`;
  const page = rows.slice(0, limit);
  return {
    entries: page.map((row) => {
      const anchors = storedAnchors(row.anchors);
      return {
        entryId: row.id,
        revision: Number(row.currentRevision),
        anchors: anchorsDueAt(anchors, proof),
      };
    }),
    next: rows.length > limit ? page[page.length - 1].id : null,
  };
}
