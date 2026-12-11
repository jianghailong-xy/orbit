import { createHash } from 'node:crypto';
import { WIKI_DOC_BUILD_RULES, WIKI_DOC_DIAGRAM_RULES, WIKI_DOC_RULES, WIKI_REPO_OPS, uuidToBase62, type WikiDocMaterialRecord } from '@orbit/shared';
import { collapseWhitespace, cutRunes, goTrimSpace } from './wiki-import-extract';

/**
 * The writer `orbit wiki docs build` had, on the server (contracts/wiki.contract.json `docs.build`, `docs.build.server`;
 * design §8, P7): the deterministic half of `src/runner-go/wiki_docs_build.go`, ported function for function before
 * P11 deleted it — what a section's material is, how it is filtered, capped and fingerprinted, how a design
 * document's section, a code symbol and a contract are cut out of a file, how a quote is folded and found, the
 * prompts word for word, and how the model's answers are read back into footnotes and a material ledger.
 *
 * NOTHING HERE READS ANYTHING. The repository comes in through `WikiDocRepo` — on the server, a file read by the
 * space's runner at the snapshot's commit (wiki-docs-build-job.ts) — and the records through the material the
 * server gathers (wiki-docs-material.ts). wiki-docs-build.ts runs a build over these functions.
 *
 * GO'S READING OF TEXT. Where the server must answer what the runner answered for the same input — the
 * fingerprint above all, which decides whether a section is written again whichever path wrote it last — the
 * port reads text the way Go does: a character is a code point, `\s` in a pattern is RE2's ASCII [\t\n\f\r ],
 * `.` is anything but a newline, `strings.TrimSpace` and `unicode.IsSpace` are Go's, and the fingerprint is the
 * sha256 of Go's json.Marshal (struct fields in their order, map keys sorted, `<`, `>`, `&` and U+2028/9 escaped).
 * src/shared/src/wiki-docs-build.fixture.json, which the runner's Go test wrote and which is frozen since P11, holds
 * the server to the runner's answers.
 *
 * WHAT THE RUNNER'S WRITER NEVER READ. Java, Kotlin, Scala, Python and SQL came to the index after P11 (contract
 * `repoOps.source`), so no Go writer ever cut a symbol of theirs out of a file and the frozen fixture has none: it is
 * unchanged, and the Go, Swift and TypeScript it holds are read as before. Where a symbol of those five is declared
 * (`wikiDocSymbolLine`) is the server's own reading, and the runner holds it another way: the Go test that writes
 * src/shared/src/wiki-plan-languages.fixture.json records the line each symbol of the runner's index is declared
 * on, and wiki-docs-writer.spec.ts finds every one of them on that line.
 */

// ── The contract's numbers and words ────────────────────────────────────────────────────────────

/** The whole system prompt each call carries (`wikiDocsBuildSystemPrompt`): the rest is in the prompt. */
export const WIKI_DOCS_BUILD_SYSTEM_PROMPT = "You are a technical writer for the repository of the wiki's space. You write only from the materials you are given, and invent no "
  + 'fact, name, number or path. Write in English; keep code names, paths and commands as they are. Output only what is asked for.';

/** What of the repository one piece carries (the sample sizes wiki_docs_build.go had). */
export const WIKI_DOC_PIECE_RULES = {
  docSectionChars: 4200,
  symbolChars: 3200,
  symbolLines: 70,
  commentLines: 25,
  fileHeadChars: 1800,
  fileHeadLines: 40,
  declsPerFile: 3,
  declChars: 2600,
  declLines: 50,
  filesPerDir: 4,
  contractChars: 2500,
} as const;

/** The section kinds whose material is the design documents and the code first. */
const MECHANISM_KINDS = new Set(['concepts', 'flow', 'interface', 'data', 'ops']);

const KIND_WORDS: Record<string, string> = {
  overview: 'overview', concepts: 'concepts', flow: 'flow', interface: 'interface', data: 'data and configuration', ops: 'operations',
  pitfalls: 'known pitfalls', decisions: 'decisions and reasons', conventions: 'conventions', other: 'other',
};

const WEIGHT_WORDS: Record<string, string> = {
  decision: 'decision', merge: 'merge record', output: 'command output', error: 'error', other: 'other',
};

/** `docs.dispositionActions`, in the order a section's line names them. */
const DISPOSITION_ACTIONS = ['adopt', 'merge', 'drop', 'over_cap', 'filtered'] as const;

// ── What the plan says ──────────────────────────────────────────────────────────────────────────

/** A section of the confirmed plan, as the writer reads it (`wikiDocsPlanSection`). */
export interface WikiDocsPlanSection {
  key: string;
  title: string;
  kind: string;
  covers: string;
  length: number;
  sources: {
    docs: Array<{ path: string; section: string | null }> | null;
    code: Array<{ path: string; symbols: string[] | null }> | null;
    contracts: Array<{ path: string }> | null;
    sessions: {
      projects: Array<{ id: string }> | null;
      since: string | null;
      until: string | null;
      keywords: string[] | null;
      anchorPaths: string[] | null;
      entryKinds: string[] | null;
      topics: string[] | null;
      evidence: string;
    } | null;
  };
}

/** A document of the confirmed plan (`wikiDocsPlanDoc`). */
export interface WikiDocsPlanDoc {
  slug: string;
  title: string;
  question: string;
  audience: string[] | null;
  sections: WikiDocsPlanSection[];
}

// ── Go's reading of text ────────────────────────────────────────────────────────────────────────

/** RE2's `\s`, which every Go pattern below means by it. */
const S = '[\\t\\n\\f\\r ]';

/** unicode.IsSpace. */
const GO_SPACE = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]$/u;

function isGoSpace(ch: string | undefined): boolean {
  return ch !== undefined && GO_SPACE.test(ch);
}

/** A text's characters, as Go's []rune holds them. */
function runesOf(text: string): string[] {
  return Array.from(text);
}

function runeCount(text: string): number {
  let n = 0;
  for (const _ of text) n += 1;
  return n;
}

/** strings.Trim(text, "`"). */
function trimBackticks(text: string): string {
  return text.replace(/^`+|`+$/gu, '');
}

/** regexp.QuoteMeta. */
function quoteMeta(text: string): string {
  return text.replace(/[\\.+*?()|[\]{}^$]/gu, (ch) => `\\${ch}`);
}

/** A Go struct for `goMarshal`: its fields in their declared order, an omitted field left out by the caller. */
class GoStruct {
  constructor(readonly fields: ReadonlyArray<readonly [string, unknown]>) {}
}

