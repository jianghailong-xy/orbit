import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  toUuid,
  WIKI_DOC_DIAGRAM_RULES,
  WIKI_DOC_DISPOSITION_ACTIONS,
  WIKI_DOC_FOOTNOTE_KINDS,
  WIKI_DOC_LEAD_RULES,
  WIKI_DOC_RECORD_KINDS,
  WIKI_DOC_REPO_KINDS,
  WIKI_DOC_RULES,
  WIKI_DOC_SCHEMA,
  WIKI_DOC_VERSIONS,
  WIKI_DOCS_AFFECTED_RULES,
  wikiChatWhere,
  wikiDocSentenceDiff,
  type WikiAnchorState,
  type WikiDocBlockKind,
  type WikiDocChangeRow,
  type WikiDocChanges,
  type WikiDocChecker,
  type WikiDocDisposition,
  type WikiDocDispositionAction,
  type WikiDocFootnoteKind,
  type WikiDocFootnoteView,
  type WikiDocRecordKind,
  type WikiDocRepoKind,
  type WikiDocRestoreResult,
  type WikiDocSchemaLevel,
  type WikiDocSectionChange,
  type WikiDocSectionStats,
  type WikiDocSectionVersions,
  type WikiDocSectionView,
  type WikiDocSentenceCounts,
  type WikiDocSentenceStatus,
  type WikiDocSentenceView,
  type WikiDocStatus,
  type WikiDocVerdict,
  type WikiDocVersionReason,
  type WikiDocVersionReasonKind,
  type WikiDocVersionReplacedBy,
  type WikiDocView,
  type WikiDocViaEntry,
  type WikiDocWithdrawReason,
  type WikiDocWriteResult,
  type WikiDocsDirectory,
  type WikiDocsIndex,
  type WikiDocsIndexItem,
  type WikiDocsPathWithdrawalResult,
  type WikiDocsWriterState,
  type WikiEntryKind,
  type WikiEntryStatus,
  type WikiFieldError,
  type WikiPlanSectionKind,
  type WikiSourceKind,
  type WikiTrust,
} from '@orbit/shared';
import { redactSecrets } from '../common/secret-redaction';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { markersOf, splitSentences, wikiRepoPath, withoutMarkers } from './wiki-articles';
import { parseDiagram } from './wiki-doc-diagram';
import { docWithdrawReason } from './wiki-doc-withdrawal';
import { withdrawDocSentencesByPath } from './wiki-docs-affected';
import { wikiDocsFollowLeftRows } from './wiki-docs-follow';
import { ownerEnvLiterals } from './wiki-dossier';
import { requireConfirmedPlan } from './wiki-plan';
import { WikiRefusalError, WikiService, type WikiPrincipal } from './wiki.service';

/**
 * The documents (criterion 9, revised 2026-09-28; contracts/wiki.contract.json `docs`, migration 0326):
 * a space's documents, written section by section from the plan its owner confirmed, every footnote
 * pointing at a first-hand original with its verbatim quote, and the entry it was found through kept
 * as the via entry.
 *
 * WHAT THE SERVER DECIDES. The model writes and the build gathers; this file decides what can be decided
 * without either. Which plan a document is written from (`requireConfirmedPlan`, and the version the
 * write names); whether a section needs writing at all (its material's fingerprint); what the body's
 * sentences are (`parseSectionBody`, the articles' cut); whether a record's quote is in the record
 * (`findQuote`, after reading it again and redacting it — the server's own check, never the writer's
 * word); and what each sentence therefore is (`classifyDoc`: sourced, transition, unsourced, unverified
 * or withdrawn) and whether the whole document needs review.
 *
 * WHAT IT TAKES ON TRUST. The repository: a design document, code or a contract exists only in a
 * checkout, which the server has none of. The writer checks those quotes in the files the space's runner read
 * at a sha and says so; the footnote is stored as that check at that sha, and one without a sha is refused.
 *
 * A VIEW. Nothing points at these tables: no source kind names them, so a document is never a source;
 * the push and the agent's search and get read `wiki_entry` and nothing else. The owner reads, on the
 * user door; the server's own jobs write (`assertWriter`).
 *
 * WHAT A REWRITE KEEPS (contract `docs.versions`, migration 0475). Every section a write replaces is kept as it
 * stood, with why it was replaced, in the write's own transaction (`store`), at most five a section; the owner
 * reads them sentence by sentence against what replaced them, and can put one back (`restore`), which is the
 * user door's one write to a document and keeps what it replaces the same way.
 *
 * NOT A SESSIONS OR PROJECTS DEPENDENCY: this reads the wiki's rows, the records a footnote names and
 * the titles a page shows, through Prisma, like the articles and the plan beside it.
 */

type Tx = Prisma.TransactionClient;

// ── The write, read ─────────────────────────────────────────────────────────────────────────────

const REPO_KINDS = new Set<string>(WIKI_DOC_REPO_KINDS);
const RECORD_KINDS = new Set<string>(WIKI_DOC_RECORD_KINDS);
const FOOTNOTE_KINDS = new Set<string>(WIKI_DOC_FOOTNOTE_KINDS);
const DISPOSITION_ACTIONS = new Set<string>(WIKI_DOC_DISPOSITION_ACTIONS);
/** A material's id in its section, as the writer gives it: `D1`, `C12`, `S3`. */
const MATERIAL_ID = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/u;
const HEX64 = /^[0-9a-f]{64}$/u;
const SHA = /^[0-9a-f]{7,64}$/u;
/** A full commit: what origin/main names, and what a section's `repoSha` is compared with. */
const COMMIT = /^[0-9a-f]{40}$/u;

interface RepoFootnote {
  repo: true;
  kind: WikiDocRepoKind;
  path: string;
  sha: string;
  lineStart: number;
  lineEnd: number;
  section: string | null;
  symbol: string | null;
  quote: string | null;
  excerpt: string | null;
  verified: boolean;
  viaEntryId: string | null;
}

interface RecordFootnote {
  repo: false;
  kind: WikiDocRecordKind;
  ref: string;
  chars: { start: number; end: number } | null;
  quote: string | null;
  viaEntryId: string | null;
}

type Footnote = RepoFootnote | RecordFootnote;

/** One section of a write, as the request carried it. */
interface SectionWrite {
  key: string;
  materialSha256: string;
  markdown: string;
  footnotes: Footnote[];
  /** What became of each piece of its material (contract `docs.dispositions`), as the write sent it. */
  dispositions: WikiDocDisposition[];
  /** Where it is in the request, for the errors that name it. */
  at: string;
}

interface DocWrite {
  planVersion: number;
  /** The origin/main commit the run read the repository at, kept with every section written. */
  repoSha: string;
  model: string | null;
  sections: SectionWrite[];
}

/** Characters, as code points: what every limit counts. */
function chars(text: string): number {
  return Array.from(text).length;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Every error a write has, collected rather than thrown at the first: the refusal names them all at once. */
class Problems {
  readonly list: WikiFieldError[] = [];

  fail(path: string, message: string): void {
    this.list.push({ path, message });
  }

  /** The keys of `value` the schema does not have at `level`, each named. */
  fields(value: Record<string, unknown>, path: string, level: WikiDocSchemaLevel): void {
    const known = new Set<string>(WIKI_DOC_SCHEMA[level]);
    for (const key of Object.keys(value)) {
      if (!known.has(key)) this.fail(path ? `${path}.${key}` : key, `${key} is not a field of ${level} (${WIKI_DOC_SCHEMA[level].join(', ')}): remove it`);
    }
  }

  text(value: unknown, path: string, max: number): string | null {
    if (typeof value !== 'string' || value.trim() === '') {
      this.fail(path, 'is required: a string that is not blank');
      return null;
    }
    if (chars(value) > max) this.fail(path, `is at most ${max} characters`);
    return value.trim();
  }

  optionalText(value: unknown, path: string, max: number): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') {
      this.fail(path, 'must be a string, or null');
      return null;
    }
    const text = value.trim();
    if (text === '') return null;
    if (chars(text) > max) this.fail(path, `is at most ${max} characters`);
    return text;
  }

  integer(value: unknown, path: string, min: number): number | null {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
      this.fail(path, `must be a whole number, ${min} or more`);
      return null;
    }
    return value;
  }

  range(value: unknown, path: string, level: 'lines' | 'chars'): { start: number; end: number } | null {
    if (!isObject(value)) {
      this.fail(path, level === 'lines' ? 'is required: { start, end }, 1-based and inclusive' : 'must be { start, end }, end exclusive, or null');
      return null;
    }
    this.fields(value, path, level);
    const start = this.integer(value.start, `${path}.start`, level === 'lines' ? 1 : 0);
    const end = this.integer(value.end, `${path}.end`, level === 'lines' ? 1 : 1);
    if (start === null || end === null) return null;
    if (level === 'lines' ? end < start : end <= start) {
      this.fail(`${path}.end`, level === 'lines' ? 'is the last line: not before start' : 'is where the range stops: after start');
      return null;
    }
    return { start, end };
  }
}

/** The plan version a write names, read before anything else: a stale write is refused as stale. */
function planVersionOf(body: unknown): number | null {
  const value = isObject(body) ? body.planVersion : undefined;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null;
}

/** The write's body, checked for shape against the schema and the confirmed plan's document. */
function parseWrite(body: unknown, planKeys: ReadonlySet<string>, slug: string, problems: Problems): DocWrite {
  const write: DocWrite = { planVersion: 0, repoSha: '', model: null, sections: [] };
  if (!isObject(body)) {
    problems.fail('', 'the body is an object: { planVersion, repoSha, model, sections }');
    return write;
  }
  problems.fields(body, '', 'write');
  write.planVersion = problems.integer(body.planVersion, 'planVersion', 1) ?? 0;
  const repoSha = typeof body.repoSha === 'string' ? body.repoSha.trim() : '';
  if (!COMMIT.test(repoSha)) {
    problems.fail('repoSha', 'is required: the default branch\'s commit the repository was read at, 40 lowercase hex characters (each section is kept with it)');
  }
  write.repoSha = repoSha;
  write.model = problems.optionalText(body.model, 'model', 200);
  const sections = body.sections;
  if (!Array.isArray(sections) || sections.length === 0 || sections.length > WIKI_DOC_RULES.sectionsPerWrite) {
    problems.fail('sections', `must hold 1 to ${WIKI_DOC_RULES.sectionsPerWrite} sections`);
    return write;
  }
  const seen = new Set<string>();
  sections.forEach((value, i) => {
    const at = `sections[${i}]`;
    if (!isObject(value)) {
      problems.fail(at, 'must be an object: { key, materialSha256, markdown, footnotes }');
      return;
    }
    problems.fields(value, at, 'section');
    const key = problems.text(value.key, `${at}.key`, 64);
    if (key !== null) {
      if (!planKeys.has(key)) {
        problems.fail(`${at}.key`, `${key} is not a section of document ${slug} in the confirmed plan (its sections: ${[...planKeys].join(', ')})`);
      } else if (seen.has(key)) {
        problems.fail(`${at}.key`, `section ${key} is written once per write`);
      }
      seen.add(key);
    }
    const material = typeof value.materialSha256 === 'string' ? value.materialSha256 : '';
    if (!HEX64.test(material)) problems.fail(`${at}.materialSha256`, 'is the fingerprint of the section\'s material: 64 lowercase hex characters');
    let markdown = '';
    if (typeof value.markdown !== 'string' || value.markdown.trim() === '') {
      problems.fail(`${at}.markdown`, 'is required: the section\'s body, not blank');
    } else if (chars(value.markdown) > WIKI_DOC_RULES.markdownMaxChars) {
      problems.fail(`${at}.markdown`, `is at most ${WIKI_DOC_RULES.markdownMaxChars} characters`);
    } else {
      markdown = value.markdown;
    }
    const footnotes: Footnote[] = [];
    if (!Array.isArray(value.footnotes) || value.footnotes.length > WIKI_DOC_RULES.footnotesPerSection) {
      problems.fail(`${at}.footnotes`, `must be a list of at most ${WIKI_DOC_RULES.footnotesPerSection} footnotes`);
    } else {
      value.footnotes.forEach((raw, j) => {
        const footnote = parseFootnote(raw, `${at}.footnotes[${j}]`, problems);
        if (footnote) footnotes.push(footnote);
      });
    }
    const dispositions = parseDispositions(value.dispositions, `${at}.dispositions`, problems);
    write.sections.push({ key: key ?? '', materialSha256: material, markdown, footnotes, dispositions, at });
  });
  return write;
}

/**
 * A section's material ledger (contract `docs.dispositions`): optional, at most
 * `rules.dispositionsPerSection`, every piece named once, a merge into another piece of the same ledger.
 */
function parseDispositions(value: unknown, at: string, problems: Problems): WikiDocDisposition[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > WIKI_DOC_RULES.dispositionsPerSection) {
    problems.fail(at, `must be a list of at most ${WIKI_DOC_RULES.dispositionsPerSection} dispositions`);
    return [];
  }
  const out: WikiDocDisposition[] = [];
  const named = new Set<string>();
  value.forEach((raw, i) => {
    const path = `${at}[${i}]`;
    if (!isObject(raw)) {
      problems.fail(path, 'must be an object: { material, kind, ref, action, into, reason }');
      return;
    }
    problems.fields(raw, path, 'disposition');
    const material = typeof raw.material === 'string' ? raw.material.trim() : '';
    if (!MATERIAL_ID.test(material)) problems.fail(`${path}.material`, 'is the id the build gave the material in its section: a letter, then up to 15 letters, digits, _ or -');
    else if (named.has(material)) problems.fail(`${path}.material`, `${material} is named twice: each piece of material has one disposition`);
    named.add(material);
    const kind = raw.kind;
    if (typeof kind !== 'string' || !FOOTNOTE_KINDS.has(kind)) problems.fail(`${path}.kind`, `must be one of ${WIKI_DOC_FOOTNOTE_KINDS.join(', ')}`);
    const ref = problems.text(raw.ref, `${path}.ref`, WIKI_DOC_RULES.textMaxChars);
    const action = raw.action;
    if (typeof action !== 'string' || !DISPOSITION_ACTIONS.has(action)) problems.fail(`${path}.action`, `must be one of ${WIKI_DOC_DISPOSITION_ACTIONS.join(', ')}`);
    let into: string | null = null;
    if (raw.into !== undefined && raw.into !== null) {
      if (typeof raw.into !== 'string' || !MATERIAL_ID.test(raw.into.trim())) problems.fail(`${path}.into`, 'must name a material of this section, or be null');
      else into = raw.into.trim();
    }
    if (action === 'merge' && into === null) problems.fail(`${path}.into`, 'is required for a merge: the material it was merged into');
    if (action !== 'merge' && into !== null) problems.fail(`${path}.into`, 'is only for a merge: null otherwise');
    if (into !== null && into === material) problems.fail(`${path}.into`, 'names the material itself: a piece is merged into another');
    const reason = problems.text(raw.reason, `${path}.reason`, WIKI_DOC_RULES.reasonMaxChars);
    if (MATERIAL_ID.test(material) && typeof kind === 'string' && FOOTNOTE_KINDS.has(kind) && ref !== null && typeof action === 'string'
      && DISPOSITION_ACTIONS.has(action) && reason !== null) {
      out.push({ material, kind: kind as WikiDocFootnoteKind, ref, action: action as WikiDocDispositionAction, into, reason });
    }
  });
  // A merge names another piece of the same ledger.
  value.forEach((raw, i) => {
    const into = isObject(raw) && typeof raw.into === 'string' ? raw.into.trim() : '';
    if (into !== '' && MATERIAL_ID.test(into) && !named.has(into)) {
      problems.fail(`${at}[${i}].into`, `${into} is not a material of this section's dispositions`);
    }
  });
  return out;
}

