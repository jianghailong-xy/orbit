import { WIKI_PLAN_SERVER_JOB, WIKI_REPO_SOURCE } from '@orbit/shared';
import { goTrimSpace } from './wiki-import-extract';
import { goCompare, goFieldsFunc, goTrim } from './wiki-plan-format';

/**
 * What the drafting job reads of the repository, and how it checks what the plan says of it (contract
 * `plan.jobs.server`, design §4.3) — ported from `src/runner-go/wiki_plan_repo.go`, which read the same off a
 * checkout on the runner until P11 removed that half of it: what is left there is the snapshot operation's reading.
 *
 * THE SNAPSHOT, NOT A CHECKOUT. The server holds no repository: the space's runner indexes origin/main once a
 * commit (`repoOps` snapshot — every path with its size, every document's headings, every source file's symbols,
 * the contracts' top-level keys) and the job reads that. Everything the runner's job read of the tree is read here
 * from the same index at the same sha, so the materials the model drafts from and the references the gate checks
 * are one tree, and the sha goes into the draft's repoCheck.
 *
 * WHAT THE INDEX DOES NOT CARRY is text: the overview's documents, schema.prisma's models, and — for the one
 * check that reads a file — the text of a file a symbol is looked for in when its index does not name it. Those
 * are read at the same sha through the runner's `read` operation, at most `repoOps.read.sectionChars` characters a
 * file, and handed to this class (`withTexts`). That limit was the one place the two paths could differ: a symbol
 * whose every part a file spells only past its first 22,000 characters was found on the runner and is not here.
 *
 * A REFERENCE IS FOUND OR IT IS NOT. A file is a path of the tree (or a directory, or a glob that matches one); a
 * docs section is one of that document's headings; a symbol is one of that file's indexed declarations — or,
 * since the index is regex-level, an identifier every part of which that file spells as a word.
 *
 * AN OLDER RUNNER'S SNAPSHOT IS READ TOO. Which files are source is asked here, of the paths (contract
 * `repoOps.source`, the same table the runner reads by), and never taken from the index. So a snapshot made by a
 * runner older than a language — it lists no symbol of a Java, Kotlin, Scala, Python or SQL file — still has those
 * files in the structure, and a symbol named in one is settled by the fallback above: the file's text is read at
 * the sha, and every part of the name is looked for as a word of it.
 *
 * A SOURCE FILE OVER THE CAP (`repoOps.source.maxFileBytes`) is in the structure like any other, and has neither:
 * no declarations in the index, and no fallback — its text is never asked for, so a symbol named in it is refused.
 */

/** The snapshot index (`repoOps` snapshot, wiki_repo_ops.go `wikiRepoOpIndex`): the fields the plan reads. */
export interface WikiPlanSnapshotIndex {
  defaultBranch?: string;
  sha: string;
  date: string;
  files: Array<{ path: string; size: number }>;
  docs: Array<{ path: string; title: string; headings: Array<{ level: number; text: string }> | null }>;
  symbols: Record<string, string[] | null> | null;
  contracts: Array<{ path: string; size: number; keys?: string[] | null }> | null;
}

export interface WikiPlanHeading {
  level: number;
  text: string;
}

/** The plan's character caps of the repository's materials, the runner's numbers (as wiki_plan_prompts.go had them). */
export const WIKI_PLAN_MATERIAL_CAPS = WIKI_PLAN_SERVER_JOB.materialCaps;

/** The overview's documents, in the order the runner read them, and the README they fall back to. */
export const WIKI_PLAN_OVERVIEW_DOCS = ['docs/README.md', 'docs/architecture.md'] as const;
export const WIKI_PLAN_OVERVIEW_FALLBACK = 'README.md';

/** A test, a fixture or a snapshot: not what a document explains. */
const TEST_FILE = new RegExp(WIKI_REPO_SOURCE.testFile, 'u');

/**
 * The languages the index reads, by the extension of their files (contract `repoOps.source`; the runner's table is
 * `wikiPlanLanguages` in wiki_plan_repo.go): a language's own tests, and the main source sets where nothing is one.
 */
const LANGUAGES = new Map<string, { tests?: RegExp; main?: RegExp }>();
for (const language of WIKI_REPO_SOURCE.languages) {
  const row = {
    tests: language.tests === undefined ? undefined : new RegExp(language.tests, 'u'),
    main: language.main === undefined ? undefined : new RegExp(language.main, 'u'),
  };
  for (const ext of language.extensions) LANGUAGES.set(ext, row);
}

/** The directories that hold no source of a language that names its tests, at any depth. */
const VENDORED = new RegExp(WIKI_REPO_SOURCE.vendored, 'u');