function goString(text: string): string {
  return JSON.stringify(text).replace(/[<>&\u007f\u2028\u2029]/gu, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** json.Marshal: a GoStruct's fields in order, an object's keys sorted by their bytes (a Go map). */
function goMarshal(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (value instanceof GoStruct) return `{${value.fields.map(([key, field]) => `${goString(key)}:${goMarshal(field)}`).join(',')}}`;
  if (typeof value === 'string') return goString(value);
  if (typeof value === 'number') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return `[${value.map((item) => goMarshal(item)).join(',')}]`;
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return `{${keys.map((key) => `${goString(key)}:${goMarshal(object[key])}`).join(',')}}`;
}

/** publicID: a uuid in its base62 spelling, anything else as it is. */
function publicId(id: string): string {
  return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u.test(id) ? uuidToBase62(id) : id;
}

function goSprintf(template: string, ...args: Array<string | number>): string {
  let next = 0;
  return template.replace(/%[sd]/gu, () => String(args[next++]));
}

// ── The material ────────────────────────────────────────────────────────────────────────────────

/** Lines (1-based, inclusive) of a repository piece, or characters (code points, end exclusive) of a record. */
export interface WikiDocRange {
  start: number;
  end: number;
}

/**
 * One piece of a section's material (`wikiDocPiece`): a design document's section, code, a contract, or a record
 * the server gathered. `action`, `into` and `reason` are what became of it; `handed`, whether the model saw it.
 */
export interface WikiDocPiece {
  id: string;
  kind: string;
  path: string;
  lines: WikiDocRange;
  section: string;
  symbol: string;
  ref: string;
  chars: WikiDocRange;
  text: string;
  record: WikiDocMaterialRecord | null;
  action: string;
  into: string;
  reason: string;
  handed: boolean;
}

/** A piece with nothing in it yet: Go's zero value of wikiDocPiece. */
export function wikiDocPiece(over: Partial<WikiDocPiece>): WikiDocPiece {
  return {
    id: '', kind: '', path: '', lines: { start: 0, end: 0 }, section: '', symbol: '', ref: '', chars: { start: 0, end: 0 },
    text: '', record: null, action: '', into: '', reason: '', handed: false, ...over,
  };
}

export function wikiDocIsRepoKind(kind: string): boolean {
  return kind === 'design_doc' || kind === 'code' || kind === 'contract';
}

/** Where a piece is, as its disposition names it: path#Lstart-end, or the record's id. */
export function wikiDocDispositionRef(piece: WikiDocPiece): string {
  return wikiDocIsRepoKind(piece.kind) ? `${piece.path}#L${piece.lines.start}-${piece.lines.end}` : piece.ref;
}

/** The project settlement card's message (contract `docs.build.templates`): the web composes it, nobody's words. */
const TEMPLATE_TURN = /^[\t\n\f\r ]*About [“"]/u;

/** Take out, by rule, what the model is never handed: the platform's template messages, and a text twice. */
export function wikiDocFilter(pieces: WikiDocPiece[]): void {
  const seen = new Map<string, string>();
  for (const piece of pieces) {
    if (piece.kind === 'turn' && TEMPLATE_TURN.test(piece.text) && piece.text.includes('Orbit has not recorded it done')) {
      piece.action = 'filtered';
      piece.reason = "a review template message the platform generated (a project's settlement card sends it), not the owner's words";
      continue;
    }
    const key = createHash('sha256').update(goTrimSpace(piece.text), 'utf8').digest('hex');
    const first = seen.get(key);
    if (first !== undefined) {
      piece.action = 'filtered';
      piece.reason = `the same original as ${first}: kept once`;
      continue;
    }
    seen.set(key, piece.id);
  }
}

/**
 * Keep what fits the section's cap (`docs.build.rules`), in the order its kind takes material: a mechanism's
 * documents and code first, the others' records first. The first piece is kept whatever its size. `first` — what a
 * follow job's press hands a section besides its own material (`docs.follow.material`) — is taken before all of it,
 * in its own order.
 */
export function wikiDocSelect(kind: string, pieces: WikiDocPiece[], first?: ReadonlySet<WikiDocPiece>): void {
  const order: Record<string, number> = MECHANISM_KINDS.has(kind) ? { D: 0, C: 1, K: 2, S: 3 } : { S: 0, D: 1, C: 2, K: 3 };
  const rank = (piece: WikiDocPiece): number => (first?.has(piece) ? -1 : order[piece.id.slice(0, 1)] ?? 0);
  const ranked = pieces.filter((piece) => piece.action === '');
  // Array.prototype.sort is stable, as sort.SliceStable is.
  ranked.sort((a, b) => rank(a) - rank(b));
  let total = 0;
  let kept = 0;
  for (const piece of ranked) {
    const size = runeCount(piece.text) + WIKI_DOC_BUILD_RULES.materialHeaderChars;
    if (kept > 0 && total + size > WIKI_DOC_BUILD_RULES.materialMaxChars) {
      piece.action = 'over_cap';
      piece.reason = `the section's material is full (at most ${WIKI_DOC_BUILD_RULES.materialMaxChars} characters): not handed to the model`;
      continue;
    }
    piece.handed = true;
    total += size;
    kept += 1;
  }
}

export function wikiDocHanded(pieces: readonly WikiDocPiece[]): WikiDocPiece[] {
  return pieces.filter((piece) => piece.handed);
}

/** A section's definition in the plan as the fingerprint takes it: its projects by id alone, spelled one way. */
export function wikiDocDefinition(section: WikiDocsPlanSection): Record<string, unknown> {
  const sources: Record<string, unknown> = {
    docs: section.sources.docs === null ? null : section.sources.docs.map((doc) => new GoStruct([['path', doc.path], ['section', doc.section]])),
    code: section.sources.code === null ? null : section.sources.code.map((code) => new GoStruct([['path', code.path], ['symbols', code.symbols]])),
    contracts: section.sources.contracts === null ? null : section.sources.contracts.map((contract) => new GoStruct([['path', contract.path]])),
    sessions: null,
  };
  const s = section.sources.sessions;
  if (s) {
    const projects = (s.projects ?? []).map((project) => publicId(project.id)).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    sources.sessions = {
      projects, since: s.since, until: s.until, keywords: s.keywords, anchorPaths: s.anchorPaths,
      entryKinds: s.entryKinds, topics: s.topics, evidence: s.evidence,
    };
  }
  return { title: section.title, kind: section.kind, covers: section.covers, length: section.length, sources };
}

function rangeStruct(range: WikiDocRange): GoStruct {
  return new GoStruct([['start', range.start], ['end', range.end]]);
}

/**
 * A section's materialSha256 (contract `docs.fingerprint`): its definition and every piece gathered for it, as
 * gathered — not the commit it was read at.
 */
export function wikiDocFingerprint(section: WikiDocsPlanSection, pieces: readonly WikiDocPiece[]): string {
  const parts = pieces.map((piece) => {
    const fields: Array<[string, unknown]> = [['kind', piece.kind]];
    if (wikiDocIsRepoKind(piece.kind)) {
      if (piece.path !== '') fields.push(['path', piece.path]);
      fields.push(['lines', rangeStruct(piece.lines)]);
      if (piece.section !== '') fields.push(['section', piece.section]);
      if (piece.symbol !== '') fields.push(['symbol', piece.symbol]);
    } else {
      const ref = publicId(piece.ref);
      if (ref !== '') fields.push(['ref', ref]);
      fields.push(['chars', rangeStruct(piece.chars)]);
      const via = piece.record?.via ? publicId(piece.record.via.entryId) : '';
      if (via !== '') fields.push(['via', via]);
    }
    fields.push(['text', piece.text]);
    return new GoStruct(fields);
  });
  return wikiDocDigest(withDiagram(section.kind, { definition: wikiDocDefinition(section), material: parts }));
}

/** An overview's fingerprint: its definition and the fingerprints of the sections it sums up, after this run. */
export function wikiDocOverviewFingerprint(section: WikiDocsPlanSection, doc: WikiDocsPlanDoc, index: number, fingerprints: readonly string[]): string {
  const parts: GoStruct[] = [];
  doc.sections.forEach((other, i) => {
    if (i === index || other.kind === 'overview') return;
    parts.push(new GoStruct([['key', other.key], ['fingerprint', fingerprints[i] ?? '']]));
  });
  return wikiDocDigest(withDiagram(section.kind, { definition: wikiDocDefinition(section), sections: parts }));
}

/**
 * A fingerprint's parts with the diagram rule's version beside them, for a section of a kind a diagram is offered to
 * (contract `docs.diagram.fingerprint`): a section written before the rule, or under an older one, is written again.
 */
function withDiagram(kind: string, parts: Record<string, unknown>): Record<string, unknown> {
  return wikiDocOffersDiagram(kind) ? { ...parts, diagram: WIKI_DOC_DIAGRAM_RULES.version } : parts;
}

/** Whether the prompt of a section of this kind offers it a diagram (contract `docs.diagram.rules.kinds`). */
export function wikiDocOffersDiagram(kind: string): boolean {
  return (WIKI_DOC_DIAGRAM_RULES.kinds as readonly string[]).includes(kind);
}

export function wikiDocDigest(value: unknown): string {
  return createHash('sha256').update(goMarshal(value), 'utf8').digest('hex');
}

/**
 * The words a section is about, to match declarations in a file it names without symbols: code spans and
 * identifiers in its title and covers, and the Chinese words of its title.
 */
export function wikiDocSectionWords(section: Pick<WikiDocsPlanSection, 'covers' | 'title'>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: string): void => {
    const word = goTrimSpace(raw);
    if (word !== '' && !seen.has(word)) {
      seen.add(word);
      out.push(word);
    }
  };
  const both = `${section.covers} ${section.title}`;
  for (const match of both.matchAll(/`([^`]+)`/gu)) add(match[1]);
  for (const match of both.matchAll(/[A-Za-z][A-Za-z0-9_]{3,}/gu)) add(match[0]);
  for (const match of section.title.matchAll(/\p{Script=Han}{2,4}/gu)) add(match[0]);
  return out;
}

// ── The repository at the commit ────────────────────────────────────────────────────────────────

/** One file as it was read at the commit: its text, and whether the read stopped short of its end. */
export interface WikiDocShown {
  text: string;
  /**
   * The read stopped at `repoOps.read.boundedChars`, the window a runner without the whole-file capability
   * gives: `text` is the file's first whole lines, not all of it. Something past them is not found here, and
   * says so, rather than being taken for something else.
   */
  cut: boolean;
}

/**
 * The checkout at the one commit a run reads (`wikiDocRepo`). `show` is `git show <sha>:<path>` — a directory
 * shows as git shows a tree, and a path that is neither but holds a wildcard as git shows a pathspec: an empty
 * file — and `under` is every file under a directory, in git's order.
 */
export interface WikiDocRepo {
  readonly sha: string;
  show(path: string): WikiDocShown | null;
  under(dir: string): string[];
}

export function wikiPlanDocPaths(docs: readonly WikiDocsPlanDoc[]): string[] {
  return [...new Set(docs.flatMap((doc) => doc.sections.flatMap((section) =>
    (section.sources.docs ?? []).map((source) => wikiDocCleanPath(source.path)).filter(Boolean))))];
}

/** A path as the plan writes it, the way the writer reads it: no space, no backticks, no leading ./. */
export function wikiDocCleanPath(path: string): string {
  return trimBackticks(goTrimSpace(path)).replace(/^\.\//u, '');
}

/** What a piece past the read's end is missing for: the window a runner without the whole-file capability gives. */
export const PAST_THE_READ = `(past the first ${WIKI_REPO_OPS.boundedChars} characters a read of the file gives)`;

/**
 * The repository's half of a section's material at the commit `repo` reads (`wikiDocRepoPieces`): its design
 * documents' sections, its code and its contracts, each numbered in its kind (D1, C1, K1), and what the commit
 * does not have.
 */
export function wikiDocRepoPieces(repo: WikiDocRepo, section: WikiDocsPlanSection): { pieces: WikiDocPiece[]; missing: string[] } {
  const pieces: WikiDocPiece[] = [];
  const missing: string[] = [];
  const count = new Map<string, number>();
  const add = (prefix: string, piece: WikiDocPiece): void => {
    const n = (count.get(prefix) ?? 0) + 1;
    count.set(prefix, n);
    piece.id = `${prefix}${n}`;
    pieces.push(piece);
  };
  const words = wikiDocSectionWords(section);
  for (const source of section.sources.docs ?? []) {
    const heading = source.section ?? '';
    const found = wikiDocDocSection(repo, source.path, heading);
    if (!found.piece) {
      missing.push(goTrimSpace(`${source.path} § ${heading}`) + (found.past ? ` ${PAST_THE_READ}` : ''));
      continue;
    }
    const piece = found.piece;
    const duplicate = pieces.some((other) => other.kind === 'design_doc' && other.path === piece.path && other.lines.start === piece.lines.start);
    if (!duplicate) add('D', piece);
  }
  for (const source of section.sources.code ?? []) {
    const got = wikiDocCodePieces(repo, source.path, source.symbols ?? [], words);
    missing.push(...got.missing);
    for (const piece of got.pieces) add('C', piece);
  }
  for (const source of section.sources.contracts ?? []) {
    const piece = wikiDocContract(repo, source.path);
    if (!piece) {
      missing.push(source.path);
      continue;
    }
    add('K', piece);
  }
  return { pieces, missing };
}

const HEADING_LINE = new RegExp(`^(#{1,6})${S}+([^\\n]*?)${S}*#*${S}*$`, 'u');
const FENCE_LINE = new RegExp(`^${S}*(\`\`\`+|~~~+)`, 'u');
const NUMBERED = new RegExp(`^${S}*§?${S}*(\\d+(?:\\.\\d+)*)\\b`, 'u');
const NORM_STRIP = /[`*_#§]/gu;
const NORM_LEAD = new RegExp(`^${S}*(\\d+(\\.\\d+)*)[.、)]?${S}*`, 'u');
const NORM_PUNCT = /[\t\n\f\r （）()：:，,。.、“”"'「」/\-—–]+/gu;

/** A heading as headings are matched (`wikiDocHeadingKey`): lowercase, its numbering and punctuation gone. */
export function wikiDocHeadingKey(text: string): string {
  return text.toLowerCase().replace(NORM_STRIP, '').replace(NORM_LEAD, '').replace(NORM_PUNCT, '');
}

/**
 * A design document's section (`docSection`): its heading's lines up to the next heading of the same or a higher
 * level, cut at a line to fit. With no section named, the document from its top.
 *
 * The heading named — by its words or its number — is taken before one whose words only contain the name or are
 * contained in it. In a file the read cut short only the first is looked for: a heading past the cut may be the
 * one named, and a near one before it would be the wrong section (`past` says so).
 */
export function wikiDocDocSection(repo: WikiDocRepo, path: string, section: string): { piece: WikiDocPiece | null; past: boolean } {
  const shown = repo.show(path);
  if (!shown) return { piece: null, past: false };
  const lines = shown.text.split('\n');
  const headings: Array<{ line: number; level: number; text: string }> = [];
  let fence = '';
  lines.forEach((line, i) => {
    const opened = FENCE_LINE.exec(line);
    if (opened) {
      fence = fence === '' ? opened[1].slice(0, 3) : '';
      return;
    }
    if (fence !== '') return;
    const heading = HEADING_LINE.exec(line);
    if (heading) headings.push({ line: i, level: heading[1].length, text: goTrimSpace(heading[2]) });
  });
  let start = 0;
  let level = 0;
  let title = path;
  if (headings.length > 0) title = headings[0].text;
  if (goTrimSpace(section) !== '') {
    const want = wikiDocHeadingKey(section);
    const number = NUMBERED.exec(section);
    const numbered = number ? new RegExp(`^${S}*§?${S}*${quoteMeta(number[1])}(?:[.\\t\\n\\f\\r :：、)]|$)`, 'u') : null;
    let found = false;
    for (let pass = 0; pass < (shown.cut ? 1 : 2) && !found; pass += 1) {
      for (const h of headings) {
        const key = wikiDocHeadingKey(h.text);
        const named = key === want || (numbered !== null && numbered.test(h.text));
        const near = (runeCount(want) >= 4 && key.includes(want)) || (runeCount(key) >= 4 && want.includes(key));
        if ((pass === 0 && named) || (pass === 1 && near)) {
          start = h.line;
          level = h.level;
          title = h.text;
          found = true;
          break;
        }
      }
    }
    if (!found) return { piece: null, past: shown.cut };
  }
  let end = lines.length;
  for (const h of headings) {
    if (h.line > start && (level === 0 || h.level <= level)) {
      end = h.line;
      break;
    }
  }
  while (end > start + 1 && goTrimSpace(lines[end - 1]) === '') end -= 1;
  const last = wikiDocFit(lines, start, end, WIKI_DOC_PIECE_RULES.docSectionChars);
  return {
    piece: wikiDocPiece({
      kind: 'design_doc', path: path.replace(/^\.\//u, ''), section: title,
      lines: { start: start + 1, end: last }, text: lines.slice(start, last).join('\n'),
    }),
    past: false,
  };
}

/** The last line (1-based, inclusive) of lines[start:end] that keeps the text within max characters — at least the first. */
export function wikiDocFit(lines: readonly string[], start: number, end: number, max: number): number {
  let total = 0;
  for (let i = start; i < end; i += 1) {
    total += runeCount(lines[i]) + 1;
    if (total > max && i > start) return i;
  }
  return end;
}

const COMMENT_LINE = new RegExp(`^${S}*(//|/\\*|\\*|///|#)`, 'u');
const SYMBOL_TAIL = new RegExp(`${S}*\\[[^\\n]*?\\]${S}*$`, 'u');
const SYMBOL_ARGS = /\([^\n]*\)$/u;

// ── A symbol's line in Java, Kotlin, Scala, Python and SQL ──────────────────────────────────────
//
// The index spells what a file of these declares as the runner's table reads it (contract `repoOps.source`;
// src/runner-go/wiki_plan_repo.go, whose patterns the ones below follow, each keyed by the name looked for). The
// runner had no writer left when they came, so nothing here ports one: the runner holds it by the line each symbol
// of its index is declared on (src/shared/src/wiki-plan-languages.fixture.json `lines`).

/** How a language's declarations read: a type's line, and a member's or a name of no type's — its function before its value. */
interface SymbolShape {
  type: (name: string) => string;
  member: (name: string) => string[];
  /** Kotlin's extension, which the index spells Receiver.name. */
  receiver?: (owner: string, name: string) => string;
}

/**
 * A line less the block comments that close on it, which the runner reads a declaration without: Java's
 * package-private note before a method. Read by hand and not by a pattern, which asks every opening of a line for
 * its end: a file may be one line of 2 MB (`WIKI_REPO_OPS.wholeFileBytes`), and one that opens comments it never
 * closes would be read from each of them to its end.
 */
function withoutInlineComments(line: string): string {
  let out = '';
  let at = 0;
  for (let open = line.indexOf('/*'); open >= 0; open = line.indexOf('/*', at)) {
    const close = line.indexOf('*/', open + 2);
    if (close < 0) break;
    out += `${line.slice(at, open)} `;
    at = close + 2;
  }
  return at === 0 ? line : out + line.slice(at);
}

const ANNOTATION = '@[\\w.:]+(?:\\([^)]*\\))?';
const TYPE_ARGS = '(?:<[^()=;]*>)?';

/** The modifiers a declaration starts with, annotations among them (`wikiPlanJavaMods` and its like). */
function modifiers(words: string): string {
  return `(?:(?:${ANNOTATION}|(?:${words})\\b)${S}*)*`;
}

const JAVA_MODS = modifiers('public|protected|private|abstract|static|final|sealed|non-sealed|strictfp|default|synchronized|native|transient|volatile');
/** A Java declaration up to its name; the words are what stands where a type would in a line that declares nothing (`wikiPlanJavaKeywords`). */
const JAVA_TYPED = `^${S}*${JAVA_MODS}(?:<[^()=;]*>${S}*)?`
  + '(?!(?:return|new|throw|else|case|assert|public|protected|private|abstract|static|final|default|synchronized|native|if|for|while|switch|catch|try|do|super|this)\\b)'
  + `[\\w.$]+${TYPE_ARGS}(?:\\[\\])*${S}+`;
const JAVA: SymbolShape = {
  type: (name) => `^${S}*${JAVA_MODS}(?:class|interface|enum|record|@interface)${S}+${name}\\b`,
  member: (name) => [`${JAVA_TYPED}${name}${S}*\\(`, `${JAVA_TYPED}${name}${S}*[=;]`],
};

const KOTLIN_MODS = modifiers('public|internal|private|protected|open|abstract|final|sealed|data|enum|annotation|inner|value|inline|expect|actual|external|override|suspend|operator|infix|tailrec|const|lateinit');
/** A Kotlin function or property up to its name, on the receiver given (`wikiPlanKotlinReceiver`: List<Foo>?, kotlin.String). */
function kotlinNamed(keyword: string, receiver: string): string {
  return `^${S}*${KOTLIN_MODS}${keyword}${S}+(?:<[^()=;]*>${S}*)?${receiver}`;
}
const KOTLIN_RECEIVER = `(?:[\\w.]+${TYPE_ARGS}\\??\\.)?`;
const KOTLIN: SymbolShape = {
  type: (name) => `^${S}*${KOTLIN_MODS}(?:class|(?:fun${S}+)?interface|object|typealias)${S}+${name}\\b`,
  member: (name) => [`${kotlinNamed('fun', KOTLIN_RECEIVER)}${name}${S}*\\(`, `${kotlinNamed('va[lr]', KOTLIN_RECEIVER)}${name}\\b`],
  receiver: (owner, name) => `${kotlinNamed('(?:fun|va[lr])', `(?:[\\w.]+\\.)?${owner}${TYPE_ARGS}\\??\\.`)}${name}\\b`,
};

const SCALA_MODS = `(?:(?:${ANNOTATION}|(?:private|protected)(?:\\[\\w+\\])?|(?:final|sealed|abstract|implicit|lazy|case|open|opaque|transparent|inline|override|package)\\b)${S}*)*`;
const SCALA: SymbolShape = {
  type: (name) => `^${S}*${SCALA_MODS}(?:class|trait|object|enum|type)${S}+${name}\\b`,
  member: (name) => [`^${S}*${SCALA_MODS}def${S}+${name}(?:${S}|[(\\[:=]|$)`, `^${S}*${SCALA_MODS}va[lr]${S}+${name}${S}*[:=]`],
};

const PYTHON: SymbolShape = {
  type: (name) => `^${S}*class${S}+${name}${S}*[:(]`,
  member: (name) => [`^${S}*(?:async${S}+)?def${S}+${name}${S}*\\(`, `^${S}*${name}${S}*(?::[^=]*)?=(?:[^=]|$)`],
};

/** A SQL name, quoted any of the ways a dialect quotes one (`wikiPlanSQLName`). */
const SQL_NAME = '(?:"[^"\\n]+"|`[^`\\n]+`|\\[[^\\]\\n]+\\]|[\\w$#@]+)';
/** A CREATE statement up to the name of what it creates (`wikiPlanSQLCreate`). */
const SQL_CREATE = '^[ \\t]*CREATE[ \\t]+(?:(?:OR[ \\t]+REPLACE|OR[ \\t]+ALTER|GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED|EXTERNAL|MATERIALIZED|UNIQUE|VIRTUAL|FULLTEXT|SPATIAL|CLUSTERED|NONCLUSTERED)[ \\t]+)*'
  + '(?:TABLE|VIEW|INDEX|FUNCTION|PROCEDURE)[ \\t]+(?:CONCURRENTLY[ \\t]+)?(?:IF[ \\t]+NOT[ \\t]+EXISTS[ \\t]+)?';

/** The first line from `from` on that the pattern reads, or -1. */
function firstLine(lines: readonly string[], pattern: string, from = 0, flags = 'u'): number {
  const re = new RegExp(pattern, flags);
  for (let i = from; i < lines.length; i += 1) {
    if (re.test(lines[i])) return i;
  }
  return -1;
}

/**
 * A symbol's line in a language of types and members. Type.member is looked for from the line that declares the
 * type: on that line itself — a record's component, a case class's parameter, a data class's property — then
 * below it; failing that, as an extension on that receiver; and a name alone wherever it is declared, a function
 * first when the symbol is spelled as one, `name()`.
 */
function shapedSymbolLine(shape: SymbolShape): (lines: readonly string[], parts: readonly string[], called: boolean) => number {
  return (raw, parts, called) => {
    const lines = raw.map(withoutInlineComments);
    const name = parts[parts.length - 1];
    const type = shape.type(name);
    const patterns = called ? [...shape.member(name), type] : [type, ...shape.member(name)];
    if (parts.length >= 2) {
      const owner = parts[parts.length - 2];
      const from = firstLine(lines, shape.type(owner));
      if (from >= 0) {
        if (new RegExp(`\\b${name}\\b`, 'u').test(lines[from])) return from;
        for (const pattern of [...shape.member(name), type]) {
          const at = firstLine(lines, pattern, from + 1);
          if (at >= 0) return at;
        }
      }
      if (shape.receiver) patterns.unshift(shape.receiver(owner, name));
    }
    for (const pattern of patterns) {
      const at = firstLine(lines, pattern);
      if (at >= 0) return at;
    }
    return -1;
  };
}

/**
 * The CREATE statement that names a table, a view, an index, a function or a procedure: by the name as the symbol
 * spells it, then by its last part alone — the index keeps a schema where the file writes one, and a plan may not.
 */
function sqlSymbolLine(lines: readonly string[], parts: readonly string[]): number {
  for (const named of parts.length > 1 ? [parts, parts.slice(-1)] : [parts]) {
    const name = named.map((part) => `["\`\\[]?${part}["\`\\]]?`).join('\\.');
    const at = firstLine(lines, `${SQL_CREATE}(?:${SQL_NAME}\\.)*${name}(?![\\w$#@.])`, 0, 'iu');
    if (at >= 0) return at;
  }
  return -1;
}

/** The languages the runner's table added, by the extension it keys them on (contract `repoOps.source.languages`). */
const SYMBOL_LINES = new Map<string, (lines: readonly string[], parts: readonly string[], called: boolean) => number>([
  ['.java', shapedSymbolLine(JAVA)], ['.kt', shapedSymbolLine(KOTLIN)], ['.kts', shapedSymbolLine(KOTLIN)],
  ['.scala', shapedSymbolLine(SCALA)], ['.py', shapedSymbolLine(PYTHON)], ['.sql', sqlSymbolLine],
]);

/**
 * The line (0-based) a symbol is defined on, or -1 (`wikiDocSymbolLine`): a Go method on its receiver type, a
 * TypeScript method in its class, a function, type, class, interface, const or var — and in Java, Kotlin, Scala,
 * Python and SQL, what the index lists of a file as the index spells it (`SYMBOL_LINES`).
 */
export function wikiDocSymbolLine(content: string, path: string, symbol: string): number {
  let s = trimBackticks(goTrimSpace(symbol)).replace(SYMBOL_TAIL, '');
  const called = SYMBOL_ARGS.test(s);
  s = goTrimSpace(s.replace(SYMBOL_ARGS, ''));
  if (s === '') return -1;
  const parts = s.split('.');
  const name = quoteMeta(parts[parts.length - 1]);
  const lines = content.split('\n');
  const listed = SYMBOL_LINES.get(path.slice(path.lastIndexOf('.')));
  if (listed) return listed(lines, parts.map(quoteMeta), called);
  const patterns: string[] = [];
  if (parts.length >= 2) {
    const owner = quoteMeta(parts[parts.length - 2]);
    if (path.endsWith('.go')) {
      patterns.push(`^func \\(\\w+ \\*?${owner}(?:\\[[^\\]]*\\])?\\) ${name}\\(`);
    } else {
      const klass = new RegExp(`\\b(class|struct|extension|enum|actor|interface)${S}+${owner}\\b`, 'u');
      const method = new RegExp(
        `^${S}+(?:@\\w+(?:\\([^)]*\\))?${S}+)*(?:public |private |protected |static |async |readonly |override |func |mutating |nonisolated |get |set )*`
          + `${name}${S}*[(<:=]`,
        'u',
      );
      for (let i = 0; i < lines.length; i += 1) {
        if (!klass.test(lines[i])) continue;
        for (let j = i + 1; j < lines.length && j < i + 4000; j += 1) {
          if (method.test(lines[j])) return j;
        }
        break;
      }
    }
  }
  if (path.endsWith('.go')) {
    patterns.push(`^func ${name}[\\[(]`, `^type ${name}\\b`, `^${S}*(?:const|var)${S}+${name}\\b`, `^\\t${name}${S}+=`);
  } else if (path.endsWith('.swift')) {
    patterns.push(`\\b(?:struct|class|enum|protocol|actor)${S}+${name}\\b`, `\\bfunc ${name}${S}*[(<]`);
  } else {
    patterns.push(
      `^export (?:default )?(?:abstract )?(?:async )?(?:function\\*?|class|interface|type|enum|const|let)${S}+${name}\\b`,
      `^(?:async )?(?:function\\*?|class|interface|type|enum|const|let)${S}+${name}\\b`,
      `^${S}+(?:public |protected |private |static |async |readonly |override )*${name}${S}*[(<]`,
    );
  }
  for (const pattern of patterns) {
    const re = new RegExp(pattern, 'u');
    for (let i = 0; i < lines.length; i += 1) {
      if (re.test(lines[i])) return i;
    }
  }
  return -1;
}

/**
 * A definition from line i (`wikiDocExtract`): the comment above it, then on until its braces close (or, with
 * none, a blank line), at most maxLines, cut at a line to fit maxChars. Answers its first and last line (1-based)
 * and its text.
 */
export function wikiDocExtract(content: string, i: number, maxLines: number, maxChars: number): { start: number; end: number; text: string } {
  const lines = content.split('\n');
  let start = i;
  while (start > 0 && start > i - WIKI_DOC_PIECE_RULES.commentLines && COMMENT_LINE.test(lines[start - 1])) start -= 1;
  let depth = 0;
  let end = i;
  let opened = false;
  for (let j = i; j < lines.length && j < i + maxLines; j += 1) {
    depth += countOf(lines[j], '{') - countOf(lines[j], '}');
    if (lines[j].includes('{')) opened = true;
    end = j;
    if (opened && depth <= 0) break;
    if (!opened && j > i && goTrimSpace(lines[j]) === '') break;
  }
  const last = wikiDocFit(lines, start, end + 1, maxChars);
  return { start: start + 1, end: last, text: lines.slice(start, last).join('\n') };
}

function countOf(text: string, ch: string): number {
  let n = 0;
  for (let at = text.indexOf(ch); at >= 0; at = text.indexOf(ch, at + 1)) n += 1;
  return n;
}

const DECLARATION = new RegExp(`^(?:export )?(?:async )?(?:func|function|class|type|interface|const|struct|enum)${S}+(?:\\(\\w+ \\*?\\w+\\) )?(\\w+)`, 'u');
const HEAD_LINE = new RegExp(`^${S}*(//|/\\*|\\*|package|import|#)`, 'u');

/**
 * What a code source names (`codePieces`): each symbol's definition; with no symbols, the file's head comment and
 * the declarations the section's words match; a directory, the first files under it.
 */
export function wikiDocCodePieces(repo: WikiDocRepo, rawPath: string, symbols: readonly string[], words: readonly string[]): { pieces: WikiDocPiece[]; missing: string[] } {
  const path = wikiDocCleanPath(rawPath);
  const shown = repo.show(path);
  if (!shown) {
    let files = repo.under(path);
    if (files.length === 0) return { pieces: [], missing: [`${path} (not at origin/main)`] };
    if (files.length > WIKI_DOC_PIECE_RULES.filesPerDir) files = files.slice(0, WIKI_DOC_PIECE_RULES.filesPerDir);
    const out: WikiDocPiece[] = [];
    const missing: string[] = [];
    for (const file of files) {
      const got = wikiDocCodePieces(repo, file, [], [...words, ...symbols]);
      out.push(...got.pieces);
      missing.push(...got.missing);
    }
    return { pieces: out, missing };
  }
  const content = shown.text;
  const out: WikiDocPiece[] = [];
  const missing: string[] = [];
  for (const symbol of symbols) {
    const i = wikiDocSymbolLine(content, path, symbol);
    if (i < 0) {
      missing.push(`${path} :: ${symbol}${shown.cut ? ` ${PAST_THE_READ}` : ''}`);
      continue;
    }
    const got = wikiDocExtract(content, i, WIKI_DOC_PIECE_RULES.symbolLines, WIKI_DOC_PIECE_RULES.symbolChars);
    out.push(wikiDocPiece({ kind: 'code', path, symbol, lines: { start: got.start, end: got.end }, text: got.text }));
  }
  if (symbols.length > 0) return { pieces: out, missing };
  const lines = content.split('\n');
  let head = 0;
  while (head < lines.length && head < WIKI_DOC_PIECE_RULES.fileHeadLines && (goTrimSpace(lines[head]) === '' || HEAD_LINE.test(lines[head]))) head += 1;
  if (head > 0) {
    const last = wikiDocFit(lines, 0, head, WIKI_DOC_PIECE_RULES.fileHeadChars);
    out.push(wikiDocPiece({ kind: 'code', path, lines: { start: 1, end: last }, text: lines.slice(0, last).join('\n') }));
  }
  const matched: Array<{ score: number; line: number }> = [];
  lines.forEach((line, i) => {
    if (!DECLARATION.test(line)) return;
    const window = lines.slice(Math.max(0, i - 6), i + 1).join('\n').toLowerCase();
    let score = 0;
    for (const word of words) {
      if (word !== '' && window.includes(word.toLowerCase())) score += 1;
    }
    if (score > 0) matched.push({ score, line: i });
  });
  matched.sort((a, b) => b.score - a.score);
  for (const [k, m] of matched.entries()) {
    if (k === WIKI_DOC_PIECE_RULES.declsPerFile) break;
    const got = wikiDocExtract(content, m.line, WIKI_DOC_PIECE_RULES.declLines, WIKI_DOC_PIECE_RULES.declChars);
    const name = DECLARATION.exec(lines[m.line])?.[1] ?? '';
    out.push(wikiDocPiece({ kind: 'code', path, symbol: name, lines: { start: got.start, end: got.end }, text: got.text }));
  }
  return { pieces: out, missing };
}

/** A contract file, cut at a line to fit (`contract`). */
export function wikiDocContract(repo: WikiDocRepo, rawPath: string): WikiDocPiece | null {
  const path = wikiDocCleanPath(rawPath);
  const shown = repo.show(path);
  if (!shown) return null;
  const lines = shown.text.split('\n');
  let end = lines.length;
  while (end > 1 && goTrimSpace(lines[end - 1]) === '') end -= 1;
  const last = wikiDocFit(lines, 0, end, WIKI_DOC_PIECE_RULES.contractChars);
  return wikiDocPiece({ kind: 'contract', path, lines: { start: 1, end: last }, text: lines.slice(0, last).join('\n') });
}

// ── Quotes, folded and found ────────────────────────────────────────────────────────────────────

/** The full-width punctuation a quote is compared as its ASCII counterpart (contract `docs.verification.normalization`). */
const PUNCTUATION: Readonly<Record<string, string>> = {
  '，': ',', '。': '.', '：': ':', '；': ';', '（': '(', '）': ')', '！': '!', '？': '?', '「': '"', '」': '"',
  '“': '"', '”': '"', '‘': "'", '’': "'", '、': ',', '『': '"', '』': '"', '【': '[', '】': ']', '—': '-', '–': '-',
};

const ESCAPABLE = '\\`*_{}[]()#+-.!|"';

/**
 * Fold runes[from:to] the way a quote is compared (`wikiDocFold`) — punctuation read as ASCII, ** __ and
 * backticks dropped, an escape read as what it escapes, whitespace dropped, and with skip the characters of each
 * line's leading comment marker — and answer, for each UTF-16 unit of the folded text, the rune it came from.
 *
 * The server's own `findQuote` (wiki-docs.ts) folds the same way but reads NFC first; this one reads the file as
 * it is, because the lines a quote is found at are counted in the file as it is.
 */
function fold(runes: readonly string[], from: number, to: number, skip: readonly boolean[] | null): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  for (let i = from; i < to; i += 1) {
    if (skip?.[i]) continue;
    let ch = runes[i];
    if (isGoSpace(ch) || ch === '`') continue;
    if ((ch === '*' || ch === '_') && i + 1 < to && runes[i + 1] === ch) {
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < to && ESCAPABLE.includes(runes[i + 1])) continue;
    ch = PUNCTUATION[ch] ?? ch;
    text += ch;
    for (let unit = 0; unit < ch.length; unit += 1) at.push(i);
  }
  return { text, at };
}

const COMMENT_MARKER = new RegExp(`^(?:/{2,3}|/\\*+|\\*+/?|#)${S}?`, 'u');

/** Each line's leading comment marker and the space after it (`wikiDocCommentSkips`). */
function commentSkips(runes: readonly string[]): boolean[] {
  const skip = new Array<boolean>(runes.length).fill(false);
  let lineStart = 0;
  while (lineStart <= runes.length) {
    let end = lineStart;
    while (end < runes.length && runes[end] !== '\n') end += 1;
    let first = lineStart;
    while (first < end && isGoSpace(runes[first])) first += 1;
    const limit = Math.min(first + 64, end);
    const marker = COMMENT_MARKER.exec(runes.slice(first, limit).join(''));
    if (marker && marker[0] !== '') {
      const length = runeCount(marker[0]);
      for (let k = first; k < first + length; k += 1) skip[k] = true;
    }
    lineStart = end + 1;
  }
  return skip;
}

/**
 * Where quote is in source (`wikiDocFind`), in runes [start, end), within runes[from:to]: one passage, folded,
 * first as it stands and then with each line's comment marker off; or null.
 */
export function wikiDocFind(source: readonly string[], quote: string, from: number, to: number): { start: number; end: number } | null {
  const quoteRunes = runesOf(quote);
  const needle = fold(quoteRunes, 0, quoteRunes.length, null).text;
  if (runeCount(needle) < WIKI_DOC_RULES.quoteMinChars) return null;
  const lo = Math.max(0, from);
  const hi = Math.min(source.length, to);
  if (lo >= hi) return null;
  for (const skip of [null, commentSkips(source)]) {
    const folded = fold(source, lo, hi, skip);
    const i = folded.text.indexOf(needle);
    if (i >= 0) return { start: folded.at[i], end: folded.at[i + needle.length - 1] + 1 };
  }
  return null;
}

/** The lines a quote is found at in a file (`wikiDocLocate`): within the lines it was taken from first, then anywhere. */
export function wikiDocLocate(content: string, quote: string, within: WikiDocRange | null): WikiDocRange | null {
  const runes = runesOf(content);
  const lineStarts = [0];
  runes.forEach((ch, i) => {
    if (ch === '\n') lineStarts.push(i + 1);
  });
  const lineOf = (at: number): number => {
    // sort.Search: the first k whose start is past `at` — the count of starts at or before it.
    let lo = 0;
    let hi = lineStarts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid] > at) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  const tries: Array<[number, number]> = [];
  if (within && within.start >= 1 && within.start <= lineStarts.length) {
    const from = lineStarts[within.start - 1];
    const to = within.end < lineStarts.length ? lineStarts[within.end] : runes.length;
    tries.push([from, to]);
  }
  tries.push([0, runes.length]);
  for (const [from, to] of tries) {
    const found = wikiDocFind(runes, quote, from, to);
    if (found) return { start: lineOf(found.start), end: lineOf(found.end - 1) };
  }
  return null;
}

/** The text of lines [start, end] of a file, cut to what an excerpt may hold (`wikiDocLines`). */
export function wikiDocLines(content: string, lines: WikiDocRange): string {
  const all = content.split('\n');
  if (lines.start < 1 || lines.start > all.length) return '';
  const end = Math.min(lines.end, all.length);
  return cutRunes(all.slice(lines.start - 1, end).join('\n'), WIKI_DOC_RULES.excerptMaxChars);
}

// ── The prompts ─────────────────────────────────────────────────────────────────────────────────

function kindWord(kind: string): string {
  return KIND_WORDS[kind] ?? kind;
}

// The four prompts, word for word as wiki_docs_build.go wrote them (its fmt.Sprintf templates) — but for the diagram
// offered since to the sections of some kinds (contract `docs.diagram`), an empty string for every other section.

const WIKI_DOC_MERGE_TEMPLATE = `# Task: the "merge" for the document «%s», section %d: combine the materials below into the "current state" this section is to write

## This section
Section %d «%s» (%s, about %d characters): %s

## Materials (D = a design document's section, C = code, K = a contract, all from origin/main; S = the original words of a session or another first-hand record, redacted)
%s

## Merge rules (set by the owner)
1. When several materials are about the same thing, combine them into one current state; a newer decision overrides an older one.
2. Weight of evidence: decision (the owner's own words and rulings, criterion revisions) > merge record (merge receipts, delivery comments) > command and test output > error text; within one weight, take the newest. An S material's header gives its weight and its date.
3. Not evidence: an agent's guesses ("probably", "I suspect", "my guess is"), statements later overturned, material unrelated to this section.
4. A section on a mechanism goes by the design documents and the code; session material only explains "why", "pitfalls" and "decisions". Where the code and a document disagree, the code on origin/main wins, and the disagreement goes into the current state.
5. A statement that was overturned stays out of the current state; if it explains why the design was once made that way, it may be written as "it used to be …, and was changed to …", naming both the old and the new material.

## Output format
First write what becomes of each material, one line a material, leaving none out:
<id> | adopt | <one sentence of reason>
<id> | merge into <id> | <one sentence of reason>
<id> | drop | <one sentence of reason>
Then write:
Current state:
- <one point, in one sentence> [<id>][<id>]
(3–8 points, each marked with the ids of the materials it rests on)
`;

const WIKI_DOC_WRITE_TEMPLATE = `# Task: write the document «%s», section %d

## This document
- The question the reader comes with: %s
- Written for: %s
- The whole document's outline:
%s

## This section
«%s» (%s, about %d characters): %s

## The current state after the merge (the result of the step before)
%s

## The materials you may use (cite only these, by the ids they have)
%s

## How to write
- Write coherent paragraphs of technical documentation: first what it is, then how it works and why. Do not list the materials one by one, and do not write phrases such as "the materials show" or "according to the session records".
- Every sentence that states a fact ends with the ids of the materials it rests on, such as [D1] or [C2][S3]. Paragraphs of decisions and reasons, known pitfalls, conventions and the like are marked sentence by sentence too, never only once at the end of the paragraph.
- A mechanism (concepts, flow, interface, data, operations) rests only on D/C/K materials; S materials only tell why, the known pitfalls and the decisions.
- An abbreviation or a number from a contract or a design document (such as RFC-7, §12 or G0–G6) is explained in half a sentence where it first appears, before it is used; if you cannot explain it, do not use the abbreviation, and say directly the thing it stands for.
- Transition and summary sentences may go without ids, but must not bring in a new fact the materials do not have (a new name, number, path or conclusion).
- Write no fact the materials do not have. Where materials conflict, write the current state, with a sentence on the change where one is needed.
- Code names, paths and commands go in backticks, written as in the original. About %d characters long.

%s## Quotes
After the body, on a line of its own, write "Quotes:", then a line of verbatim quote for each id the body uses: a short passage copied exactly from that material's original that supports your sentence (10–80 characters, not a character changed, not translated, not two places joined together, no ellipsis). Every id that appears in the body must have a line of quote.
[D1] "……"
[S3] "……"

## Output format
Output only what follows, with no preamble:
### %s
<body>

Quotes:
[id] "verbatim quote"
`;

const WIKI_DOC_OVERVIEW_TEMPLATE = `# Task: write the document «%s», section %d «%s» (the overview, about %d characters)

## This document
- The question the reader comes with: %s
- Written for: %s
- What this section sums up: %s

## The sections below, already written (the [F<n>] in their text are their footnotes)
%s

## Those footnotes' verbatim quotes
%s

## How to write
- In a paragraph or two, tell the reader what this document is about, how it works and what they will know once they have read it; point out the few most important things.
- Sum up only what the sections below already say, and bring in no new fact. Every sentence that states a fact ends with the [F<n>] the section below uses for that fact, using only the ids listed above.
- Write no empty phrases such as "this document will introduce".

%s## Output format
Output only what follows, with no preamble:
### %s
<body>
`;

const WIKI_DOC_QUOTE_REPAIR_TEMPLATE = `# Task: give the footnotes below their verbatim quotes

In the section you just wrote, the quotes for these ids were missing, or could not be found in their materials' originals. For each id, copy exactly from its material's original a passage that supports those sentences (10–80 characters, not a character changed, not translated, not two places joined together, no ellipsis).

%s

## Output format
One line an id, and only these:
[id] "verbatim quote"
`;


/**
 * What a section of a kind a diagram is offered to is told about it (contract `docs.diagram`), after how to write and
 * before the quotes: what the diagram may be, the flowchart the server reads, and the check it is kept by.
 */
export function wikiDocDiagramOffer(what: string): string {
  const words = WIKI_DOC_DIAGRAM_RULES.structureWords;
  return `## Diagram
${what} Leave it out when your sentences do not give enough for one. Put it in the body, after the paragraph it pictures, as a Mermaid flowchart in a fenced block:
\`\`\`mermaid
flowchart LR
  A["label"] --> B("label")
  B -->|"label"| C{"label"}
  subgraph G["label"]
    C
  end
\`\`\`
- Only \`flowchart LR\` or \`flowchart TB\`: nodes as \`id["label"]\`, \`id("label")\`, \`id[("label")]\` for a store or \`id{"label"}\` for a decision; links as \`-->\`, \`-.->\` or \`-->|"label"|\`; \`subgraph id["label"]\` … \`end\` to group parts. No styles, no classes, no other kind of diagram.
- Write the labels in the language your sentences are written in (Chinese sentences, Chinese labels), and take every word of a label from your sentences that carry ids (another ending of the same word, such as "claim" for "claims", is the same word, and so is a word inside a code name, such as "session" in \`sessionId\`); beyond those, a label may use only ${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}. A label with any other word of three letters or more drops the whole diagram. No ids inside the diagram.
- A dozen nodes or so, never more than ${WIKI_DOC_DIAGRAM_RULES.nodesMax}; each label a few words.

`;
}

/** The offer as a section's write prompt makes it, and as an overview's does. */
const SECTION_DIAGRAM = 'This section may carry one diagram where a picture makes it clearer: the steps of a flow and where it branches, or the parts and what connects them.';
const OVERVIEW_DIAGRAM = 'This overview may carry one diagram of the whole document: its main parts and what connects them, or its main flow.';

/**
 * A piece's first line as the model reads it (`wikiDocHeader`): what it is, where it is, and — a record — who said
 * it, when, with what weight, and the entry it came through.
 */
export function wikiDocHeader(piece: WikiDocPiece): string {
  switch (piece.kind) {
    case 'design_doc':
      return `[${piece.id}] design doc ${piece.path} § ${piece.section} (L${piece.lines.start}–L${piece.lines.end}, origin/main)`;
    case 'code':
      return `[${piece.id}] code ${piece.path}${piece.symbol !== '' ? ` · ${piece.symbol}` : ''} (L${piece.lines.start}–L${piece.lines.end}, origin/main)`;
    case 'contract':
      return `[${piece.id}] contract ${piece.path} (L${piece.lines.start}–L${piece.lines.end}, origin/main)`;
    default:
      break;
  }
  const record = piece.record;
  const who = wikiDocWho(piece);
  let when = '';
  let where = '';
  let project = '';
  let via = '';
  if (record) {
    // Go slices the first ten bytes; a timestamp is ASCII.
    if (record.at !== null && record.at.length >= 10) when = record.at.slice(0, 10);
    for (const name of [record.sessionTitle, record.taskTitle, record.notePath]) {
      if (name !== null && name !== undefined && name !== '') {
        where = cutRunes(name, 60);
        break;
      }
    }
    if (record.via) via = `, via entry «${record.via.title}»`;
    if (record.projectTitle !== null && record.projectTitle !== undefined && record.projectTitle !== '') project = ` (project «${cutRunes(record.projectTitle, 40)}»)`;
  }
  const weight = record && WEIGHT_WORDS[record.weight] !== undefined ? ` · weight: ${WEIGHT_WORDS[record.weight]}` : '';
  return `[${piece.id}] record · ${who} · ${when} · «${where}»${project}${via}${weight}`;
}

/** Who a record's words are (`wikiDocWho`). */
export function wikiDocWho(piece: WikiDocPiece): string {
  const record = piece.record;
  const label = record?.label ?? '';
  switch (piece.kind) {
    case 'turn':
      return record?.ownerWords ? "the owner's words" : 'session message';
    case 'event':
      switch (label) {
        case 'assistant':
          return 'agent reply';
        case 'thinking':
          return 'agent thinking';
        case 'tool_use':
          return 'agent tool call';
        case 'tool_result':
          return record?.weight === 'error' ? 'tool result (error)' : 'tool result';
        case 'error':
          return 'error';
        default:
          return `session event ${label}`;
      }
    case 'tool_call':
      return record?.weight === 'error' ? 'command output (error)' : 'command output';
    case 'task_comment':
      return record?.ownerWords ? 'owner comment' : 'agent delivery comment';
    case 'approval':
      return "the owner's answer";
    case 'owner_decision':
      return "the owner's decision";
    case 'merge_receipt':
      return 'merge receipt';
    case 'note':
      return 'imported note';
    case 'task':
      return 'task description';
    default:
      return piece.kind;
  }
}

function block(piece: WikiDocPiece): string {
  const body = piece.kind === 'code' ? `\`\`\`\n${piece.text}\n\`\`\`` : piece.text;
  return `${wikiDocHeader(piece)}\n${body}`;
}

function outline(doc: WikiDocsPlanDoc, current: number): string {
  return doc.sections
    .map((section, i) => `  ${i + 1}. ${section.title} (${kindWord(section.kind)}) — ${section.covers}${i === current ? '  ← this section' : ''}`)
    .join('\n');
}

function audience(doc: WikiDocsPlanDoc): string {
  return (doc.audience ?? []).join('; ');
}

/** Ask the model to merge the pieces it is handed into the section's current state, and to say what became of each. */
export function wikiDocMergePrompt(doc: WikiDocsPlanDoc, index: number, handed: readonly WikiDocPiece[]): string {
  const section = doc.sections[index];
  return goSprintf(
    WIKI_DOC_MERGE_TEMPLATE,
    doc.title, index + 1, index + 1, section.title, kindWord(section.kind), section.length, section.covers,
    handed.map((piece) => block(piece)).join('\n\n'),
  );
}

/** Ask the model to write the section from the pieces it kept, with a verbatim quote for every footnote it marks. */
export function wikiDocWritePrompt(doc: WikiDocsPlanDoc, index: number, state: readonly string[], used: readonly WikiDocPiece[]): string {
  const section = doc.sections[index];
  const stateText = state.length > 0 ? `- ${state.join('\n- ')}` : '(none)';
  const materials = used.length > 0
    ? used.map((piece) => block(piece)).join('\n\n')
    : "(No material is left after the merge. Write only a sentence or two on this document's boundaries, and state no new fact.)";
  return goSprintf(
    WIKI_DOC_WRITE_TEMPLATE,
    doc.title, index + 1, doc.question, audience(doc), outline(doc, index), section.title, kindWord(section.kind),
    section.length, section.covers, stateText, materials, section.length,
    wikiDocOffersDiagram(section.kind) ? wikiDocDiagramOffer(SECTION_DIAGRAM) : '', section.title,
  );
}

/** One footnote of the document's other sections, as the overview may cite it. */
export interface WikiDocOverviewNote {
  id: string;
  footnote: WikiDocFootnote;
}

/** Ask for the overview from the other sections as they are written. */
export function wikiDocOverviewPrompt(doc: WikiDocsPlanDoc, index: number, sections: readonly string[], notes: readonly WikiDocOverviewNote[]): string {
  const section = doc.sections[index];
  const quotes = notes.map((note) => `[${note.id}] ${note.footnote.quote !== null ? `"${note.footnote.quote}"` : '(no quote)'}`);
  return goSprintf(
    WIKI_DOC_OVERVIEW_TEMPLATE,
    doc.title, index + 1, section.title, section.length, doc.question, audience(doc), section.covers,
    sections.join('\n\n'), quotes.join('\n'), wikiDocOffersDiagram(section.kind) ? wikiDocDiagramOffer(OVERVIEW_DIAGRAM) : '', section.title,
  );
}

/** Ask once more for the quotes that were missing or not found in their originals. */
export function wikiDocQuoteRepairPrompt(draft: WikiDocDraft, ids: readonly string[], used: readonly WikiDocPiece[]): string {
  const byId = new Map(used.map((piece) => [piece.id, piece]));
  const parts = ids.map((id) => {
    const piece = byId.get(id);
    const sentences = wikiDocSentencesCiting(draft.body, id);
    return `## [${id}] marks these sentences:\n${sentences.join('\n')}\nThe material's original:\n${piece?.text ?? ''}`;
  });
  return goSprintf(WIKI_DOC_QUOTE_REPAIR_TEMPLATE, parts.join('\n\n'));
}

/** What a draft whose paragraphs marked only their last sentence is told when it is asked again. */
export function wikiDocEndOnlyNote(lonely: readonly string[]): string {
  return '\n\n## What was wrong with the last draft\nSome paragraphs of the last draft marked their ids only once, at the end, and the '
    + `sentences before that state facts carry none:\n- ${lonely.join('\n- ')}\nThis time, every sentence that states a fact ends with the ids `
    + 'it rests on itself.\n';
}

/**
 * Stricter-grounding rewrite prompt suffix when a freshly written document exceeds the 5% unsourced/unverified
 * threshold: names the offending sentences and instructs the model to drop every unverified claim.
 */
export function wikiDocStricterGroundingNote(
  offending: ReadonlyArray<{ status: string; text: string; newTokens?: readonly string[] }>,
): string {
  const lines = offending.slice(0, 20).map((sentence) => {
    const tokens = sentence.newTokens && sentence.newTokens.length > 0 ? ` (ungrounded tokens: ${sentence.newTokens.join(', ')})` : '';
    return `- [${sentence.status}] ${sentence.text}${tokens}`;
  });
  return '\n\n## Stricter grounding required\n'
    + 'The last draft pushed this document above the 5% unsourced/unverified threshold because these sentences lacked a verified verbatim quote from the supplied material:\n'
    + `${lines.join('\n')}\n`
    + 'Rewrite this section strictly from the supplied material alone:\n'
    + '- Drop every claim or sentence that cannot be directly backed by a verbatim quote from the supplied material.\n'
    + '- End every factual sentence with the material id(s) it rests on, and provide an exact verbatim quote for every cited id in the Quotes section.\n'
    + '- Do not carry forward or invent unverified claims.\n';
}

// ── Reading what the model wrote ────────────────────────────────────────────────────────────────

const DISPOSITION_LINE = new RegExp(
  `^${S}*[-*]?${S}*\\[?([A-Z]\\d{1,4})\\]?${S}*[|｜]${S}*([Aa]dopt|[Dd]rop|[Mm]erge${S}+into${S}*\\[?([A-Z]\\d{1,4})\\]?)${S}*(?:[|｜]${S}*([^\\n]*))?$`,
  'u',
);
const STATE_LINE = new RegExp(`^${S}*[Cc]urrent${S}+state${S}*[:：]`, 'u');
const BULLET = new RegExp(`^${S}*([-*•]|\\d+[.、])${S}*`, 'u');
const QUOTE_LINE = new RegExp(`^${S}*[-*]?${S}*[\\[【]([A-Z]\\d{1,4})[\\]】]${S}*[:：]?${S}*[「“"『]([^\\n]*)[」”"』]${S}*$`, 'u');
const QUOTES_START = new RegExp(`^${S}*\\**[Qq]uotes\\**${S}*[:：]${S}*$`, 'mu');
/**
 * A material marker: D, C, K and S name a section's pieces, F an overview's footnotes. Anything else in brackets is
 * the text's own ([P0], [x]) and is left as it is.
 */
const ID_MARKER = new RegExp(`[\\[【]${S}*([DCKSF]\\d{1,4}(?:${S}*[,，、]${S}*[DCKSF]\\d{1,4})*)${S}*[\\]】]`, 'gu');
const ID_MARKER_ONE = new RegExp(ID_MARKER.source, 'u');
const ID = /[DCKSF]\d{1,4}/gu;

/**
 * Read the merge's dispositions onto the pieces it was handed, and answer the state it wrote (`wikiDocApplyMerge`).
 * A piece it said nothing of is adopted; a merge into a piece that is not the section's, or into itself, is read as
 * an adoption.
 */
export function wikiDocApplyMerge(text: string, pieces: WikiDocPiece[]): string[] {
  const byId = new Map<string, WikiDocPiece>();
  for (const piece of pieces) if (piece.handed) byId.set(piece.id, piece);
  const state: string[] = [];
  let inState = false;
  const said = new Set<string>();
  for (const line of text.split('\n')) {
    if (STATE_LINE.test(line)) {
      inState = true;
      continue;
    }
    if (inState) {
      const rest = goTrimSpace(line.replace(BULLET, ''));
      if (BULLET.test(line) && rest !== '') state.push(rest);
      continue;
    }
    const m = DISPOSITION_LINE.exec(line);
    if (!m) continue;
    const piece = byId.get(m[1]);
    if (!piece || said.has(m[1])) continue;
    said.add(m[1]);
    let reason = goTrimSpace(m[4] ?? '');
    const action = m[2].toLowerCase();
    if (action === 'adopt') {
      piece.action = 'adopt';
    } else if (action === 'drop') {
      piece.action = 'drop';
    } else if (byId.has(m[3]) && m[3] !== piece.id) {
      piece.action = 'merge';
      piece.into = m[3];
    } else {
      piece.action = 'adopt';
      reason = goTrimSpace(`(the merge target ${m[3]} is no material handed to the model for this section: read as adopt) ${reason}`);
    }
    piece.reason = reason === '' ? 'the merge gave no reason' : reason;
  }
  for (const piece of byId.values()) {
    if (piece.action === '') {
      piece.action = 'adopt';
      piece.reason = 'the merge said nothing of this material: adopted and handed to the writing';
    }
  }
  return state;
}

/** What the model wrote: the body with its material markers, and the quotes it gave (`wikiDocDraft`). */
export interface WikiDocDraft {
  body: string;
  quotes: Map<string, string[]>;
}

/** The answer up to its quotes, its diagram's backticks taken out (`wikiDocDiagrams`). */
export function wikiDocBodyOf(text: string): string {
  const at = QUOTES_START.exec(text);
  return goTrimSpace(wikiDocDiagrams(at ? text.slice(0, at.index) : text, 'plain'));
}

/** A fenced block's first line when the block is a diagram (contract `docs.diagram`): its fence. */
const DIAGRAM_FENCE = /^[\t ]{0,3}(`{3,}|~{3,})[\t ]*mermaid\b/iu;

/**
 * A body with its diagrams as `diagrams` says. `out` leaves out each mermaid fence and what is in it. `plain` takes
 * the backticks out of the lines inside one: a backtick there is the diagram's own, and an odd number of them would
 * turn every marker after the diagram into code for `wikiDocRewriteMarkers` (the server takes them out of a label).
 */
export function wikiDocDiagrams(body: string, diagrams: 'out' | 'plain'): string {
  const out: string[] = [];
  let fence: string | null = null;
  let left = false;
  for (const line of body.split('\n')) {
    if (fence === null) {
      const opens = DIAGRAM_FENCE.exec(line);
      if (opens) fence = opens[1];
      if (!opens || diagrams === 'plain') out.push(line);
      else left = true;
      continue;
    }
    if (line.trim().startsWith(fence)) fence = null;
    if (diagrams === 'plain') out.push(fence === null ? line : line.replace(/`/gu, ''));
  }
  return left ? out.join('\n').replace(/\n{3,}/gu, '\n\n') : out.join('\n');
}