function parseFootnote(value: unknown, at: string, problems: Problems): Footnote | null {
  if (!isObject(value)) {
    problems.fail(at, 'must be an object');
    return null;
  }
  const kind = value.kind;
  if (typeof kind !== 'string' || (!REPO_KINDS.has(kind) && !RECORD_KINDS.has(kind))) {
    problems.fail(`${at}.kind`, `must be one of ${[...WIKI_DOC_REPO_KINDS, ...WIKI_DOC_RECORD_KINDS].join(', ')}`);
    return null;
  }
  let quote: string | null = null;
  if (value.quote !== undefined && value.quote !== null) {
    if (typeof value.quote !== 'string') problems.fail(`${at}.quote`, 'must be the verbatim quote, a string, or null');
    else if (chars(value.quote.trim()) > WIKI_DOC_RULES.quoteMaxChars) problems.fail(`${at}.quote`, `is at most ${WIKI_DOC_RULES.quoteMaxChars} characters`);
    else quote = value.quote.trim() === '' ? null : value.quote.trim();
  }
  let viaEntryId: string | null = null;
  if (value.viaEntryId !== undefined && value.viaEntryId !== null) {
    try {
      viaEntryId = toUuid(String(value.viaEntryId));
    } catch {
      problems.fail(`${at}.viaEntryId`, 'must name an entry of the space by its id');
    }
  }
  if (REPO_KINDS.has(kind)) {
    problems.fields(value, at, 'repoFootnote');
    const rawPath = problems.text(value.path, `${at}.path`, WIKI_DOC_RULES.textMaxChars);
    const path = rawPath === null ? null : wikiRepoPath(rawPath);
    if (path !== null && (path === '' || path.startsWith('/'))) problems.fail(`${at}.path`, 'is a path relative to the repository');
    const sha = typeof value.sha === 'string' ? value.sha.trim() : '';
    if (!SHA.test(sha)) {
      problems.fail(
        `${at}.sha`,
        'a repository footnote is pinned to the commit it was read at: sha is required, 7 to 64 lowercase hex characters (the server keeps no checkout, so it keeps the writer\'s check only at a sha)',
      );
    }
    const lines = problems.range(value.lines, `${at}.lines`, 'lines');
    if (typeof value.verified !== 'boolean') problems.fail(`${at}.verified`, 'is required: whether the writer found the quote in those lines at that sha');
    const section = problems.optionalText(value.section, `${at}.section`, WIKI_DOC_RULES.textMaxChars);
    const symbol = problems.optionalText(value.symbol, `${at}.symbol`, WIKI_DOC_RULES.textMaxChars);
    let excerpt: string | null = null;
    if (value.excerpt !== undefined && value.excerpt !== null) {
      if (typeof value.excerpt !== 'string') problems.fail(`${at}.excerpt`, 'must be the quoted lines as read, a string, or null');
      else if (chars(value.excerpt) > WIKI_DOC_RULES.excerptMaxChars) problems.fail(`${at}.excerpt`, `is at most ${WIKI_DOC_RULES.excerptMaxChars} characters`);
      else excerpt = value.excerpt.trim() === '' ? null : value.excerpt;
    }
    if (path === null || !SHA.test(sha) || lines === null || typeof value.verified !== 'boolean') return null;
    return {
      repo: true,
      kind: kind as WikiDocRepoKind,
      path,
      sha,
      lineStart: lines.start,
      lineEnd: lines.end,
      section,
      symbol,
      quote,
      excerpt,
      verified: value.verified,
      viaEntryId,
    };
  }
  problems.fields(value, at, 'recordFootnote');
  const ref = problems.text(value.ref, `${at}.ref`, WIKI_DOC_RULES.textMaxChars);
  const range = value.chars === undefined || value.chars === null ? null : problems.range(value.chars, `${at}.chars`, 'chars');
  if (ref === null) return null;
  return { repo: false, kind: kind as WikiDocRecordKind, ref, chars: range, quote, viaEntryId };
}

function invalid(errors: readonly WikiFieldError[]): WikiRefusalError {
  const listed = errors.slice(0, WIKI_DOC_RULES.errorsMax);
  return new WikiRefusalError({
    code: 'WIKI_DOC_INVALID',
    message:
      `The document write does not have the shape the contract gives it (docs.schema): ${errors.length} error${errors.length === 1 ? '' : 's'}`
        + (errors.length > listed.length ? `, the first ${listed.length} listed` : '')
        + '. Nothing was written; fix every one and send it again.',
    errors: listed,
  });
}

// ── A section's body: blocks and sentences ──────────────────────────────────────────────────────

/** One sentence as the body gives it: the block it is in, its text, and the footnotes (0-based) it names. */
export interface BodySentence {
  block: number;
  text: string;
  notes: number[];
}

/** A block as stored (`wiki_doc_section.blocks`): a heading's, a code block's or a diagram's text; sentences live apart. */
export interface BodyBlock {
  kind: WikiDocBlockKind;
  text?: string;
}

export interface SectionBody {
  blocks: BodyBlock[];
  sentences: BodySentence[];
  markersDropped: number;
  chars: number;
  /** Its diagram blocks, each with the texts it shows, for `keepSourcedDiagrams`. */
  diagrams: Array<{ block: number; labels: string[] }>;
  /** Mermaid blocks that were no diagram (contract `docs.diagram.syntax`), and diagrams the check took out. */
  diagramsDropped: number;
}

const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/u;
const FENCE = /^\s{0,3}(```|~~~)\s*([^\s`]*)/u;
const ITEM = /^\s{0,3}(?:[-*+]|\d{1,3}[.)、])\s+(.*)$/u;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/u;
const QUOTED = /^\s{0,3}>\s?(.*)$/u;

/**
 * A section's Markdown cut into blocks and sentences (contract `docs.markdown`). A first line that is a
 * heading is the section's own title — the plan names it — and is dropped. A fenced block is code and is
 * not checked, and one whose info string is mermaid is a diagram (`parseDiagram`) or, when it is not the
 * flowchart the contract reads, nothing; a heading line is a heading block; a list item is an item block,
 * which an indented line under it continues; the other lines up to a blank line are one paragraph. Paragraphs and items are cut
 * into sentences exactly as the articles are (`splitSentences`), so a ； ends nothing. A marker [n]
 * names footnote n of the section; one outside 1 to `footnotes` names none and is dropped.
 */
export function parseSectionBody(markdown: string, footnotes: number): SectionBody {
  const lines = markdown.replace(/\r\n?/gu, '\n').split('\n');
  let start = 0;
  while (start < lines.length && lines[start].trim() === '') start += 1;
  if (start < lines.length && HEADING.test(lines[start])) start += 1;

  const drafts: Array<{ kind: WikiDocBlockKind; text: string }> = [];
  let paragraph: string[] = [];
  let fence: { marker: string; kind: 'code' | 'diagram'; lines: string[] } | null = null;
  const flush = (): void => {
    if (paragraph.length > 0) drafts.push({ kind: 'paragraph', text: paragraph.join(' ') });
    paragraph = [];
  };
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence) {
      if (line.trim().startsWith(fence.marker)) {
        drafts.push({ kind: fence.kind, text: fence.lines.join('\n') });
        fence = null;
      } else {
        fence.lines.push(line);
      }
      continue;
    }
    const opens = FENCE.exec(line);
    if (opens) {
      flush();
      fence = { marker: opens[1], kind: opens[2].toLowerCase() === 'mermaid' ? 'diagram' : 'code', lines: [] };
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    if (RULE.test(line)) {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      drafts.push({ kind: 'heading', text: heading[2] });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      flush();
      drafts.push({ kind: 'item', text: item[1].trim() });
      continue;
    }
    const last = drafts[drafts.length - 1];
    if (paragraph.length === 0 && last?.kind === 'item' && /^\s/u.test(line)) {
      last.text = `${last.text} ${line.trim()}`;
      continue;
    }
    const quoted = QUOTED.exec(line);
    paragraph.push((quoted ? quoted[1] : line).trim());
  }
  if (fence) drafts.push({ kind: fence.kind, text: fence.lines.join('\n') });
  flush();

  const body: SectionBody = { blocks: [], sentences: [], markersDropped: 0, chars: 0, diagrams: [], diagramsDropped: 0 };
  for (const draft of drafts) {
    if (draft.kind === 'diagram') {
      const diagram = parseDiagram(draft.text);
      if (!diagram) {
        body.diagramsDropped += 1;
        continue;
      }
      body.diagrams.push({ block: body.blocks.length, labels: diagram.labels });
      body.blocks.push({ kind: 'diagram', text: diagram.source });
      continue;
    }
    if (draft.kind === 'code') {
      if (draft.text.trim() !== '') body.blocks.push({ kind: 'code', text: draft.text });
      continue;
    }
    if (draft.kind === 'heading') {
      body.markersDropped += markersOf(draft.text).length;
      const text = withoutMarkers(draft.text).replace(/^\*\*(.*)\*\*$/u, '$1').trim();
      if (text !== '') body.blocks.push({ kind: 'heading', text });
      continue;
    }
    const block = body.blocks.length;
    let kept = 0;
    for (const piece of splitSentences(draft.text)) {
      const marks = markersOf(piece);
      const text = withoutMarkers(piece);
      // A run of markers with nothing around them is not a sentence anybody wrote.
      if (!/[\p{L}\p{N}]/u.test(text)) {
        body.markersDropped += marks.length;
        continue;
      }
      const notes: number[] = [];
      for (const n of marks) {
        if (n < 1 || n > footnotes) {
          body.markersDropped += 1;
          continue;
        }
        if (!notes.includes(n - 1)) notes.push(n - 1);
      }
      body.sentences.push({ block, text, notes });
      body.chars += chars(text);
      kept += 1;
    }
    if (kept > 0) body.blocks.push({ kind: draft.kind });
  }
  return body;
}

/**
 * A fact token as a diagram's check compares it (contract `docs.diagram.check`): a word of letters without its
 * ending — -ies and -ied read as -i, then -ing, -ed, -es or -s, then a last -e, and a last -y read as -i — so
 * "stored", "stores" and "store" are one word, and so are "retried" and "retry". A code name, a path or a number is
 * compared as it is.
 */
export function diagramWord(token: string): string {
  if (!/^[a-z]{3,}$/u.test(token)) return token;
  let word = token;
  if (/i(?:es|ed)$/u.test(word) && word.length > 4) word = `${word.slice(0, -3)}i`;
  else if (word.endsWith('ing') && word.length > 5) word = word.slice(0, -3);
  else if (word.endsWith('ed') && word.length > 4) word = word.slice(0, -2);
  else if (word.endsWith('es') && word.length > 4) word = word.slice(0, -2);
  else if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) word = word.slice(0, -1);
  if (word.endsWith('e')) word = word.slice(0, -1);
  if (word.endsWith('y')) word = `${word.slice(0, -1)}i`;
  return word;
}

/**
 * The words inside a text's fact tokens (contract `docs.diagram.check`), lowercased: a code name, a path or a compound
 * read word by word, so `sessionId` gives session, and `wiki-worker` gives wiki and worker. Words of letters alone: a
 * number stays what its whole token says.
 */
export function diagramNameWords(text: string): string[] {
  const out = new Set<string>();
  for (const [token] of text.matchAll(FACT_TOKEN)) {
    const spaced = token.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').replace(/([A-Z])([A-Z][a-z])/gu, '$1 $2');
    for (const word of spaced.split(/[^A-Za-z]+/u)) if (word.length >= 3) out.add(word.toLowerCase());
  }
  return [...out];
}

/**
 * A section's diagrams kept as far as the document's verified text goes (contract `docs.diagram.check`): one whose every
 * label's fact tokens are, ending aside (`diagramWord`), among those of the section's sentences that carry a verified
 * footnote — `verified[i]` for the section's footnote i — or of `sources`, what the rest of the document verified, or
 * the words inside either (`diagramNameWords`), or are a flowchart's own words; the first that is, as `perSection`
 * allows. A label's own code name is compared whole, so one made of a source's parts is not found. Every other diagram
 * is taken out with its block, the sentences after it moving up a block.
 */
export function keepSourcedDiagrams(body: SectionBody, verified: readonly boolean[], sources: readonly string[]): SectionBody {
  if (body.diagrams.length === 0) return body;
  const known = new Set<string>(WIKI_DOC_DIAGRAM_RULES.structureWords.map(diagramWord));
  const read = (text: string): void => {
    for (const token of [...factTokens(text), ...diagramNameWords(text)]) known.add(diagramWord(token));
  };
  for (const sentence of body.sentences) if (sentence.notes.some((n) => verified[n])) read(sentence.text);
  for (const text of sources) read(text);
  const dropped = new Set<number>();
  let kept = 0;
  for (const diagram of body.diagrams) {
    const sourced = diagram.labels.every((label) => factTokens(label).every((token) => known.has(diagramWord(token))));
    if (sourced && kept < WIKI_DOC_DIAGRAM_RULES.perSection) kept += 1;
    else dropped.add(diagram.block);
  }
  if (dropped.size === 0) return body;
  const moved = new Map<number, number>();
  body.blocks.forEach((_, b) => {
    if (!dropped.has(b)) moved.set(b, moved.size);
  });
  return {
    ...body,
    blocks: body.blocks.filter((_, b) => !dropped.has(b)),
    sentences: body.sentences.map((sentence) => ({ ...sentence, block: moved.get(sentence.block)! })),
    diagrams: body.diagrams.filter((diagram) => !dropped.has(diagram.block)).map((diagram) => ({ ...diagram, block: moved.get(diagram.block)! })),
    diagramsDropped: body.diagramsDropped + dropped.size,
  };
}

// ── Quotes: folded, then found ──────────────────────────────────────────────────────────────────