/** Where a build writes, by the build files one of which sits beside the directory. */
const BUILD_OUTPUT = new Map(Object.entries(WIKI_REPO_SOURCE.buildOutput));

/** The docs a plan does not draft from: the mockups and the evidence bundles. */
const EXCLUDED_DOCS = ['docs/mocks/', 'docs/evidence/'];

/** Go's path.Ext: the suffix from the final dot of the final element, or ''. */
export function goExt(file: string): string {
  for (let i = file.length - 1; i >= 0 && file[i] !== '/'; i -= 1) {
    if (file[i] === '.') return file.slice(i);
  }
  return '';
}

/** Go's path.Base and path.Dir for the clean relative paths of a tree. */
export function goBase(file: string): string {
  const i = file.lastIndexOf('/');
  return i < 0 ? file : file.slice(i + 1);
}

export function goDir(file: string): string {
  const i = file.lastIndexOf('/');
  return i < 0 ? '.' : i === 0 ? '/' : file.slice(0, i);
}

/**
 * What a path says of itself: a file of a language the index reads that is no test. What a build wrote takes the
 * tree to tell (`WikiPlanRepo.isSource`).
 */
export function wikiPlanIsSource(file: string): boolean {
  if (TEST_FILE.test(file) || file.includes('node_modules/')) return false;
  const language = LANGUAGES.get(goExt(file));
  if (!language) return false;
  // Go, TypeScript and Swift name no tests of their own: they are read as they always were.
  if (!language.tests) return true;
  if (language.tests.test(file) && !language.main?.test(file)) return false;
  return !VENDORED.test(file);
}

/** Whether a file sits in a build's output directory of a tree: `has` answers for a path of that tree. */
export function wikiPlanBuilt(file: string, has: (path: string) => boolean): boolean {
  if (!LANGUAGES.get(goExt(file))?.tests) return false;
  const parts = file.split('/');
  for (let i = 0; i < parts.length - 1; i += 1) {
    const dir = parts.slice(0, i).join('/');
    if ((BUILD_OUTPUT.get(parts[i]) ?? []).some((build) => has(dir === '' ? build : `${dir}/${build}`))) return true;
  }
  return false;
}

export function wikiPlanIsDoc(file: string): boolean {
  if (!file.toLowerCase().endsWith('.md') || file.includes('node_modules/')) return false;
  return !EXCLUDED_DOCS.some((prefix) => file.startsWith(prefix));
}

/** A directory under src/ (or the root) whose files make one program. */
function packageOf(file: string): string {
  const parts = file.split('/');
  if (parts.length >= 3 && parts[0] === 'src') return `${parts[0]}/${parts[1]}`;
  if (parts.length >= 2) return parts[0];
  return '.';
}

const ENTRY_NAMES = new Set([
  'main.go', 'main.ts', 'main.tsx', 'App.tsx', 'app.module.ts', 'index.ts', 'package.json', 'Package.swift', 'project.yml',
  'schema.prisma', 'go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'build.sbt', 'pyproject.toml', 'setup.py',
]);

/** A text cut to maxChars characters, saying so. */
export function wikiPlanCut(text: string, maxChars: number): string {
  if (maxChars <= 0) return text;
  const runes = [...text];
  if (runes.length <= maxChars) return text;
  return `${runes.slice(0, maxChars).join('')}\n… (rest omitted)\n`;
}

/** A text's length in characters, as `wikiPlanCut` counts them. */
function runes(text: string): number {
  return [...text].length;
}

/**
 * What each of `lengths` gets of `room`: an equal share, and what a shorter one does not use goes to the longer
 * ones. No share is longer than what it is a share for, and together they are no more than the room.
 */
export function wikiPlanShares(lengths: readonly number[], room: number): number[] {
  const shares = lengths.map(() => 0);
  const shortestFirst = lengths.map((_, i) => i).sort((x, y) => lengths[x] - lengths[y] || x - y);
  let left = Math.max(room, 0);
  for (const [done, i] of shortestFirst.entries()) {
    shares[i] = Math.min(lengths[i], Math.floor(left / (lengths.length - done)));
    left -= shares[i];
  }
  return shares;
}

/**
 * A package's listing within `share` characters: whole, or its first lines and a line that says the rest was left
 * out. Null when the share does not hold its heading and that line.
 */
function listingWithin(listing: string, pkg: string, share: number): string | null {
  if (runes(listing) <= share) return listing;
  const omitted = `… (rest of ${pkg} omitted)\n`;
  let kept = '';
  let room = share - runes(omitted);
  for (const line of listing.split(/(?<=\n)/u)) {
    room -= runes(line);
    if (room < 0) break;
    kept += line;
  }
  return kept.startsWith(`\n### ${pkg}\n`) ? kept + omitted : null;
}