/** Drop a first line that is a heading: the plan names the section. */
export function wikiDocStripHeading(body: string): string {
  let lines = goTrimSpace(body).split('\n');
  if (lines.length > 0 && HEADING_LINE.test(goTrimSpace(lines[0]))) lines = lines.slice(1);
  return goTrimSpace(lines.join('\n'));
}

/** `[ID] 「quote」` lines. */
export function wikiDocParseQuotes(text: string): Map<string, string[]> {
  const quotes = new Map<string, string[]>();
  for (const line of text.split('\n')) {
    const m = QUOTE_LINE.exec(goTrimSpace(line));
    if (m && goTrimSpace(m[2]) !== '') quotes.set(m[1], [...(quotes.get(m[1]) ?? []), goTrimSpace(m[2])]);
  }
  return quotes;
}

export function wikiDocParseWritten(text: string): WikiDocDraft {
  const draft: WikiDocDraft = { body: wikiDocStripHeading(wikiDocBodyOf(text)), quotes: new Map() };
  const at = QUOTES_START.exec(text);
  if (at) draft.quotes = wikiDocParseQuotes(text.slice(at.index + at[0].length));
  return draft;
}

/**
 * Turn every material marker outside code spans — [D1], [C2][S3], [D1, S3], 【S1】 — into footnote numbers, by
 * name (`wikiDocRewriteMarkers`): an id `name` answers null for is dropped with its marker.
 */
