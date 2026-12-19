import { WIKI_CHALLENGE_TRIAGE, WIKI_REPO_GREP, type WikiAnchor } from '@orbit/shared';
import { wikiPlanIsSource } from './wiki-plan-repo';

/**
 * What a challenge's research is shown of the repository (contract `reviewModes.challenge.triage.evidence`), from the
 * operations a runner already answers: whole files at a commit, and the names a diff between two commits gives. No
 * model is asked here, and everything is cut to `evidenceMaxChars`.
 */

/** A change a diff names, as the runner answers it. */
export interface RepoChange { path: string; from: string | null; status: string }

/** What a content search asks (contract `repoOps.kindRuns.grep`): a text, fixed or an extended regular expression, under a path. */
export interface RepoGrepQuery { pattern: string; regex?: boolean; path?: string }

/**
 * A content search's answer, as the runner gives it (contract `repoOps.grep`): the lines that hold the text, within its caps,
 * how many files and lines it found as far as it went, and whether it went through every file. `sha` is what was read: the
 * snapshot's commit, or on a folder the tree it is now, which may have moved past the snapshot.
 */
export interface RepoGrepAnswer {
  sha: string;
  hits: ReadonlyArray<{ path: string; line: number; text: string }>;
  files: number;
  matches: number;
  complete: boolean;
  /** Why the pattern could not be searched for: it is no regular expression the runner reads. */
  invalid?: string;
}

/** The repository at the snapshot, as the run — or the read-only replay — reads it. */
export interface ChallengeSnapshot {
  sha: string;
  source: 'git' | 'folder';
  /** The commits the snapshot reaches, newest first, as `git rev-list` lists them. */
  commits: readonly string[];
  /** Every file of the snapshot; a folder's with the hash of its content. */
  paths: ReadonlyMap<string, string | null>;
  /** What each source file and each test file declares, from the snapshot's index (its symbols and its testSymbols). */
  symbols: Readonly<Record<string, readonly string[] | null>>;
  /** The names changed from one commit to another (to the snapshot's own when none is given). */
  diff(from: string, to?: string): Promise<RepoChange[]>;
  /** The whole text of files at a commit (the snapshot's own when none is given); null for one not there or not readable. */
  files(paths: string[], sha?: string): Promise<Record<string, string | null>>;
  /**
   * The lines of the files at the snapshot that hold a text (the runner's `grep`), or null when the search could not be made.
   * Absent where the runner cannot search what files say (it does not declare wiki-repo-op-grep/v1): research then has no
   * content search, and says so.
   */
  grep?(query: RepoGrepQuery): Promise<RepoGrepAnswer | null>;
}

/**
 * A snapshot from the index a space keeps of it, and how this reader diffs, reads and searches files. What test files declare
 * (`testSymbols`, index version 2) is searched by name beside what source files do: production (method 7, 2026-12-17) retired
 * an entry because no search found TestEverySessionLoopThatCannotSteerRefusesOne, which a _test.go declares.
 */
export function challengeSnapshotOf(
  sha: string, source: 'git' | 'folder',
  index: {
    files?: ReadonlyArray<{ path: string; hash?: string }> | null; commits?: readonly string[] | null;
    symbols?: ChallengeSnapshot['symbols'] | null; testSymbols?: ChallengeSnapshot['symbols'] | null;
  },
  read: Pick<ChallengeSnapshot, 'diff' | 'files' | 'grep'>,
): ChallengeSnapshot {
  return { sha, source, commits: index.commits ?? [], paths: new Map((index.files ?? []).map((file) => [file.path, file.hash ?? null])),
    symbols: { ...(index.testSymbols ?? {}), ...(index.symbols ?? {}) }, ...read };
}

/** How a text the model was shown stands: there now, there before its file went, or taken out or put in by a change. */
export type ShownKind = 'current' | 'before' | 'removed' | 'added';
export interface ShownText { path: string; kind: ShownKind; text: string; commit?: string }

/** A path that is gone: where it was last, the commit that took it out, and the files that hold its content now. */
export interface MissingPath { path: string; lastSeenAt: string | null; removedBy: string | null; movedTo: string[]; stillDeclared: Record<string, string[]> }

export interface ChallengeEvidence {
  base: string | undefined;
  diff: RepoChange[];
  /** The current files shown, whole or as excerpts; null for one that is not there. */
  files: Record<string, string | null>;
  missing: Array<MissingPath & { before?: string }>;
  /** What the commits the reason names changed, and those that took an anchored path out (`removed`). */
  commits: Array<{ sha: string; removed?: string[]; files: string[]; changes: Record<string, string> }>;
  /** The commits the reason names that the snapshot does not hold. */
  unknownCommits: string[];
  shown: ShownText[];
}

const BUDGET = { file: 6_000, files: 19_000, before: 3_000, changes: 8_000 } as const;
const FILES_MAX = 8;
/** How far back, in commits, a missing path is looked for. */
const HISTORY_STEPS = [128, 512, 1_500, 3_000, 6_000, 9_000, 12_000, 16_000, 20_000, 26_000, 32_000] as const;
/** The diffs a run spends looking for missing paths, and the commits it looks at for the ones that took them out; every challenge shares them. */
const HISTORY_DIFFS_MAX = 16;
const HISTORY_LOOKS_MAX = 400;
/** A merge that changed more files than this says too little about any one of them. */
const MERGE_FILES_MAX = 700;
/** The commits listed after a named one its own change is read against: its parent is nearly always among them. */
const PARENT_CANDIDATES = 8;