/** Full-width punctuation read as its ASCII counterpart (contract `docs.verification.normalization`). */
const QUOTE_PUNCTUATION: Readonly<Record<string, string>> = {
  '，': ',',
  '。': '.',
  '：': ':',
  '；': ';',
  '（': '(',
  '）': ')',
  '！': '!',
  '？': '?',
  '「': '"',
  '」': '"',
  '“': '"',
  '”': '"',
  '‘': "'",
  '’': "'",
  '、': ',',
  '『': '"',
  '』': '"',
  '【': '[',
  '】': ']',
  '—': '-',
  '–': '-',
};

/** The characters a Markdown escape stands for. */
const ESCAPABLE = new Set(['\\', '`', '*', '_', '{', '}', '[', ']', '(', ')', '#', '+', '-', '.', '!', '|', '"']);

/** A text folded for comparison, and for each UTF-16 unit of it the code point of the source it came from. */
interface Folded {
  text: string;
  at: number[];
}

/**
 * Fold `chars[from, to)` the way a quote is compared: punctuation read as ASCII, `**`, `__` and backticks
 * dropped, an escape read as what it escapes, whitespace dropped — and, with `skip`, the characters a
 * leading comment marker is made of.
 */
function fold(chars: readonly string[], from: number, to: number, skip: readonly boolean[] | null): Folded {
  let text = '';
  const at: number[] = [];
  for (let i = from; i < to; i += 1) {
    if (skip?.[i]) continue;
    const ch = chars[i];
    if (/\s/u.test(ch) || ch === '`') continue;
    if ((ch === '*' || ch === '_') && i + 1 < to && chars[i + 1] === ch) {
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < to && ESCAPABLE.has(chars[i + 1])) continue;
    const out = QUOTE_PUNCTUATION[ch] ?? ch;
    text += out;
    for (let unit = 0; unit < out.length; unit += 1) at.push(i);
  }
  return { text, at };
}

/** The characters of each line's leading comment marker (`//`, `///`, `/*`, `*`, `*\/`, `#`) and the space after it. */
function commentMarkers(chars: readonly string[]): boolean[] {
  const skip = new Array<boolean>(chars.length).fill(false);
  let lineStart = 0;
  while (lineStart <= chars.length) {
    let end = lineStart;
    while (end < chars.length && chars[end] !== '\n') end += 1;
    let first = lineStart;
    while (first < end && /\s/u.test(chars[first])) first += 1;
    const marker = /^(?:\/{2,3}|\/\*+|\*+\/?|#)\s?/u.exec(chars.slice(first, Math.min(end, first + 64)).join(''));
    if (marker) {
      const length = Array.from(marker[0]).length;
      for (let k = first; k < first + length; k += 1) skip[k] = true;
    }
    lineStart = end + 1;
  }
  return skip;
}

/** A quote folded, as it is looked for. */
export function foldQuote(quote: string): string {
  const chars = Array.from(quote.normalize('NFC'));
  return fold(chars, 0, chars.length, null).text;
}

/**
 * Where `quote` is in `source`, in code points of the NFC form of `source`, or null (contract
 * `docs.verification`): both folded, the source once as it is and once with each line's leading comment
 * marker off. One passage or nothing — an ellipsis is not a gap, a translation or a paraphrase is not the
 * words, and two passages joined as one are found only where they stand together. `within` narrows the
 * search to that range of the source. A quote that folds to fewer than `rules.quoteMinChars` characters
 * would be found anywhere, so it is found nowhere.
 */
export function findQuote(source: string, quote: string, within: { start: number; end: number } | null = null): { start: number; end: number } | null {
  const needle = foldQuote(quote);
  if (chars(needle) < WIKI_DOC_RULES.quoteMinChars) return null;
  const points = Array.from(source.normalize('NFC'));
  const from = within ? Math.max(0, within.start) : 0;
  const to = within ? Math.min(points.length, within.end) : points.length;
  if (from >= to) return null;
  for (const skip of [null, commentMarkers(points)]) {
    const folded = fold(points, from, to, skip);
    const i = folded.text.indexOf(needle);
    if (i >= 0) return { start: folded.at[i], end: folded.at[i + needle.length - 1] + 1 };
  }
  return null;
}

// ── Fact tokens and the sentences' statuses ────────────────────────────────────────────────────

/** Code spans, ASCII identifiers and paths, numbers of two or more digits, numbers with a unit — in that order. */
const FACT_TOKEN = /`[^`]+`|\b[A-Za-z_][A-Za-z0-9_./-]*[A-Za-z0-9_]\b|\d{2,}|\d+(?:\.\d+)?\s*(?:秒|分钟|小时|天|个|条|次|%|ms|s|MB|KB)/gu;
/** English words too common to be a fact. */
const STOP = new Set(['the', 'and', 'for', 'with', 'not', 'are', 'can', 'its', 'but', 'via']);

/** A text's fact tokens (contract `docs.factTokens`), lowercased with whitespace dropped. */
export function factTokens(text: string): string[] {
  const out = new Set<string>();
  for (const match of text.matchAll(FACT_TOKEN)) {
    const raw = match[0];
    const code = raw.startsWith('`');
    const token = (code ? raw.slice(1, -1) : raw).replace(/\s+/gu, '').toLowerCase();
    if (token === '') continue;
    if (!code && /^[a-z_]/u.test(token) && (token.length < 3 || STOP.has(token))) continue;
    out.add(token);
  }
  return [...out];
}

/** A sentence as the whole document's classification reads it. */
export interface Judged {
  text: string;
  /** Carries at least one footnote. */
  marked: boolean;
  status: WikiDocSentenceStatus;
  newTokens: string[];
}

/**
 * The statuses of a document's sentences (contract `docs.classification`). A sentence with footnotes
 * keeps what its footnotes made it (sourced, unverified, withdrawn); one without is a transition when
 * every fact token in it is among those of the document's sourced sentences and headings, and unsourced
 * otherwise. Decided over the whole document at once, so a transition in one section answers to what
 * the others say. Changes `sentences` in place.
 */
export function classifyDoc(headings: readonly string[], sentences: Judged[]): void {
  const known = new Set<string>();
  for (const heading of headings) for (const token of factTokens(heading)) known.add(token);
  for (const sentence of sentences) {
    if (sentence.status === 'sourced') for (const token of factTokens(sentence.text)) known.add(token);
  }
  for (const sentence of sentences) {
    if (sentence.marked || sentence.status === 'withdrawn') continue;
    const fresh = factTokens(sentence.text).filter((token) => !known.has(token));
    sentence.status = fresh.length === 0 ? 'transition' : 'unsourced';
    sentence.newTokens = fresh.sort();
  }
}

export function countSentences(statuses: readonly WikiDocSentenceStatus[]): WikiDocSentenceCounts {
  const counts: WikiDocSentenceCounts = { sentences: statuses.length, sourced: 0, transition: 0, unsourced: 0, unverified: 0, withdrawn: 0 };
  for (const status of statuses) counts[status] += 1;
  return counts;
}

/** The unsourced and unverified sentences' share of all of them. */
export function unsourcedShare(counts: WikiDocSentenceCounts): number {
  return counts.sentences === 0 ? 0 : (counts.unsourced + counts.unverified) / counts.sentences;
}

/** More than `rules.needsReviewAbove` of the sentences unsourced or unverified: the whole document needs review. */
export function docStatusOf(counts: WikiDocSentenceCounts): WikiDocStatus {
  // In whole numbers, so 5% exactly never tips over on a rounding.
  const percent = Math.round(WIKI_DOC_RULES.needsReviewAbove * 100);
  return (counts.unsourced + counts.unverified) * 100 > percent * counts.sentences ? 'needs_review' : 'ok';
}

// ── Records: where they are ─────────────────────────────────────────────────────────────────────

/** What the page links a record's footnote to (`wiki_doc_footnote.locator`, contract `docs.links`). */
interface RecordLink {
  sessionId?: string;
  seq?: number;
  at?: string;
  label?: string;
  taskId?: string;
  projectId?: string;
  path?: string;
  /**
   * The transcript row a link opens at when it is not the footnote's ref: a tool call named by its tool_use id opens
   * at its tool_use event, since a session's deep link takes a record's id.
   */
  recordId?: string;
}

type RecordReader = Pick<
  Prisma.TransactionClient,
  'conversationTurn' | 'runEvent' | 'task' | 'taskComment' | 'approval' | 'sessionMergeReceipt' | 'projectBlocker' | 'wikiNote'
>;

/**
 * Where one of the account's records is, for the page's link (contract `docs.links`): the session a turn,
 * an event, a tool call, an approval or a merge receipt is in — with the record's id, the pair a session's
 * deep link needs — a turn's or an event's number in it, a comment's task, an owner decision's project, a
 * note's path, and when and what it is. Its words are read through the one reader a record has
 * (`WikiService.sourceText`), not here.
 */
function toolCallLink(record: { sessionId: string | null; call?: { name: string; startedAt: Date | null; useEventId: string | null } }): RecordLink {
  if (!record.call || record.sessionId === null) return {};
  return {
    sessionId: record.sessionId,
    label: record.call.name,
    ...(record.call.startedAt ? { at: record.call.startedAt.toISOString() } : {}),
    ...(record.call.useEventId ? { recordId: record.call.useEventId } : {}),
  };
}

async function recordLink(db: RecordReader, ownerId: string, kind: WikiDocRecordKind, id: string): Promise<RecordLink> {
  const ownSession = { session: { ownerId } };
  switch (kind) {
    case 'turn': {
      const turn = await db.conversationTurn.findFirst({ where: { id, ...ownSession }, select: { sessionId: true, seq: true, kind: true, createdAt: true } });
      return turn ? { sessionId: turn.sessionId, seq: turn.seq, at: turn.createdAt.toISOString(), label: turn.kind } : {};
    }
    case 'event': {
      const event = await db.runEvent.findFirst({ where: { id, ...ownSession }, select: { sessionId: true, seq: true, type: true, createdAt: true } });
      return event ? { sessionId: event.sessionId, seq: event.seq, at: event.createdAt.toISOString(), label: event.type } : {};
    }
    case 'tool_call':
      // Read with its words, by `sourceText` (`toolCallLink`).
      return {};
    case 'task': {
      const task = await db.task.findFirst({ where: { id, ownerId }, select: { createdAt: true } });
      return task ? { taskId: id, at: task.createdAt.toISOString() } : {};
    }
    case 'task_comment': {
      const comment = await db.taskComment.findFirst({ where: { id, task: { ownerId } }, select: { taskId: true, authorType: true, createdAt: true } });
      return comment ? { taskId: comment.taskId, at: comment.createdAt.toISOString(), label: comment.authorType } : {};
    }
    case 'approval': {
      const approval = await db.approval.findFirst({ where: { id, ...ownSession }, select: { sessionId: true, toolName: true, createdAt: true } });
      return approval ? { sessionId: approval.sessionId, at: approval.createdAt.toISOString(), label: approval.toolName } : {};
    }
    case 'merge_receipt': {
      const receipt = await db.sessionMergeReceipt.findFirst({ where: { id, ownerId }, select: { sessionId: true, taskId: true, result: true, createdAt: true } });
      return receipt
        ? { sessionId: receipt.sessionId, at: receipt.createdAt.toISOString(), label: receipt.result, ...(receipt.taskId ? { taskId: receipt.taskId } : {}) }
        : {};
    }
    case 'owner_decision': {
      const blocker = await db.projectBlocker.findFirst({ where: { id, project: { ownerId } }, select: { projectId: true, kind: true, resolvedAt: true } });
      return blocker ? { projectId: blocker.projectId, label: blocker.kind, ...(blocker.resolvedAt ? { at: blocker.resolvedAt.toISOString() } : {}) } : {};
    }
    case 'note': {
      const note = await db.wikiNote.findFirst({ where: { id, ownerId }, select: { path: true, createdAt: true } });
      return note ? { path: note.path, at: note.createdAt.toISOString() } : {};
    }
    default:
      return {};
  }
}

// ── The service ─────────────────────────────────────────────────────────────────────────────────

/** A footnote as it is about to be stored. */
interface FootnoteRow {
  kind: WikiDocFootnoteKind;
  ref: string;
  sha: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  charStart: number | null;
  charEnd: number | null;
  locator: Record<string, unknown>;
  quote: string | null;
  excerpt: string | null;
  verdict: WikiDocVerdict;
  checkedBy: WikiDocChecker;
  viaEntryId: string | null;
}

/** A section as it is about to be stored: its body, its footnotes checked, its sentences' first statuses. */
interface PreparedSection {
  key: string;
  planSectionId: string;
  materialSha256: string;
  dispositions: WikiDocDisposition[];
  blocks: BodyBlock[];
  /** `withdrawn`: a sentence a restored version kept withdrawn, which stays so (only a restore brings one). */
  sentences: Array<BodySentence & { status: WikiDocSentenceStatus; newTokens: string[]; withdrawn?: KeptWithdrawal | null }>;
  footnotes: FootnoteRow[];
  stats: WikiDocSectionStats;
}

// ── Versions (contract `docs.versions`, migration 0475) ─────────────────────────────────────────

/**
 * Why a write replaces the sections it replaces (contract `docs.versions.reasons`): what each version it keeps says
 * it was replaced for, and by which job. Every writer states its own — a maintenance run, a build of a plan version,
 * a follow job for a session's merge or a landing into main (with the title and the commit), or for a chat's press
 * (with the chat's title). The owner's restore is the writer's own (`WikiDocs.restore`) and no caller's to name.
 */
export type WikiDocWriteCause =
  | { reason: 'maintenance'; jobId: string; forceRewrite?: boolean }
  | { reason: 'build'; jobId: string; planVersion: number; forceRewrite?: boolean }
  | { reason: 'merge' | 'landing'; jobId: string; title: string; sha: string; forceRewrite?: boolean }
  /**
   * A chat's press (`docs.follow.triggers.press`). `draftIds` names the cards that asked for the section when nothing
   * else did: the write is skipped once every one of them is undone (`store`, contract `chat.presses.undo`).
   */
  | { reason: 'chat'; jobId: string; title: string; draftIds?: readonly string[]; forceRewrite?: boolean };

/** What a version says replaced it: a writer's cause, or the owner's restore of another version. */
type VersionCause = WikiDocWriteCause | { reason: 'restore'; versionId: string };

/** A withdrawal as a version keeps a withdrawn sentence's. */
interface KeptWithdrawal {
  at: string;
  entryId: string | null;
  path: string | null;
  reason: WikiDocWithdrawReason;
}

/** A sentence as a version keeps it (`wiki_doc_section_version.sentences`): `notes` are places in its `footnotes`. */
interface KeptSentence {
  block: number;
  text: string;
  status: WikiDocSentenceStatus;
  notes: number[];
  newTokens: string[];
  withdrawn: KeptWithdrawal | null;
}

/** A section's blocks, sentences and footnotes as they stood: what a version keeps of it. */
interface KeptSection {
  blocks: BodyBlock[];
  sentences: KeptSentence[];
  footnotes: FootnoteRow[];
}