export function wikiDocRewriteMarkers(body: string, name: (id: string) => number | null): string {
  const segments = body.split('`');
  for (let i = 0; i < segments.length; i += 2) {
    segments[i] = segments[i].replace(ID_MARKER, (_marker: string, inner: string) => {
      let out = '';
      for (const id of inner.match(ID) ?? []) {
        const n = name(id);
        if (n !== null) out += `[${n}]`;
      }
      return out;
    });
  }
  return segments.join('`');
}

// ── Footnotes ───────────────────────────────────────────────────────────────────────────────────

/**
 * One footnote of a section as a write carries it (contract `docs.schema`): a repository original with its path,
 * sha, lines and this run's own check; or a record by its id, which the server checks. Go's wikiDocFootnote, its
 * omitempty fields left out when empty. `found` is the writer's own finding of a record's quote in the text the
 * server handed out, and is never sent.
 */
export interface WikiDocFootnote {
  kind: string;
  path?: string;
  sha?: string;
  lines?: WikiDocRange | null;
  section?: string;
  symbol?: string;
  excerpt?: string;
  verified?: boolean | null;
  ref?: string;
  chars?: WikiDocRange | null;
  quote: string | null;
  viaEntryId?: string;
  found?: boolean;
}

/** A footnote as the write sends it: the contract's fields, the empty ones left out as Go's omitempty leaves them. */
export function wikiDocFootnoteWire(footnote: WikiDocFootnote): Record<string, unknown> {
  const out: Record<string, unknown> = { kind: footnote.kind };
  if (footnote.path) out.path = footnote.path;
  if (footnote.sha) out.sha = footnote.sha;
  if (footnote.lines) out.lines = { start: footnote.lines.start, end: footnote.lines.end };
  if (footnote.section) out.section = footnote.section;
  if (footnote.symbol) out.symbol = footnote.symbol;
  if (footnote.excerpt) out.excerpt = footnote.excerpt;
  if (footnote.verified !== undefined && footnote.verified !== null) out.verified = footnote.verified;
  if (footnote.ref) out.ref = footnote.ref;
  if (footnote.chars) out.chars = { start: footnote.chars.start, end: footnote.chars.end };
  out.quote = footnote.quote;
  if (footnote.viaEntryId) out.viaEntryId = footnote.viaEntryId;
  return out;
}