const PATH_TOKEN = /[\w@.+-]+(?:\/[\w@.+-]+)*\.(?:[cm]?[jt]sx?|json|go|swift|kts?|java|scala|py|rb|rs|sql|prisma|sh|css|html?|md|ya?ml|toml|xml|plist|conf|gradle|txt|service|[ch](?:pp)?)(?![\w/])/gu;
/** A commit's name has a letter and a digit in it: a date or a word does not. */
const COMMIT_TOKEN = /(?<![\w/.-])(?=[0-9a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}(?![\w/-])/gu;
const MIGRATION_TOKEN = /\bmigrations?\s+(\d{3,})/giu;
const STOP_WORDS = new Set(('about after again also because been before being cannot could does each every from have into must never '
  + 'only other over same should such than that their them then there these they this those through under until were what when '
  + 'where which while will with without would').split(' '));

/** What a text names: `strong` is code (an identifier, a class, a flag), `plain` its other words. */
export interface Terms { strong: string[]; plain: string[] }

export function termsOf(text: string): Terms {
  const strong = new Set<string>();
  const plain = new Set<string>();
  const prose = text.replace(PATH_TOKEN, (path) => {
    const base = path.split('/').pop()!.replace(/\..*$/u, '');
    if (base.length >= 5) strong.add(base);
    return ' ';
  });
  for (const [token] of prose.matchAll(/[A-Za-z_$][\w$]*(?:[.-][A-Za-z_$][\w$]*)*/gu)) {
    if (/[.-]/u.test(token) && token.length >= 6) strong.add(token);
    for (const part of token.split(/[.-]/u)) {
      if (part.length >= 4 && (/[a-z0-9][A-Z]/u.test(part) || /[A-Za-z\d]_[A-Za-z\d]/u.test(part))) strong.add(part);
      else if (part.length >= 4 && !STOP_WORDS.has(part.toLowerCase())) plain.add(part.toLowerCase());
    }
  }
  // Chinese is written without spaces: two characters at a time are its words here.
  for (const [run] of prose.matchAll(/\p{Script=Han}{2,}/gu)) for (let i = 0; i + 2 <= run.length; i += 1) plain.add(run.slice(i, i + 2));
  return { strong: [...strong], plain: [...plain] };
}

/** The terms of `terms` a text mentions. */
export function mentioned(text: string, terms: Terms): Terms {
  const lower = text.toLowerCase();
  return { strong: terms.strong.filter((term) => text.includes(term)), plain: terms.plain.filter((term) => lower.includes(term)) };
}

/** How the reason of a sweep's question starts: the server's own words, as a system challenge's are. */
export const STALENESS_REASON = 'Files the entry is anchored to changed since it was last checked: ';

/** How the reason of a spot check's question starts (contract `reviewModes.spotChecks.settled`): the server's own words too. */
export const SPOT_CHECK_REASON = 'Spot check of what the review mode applied on its verification: ';

/** The commits and paths a challenge's reason names. A system challenge's reason is the server's own words about anchors. */
export function reasonNames(reason: string): { system: boolean; missingAt: string | null; commits: string[]; paths: string[]; migrations: string[] } {
  const system = ['Anchor re-verification on ', 'None of its code anchors ', STALENESS_REASON, SPOT_CHECK_REASON].some((words) => reason.startsWith(words));
  return {
    system,
    // The commit a system challenge found its anchors missing at: what is gone went before it.
    missingAt: system ? /^Anchor re-verification on .{0,60} at ([0-9a-f]{40}):/u.exec(reason)?.[1] ?? null : null,
    commits: system ? [] : [...new Set([...reason.matchAll(COMMIT_TOKEN)].map((match) => match[0]))].slice(0, 3),
    paths: system ? [] : [...new Set([...reason.matchAll(PATH_TOKEN)].map((match) => match[0]))],
    migrations: system ? [] : [...new Set([...reason.matchAll(MIGRATION_TOKEN)].map((match) => match[1]!))],
  };
}

/**
 * The parts of a text that say most about `terms`, as whole lines under `@@ line N`, within `budget` characters; the whole
 * text when it fits, its head when nothing in it mentions them.
 */
export function excerpt(text: string, terms: Terms, budget: number, marked: ReadonlySet<string> = new Set()): string {
  if (text.length <= budget) return text;
  const lines = text.split('\n').map((line) => (line.length > 400 ? `${line.slice(0, 400)}…` : line));
  const lowered = lines.map((line) => line.toLowerCase());
  const score = lines.map((line) => (marked.has(line.trim()) ? 3 : 0));
  const weigh = (hits: number[], weight: number) => {
    for (const at of hits) score[at]! += weight / Math.sqrt(hits.length);
  };
  for (const term of terms.strong) weigh(lines.flatMap((line, at) => (line.includes(term) ? [at] : [])), 6);
  for (const term of terms.plain) weigh(lowered.flatMap((line, at) => (line.includes(term) ? [at] : [])), 1);
  const order = score.map((_, at) => at).filter((at) => score[at]! > 0).sort((a, b) => score[b]! - score[a]! || a - b);
  const taken = new Set<number>();
  let used = 0;
  for (const at of order.length > 0 ? order : [0]) {
    if (taken.has(at)) continue;
    const window: number[] = [];
    for (let i = Math.max(0, at - 6); i < Math.min(lines.length, at + 11); i += 1) if (!taken.has(i)) window.push(i);
    const size = window.reduce((sum, i) => sum + lines[i]!.length + 1, 16);
    if (used + size > budget) {
      if (used > 0) break;
      for (let i = at; i < lines.length && used + lines[i]!.length + 17 <= budget; i += 1) { taken.add(i); used += lines[i]!.length + 1; }
      break;
    }
    for (const i of window) taken.add(i);
    used += size;
  }
  const out: string[] = [];
  [...taken].sort((a, b) => a - b).forEach((line, i, all) => {
    if (i === 0 || all[i - 1] !== line - 1) out.push(`@@ line ${line + 1}`);
    out.push(lines[line]!);
  });
  return out.join('\n');
}

/**
 * What a change took out of a file and put in: the lines one side has more of than the other, in runs, the ones that say
 * most about `terms` first until `budget` is spent. `shown` is the same lines without their marks.
 */
export function changedLines(before: string, after: string, terms: Terms, budget: number): { text: string; removed: string; added: string; score: number } {
  const runs = (from: string, to: string, mark: '-' | '+') => {
    const left = new Map<string, number>();
    for (const line of to.split('\n')) left.set(line, (left.get(line) ?? 0) + 1);
    const found: Array<{ mark: '-' | '+'; line: number; lines: string[] }> = [];
    from.split('\n').forEach((line, at) => {
      const spare = left.get(line) ?? 0;
      if (spare > 0) { left.set(line, spare - 1); return; }
      if (line.trim() === '') return;
      const last = found.at(-1);
      if (last && at - (last.line + last.lines.length) <= 1 && last.lines.length < 40) last.lines.push(line.slice(0, 400));
      else found.push({ mark, line: at + 1, lines: [line.slice(0, 400)] });
    });
    return found;
  };
  const all = [...runs(before, after, '-'), ...runs(after, before, '+')].map((run) => {
    const hits = mentioned(run.lines.join('\n'), terms);
    return { ...run, score: hits.strong.length * 6 + hits.plain.length };
  }).sort((a, b) => b.score - a.score || a.line - b.line);
  const picked: typeof all = [];
  let used = 0;
  for (const run of all) {
    const size = run.lines.reduce((sum, line) => sum + line.length + 2, 24);
    if (used + size > budget) continue;
    picked.push(run);
    used += size;
  }
  picked.sort((a, b) => a.line - b.line || (a.mark === '-' ? -1 : 1));
  const side = (mark: '-' | '+') => picked.filter((run) => run.mark === mark).map((run) => run.lines.join('\n')).join('\n…\n');
  return {
    text: picked.map((run) => `@@ ${run.mark === '-' ? 'removed' : 'added'} at line ${run.line}\n${run.lines.map((line) => `${run.mark} ${line}`).join('\n')}`).join('\n'),
    removed: side('-'),
    added: side('+'),
    score: picked.reduce((sum, run) => sum + run.score, 0),
  };
}

/** What a file declares at its outermost level, in the languages the index reads. */
const DECLARATION = /^(?:export\s+|default\s+|public\s+|private\s+|internal\s+|final\s+|abstract\s+|async\s+|data\s+|sealed\s+|@\w+\s+)*(?:function\*?|const|let|class|interface|type|enum|struct|func|protocol|extension|fun|object|val|var|def|trait)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]{3,})/gmu;