/** The owner's restore, as the transaction writes it: the version, and the section's fields as it kept them. */
interface Restoring {
  versionId: string;
  repoSha: string;
  model: string | null;
  generatedAt: Date;
  materialSha256: string;
  kept: KeptSection;
}

/** A stored section's sentences and footnotes, as `standingSections` reads them. */
const KEPT_SELECT = {
  id: true,
  blocks: true,
  sentences: {
    orderBy: { position: 'asc' },
    select: {
      block: true,
      text: true,
      status: true,
      newTokens: true,
      withdrawnAt: true,
      withdrawnEntryId: true,
      withdrawnPath: true,
      withdrawnReason: true,
      footnotes: {
        orderBy: { position: 'asc' },
        select: {
          kind: true,
          ref: true,
          sha: true,
          lineStart: true,
          lineEnd: true,
          charStart: true,
          charEnd: true,
          locator: true,
          quote: true,
          excerpt: true,
          verdict: true,
          checkedBy: true,
          viaEntryId: true,
        },
      },
    },
  },
} satisfies Prisma.WikiDocSectionSelect;

/**
 * Sections as they stand, as a version keeps them (contract `docs.versions.row`): their blocks, their sentences in
 * order, and their footnotes, each one once — a sentence's `notes` are the places of its own, in its order, so the
 * rows it had come back as they were.
 */
async function standingSections(db: Pick<Tx, 'wikiDocSection'>, ownerId: string, ids: readonly string[]): Promise<Map<string, KeptSection>> {
  if (ids.length === 0) return new Map();
  const rows = await db.wikiDocSection.findMany({ where: { ownerId, id: { in: [...ids] } }, select: KEPT_SELECT });
  return new Map(rows.map((row) => {
    const footnotes: FootnoteRow[] = [];
    const placeOf = new Map<string, number>();
    const sentences = row.sentences.map((sentence): KeptSentence => ({
      block: sentence.block,
      text: sentence.text,
      status: sentence.status as WikiDocSentenceStatus,
      notes: sentence.footnotes.map((footnote) => {
        const kept: FootnoteRow = {
          kind: footnote.kind as WikiDocFootnoteKind,
          ref: footnote.ref,
          sha: footnote.sha,
          lineStart: footnote.lineStart,
          lineEnd: footnote.lineEnd,
          charStart: footnote.charStart,
          charEnd: footnote.charEnd,
          locator: (footnote.locator ?? {}) as Record<string, unknown>,
          quote: footnote.quote,
          excerpt: footnote.excerpt,
          verdict: footnote.verdict as WikiDocVerdict,
          checkedBy: footnote.checkedBy as WikiDocChecker,
          viaEntryId: footnote.viaEntryId,
        };
        const same = canonical(kept);
        let at = placeOf.get(same);
        if (at === undefined) {
          at = footnotes.length;
          placeOf.set(same, at);
          footnotes.push(kept);
        }
        return at;
      }),
      newTokens: sentence.newTokens,
      withdrawn: sentence.withdrawnAt
        ? {
          at: sentence.withdrawnAt.toISOString(),
          entryId: sentence.withdrawnEntryId,
          path: sentence.withdrawnPath,
          reason: sentence.withdrawnReason as WikiDocWithdrawReason,
        }
        : null,
    }));
    return [row.id, { blocks: (row.blocks as unknown as BodyBlock[]) ?? [], sentences, footnotes }];
  }));
}

/**
 * What a restore compares a section with a version by (contract `docs.versions.restore`): its blocks, each sentence's
 * block, text and footnotes, its fingerprint and its commit — what a version holds. Not what a write derives from the
 * document and the entries around the section (statuses, new tokens, withdrawals, staleness): writing the version
 * again would derive those from them as they are now, so they say nothing about whether it already stands.
 */
function restoreIdentity(kept: KeptSection, materialSha256: string, repoSha: string): string {
  return canonical({
    blocks: kept.blocks,
    sentences: kept.sentences.map((sentence) => ({
      block: sentence.block,
      text: sentence.text,
      footnotes: sentence.notes.map((n) => kept.footnotes[n] ?? null),
    })),
    materialSha256,
    repoSha,
  });
}

/** A value as JSON with every object's keys sorted: two that say the same thing read the same, however they were stored. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The text of a kept section's sentences, in order: what `wikiDocSentenceDiff` compares. */
function keptTexts(sentences: unknown): string[] {
  return ((sentences as KeptSentence[] | null) ?? []).map((sentence) => sentence.text);
}

/** A cut title, as `reason_title` holds it: at most 500 characters, never blank. */
function reasonTitle(title: string): string {
  const text = Array.from(title.trim()).slice(0, 500).join('').trim();
  if (text === '') throw new Error('a merge, a landing or a chat names the title the section was written again for, and this one is blank');
  return text;
}

/** A version's reason and what replaced it, as its columns hold them. */
function causeColumns(cause: VersionCause): {
  reason: WikiDocVersionReasonKind;
  reasonTitle: string | null;
  reasonSha: string | null;
  reasonPlanVersion: number | null;
  jobId: string | null;
  restoredVersionId: string | null;
} {
  const none = { reasonTitle: null, reasonSha: null, reasonPlanVersion: null, jobId: null, restoredVersionId: null };
  switch (cause.reason) {
    case 'maintenance':
      return { ...none, reason: cause.reason, jobId: cause.jobId };
    case 'build':
      return { ...none, reason: cause.reason, jobId: cause.jobId, reasonPlanVersion: cause.planVersion };
    case 'merge':
    case 'landing':
      return { ...none, reason: cause.reason, jobId: cause.jobId, reasonTitle: reasonTitle(cause.title), reasonSha: cause.sha };
    case 'chat':
      return { ...none, reason: cause.reason, jobId: cause.jobId, reasonTitle: reasonTitle(cause.title) };
    case 'restore':
      return { ...none, reason: cause.reason, restoredVersionId: cause.versionId };
  }
}

/** A version's reason as the clients say it (`wikiDocVersionReason`, `wikiDocVersionHeading`): only what it names. */
function reasonOf(row: { reason: string; reasonTitle: string | null; reasonSha: string | null; reasonPlanVersion: number | null }): WikiDocVersionReason {
  return {
    kind: row.reason as WikiDocVersionReasonKind,
    ...(row.reasonTitle !== null ? { title: row.reasonTitle } : {}),
    ...(row.reasonSha !== null ? { sha: row.reasonSha } : {}),
    ...(row.reasonPlanVersion !== null ? { planVersion: row.reasonPlanVersion } : {}),
  };
}

/** What replaced a version: the job that wrote, or the owner's restore of another version. */
function replacedByOf(row: { jobId: string | null; restoredVersionId: string | null }): WikiDocVersionReplacedBy {
  return row.restoredVersionId !== null ? { kind: 'restore', versionId: row.restoredVersionId } : { kind: 'job', jobId: row.jobId! };
}

/** A version as the reads that go by SQL take it (`seq` orders it there and is never served: it is a bigint). */
interface VersionRow {
  id: string;
  docSlug: string;
  sectionKey: string;
  sentences: unknown;
  reason: string;
  reasonTitle: string | null;
  reasonSha: string | null;
  reasonPlanVersion: number | null;
  replacedAt: Date;
}

/** A version's columns as the reads take them (`seq` orders them in SQL and is never served: it is a bigint). */
const VERSION_READ_SELECT = {
  id: true,
  docSlug: true,
  sectionKey: true,
  sentences: true,
  reason: true,
  reasonTitle: true,
  reasonSha: true,
  reasonPlanVersion: true,
  jobId: true,
  restoredVersionId: true,
  replacedAt: true,
} satisfies Prisma.WikiDocSectionVersionSelect;

export const PLAN_SELECT = {
  id: true,
  version: true,
  confirmedAt: true,
  categories: true,
  docs: {
    orderBy: { position: 'asc' },
    select: {
      id: true,
      position: true,
      category: true,
      slug: true,
      title: true,
      question: true,
      audience: true,
      scopeIn: true,
      scopeOut: true,
      lengthMin: true,
      lengthMax: true,
      sections: { orderBy: { position: 'asc' }, select: { id: true, position: true, key: true, title: true, kind: true } },
    },
  },
} satisfies Prisma.WikiPlanSelect;

export type PlanRow = Prisma.WikiPlanGetPayload<{ select: typeof PLAN_SELECT }>;
type PlanDocRow = PlanRow['docs'][number];

interface PlanCategory {
  key: string;
  title: string;
  question?: string;
  forAgents?: boolean;
}

/** Each document's number (`<category>.<n>`) and its category, in the plan's order. */
export function numbering(plan: PlanRow): Map<string, { number: string; category: { key: string; number: number; title: string } }> {
  const categories = (plan.categories as unknown as PlanCategory[]) ?? [];
  const place = new Map(categories.map((category, i) => [category.key, { number: i + 1, title: category.title }]));
  const counted = new Map<string, number>();
  const out = new Map<string, { number: string; category: { key: string; number: number; title: string } }>();
  for (const doc of plan.docs) {
    const n = (counted.get(doc.category) ?? 0) + 1;
    counted.set(doc.category, n);
    const category = place.get(doc.category) ?? { number: categories.length + 1, title: doc.category };
    out.set(doc.slug, { number: `${category.number}.${n}`, category: { key: doc.category, number: category.number, title: category.title } });
  }
  return out;
}

/** What a document's classification counts as its headings: its title, its question and its sections' titles. */
function planHeadings(doc: PlanDocRow): string[] {
  return [doc.title, doc.question, ...doc.sections.map((section) => section.title)];
}

/** The redactor with the owner's literals, over a text that may be null. */
function redacted(text: string | null, literals: readonly string[]): string | null {
  return text === null ? null : redactSecrets(text, { literals }).text;
}