/** A section as this run wrote it — Markdown with [n], and its footnotes — for the overview to read. */
export interface WikiDocWrittenSection {
  markdown: string;
  footnotes: WikiDocFootnote[];
}

/** How a section's footnotes came out, for its run's report. */
export interface WikiDocFootnoteCounts {
  total: number;
  found: number;
  noQuote: number;
}

/**
 * One piece's footnote, with the first of its quotes that holds, or the first of them (`footnoteFor`): a
 * repository quote is looked for in the file at the commit (its lines the lines it is found at), a record's in
 * the text the server handed out.
 */
export function wikiDocFootnoteFor(repo: WikiDocRepo, piece: WikiDocPiece, quotes: readonly string[] | undefined): WikiDocFootnote {
  const candidates: string[] = [];
  for (const raw of quotes ?? []) {
    const quote = goTrimSpace(raw);
    if (quote !== '') candidates.push(cutRunes(quote, WIKI_DOC_RULES.quoteMaxChars));
  }
  const footnote: WikiDocFootnote = { kind: piece.kind, quote: null };
  if (piece.record?.via) footnote.viaEntryId = piece.record.via.entryId;
  if (wikiDocIsRepoKind(piece.kind)) {
    footnote.path = piece.path;
    footnote.sha = repo.sha;
    footnote.lines = { ...piece.lines };
    footnote.verified = false;
    footnote.section = piece.section;
    footnote.symbol = piece.symbol;
    footnote.excerpt = cutRunes(piece.text, WIKI_DOC_RULES.excerptMaxChars);
    const shown = repo.show(piece.path);
    for (const quote of candidates) {
      if (!shown) break;
      const found = wikiDocLocate(shown.text, quote, piece.lines);
      if (found) {
        footnote.quote = quote;
        footnote.verified = true;
        footnote.lines = found;
        footnote.excerpt = wikiDocLines(shown.text, found);
        return footnote;
      }
    }
    if (candidates.length > 0) footnote.quote = candidates[0];
    return footnote;
  }
  footnote.ref = piece.ref;
  footnote.chars = { ...piece.chars };
  const text = runesOf(piece.text);
  for (const quote of candidates) {
    if (wikiDocFind(text, quote, 0, text.length)) {
      footnote.quote = quote;
      footnote.found = true;
      return footnote;
    }
  }
  if (candidates.length > 0) footnote.quote = candidates[0];
  return footnote;
}