/** The lines of a file that are its own: long enough that another file holding them holds its content. */
function ownLines(text: string): Set<string> {
  return new Set(text.split('\n').map((line) => line.trim())
    .filter((line) => line.length >= 24 && /[A-Za-z]{3}/u.test(line) && !/^(?:import|package|using|from)\b|^\} from /u.test(line)));
}

const spelling = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/gu, '');

/** The snapshot with what looking things up in it needs, made once a run. */
export class ChallengeRepo {
  readonly order = new Map<string, number>();
  private readonly byName = new Map<string, string[]>();
  private readonly declared = new Map<string, string[]>();
  /** The same names and the files' own, without their case and punctuation: `session-x-v1` finds SESSION_X_V1 and session-x.ts. */
  private readonly spelled = new Map<string, string[]>();
  private readonly history = new Map<string, Promise<Map<string, RepoChange>>>();
  private readonly removals = new Map<string, Removal | null>();
  private looks = 0;

  constructor(readonly snapshot: ChallengeSnapshot, private readonly clean: (text: string) => string = (text) => text) {
    snapshot.commits.forEach((sha, at) => this.order.set(sha.toLowerCase(), at));
    const add = (map: Map<string, string[]>, key: string, path: string) => {
      const held = map.get(key);
      if (!held) map.set(key, [path]);
      else if (!held.includes(path)) held.push(path);
    };
    for (const path of snapshot.paths.keys()) add(this.byName, path.split('/').pop()!, path);
    for (const [path, names] of Object.entries(snapshot.symbols)) {
      for (const declared of names ?? []) {
        const name = declared.replace(/\(.*$/u, '');
        add(this.declared, name, path);
        const last = name.split('.').pop()!;
        if (last !== name) add(this.declared, last, path);
        add(this.spelled, spelling(last), path);
      }
    }
    for (const [file, paths] of this.byName) for (const path of paths) add(this.spelled, spelling(file.replace(/\..*$/u, '')), path);
  }

  holds(commit: string | null | undefined): commit is string {
    return typeof commit === 'string' && this.order.has(commit.toLowerCase());
  }

  /** The one commit of the snapshot a prefix names, or null. */
  commit(prefix: string): string | null {
    const found = this.snapshot.commits.filter((sha) => sha.toLowerCase().startsWith(prefix));
    return found.length === 1 ? found[0]! : null;
  }

  declaredIn(name: string): readonly string[] {
    return this.declared.get(name) ?? [];
  }

  /** The files most likely to say what a name is: those that declare it, else those that declare or are named for it spelled otherwise. */
  about(name: string): string[] {
    const sourceFirst = (paths: readonly string[]) => paths.filter((path) => !isRecord(path)).sort((a, b) => Number(wikiPlanIsSource(b)) - Number(wikiPlanIsSource(a)));
    const exact = this.declaredIn(name.split('.').pop()!);
    if (exact.length > 0) return exact.length <= 4 ? sourceFirst(exact).slice(0, 2) : [];
    const spelt = spelling(name);
    if (spelt.length < 10) return [];
    const found = new Set(this.spelled.get(spelt) ?? []);
    if (found.size === 0) for (const [key, paths] of this.spelled) if (key.includes(spelt) || (key.length >= 14 && spelt.includes(key))) for (const path of paths) found.add(path);
    return found.size <= 12 ? sourceFirst([...found]).slice(0, 3) : [];
  }

  /** Whether the snapshot's tree or index still knows something by this name. */
  knows(name: string): boolean {
    return this.declared.has(name) || [...this.byName.keys()].some((file) => file.startsWith(`${name}.`));
  }

  isDirectory(path: string): boolean {
    const under = `${path.replace(/\/+$/u, '')}/`;
    for (const file of this.snapshot.paths.keys()) if (file.startsWith(under)) return true;
    return false;
  }

  /** The files a path written in prose means: the one it spells, else the few it ends. */
  resolve(path: string): string[] {
    const clean = path.replace(/^\.?\//u, '');
    if (this.snapshot.paths.has(clean)) return [clean];
    const named = (this.byName.get(clean.split('/').pop()!) ?? []).filter((file) => file === clean || file.endsWith(`/${clean}`));
    return named.length <= 2 ? named : [];
  }

  async files(paths: readonly string[], sha?: string): Promise<Record<string, string | null>> {
    if (paths.length === 0) return {};
    const read = await this.snapshot.files([...paths], sha);
    return Object.fromEntries(Object.entries(read).map(([path, text]) => [path, text === null ? null : this.clean(text)]));
  }

  /** What happened to the paths a commit had that the snapshot does not: its deletions, and its renames by the old path. */
  private gone(base: string): Promise<Map<string, RepoChange>> | null {
    const held = this.history.get(base);
    if (held) return held;
    if (this.history.size >= HISTORY_DIFFS_MAX) return null;
    const names = this.snapshot.diff(base).then((changes) => {
      const gone = new Map<string, RepoChange>();
      for (const change of changes) {
        if (change.status.startsWith('D')) gone.set(change.path, change);
        else if (change.status.startsWith('R') && change.from) gone.set(change.from, change);
      }
      return gone;
    });
    this.history.set(base, names);
    return names;
  }

  /** The newest of the commits looked at that still had a missing path, and what the history since then says became of it. */
  private async lastSeen(path: string, hint: string | undefined, missingAt: string | null): Promise<{ base: string; was: string; change: RepoChange; near: number; far: number } | null> {
    const { commits, source } = this.snapshot;
    if (source !== 'git') return null;
    const under = `${path.replace(/\/+$/u, '')}/`;
    const at = async (index: number) => {
      const names = await this.gone(commits[index]!);
      if (!names) return null;
      const exact = names.get(path);
      if (exact) return { base: commits[index]!, was: path, change: exact };
      for (const [was, change] of names) if (was.startsWith(under)) return { base: commits[index]!, was, change };
      return null;
    };
    const since = missingAt === null ? 0 : this.order.get(missingAt) ?? 0;
    let near = since;
    let far = 0;
    const hinted = hint === undefined ? undefined : this.order.get(hint.toLowerCase());
    for (const step of [...HISTORY_STEPS, ...(hinted ? [hinted] : [])]) {
      far = Math.min(step, commits.length - 1);
      if (far <= 0) return null;
      if (far <= since) continue;
      const found = await at(far);
      if (found) return { ...found, near: Math.min(near, far - 1), far };
      near = far;
      if (far === commits.length - 1 && !hinted) return null;
    }
    return null;
  }

  /** The commit that took a path out, between one that has it (`far`) and a newer one that does not; null when none is found. */
  private async removal(path: string, near: number, far: number): Promise<Removal | null> {
    const held = this.removals.get(path);
    if (held !== undefined) return held;
    for (const one of this.removals.values()) if (one?.files.some((file) => (file.from ?? file.path) === path && /^[DR]/u.test(file.status))) return one;
    const { commits } = this.snapshot;
    let [gone, there] = [near, far];
    while (there - gone > 1) {
      if (this.looks >= HISTORY_LOOKS_MAX) return null;
      this.looks += 1;
      const middle = Math.floor((gone + there) / 2);
      if ((await this.files([path], commits[middle]!))[path]) there = middle; else gone = middle;
    }
    const took = (files: readonly RepoChange[]) => files.some((file) => (file.from ?? file.path) === path && /^[DR]/u.test(file.status));
    const sha = commits[gone]!;
    const own = await this.changeOf(sha);
    let found: Removal | null = own && took(own.files) ? { sha, ...own } : null;
    if (!found) {
      // A merge brought it in from a branch that some of the commits listed next are on: what it changed against one that still had the path.
      for (const base of commits.slice(gone + 1, gone + 1 + PARENT_CANDIDATES)) {
        const files = await this.snapshot.diff(base, sha);
        if (took(files) && files.length <= MERGE_FILES_MAX && (!found || files.length < found.files.length)) found = { sha, base, files };
      }
    }
    this.removals.set(path, found);
    return found;
  }

  /** Where a missing path's content is now: the file git says it was renamed to, and those that hold its own lines. */
  async moved(path: string, hint: string | undefined, missingAt: string | null = null): Promise<MissingPath & { old: string | null; lines: ReadonlySet<string>; removal: Removal | null }> {
    const seen = await this.lastSeen(path, hint, missingAt);
    if (!seen) return { path, lastSeenAt: null, removedBy: null, movedTo: [], stillDeclared: {}, old: null, lines: new Set(), removal: null };
    const removal = await this.removal(seen.was, seen.near, seen.far);
    const lastSeenAt = removal?.base ?? seen.base;
    const old = (await this.files([seen.was], lastSeenAt))[seen.was] ?? '';
    const names = [...new Set([...old.matchAll(DECLARATION)].map((match) => match[1]!))];
    const stillDeclared: Record<string, string[]> = {};
    const weight = new Map<string, number>();
    const add = (file: string, by: number) => {
      if (this.snapshot.paths.has(file) && !isRecord(file)) weight.set(file, (weight.get(file) ?? 0) + by);
    };
    for (const name of names) {
      const files = this.declaredIn(name).filter((file) => !isRecord(file));
      if (files.length === 0 || files.length > 4) continue;
      stillDeclared[name] = files.slice(0, 3);
      for (const file of files) add(file, 3 / files.length);
    }
    const renamed = seen.change.status.startsWith('R') ? seen.change.path : null;
    if (renamed) add(renamed, 100);
    // What the commit that took it out put in or changed beside it.
    for (const change of removal && removal.files.length <= 150 ? removal.files : []) {
      if (!change.status.startsWith('D') && change.path.endsWith(seen.was.slice(seen.was.lastIndexOf('.')))) add(change.path, change.status.startsWith('M') ? 1 : 2);
    }
    // A file put in since, beside it or named after it, may hold what it held.
    const ext = seen.was.slice(seen.was.lastIndexOf('.'));
    const directory = seen.was.slice(0, seen.was.lastIndexOf('/') + 1);
    const stem = seen.was.split('/').pop()!.replace(/\..*$/u, '').replace(/(?:Page|View|Card|Sheet|Window|Test|Tests|Screen)+$/u, '');
    for (const change of await this.snapshot.diff(seen.base)) {
      if (!/^[AR]/u.test(change.status) || !change.path.endsWith(ext)) continue;
      const name = change.path.split('/').pop()!;
      if (stem.length >= 5 && name.includes(stem)) add(change.path, 1.5);
      else if (directory !== '' && change.path.startsWith(directory)) add(change.path, 0.2);
    }
    const candidates = [...weight].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, FILES_MAX).map(([file]) => file);
    const own = ownLines(old);
    const now = await this.files(candidates);
    const movedTo = candidates.map((file) => {
      const held = new Set((now[file] ?? '').split('\n').map((line) => line.trim()));
      return { file, shared: [...own].filter((line) => held.has(line)).length };
    }).filter(({ file, shared }) => file === renamed || shared >= Math.min(3, Math.max(1, own.size)))
      .sort((a, b) => Number(b.file === renamed) - Number(a.file === renamed) || b.shared - a.shared)
      .slice(0, 3).map(({ file }) => file);
    return {
      path, lastSeenAt, removedBy: removal?.sha ?? null, movedTo, stillDeclared: Object.fromEntries(Object.entries(stillDeclared).slice(0, 12)), old, lines: own, removal,
    };
  }

  /**
   * The commit a named one is read against and the files it changed itself. The snapshot lists commits without their
   * parents, so it is compared with the ones listed next: a file every one of them has otherwise is its own change.
   */
  async changeOf(sha: string): Promise<{ base: string; files: RepoChange[] } | null> {
    const at = this.order.get(sha.toLowerCase());
    if (at === undefined) return null;
    let best: { base: string; files: RepoChange[] } | null = null;
    let own: string[] | undefined;
    for (const base of this.snapshot.commits.slice(at + 1, at + 1 + PARENT_CANDIDATES)) {
      const files = await this.snapshot.diff(base, sha);
      const names = new Set(files.map((file) => file.path));
      own = (own ?? [...names]).filter((path) => names.has(path));
      if (!best || files.length < best.files.length) best = { base, files };
    }
    return best && { base: best.base, files: best.files.filter((file) => own!.includes(file.path)) };
  }
}

/** The commit that took a path out, and what it changed itself against the one it is read against, which still had the path. */
interface Removal { sha: string; base: string; files: RepoChange[] }

/** What a design or a check left behind: a copy of the code as it was, never the code. */
const isRecord = (path: string) => /^docs\/(?:mocks|evidence)\//u.test(path);

/** A path kept out of the change of a commit unless nothing else explains it: what a reader learns least from. */
const isSide = (path: string) => !wikiPlanIsSource(path) || /(?:^|\/)docs\/|(?:test|spec)\.|Tests?\.|\/tests?\//u.test(path);

/**
 * The evidence for one entry. `paths` are its anchors', `modified` the ones a sweep found changed since `base`. The files
 * come in the order they are likely to decide: the entry's own, where a missing one went, what the reason names, and what
 * the entry names.
 */
export async function gatherEvidence(repo: ChallengeRepo, about: {
  entryText: string; reason: string; anchors: readonly WikiAnchor[]; base: string | undefined; modified?: readonly string[];
}): Promise<ChallengeEvidence> {
  const { snapshot } = repo;
  const anchored: string[] = [...new Set<string>(about.anchors.flatMap((anchor) => ('path' in anchor ? [anchor.path] : [])))];
  const names = reasonNames(about.reason);
  const entryTerms = termsOf(about.entryText);
  const reasonTerms = names.system ? { strong: [], plain: [] } : termsOf(about.reason);
  const terms: Terms = {
    strong: [...new Set([...entryTerms.strong, ...reasonTerms.strong])], plain: [...new Set([...entryTerms.plain, ...reasonTerms.plain])],
  };
  const base = snapshot.source === 'git' ? about.base : undefined;
  const watched: string[] = [...new Set([...anchored, ...(about.modified ?? [])])];
  const diff = base ? (await snapshot.diff(base)).filter((change) => watched.includes(change.path) || (change.from !== null && watched.includes(change.from))) : [];
  const shown: ShownText[] = [];

  // What is gone, and where it went.
  const missing: ChallengeEvidence['missing'] = [];
  const directories = anchored.filter((path) => !snapshot.paths.has(path) && repo.isDirectory(path));
  const gone = anchored.filter((path) => !snapshot.paths.has(path) && !directories.includes(path));
  const marked = new Set<string>();
  const movedTo: string[] = diff.filter((change) => change.from !== null).map((change) => change.path);
  const removals = new Map<string, { removal: Removal; paths: string[] }>();
  for (const path of gone.slice(0, 3)) {
    const { old, lines, removal, ...where } = await repo.moved(path, base, names.missingAt);
    if (removal) removals.set(removal.sha, { removal, paths: [...(removals.get(removal.sha)?.paths ?? []), path] });
    const before = old && missing.filter((row) => row.before !== undefined).length < 2 ? excerpt(old, terms, BUDGET.before) : undefined;
    if (before) {
      shown.push({ path, kind: 'before', text: before });
      for (const line of before.split('\n')) if (lines.has(line.trim())) marked.add(line.trim());
    }
    movedTo.push(...where.movedTo);
    missing.push({ ...where, ...(before ? { before } : {}) });
  }

  // The commits the reason names, and those that took an anchored path out: what each changed, the files that say most
  // about the entry first.
  const commits: ChallengeEvidence['commits'] = [];
  const unknownCommits: string[] = [];
  const committed: string[] = [];
  const changeView = (from: string, to: string, files: readonly RepoChange[], budget: number, commit?: string) =>
    changesOf(repo, from, to, files, terms, budget, shown, commit);
  const viewOf = async (sha: string, change: { base: string; files: RepoChange[] }, share: number, removed?: string[]) => {
    // What a removed file said is shown as that (`before`), not once more as lines taken out.
    const ranked = rankedChanges(change.files, terms, anchored);
    const changes = await changeView(change.base, sha, ranked.filter((file) => !removed?.includes(file.path)).slice(0, 16), share, sha);
    commits.push({ sha, ...(removed ? { removed } : {}), files: ranked.map((file) => `${file.status} ${file.path}`).slice(0, 40), changes });
    committed.push(...Object.keys(changes));
  };
  const taken = [...removals.values()].slice(0, 2);
  const share = Math.floor(BUDGET.changes / Math.max(1, names.commits.length + taken.length));
  for (const prefix of names.commits) {
    const sha = snapshot.source === 'git' ? repo.commit(prefix) : null;
    const change = sha === null ? null : await repo.changeOf(sha);
    if (sha === null || change === null) unknownCommits.push(prefix);
    else await viewOf(sha, change, share);
  }
  for (const { removal, paths } of taken) if (!commits.some((one) => one.sha === removal.sha)) await viewOf(removal.sha, removal, share, paths);
  // A sweep's question is what the change since the last check did to the entry's files.
  if (about.modified && base) {
    const files = diff.filter((change) => about.modified!.includes(change.path) || (change.from !== null && about.modified!.includes(change.from)));
    const changes = await changeView(base, snapshot.sha, files.slice(0, 8), BUDGET.changes);
    commits.push({ sha: `${base}..${snapshot.sha}`, files: files.map((file) => `${file.status} ${file.path}`), changes });
  }

  const migrations = names.migrations.flatMap((number) => [...snapshot.paths.keys()]
    .filter((path) => path.endsWith('.sql') && new RegExp(`(?:^|/)0*${number}[_-]`, 'u').test(path)).slice(0, 2));
  const prose = [...about.entryText.matchAll(PATH_TOKEN)].map((match) => match[0]);
  const declaring = (from: Terms) => from.strong.flatMap((name) => repo.about(name));
  const wanted = [...new Set([
    ...(about.modified ?? []), ...anchored.filter((path) => snapshot.paths.has(path)), ...movedTo, ...names.paths.flatMap((path) => repo.resolve(path)),
    ...migrations, ...committed.slice(0, 3), ...declaring(reasonTerms), ...prose.flatMap((path) => repo.resolve(path)), ...declaring(entryTerms),
  ])].filter((path) => snapshot.paths.has(path)).slice(0, FILES_MAX);
  const texts = await repo.files(wanted);
  const files: ChallengeEvidence['files'] = Object.fromEntries(gone.map((path) => [path, null]));
  for (const path of directories) {
    const under = `${path.replace(/\/+$/u, '')}/`;
    files[path] = `(a directory) ${[...snapshot.paths.keys()].filter((file) => file.startsWith(under)).slice(0, 30).join(', ')}`;
  }
  let left: number = BUDGET.files;
  wanted.forEach((path, at) => {
    const text = texts[path];
    if (!text) { files[path] = null; return; }
    const view = excerpt(text, terms, Math.min(BUDGET.file, Math.max(1_200, Math.floor(left / Math.min(4, wanted.length - at)))), marked);
    if (view.length > left) return;
    left -= view.length;
    files[path] = view;
    shown.push({ path, kind: 'current', text: view });
  });
  return { base, diff, files, missing, commits, unknownCommits, shown };
}

/**
 * The evidence as the prompt holds it. Escaping can take it past `evidenceMaxChars`: what is least likely to decide then
 * goes, from `shown` too, so that nothing can be quoted which the model was not shown.
 */
export function evidenceMaterial(evidence: ChallengeEvidence): Pick<ChallengeEvidence, 'base' | 'diff' | 'files' | 'missing' | 'commits'> & { unknownCommits?: string[] } {
  const { base, files, missing, commits, unknownCommits } = evidence;
  const material = { base, diff: evidence.diff.slice(0, 20), files, missing, commits, ...(unknownCommits.length > 0 ? { unknownCommits } : {}) };
  const drop = (path: string, kinds: readonly ShownKind[]) => {
    evidence.shown = evidence.shown.filter((one) => one.path !== path || !kinds.includes(one.kind));
  };
  while (JSON.stringify(material).length > WIKI_CHALLENGE_TRIAGE.evidenceMaxChars) {
    const file = Object.keys(files).filter((path) => files[path] !== null).at(-1);
    const commit = commits.filter((one) => Object.keys(one.changes).length > 0).at(-1);
    const before = missing.filter((one) => one.before !== undefined).at(-1);
    if (file !== undefined && (Object.values(files).filter((text) => text !== null).length > 1 || (!commit && !before))) {
      delete files[file];
      drop(file, ['current']);
    } else if (commit) {
      const path = Object.keys(commit.changes).at(-1)!;
      delete commit.changes[path];
      drop(path, ['removed', 'added']);
    } else if (before) {
      delete before.before;
      drop(before.path, ['before']);
    } else break;
  }
  return material;
}

/** What a change did to each of a set of files, the ones that say most about `terms` first, within `budget`. */
async function changesOf(repo: ChallengeRepo, from: string, to: string, files: readonly RepoChange[], terms: Terms, budget: number,
  shown: ShownText[], commit?: string): Promise<Record<string, string>> {
  const before = await repo.files(files.filter((file) => !file.status.startsWith('A')).map((file) => file.from ?? file.path), from);
  const after = await repo.files(files.filter((file) => !file.status.startsWith('D')).map((file) => file.path), to === repo.snapshot.sha ? undefined : to);
  const views = files.map((file) => ({
    path: file.path, ...changedLines(before[file.from ?? file.path] ?? '', after[file.path] ?? '', terms, Math.floor(budget / 2)),
  })).filter((view) => view.text !== '').sort((a, b) => b.score - a.score);
  const changes: Record<string, string> = {};
  let used = 0;
  for (const view of views) {
    if (used + view.text.length > budget) continue;
    used += view.text.length;
    changes[view.path] = view.text;
    if (view.removed) shown.push({ path: view.path, kind: 'removed', text: view.removed, ...(commit ? { commit } : {}) });
    if (view.added) shown.push({ path: view.path, kind: 'added', text: view.added, ...(commit ? { commit } : {}) });
  }
  return changes;
}

/** A commit's files, those likeliest to say something of the entry first: anchored, naming its terms, and not a test or a doc. */
function rankedChanges(files: readonly RepoChange[], terms: Terms, anchored: readonly string[]): RepoChange[] {
  const rank = (file: RepoChange) => {
    const hits = mentioned(file.path, terms);
    return (anchored.includes(file.path) ? 10 : 0) + hits.strong.length * 3 + hits.plain.length - (isSide(file.path) ? 4 : 0);
  };
  return [...files].sort((a, b) => rank(b) - rank(a) || a.path.localeCompare(b.path));
}

/**
 * What the agent asks to see in one look (contract `reviewModes.challenge.triage.looks`): a file or a directory, whole, a
 * range of its lines, or as it was at an earlier commit; the paths and declared names that match a word; the lines of the
 * files that hold a text (grep), under a path when one is named; what became of a path; or what a commit changed. Each is
 * one of the operations the runner answers.
 */
export type ChallengeLook =
  | { read: string; lines?: string; at?: string }
  | { search: string }
  | { grep: string; regex?: boolean; in?: string }
  | { history: string }
  | { commit: string };

/** A look as the model wrote it, or null when it is none of these. */
export function lookOf(value: unknown): ChallengeLook | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const held = value as Record<string, unknown>;
  const text = (key: string) => {
    const one = held[key];
    return typeof one === 'string' && one.trim() !== '' && one.length <= 300 ? one.trim() : null;
  };
  const read = text('read');
  if (read !== null) {
    const lines = text('lines');
    const at = text('at');
    return { read, ...(lines !== null ? { lines } : {}), ...(at !== null ? { at } : {}) };
  }
  const search = text('search');
  if (search !== null) return { search };
  const grep = text('grep');
  if (grep !== null) {
    const under = text('in') ?? text('path');
    return { grep, ...(held.regex === true ? { regex: true } : {}), ...(under !== null ? { in: under.replace(/^\.?\/+/u, '').replace(/\/+$/u, '') } : {}) };
  }
  const history = text('history');
  if (history !== null) return { history };
  const commit = text('commit');
  return commit !== null && /^[0-9a-f]{7,40}$/iu.test(commit) ? { commit: commit.toLowerCase() } : null;
}