/** A sentence that ends at a full-width stop, closers after it: the next one follows with no space. */
const FULL_STOP_END = /[。！？][」』"”’）)]*$/u;

/**
 * A written document's lead (contract `docs.lead`): the first sentences of its first section, withdrawn
 * ones left out by the caller, joined as they read — a space after a Latin stop, none after a full-width
 * one — and cut to `maxChars` characters with an ellipsis when longer. Null when there is none.
 */
export function docLead(sentences: readonly string[]): string | null {
  const taken = sentences.slice(0, WIKI_DOC_LEAD_RULES.sentences);
  if (taken.length === 0) return null;
  const text = taken.reduce((lead, sentence) => (FULL_STOP_END.test(lead) ? `${lead}${sentence}` : `${lead} ${sentence}`));
  const chars = Array.from(text);
  return chars.length <= WIKI_DOC_LEAD_RULES.maxChars ? text : `${chars.slice(0, WIKI_DOC_LEAD_RULES.maxChars).join('').trimEnd()}…`;
}

/**
 * The principal the server's `docs_build` job reads and writes a space's documents as (contract `docs.who.write`,
 * `jobs.kindRuns.docs_build`): the space's maintenance, with no session and no user — the server writes on its own
 * account, as its `articles` job does (`wikiArticlesJobPrincipal`).
 */
export function wikiDocsBuildJobPrincipal(ownerId: string): WikiPrincipal {
  return { origin: 'maintenance', ownerId, userId: null, sessionId: null, authorKind: 'system' };
}

@Injectable()
export class WikiDocs {
  private readonly logger = new Logger(WikiDocs.name);

  constructor(
    private readonly prisma: PrismaService,
    // The one reader of a record's words (`sourceText`): what a footnote's quote is checked against.
    private readonly wiki: WikiService,
    // `wiki.changed` after a write commits (contract `realtime.publishedWhen`): an accelerant, defaulted
    // so a spec that builds this by hand need not stub it. `RealtimeModule` is global.
    private readonly realtime: RealtimeService = undefined as unknown as RealtimeService,
  ) {}

  // ── Who asks ──────────────────────────────────────────────────────────────────────────────────

  /** Another owner's space is the plain 404 every tenancy check answers (contract `refusalRules.notFound`), and one in Trash. */
  private async requireSpace(ownerId: string, spaceId: string): Promise<void> {
    const space = await this.prisma.wikiSpace.findFirst({ where: { id: spaceId, ownerId, deletedAt: null }, select: { id: true } });
    if (!space) throw new NotFoundException('no such wiki space');
  }

  /**
   * The writers (contract `docs.who.write`): the server's own `docs_build` and `maintain` jobs and the import the
   * server's own container runs — origin `maintenance` or `import`, with no session and no user, which no door
   * builds. The space is found first, so another owner's is a 404 before it is anything else.
   */
  async assertWriter(principal: WikiPrincipal, spaceId: string): Promise<void> {
    await this.requireSpace(principal.ownerId, spaceId);
    if ((principal.origin === 'maintenance' || principal.origin === 'import') && principal.sessionId === null && principal.userId === null) return;
    throw new Error("a wiki document is written by the server's own jobs or import, and this caller is none of them");
  }

  /** The space's confirmed plan with its documents and sections, or null while it has none. */
  private async confirmedPlan(db: Pick<Prisma.TransactionClient, 'wikiPlan'>, ownerId: string, spaceId: string): Promise<PlanRow | null> {
    return db.wikiPlan.findFirst({ where: { ownerId, spaceId, status: 'confirmed' }, select: PLAN_SELECT });
  }

  // ── The writers' reads and writes ─────────────────────────────────────────────────────────────

  /** What is written, for a run to tell which sections to write again (contract `docs.reads.writerState`). */
  async writerState(principal: WikiPrincipal, spaceId: string): Promise<WikiDocsWriterState> {
    await this.assertWriter(principal, spaceId);
    const { ownerId } = principal;
    const [plan, docs] = await Promise.all([
      this.prisma.wikiPlan.findFirst({ where: { ownerId, spaceId, status: 'confirmed' }, select: { version: true } }),
      this.prisma.wikiDoc.findMany({
        where: { ownerId, spaceId },
        orderBy: { slug: 'asc' },
        select: {
          slug: true,
          planVersion: true,
          status: true,
          repoSha: true,
          updatedAt: true,
          sections: { orderBy: { key: 'asc' }, select: { key: true, materialSha256: true, repoSha: true, staleAt: true, generatedAt: true } },
        },
      }),
    ]);
    return {
      spaceId,
      planVersion: plan?.version ?? null,
      docs: docs.map((doc) => ({
        slug: doc.slug,
        planVersion: doc.planVersion,
        status: doc.status as WikiDocStatus,
        repoSha: doc.repoSha,
        updatedAt: doc.updatedAt.toISOString(),
        sections: doc.sections.map((section) => ({
          key: section.key,
          materialSha256: section.materialSha256,
          repoSha: section.repoSha,
          stale: section.staleAt !== null,
          generatedAt: section.generatedAt.toISOString(),
        })),
      })),
    };
  }

  /**
   * One document as it is written, for the server's build and maintenance jobs (contract `docs.reads.writerDoc`):
   * the owner's read, so a job can write an overview over sections it left unchanged.
   */
  async writerDoc(principal: WikiPrincipal, spaceId: string, slug: string): Promise<WikiDocView> {
    await this.assertWriter(principal, spaceId);
    return this.doc(principal.ownerId, spaceId, slug);
  }

  /**
   * Repository files a maintenance run found deleted or renamed on origin/main (contract
   * `docs.withdrawal.paths`): every sentence of the space's documents citing one is withdrawn as its anchor
   * gone missing, naming the path, and its section marked stale, in one transaction.
   */
  async withdrawPaths(principal: WikiPrincipal, spaceId: string, body: unknown): Promise<WikiDocsPathWithdrawalResult> {
    await this.assertWriter(principal, spaceId);
    const { ownerId } = principal;
    const problems = new Problems();
    const raw = isObject(body) ? body : null;
    if (!raw) throw invalid([{ path: '', message: 'the body is an object: { repoSha, paths: [{ path, change, to? }] }' }]);
    for (const key of Object.keys(raw)) {
      if (!['repoSha', 'paths'].includes(key)) problems.fail(key, `${key} is not a field of a withdrawal: repoSha, paths`);
    }
    if (typeof raw.repoSha !== 'string' || !COMMIT.test(raw.repoSha)) {
      problems.fail('repoSha', 'is the default branch\'s commit the paths are gone at: 40 lowercase hex characters');
    }
    const listed = Array.isArray(raw.paths) ? raw.paths : [];
    if (!Array.isArray(raw.paths) || raw.paths.length === 0) problems.fail('paths', 'names at least one repository path that is gone');
    if (listed.length > WIKI_DOCS_AFFECTED_RULES.withdrawPathsMax) problems.fail('paths', `names at most ${WIKI_DOCS_AFFECTED_RULES.withdrawPathsMax} paths`);
    const paths: string[] = [];
    listed.slice(0, WIKI_DOCS_AFFECTED_RULES.withdrawPathsMax).forEach((item, i) => {
      const at = `paths[${i}]`;
      if (!isObject(item)) {
        problems.fail(at, 'is an object: { path, change, to? }');
        return;
      }
      for (const key of Object.keys(item)) if (!['path', 'change', 'to'].includes(key)) problems.fail(`${at}.${key}`, `${key} is not a field of a path: path, change, to`);
      const path = typeof item.path === 'string' ? item.path.trim().replace(/^\.\//u, '') : '';
      if (path === '' || chars(path) > WIKI_DOC_RULES.textMaxChars) problems.fail(`${at}.path`, `is a repository path, at most ${WIKI_DOC_RULES.textMaxChars} characters`);
      if (item.change !== 'deleted' && item.change !== 'renamed') problems.fail(`${at}.change`, 'is deleted or renamed');
      if (item.to !== undefined && item.to !== null && typeof item.to !== 'string') problems.fail(`${at}.to`, 'is the path it was renamed to, or null');
      if (path !== '') paths.push(path);
    });
    if (problems.list.length > 0) throw invalid(problems.list);
    const outcome = await withTransactionRetry(
      this.prisma,
      (tx) => withdrawDocSentencesByPath(tx, ownerId, spaceId, [...new Set(paths)]),
      loggedRetry(this.logger, 'wiki.withdrawDocPaths'),
    );
    if (outcome.withdrawn > 0) this.realtime?.publishWikiChanged(ownerId, spaceId);
    return { spaceId, ...outcome };
  }

  /**
   * Write sections of one document (contract `docs.requests.write`, `docs.regeneration`).
   *
   * In order: the caller is a writer of the space; the space has a confirmed plan (`requireConfirmedPlan`,
   * or WIKI_PLAN_UNCONFIRMED) and the document is one of its documents (else 404); the write names that
   * version (else WIKI_PLAN_STALE); it has the schema's shape and names the plan document's sections and
   * the space's entries (else WIKI_DOC_INVALID, everything wrong at once). Then every record footnote is
   * read again, redacted and checked, before the one transaction that stores the sections and classifies
   * the whole document again — and keeps every section it replaces as a version, saying it was replaced for
   * `cause` (contract `docs.versions.kept`).
   */
  async write(principal: WikiPrincipal, spaceId: string, slug: string, body: unknown, cause: WikiDocWriteCause): Promise<WikiDocWriteResult> {
    await this.assertWriter(principal, spaceId);
    const { ownerId } = principal;
    const confirmed = await requireConfirmedPlan(this.prisma, { ownerId, spaceId });
    const plan = await this.confirmedPlan(this.prisma, ownerId, spaceId);
    const planDoc = plan?.docs.find((doc) => doc.slug === slug);
    if (!plan || !planDoc) throw new NotFoundException(`no document ${slug} in the space's confirmed plan`);
    const named = planVersionOf(body);
    if (named !== null && named !== confirmed.version) throw staleWrite(named, confirmed.version);

    const problems = new Problems();
    const planKeys = new Set(planDoc.sections.map((section) => section.key));
    const request = parseWrite(body, planKeys, slug, problems);
    const bodies = new Map<string, SectionBody>();
    for (const section of request.sections) {
      if (section.markdown === '') continue;
      const parsed = parseSectionBody(section.markdown, section.footnotes.length);
      if (parsed.sentences.length === 0) problems.fail(`${section.at}.markdown`, 'says nothing: a section is written as at least one sentence');
      bodies.set(section.at, parsed);
    }
    const viaIds = [...new Set(request.sections.flatMap((section) => section.footnotes.map((f) => f.viaEntryId)).filter((id): id is string => id !== null))];
    if (viaIds.length > 0) {
      const found = new Set(
        (await this.prisma.wikiEntry.findMany({ where: { ownerId, spaceId, id: { in: viaIds } }, select: { id: true } })).map((entry) => entry.id),
      );
      request.sections.forEach((section) =>
        section.footnotes.forEach((footnote, j) => {
          if (footnote.viaEntryId !== null && !found.has(footnote.viaEntryId)) {
            problems.fail(`${section.at}.footnotes[${j}].viaEntryId`, 'is not an entry of this space: a via entry is the entry of the space the original was found through');
          }
        }),
      );
    }
    if (problems.list.length > 0) throw invalid(problems.list);

    // Every record read again and checked, redacted as everything stored is, before the transaction.
    const literals = await ownerEnvLiterals(this.prisma, ownerId);
    const sectionOf = new Map(planDoc.sections.map((section) => [section.key, section]));
    const others = [...bodies.values()].some((parsed) => parsed.diagrams.length > 0) ? await this.diagramSources(ownerId, spaceId, slug) : [];
    const prepared: PreparedSection[] = [];
    for (const section of request.sections) {
      const footnotes: FootnoteRow[] = [];
      for (const footnote of section.footnotes) footnotes.push(await this.checkFootnote(ownerId, footnote, literals));
      const parsed = bodies.get(section.at)!;
      const parsedBody = keepSourcedDiagrams(parsed, footnotes.map((footnote) => footnote.verdict === 'verified'), [
        ...footnotes.filter((footnote) => footnote.verdict === 'verified').flatMap((footnote) => [footnote.quote ?? '', footnote.excerpt ?? '']),
        ...planHeadings(planDoc),
        ...parsed.blocks.filter((block) => block.kind === 'heading').map((block) => block.text ?? ''),
        ...others.filter((other) => other.key !== section.key).flatMap((other) => other.texts),
      ]);
      const stats: WikiDocSectionStats = {
        sentences: parsedBody.sentences.length,
        footnotes: footnotes.length,
        verified: footnotes.filter((f) => f.verdict === 'verified').length,
        notFound: footnotes.filter((f) => f.verdict === 'not_found').length,
        noQuote: footnotes.filter((f) => f.verdict === 'no_quote').length,
        unresolved: footnotes.filter((f) => f.verdict === 'unresolved').length,
        markersDropped: parsedBody.markersDropped,
        chars: parsedBody.chars,
        diagrams: parsedBody.diagrams.length,
        diagramsDropped: parsedBody.diagramsDropped,
      };
      prepared.push({
        key: section.key,
        planSectionId: sectionOf.get(section.key)!.id,
        materialSha256: section.materialSha256,
        dispositions: section.dispositions.map((disposition) => ({ ...disposition, reason: redacted(disposition.reason, literals)! })),
        blocks: parsedBody.blocks.map((block) => (block.text === undefined ? block : { ...block, text: redacted(block.text, literals)! })),
        sentences: parsedBody.sentences.map((sentence) => ({
          ...sentence,
          text: redacted(sentence.text, literals)!,
          status: sentence.notes.length === 0 ? 'transition' : 'unverified',
          newTokens: [],
        })),
        footnotes,
        stats,
      });
    }

    const outcome = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        return this.store(tx, { ownerId, spaceId, plan, planDoc, request, prepared, viaIds, cause, restoring: null });
      },
      loggedRetry(this.logger, 'wiki.writeDoc'),
    );
    if (outcome.written.length > 0) this.realtime?.publishWikiChanged(ownerId, spaceId);
    const statsOf = new Map(prepared.map((section) => [section.key, section.stats]));
    return {
      spaceId,
      slug,
      docId: outcome.docId,
      planVersion: plan.version,
      status: outcome.status,
      sections: request.sections.map((section) => {
        const written = outcome.written.includes(section.key);
        const version = outcome.versions.get(section.key);
        return {
          key: section.key,
          outcome: written ? 'written' : 'unchanged',
          stats: written ? statsOf.get(section.key)! : null,
          versionId: version?.id ?? null,
          changed: version?.changed ?? null,
        };
      }),
      counts: outcome.counts,
    };
  }

  /**
   * Put a section back as a version kept it (contract `docs.versions.restore`): the owner's one write to a document,
   * `POST /api/wiki/doc-versions/:id/restore`, and the one a chat's Undo restores through (`chat.presses.undo`).
   *
   * In order: a request with a session header is refused WIKI_OWNER_CHANNEL_ONLY before anything is read; another
   * owner's version, or none, is the plain 404; a caller that names the section it means (`section`) and names
   * another than the version's is a 409; the space has a confirmed plan (`requireConfirmedPlan`), and a section that
   * plan no longer has is a 409. Then one transaction writes the section back as `store` writes any — the via entries
   * FOR SHARE first, a sentence through an entry withdrawn since stored withdrawn and its section stale — with the
   * version's blocks, sentences, footnotes, repoSha, materialSha256 and generatedAt, so the next maintenance run
   * finds the fingerprint it was written from and does not write it again for nothing; and the text it replaces is
   * kept as a version too (reason restore), so a restore is taken back the same way. A section already standing as
   * the version kept it — its blocks, each sentence's block, text and footnotes, its fingerprint and its commit — is
   * unchanged: nothing is written and nothing kept, however its statuses read now.
   */
  async restore(
    ownerId: string,
    versionId: string,
    actingSessionId: string | null,
    section?: { slug: string; key: string },
  ): Promise<WikiDocRestoreResult> {
    if (actingSessionId) {
      throw new WikiRefusalError({
        code: 'WIKI_OWNER_CHANNEL_ONLY',
        message:
          'restoring a section is the account owner\'s, through an owner channel with no acting session: a session reads '
            + 'and writes no document, and what it wants changed it drafts for the owner to apply.',
      });
    }
    const restored = await withTransactionRetry(
      this.prisma,
      async (tx) => this.restoreIn(tx, ownerId, versionId, section),
      loggedRetry(this.logger, 'wiki.restoreDocVersion'),
    );
    if (restored.outcome === 'restored') this.realtime?.publishWikiChanged(ownerId, restored.spaceId);
    return restored;
  }

  /**
   * `restore`, inside its caller's transaction: what a chat's Undo restores a section through (contract
   * `chat.presses.undo`), after the entries its revert wrote — the lock order of every document write (entries first,
   * documents after). The caller announces the change once its transaction commits; the owner channel is the caller's
   * to have checked.
   */
  async restoreIn(
    tx: Tx,
    ownerId: string,
    versionId: string,
    section?: { slug: string; key: string },
  ): Promise<WikiDocRestoreResult> {
    const version = await tx.wikiDocSectionVersion.findFirst({
      where: { id: versionId, ownerId, space: { deletedAt: null } },
      select: {
        id: true,
        spaceId: true,
        docSlug: true,
        sectionKey: true,
        blocks: true,
        sentences: true,
        footnotes: true,
        repoSha: true,
        materialSha256: true,
        model: true,
        stats: true,
        dispositions: true,
        generatedAt: true,
      },
    });
    if (!version) throw new NotFoundException('no such version of a section');
    const { spaceId, docSlug: slug, sectionKey: key } = version;
    if (section && (section.slug !== slug || section.key !== key)) {
      throw new ConflictException(`this version is one section ${key} of ${slug} kept, not section ${section.key} of ${section.slug}: nothing was restored`);
    }
    await requireConfirmedPlan(tx, { ownerId, spaceId });
    const plan = await this.confirmedPlan(tx, ownerId, spaceId);
    const planDoc = plan?.docs.find((doc) => doc.slug === slug);
    const planSection = planDoc?.sections.find((one) => one.key === key);
    if (!plan || !planDoc || !planSection) {
      throw new ConflictException(`section ${key} of ${slug} is no longer in the plan in force, so it is written nowhere: nothing was restored`);
    }
    const kept: KeptSection = {
      blocks: (version.blocks as unknown as BodyBlock[]) ?? [],
      sentences: (version.sentences as unknown as KeptSentence[]) ?? [],
      footnotes: (version.footnotes as unknown as FootnoteRow[]) ?? [],
    };
    const prepared: PreparedSection = {
      key,
      planSectionId: planSection.id,
      materialSha256: version.materialSha256,
      dispositions: (version.dispositions as unknown as WikiDocDisposition[]) ?? [],
      blocks: kept.blocks,
      sentences: kept.sentences.map((sentence) => ({
        block: sentence.block,
        text: sentence.text,
        notes: sentence.notes,
        status: sentence.notes.length === 0 ? 'transition' : 'unverified',
        newTokens: [],
        withdrawn: sentence.withdrawn,
      })),
      footnotes: kept.footnotes,
      stats: version.stats as unknown as WikiDocSectionStats,
    };
    const viaIds = [...new Set(kept.footnotes.map((footnote) => footnote.viaEntryId).filter((id): id is string => id !== null))];
    const restoring: Restoring = {
      versionId: version.id,
      repoSha: version.repoSha,
      model: version.model,
      generatedAt: version.generatedAt,
      materialSha256: version.materialSha256,
      kept,
    };
    const request: DocWrite = { planVersion: plan.version, repoSha: version.repoSha, model: version.model, sections: [] };
    const outcome = await this.store(tx, {
      ownerId, spaceId, plan, planDoc, request, prepared: [prepared], viaIds, cause: { reason: 'restore', versionId: version.id }, restoring,
    });
    const replaced = outcome.versions.get(key);
    return {
      spaceId,
      slug,
      key,
      versionId: version.id,
      outcome: outcome.written.length > 0 ? 'restored' : 'unchanged',
      keptVersionId: replaced?.id ?? null,
      changed: replaced?.changed ?? null,
      status: outcome.status,
      counts: outcome.counts,
    };
  }

  /**
   * What each written section of the document gives a diagram to name (contract `docs.diagram.check`): its sentences
   * that stand sourced and its heading blocks, as the document stands now. A section being written is left out by its
   * key: its old words are no source for what is drawn in their place.
   */
  private async diagramSources(ownerId: string, spaceId: string, slug: string): Promise<Array<{ key: string; texts: string[] }>> {
    const sections = await this.prisma.wikiDocSection.findMany({
      where: { ownerId, doc: { spaceId, slug } },
      select: { key: true, blocks: true, sentences: { where: { status: 'sourced' }, select: { text: true } } },
    });
    return sections.map((section) => ({
      key: section.key,
      texts: [
        ...section.sentences.map((sentence) => sentence.text),
        ...(section.blocks as unknown as BodyBlock[]).filter((block) => block.kind === 'heading').map((block) => block.text ?? ''),
      ],
    }));
  }

  /**
   * One footnote checked (contract `docs.verification`). A record is read again among the account's own
   * rows, redacted, and the quote — redacted the same way — looked for in it; a repository original is
   * the writer's check at its sha, which the server has no checkout to repeat.
   */
  private async checkFootnote(ownerId: string, footnote: Footnote, literals: readonly string[]): Promise<FootnoteRow> {
    const quote = redacted(footnote.quote, literals);
    if (footnote.repo) {
      const locator: Record<string, unknown> = {};
      if (footnote.section) locator.section = footnote.section;
      if (footnote.symbol) locator.symbol = footnote.symbol;
      return {
        kind: footnote.kind,
        ref: footnote.path,
        sha: footnote.sha,
        lineStart: footnote.lineStart,
        lineEnd: footnote.lineEnd,
        charStart: null,
        charEnd: null,
        locator,
        quote,
        excerpt: redacted(footnote.excerpt, literals),
        verdict: quote === null ? 'no_quote' : footnote.verified ? 'verified' : 'not_found',
        checkedBy: 'runner',
        viaEntryId: footnote.viaEntryId,
      };
    }
    let ref: string | null = null;
    try {
      ref = toUuid(footnote.ref);
    } catch {
      // It names no record at all: unresolved, kept as it came — but for a tool call, whose ref is its tool_use id.
      if (footnote.kind === 'tool_call' && footnote.ref.trim() !== '') ref = footnote.ref.trim();
    }
    const row: FootnoteRow = {
      kind: footnote.kind,
      ref: ref ?? footnote.ref,
      sha: null,
      lineStart: null,
      lineEnd: null,
      charStart: null,
      charEnd: null,
      locator: {},
      quote,
      excerpt: null,
      verdict: 'unresolved',
      checkedBy: 'server',
      viaEntryId: footnote.viaEntryId,
    };
    // The record's words as a source's quote reads them: one reader, so a document and an entry citing the
    // same record check their quotes against the same text (wiki-verify-evidence.ts).
    const reader: WikiPrincipal = { origin: 'maintenance', ownerId, userId: null, sessionId: null };
    const record = ref === null ? null : await this.wiki.sourceText(this.prisma, reader, { kind: footnote.kind as WikiSourceKind, ref });
    if (!record) return row;
    row.locator = { ...(footnote.kind === 'tool_call' ? toolCallLink(record) : await recordLink(this.prisma, ownerId, footnote.kind, record.ref)) };
    if (quote === null) return { ...row, verdict: 'no_quote' };
    const text = redacted(record.text, literals);
    const found = text === null ? null : findQuote(text, quote, footnote.chars);
    if (!found) return { ...row, verdict: 'not_found' };
    return { ...row, verdict: 'verified', charStart: found.start, charEnd: found.end };
  }

  /**
   * The transaction a write is (db-write-inventory `wiki.writeDoc`, and `wiki.restoreDocVersion` for a restore): its
   * via entries FOR SHARE, the plan version it writes from held FOR SHARE and checked to be the one in force, the
   * document made if it is new and locked, every section it replaces — or drops, its document's plan no longer having it
   * — kept as a version for `cause` (the newest `perSection` of each kept), the sections that need it replaced, and
   * every sentence of the document classified again. A restore (`restoring`) writes its section
   * whatever the stored fingerprint says, as the version kept it, and leaves the document's plan version and commit
   * as they are: it brings back what a job wrote and reads no repository of its own.
   */
  private async store(
    tx: Tx,
    input: {
      ownerId: string;
      spaceId: string;
      plan: PlanRow;
      planDoc: PlanDocRow;
      request: DocWrite;
      prepared: PreparedSection[];
      viaIds: string[];
      cause: VersionCause;
      restoring: Restoring | null;
    },
  ): Promise<{
    docId: string;
    written: string[];
    status: WikiDocStatus;
    counts: WikiDocSentenceCounts;
    /** The version each written section's predecessor was kept as, and how many sentences the write changed. */
    versions: Map<string, { id: string; changed: number }>;
  }> {
    const { ownerId, spaceId, plan, planDoc, request, prepared, viaIds, cause, restoring } = input;
    // A section only a chat's press asked for, every card of which was undone since (contract `chat.presses.undo`): a
    // follow job that has not written it yet writes none of it. The cards first of all, FOR SHARE and in id order — before
    // the entries and the document, as the Undo takes them (card, entries, documents) — so an Undo holding one is waited
    // for, and an Undo after this commit finds this write among the versions its rewrite kept, and restores it.
    let pressUndone = false;
    if (cause.reason === 'chat' && cause.draftIds && cause.draftIds.length > 0) {
      const cards = await tx.$queryRaw<Array<{ undone: boolean }>>(Prisma.sql`
        SELECT ("undone_at" IS NOT NULL) AS "undone" FROM "wiki_chat_draft"
         WHERE "owner_id" = ${ownerId}::uuid AND "id" = ANY(${[...cause.draftIds]}::uuid[])
         ORDER BY "id"
         FOR SHARE`);
      pressUndone = cards.length > 0 && cards.every((card) => card.undone);
    }
    // The via entries first, FOR SHARE and in id order: a rejection of one waits for this to commit and
    // then withdraws what it wrote (`wiki-doc-withdrawal.ts`), and what they are now decides what is withdrawn here.
    const standing = viaIds.length === 0
      ? []
      : await tx.$queryRaw<Array<{ id: string; status: string; anchorState: string | null }>>(Prisma.sql`
          SELECT e."id"::text AS "id", e."status" AS "status", e."anchor_state" AS "anchorState"
            FROM "wiki_entry" e
           WHERE e."owner_id" = ${ownerId}::uuid AND e."id" = ANY(${viaIds}::uuid[])
           ORDER BY e."id"
           FOR SHARE`);
    const withdrawn = new Map<string, WikiDocWithdrawReason>();
    for (const entry of standing) {
      const reason = docWithdrawReason(entry);
      if (reason) withdrawn.set(entry.id, reason);
    }
    // The version written from, held FOR SHARE while this writes: a confirmation of another — a plan card's press or its
    // Undo among them (C17) — waits for this write to commit, or this write waits for it and finds its version superseded.
    // Read only, a write that passed the check could land after an Undo had restored the section it writes over.
    const [held] = await tx.$queryRaw<Array<{ status: string }>>(Prisma.sql`
      SELECT "status" FROM "wiki_plan" WHERE "id" = ${plan.id}::uuid AND "owner_id" = ${ownerId}::uuid FOR SHARE`);
    if (held?.status !== 'confirmed') {
      const confirmed = await requireConfirmedPlan(tx, { ownerId, spaceId });
      throw staleWrite(plan.version, confirmed.version);
    }
    // The isolation cleanup can delete a version after restoreIn read it, before this plan lock.
    if (restoring && !(await tx.wikiDocSectionVersion.findFirst({
      where: { id: restoring.versionId, ownerId, spaceId },
      select: { id: true },
    }))) {
      throw new NotFoundException('no such version of a section');
    }

    const now = new Date();
    await tx.$queryRaw(Prisma.sql`
      INSERT INTO "wiki_doc" ("id", "space_id", "owner_id", "slug", "plan_id", "plan_version", "plan_doc_id", "status", "repo_sha", "created_at", "updated_at")
      VALUES (${randomUUID()}::uuid, ${spaceId}::uuid, ${ownerId}::uuid, ${planDoc.slug}, ${plan.id}::uuid, ${plan.version}, ${planDoc.id}::uuid, 'ok',
              ${request.repoSha}, ${now}, ${now})
      ON CONFLICT ("space_id", "slug") DO NOTHING
      RETURNING "id"`);
    const [doc] = await tx.$queryRaw<Array<{ id: string; planVersion: number }>>(Prisma.sql`
      SELECT "id"::text AS "id", "plan_version" AS "planVersion" FROM "wiki_doc"
       WHERE "space_id" = ${spaceId}::uuid AND "owner_id" = ${ownerId}::uuid AND "slug" = ${planDoc.slug}
       FOR NO KEY UPDATE`);
    const stored = await tx.wikiDocSection.findMany({
      where: { docId: doc.id, ownerId },
      select: {
        id: true, key: true, materialSha256: true, staleAt: true, blocks: true, repoSha: true, model: true, stats: true, dispositions: true, generatedAt: true,
      },
    });
    const storedByKey = new Map(stored.map((section) => [section.key, section]));
    const forceRewrite = cause.reason !== 'restore' && cause.forceRewrite === true;
    // Unchanged: the fingerprint it was written from, and nothing withdrawn from it since. A restore is written
    // whatever the fingerprint says — the text it puts back is what changes — unless the section already stands as
    // the version kept it (`restoreIdentity`): then it is left as it is, its stale mark too. An in-job stricter-grounding
    // rewrite (`forceRewrite`) also writes over the ungrounded first pass with the same fingerprint.
    let toWrite = pressUndone
      ? []
      : (restoring || forceRewrite)
      ? prepared
      : prepared.filter((section) => {
        const old = storedByKey.get(section.key);
        return !old || old.materialSha256 !== section.materialSha256 || old.staleAt !== null;
      });
    // The sections written over, as they stand: each is kept as a version below (contract `docs.versions.kept`). So is
    // every section the plan's document no longer has, which this write takes out: a plan card's Undo puts back a section
    // a build moved into another document or removed (C17). An in-job stricter-grounding rewrite (`forceRewrite`) replaces
    // the same job's ungrounded first pass without recording a second version snapshot of that rejected draft.
    const overwritten = forceRewrite ? [] : stored.filter((section) => toWrite.some((write) => write.key === section.key));
    const planKeys = new Set(planDoc.sections.map((section) => section.key));
    const dropped = stored.filter((section) => !planKeys.has(section.key));
    const asTheyStand = await standingSections(tx, ownerId, [...overwritten, ...dropped].map((section) => section.id));
    if (restoring) {
      const current = overwritten[0];
      const same = current !== undefined
        && restoreIdentity(asTheyStand.get(current.id)!, current.materialSha256, current.repoSha)
          === restoreIdentity(restoring.kept, restoring.materialSha256, restoring.repoSha);
      if (same) toWrite = [];
    }
    if (toWrite.length === 0 && (restoring !== null || (dropped.length === 0 && doc.planVersion === plan.version))) {
      const statuses = await tx.wikiDocSentence.findMany({ where: { ownerId, section: { docId: doc.id } }, select: { status: true } });
      const counts = countSentences(statuses.map((row) => row.status as WikiDocSentenceStatus));
      return { docId: doc.id, written: [], status: docStatusOf(counts), counts, versions: new Map() };
    }

    // What each overwritten or dropped section held, kept with why it was replaced; then the newest `perSection` of each.
    const versions = new Map<string, { id: string; changed: number }>();
    if (overwritten.length + dropped.length > 0) {
      const columns = causeColumns(cause);
      const rows = [...overwritten, ...dropped].map((section) => {
        const kept = asTheyStand.get(section.id)!;
        const next = toWrite.find((write) => write.key === section.key);
        const id = randomUUID();
        versions.set(section.key, { id, changed: wikiDocSentenceDiff(kept.sentences.map((one) => one.text), next ? next.sentences.map((one) => one.text) : []).changed });
        return {
          id,
          spaceId,
          ownerId,
          docSlug: planDoc.slug,
          sectionKey: section.key,
          blocks: kept.blocks as unknown as Prisma.InputJsonValue,
          sentences: kept.sentences as unknown as Prisma.InputJsonValue,
          footnotes: kept.footnotes as unknown as Prisma.InputJsonValue,
          repoSha: section.repoSha,
          materialSha256: section.materialSha256,
          model: section.model,
          stats: (section.stats ?? {}) as Prisma.InputJsonValue,
          dispositions: (section.dispositions ?? []) as Prisma.InputJsonValue,
          generatedAt: section.generatedAt,
          ...columns,
          replacedAt: now,
        };
      });
      await tx.wikiDocSectionVersion.createMany({ data: rows });
      const keys = [...overwritten, ...dropped].map((section) => section.key);
      await tx.$executeRaw(Prisma.sql`
        DELETE FROM "wiki_doc_section_version"
         WHERE "id" IN (
           SELECT "ranked"."id" FROM (
             SELECT v."id", row_number() OVER (PARTITION BY v."section_key" ORDER BY v."seq" DESC) AS "n"
               FROM "wiki_doc_section_version" v
              WHERE v."owner_id" = ${ownerId}::uuid AND v."space_id" = ${spaceId}::uuid AND v."doc_slug" = ${planDoc.slug}
                AND v."section_key" = ANY(${keys}::text[])
           ) "ranked"
            WHERE "ranked"."n" > ${WIKI_DOC_VERSIONS.perSection})`);
    }

    // Sections the plan's document no longer has, and the ones rewritten: their sentences and footnotes go with them.
    const replaced = new Set(toWrite.map((section) => section.key));
    const gone = [...dropped.map((section) => section.id), ...stored.filter((section) => replaced.has(section.key)).map((section) => section.id)];
    if (gone.length > 0) await tx.wikiDocSection.deleteMany({ where: { ownerId, docId: doc.id, id: { in: gone } } });

    // What stays: its headings and its sentences, as the classification reads them.
    const keptSections = stored.filter((section) => planKeys.has(section.key) && !replaced.has(section.key));
    const kept = keptSections.length === 0
      ? []
      : await tx.$queryRaw<Array<{ id: string; text: string; status: string; newTokens: string[]; marked: boolean }>>(Prisma.sql`
          SELECT s."id"::text AS "id", s."text" AS "text", s."status" AS "status", s."new_tokens" AS "newTokens",
                 EXISTS (SELECT 1 FROM "wiki_doc_footnote" f WHERE f."sentence_id" = s."id" AND f."owner_id" = s."owner_id") AS "marked"
            FROM "wiki_doc_sentence" s
           WHERE s."owner_id" = ${ownerId}::uuid AND s."section_id" = ANY(${keptSections.map((section) => section.id)}::uuid[])`);
    const headings = [
      ...planHeadings(planDoc),
      ...keptSections.flatMap((section) => (section.blocks as unknown as BodyBlock[]).filter((b) => b.kind === 'heading').map((b) => b.text ?? '')),
      ...toWrite.flatMap((section) => section.blocks.filter((b) => b.kind === 'heading').map((b) => b.text ?? '')),
    ];

    // The new sentences' own statuses: withdrawn through an entry that no longer stands, sourced by a
    // verified footnote, unverified when none is; the rest are classified with the whole document below.
    // A sentence a restored version kept withdrawn stays withdrawn, as it was.
    const withdrawals = new Map<PreparedSection['sentences'][number], { reason: WikiDocWithdrawReason; entryId: string }>();
    for (const section of toWrite) {
      for (const sentence of section.sentences) {
        if (sentence.withdrawn) {
          sentence.status = 'withdrawn';
          continue;
        }
        if (sentence.notes.length === 0) continue;
        const cited = sentence.notes.map((n) => section.footnotes[n]);
        const through = cited.find((footnote) => footnote.viaEntryId !== null && withdrawn.has(footnote.viaEntryId));
        if (through) {
          sentence.status = 'withdrawn';
          withdrawals.set(sentence, { reason: withdrawn.get(through.viaEntryId!)!, entryId: through.viaEntryId! });
        } else {
          sentence.status = cited.some((footnote) => footnote.verdict === 'verified') ? 'sourced' : 'unverified';
        }
      }
    }
    const judged: Array<Judged & { keptId?: string; fresh?: PreparedSection['sentences'][number] }> = [
      ...kept.map((row) => ({ text: row.text, marked: row.marked, status: row.status as WikiDocSentenceStatus, newTokens: row.newTokens, keptId: row.id })),
      ...toWrite.flatMap((section) => section.sentences.map((sentence) => ({
        text: sentence.text,
        marked: sentence.notes.length > 0,
        status: sentence.status,
        newTokens: [] as string[],
        fresh: sentence,
      }))),
    ];
    const before = new Map(kept.map((row) => [row.id, `${row.status}|${row.newTokens.join(',')}`]));
    classifyDoc(headings, judged);
    const judgedOf = new Map(judged.filter((j) => j.fresh).map((j) => [j.fresh!, j]));

    for (const section of toWrite) {
      const sectionId = randomUUID();
      // A withdrawn sentence leaves its section for the next maintenance run to write again.
      const stale = section.sentences.some((sentence) => withdrawals.has(sentence) || Boolean(sentence.withdrawn));
      await tx.wikiDocSection.create({
        data: {
          id: sectionId,
          docId: doc.id,
          ownerId,
          key: section.key,
          planSectionId: section.planSectionId,
          materialSha256: section.materialSha256,
          blocks: section.blocks as unknown as Prisma.InputJsonValue,
          // A restored section is the version's: the commit and the model it was written with, and when.
          repoSha: restoring ? restoring.repoSha : request.repoSha,
          model: restoring ? restoring.model : request.model,
          stats: section.stats as unknown as Prisma.InputJsonValue,
          dispositions: section.dispositions as unknown as Prisma.InputJsonValue,
          generatedAt: restoring ? restoring.generatedAt : now,
          staleAt: stale ? now : null,
        },
        select: { id: true },
      });
      const sentenceIds = section.sentences.map(() => randomUUID());
      await tx.wikiDocSentence.createMany({
        data: section.sentences.map((sentence, position) => {
          const verdict = judgedOf.get(sentence)!;
          const withdrawal = withdrawals.get(sentence);
          const keptWithdrawal = sentence.withdrawn ?? null;
          return {
            id: sentenceIds[position],
            sectionId,
            ownerId,
            position,
            block: sentence.block,
            text: sentence.text,
            status: verdict.status,
            newTokens: verdict.status === 'unsourced' ? verdict.newTokens : [],
            withdrawnAt: withdrawal ? now : keptWithdrawal ? new Date(keptWithdrawal.at) : null,
            withdrawnEntryId: withdrawal?.entryId ?? keptWithdrawal?.entryId ?? null,
            withdrawnReason: withdrawal?.reason ?? keptWithdrawal?.reason ?? null,
            withdrawnPath: withdrawal ? null : (keptWithdrawal?.path ?? null),
          };
        }),
      });
      const footnotes = section.sentences.flatMap((sentence, position) =>
        sentence.notes.map((n, order) => {
          const footnote = section.footnotes[n];
          return {
            sentenceId: sentenceIds[position],
            ownerId,
            position: order,
            kind: footnote.kind,
            ref: footnote.ref,
            sha: footnote.sha,
            lineStart: footnote.lineStart,
            lineEnd: footnote.lineEnd,
            charStart: footnote.charStart,
            charEnd: footnote.charEnd,
            locator: footnote.locator as Prisma.InputJsonValue,
            quote: footnote.quote,
            excerpt: footnote.excerpt,
            verdict: footnote.verdict,
            checkedBy: footnote.checkedBy,
            viaEntryId: footnote.viaEntryId,
          };
        }),
      );
      if (footnotes.length > 0) await tx.wikiDocFootnote.createMany({ data: footnotes });
    }
    // The sentences that stayed and read differently now that the others changed.
    for (const sentence of judged) {
      if (!sentence.keptId || before.get(sentence.keptId) === `${sentence.status}|${sentence.newTokens.join(',')}`) continue;
      await tx.wikiDocSentence.updateMany({
        where: { id: sentence.keptId, ownerId, status: { in: ['transition', 'unsourced'] } },
        data: { status: sentence.status, newTokens: sentence.status === 'unsourced' ? sentence.newTokens : [] },
      });
    }
    const counts = countSentences(judged.map((sentence) => sentence.status));
    const status = docStatusOf(counts);
    await tx.wikiDoc.updateMany({
      where: { id: doc.id, ownerId },
      data: restoring
        ? { status, updatedAt: now }
        : {
          planId: plan.id,
          planVersion: plan.version,
          planDocId: planDoc.id,
          status,
          repoSha: request.repoSha,
          updatedAt: now,
        },
    });
    return { docId: doc.id, written: toWrite.map((section) => section.key), status, counts, versions };
  }

  // ── The owner's three reads ───────────────────────────────────────────────────────────────────

  /** The confirmed plan's categories and documents, as written so far (contract `docs.reads.directory`). */
  async directory(ownerId: string, spaceId: string): Promise<WikiDocsDirectory> {
    await this.requireSpace(ownerId, spaceId);
    const plan = await this.confirmedPlan(this.prisma, ownerId, spaceId);
    if (!plan) return { spaceId, plan: null, docs: { total: 0, written: 0 }, categories: [] };
    const docs = await this.prisma.wikiDoc.findMany({
      where: { ownerId, spaceId, slug: { in: plan.docs.map((doc) => doc.slug) } },
      select: { slug: true, status: true, updatedAt: true, planVersion: true, sections: { select: { id: true, key: true, staleAt: true } } },
    });
    const written = new Map(docs.map((doc) => [doc.slug, doc]));
    // A written document's lead is read from its first section, as the plan orders them (contract `docs.lead`).
    const firstOf = (doc: PlanDocRow) => written.get(doc.slug)?.sections.find((section) => section.key === doc.sections[0]?.key);
    const firstIds = plan.docs.flatMap((doc) => firstOf(doc)?.id ?? []);
    const leads = new Map(
      (firstIds.length === 0
        ? []
        : await this.prisma.wikiDocSection.findMany({
          where: { ownerId, id: { in: firstIds } },
          select: {
            id: true,
            sentences: { where: { status: { not: 'withdrawn' } }, orderBy: { position: 'asc' }, take: WIKI_DOC_LEAD_RULES.sentences, select: { text: true } },
          },
        })
      ).map((section) => [section.id, docLead(section.sentences.map((sentence) => sentence.text))]),
    );
    const numbers = numbering(plan);
    const categories = (plan.categories as unknown as PlanCategory[]) ?? [];
    return {
      spaceId,
      plan: { version: plan.version, confirmedAt: plan.confirmedAt!.toISOString() },
      docs: { total: plan.docs.length, written: docs.length },
      categories: categories.map((category, i) => ({
        key: category.key,
        number: i + 1,
        title: category.title,
        question: category.question ?? '',
        forAgents: category.forAgents ?? false,
        docs: plan.docs
          .filter((doc) => doc.category === category.key)
          .map((doc) => {
            const stored = written.get(doc.slug);
            const sections = new Map((stored?.sections ?? []).map((section) => [section.key, section]));
            const first = firstOf(doc);
            return {
              slug: doc.slug,
              number: numbers.get(doc.slug)!.number,
              title: doc.title,
              question: doc.question,
              written: stored !== undefined,
              status: (stored?.status as WikiDocStatus | undefined) ?? null,
              updatedAt: stored?.updatedAt.toISOString() ?? null,
              planVersion: stored?.planVersion ?? null,
              lead: first ? (leads.get(first.id) ?? null) : null,
              sections: doc.sections.map((section, n) => ({
                key: section.key,
                number: n + 1,
                title: section.title,
                kind: section.kind as WikiPlanSectionKind,
                written: sections.has(section.key),
                stale: sections.get(section.key)?.staleAt != null,
              })),
            };
          }),
      })),
    };
  }

  /**
   * One document of the confirmed plan, its sentences with their statuses and its footnotes resolved for
   * the page (contract `docs.reads.doc`). One the plan does not have is a 404; one it has and nobody has
   * written yet is `written: false`.
   */
  async doc(ownerId: string, spaceId: string, slug: string): Promise<WikiDocView> {
    await this.requireSpace(ownerId, spaceId);
    const plan = await this.confirmedPlan(this.prisma, ownerId, spaceId);
    const planDoc = plan?.docs.find((doc) => doc.slug === slug);
    if (!plan || !planDoc) throw new NotFoundException('no such document in this space\'s plan');
    const numbers = numbering(plan);
    const stored = await this.prisma.wikiDoc.findFirst({
      where: { ownerId, spaceId, slug },
      select: {
        status: true,
        planVersion: true,
        repoSha: true,
        updatedAt: true,
        sections: {
          select: {
            key: true,
            blocks: true,
            repoSha: true,
            model: true,
            dispositions: true,
            generatedAt: true,
            staleAt: true,
            sentences: {
              orderBy: { position: 'asc' },
              select: {
                id: true,
                block: true,
                text: true,
                status: true,
                newTokens: true,
                withdrawnAt: true,
                withdrawnEntryId: true,
                withdrawnPath: true,
                withdrawnReason: true,
                footnotes: {
                  orderBy: { position: 'asc' },
                  select: {
                    kind: true,
                    ref: true,
                    sha: true,
                    lineStart: true,
                    lineEnd: true,
                    charStart: true,
                    charEnd: true,
                    locator: true,
                    quote: true,
                    excerpt: true,
                    verdict: true,
                    checkedBy: true,
                    viaEntryId: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    const storedSections = new Map((stored?.sections ?? []).map((section) => [section.key, section]));
    // Each section's latest change (contract `docs.versions.reads.doc`): the newest version it kept, against what
    // it holds now.
    const latest = new Map((await this.latestVersions(ownerId, spaceId, slug)).map((version) => [version.sectionKey, version]));
    const changeOf = (key: string, sentences: ReadonlyArray<{ text: string }>): WikiDocSectionChange | null => {
      const version = latest.get(key);
      if (!version) return null;
      return {
        versionId: version.id,
        reason: reasonOf(version),
        at: version.replacedAt.toISOString(),
        changed: wikiDocSentenceDiff(keptTexts(version.sentences), sentences.map((sentence) => sentence.text)).changed,
      };
    };

    // Footnotes numbered by first appearance: the same original, place and quote cited twice is one number.
    type StoredFootnote = NonNullable<typeof stored>['sections'][number]['sentences'][number]['footnotes'][number];
    const footnotes: Array<StoredFootnote & { n: number }> = [];
    const numberOf = new Map<string, number>();
    const noteOf = (footnote: StoredFootnote): number => {
      const key = JSON.stringify([
        footnote.kind, footnote.ref, footnote.sha, footnote.lineStart, footnote.lineEnd, footnote.charStart, footnote.charEnd,
        footnote.quote, footnote.verdict, footnote.viaEntryId,
      ]);
      let n = numberOf.get(key);
      if (n === undefined) {
        n = footnotes.length + 1;
        numberOf.set(key, n);
        footnotes.push({ ...footnote, n });
      }
      return n;
    };
    const statuses: WikiDocSentenceStatus[] = [];
    const sections: WikiDocSectionView[] = planDoc.sections.map((planSection, i) => {
      const section = storedSections.get(planSection.key);
      const blocks = ((section?.blocks as unknown as BodyBlock[] | undefined) ?? []).map((block) => ({
        kind: block.kind,
        text: block.text ?? null,
        sentences: [] as WikiDocSentenceView[],
      }));
      for (const sentence of section?.sentences ?? []) {
        const status = sentence.status as WikiDocSentenceStatus;
        statuses.push(status);
        blocks[sentence.block]?.sentences.push({
          // What a chat's selection names (contract `chat.notes.wikiContext`); rendered as a public id.
          id: sentence.id,
          text: sentence.text,
          status,
          notes: [...new Set(sentence.footnotes.map(noteOf))],
          newTokens: sentence.newTokens,
          withdrawn: sentence.withdrawnAt
            ? {
              reason: sentence.withdrawnReason as WikiDocWithdrawReason,
              entryId: sentence.withdrawnEntryId,
              path: sentence.withdrawnPath,
              at: sentence.withdrawnAt.toISOString(),
            }
            : null,
        });
      }
      return {
        key: planSection.key,
        number: i + 1,
        title: planSection.title,
        kind: planSection.kind as WikiPlanSectionKind,
        written: section !== undefined,
        stale: section?.staleAt != null,
        staleAt: section?.staleAt?.toISOString() ?? null,
        generatedAt: section?.generatedAt.toISOString() ?? null,
        repoSha: section?.repoSha ?? null,
        model: section?.model ?? null,
        dispositions: (section?.dispositions as unknown as WikiDocDisposition[] | undefined) ?? [],
        blocks,
        change: changeOf(planSection.key, section?.sentences ?? []),
      };
    });

    // What the page links to: the sessions, tasks and projects the records are in, and the via entries.
    const locators = footnotes.map((footnote) => footnote.locator as RecordLink);
    const ids = (pick: (link: RecordLink) => string | undefined): string[] =>
      [...new Set(locators.map(pick).filter((id): id is string => typeof id === 'string'))];
    const viaIds = [...new Set(footnotes.map((footnote) => footnote.viaEntryId).filter((id): id is string => id !== null))];
    const [sessions, tasks, projects, entries] = await Promise.all([
      ids((link) => link.sessionId).length === 0
        ? []
        : this.prisma.session.findMany({ where: { ownerId, id: { in: ids((link) => link.sessionId) } }, select: { id: true, title: true } }),
      ids((link) => link.taskId).length === 0
        ? []
        : this.prisma.task.findMany({ where: { ownerId, id: { in: ids((link) => link.taskId) } }, select: { id: true, title: true } }),
      ids((link) => link.projectId).length === 0
        ? []
        : this.prisma.project.findMany({ where: { ownerId, id: { in: ids((link) => link.projectId) } }, select: { id: true, title: true } }),
      viaIds.length === 0
        ? []
        : this.prisma.wikiEntry.findMany({
          where: { ownerId, id: { in: viaIds } },
          select: { id: true, kind: true, title: true, status: true, trust: true, anchorState: true },
        }),
    ]);
    const titleOf = (rows: Array<{ id: string; title: string }>) => new Map(rows.map((row) => [row.id, row.title]));
    const sessionTitles = titleOf(sessions);
    const taskTitles = titleOf(tasks);
    const projectTitles = titleOf(projects);

    const footnoteViews: WikiDocFootnoteView[] = footnotes.map((footnote) => {
      const link = footnote.locator as RecordLink & { section?: string; symbol?: string };
      const repo = footnote.sha !== null;
      return {
        n: footnote.n,
        kind: footnote.kind as WikiDocFootnoteKind,
        verdict: footnote.verdict as WikiDocVerdict,
        checkedBy: footnote.checkedBy as WikiDocChecker,
        quote: footnote.quote,
        location: repo
          ? `${footnote.ref}@${footnote.sha}#L${footnote.lineStart}-${footnote.lineEnd}`
          : `${footnote.kind}:${footnote.ref}${footnote.charStart !== null ? `#c${footnote.charStart}-${footnote.charEnd}` : ''}`,
        path: repo ? footnote.ref : null,
        sha: footnote.sha,
        lineStart: footnote.lineStart,
        lineEnd: footnote.lineEnd,
        section: repo ? (link.section ?? null) : null,
        symbol: repo ? (link.symbol ?? null) : null,
        excerpt: footnote.excerpt,
        // A tool call named by tool_use id opens at its tool_use event; unresolved, it names no row a link could open.
        recordId: repo ? null : (link.recordId ?? (footnote.kind === 'tool_call' && !isRowId(footnote.ref) ? null : footnote.ref)),
        charStart: footnote.charStart,
        charEnd: footnote.charEnd,
        sessionId: link.sessionId ?? null,
        sessionTitle: link.sessionId ? (sessionTitles.get(link.sessionId) ?? null) : null,
        seq: link.seq ?? null,
        at: link.at ?? null,
        label: link.label ?? null,
        taskId: link.taskId ?? null,
        taskTitle: link.taskId ? (taskTitles.get(link.taskId) ?? null) : null,
        projectId: link.projectId ?? null,
        projectTitle: link.projectId ? (projectTitles.get(link.projectId) ?? null) : null,
        notePath: footnote.kind === 'note' ? (link.path ?? null) : null,
        viaEntryId: footnote.viaEntryId,
      };
    });
    const entryById = new Map(entries.map((entry) => [entry.id, entry]));
    const viaEntries: WikiDocViaEntry[] = viaIds
      .filter((id) => entryById.has(id))
      .map((id) => {
        const entry = entryById.get(id)!;
        return {
          id: entry.id,
          kind: entry.kind as WikiEntryKind,
          title: entry.title,
          status: entry.status as WikiEntryStatus,
          trust: entry.trust as WikiTrust,
          anchorState: entry.anchorState as WikiAnchorState,
          notes: footnoteViews.filter((footnote) => footnote.viaEntryId === id).map((footnote) => footnote.n),
        };
      });

    const counts = countSentences(statuses);
    const place = numbers.get(slug)!;
    const titles = new Map(plan.docs.map((doc) => [doc.slug, doc.title]));
    return {
      spaceId,
      slug,
      number: place.number,
      title: planDoc.title,
      question: planDoc.question,
      audience: planDoc.audience,
      scopeIn: planDoc.scopeIn,
      scopeOut: ((planDoc.scopeOut as unknown as Array<{ text: string; docs?: string[] }>) ?? []).map((scope) => ({
        text: scope.text,
        docs: (scope.docs ?? []).map((other) => ({ slug: other, number: numbers.get(other)?.number ?? null, title: titles.get(other) ?? null })),
      })),
      category: place.category,
      length: { min: planDoc.lengthMin, max: planDoc.lengthMax },
      planVersion: plan.version,
      written: stored !== null,
      status: (stored?.status as WikiDocStatus | undefined) ?? null,
      writtenFromPlanVersion: stored?.planVersion ?? null,
      repoSha: stored?.repoSha ?? null,
      updatedAt: stored?.updatedAt.toISOString() ?? null,
      counts,
      unsourcedShare: unsourcedShare(counts),
      sections,
      footnotes: footnoteViews,
      entries: viaEntries,
    };
  }

  /**
   * Every document of the confirmed plan, and every section whose title no other document shares, in
   * title order (contract `docs.reads.index`).
   */
  async index(ownerId: string, spaceId: string): Promise<WikiDocsIndex> {
    await this.requireSpace(ownerId, spaceId);
    const plan = await this.confirmedPlan(this.prisma, ownerId, spaceId);
    if (!plan) return { spaceId, plan: null, items: [] };
    const docs = await this.prisma.wikiDoc.findMany({
      where: { ownerId, spaceId },
      select: { slug: true, sections: { select: { key: true } } },
    });
    const written = new Map(docs.map((doc) => [doc.slug, new Set(doc.sections.map((section) => section.key))]));
    const numbers = numbering(plan);
    // A title more than one document has is a generic one — known pitfalls, conventions, overview.
    const shared = new Map<string, Set<string>>();
    for (const doc of plan.docs) {
      for (const section of doc.sections) {
        const title = section.title.trim();
        shared.set(title, (shared.get(title) ?? new Set()).add(doc.slug));
      }
    }
    const items: WikiDocsIndexItem[] = [];
    for (const doc of plan.docs) {
      const place = numbers.get(doc.slug)!;
      const category = { key: place.category.key, title: place.category.title };
      items.push({
        kind: 'doc',
        title: doc.title,
        docSlug: doc.slug,
        docNumber: place.number,
        docTitle: doc.title,
        sectionKey: null,
        sectionNumber: null,
        category,
        written: written.has(doc.slug),
      });
      doc.sections.forEach((section, i) => {
        if ((shared.get(section.title.trim())?.size ?? 0) > 1) return;
        items.push({
          kind: 'section',
          title: section.title,
          docSlug: doc.slug,
          docNumber: place.number,
          docTitle: doc.title,
          sectionKey: section.key,
          sectionNumber: i + 1,
          category,
          written: written.get(doc.slug)?.has(section.key) ?? false,
        });
      });
    }
    items.sort((a, b) => {
      const x = a.title.toLowerCase();
      const y = b.title.toLowerCase();
      if (x !== y) return x < y ? -1 : 1;
      if (a.docNumber !== b.docNumber) return a.docNumber < b.docNumber ? -1 : 1;
      return (a.sectionNumber ?? 0) - (b.sectionNumber ?? 0);
    });
    return { spaceId, plan: { version: plan.version, confirmedAt: plan.confirmedAt!.toISOString() }, items };
  }

  // ── The versions a section keeps (contract `docs.versions.reads`) ─────────────────────────────

  /**
   * A section's versions, newest first, at most `perSection` (contract `docs.versions.reads.versions`): each compared
   * sentence by sentence with the text that replaced it — the next version's, or the section as it stands for the
   * newest. Another owner's space, and a section the confirmed plan does not have, are the plain 404.
   */
  async sectionVersions(ownerId: string, spaceId: string, slug: string, key: string): Promise<WikiDocSectionVersions> {
    await this.requireSpace(ownerId, spaceId);
    const plan = await this.confirmedPlan(this.prisma, ownerId, spaceId);
    const planDoc = plan?.docs.find((doc) => doc.slug === slug);
    if (!planDoc || !planDoc.sections.some((section) => section.key === key)) throw new NotFoundException('no such section in this space\'s plan');
    const [versions, current] = await Promise.all([
      this.prisma.wikiDocSectionVersion.findMany({
        where: { ownerId, spaceId, docSlug: slug, sectionKey: key },
        orderBy: { seq: 'desc' },
        take: WIKI_DOC_VERSIONS.perSection,
        select: VERSION_READ_SELECT,
      }),
      this.currentTexts(ownerId, spaceId, [{ slug, key }]),
    ]);
    let after = current.get(`${slug}#${key}`) ?? [];
    return {
      spaceId,
      slug,
      key,
      versions: versions.map((version) => {
        const before = keptTexts(version.sentences);
        const { rows, changed } = wikiDocSentenceDiff(before, after);
        after = before;
        return { id: version.id, reason: reasonOf(version), at: version.replacedAt.toISOString(), replacedBy: replacedByOf(version), changed, rows };
      }),
    };
  }

  /**
   * Activity's Docs rows (contract `docs.versions.reads.changes`): the space's versions of the sections the confirmed
   * plan has, newest first, at most `changesListed`, each with how many sentences the write that kept it changed.
   * Every version newer than a row listed is listed too, so what replaced a row is the next listed version of its
   * section, or the section as it stands. Among them, newest first by when each happened, the space's follow jobs that
   * left sections for the next maintenance run (`docs.follow.daily`), each a `left` row its report says.
   */
  async docChanges(ownerId: string, spaceId: string): Promise<WikiDocChanges> {
    await this.requireSpace(ownerId, spaceId);
    const plan = await this.confirmedPlan(this.prisma, ownerId, spaceId);
    if (!plan) return { spaceId, changes: [] };
    const left = await wikiDocsFollowLeftRows(this.prisma, { ownerId, spaceId, limit: WIKI_DOC_VERSIONS.changesListed });
    const withLeft = (changes: WikiDocChangeRow[]): WikiDocChanges => ({
      spaceId,
      changes: [...changes, ...left]
        // Stable: a version and a left row of the same moment keep the order they came in.
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
        .slice(0, WIKI_DOC_VERSIONS.changesListed),
    });
    const numbers = numbering(plan);
    const places = new Map<string, { slug: string; key: string; where: string; title: string }>();
    for (const doc of plan.docs) {
      doc.sections.forEach((section, i) => places.set(`${doc.slug}#${section.key}`, {
        slug: doc.slug, key: section.key, where: wikiChatWhere(numbers.get(doc.slug)!.number, i + 1), title: section.title,
      }));
    }
    if (places.size === 0) return withLeft([]);
    const pairs = [...places.values()].map((place) => Prisma.sql`(${place.slug}, ${place.key})`);
    const rows = await this.prisma.$queryRaw<VersionRow[]>(Prisma.sql`
      SELECT v."id"::text AS "id", v."doc_slug" AS "docSlug", v."section_key" AS "sectionKey", v."sentences" AS "sentences",
             v."reason" AS "reason", v."reason_title" AS "reasonTitle", v."reason_sha" AS "reasonSha",
             v."reason_plan_version" AS "reasonPlanVersion", v."replaced_at" AS "replacedAt"
        FROM "wiki_doc_section_version" v
       WHERE v."owner_id" = ${ownerId}::uuid AND v."space_id" = ${spaceId}::uuid
         AND (v."doc_slug", v."section_key") IN (${Prisma.join(pairs)})
       ORDER BY v."seq" DESC
       LIMIT ${WIKI_DOC_VERSIONS.changesListed}`);
    const current = await this.currentTexts(
      ownerId,
      spaceId,
      [...new Set(rows.map((row) => `${row.docSlug}#${row.sectionKey}`))].map((at) => places.get(at)!),
    );
    const after = new Map<string, string[]>();
    const changes = rows.map((row): WikiDocChangeRow => {
      const at = `${row.docSlug}#${row.sectionKey}`;
      const before = keptTexts(row.sentences);
      const { changed } = wikiDocSentenceDiff(before, after.get(at) ?? current.get(at) ?? []);
      after.set(at, before);
      const place = places.get(at)!;
      return {
        kind: 'section',
        doc: row.docSlug,
        key: row.sectionKey,
        where: place.where,
        title: place.title,
        versionId: row.id,
        reason: reasonOf(row),
        at: row.replacedAt.toISOString(),
        changed,
      };
    });
    return withLeft(changes);
  }

  /** The newest version each section of one document kept, for the document read's `change`. */
  private async latestVersions(ownerId: string, spaceId: string, slug: string): Promise<VersionRow[]> {
    return this.prisma.$queryRaw<VersionRow[]>(Prisma.sql`
      SELECT DISTINCT ON (v."section_key")
             v."id"::text AS "id", v."doc_slug" AS "docSlug", v."section_key" AS "sectionKey", v."sentences" AS "sentences",
             v."reason" AS "reason", v."reason_title" AS "reasonTitle", v."reason_sha" AS "reasonSha",
             v."reason_plan_version" AS "reasonPlanVersion", v."replaced_at" AS "replacedAt"
        FROM "wiki_doc_section_version" v
       WHERE v."owner_id" = ${ownerId}::uuid AND v."space_id" = ${spaceId}::uuid AND v."doc_slug" = ${slug}
       ORDER BY v."section_key", v."seq" DESC`);
  }

  /** The sentences these sections hold now, by `<slug>#<key>`; one not written holds none. */
  private async currentTexts(ownerId: string, spaceId: string, sections: ReadonlyArray<{ slug: string; key: string }>): Promise<Map<string, string[]>> {
    if (sections.length === 0) return new Map();
    const wanted = new Set(sections.map((section) => `${section.slug}#${section.key}`));
    const rows = await this.prisma.wikiDocSection.findMany({
      where: { ownerId, key: { in: [...new Set(sections.map((section) => section.key))] }, doc: { spaceId, slug: { in: [...new Set(sections.map((section) => section.slug))] } } },
      select: { key: true, doc: { select: { slug: true } }, sentences: { orderBy: { position: 'asc' }, select: { text: true } } },
    });
    return new Map(rows
      .filter((row) => wanted.has(`${row.doc.slug}#${row.key}`))
      .map((row) => [`${row.doc.slug}#${row.key}`, row.sentences.map((sentence) => sentence.text)]));
  }
}

function staleWrite(named: number, confirmed: number): WikiRefusalError {
  return new WikiRefusalError({
    code: 'WIKI_PLAN_STALE',
    message:
      `this document was written from plan version ${named}, and the plan in force is version ${confirmed}: nothing was written. `
        + 'Read the plan again and write the document from the version the owner confirmed.',
  });
}

/** Whether a ref is a row's id, in either spelling. */
function isRowId(ref: string): boolean {
  try {
    toUuid(ref);
    return true;
  } catch {
    return false;
  }
}