/**
 * The draft as the section a write carries (`footnotes`): the markers numbered by first appearance, each footnote
 * the piece it names with the first of its quotes that holds.
 */
export function wikiDocFootnotes(repo: WikiDocRepo, draft: WikiDocDraft, used: readonly WikiDocPiece[]): { section: WikiDocWrittenSection; counts: WikiDocFootnoteCounts } {
  const byId = new Map(used.map((piece) => [piece.id, piece]));
  // A list even when empty: a section with no footnote sends [] (docs.schemaNote), never null.
  const footnotes: WikiDocFootnote[] = [];
  const numberOf = new Map<string, number>();
  const markdown = wikiDocRewriteMarkers(draft.body, (id) => {
    const piece = byId.get(id);
    if (!piece) return null;
    const n = numberOf.get(id);
    if (n !== undefined) return n;
    if (footnotes.length >= WIKI_DOC_RULES.footnotesPerSection) return null;
    footnotes.push(wikiDocFootnoteFor(repo, piece, draft.quotes.get(id)));
    numberOf.set(id, footnotes.length);
    return footnotes.length;
  });
  const counts: WikiDocFootnoteCounts = { total: footnotes.length, found: 0, noQuote: 0 };
  for (const footnote of footnotes) {
    if (footnote.quote === null) counts.noQuote += 1;
    else if (footnote.verified === true) counts.found += 1;
    else if ((footnote.verified === undefined || footnote.verified === null) && footnote.found) counts.found += 1;
  }
  return { section: { markdown: cutRunes(markdown, WIKI_DOC_RULES.markdownMaxChars), footnotes }, counts };
}