/** What one look showed: the text the prompt holds, and the file it read when it read one. */
export interface LookResult { look: ChallengeLook; path?: string; text: string }

/** What a look reads by: the entry's terms, the commit it was last checked at, and its anchored paths. */
export interface LookContext { terms: Terms; base: string | undefined; missingAt: string | null; anchored: readonly string[] }

const short = (sha: string) => sha.slice(0, 12);
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.go', '.swift', '.kt', '.kts', '.py', '.rs', '.java', '.json', '.md', '.sql'];

/** The files a path written in a look means: the one it spells, else with an extension, else the few that end with it (an import's own path). */
function filesFor(repo: ChallengeRepo, written: string): string[] {
  const path = written.replace(/^\.?\/+/u, '').replace(/\/+$/u, '');
  const { paths } = repo.snapshot;
  if (paths.has(path)) return [path];
  const spelled = [...SOURCE_EXTENSIONS.map((ext) => `${path}${ext}`), ...['index.ts', 'index.tsx', 'index.js'].map((name) => `${path}/${name}`)];
  const exact = spelled.find((candidate) => paths.has(candidate));
  if (exact) return [exact];
  const resolved = repo.resolve(path);
  if (resolved.length > 0) return resolved;
  const tail = path.replace(/^(?:\.\.?\/)+/u, '');
  if (tail.length < 4) return [];
  const found: string[] = [];
  for (const file of paths.keys()) {
    if (file.endsWith(`/${tail}`) || SOURCE_EXTENSIONS.some((ext) => file.endsWith(`/${tail}${ext}`))) found.push(file);
    if (found.length > 5) break;
  }
  return found.slice(0, 5);
}