/** `1 file`, `3 files`: the runner's `wikiCount`. */
function count(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

/** The first twelve characters of a sha, as the runner's messages name a commit. */
export function shortWikiHash(hash: string): string {
  return hash.length > 12 ? hash.slice(0, 12) : hash;
}

const PRISMA_MODEL = /^model (\w+) \{/gmu;

/** origin/main of the space's repository, as its snapshot indexes it. */
export class WikiPlanRepo {
  readonly defaultBranch: string;
  readonly sha: string;
  readonly date: string;
  /** Every blob of the tree, in Go's byte order. */
  readonly files: string[];
  private readonly fileSet: Set<string>;
  private readonly dirs = new Set<string>();
  private readonly sizes = new Map<string, number>();
  /** Every document's headings, for the documents that have any (a heading-less document reads as none, as it did on the runner). */
  private readonly headings = new Map<string, WikiPlanHeading[]>();
  private readonly symbols = new Map<string, string[]>();
  private readonly contractKeys = new Map<string, string[]>();
  /** What was read of files the index carries no text of: the overview, schema.prisma, and the gate's look into a file. */
  private readonly texts = new Map<string, string>();

  constructor(index: WikiPlanSnapshotIndex) {
    this.defaultBranch = index.defaultBranch ?? 'main';
    this.sha = index.sha;
    this.date = index.date ?? '';
    this.files = (index.files ?? []).map((file) => file.path).sort(goCompare);
    this.fileSet = new Set(this.files);
    for (const file of index.files ?? []) {
      this.sizes.set(file.path, file.size);
      for (let dir = goDir(file.path); dir !== '.' && dir !== '/'; dir = goDir(dir)) this.dirs.add(dir);
    }
    for (const doc of index.docs ?? []) {
      const headings = (doc.headings ?? []).map((h) => ({ level: h.level, text: h.text }));
      if (headings.length > 0) this.headings.set(doc.path, headings);
    }
    for (const [file, symbols] of Object.entries(index.symbols ?? {})) {
      if (symbols && symbols.length > 0) this.symbols.set(file, [...symbols]);
    }
    for (const contract of index.contracts ?? []) {
      if (contract.keys && contract.keys.length > 0) this.contractKeys.set(contract.path, [...contract.keys]);
    }
  }

  /** Texts read at this sha, by path. */
  withTexts(texts: ReadonlyMap<string, string> | Record<string, string>): this {
    const entries = texts instanceof Map ? [...texts.entries()] : Object.entries(texts);
    for (const [file, text] of entries) this.texts.set(file, text);
    return this;
  }

  hasFile(file: string): boolean {
    return this.fileSet.has(file);
  }

  hasHeadings(file: string): boolean {
    return this.headings.has(file);
  }

  /** The text read of a file, or '' when none was. */
  textOf(file: string): string {
    return this.texts.get(file) ?? '';
  }

  hasTextOf(file: string): boolean {
    return this.texts.has(file);
  }

  sizeOf(file: string): number {
    return this.sizes.get(file) ?? 0;
  }

  /** Whether a file of this tree is source: what its path says, less what a build of the tree wrote. */
  isSource(file: string): boolean {
    return wikiPlanIsSource(file) && !wikiPlanBuilt(file, (path) => this.fileSet.has(path));
  }

  /**
   * The files the runner's index read the text of (docs, sources, contracts): the ones a symbol is looked for in.
   * A source file over `repoOps.source.maxFileBytes` is not one: the index declares nothing of it, and the gate
   * asks for no text of it, so a symbol named in it is refused.
   */
  private hasText(file: string): boolean {
    if (this.isSource(file)) return this.sizeOf(file) <= WIKI_REPO_SOURCE.maxFileBytes;
    return wikiPlanIsDoc(file) || file.startsWith('contracts/');
  }

  // ── The materials ───────────────────────────────────────────────────────────────────────────────

  /**
   * The repository's structure: its top level, each package with its entry points, and each directory with its
   * source files — tests and fixtures left out (the sample's repo.md, for any repository).
   *
   * WITHIN maxChars, EVERY PACKAGE. A structure longer than that is not cut where it ends, which would leave out
   * every package after the first long one: the source files' listings are what give. Each package's listing gets
   * an equal share of the room the rest of the text leaves, what a short listing does not use going to the longer
   * ones, and a listing cut to its share says so. Only where a share could not hold a package's heading and that
   * line — a cap far below the plan's, or packages by the hundred — is the text cut where it ends.
   */
  layoutText(maxChars: number): string {
    let b = `# Repository structure (origin/${this.defaultBranch} ${shortWikiHash(this.sha)}, committed ${this.date})\n\nSource files only (tests and fixtures `
      + 'left out); paths are relative to the repository root.\n\n## Top level\n\n';
    const top = new Map<string, number>();
    const topFiles: string[] = [];
    for (const file of this.files) {
      const i = file.indexOf('/');
      if (i > 0) top.set(file.slice(0, i), (top.get(file.slice(0, i)) ?? 0) + 1);
      else topFiles.push(file);
    }
    for (const name of [...top.keys()].sort(goCompare)) b += `- \`${name}/\` (${count(top.get(name)!, 'file', 'files')})\n`;
    if (topFiles.length > 0) b += `- Top-level files: ${topFiles.join(', ')}\n`;
    const packages = new Map<string, string[]>();
    const entries = new Map<string, string[]>();
    for (const file of this.files) {
      const pkg = packageOf(file);
      const inside = file.startsWith(`${pkg}/`) ? file.slice(pkg.length + 1) : file;
      if (ENTRY_NAMES.has(goBase(file)) && !file.includes('node_modules/') && inside.split('/').length - 1 <= 2) {
        entries.set(pkg, [...(entries.get(pkg) ?? []), file]);
      }
      if (this.isSource(file)) packages.set(pkg, [...(packages.get(pkg) ?? []), file]);
    }
    const pkgs = [...packages.keys()].sort(goCompare);
    b += '\n## Packages and entry points\n\n';
    for (const pkg of pkgs) {
      let line = `- \`${pkg}\` (${count(packages.get(pkg)!.length, 'source file', 'source files')})`;
      if ((entries.get(pkg) ?? []).length > 0) line += `; entry points and wiring: ${entries.get(pkg)!.join(', ')}`;
      b += `${line}\n`;
    }
    b += '\n## Source files by directory\n';
    const listings = pkgs.map((pkg) => {
      let listing = `\n### ${pkg}\n`;
      const byDir = new Map<string, string[]>();
      for (const file of packages.get(pkg)!) byDir.set(goDir(file), [...(byDir.get(goDir(file)) ?? []), goBase(file)]);
      // Many sibling directories that hold the same files, as a migration a directory does: one line for them all.
      // Where a directory has such a run of more than forty, the fewer of its children that are alike among
      // themselves (the migrations that hold a way back as well) are one line too: they are more of the same, and a
      // line each they use up the package's room.
      const alike = (dir: string): string => `${goDir(dir)}\0${byDir.get(dir)!.join('\0')}`;
      const siblings = new Map<string, number>();
      for (const dir of byDir.keys()) siblings.set(alike(dir), (siblings.get(alike(dir)) ?? 0) + 1);
      const runs = new Set<string>();
      for (const dir of byDir.keys()) if (siblings.get(alike(dir))! > 40) runs.add(goDir(dir));
      const said = new Set<string>();
      for (const dir of [...byDir.keys()].sort(goCompare)) {
        const files = byDir.get(dir)!;
        const same = siblings.get(alike(dir))!;
        if (same > 1 && runs.has(goDir(dir))) {
          if (!said.has(alike(dir))) listing += `- ${goDir(dir)}/*/ (${same} directories): ${files.join(', ')}\n`;
          said.add(alike(dir));
          continue;
        }
        if (files.length <= 40) {
          listing += `- ${dir}/ (${files.length}): ${files.join(', ')}\n`;
          continue;
        }
        // A flat directory of many files, as a Go package is: grouped by the prefix of their names.
        const groups = new Map<string, string[]>();
        for (const file of files) {
          const ext = goExt(file);
          const key = goFieldsFunc(ext === '' ? file : file.slice(0, file.length - ext.length), (c) => c === '_' || c === '-' || c === '.');
          const prefix = key.length > 0 ? key[0] : file;
          groups.set(prefix, [...(groups.get(prefix) ?? []), file]);
        }
        const prefixes = [...groups.keys()].sort((x, y) => groups.get(y)!.length - groups.get(x)!.length || goCompare(x, y));
        listing += `- ${dir}/ (${files.length}, by file name prefix):\n`;
        for (const prefix of prefixes) listing += `  - ${prefix}: ${groups.get(prefix)!.join(', ')}\n`;
      }
      return listing;
    });
    let model = '';
    for (const file of this.files) {
      if (goBase(file) !== 'schema.prisma') continue;
      const names = [...this.textOf(file).matchAll(PRISMA_MODEL)].map((m) => m[1]);
      if (names.length > 0) model += `\n## Data model (${file})\n\n${count(names.length, 'model', 'models')}: ${names.join(', ')}\n`;
    }
    const whole = b + listings.join('') + model;
    if (maxChars <= 0 || runes(whole) <= maxChars) return whole;
    const room = maxChars - runes(b) - runes(model);
    const shares = wikiPlanShares(listings.map(runes), room);
    const kept = listings.map((listing, i) => listingWithin(listing, pkgs[i], shares[i]));
    return room < 0 || kept.includes(null) ? wikiPlanCut(whole, maxChars) : b + kept.join('') + model;
  }

  /** The documents a plan drafts from: docs/ (less the mockups and evidence) first, then every other Markdown file. */
  docFiles(): string[] {
    const docs: string[] = [];
    const others: string[] = [];
    for (const file of this.files) {
      if (!wikiPlanIsDoc(file)) continue;
      (file.startsWith('docs/') ? docs : others).push(file);
    }
    return [...docs, ...others];
  }

  /** Every document with its title and its second- and third-level headings (docs-tree.md). */
  docsTreeText(maxChars: number): string {
    let b = `# Document heading tree (origin/${this.defaultBranch} ${shortWikiHash(this.sha)})\n\nScope: the design, contract and operations documents under docs/ `
      + "(not docs/mocks or docs/evidence), and the repository's other Markdown files. Each document lists its H1 title and its second- "
      + 'and third-level headings; [size] is in bytes.\n\n';
    for (const file of this.docFiles()) b += this.docBlock(file, 3);
    return wikiPlanCut(b, maxChars);
  }

  /** One document's heading tree, to depth. */
  docBlock(file: string, depth: number): string {
    const headings = this.headings.get(file) ?? [];
    const h1 = headings.find((h) => h.level === 1)?.text ?? '';
    let b = `### ${file} [${this.sizeOf(file)}]${h1 !== '' ? ` — ${h1}` : ''}\n`;
    for (const h of headings) {
      if (h.level === 1 && h.text === h1) continue;
      if (h.level >= 2 && h.level <= depth) b += `${'  '.repeat(h.level - 2)}- ${h.text}\n`;
    }
    return `${b}\n`;
  }

  /** One line a document: its path, size and title. */
  docIndexText(): string {
    let b = '';
    for (const file of this.docFiles()) {
      const h1 = (this.headings.get(file) ?? []).find((h) => h.level === 1)?.text;
      b += `- ${file} [${this.sizeOf(file)}]${h1 !== undefined ? ` — ${h1}` : ''}\n`;
    }
    return b;
  }

  /**
   * The contracts/ inventory: each file with its top-level keys (contracts.md). The index carries an object's keys
   * only, so a contract whose JSON is an array — or an empty object — reads as the runner read a file that is not
   * JSON at all.
   */
  contractsText(): string {
    let b = `# contracts/ inventory (origin/${this.defaultBranch} ${shortWikiHash(this.sha)})\n\n`;
    let n = 0;
    for (const file of this.files) {
      if (!file.startsWith('contracts/')) continue;
      n += 1;
      let desc = '(not JSON)';
      const keys = this.contractKeys.get(file);
      if (keys) desc = `top-level keys: ${(keys.length > 14 ? [...keys.slice(0, 14), '…'] : keys).join(', ')}`;
      b += `- \`${file}\` [${this.sizeOf(file)}] ${desc}\n`;
    }
    if (n === 0) b += '(this repository has no contracts/)\n';
    return b;
  }

  /** What tells the model what the repository is: docs/README.md and docs/architecture.md when it has them, else its README. */
  overviewText(maxChars: number): string {
    const parts: string[] = [];
    for (const file of this.overviewFiles()) parts.push(`<${file} full text>\n${goTrimSpace(this.textOf(file))}\n</${file}>`);
    return wikiPlanCut(parts.join('\n\n'), maxChars);
  }

  /** The files the overview is made of, in its order: what the job reads at the sha before it drafts. */
  overviewFiles(): string[] {
    const files = WIKI_PLAN_OVERVIEW_DOCS.filter((file) => this.fileSet.has(file));
    if (files.length === 0 && this.fileSet.has(WIKI_PLAN_OVERVIEW_FALLBACK)) return [WIKI_PLAN_OVERVIEW_FALLBACK];
    return files;
  }

  /** The schema.prisma files whose models the layout lists. */
  schemaFiles(): string[] {
    return this.files.filter((file) => goBase(file) === 'schema.prisma');
  }

  /** The source files a list of paths, directories or globs names. */
  codeFiles(patterns: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of patterns) {
      const pattern = goTrim(goTrimSpace(raw), '`');
      if (pattern === '') continue;
      for (const file of this.files) {
        if (seen.has(file) || !this.symbols.has(file)) continue;
        if (wikiPlanPathMatches(pattern, file)) {
          seen.add(file);
          out.push(file);
        }
      }
    }
    return out.sort(goCompare);
  }

  /** The symbols of the files the patterns name, one file a line, within maxChars bytes (as the runner's builder counted). */
  codeExcerpt(patterns: readonly string[], maxChars: number): string {
    const files = this.codeFiles(patterns);
    let b = '';
    let bytes = 0;
    for (const [i, file] of files.entries()) {
      const symbols = this.symbols.get(file)!.slice(0, 36);
      const line = `${file}: ${symbols.join(', ')}\n`;
      const size = Buffer.byteLength(line, 'utf8');
      if (bytes + size > maxChars) {
        b += `… (${count(files.length - i, 'more file', 'more files')} left out)\n`;
        break;
      }
      b += line;
      bytes += size;
    }
    return b === '' ? '(no source file with symbols matched)\n' : b;
  }

  // ── The references ──────────────────────────────────────────────────────────────────────────────

  /** Whether a path names anything at the sha: a file, a directory, or what a glob matches. */
  hasPath(raw: string): boolean {
    const pattern = trimDotSlash(goTrim(goTrimSpace(raw), '`'));
    if (pattern === '') return false;
    if (this.fileSet.has(pattern) || this.dirs.has(pattern.endsWith('/') ? pattern.slice(0, -1) : pattern)) return true;
    if (!/[*?[]/u.test(pattern)) return false;
    return this.files.some((file) => wikiPlanPathMatches(pattern, file));
  }

  /** Whether a document of the sha has a heading that reads as section. */
  hasDocSection(file: string, section: string): boolean {
    return wikiPlanFindSection(this.headings.get(trimDotSlash(goTrimSpace(file))) ?? [], section);
  }

  /**
   * Whether a file — or a file under a directory, or one a glob matches — declares the symbol at the sha: in the
   * index, or failing that, with every part of its name a word of what was read of that file.
   */
  hasSymbol(where: string, symbol: string): boolean {
    const key = wikiPlanSymbolKey(symbol);
    if (key === '') return false;
    const parts = key.match(IDENTIFIERS) ?? [];
    if (parts.length === 0) return false;
    for (const file of this.filesUnder(where)) {
      if ((this.symbols.get(file) ?? []).some((indexed) => wikiPlanSymbolKey(indexed) === key)) return true;
      const text = this.textOf(file);
      if (text === '') continue;
      if (parts.every((part) => wordIn(text, part))) return true;
    }
    return false;
  }

  /**
   * The files hasSymbol would read the text of to settle this symbol: those under `where` whose index does not
   * name it and whose text was not read yet. What the job reads at the sha before it gates a round.
   */
  textsWantedFor(where: string, symbol: string): string[] {
    const key = wikiPlanSymbolKey(symbol);
    if (key === '' || (key.match(IDENTIFIERS) ?? []).length === 0) return [];
    const wanted: string[] = [];
    for (const file of this.filesUnder(where)) {
      if ((this.symbols.get(file) ?? []).some((indexed) => wikiPlanSymbolKey(indexed) === key)) return [];
      if (this.hasText(file) && !this.texts.has(file)) wanted.push(file);
    }
    return wanted;
  }

  /** The source files a path, a directory or a glob names (a path the tree has, whatever it is). */
  filesUnder(where: string): string[] {
    const pattern = trimDotSlash(goTrim(goTrimSpace(where), '`'));
    if (this.fileSet.has(pattern)) return [pattern];
    return this.files.filter((file) => this.isSource(file) && wikiPlanPathMatches(pattern, file));
  }

  /** Whether the contracts/ inventory of the snapshot has this file (contract `plan.proposals`, P8). */
  hasContract(raw: string): boolean {
    const path = trimDotSlash(goTrim(goTrimSpace(raw), '`'));
    if (path === '') return false;
    return this.contractKeys.has(path) || (this.fileSet.has(path) && path.startsWith('contracts/'));
  }

  /** What a file declares, as the gate offers it to a model that named one it does not have. */
  symbolsOf(where: string, max: number): string[] {
    const out: string[] = [];
    for (const file of this.filesUnder(where)) {
      for (const symbol of this.symbols.get(file) ?? []) {
        out.push(symbol);
        if (out.length >= max) return out;
      }
    }
    return out;
  }

  /** A document's headings, as the gate offers them to a model that named one it does not have. */
  headingsOf(file: string, max: number): string[] {
    const out: string[] = [];
    for (const h of this.headings.get(trimDotSlash(goTrimSpace(file))) ?? []) {
      if (h.level >= 2) out.push(h.text);
      if (out.length >= max) break;
    }
    return out;
  }
}

function trimDotSlash(text: string): string {
  return text.startsWith('./') ? text.slice(2) : text;
}

const IDENTIFIERS = /[A-Za-z_$][A-Za-z0-9_$]*/gu;

/** Whether text spells part as a whole word: neither neighbour a letter, a digit, `_` or `$`. */
function wordIn(text: string, part: string): boolean {
  const escaped = part.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_$])${escaped}($|[^A-Za-z0-9_$])`, 'u').test(text);
}

/** A file named by a path, a directory (with or without its slash) or a glob. */
export function wikiPlanPathMatches(input: string, file: string): boolean {
  const pattern = trimDotSlash(input);
  if (/[*?[]/u.test(pattern)) {
    if (goPathMatch(pattern, file)) return true;
    // `dir/**/x.ts` and `dir/**`: any depth.
    const i = pattern.indexOf('**');
    if (i >= 0) {
      const prefix = pattern.slice(0, i);
      let rest = pattern.slice(i + 2);
      if (rest.startsWith('/')) rest = rest.slice(1);
      if (!file.startsWith(prefix)) return false;
      if (rest === '') return true;
      let tail = file.slice(prefix.length);
      for (;;) {
        if (goPathMatch(rest, tail)) return true;
        const j = tail.indexOf('/');
        if (j < 0) return false;
        tail = tail.slice(j + 1);
      }
    }
    return false;
  }
  const dir = pattern.endsWith('/') ? pattern.slice(0, -1) : pattern;
  return file === pattern || file.startsWith(`${dir}/`);
}

// ── Go's path.Match, over characters ────────────────────────────────────────────────────────────────

class BadPattern extends Error {}

/** Go's path.Match: shell patterns over a slash-separated name; a malformed pattern matches nothing. */
export function goPathMatch(pattern: string, name: string): boolean {
  try {
    return matchPattern([...pattern], [...name]);
  } catch (error) {
    if (error instanceof BadPattern) return false;
    throw error;
  }
}

function matchPattern(input: string[], target: string[]): boolean {
  let pattern = input;
  let name = target;
  outer: while (pattern.length > 0) {
    const scanned = scanChunk(pattern);
    const { star, chunk } = scanned;
    pattern = scanned.rest;
    if (star && chunk.length === 0) return !name.includes('/');
    const here = matchChunk(chunk, name);
    if (here !== null && (here.length === 0 || pattern.length > 0)) {
      name = here;
      continue;
    }
    if (star) {
      for (let i = 0; i < name.length && name[i] !== '/'; i += 1) {
        const t = matchChunk(chunk, name.slice(i + 1));
        if (t !== null) {
          if (pattern.length === 0 && t.length > 0) continue;
          name = t;
          continue outer;
        }
      }
    }
    // Before answering no, the rest of the pattern must be well formed.
    while (pattern.length > 0) {
      const next = scanChunk(pattern);
      pattern = next.rest;
      matchChunk(next.chunk, []);
    }
    return false;
  }
  return name.length === 0;
}

function scanChunk(input: string[]): { star: boolean; chunk: string[]; rest: string[] } {
  let pattern = input;
  let star = false;
  while (pattern.length > 0 && pattern[0] === '*') {
    pattern = pattern.slice(1);
    star = true;
  }
  let inRange = false;
  let i = 0;
  scan: for (; i < pattern.length; i += 1) {
    switch (pattern[i]) {
      case '\\':
        if (i + 1 < pattern.length) i += 1;
        break;
      case '[':
        inRange = true;
        break;
      case ']':
        inRange = false;
        break;
      case '*':
        if (!inRange) break scan;
        break;
      default:
    }
  }
  return { star, chunk: pattern.slice(0, i), rest: pattern.slice(i) };
}

/** What is left of `s` after `chunk` matched its start, or null; throws BadPattern for a malformed chunk. */
function matchChunk(input: string[], target: string[]): string[] | null {
  let chunk = input;
  let s = target;
  let failed = false;
  while (chunk.length > 0) {
    if (!failed && s.length === 0) failed = true;
    switch (chunk[0]) {
      case '[': {
        let r = '';
        if (!failed) {
          r = s[0];
          s = s.slice(1);
        }
        chunk = chunk.slice(1);
        let negated = false;
        if (chunk.length > 0 && chunk[0] === '^') {
          negated = true;
          chunk = chunk.slice(1);
        }
        let match = false;
        let ranges = 0;
        for (;;) {
          if (chunk.length > 0 && chunk[0] === ']' && ranges > 0) {
            chunk = chunk.slice(1);
            break;
          }
          const lo = getEsc(chunk);
          chunk = lo.rest;
          let hi = lo.rune;
          if (chunk[0] === '-') {
            const upper = getEsc(chunk.slice(1));
            chunk = upper.rest;
            hi = upper.rune;
          }
          if (!failed && lo.rune.codePointAt(0)! <= r.codePointAt(0)! && r.codePointAt(0)! <= hi.codePointAt(0)!) match = true;
          ranges += 1;
        }
        if (match === negated) failed = true;
        break;
      }
      case '?':
        if (!failed) {
          if (s[0] === '/') failed = true;
          s = s.slice(1);
        }
        chunk = chunk.slice(1);
        break;
      case '\\':
        chunk = chunk.slice(1);
        if (chunk.length === 0) throw new BadPattern();
      // falls through
      default:
        if (!failed) {
          if (chunk[0] !== s[0]) failed = true;
          s = s.slice(1);
        }
        chunk = chunk.slice(1);
    }
  }
  return failed ? null : s;
}

function getEsc(input: string[]): { rune: string; rest: string[] } {
  let chunk = input;
  if (chunk.length === 0 || chunk[0] === '-' || chunk[0] === ']') throw new BadPattern();
  if (chunk[0] === '\\') {
    chunk = chunk.slice(1);
    if (chunk.length === 0) throw new BadPattern();
  }
  const rune = chunk[0];
  const rest = chunk.slice(1);
  if (rest.length === 0) throw new BadPattern();
  return { rune, rest };
}

// ── Sections and symbols as two spellings compare ───────────────────────────────────────────────────

const HEADING_NUMBER = /^(?:§[\t\n\f\r ]*)?(?:第[\t\n\f\r ]*\d+[\t\n\f\r ]*[章节部分][\t\n\f\r ]*|\d+(?:\.\d+)*[.、)]?[\t\n\f\r ]+|[A-Z]\d*[.、)][\t\n\f\r ]+)/u;
const MARKUP = /[*_`]/gu;
const SPACES = /[\t\n\f\r ]+/gu;
const WIDTHS: Record<string, string> = { '（': '(', '）': ')', '：': ':', '，': ',', '；': ';', '　': ' ', '—': '-', '–': '-' };

/** A heading as two spellings of it compare: no markup, no numbering, one case, one width of punctuation, one space. */
export function wikiPlanHeadingKey(input: string): string {
  let text = goTrimSpace(input);
  if (text.startsWith('§')) text = text.slice(1);
  text = goTrimSpace(text).replace(MARKUP, '');
  text = text.replace(/[（）：，；　—–]/gu, (c) => WIDTHS[c]);
  text = goTrimSpace(text).replace(HEADING_NUMBER, '');
  return goTrimSpace(text.replace(SPACES, ' ')).toLowerCase();
}

/** How a model names a subsection by the heading it sits under: «parent - child». */
const HEADING_PATH = /[\t\n\f\r ]+(?:-|—|–|>|›|\/)[\t\n\f\r ]+/gu;

/**
 * Whether one of headings reads as section — or, when section names one by the heading it sits under,
 * «parent - child», whether one inside a heading that reads as parent reads as child. A heading's own text may
 * hold « - », so every place the name can be cut is tried.
 */
export function wikiPlanFindSection(headings: readonly WikiPlanHeading[], section: string): boolean {
  const want = wikiPlanHeadingKey(section);
  if (want !== '' && headings.some((h) => wikiPlanHeadingKey(h.text) === want)) return true;
  for (const cut of section.matchAll(HEADING_PATH)) {
    const parent = wikiPlanHeadingKey(section.slice(0, cut.index));
    if (parent === '') continue;
    for (const [i, h] of headings.entries()) {
      if (wikiPlanHeadingKey(h.text) !== parent) continue;
      let end = i + 1;
      while (end < headings.length && headings[end].level > h.level) end += 1;
      if (wikiPlanFindSection(headings.slice(i + 1, end), section.slice(cut.index! + cut[0].length))) return true;
    }
  }
  return false;
}

const SYMBOL_SUFFIX = /[\t\n\f\r ]*(\[[^\n]*\]|（[^\n]*）|\([^\n]*\))[\t\n\f\r ]*$/gu;

/** A symbol as the index and the model both spell it: no route, no parentheses. */
export function wikiPlanSymbolKey(input: string): string {
  let symbol = goTrim(goTrimSpace(input), '`');
  if (symbol.startsWith('ext ')) symbol = symbol.slice(4);
  for (;;) {
    const next = symbol.replace(SYMBOL_SUFFIX, '');
    if (next === symbol) break;
    symbol = goTrimSpace(next);
  }
  return symbol.endsWith('()') ? symbol.slice(0, -2) : symbol;
}