/** The ids the body cites whose footnote has no quote that holds (`wikiDocUnfoundCitations`). */
export function wikiDocUnfoundCitations(draft: WikiDocDraft, section: WikiDocWrittenSection, used: readonly WikiDocPiece[]): string[] {
  const byId = new Set(used.map((piece) => piece.id));
  const cited: string[] = [];
  const seen = new Set<string>();
  wikiDocRewriteMarkers(draft.body, (id) => {
    if (byId.has(id) && !seen.has(id)) {
      seen.add(id);
      cited.push(id);
    }
    return null;
  });
  const out: string[] = [];
  for (const [k, id] of cited.entries()) {
    if (k >= section.footnotes.length) break;
    const footnote = section.footnotes[k];
    const holds = footnote.quote !== null
      && (footnote.verified === true || ((footnote.verified === undefined || footnote.verified === null) && footnote.found === true));
    if (!holds) out.push(id);
  }
  return out;
}

/** The body's sentences that carry id. */
export function wikiDocSentencesCiting(body: string, id: string): string[] {
  const marker = new RegExp(`[\\[【][^\\]】]*\\b${quoteMeta(id)}\\b[^\\]】]*[\\]】]`, 'u');
  const out: string[] = [];
  for (const line of body.split('\n')) {
    for (const sentence of wikiDocSentences(goTrimSpace(line))) {
      if (marker.test(sentence)) out.push(`- ${goTrimSpace(sentence)}`);
    }
  }
  return out.slice(0, 5);
}

/**
 * The paragraphs that mark only their last sentence while an earlier one states a fact (it carries a fact token):
 * each shown by its first sentence.
 */
export function wikiDocEndOnlyParagraphs(body: string): string[] {
  const out: string[] = [];
  for (const raw of body.split(new RegExp(`\\n${S}*\\n`, 'u'))) {
    const paragraph = goTrimSpace(raw);
    if (paragraph === '' || paragraph.startsWith('#') || paragraph.startsWith('```')) continue;
    const sentences = wikiDocSentences(collapseWhitespace(paragraph.split('\n').join(' ')));
    if (sentences.length < 2) continue;
    const marked = (sentence: string): boolean => ID_MARKER_ONE.test(sentence);
    if (!marked(sentences[sentences.length - 1])) continue;
    for (const sentence of sentences.slice(0, -1)) {
      if (!marked(sentence) && wikiDocFactTokens(sentence).length > 0) {
        out.push(cutRunes(goTrimSpace(sentences[0]), 80));
        break;
      }
    }
  }
  return out;
}