/** The lines `from`-`to` of a text, numbered from 1, as "@@ line N" and the lines. */
function linesOf(text: string, range: string): string | null {
  const match = /^(\d+)\s*(?:-|–|:|\.\.)\s*(\d+)$/u.exec(range.trim());
  if (!match) return null;
  const lines = text.split('\n');
  const from = Math.max(1, Number(match[1]));
  const to = Math.min(lines.length, Math.max(from, Number(match[2])));
  if (from > lines.length) return `@@ the file has ${lines.length} lines`;
  return [`@@ line ${from}`, ...lines.slice(from - 1, to)].join('\n');
}

/** What one look shows, cut to `max` characters, with what it showed added to `shown` so that a quote of it can be found. */
export async function lookAt(repo: ChallengeRepo, look: ChallengeLook, about: LookContext, max: number, shown: ShownText[]): Promise<LookResult> {
  const { snapshot } = repo;
  const cut = (text: string) => (text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text);
  const done = (text: string, path?: string): LookResult => ({ look, ...(path ? { path } : {}), text: cut(text) });

  if ('read' in look) {
    const at = look.at === undefined ? null : repo.commit(look.at.toLowerCase()) ?? (repo.holds(look.at) ? look.at : null);
    if (look.at !== undefined && at === null) return done(`There is no commit ${look.at} in the history the snapshot holds.`);
    const earlier = at !== null && at.toLowerCase() !== snapshot.sha.toLowerCase() ? at : undefined;
    const clean = look.read.replace(/^\.?\/+/u, '').replace(/\/+$/u, '');
    if (!earlier && !snapshot.paths.has(clean) && repo.isDirectory(clean)) {
      const under = `${clean}/`;
      const entries = new Set<string>();
      for (const file of snapshot.paths.keys()) {
        if (!file.startsWith(under)) continue;
        const rest = file.slice(under.length);
        entries.add(rest.includes('/') ? `${rest.slice(0, rest.indexOf('/'))}/` : rest);
      }
      const listed = [...entries].sort();
      return done(`${clean}/ is a directory with ${listed.length} entr${listed.length === 1 ? 'y' : 'ies'}: ${listed.slice(0, 80).join(', ')}${listed.length > 80 ? ', …' : ''}`);
    }
    const found = earlier ? [clean] : filesFor(repo, look.read);
    if (found.length === 0) {
      const name = clean.split('/').pop()!;
      const named = filesFor(repo, name).filter((file) => file !== clean);
      return done(`${clean} is not in the repository at ${short(snapshot.sha)}.${named.length > 0 ? ` Files with that name: ${named.join(', ')}.` : ''} `
        + 'Ask for its history to see what became of it.');
    }
    const path = found[0]!;
    const text = (await repo.files([path], earlier))[path];
    if (!text) return done(`${path} is not there${earlier ? ` at ${short(earlier)}` : ''}, or could not be read.`);
    const count = text.split('\n').length;
    const range = look.lines === undefined ? null : linesOf(text, look.lines);
    const whole = range === null && text.length <= max - 300;
    const view = range ?? (whole ? text : excerpt(text, about.terms, max - 300));
    shown.push({ path, kind: earlier ? 'before' : 'current', text: view, ...(earlier ? { commit: earlier } : {}) });
    const others = found.slice(1);
    const head = `${path}${earlier ? ` as it was at ${short(earlier)}` : ''}: ${count} lines`
      + (range !== null ? `, lines ${look.lines}` : whole ? '' : ', the parts that mention the entry (ask for "lines" to read others)')
      + (others.length > 0 ? `. Other files the name may mean: ${others.join(', ')}` : '');
    return done(`${head}\n${view}`, path);
  }

  if ('search' in look) {
    const lower = look.search.toLowerCase();
    const spelt = spelling(look.search);
    const matches = (name: string) => name.toLowerCase().includes(lower) || (spelt.length >= 4 && spelling(name).includes(spelt));
    const paths: string[] = [];
    for (const path of snapshot.paths.keys()) if (matches(path) && paths.push(path) >= 60) break;
    const names: string[] = [];
    for (const [path, declared] of Object.entries(snapshot.symbols)) {
      for (const name of declared ?? []) if (matches(name) && names.length < 60) names.push(`${name} in ${path}`);
    }
    return done(`Paths with "${look.search}": ${paths.length === 0 ? 'none' : paths.slice(0, 40).join(', ')}${paths.length > 40 ? ', …' : ''}\n`
      + `Declared names with "${look.search}": ${names.length === 0 ? 'none' : names.slice(0, 40).join(', ')}${names.length > 40 ? ', …' : ''}\n`
      + `(A search finds paths and declared names, not what files say: ${snapshot.grep ? 'a grep look searches what they say' : 'read a file to see that'}.)`);
  }

  if ('grep' in look) {
    const what = `"${look.grep}"${look.regex ? ' (a regular expression)' : ''}${look.in ? ` under ${look.in}` : ''}`;
    if (!snapshot.grep) return done('A content search is not available here: the runner that reads this repository cannot search what files say yet. Read the files instead.');
    const found = await snapshot.grep({ pattern: look.grep, ...(look.regex ? { regex: true } : {}), ...(look.in ? { path: look.in } : {}) });
    if (found === null) return done(`The content search for ${what} could not be made.`);
    if (found.invalid) return done(`${what} is not a regular expression the search reads (${found.invalid}): search for a fixed text, or write it again.`);
    const moved = snapshot.source === 'folder' && found.sha.toLowerCase() !== snapshot.sha.toLowerCase()
      ? ' The folder has changed since its snapshot: these are its files as they are now.' : '';
    if (found.hits.length === 0) return done(`No line of any file${look.in ? ` under ${look.in}` : ''} holds ${what}.${moved}`);
    const head = `Lines that hold ${what}: ${found.matches} in ${found.files} file(s)${found.complete ? '' : ', and the search stopped there: more files have it'}`
      + `; ${found.hits.length} shown, at most ${WIKI_REPO_GREP.fileHits} of a file (read a file for the rest).${moved}`;
    // Only what fits is shown, and only what is shown can be quoted.
    let body = '';
    for (const hit of found.hits) {
      const line = `\n${hit.path}:${hit.line}: ${hit.text}`;
      if (head.length + body.length + line.length > max) break;
      body += line;
      shown.push({ path: hit.path, kind: 'current', text: hit.text });
    }
    return done(`${head}${body}`);
  }

  if ('history' in look) {
    const path = look.history.replace(/^\.?\/+/u, '').replace(/\/+$/u, '');
    if (snapshot.source !== 'git') return done('A folder has no history: only how its files are now.');
    if (!snapshot.paths.has(path) && !repo.isDirectory(path)) {
      const where = await repo.moved(path, about.base, about.missingAt);
      if (where.lastSeenAt === null) return done(`${path} is not in the repository at ${short(snapshot.sha)}, and none of the commits looked at had it.`);
      const before = where.old ? excerpt(where.old, about.terms, Math.min(4_000, Math.floor(max / 2)), where.lines) : '';
      if (before) shown.push({ path, kind: 'before', text: before, commit: where.lastSeenAt });
      const declared = Object.entries(where.stillDeclared).map(([name, files]) => `${name} in ${files.join(', ')}`);
      return done(`${path} is gone. Last seen at ${short(where.lastSeenAt)}; taken out by ${where.removedBy ? short(where.removedBy) : 'a commit not found'}`
        + ` (ask for that commit to see what else it changed). Files that hold its lines now: ${where.movedTo.join(', ') || 'none found'}.`
        + ` Where its declarations are now: ${declared.join('; ') || 'none found'}.${before ? `\nWhat it said at ${short(where.lastSeenAt)}:\n${before}` : ''}`);
    }
    const base = about.base;
    if (!base) return done(`${path} is in the repository at ${short(snapshot.sha)}; there is no earlier commit of the entry to compare it with.`);
    const changed = (await snapshot.diff(base)).filter((change) => change.path === path || change.from === path || change.path.startsWith(`${path}/`));
    if (changed.length === 0) return done(`${path} has not changed since ${short(base)}, the commit the entry was last checked at.`);
    const views = await changesOf(repo, base, snapshot.sha, changed.slice(0, 8), about.terms, Math.max(1_000, max - 400), shown);
    return done(`What changed in ${path} since ${short(base)}, the commit the entry was last checked at: `
      + `${changed.map((change) => `${change.status} ${change.path}`).join(', ')}\n${Object.entries(views).map(([file, text]) => `${file}\n${text}`).join('\n')}`);
  }

  const sha = snapshot.source === 'git' ? repo.commit(look.commit) : null;
  const change = sha === null ? null : await repo.changeOf(sha);
  if (sha === null || change === null) return done(`There is no commit ${look.commit} in the history the snapshot holds.`);
  const ranked = rankedChanges(change.files, about.terms, about.anchored);
  const views = await changesOf(repo, change.base, sha, ranked.slice(0, 12), about.terms, Math.max(1_000, max - 2_500), shown, sha);
  return done(`Commit ${short(sha)} changed ${change.files.length} file(s): ${ranked.slice(0, 40).map((file) => `${file.status} ${file.path}`).join(', ')}`
    + `${change.files.length > 40 ? ', …' : ''}\n${Object.entries(views).map(([file, text]) => `${file}\n${text}`).join('\n')}`);
}