/** The units read Chinese as well as English: a sentence of a document written in Chinese still counts its facts. */
const FACT_TOKEN = /`[^`]+`|\b[A-Za-z_][A-Za-z0-9_./-]*[A-Za-z0-9_]\b|\d{2,}|\d+(?:\.\d+)?[\t\n\f\r ]*(?:秒|分钟|小时|天|个|条|次|%|ms|s|MB|KB)/gu;
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'not', 'are', 'can', 'its', 'but', 'via']);

/** A sentence's fact tokens (contract `docs.factTokens`), markers aside — Go's list, repeats and all. */
export function wikiDocFactTokens(sentence: string): string[] {
  const out: string[] = [];
  for (const match of sentence.replace(ID_MARKER, '').matchAll(FACT_TOKEN)) {
    const code = match[0].startsWith('`');
    const token = collapseWhitespace(trimBackticks(match[0])).split(' ').join('').toLowerCase();
    if (token === '') continue;
    if (!code && /^[a-z_]/u.test(token) && (Buffer.byteLength(token, 'utf8') < 3 || STOP_WORDS.has(token))) continue;
    out.push(token);
  }
  return out;
}

/** The section's material ledger as the write carries it (contract `docs.dispositions`). */
export function wikiDocDispositions(pieces: readonly WikiDocPiece[]): Array<{ material: string; kind: string; ref: string; action: string; into: string | null; reason: string }> {
  const out: Array<{ material: string; kind: string; ref: string; action: string; into: string | null; reason: string }> = [];
  for (const piece of pieces) {
    if (out.length === WIKI_DOC_RULES.dispositionsPerSection) break;
    const reason = cutRunes(goTrimSpace(piece.reason), WIKI_DOC_RULES.reasonMaxChars);
    out.push({
      material: piece.id,
      kind: piece.kind,
      ref: cutRunes(wikiDocDispositionRef(piece), 1000),
      action: piece.action,
      into: piece.action === 'merge' ? piece.into : null,
      reason: reason === '' ? '(no reason)' : reason,
    });
  }
  return out;
}

/** What became of a section's material, as its line says it: `3 adopt, 1 merge`. */
export function wikiDocActionLine(actions: Readonly<Record<string, number>>): string {
  return DISPOSITION_ACTIONS.filter((action) => (actions[action] ?? 0) > 0).map((action) => `${actions[action]} ${action}`).join(', ');
}

// ── The overview ────────────────────────────────────────────────────────────────────────────────

/** `GET …/docs/:slug` as far as an overview reads it: the sentences and their footnotes. */
export interface WikiDocViewForOverview {
  sections: Array<{
    key: string;
    written: boolean;
    blocks: Array<{
      kind: string;
      text?: string | null;
      sentences?: Array<{ text: string; notes: number[]; status?: string; newTokens?: string[] }>;
    }>;
  }>;
  footnotes: Array<{
    n: number;
    kind: string;
    quote: string | null;
    path: string | null;
    lineStart: number | null;
    lineEnd: number | null;
    section: string | null;
    symbol: string | null;
    recordId: string | null;
    charStart: number | null;
    charEnd: number | null;
    viaEntryId: string | null;
  }>;
}

const ARTICLE_MARKER = /\[(\d{1,3})\]/gu;

/**
 * What the overview is written from (`wikiDocOverviewMaterial`): each other section's text with its footnotes as
 * [F<n>], numbered across the document, the same original and quote once.
 */
export function wikiDocOverviewMaterial(
  doc: WikiDocsPlanDoc,
  index: number,
  written: ReadonlyArray<WikiDocWrittenSection | null>,
  view: WikiDocViewForOverview | null,
): { sections: string[]; notes: WikiDocOverviewNote[] } {
  const sections: string[] = [];
  const notes: WikiDocOverviewNote[] = [];
  const seen = new Map<string, string>();
  const name = (footnote: WikiDocFootnote): string => {
    const key = JSON.stringify([footnote.kind, footnote.path ?? '', footnote.lines ?? null, footnote.ref ?? '', footnote.chars ?? null, footnote.quote]);
    const known = seen.get(key);
    if (known !== undefined) return known;
    const id = `F${notes.length + 1}`;
    seen.set(key, id);
    notes.push({ id, footnote });
    return id;
  };
  const stored = new Map<string, number>();
  view?.sections.forEach((section, i) => stored.set(section.key, i));
  doc.sections.forEach((section, i) => {
    if (i === index || section.kind === 'overview') return;
    let text = '';
    const mine = written[i];
    if (mine) {
      // Its sentences: a diagram is no fact the overview may cite.
      text = wikiDocDiagrams(mine.markdown, 'out').replace(ARTICLE_MARKER, (_marker: string, digits: string) => {
        const n = Number(digits);
        if (n < 1 || n > mine.footnotes.length) return '';
        return `[${name(mine.footnotes[n - 1])}]`;
      });
    } else if (view && stored.has(section.key) && view.sections[stored.get(section.key)!].written) {
      const byN = new Map<number, WikiDocFootnote>();
      for (const footnote of view.footnotes) byN.set(footnote.n, wikiDocFootnoteFromView(footnote));
      let b = '';
      for (const one of view.sections[stored.get(section.key)!].blocks) {
        if (one.text !== undefined && one.text !== null && one.kind === 'heading') {
          b += `#### ${one.text}\n`;
          continue;
        }
        if (one.kind === 'code' || one.kind === 'diagram') continue;
        for (const sentence of one.sentences ?? []) {
          b += sentence.text;
          for (const n of sentence.notes) {
            const footnote = byN.get(n);
            if (footnote) b += `[${name(footnote)}]`;
          }
        }
        b += '\n\n';
      }
      text = goTrimSpace(b);
    }
    if (goTrimSpace(text) === '') return;
    sections.push(`[Section ${i + 1}: ${section.title}]\n${text}`);
  });
  return { sections, notes };
}

/** A stored footnote as a write carries it again (`wikiDocFootnoteFromView`). */
export function wikiDocFootnoteFromView(view: WikiDocViewForOverview['footnotes'][number]): WikiDocFootnote {
  const footnote: WikiDocFootnote = { kind: view.kind, quote: view.quote };
  if (view.viaEntryId) footnote.viaEntryId = view.viaEntryId;
  if (view.path !== null) {
    footnote.path = view.path;
    footnote.section = view.section ?? '';
    footnote.symbol = view.symbol ?? '';
    if (view.lineStart !== null && view.lineEnd !== null) footnote.lines = { start: view.lineStart, end: view.lineEnd };
    return footnote;
  }
  footnote.ref = view.recordId ?? '';
  if (view.charStart !== null && view.charEnd !== null) footnote.chars = { start: view.charStart, end: view.charEnd };
  return footnote;
}

/**
 * Look a repository footnote's quote up again at this run's commit (`recheckRepoFootnote`): the lines it is found at
 * now, or the lines it named, not found.
 */
export function wikiDocRecheckRepoFootnote(repo: WikiDocRepo, original: WikiDocFootnote): WikiDocFootnote {
  const footnote: WikiDocFootnote = { ...original, sha: repo.sha, verified: false };
  const shown = repo.show(footnote.path ?? '');
  if (!shown || footnote.quote === null) {
    if (!footnote.lines) footnote.lines = { start: 1, end: 1 };
    return footnote;
  }
  const found = wikiDocLocate(shown.text, footnote.quote, footnote.lines ?? null);
  if (found) {
    footnote.verified = true;
    footnote.lines = found;
    footnote.excerpt = wikiDocLines(shown.text, found);
  }
  if (!footnote.lines) footnote.lines = { start: 1, end: 1 };
  return footnote;
}

/**
 * The overview's [F<n>] as its own [n] (`overviewFootnotes`), each footnote the cited one as it stands — a
 * repository quote looked for again at this run's commit.
 */
export function wikiDocOverviewFootnotes(repo: WikiDocRepo, body: string, notes: readonly WikiDocOverviewNote[]): { markdown: string; footnotes: WikiDocFootnote[] } {
  const byId = new Map(notes.map((note) => [note.id, note.footnote]));
  const footnotes: WikiDocFootnote[] = [];
  const numberOf = new Map<string, number>();
  const markdown = wikiDocRewriteMarkers(body, (id) => {
    const cited = byId.get(id);
    if (!cited) return null;
    const n = numberOf.get(id);
    if (n !== undefined) return n;
    footnotes.push(wikiDocIsRepoKind(cited.kind) ? wikiDocRecheckRepoFootnote(repo, cited) : { ...cited });
    numberOf.set(id, footnotes.length);
    return footnotes.length;
  });
  return { markdown, footnotes };
}

// ── Sentences ───────────────────────────────────────────────────────────────────────────────────

/**
 * A line cut at 。！？, and at a full stop or an ASCII ? or ! followed by a space or the line's end, each sentence
 * keeping its markers — `wikiArticleSentences` (src/runner-go/wiki_articles.go), which the runner's build read by.
 */
export function wikiDocSentences(line: string): string[] {
  const out: string[] = [];
  const runes = runesOf(line);
  let current = '';
  let inCode = false;
  for (let i = 0; i < runes.length; i += 1) {
    const ch = runes[i];
    current += ch;
    if (ch === '`') {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const atBreak = i + 1 === runes.length || isGoSpace(runes[i + 1]);
    // An ASCII ? or ! after a space or another ? or ! is code left outside backticks (a ?? b).
    const ascii = (ch === '?' || ch === '!') && atBreak && i > 0 && !isGoSpace(runes[i - 1]) && runes[i - 1] !== '?' && runes[i - 1] !== '!';
    const ends = '。！？'.includes(ch) || (ch === '.' && atBreak) || ascii;
    if (!ends) continue;
    let j = i + 1;
    while (j < runes.length) {
      if ('」』"”’）)'.includes(runes[j])) {
        current += runes[j];
        j += 1;
        continue;
      }
      const lead = leadMarkerLength(runes, j);
      if (lead > 0) {
        current += runes.slice(j, j + lead).join('');
        j += lead;
        continue;
      }
      break;
    }
    out.push(current);
    current = '';
    i = j - 1;
  }
  if (goTrimSpace(current) !== '') out.push(current);
  return out;
}

/** How many runes from j `^\s*\[\d{1,3}\]` matches (RE2's \s), or 0. */
function leadMarkerLength(runes: readonly string[], j: number): number {
  let k = j;
  while (k < runes.length && ' \t\n\f\r'.includes(runes[k])) k += 1;
  if (runes[k] !== '[') return 0;
  let digits = 0;
  while (digits < 3 && k + 1 + digits < runes.length && /^[0-9]$/u.test(runes[k + 1 + digits])) digits += 1;
  if (digits === 0 || runes[k + 1 + digits] !== ']') return 0;
  return k + 2 + digits - j;
}
