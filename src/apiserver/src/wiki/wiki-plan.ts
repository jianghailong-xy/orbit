import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import {
  toUuid,
  WIKI_ENTRY_KINDS,
  WIKI_PLAN_JOB_OUTCOMES,
  WIKI_PLAN_JOB_RULES,
  WIKI_PLAN_REBUILD,
  WIKI_PLAN_FACT_KINDS,
  WIKI_PLAN_GATE_CHECKS,
  WIKI_PLAN_NEW_FIELD_LEVELS,
  WIKI_PLAN_PROPOSAL_ACTIONS,
  WIKI_PLAN_REPO_REF_KINDS,
  WIKI_PLAN_RULES,
  WIKI_PLAN_SCHEMA,
  WIKI_PLAN_SECTION_KINDS,
  WIKI_SLUG_PATTERN,
  type WikiEntryKind,
  type WikiPlanCategory,
  type WikiPlanDecisionResult,
  type WikiPlanDoc,
  type WikiPlanDocInput,
  type WikiPlanDraftAnswer,
  type WikiPlanFactKind,
  type WikiPlanGateCheck,
  type WikiPlanGateError,
  type WikiPlanGateNote,
  type WikiPlanGateReport,
  type WikiPlanJob,
  type WikiPlanJobOutcome,
  type WikiPlanBuildResult,
  type WikiPlanRedraftResult,
  type WikiPlanSupportBuildResult,
  type WikiPlanNewField,
  type WikiPlanNewFieldLevel,
  type WikiPlanOrigin,
  type WikiPlanProposal,
  type WikiPlanProposalStatus,
  type WikiPlanRepoCheck,
  type WikiPlanRepoRefKind,
  type WikiPlanSchemaLevel,
  type WikiPlanSectionKind,
  type WikiPlanState,
  type WikiPlanStatus,
  type WikiPlanTopic,
  type WikiPlanVersion,
  type WikiPlanVersionSummary,
  type WikiSupportSpaces,
  type WikiChatPlanChangeView,
  type WikiChatPlanMove,
  type WikiChatPlanSectionChange,
  wikiPlanChangeIds,
  wikiPlanFieldsId,
  wikiPlanMoveId,
  wikiPlanSectionId,
  wikiSpaceSettings,
} from '@orbit/shared';
import { redactSecrets } from '../common/secret-redaction';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { wikiPlanTopicsBrief } from '../wiki-worker/wiki-plan-materials';
import {
  finishWikiPlanJob,
  requestWikiPlanBuild,
  requestWikiPlanJob,
  requestWikiPlanRebuild,
  wikiPlanJobById,
  wikiPlanJobOfSpace,
  type WikiPlanJobEnd,
} from './wiki-plan-job';
import { spaceProjectIds } from './wiki-maintenance';
import { currentWikiRollout, wikiDisabledError, wikiOnFor } from './wiki-rollout';
import { WikiRefusalError } from './wiki.service';

/**
 * The plan (criterion 11; contracts/wiki.contract.json `plan`, migration 0325): the documents a wiki
 * is written as, drafted by the local model, checked by the gate below, and confirmed by the owner
 * before anything is written from it.
 *
 * VERSIONS, AND WHAT NEVER CHANGES. A version's documents and sections are only ever inserted. An
 * edit, a redraft or an accepted proposal is a new version, written in one transaction under the
 * space row's lock; the one row an existing version ever has updated is its own `wiki_plan` row, when
 * it is confirmed or superseded. So the version the owner confirmed is, byte for byte, the version the
 * documents are written from (`requireConfirmedPlan`), until the owner confirms another.
 *
 * THE GATE (contract `plan.gate`). The model drafts and revises; the gate holds what is stored to the plan's
 * rules, and answers everything it found at once, each with where it is and which check found it, so the
 * drafting job can hand the list back to the model and ask again — and what its last round leaves, it settles
 * before it submits (wiki-worker/wiki-plan-gate.ts `wikiPlanSettle`), so what this gate refuses of a job's last
 * draft is a fault, not the draft's:
 *
 *   schema      every field is one the schema has (`WIKI_PLAN_SCHEMA`) — or one the draft declares in
 *               `newFields` as needing adding, whose values are kept apart as `extra` — of the right
 *               type, within its limits, and a section's kind one of the closed set;
 *   docCount    a plan has `rules.docsCeiling` documents at most. Its target (`rules.docsMin`–`rules.docsMax`
 *               unless the request names its own) is what the job is held to, and it is the owner who may
 *               take a draft outside it; a change to a version does not take it further out;
 *   protected   a document the version it revises protects is in the new one exactly as it was, and
 *               only the owner protects one;
 *   references  every project, topic and entry kind a section's session condition names exists, every
 *               document's category is one of the plan's, and every document a scope leaves something
 *               to is one of the plan's.
 *
 * A closed-set value — a section's kind, an entry kind, a topic, a declared field's level, a fact's kind —
 * is read with whatever backticks or quotes wrap the whole of it taken off (`unwrapped`), and an error
 * names a value the request gave as a JSON string (`quoted`), so what is wrong with it shows (contract
 * `plan.gate.values`).
 *
 * What it does NOT check is the repository: a file, a docs section or a symbol exists only in a
 * checkout, which the server has none of. The drafting job checks those on the space's snapshot, at a sha
 * (wiki-worker/wiki-plan-gate.ts), and the server keeps what it reported beside the version (`repoCheck`,
 * `repoSha`) for the owner to read: a version made from it carries it on, as far as its references are still there.
 *
 * WHO. A draft and a proposal come from the wiki worker's jobs — a plan job's draft (`submitServerDraft`) and a
 * maintenance run's proposal (`proposeServer`), each naming its wiki_job; everything else a person does — read,
 * edit, confirm, accept or reject — comes through the user door and is refused WIKI_OWNER_CHANNEL_ONLY when it
 * carries a session header. No MCP tool reaches either (hard constraint 2).
 *
 * NOT A SESSIONS OR PROJECTS DEPENDENCY: this reads the wiki's rows, the owner's project titles and one
 * session row, through Prisma, like the articles beside it.
 */

// ── The shape a plan is kept in ─────────────────────────────────────────────────────────────────

/** A section's session condition, projects by id once references are resolved. */
interface PlanSessions {
  projects: string[];
  since: string | null;
  until: string | null;
  keywords: string[];
  anchorPaths: string[];
  entryKinds: string[];
  topics: string[];
  evidence: string;
}

interface PlanSources {
  docs: Array<{ path: string; section: string | null }>;
  code: Array<{ path: string; symbols: string[] }>;
  contracts: Array<{ path: string }>;
  sessions: PlanSessions | null;
}

const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * The projects a session condition names, as ids, whichever way they are spelled. A version stores each
 * project as the id its reference resolved to (`resolve`); a read of a version names each as { id, title }
 * (`views`, contract `plan.reads.version`). A reader that got the read's shape once passed the objects
 * on as ids: `::uuid[]` refused them with 22P02, and the server's maintenance run wrote no document (P10,
 * 2026-10-09). So every reader of a condition takes its projects through here: a stored id is that id, a
 * read's { id, title } is its id, and anything else names no project and is left out. The order and any
 * repeat are kept, because the documents' fingerprint lists the projects as the read lists them.
 */
export function wikiPlanProjectIds(projects: unknown): string[] {
  if (!Array.isArray(projects)) return [];
  return projects.flatMap((project) => {
    const id = typeof project === 'string' ? project : (project !== null && typeof project === 'object' ? (project as { id?: unknown }).id : null);
    return typeof id === 'string' && PROJECT_ID.test(id) ? [id.toLowerCase()] : [];
  });
}

/** A section's sources as a version stores them, its session condition's projects read by `wikiPlanProjectIds`. */
function planSourcesOf(stored: unknown): PlanSources {
  const sources = stored as PlanSources;
  return sources.sessions ? { ...sources, sessions: { ...sources.sessions, projects: wikiPlanProjectIds(sources.sessions.projects) } } : sources;
}

interface PlanSection {
  /** Null until `assignKeys` gives it one. */
  key: string | null;
  title: string;
  kind: WikiPlanSectionKind;
  covers: string;
  length: number;
  sources: PlanSources;
  extra: Record<string, unknown>;
}

interface PlanDoc {
  category: string;
  slug: string;
  title: string;
  question: string;
  audience: string[];
  scopeIn: string[];
  scopeOut: Array<{ text: string; docs: string[] }>;
  length: { min: number; max: number };
  protected: boolean;
  extra: Record<string, unknown>;
  sections: PlanSection[];
}

interface PlanCategory {
  key: string;
  title: string;
  question: string;
  forAgents: boolean;
  extra: Record<string, unknown>;
}

/** A plan as the gate reads it and a version stores it. */
interface PlanContent {
  categories: PlanCategory[];
  docs: PlanDoc[];
  newFields: WikiPlanNewField[];
}

/** Where each of a plan's project and topic names sits, so a resolution can answer at the right path. */
interface Named {
  path: string;
  value: string;
}

// ── The schema check ────────────────────────────────────────────────────────────────────────────

const SLUG = new RegExp(WIKI_SLUG_PATTERN, 'u');
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

/** Characters, as code points: what every limit counts. */
function chars(text: string): number {
  return Array.from(text).length;
}

/** What a message would not show: controls, format characters (a zero-width space, a BOM), separators, and every space but U+0020. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}]/gu;

/**
 * A value the request gave, as an error names it back (contract `plan.gate.values`): a JSON string, with
 * every character that would not show written as \uXXXX, so the backticks around a value, a space at
 * either end and an invisible character all show. 10-01: «`decision` is no kind of entry: one of
 * principle, convention, decision, …» read as decision refused for not being decision, three rounds
 * running. The runner's gate wrote the same (wiki_verify.go `wikiQuote`, before P11).
 */
export function quoted(value: string): string {
  return JSON.stringify(value).replace(UNSEEN, (c) =>
    c === ' ' ? c : Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join(''));
}

/** What a model wraps a whole value in: backticks, and quotes of every kind. */
const WRAPPERS: ReadonlyArray<readonly [string, string]> = [['`', '`'], ['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['«', '»']];

/**
 * A closed-set value as the gate reads it (contract `plan.gate.values`): the whitespace at either end
 * taken off, then whatever backticks or quotes wrap the whole of it — a pair at its two ends with no more
 * of either inside — as often as they do: `decision` reads decision. Only the wrapping goes: `a` and `b`
 * is no wrapped value, and a value that is not in the set is still refused. The runner's gate read the
 * same (wiki_verify.go `wikiUnwrap`, before P11), save the very edge: the whitespace taken off is the union of
 * what the two readers trimmed — every Unicode space, U+0085 among them (Go's TrimSpace), and U+FEFF (JavaScript's
 * trim), a value either side accepted read here too (P10, 2026-10-08: the server takes the union and does
 * not go back to the runner refusing a BOM).
 */
export function unwrapped(value: string): string {
  let text = value.replace(/^[\s\u0085]+|[\s\u0085]+$/gu, '');
  for (;;) {
    const pair = WRAPPERS.find(([open, close]) => {
      if (text.length < open.length + close.length || !text.startsWith(open) || !text.endsWith(close)) return false;
      const held = text.slice(open.length, text.length - close.length);
      return !held.includes(open) && !held.includes(close);
    });
    if (!pair) return text;
    text = text.slice(pair[0].length, text.length - pair[1].length).replace(/^[\s\u0085]+|[\s\u0085]+$/gu, '');
  }
}

/**
 * One walk of a request, collecting every error rather than stopping at the first: the drafting job
 * hands the whole list back to the model, and a model told one mistake at a time needs a round each.
 */
class Walk {
  readonly errors: WikiPlanGateError[] = [];
  /** Every project and topic a session condition names, to be resolved against the database. */
  readonly projects: Named[] = [];
  readonly topics: Named[] = [];

  constructor(
    /** The fields the plan declares as needing adding, by level: what `extra` may carry. */
    private readonly declared: ReadonlyMap<WikiPlanNewFieldLevel, ReadonlySet<string>>,
  ) {}

  fail(check: WikiPlanGateCheck, path: string, message: string): void {
    this.errors.push({ check, path, message });
  }

  /** An object whose keys are all the schema's for `level`; anything else is named, once each. */
  object(value: unknown, path: string, level: WikiPlanSchemaLevel): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      this.fail('schema', path, 'must be an object');
      return null;
    }
    const record = value as Record<string, unknown>;
    const known = new Set<string>(WIKI_PLAN_SCHEMA[level]);
    const holdsExtra = (WIKI_PLAN_NEW_FIELD_LEVELS as readonly string[]).includes(level);
    for (const key of Object.keys(record)) {
      if (known.has(key)) continue;
      const declared = holdsExtra && this.declared.get(level as WikiPlanNewFieldLevel)?.has(key);
      this.fail(
        'schema',
        `${path}.${key}`,
        declared
          ? `${quoted(key)} is declared in newFields as needing adding: put its value under ${path}.extra.${key}, not beside the schema's fields`
          : `${quoted(key)} is not a field of the plan schema (${WIKI_PLAN_SCHEMA[level].join(', ')}): remove it`
            + (holdsExtra ? `, or declare it in newFields at "${level}" and put its value under extra` : ''),
      );
    }
    return record;
  }

  /** The values a level's declared new fields carry: only declared names, and within the size limit. */
  extra(value: unknown, path: string, level: WikiPlanNewFieldLevel): Record<string, unknown> {
    if (value === undefined || value === null) return {};
    if (typeof value !== 'object' || Array.isArray(value)) {
      this.fail('schema', path, 'must be an object of the fields newFields declares, by name');
      return {};
    }
    const out: Record<string, unknown> = {};
    const declared = this.declared.get(level) ?? new Set<string>();
    for (const [name, field] of Object.entries(value as Record<string, unknown>)) {
      if (!declared.has(name)) {
        this.fail('schema', `${path}.${name}`, `${quoted(name)} is not declared in newFields at "${level}": declare it as needing adding, or remove it`);
        continue;
      }
      out[name] = field;
    }
    if (JSON.stringify(out).length > WIKI_PLAN_RULES.extraMaxChars) {
      this.fail('schema', path, `the declared fields' values are at most ${WIKI_PLAN_RULES.extraMaxChars} characters of JSON`);
    }
    return out;
  }

  text(value: unknown, path: string, max: number, required: boolean): string {
    if (value === undefined || value === null) {
      if (required) this.fail('schema', path, 'is required');
      return '';
    }
    if (typeof value !== 'string') {
      this.fail('schema', path, 'must be a string');
      return '';
    }
    const text = value.trim();
    if (required && text === '') this.fail('schema', path, 'must not be empty');
    if (chars(text) > max) this.fail('schema', path, `is at most ${max} characters`);
    return text;
  }

  slug(value: unknown, path: string): string {
    const text = this.text(value, path, 64, true);
    if (text !== '' && !SLUG.test(text)) this.fail('schema', path, `must be a slug: lowercase letters and digits joined by single hyphens (${WIKI_SLUG_PATTERN})`);
    return text;
  }

  integer(value: unknown, path: string, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      this.fail('schema', path, 'must be a whole number');
      return min;
    }
    if (value < min || value > max) this.fail('schema', path, `must be from ${min} to ${max}`);
    return value;
  }

  boolean(value: unknown, path: string): boolean {
    if (value === undefined || value === null) return false;
    if (typeof value !== 'boolean') {
      this.fail('schema', path, 'must be true or false');
      return false;
    }
    return value;
  }

  list(value: unknown, path: string, minItems = 0): unknown[] {
    if (value === undefined || value === null) {
      if (minItems > 0) this.fail('schema', path, `is required: at least ${minItems}`);
      return [];
    }
    if (!Array.isArray(value)) {
      this.fail('schema', path, 'must be a list');
      return [];
    }
    if (value.length < minItems) this.fail('schema', path, `must have at least ${minItems}`);
    if (value.length > WIKI_PLAN_RULES.listMaxItems) this.fail('schema', path, `has at most ${WIKI_PLAN_RULES.listMaxItems} items`);
    return value.slice(0, WIKI_PLAN_RULES.listMaxItems);
  }

  texts(value: unknown, path: string, minItems = 0): string[] {
    return this.list(value, path, minItems).map((item, i) => this.text(item, `${path}[${i}]`, WIKI_PLAN_RULES.textMaxChars, true));
  }

  /** A required value of a closed set — a kind, a topic, a level — read unwrapped: what wraps the whole of it is no part of it. */
  closed(value: unknown, path: string, max: number): string {
    const refused = this.errors.length;
    const text = unwrapped(this.text(value, path, max, true));
    if (text === '' && this.errors.length === refused) this.fail('schema', path, 'must not be empty');
    return text;
  }

  closedList(value: unknown, path: string): string[] {
    return this.list(value, path).map((item, i) => this.closed(item, `${path}[${i}]`, WIKI_PLAN_RULES.textMaxChars));
  }

  date(value: unknown, path: string): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
      this.fail('schema', path, 'must be a date written YYYY-MM-DD, or null');
      return null;
    }
    return value;
  }

  // ── The levels ──────────────────────────────────────────────────────────────────────────────

  category(value: unknown, path: string): PlanCategory | null {
    const raw = this.object(value, path, 'category');
    if (!raw) return null;
    return {
      key: this.slug(raw.key, `${path}.key`),
      title: this.text(raw.title, `${path}.title`, WIKI_PLAN_RULES.titleMaxChars, true),
      question: this.text(raw.question, `${path}.question`, WIKI_PLAN_RULES.questionMaxChars, false),
      forAgents: this.boolean(raw.forAgents, `${path}.forAgents`),
      extra: this.extra(raw.extra, `${path}.extra`, 'category'),
    };
  }

  doc(value: unknown, path: string): PlanDoc | null {
    const raw = this.object(value, path, 'doc');
    if (!raw) return null;
    const length = this.object(raw.length, `${path}.length`, 'length');
    const min = length ? this.integer(length.min, `${path}.length.min`, 1, WIKI_PLAN_RULES.lengthMaxChars) : 1;
    const max = length ? this.integer(length.max, `${path}.length.max`, 1, WIKI_PLAN_RULES.lengthMaxChars) : 1;
    if (length && max < min) this.fail('schema', `${path}.length`, 'max must not be below min');
    const sections = Array.isArray(raw.sections) ? raw.sections.slice(0, WIKI_PLAN_RULES.sectionsMax) : [];
    if (!Array.isArray(raw.sections) || raw.sections.length === 0) {
      this.fail('schema', `${path}.sections`, 'is required: the document\'s outline, one section at least');
    } else if (raw.sections.length > WIKI_PLAN_RULES.sectionsMax) {
      this.fail('schema', `${path}.sections`, `a document has at most ${WIKI_PLAN_RULES.sectionsMax} sections`);
    }
    const doc: PlanDoc = {
      category: this.slug(raw.category, `${path}.category`),
      slug: this.slug(raw.slug, `${path}.slug`),
      title: this.text(raw.title, `${path}.title`, WIKI_PLAN_RULES.titleMaxChars, true),
      question: this.text(raw.question, `${path}.question`, WIKI_PLAN_RULES.questionMaxChars, true),
      audience: this.texts(raw.audience, `${path}.audience`, 1),
      scopeIn: this.texts(raw.scopeIn, `${path}.scopeIn`, 1),
      scopeOut: this.list(raw.scopeOut, `${path}.scopeOut`).flatMap((item, i) => {
        const at = `${path}.scopeOut[${i}]`;
        const out = this.object(item, at, 'scopeOut');
        if (!out) return [];
        return [{ text: this.text(out.text, `${at}.text`, WIKI_PLAN_RULES.textMaxChars, true), docs: this.list(out.docs, `${at}.docs`).map((slug, j) => this.slug(slug, `${at}.docs[${j}]`)) }];
      }),
      length: { min, max },
      protected: this.boolean(raw.protected, `${path}.protected`),
      extra: this.extra(raw.extra, `${path}.extra`, 'doc'),
      sections: sections.flatMap((item, i) => {
        const section = this.section(item, `${path}.sections[${i}]`);
        return section ? [section] : [];
      }),
    };
    const keys = new Set<string>();
    doc.sections.forEach((section, i) => {
      if (section.key === null) return;
      if (keys.has(section.key)) this.fail('schema', `${path}.sections[${i}].key`, `${quoted(section.key)} is the key of an earlier section of this document`);
      keys.add(section.key);
    });
    return doc;
  }

  section(value: unknown, path: string): PlanSection | null {
    const raw = this.object(value, path, 'section');
    if (!raw) return null;
    const kind = this.closed(raw.kind, `${path}.kind`, 64);
    if (kind !== '' && !(WIKI_PLAN_SECTION_KINDS as readonly string[]).includes(kind)) {
      this.fail('schema', `${path}.kind`, `${quoted(kind)} is not a section kind: one of ${WIKI_PLAN_SECTION_KINDS.join(', ')}`);
    }
    return {
      key: raw.key === undefined || raw.key === null ? null : this.slug(raw.key, `${path}.key`),
      title: this.text(raw.title, `${path}.title`, WIKI_PLAN_RULES.titleMaxChars, true),
      kind: kind as WikiPlanSectionKind,
      covers: this.text(raw.covers, `${path}.covers`, WIKI_PLAN_RULES.coversMaxChars, true),
      length: this.integer(raw.length, `${path}.length`, 1, WIKI_PLAN_RULES.lengthMaxChars),
      sources: this.sources(raw.sources, `${path}.sources`),
      extra: this.extra(raw.extra, `${path}.extra`, 'section'),
    };
  }

  sources(value: unknown, path: string): PlanSources {
    const raw = this.object(value, path, 'sources');
    const empty: PlanSources = { docs: [], code: [], contracts: [], sessions: null };
    if (!raw) return empty;
    const max = WIKI_PLAN_RULES.textMaxChars;
    return {
      docs: this.list(raw.docs, `${path}.docs`).flatMap((item, i) => {
        const at = `${path}.docs[${i}]`;
        const doc = this.object(item, at, 'docSource');
        if (!doc) return [];
        const section = doc.section === undefined || doc.section === null ? null : this.text(doc.section, `${at}.section`, max, true);
        return [{ path: this.text(doc.path, `${at}.path`, max, true), section }];
      }),
      code: this.list(raw.code, `${path}.code`).flatMap((item, i) => {
        const at = `${path}.code[${i}]`;
        const code = this.object(item, at, 'codeSource');
        if (!code) return [];
        return [{ path: this.text(code.path, `${at}.path`, max, true), symbols: this.texts(code.symbols, `${at}.symbols`) }];
      }),
      contracts: this.list(raw.contracts, `${path}.contracts`).flatMap((item, i) => {
        const at = `${path}.contracts[${i}]`;
        const contract = this.object(item, at, 'contractSource');
        return contract ? [{ path: this.text(contract.path, `${at}.path`, max, true) }] : [];
      }),
      sessions: raw.sessions === undefined || raw.sessions === null ? null : this.sessions(raw.sessions, `${path}.sessions`),
    };
  }

  sessions(value: unknown, path: string): PlanSessions | null {
    const raw = this.object(value, path, 'sessions');
    if (!raw) return null;
    const since = this.date(raw.since, `${path}.since`);
    const until = this.date(raw.until, `${path}.until`);
    if (since !== null && until !== null && since > until) this.fail('schema', `${path}.until`, 'must not be before since');
    const projects = this.texts(raw.projects, `${path}.projects`);
    projects.forEach((project, i) => project !== '' && this.projects.push({ path: `${path}.projects[${i}]`, value: project }));
    const topics = this.closedList(raw.topics, `${path}.topics`);
    topics.forEach((topic, i) => topic !== '' && this.topics.push({ path: `${path}.topics[${i}]`, value: topic }));
    const entryKinds = this.closedList(raw.entryKinds, `${path}.entryKinds`);
    entryKinds.forEach((kind, i) => {
      if (kind !== '' && !(WIKI_ENTRY_KINDS as readonly string[]).includes(kind)) {
        this.fail('references', `${path}.entryKinds[${i}]`, `${quoted(kind)} is no kind of entry: one of ${WIKI_ENTRY_KINDS.join(', ')}`);
      }
    });
    return {
      projects,
      since,
      until,
      keywords: this.texts(raw.keywords, `${path}.keywords`),
      anchorPaths: this.texts(raw.anchorPaths, `${path}.anchorPaths`),
      entryKinds,
      topics,
      evidence: this.text(raw.evidence, `${path}.evidence`, WIKI_PLAN_RULES.textMaxChars, false),
    };
  }

  newFields(value: unknown, path: string): WikiPlanNewField[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      this.fail('schema', path, 'must be a list');
      return [];
    }
    if (value.length > WIKI_PLAN_RULES.newFieldsMax) this.fail('schema', path, `has at most ${WIKI_PLAN_RULES.newFieldsMax} items`);
    return value.slice(0, WIKI_PLAN_RULES.newFieldsMax).flatMap((item, i) => {
      const at = `${path}[${i}]`;
      const raw = this.object(item, at, 'newField');
      if (!raw) return [];
      const level = this.closed(raw.at, `${at}.at`, 32);
      if (level !== '' && !(WIKI_PLAN_NEW_FIELD_LEVELS as readonly string[]).includes(level)) {
        this.fail('schema', `${at}.at`, `a field may be declared at ${WIKI_PLAN_NEW_FIELD_LEVELS.join(', ')}`);
      }
      const name = this.text(raw.name, `${at}.name`, 64, true);
      if (name !== '' && !/^[A-Za-z][A-Za-z0-9]*$/u.test(name)) this.fail('schema', `${at}.name`, 'must be a camelCase name');
      if ((WIKI_PLAN_SCHEMA[level as WikiPlanSchemaLevel] as readonly string[] | undefined)?.includes(name)) {
        this.fail('schema', `${at}.name`, `${quoted(name)} is a field the schema already has at "${level}"`);
      }
      return [{ at: level as WikiPlanNewFieldLevel, name, why: this.text(raw.why, `${at}.why`, WIKI_PLAN_RULES.textMaxChars, true) }];
    });
  }
}

/** Which names each level's `extra` may carry. */
function declaredOf(newFields: readonly WikiPlanNewField[]): Map<WikiPlanNewFieldLevel, Set<string>> {
  const out = new Map<WikiPlanNewFieldLevel, Set<string>>();
  for (const field of newFields) {
    if (!out.has(field.at)) out.set(field.at, new Set());
    out.get(field.at)!.add(field.name);
  }
  return out;
}

/** The checks on a whole plan that no single document can make: unique keys and slugs, and the plan's own references. */
function checkWhole(walk: Walk, plan: PlanContent, prefix: string): void {
  const categories = new Set<string>();
  plan.categories.forEach((category, i) => {
    if (categories.has(category.key)) walk.fail('schema', `${prefix}categories[${i}].key`, `${quoted(category.key)} is the key of an earlier category`);
    categories.add(category.key);
  });
  const slugs = new Set<string>();
  plan.docs.forEach((doc, i) => {
    if (slugs.has(doc.slug)) walk.fail('schema', `${prefix}docs[${i}].slug`, `${quoted(doc.slug)} is the slug of an earlier document`);
    slugs.add(doc.slug);
  });
  plan.docs.forEach((doc, i) => {
    if (doc.category !== '' && !categories.has(doc.category)) {
      walk.fail('references', `${prefix}docs[${i}].category`, `${quoted(doc.category)} is not one of the plan's categories (${[...categories].join(', ')})`);
    }
    doc.scopeOut.forEach((out, j) => out.docs.forEach((slug, k) => {
      if (slug !== '' && !slugs.has(slug)) {
        walk.fail('references', `${prefix}docs[${i}].scopeOut[${j}].docs[${k}]`, `${quoted(slug)} is no document of this plan: name the document it is left to by its slug`);
      }
    }));
  });
}

/** A draft's plan, walked: its content and everything wrong with its shape. Paths start at `prefix`. */
function walkDraft(value: unknown, prefix = 'plan.'): { plan: PlanContent; walk: Walk } {
  const pre = new Walk(new Map());
  const raw = pre.object(value, prefix.replace(/\.$/u, ''), 'draft');
  const newFields = raw ? pre.newFields(raw.newFields, `${prefix}newFields`) : [];
  const walk = new Walk(declaredOf(newFields));
  walk.errors.push(...pre.errors);
  const categories = raw ? walk.list(raw.categories, `${prefix}categories`, 1) : [];
  if (raw && Array.isArray(raw.categories) && raw.categories.length > WIKI_PLAN_RULES.categoriesMax) {
    walk.fail('schema', `${prefix}categories`, `a plan has at most ${WIKI_PLAN_RULES.categoriesMax} categories`);
  }
  // Documents are counted by the docCount check, not cut by the list limit.
  const docs = raw && Array.isArray(raw.docs) ? raw.docs.slice(0, WIKI_PLAN_RULES.docsCeiling + 1) : [];
  if (raw && !Array.isArray(raw.docs)) walk.fail('schema', `${prefix}docs`, 'must be a list');
  const plan: PlanContent = {
    categories: categories.flatMap((item, i) => {
      const category = walk.category(item, `${prefix}categories[${i}]`);
      return category ? [category] : [];
    }),
    docs: docs.flatMap((item, i) => {
      const doc = walk.doc(item, `${prefix}docs[${i}]`);
      return doc ? [doc] : [];
    }),
    newFields,
  };
  checkWhole(walk, plan, prefix);
  return { plan, walk };
}

/**
 * What this gate's schema check finds in a draft's plan, read with no database: the wiki worker runs it on a round's
 * draft before it submits it, so that a shape the server would refuse goes back to the model in a round that can
 * still redo it, rather than first being heard on the last.
 */
export function wikiPlanSchemaErrors(plan: unknown): WikiPlanGateError[] {
  return walkDraft(plan).walk.errors.filter((e) => e.check === 'schema');
}

// ── The other three checks ──────────────────────────────────────────────────────────────────────

/**
 * A document as a comparison reads it: everything it says, but not the keys its sections were given.
 * Objects are read with their keys sorted, at every depth: a stored version comes back out of JSONB,
 * which keeps an object's keys in its own order (shortest first), not in the order they were written.
 */
function docFingerprint(doc: PlanDoc): string {
  return JSON.stringify(canonical([
    doc.category, doc.slug, doc.title, doc.question, doc.audience, doc.scopeIn, doc.scopeOut, doc.length, doc.protected, doc.extra,
    doc.sections.map((s) => [s.title, s.kind, s.covers, s.length, s.sources, s.extra]),
  ]));
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonical(record[key])]));
}

/**
 * A change to a version, against its target: it may not take the plan outside it, or further out than it stands. A
 * draft outside its target stands, for the owner to confirm or redraft, so a change that leaves the count alone is fine.
 */
function checkDocCount(walk: Walk, plan: PlanContent, before: number, target: { min: number; max: number }, path: string): void {
  const count = plan.docs.length;
  if ((count < target.min && count < before) || (count > target.max && count > before)) {
    walk.fail(
      'docCount',
      path,
      `the plan has ${count} documents; it must have ${target.min} to ${target.max}: `
        + (count < target.min ? 'split the broadest documents, or add the ones the categories are missing' : 'merge documents that answer the same reader\'s question'),
    );
  }
}

/**
 * A version that revises another carries every document that version protected exactly as it was —
 * the same slug, category, fields and sections in the same order — and does not protect one itself:
 * protecting a document is the owner's (contract `plan.gate.protected`).
 */
function checkProtected(walk: Walk, plan: PlanContent, base: PlanContent | null, prefix: string): void {
  const before = new Map((base?.docs ?? []).map((doc) => [doc.slug, doc]));
  const index = new Map(plan.docs.map((doc, i) => [doc.slug, i]));
  for (const kept of base?.docs ?? []) {
    if (!kept.protected) continue;
    const i = index.get(kept.slug);
    if (i === undefined) {
      walk.fail('protected', `${prefix}docs`, `${kept.slug} is protected: it stays in every new version exactly as it is, and this one leaves it out`);
    } else if (docFingerprint(plan.docs[i]) !== docFingerprint(kept)) {
      walk.fail('protected', `${prefix}docs[${i}]`, `${kept.slug} is protected: it stays exactly as it is — its fields, its sections and their order — and this version changes it`);
    }
  }
  plan.docs.forEach((doc, i) => {
    if (doc.protected && !before.get(doc.slug)?.protected) {
      walk.fail('protected', `${prefix}docs[${i}].protected`, 'only the owner protects a document: leave protected out');
    }
  });
}

/**
 * Keys for the sections that have none: a protected document's are its own, then the key its title had before, then the
 * next `s<n>` that neither this document nor its earlier version uses. A removed section's key is never handed to a new
 * one, or the new section would read as that section changed and take its versions.
 */
export function assignKeys(plan: PlanContent, base: PlanContent | null): void {
  const before = new Map((base?.docs ?? []).map((doc) => [doc.slug, doc]));
  for (const doc of plan.docs) {
    const earlier = before.get(doc.slug);
    if (earlier?.protected && docFingerprint(earlier) === docFingerprint(doc)) {
      doc.sections.forEach((section, i) => (section.key = earlier.sections[i].key));
      continue;
    }
    const used = new Set(doc.sections.map((section) => section.key).filter((key): key is string => key !== null));
    const byTitle = new Map((earlier?.sections ?? []).map((section) => [section.title, section.key]));
    const retired = new Set((earlier?.sections ?? []).map((section) => section.key).filter((key): key is string => key !== null));
    let next = 1;
    for (const section of doc.sections) {
      if (section.key !== null) continue;
      const kept = byTitle.get(section.title);
      if (kept && !used.has(kept)) {
        section.key = kept;
      } else {
        while (used.has(`s${next}`) || retired.has(`s${next}`)) next += 1;
        section.key = `s${next}`;
      }
      used.add(section.key);
    }
  }
}

/** The refusal that carries everything the gate found, the first `rules.errorsMax` of it listed. */
function gateRefusal(errors: readonly WikiPlanGateError[], what: string): WikiRefusalError {
  const listed = errors.slice(0, WIKI_PLAN_RULES.errorsMax);
  const checks = [...new Set(errors.map((error) => error.check))];
  return new WikiRefusalError({
    code: 'WIKI_PLAN_GATE',
    message:
      `${what} did not pass the plan's gate (${checks.join(', ')}): ${errors.length} error${errors.length === 1 ? '' : 's'}`
        + (errors.length > listed.length ? `, the first ${listed.length} listed` : '')
        + '. Nothing was stored; fix every one and send it again.',
    errors: listed,
  });
}

function stale(message: string): WikiRefusalError {
  return new WikiRefusalError({ code: 'WIKI_PLAN_STALE', message });
}

function ownerChannel(actingSessionId: string | null, what: string): void {
  if (!actingSessionId) return;
  throw new WikiRefusalError({
    code: 'WIKI_OWNER_CHANNEL_ONLY',
    message:
      `${what} is the account owner's, through an owner channel with no acting session: `
        + 'report what should change in the plan, and let a person change it.',
  });
}

function report(plan: PlanContent, target: { min: number; max: number }, protectedCheck: boolean, notes: readonly WikiPlanGateNote[] = []): WikiPlanGateReport {
  const checks = Object.fromEntries(WIKI_PLAN_GATE_CHECKS.map((check) => [check, 'passed'])) as WikiPlanGateReport['checks'];
  if (!protectedCheck) checks.protected = 'skipped';
  const holders = (at: WikiPlanNewFieldLevel): Array<Record<string, unknown>> =>
    at === 'category' ? plan.categories.map((c) => c.extra) : at === 'doc' ? plan.docs.map((d) => d.extra) : plan.docs.flatMap((d) => d.sections.map((s) => s.extra));
  return {
    checkedAt: new Date().toISOString(),
    checks,
    docs: plan.docs.length,
    target,
    needsNewFields: plan.newFields.map((field) => ({ ...field, values: holders(field.at).filter((extra) => field.name in extra).length })),
    ...(notes.length > 0 ? { notes: [...notes] } : {}),
  };
}

/** How many repository references a plan names, as the drafting job counts them. */
function repoReferences(plan: PlanContent): number {
  let n = 0;
  for (const doc of plan.docs) {
    for (const { sources } of doc.sections) {
      for (const source of sources.docs) n += source.section ? 2 : 1;
      for (const source of sources.code) n += 1 + source.symbols.length;
      n += sources.contracts.length;
    }
  }
  return n;
}

/**
 * The drafting job's check as it stands on a version made from the one it checked (contract `plan.gate.repo`): an
 * owner's edit or an accepted change is not checked again, and what was not found is still not found. Each miss goes
 * with its document, to wherever that reference is now, and goes when the reference does.
 */
function carriedRepoCheck(check: WikiPlanRepoCheck | null, from: PlanContent, to: PlanContent): WikiPlanRepoCheck | null {
  if (!check) return null;
  const key = (slug: string, kind: WikiPlanRepoRefKind, ref: string): string => JSON.stringify([slug, kind, ref]);
  const misses = new Set<string>();
  for (const miss of check.missing) {
    const at = miss.at === null ? null : /docs\[(\d+)\]/u.exec(miss.at);
    const doc = at ? from.docs[Number(at[1])] : undefined;
    if (doc) misses.add(key(doc.slug, miss.kind, miss.ref));
  }
  const missing: WikiPlanRepoCheck['missing'] = [];
  to.docs.forEach((doc, i) => doc.sections.forEach((section, j) => {
    const at = `plan.docs[${i}].sections[${j}].sources`;
    const found = (kind: WikiPlanRepoRefKind, ref: string, where: string): void => {
      if (misses.has(key(doc.slug, kind, ref))) missing.push({ kind, ref, at: `${at}.${where}` });
    };
    section.sources.docs.forEach((source, k) => {
      found('file', source.path, `docs[${k}].path`);
      if (source.section) found('docSection', `${source.path} § ${source.section}`, `docs[${k}].section`);
    });
    section.sources.code.forEach((source, k) => {
      found('file', source.path, `code[${k}].path`);
      source.symbols.forEach((symbol, m) => found('symbol', `${source.path}: ${symbol}`, `code[${k}].symbols[${m}]`));
    });
    section.sources.contracts.forEach((source, k) => found('contract', source.path, `contracts[${k}].path`));
  }));
  return { sha: check.sha, checked: Math.max(0, check.checked + repoReferences(to) - repoReferences(from)), missing };
}

/** What a stored version says to look at. */
function notesOf(gate: unknown): WikiPlanGateNote[] {
  return (gate as Partial<WikiPlanGateReport> | null)?.notes ?? [];
}

// ── What is read back ───────────────────────────────────────────────────────────────────────────

const VERSION_SELECT = {
  id: true,
  spaceId: true,
  version: true,
  status: true,
  origin: true,
  baseVersion: true,
  proposalId: true,
  categories: true,
  newFields: true,
  docsMin: true,
  docsMax: true,
  gate: true,
  repoSha: true,
  repoCheck: true,
  model: true,
  authorSessionId: true,
  authorJobId: true,
  authorUserId: true,
  confirmedByUserId: true,
  confirmedAt: true,
  supersededAt: true,
  createdAt: true,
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
      protected: true,
      extra: true,
      sections: {
        orderBy: { position: 'asc' },
        select: { id: true, position: true, key: true, title: true, kind: true, covers: true, length: true, sources: true, extra: true },
      },
    },
  },
} satisfies Prisma.WikiPlanSelect;

type VersionRow = Prisma.WikiPlanGetPayload<{ select: typeof VERSION_SELECT }>;

const PROPOSAL_SELECT = {
  id: true,
  spaceId: true,
  status: true,
  baseVersion: true,
  reason: true,
  change: true,
  facts: true,
  gate: true,
  authorSessionId: true,
  authorJobId: true,
  decidedByUserId: true,
  decidedAt: true,
  decisionNote: true,
  resultVersion: true,
  createdAt: true,
} satisfies Prisma.WikiPlanProposalSelect;

type ProposalRow = Prisma.WikiPlanProposalGetPayload<{ select: typeof PROPOSAL_SELECT }>;

/** A stored version as the gate reads it. */
function contentOf(row: VersionRow): PlanContent {
  return {
    categories: row.categories as unknown as PlanCategory[],
    newFields: row.newFields as unknown as WikiPlanNewField[],
    docs: row.docs.map((doc) => ({
      category: doc.category,
      slug: doc.slug,
      title: doc.title,
      question: doc.question,
      audience: doc.audience,
      scopeIn: doc.scopeIn,
      scopeOut: doc.scopeOut as unknown as PlanDoc['scopeOut'],
      length: { min: doc.lengthMin, max: doc.lengthMax },
      protected: doc.protected,
      extra: doc.extra as Record<string, unknown>,
      sections: doc.sections.map((section) => ({
        key: section.key,
        title: section.title,
        kind: section.kind as WikiPlanSectionKind,
        covers: section.covers,
        length: section.length,
        sources: planSourcesOf(section.sources),
        extra: section.extra as Record<string, unknown>,
      })),
    })),
  };
}

/** A proposal's document in the shape a draft writes one, projects by id. */
function docInputOf(doc: PlanDoc): WikiPlanDocInput {
  return {
    category: doc.category,
    slug: doc.slug,
    title: doc.title,
    question: doc.question,
    audience: doc.audience,
    scopeIn: doc.scopeIn,
    scopeOut: doc.scopeOut,
    length: doc.length,
    protected: doc.protected,
    ...(Object.keys(doc.extra).length > 0 ? { extra: doc.extra } : {}),
    sections: doc.sections.map((section) => ({
      ...(section.key !== null ? { key: section.key } : {}),
      title: section.title,
      kind: section.kind,
      covers: section.covers,
      length: section.length,
      sources: section.sources,
      ...(Object.keys(section.extra).length > 0 ? { extra: section.extra } : {}),
    })),
  } as WikiPlanDocInput;
}

// ── The guard ───────────────────────────────────────────────────────────────────────────────────

/** Anything that reads a plan: the Prisma service, or a transaction a writer holds. */
type PlanReader = Pick<Prisma.TransactionClient, 'wikiPlan'>;

/** What the gate's references are read through (`resolve`): the Prisma service, or a transaction a writer holds. */
type ReferenceReader = Pick<
  Prisma.TransactionClient,
  'project' | 'wikiTopic' | 'wikiSpace' | 'wikiSpaceWorkspace' | 'workspace' | 'projectCodebase' | '$queryRaw'
>;

/**
 * A chat's plan card's change as the card keeps it (contract `agentSurface.chat.draft.plan`, `chat.drafts.kinds.plan`;
 * C17): the documents as gated — each section keyed as the press will key it and every project by its id — in the
 * order the change gave them, and the categories it opens, with the confirmed version it was drafted against; once
 * pressed, the version the press made; once undone, the version the Undo made.
 */
export interface WikiPlanCardChange {
  baseVersion: number;
  version: number | null;
  docs: WikiPlanDocInput[];
  categories: WikiPlanCategory[];
  /** The build its press — or its Try again — asked for (a `wiki_plan_job` of kind build), once asked. */
  build?: string | null;
  /** The version its Undo stored and confirmed: the one it was drafted on, again (contract `chat.presses.undo`). */
  undoVersion?: number | null;
  /** The changes the owner dropped at the press (`wikiPlanChangeIds`): docs then hold what the press applied. */
  dropped?: string[];
}

/**
 * The version of the space's plan the owner confirmed, or WIKI_PLAN_UNCONFIRMED (contract
 * `plan.guard`): what every writer of the space's documents asks before it writes one, so no document
 * is written from a plan nobody confirmed. It reads one row by the partial unique index the migration
 * made; pass the transaction a writer holds to read it there.
 */
export async function requireConfirmedPlan(
  db: PlanReader,
  space: { ownerId: string; spaceId: string },
): Promise<{ id: string; version: number; confirmedAt: Date }> {
  const confirmed = await db.wikiPlan.findFirst({
    where: { ownerId: space.ownerId, spaceId: space.spaceId, status: 'confirmed' },
    select: { id: true, version: true, confirmedAt: true },
  });
  if (!confirmed?.confirmedAt) {
    throw new WikiRefusalError({
      code: 'WIKI_PLAN_UNCONFIRMED',
      message:
        'this space has no plan its owner confirmed, so no document is written from one: the owner '
          + 'confirms a draft of the plan in the Wiki first.',
    });
  }
  return { id: confirmed.id, version: confirmed.version, confirmedAt: confirmed.confirmedAt };
}

/**
 * The space's topics, oldest first, each with its active entries (contract `plan.gate.references`): what the gate
 * takes a session condition's topic from, and lists back with one that is none of them, written as the drafting
 * job's materials list them (`wikiPlanTopicsBrief`). A maintenance run reads the same (`docs.reads.affected`), and
 * checks its proposal against it before the gate does.
 */
export async function wikiPlanTopics(
  db: Pick<Prisma.TransactionClient, 'wikiTopic' | '$queryRaw'>,
  ownerId: string,
  spaceId: string,
): Promise<WikiPlanTopic[]> {
  const [topics, active] = await Promise.all([
    db.wikiTopic.findMany({ where: { ownerId, spaceId }, orderBy: [{ createdAt: 'asc' }, { slug: 'asc' }], select: { slug: true, title: true } }),
    db.$queryRaw<Array<{ slug: string; n: number }>>`
      SELECT tp AS "slug", count(*)::int AS "n"
        FROM "wiki_entry" e, unnest(e."topics") tp
       WHERE e."owner_id" = ${ownerId}::uuid AND e."space_id" = ${spaceId}::uuid AND e."status" = 'active'
       GROUP BY 1`,
  ]);
  const counts = new Map(active.map((row) => [row.slug, row.n]));
  return topics.map((topic) => ({ slug: topic.slug, title: topic.title, active: counts.get(topic.slug) ?? 0 }));
}

// ── The service ─────────────────────────────────────────────────────────────────────────────────

/** A version about to be written: everything but the number, which is taken under the lock. */
/** What an Automatic space's maintenance writes as its decision on a proposal it took (`plan.proposals.automatic`). */
export const WIKI_PLAN_ACCEPTED_IN_AUTOMATIC = 'Accepted and confirmed by maintenance: the wiki is in Automatic mode.';

interface NewVersion {
  origin: WikiPlanOrigin;
  baseVersion: number | null;
  proposalId: string | null;
  plan: PlanContent;
  target: { min: number; max: number };
  gate: WikiPlanGateReport;
  repoCheck: WikiPlanRepoCheck | null;
  model: string | null;
  authorSessionId: string | null;
  /** The wiki_job of a server-run plan job (contract `plan.jobs.server`), which has no session; null for every other. */
  authorJobId?: string | null;
  authorUserId: string | null;
  /** A drafting job's draft under an idempotency key; nothing else has one. */
  idempotency?: DraftIdempotency;
}

/**
 * A draft's idempotency key, and the digest of the request it came with (contract `plan.idempotency`):
 * what tells the same draft landing again — sent again after its first answer was lost on the way
 * back — from a key reused for another. The digest is of the request's JSON with its keys sorted, so
 * the same draft digests the same however it was spelled, and it names the space: the key is the
 * owner's, as a changeset's is.
 */
interface DraftIdempotency {
  key: string;
  requestSha256: string;
}

/** The longest idempotency key a draft carries, as a changeset's. */
const IDEMPOTENCY_KEY_MAX_CHARS = 200;

/** A draft's key: null when it carries none, or one the schema refuses — the refusal is in the walk. */
function keyOf(walk: Walk, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const refused = walk.errors.length;
  const key = walk.text(value, 'idempotencyKey', IDEMPOTENCY_KEY_MAX_CHARS, true);
  return walk.errors.length === refused ? key : null;
}

function draftIdempotency(spaceId: string, key: string, raw: Record<string, unknown>): DraftIdempotency {
  const request = {
    spaceId,
    baseVersion: raw.baseVersion ?? null,
    target: raw.target ?? null,
    plan: raw.plan ?? null,
    repoCheck: raw.repoCheck ?? null,
    model: raw.model ?? null,
  };
  return { key, requestSha256: createHash('sha256').update(JSON.stringify(canonical(request))).digest('hex') };
}

/**
 * The space's row, held FOR NO KEY UPDATE as every write of its plan takes it, or the plain 404 for a space no longer in
 * use: one moved to Trash (contract `space.trash`) while the write was on its way finds nothing here and writes nothing.
 */
async function lockSpaceInUse(tx: Prisma.TransactionClient, ownerId: string, spaceId: string): Promise<void> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "wiki_space"
     WHERE "id" = ${spaceId}::uuid AND "owner_id" = ${ownerId}::uuid AND "deleted_at" IS NULL
     FOR NO KEY UPDATE`);
  if (locked.length === 0) throw new NotFoundException('no such wiki space');
}

/**
 * The version the same draft stored under this key, or null when the key stored none: a replay is
 * answered with it and writes nothing. The key with another request is WIKI_IDEMPOTENCY_KEY_REUSED.
 */
async function storedUnder(db: PlanReader, ownerId: string, idempotency: DraftIdempotency): Promise<number | null> {
  const earlier = await db.wikiPlan.findFirst({
    where: { ownerId, idempotencyKey: idempotency.key },
    select: { version: true, requestSha256: true },
  });
  if (!earlier) return null;
  if (earlier.requestSha256 !== idempotency.requestSha256) {
    throw new WikiRefusalError({
      code: 'WIKI_IDEMPOTENCY_KEY_REUSED',
      message:
        'this idempotency key was used for a different draft: the same draft under the same key replays the version it '
          + 'stored, and another draft needs another key',
    });
  }
  return earlier.version;
}

@Injectable()
export class WikiPlans {
  private readonly logger = new Logger(WikiPlans.name);

  constructor(
    private readonly prisma: PrismaService,
    // `wiki.changed` after a version or a proposal is written (contract `realtime.publishedWhen`): an
    // accelerant, defaulted so a spec that builds this by hand need not stub it. `RealtimeModule` is global.
    private readonly realtime: RealtimeService = undefined as unknown as RealtimeService,
  ) {}

  // ── Who asks ──────────────────────────────────────────────────────────────────────────────────

  /** Another owner's space is the plain 404 every tenancy check answers (contract `refusalRules.notFound`), and one in Trash. */
  private async requireSpace(ownerId: string, spaceId: string): Promise<void> {
    const space = await this.prisma.wikiSpace.findFirst({ where: { id: spaceId, ownerId, deletedAt: null }, select: { id: true } });
    if (!space) throw new NotFoundException('no such wiki space');
  }

  // ── Reads ─────────────────────────────────────────────────────────────────────────────────────

  /** The version in force, the draft waiting for the owner, and the proposals waiting for them. */
  async state(ownerId: string, spaceId: string, actingSessionId: string | null = null): Promise<WikiPlanState> {
    ownerChannel(actingSessionId, 'the plan');
    await this.requireSpace(ownerId, spaceId);
    return this.stateOf(ownerId, spaceId);
  }

  private async stateOf(ownerId: string, spaceId: string): Promise<WikiPlanState> {
    const [rows, proposals] = await Promise.all([
      this.prisma.wikiPlan.findMany({
        where: { ownerId, spaceId, status: { in: ['draft', 'confirmed'] } },
        select: VERSION_SELECT,
      }),
      this.prisma.wikiPlanProposal.findMany({
        where: { ownerId, spaceId, status: 'pending' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: PROPOSAL_SELECT,
      }),
    ]);
    const views = await this.views(ownerId, rows);
    return {
      spaceId,
      confirmed: views.find((view) => view.status === 'confirmed') ?? null,
      draft: views.find((view) => view.status === 'draft') ?? null,
      proposals: proposals.map(proposalView),
      job: await wikiPlanJobOfSpace(this.prisma, ownerId, spaceId),
    };
  }

  /** Every version, newest first. */
  async versions(ownerId: string, spaceId: string, actingSessionId: string | null = null): Promise<{ spaceId: string; versions: WikiPlanVersionSummary[] }> {
    ownerChannel(actingSessionId, 'the plan');
    await this.requireSpace(ownerId, spaceId);
    const rows = await this.prisma.wikiPlan.findMany({
      where: { ownerId, spaceId },
      orderBy: { version: 'desc' },
      select: {
        id: true,
        version: true,
        status: true,
        origin: true,
        baseVersion: true,
        proposalId: true,
        createdAt: true,
        confirmedAt: true,
        confirmedByUserId: true,
        supersededAt: true,
        _count: { select: { docs: true } },
      },
    });
    return {
      spaceId,
      versions: rows.map((row) => ({
        id: row.id,
        version: row.version,
        status: row.status as WikiPlanStatus,
        origin: row.origin as WikiPlanOrigin,
        baseVersion: row.baseVersion,
        proposalId: row.proposalId,
        docCount: row._count.docs,
        createdAt: row.createdAt.toISOString(),
        confirmedAt: row.confirmedAt?.toISOString() ?? null,
        confirmedByUserId: row.confirmedByUserId,
        supersededAt: row.supersededAt?.toISOString() ?? null,
      })),
    };
  }

  /** One version, whole, whatever its status. */
  async version(ownerId: string, spaceId: string, version: number, actingSessionId: string | null = null): Promise<WikiPlanVersion> {
    ownerChannel(actingSessionId, 'the plan');
    await this.requireSpace(ownerId, spaceId);
    const row = await this.prisma.wikiPlan.findFirst({ where: { ownerId, spaceId, version }, select: VERSION_SELECT });
    if (!row) throw new NotFoundException('no such version of this plan');
    return (await this.views(ownerId, [row]))[0];
  }

  /** Versions as the doors answer them: every session condition's projects named as they stand now. */
  private async views(ownerId: string, rows: readonly VersionRow[]): Promise<WikiPlanVersion[]> {
    const ids = new Set<string>();
    for (const row of rows) {
      for (const doc of row.docs) {
        for (const section of doc.sections) planSourcesOf(section.sources).sessions?.projects.forEach((id) => ids.add(id));
      }
    }
    const titles = ids.size === 0
      ? new Map<string, string>()
      : new Map(
        (await this.prisma.project.findMany({ where: { ownerId, id: { in: [...ids] } }, select: { id: true, title: true } }))
          .map((project) => [project.id, project.title]),
      );
    return rows.map((row) => ({
      id: row.id,
      spaceId: row.spaceId,
      version: row.version,
      status: row.status as WikiPlanStatus,
      origin: row.origin as WikiPlanOrigin,
      baseVersion: row.baseVersion,
      proposalId: row.proposalId,
      categories: (row.categories as unknown as PlanCategory[]).map((c): WikiPlanCategory => ({ ...c, extra: c.extra ?? {} })),
      newFields: row.newFields as unknown as WikiPlanNewField[],
      target: { min: row.docsMin, max: row.docsMax },
      gate: row.gate as unknown as WikiPlanGateReport,
      repoCheck: row.repoCheck === null ? null : (row.repoCheck as unknown as WikiPlanRepoCheck),
      model: row.model,
      authorSessionId: row.authorSessionId,
      authorJobId: row.authorJobId,
      authorUserId: row.authorUserId,
      confirmedByUserId: row.confirmedByUserId,
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      supersededAt: row.supersededAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      docs: row.docs.map((doc): WikiPlanDoc => ({
        id: doc.id,
        position: doc.position,
        category: doc.category,
        slug: doc.slug,
        title: doc.title,
        question: doc.question,
        audience: doc.audience,
        scopeIn: doc.scopeIn,
        scopeOut: doc.scopeOut as unknown as WikiPlanDoc['scopeOut'],
        length: { min: doc.lengthMin, max: doc.lengthMax },
        protected: doc.protected,
        extra: doc.extra as Record<string, unknown>,
        sections: doc.sections.map((section) => {
          const sources = planSourcesOf(section.sources);
          return {
            id: section.id,
            key: section.key,
            position: section.position,
            title: section.title,
            kind: section.kind as WikiPlanSectionKind,
            covers: section.covers,
            length: section.length,
            extra: section.extra as Record<string, unknown>,
            sources: {
              docs: sources.docs,
              code: sources.code,
              contracts: sources.contracts,
              sessions: sources.sessions === null
                ? null
                : {
                  ...sources.sessions,
                  entryKinds: sources.sessions.entryKinds as WikiEntryKind[],
                  projects: sources.sessions.projects.map((id) => ({ id, title: titles.get(id) ?? null })),
                },
            },
          };
        }),
      })),
    }));
  }

  /** The newest version that is not superseded: the draft when there is one, else the confirmed version. */
  private async latest(db: Pick<Prisma.TransactionClient, 'wikiPlan'>, ownerId: string, spaceId: string): Promise<VersionRow | null> {
    return db.wikiPlan.findFirst({
      where: { ownerId, spaceId, status: { in: ['draft', 'confirmed'] } },
      orderBy: { version: 'desc' },
      select: VERSION_SELECT,
    });
  }

  // ── References ────────────────────────────────────────────────────────────────────────────────

  /**
   * Every project and topic the walk collected, looked up at once (contract `plan.gate.references`): a
   * project of this space (`spaceProjectIds`, contract `space.binding.projects`) by its id, or failing
   * that by its exact title — one project, not two — and a topic by its slug among the space's. Each
   * session condition's projects become their ids.
   */
  private async resolve(walk: Walk, ownerId: string, spaceId: string, plan: PlanContent, db: ReferenceReader = this.prisma): Promise<void> {
    const asId = (value: string): string | null => {
      try {
        return toUuid(value);
      } catch {
        return null;
      }
    };
    const values = [...new Set(walk.projects.map((named) => named.value))];
    const ids = [...new Set(values.map(asId).filter((id): id is string => id !== null))];
    const allowedIds = values.length === 0 ? [] : await spaceProjectIds(db, ownerId, spaceId);
    const projects = values.length === 0 || allowedIds.length === 0
      ? []
      : await db.project.findMany({
        where: {
          ownerId,
          id: { in: allowedIds },
          OR: [{ id: { in: ids } }, { title: { in: values } }],
        },
        select: { id: true, title: true },
      });
    const byId = new Map(projects.map((project) => [project.id, project.id]));
    const byTitle = new Map<string, string[]>();
    for (const project of projects) byTitle.set(project.title, [...(byTitle.get(project.title) ?? []), project.id]);
    const resolved = new Map<string, string>();
    for (const named of walk.projects) {
      const id = asId(named.value);
      const found = (id !== null ? byId.get(id) : undefined) ?? (byTitle.get(named.value)?.length === 1 ? byTitle.get(named.value)![0] : undefined);
      if (found) {
        resolved.set(named.value, found);
      } else if ((byTitle.get(named.value)?.length ?? 0) > 1) {
        walk.fail('references', named.path, `${byTitle.get(named.value)!.length} projects are titled ${quoted(named.value)}: name the one meant by its id`);
      } else {
        walk.fail('references', named.path, `no project of this space is titled ${quoted(named.value)} or has that id: name one of this space's projects exactly`);
      }
    }
    const slugs = [...new Set(walk.topics.map((named) => named.value))];
    const topics = new Set(
      slugs.length === 0
        ? []
        : (await db.wikiTopic.findMany({ where: { ownerId, spaceId, slug: { in: slugs } }, select: { slug: true } })).map((t) => t.slug),
    );
    const unknown = walk.topics.filter((named) => !topics.has(named.value));
    if (unknown.length > 0) {
      // The space's topics go with each one refused, so the next round has them to name: told only that a topic was
      // none (canary 54755b7b, 10-09; 3b2bd5f2, 10-10, a document's slug), a maintenance run's proposal failed its
      // last rounds on topics it had made up.
      const brief = wikiPlanTopicsBrief({ topics: await wikiPlanTopics(db, ownerId, spaceId) });
      for (const named of unknown) walk.fail('references', named.path, `${quoted(named.value)} is not a topic of this space: ${brief}`);
    }
    for (const doc of plan.docs) {
      for (const section of doc.sections) {
        const sessions = section.sources.sessions;
        if (sessions) sessions.projects = sessions.projects.map((value) => resolved.get(value) ?? value);
      }
    }
  }

  // ── Writes ────────────────────────────────────────────────────────────────────────────────────

  /** Replace the plan under the cleanup's space lock. Replacing the confirmed version also fences
   * document writes prepared before the cleanup. Carry any current draft forward separately. */
  async cleanIsolationIn(
    tx: Prisma.TransactionClient,
    ownerId: string,
    spaceId: string,
    allowedProjects: ReadonlySet<string>,
    affectedSections: ReadonlySet<string>,
    fenceDocuments: boolean,
  ): Promise<number | null> {
    const current = await tx.wikiPlan.findMany({
      where: { ownerId, spaceId, status: { in: ['confirmed', 'draft'] } },
      orderBy: { version: 'desc' },
      select: VERSION_SELECT,
    });
    const confirmed = current.find((row) => row.status === 'confirmed');
    const draft = current.find((row) => row.status === 'draft');
    const affected = (row: VersionRow) =>
      row.docs.some((doc) => doc.sections.some((section) => affectedSections.has(section.id)));
    let latest = current[0]?.version ?? null;
    const replace = async (base: VersionRow): Promise<number> => {
      const plan = contentOf(base);
      for (const doc of plan.docs) {
        for (const section of doc.sections) {
          const sessions = section.sources.sessions;
          if (sessions) sessions.projects = sessions.projects.filter((id) => allowedProjects.has(id));
        }
      }
      const target = { min: base.docsMin, max: base.docsMax };
      const { version } = await this.storeIn(tx, ownerId, spaceId, latest, {
        origin: 'owner',
        baseVersion: base.version,
        proposalId: null,
        plan,
        target,
        gate: report(plan, target, false, notesOf(base.gate)),
        repoCheck: base.repoCheck as unknown as WikiPlanRepoCheck | null,
        model: null,
        authorSessionId: null,
        authorUserId: ownerId,
      });
      latest = version;
      return version;
    };
    let replacement: number | null = null;
    if (confirmed && (fenceDocuments || affected(confirmed))) {
      replacement = await replace(confirmed);
      await this.confirmIn(tx, ownerId, spaceId, replacement, ownerId);
    }
    if (draft && (replacement !== null || affected(draft))) await replace(draft);
    return replacement;
  }

  /**
   * Store a version under the space row's lock (contract `plan.versions`): it is numbered after every
   * version the space has had, it supersedes the draft there was, and its documents and sections are
   * inserted with it. `expectLatest` is the version the caller built it on; another one found under the
   * lock is WIKI_PLAN_STALE, and nothing is written. A draft under an idempotency key that the same
   * request stored already — committed while this one waited for the lock — is answered with that
   * version first, replayed, and nothing is written (contract `plan.idempotency`).
   */
  private async store(
    ownerId: string,
    spaceId: string,
    expectLatest: number | null,
    next: NewVersion,
    after?: (tx: Prisma.TransactionClient, version: number) => Promise<void>,
  ): Promise<{ version: number; replayed: boolean }> {
    const stored = await withTransactionRetry(
      this.prisma,
      (tx) => this.storeIn(tx, ownerId, spaceId, expectLatest, next, after),
      loggedRetry(this.logger, 'wiki.storePlanVersion'),
    );
    // A replay changed nothing to announce (contract `realtime.notPublishedWhen`).
    if (!stored.replayed) this.realtime?.publishWikiChanged(ownerId, spaceId);
    return stored;
  }

  /** `store`'s writes, in a transaction the caller holds: a plan card's press stores and confirms in its own. */
  private async storeIn(
    tx: Prisma.TransactionClient,
    ownerId: string,
    spaceId: string,
    expectLatest: number | null,
    next: NewVersion,
    after?: (tx: Prisma.TransactionClient, version: number) => Promise<void>,
  ): Promise<{ version: number; replayed: boolean }> {
    await lockSpaceInUse(tx, ownerId, spaceId);
    if (next.idempotency) {
      const earlier = await storedUnder(tx, ownerId, next.idempotency);
      if (earlier !== null) return { version: earlier, replayed: true };
    }
    const latest = await tx.wikiPlan.findFirst({
      where: { ownerId, spaceId, status: { in: ['draft', 'confirmed'] } },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    if ((latest?.version ?? null) !== expectLatest) {
      throw stale(
        `the plan changed while this was prepared: it was built on ${expectLatest === null ? 'no version' : `version ${expectLatest}`}, `
          + `and the plan now stands at ${latest ? `version ${latest.version}` : 'no version'}. Nothing was stored; read the plan again.`,
      );
    }
    const top = await tx.wikiPlan.aggregate({ where: { ownerId, spaceId }, _max: { version: true } });
    const number = (top._max.version ?? 0) + 1;
    const now = new Date();
    await tx.wikiPlan.updateMany({ where: { ownerId, spaceId, status: 'draft' }, data: { status: 'superseded', supersededAt: now } });
    const planId = randomUUID();
    await tx.wikiPlan.create({
      data: {
        id: planId,
        spaceId,
        ownerId,
        version: number,
        status: 'draft',
        origin: next.origin,
        baseVersion: next.baseVersion,
        proposalId: next.proposalId,
        categories: next.plan.categories as unknown as Prisma.InputJsonValue,
        newFields: next.plan.newFields as unknown as Prisma.InputJsonValue,
        docsMin: next.target.min,
        docsMax: next.target.max,
        gate: next.gate as unknown as Prisma.InputJsonValue,
        repoSha: next.repoCheck?.sha ?? null,
        repoCheck: next.repoCheck === null ? Prisma.DbNull : (next.repoCheck as unknown as Prisma.InputJsonValue),
        model: next.model,
        authorSessionId: next.authorSessionId,
        authorJobId: next.authorJobId ?? null,
        authorUserId: next.authorUserId,
        idempotencyKey: next.idempotency?.key ?? null,
        requestSha256: next.idempotency?.requestSha256 ?? null,
      },
      select: { id: true },
    });
    const docIds = next.plan.docs.map(() => randomUUID());
    if (next.plan.docs.length > 0) {
      await tx.wikiPlanDoc.createMany({
        data: next.plan.docs.map((doc, position) => ({
          id: docIds[position],
          planId,
          ownerId,
          position,
          category: doc.category,
          slug: doc.slug,
          title: doc.title,
          question: doc.question,
          audience: doc.audience,
          scopeIn: doc.scopeIn,
          scopeOut: doc.scopeOut as unknown as Prisma.InputJsonValue,
          lengthMin: doc.length.min,
          lengthMax: doc.length.max,
          protected: doc.protected,
          extra: doc.extra as Prisma.InputJsonValue,
        })),
      });
      const sections = next.plan.docs.flatMap((doc, d) => doc.sections.map((section, position) => ({
        docId: docIds[d],
        ownerId,
        position,
        key: section.key!,
        title: section.title,
        kind: section.kind,
        covers: section.covers,
        length: section.length,
        sources: section.sources as unknown as Prisma.InputJsonValue,
        extra: section.extra as Prisma.InputJsonValue,
      })));
      if (sections.length > 0) await tx.wikiPlanSection.createMany({ data: sections });
    }
    if (after) await after(tx, number);
    return { version: number, replayed: false };
  }

  /**
   * A draft the wiki-worker's plan job wrote (contract `plan.jobs.server`): the whole plan, the target it was drafted
   * to, and what the job found when it checked the repository references on the space's snapshot (repoCheck). It is
   * gated as a whole — the protection check included, since the model wrote it — and stored as the space's new draft
   * with the wiki_job as its author, or refused WIKI_PLAN_GATE with every error. Under an idempotency key, the same
   * draft landing again is answered with the version it stored (contract `plan.idempotency`).
   */
  async submitServerDraft(by: { ownerId: string; spaceId: string; wikiJobId: string }, body: unknown): Promise<WikiPlanDraftAnswer> {
    await this.requireSpace(by.ownerId, by.spaceId);
    return this.storeDraft(by.ownerId, by.spaceId, by.wikiJobId, body);
  }

  /** A plan job's draft, gated and stored with its wiki_job as the author. */
  private async storeDraft(
    ownerId: string,
    spaceId: string,
    authorJobId: string,
    body: unknown,
  ): Promise<WikiPlanDraftAnswer> {
    const envelope = new Walk(new Map());
    const raw = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    if (!raw) throw gateRefusal([{ check: 'schema', path: '', message: 'the body is an object: { baseVersion, target, plan, repoCheck, model, idempotencyKey }' }], 'The draft');
    for (const key of Object.keys(raw)) {
      if (!['baseVersion', 'target', 'plan', 'repoCheck', 'notes', 'model', 'idempotencyKey'].includes(key)) envelope.fail('schema', key, `${quoted(key)} is not a field of a draft: baseVersion, target, plan, repoCheck, notes, model, idempotencyKey`);
    }
    const baseVersion = raw.baseVersion === null || raw.baseVersion === undefined ? null : envelope.integer(raw.baseVersion, 'baseVersion', 1, 2_147_483_647);
    const target = targetOf(envelope, raw.target);
    const repoCheck = repoCheckOf(envelope, raw.repoCheck);
    const notes = notesOfDraft(envelope, raw.notes);
    const model = raw.model === undefined || raw.model === null ? null : envelope.text(raw.model, 'model', 200, true);
    // The same draft landing again under its key is answered before the plan is read: the version it
    // stored is the newest now, so its base no longer is, and it is no STALE draft but the same one.
    const key = keyOf(envelope, raw.idempotencyKey);
    const idempotency = key === null ? undefined : draftIdempotency(spaceId, key, raw);
    if (idempotency) {
      const earlier = await storedUnder(this.prisma, ownerId, idempotency);
      if (earlier !== null) return { ...(await this.version(ownerId, spaceId, earlier)), replayed: true };
    }

    const latest = await this.latest(this.prisma, ownerId, spaceId);
    // A replay of a job its worker lost after it stored a later round's draft meets that draft here. The rounds before
    // it are gated as they were, on what it revised, so the job goes on to the same draft and is answered with its version.
    const own = latest !== null && latest.authorJobId === authorJobId && latest.baseVersion === baseVersion;
    const base = !own ? latest : baseVersion === null ? null : await this.prisma.wikiPlan.findFirst({ where: { ownerId, spaceId, version: baseVersion }, select: VERSION_SELECT });
    if ((base?.version ?? null) !== baseVersion) {
      throw stale(
        `this draft revises ${baseVersion === null ? 'no version' : `version ${baseVersion}`}, and the plan stands at `
          + `${base ? `version ${base.version}` : 'no version'}: read the plan again and draft from what it is now.`,
      );
    }
    const baseContent = base ? contentOf(base) : null;
    const { plan, walk } = walkDraft(raw.plan);
    walk.errors.unshift(...envelope.errors);
    await this.resolve(walk, ownerId, spaceId, plan);
    if (plan.docs.length > WIKI_PLAN_RULES.docsCeiling) walk.fail('docCount', 'plan.docs', `a plan has at most ${WIKI_PLAN_RULES.docsCeiling} documents`);
    checkProtected(walk, plan, baseContent, 'plan.');
    if (walk.errors.length > 0) throw gateRefusal(walk.errors, 'The draft');
    assignKeys(plan, baseContent);
    const stored = await this.store(ownerId, spaceId, base?.version ?? null, {
      origin: 'maintenance',
      baseVersion: base?.version ?? null,
      proposalId: null,
      plan,
      target,
      gate: report(plan, target, true, notes),
      repoCheck,
      model,
      authorSessionId: null,
      authorJobId,
      authorUserId: null,
      idempotency,
    });
    return { ...(await this.version(ownerId, spaceId, stored.version)), replayed: stored.replayed };
  }

  /**
   * The owner's edit of one document, or of one section of one (contract `plan.routes.edit`): a new
   * draft on top of the version named, which must still be the newest. The owner's hand needs no
   * protection check — protecting is theirs — and the rest of the gate runs as for a draft.
   */
  async edit(ownerId: string, spaceId: string, body: unknown, actingSessionId: string | null, actorId = ownerId): Promise<WikiPlanVersion> {
    ownerChannel(actingSessionId, 'editing the plan');
    await this.requireSpace(ownerId, spaceId);
    const raw = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    const envelope = new Walk(new Map());
    if (!raw) throw gateRefusal([{ check: 'schema', path: '', message: 'the body is an object: { baseVersion, docSlug, doc } or { baseVersion, docSlug, sectionKey, section }' }], 'The edit');
    for (const key of Object.keys(raw)) {
      if (!['baseVersion', 'docSlug', 'doc', 'sectionKey', 'section'].includes(key)) envelope.fail('schema', key, `${quoted(key)} is not a field of an edit: baseVersion, docSlug, doc, sectionKey, section`);
    }
    const baseVersion = envelope.integer(raw.baseVersion, 'baseVersion', 1, 2_147_483_647);
    const docSlug = envelope.slug(raw.docSlug, 'docSlug');
    const bySection = raw.section !== undefined;
    if (bySection === (raw.doc !== undefined)) envelope.fail('schema', 'doc', 'send the document (doc) or one of its sections (sectionKey and section), one of the two');
    if (bySection) envelope.slug(raw.sectionKey, 'sectionKey');
    if (envelope.errors.length > 0) throw gateRefusal(envelope.errors, 'The edit');

    const base = await this.prisma.wikiPlan.findFirst({ where: { ownerId, spaceId, version: baseVersion }, select: VERSION_SELECT });
    if (!base) throw new NotFoundException('no such version of this plan');
    const latest = await this.latest(this.prisma, ownerId, spaceId);
    if (latest?.version !== base.version) {
      throw stale(`version ${base.version} is no longer the newest version of this plan (${latest ? `version ${latest.version} is` : 'none is'}): edit that one`);
    }
    const baseContent = contentOf(base);
    const at = baseContent.docs.findIndex((doc) => doc.slug === docSlug);
    if (at < 0) throw new NotFoundException(`version ${base.version} has no document ${docSlug}`);
    const walk = new Walk(declaredOf(baseContent.newFields));
    const plan: PlanContent = { ...baseContent, docs: baseContent.docs.map((doc) => ({ ...doc, sections: doc.sections.map((s) => ({ ...s })) })) };
    if (bySection) {
      const key = String(raw.sectionKey).trim();
      const s = plan.docs[at].sections.findIndex((section) => section.key === key);
      if (s < 0) throw new NotFoundException(`document ${docSlug} has no section ${key}`);
      const section = walk.section(raw.section, 'section');
      if (section) {
        if (section.key !== null && section.key !== key && plan.docs[at].sections.some((other, i) => i !== s && other.key === section.key)) {
          walk.fail('schema', 'section.key', `${quoted(section.key)} is the key of another section of ${docSlug}`);
        }
        plan.docs[at].sections[s] = { ...section, key: section.key ?? key };
      }
    } else {
      const doc = walk.doc(raw.doc, 'doc');
      if (doc) plan.docs[at] = doc;
    }
    checkWhole(walk, plan, 'plan.');
    await this.resolve(walk, ownerId, spaceId, plan);
    const target = { min: base.docsMin, max: base.docsMax };
    if (walk.errors.length > 0) throw gateRefusal(walk.errors, 'The edit');
    assignKeys(plan, baseContent);
    const { version: number } = await this.store(ownerId, spaceId, base.version, {
      origin: 'owner',
      baseVersion: base.version,
      proposalId: null,
      plan,
      target,
      gate: report(plan, target, false, notesOf(base.gate)),
      repoCheck: carriedRepoCheck(base.repoCheck as unknown as WikiPlanRepoCheck | null, baseContent, plan),
      model: null,
      authorSessionId: null,
      authorUserId: actorId,
    });
    return this.version(ownerId, spaceId, number);
  }

  /**
   * The owner's confirmation of the space's draft (contract `plan.routes.confirm`): it becomes the
   * version in force, and the one that was is superseded. The owner channel's alone.
   *
   * A confirmation is a fact, and it asks for the build of the version's documents (contract
   * `plan.jobs.request`, criterion 11): a job of kind build, made at once as the wiki-worker's `docs_build`
   * job, or held with why — after the confirmation committed, and never failing it.
   */
  async confirm(ownerId: string, spaceId: string, version: number, actingSessionId: string | null, actorId = ownerId): Promise<WikiPlanVersion> {
    ownerChannel(actingSessionId, 'confirming the plan');
    await this.requireSpace(ownerId, spaceId);
    await withTransactionRetry(
      this.prisma,
      (tx) => this.confirmIn(tx, ownerId, spaceId, version, actorId),
      loggedRetry(this.logger, 'wiki.confirmPlan'),
    );
    await this.buildAfterConfirmation(ownerId, spaceId, version, actorId);
    this.realtime?.publishWikiChanged(ownerId, spaceId);
    return this.version(ownerId, spaceId, version);
  }

  /** `confirm`'s writes, in a transaction the caller holds: a plan card's press confirms the version it stored. */
  private async confirmIn(
    tx: Prisma.TransactionClient,
    ownerId: string,
    spaceId: string,
    version: number,
    /** The person who confirmed it, or null when an Automatic space's maintenance did (`plan.proposals.automatic`). */
    confirmedByUserId: string | null,
  ): Promise<void> {
    await lockSpaceInUse(tx, ownerId, spaceId);
    const row = await tx.wikiPlan.findFirst({ where: { ownerId, spaceId, version }, select: { id: true, status: true } });
    if (!row) throw new NotFoundException('no such version of this plan');
    if (row.status !== 'draft') {
      throw stale(`version ${version} is ${row.status === 'confirmed' ? 'already the confirmed plan' : 'superseded by a newer version'}: only the space's draft is confirmed`);
    }
    const now = new Date();
    // The one in force steps down first: a space has one confirmed version at a time.
    await tx.wikiPlan.updateMany({ where: { ownerId, spaceId, status: 'confirmed' }, data: { status: 'superseded', supersededAt: now } });
    await tx.wikiPlan.update({ where: { id: row.id }, data: { status: 'confirmed', confirmedByUserId, confirmedAt: now } });
  }

  /** The build a confirmation asks for. Logged, never thrown: the confirmation stands. */
  private async buildAfterConfirmation(ownerId: string, spaceId: string, version: number, requestedByUserId: string | null): Promise<void> {
    try {
      await requestWikiPlanBuild(this.prisma, { ownerId, spaceId, version, requestedByUserId });
    } catch (error) {
      this.logger.warn(`the build of version ${version} of a space's plan was not asked for: ${(error as Error).message}`);
    }
  }

  /**
   * A change a maintenance run proposes (contract `plan.proposals`, `maintenance.job.server`): knowledge that fits no
   * section of the plan, as the document it would take — a new one, or one of the plan's rewritten — with why and the
   * facts it came from. The wiki job the worker runs it under is its author; the job checks the repository references
   * on the space's snapshot first, and the gate here checks the rest: against the confirmed plan, protection
   * included. It is stored pending; the plan does not change until the owner accepts it.
   */
  async proposeServer(by: { ownerId: string; spaceId: string; wikiJobId: string }, body: unknown): Promise<WikiPlanProposal> {
    await this.requireSpace(by.ownerId, by.spaceId);
    return this.storeProposal(by.ownerId, by.spaceId, by.wikiJobId, body);
  }

  /** One proposal, gated and stored with the wiki job as its author. */
  private async storeProposal(
    ownerId: string,
    spaceId: string,
    authorJobId: string,
    body: unknown,
  ): Promise<WikiPlanProposal> {
    const confirmed = await requireConfirmedPlan(this.prisma, { ownerId, spaceId });
    const row = await this.prisma.wikiPlan.findFirstOrThrow({ where: { id: confirmed.id }, select: VERSION_SELECT });
    const base = contentOf(row);
    const raw = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    const walk = new Walk(declaredOf(base.newFields));
    if (!raw) throw gateRefusal([{ check: 'schema', path: '', message: 'the body is an object: { reason, change: { doc, category }, facts }' }], 'The proposal');
    for (const key of Object.keys(raw)) {
      if (!['reason', 'change', 'facts'].includes(key)) walk.fail('schema', key, `${quoted(key)} is not a field of a proposal: reason, change, facts`);
    }
    const reason = walk.text(raw.reason, 'reason', WIKI_PLAN_RULES.reasonMaxChars, true);
    const facts = this.factsOf(walk, raw.facts);
    const { doc, category, plan } = walkChange(walk, base, raw.change);
    checkWhole(walk, plan, 'plan.');
    await this.resolve(walk, ownerId, spaceId, plan);
    await this.checkFacts(walk, ownerId, spaceId, facts);
    const target = { min: row.docsMin, max: row.docsMax };
    checkDocCount(walk, plan, base.docs.length, target, 'plan.docs');
    checkProtected(walk, plan, base, 'plan.');
    if (walk.errors.length > 0 || !doc) throw gateRefusal(walk.errors, 'The proposal');
    const made = await this.prisma.wikiPlanProposal.create({
      data: {
        spaceId,
        ownerId,
        baseVersion: confirmed.version,
        reason,
        change: { doc: docInputOf(doc), category } as unknown as Prisma.InputJsonValue,
        facts: facts as unknown as Prisma.InputJsonValue,
        gate: report(plan, target, true) as unknown as Prisma.InputJsonValue,
        authorSessionId: null,
        authorJobId,
      },
      select: PROPOSAL_SELECT,
    });
    this.realtime?.publishWikiChanged(ownerId, spaceId);
    return proposalView(made);
  }

  private factsOf(walk: Walk, value: unknown): Array<{ kind: WikiPlanFactKind; id: string }> {
    const items = Array.isArray(value) ? value : [];
    if (!Array.isArray(value) || value.length === 0) {
      walk.fail('schema', 'facts', 'must name at least one fact: the entries, sessions and commits this change comes from');
    }
    if (items.length > WIKI_PLAN_RULES.factsMax) walk.fail('schema', 'facts', `names at most ${WIKI_PLAN_RULES.factsMax} facts`);
    return items.slice(0, WIKI_PLAN_RULES.factsMax).flatMap((item, i) => {
      const at = `facts[${i}]`;
      const fact = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : null;
      if (!fact) {
        walk.fail('schema', at, 'must be an object: { kind, id }');
        return [];
      }
      for (const key of Object.keys(fact)) if (!['kind', 'id'].includes(key)) walk.fail('schema', `${at}.${key}`, `${quoted(key)} is not a field of a fact: kind, id`);
      const kind = typeof fact.kind === 'string' ? unwrapped(fact.kind) : fact.kind;
      if (!(WIKI_PLAN_FACT_KINDS as readonly unknown[]).includes(kind)) {
        walk.fail('schema', `${at}.kind`, `a fact is one of ${WIKI_PLAN_FACT_KINDS.join(', ')}`);
        return [];
      }
      if (kind === 'commit') {
        // A commit is named by its full sha, which the maintenance run found on origin/main: the server has
        // no checkout to look it up in (contract `plan.proposals.factKinds`).
        const sha = String(fact.id ?? '').trim().toLowerCase();
        if (!/^[0-9a-f]{40}$/u.test(sha)) {
          walk.fail('schema', `${at}.id`, "a commit is named by its full sha: 40 hex characters, as origin/main has it");
          return [];
        }
        return [{ kind: 'commit' as WikiPlanFactKind, id: sha }];
      }
      let id: string;
      try {
        id = toUuid(String(fact.id ?? '').trim());
      } catch {
        walk.fail('schema', `${at}.id`, 'must be an id');
        return [];
      }
      return [{ kind: kind as WikiPlanFactKind, id }];
    });
  }

  /** A fact is an entry of this space or a session of its owner; a commit the runner found is taken as it named it. */
  private async checkFacts(walk: Walk, ownerId: string, spaceId: string, facts: ReadonlyArray<{ kind: WikiPlanFactKind; id: string }>): Promise<void> {
    const of = (kind: WikiPlanFactKind): string[] => facts.filter((fact) => fact.kind === kind).map((fact) => fact.id);
    const [entries, sessions] = await Promise.all([
      of('entry').length === 0 ? [] : this.prisma.wikiEntry.findMany({ where: { ownerId, spaceId, id: { in: of('entry') } }, select: { id: true } }),
      of('session').length === 0 ? [] : this.prisma.session.findMany({ where: { ownerId, id: { in: of('session') } }, select: { id: true } }),
    ]);
    const found = new Set([...entries, ...sessions].map((row) => row.id));
    facts.forEach((fact, i) => {
      if (fact.kind === 'commit') return;
      if (!found.has(fact.id)) walk.fail('references', `facts[${i}].id`, fact.kind === 'entry' ? 'no entry of this space has this id' : 'no session of this account has this id');
    });
  }

  /**
   * The owner's answer to a proposal (contract `plan.routes.decide`). A rejection changes nothing but
   * the proposal. An acceptance applies its document to the newest version — the draft when there is
   * one — gates the result again, since the plan may have moved since it was proposed, and stores it
   * as a new draft for the owner to confirm. The owner channel's alone.
   */
  async decide(ownerId: string, proposalId: string, body: unknown, actingSessionId: string | null, actorId = ownerId): Promise<WikiPlanDecisionResult> {
    ownerChannel(actingSessionId, 'deciding a change to the plan');
    const raw = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const walk = new Walk(new Map());
    for (const key of Object.keys(raw)) if (!['action', 'note'].includes(key)) walk.fail('schema', key, `${quoted(key)} is not a field of a decision: action, note`);
    const action = raw.action;
    if (!(WIKI_PLAN_PROPOSAL_ACTIONS as readonly unknown[]).includes(action)) walk.fail('schema', 'action', `must be one of ${WIKI_PLAN_PROPOSAL_ACTIONS.join(', ')}`);
    const note = raw.note === undefined || raw.note === null ? null : walk.text(raw.note, 'note', WIKI_PLAN_RULES.reasonMaxChars, false) || null;
    if (walk.errors.length > 0) throw gateRefusal(walk.errors, 'The decision');
    const proposal = await this.prisma.wikiPlanProposal.findFirst({ where: { id: proposalId, ownerId, space: { deletedAt: null } }, select: PROPOSAL_SELECT });
    if (!proposal) throw new NotFoundException('no such plan proposal');
    const spaceId = proposal.spaceId;
    if (proposal.status !== 'pending') throw stale(`this proposal was already ${proposal.status}`);
    const settle = async (tx: Prisma.TransactionClient, status: WikiPlanProposalStatus, resultVersion: number | null): Promise<void> => {
      const settled = await tx.wikiPlanProposal.updateMany({
        where: { id: proposalId, ownerId, status: 'pending' },
        data: { status, decidedByUserId: actorId, decidedAt: new Date(), decisionNote: note, resultVersion },
      });
      if (settled.count !== 1) throw stale('this proposal was decided while this answer was on its way');
    };

    if (action === 'reject') {
      await withTransactionRetry(
        this.prisma,
        async (tx) => {
          await lockSpaceInUse(tx, ownerId, spaceId);
          await settle(tx, 'rejected', null);
        },
        loggedRetry(this.logger, 'wiki.rejectPlanProposal'),
      );
      this.realtime?.publishWikiChanged(ownerId, spaceId);
      const rejected = await this.prisma.wikiPlanProposal.findFirstOrThrow({ where: { id: proposalId }, select: PROPOSAL_SELECT });
      return { proposal: proposalView(rejected), draft: null };
    }

    const base = await this.latest(this.prisma, ownerId, spaceId);
    if (!base) throw stale('this space has no plan left to change');
    const { plan, target, baseContent, errors } = await this.applyProposal(this.prisma, ownerId, spaceId, base, proposal.change);
    if (errors !== null) throw gateRefusal(errors, `This proposal, applied to version ${base.version},`);
    const { version: number } = await this.store(
      ownerId,
      spaceId,
      base.version,
      {
        origin: 'owner',
        baseVersion: base.version,
        proposalId,
        plan,
        target,
        gate: report(plan, target, true, notesOf(base.gate)),
        repoCheck: carriedRepoCheck(base.repoCheck as unknown as WikiPlanRepoCheck | null, baseContent, plan),
        model: null,
        authorSessionId: null,
        authorUserId: actorId,
      },
      (tx, version) => settle(tx, 'accepted', version),
    );
    const accepted = await this.prisma.wikiPlanProposal.findFirstOrThrow({ where: { id: proposalId }, select: PROPOSAL_SELECT });
    return { proposal: proposalView(accepted), draft: await this.version(ownerId, spaceId, number) };
  }

  /**
   * A proposal's document applied to a version and gated again (contract `plan.proposals.accept`): schema, references,
   * document count and protection, since the plan may have moved since it was proposed. Answers the plan with its keys
   * assigned, or the gate's errors.
   */
  private async applyProposal(
    db: ReferenceReader,
    ownerId: string,
    spaceId: string,
    base: VersionRow,
    change: Prisma.JsonValue,
  ): Promise<{ plan: PlanContent; target: { min: number; max: number }; baseContent: PlanContent; errors: Walk['errors'] | null }> {
    const baseContent = contentOf(base);
    const recorded = change as unknown as { doc: unknown; category: unknown };
    const check = new Walk(declaredOf(baseContent.newFields));
    const doc = check.doc(recorded.doc, 'change.doc');
    const category = recorded.category === null || recorded.category === undefined ? null : check.category(recorded.category, 'change.category');
    const plan = doc ? applyChange(baseContent, doc, category && !baseContent.categories.some((c) => c.key === category.key) ? category : null) : baseContent;
    checkWhole(check, plan, 'plan.');
    await this.resolve(check, ownerId, spaceId, plan, db);
    const target = { min: base.docsMin, max: base.docsMax };
    checkDocCount(check, plan, baseContent.docs.length, target, 'plan.docs');
    checkProtected(check, plan, baseContent, 'plan.');
    if (check.errors.length > 0 || !doc) return { plan, target, baseContent, errors: check.errors };
    assignKeys(plan, baseContent);
    return { plan, target, baseContent, errors: null };
  }

  /**
   * In an Automatic space, maintenance takes the plan's proposals itself (contract `plan.proposals.automatic`; owner,
   * 2026-12-21): each pending one, oldest first, is applied to the confirmed version, gated again, stored as a version of
   * origin maintenance authored by the run's wiki job, and confirmed with nobody's name on it, the proposal settled
   * accepted with no deciding user. Its documents' build is asked for as an owner's confirmation asks. One the gate now
   * refuses stays pending for the owner. Nothing is taken while a draft the owner has not confirmed waits: confirming on
   * top of it would confirm what they have not seen. Answers the versions it confirmed; any other space, none.
   */
  async acceptPendingInAutomatic(by: { ownerId: string; spaceId: string; wikiJobId: string }): Promise<number[]> {
    const { ownerId, spaceId } = by;
    const space = await this.prisma.wikiSpace.findFirst({ where: { id: spaceId, ownerId, deletedAt: null }, select: { settings: true } });
    if (!space || wikiSpaceSettings(space.settings).reviewMode !== 'automatic') return [];
    const pending = await this.prisma.wikiPlanProposal.findMany({
      where: { ownerId, spaceId, status: 'pending' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    const confirmed: number[] = [];
    for (const { id } of pending) {
      const version = await withTransactionRetry(
        this.prisma,
        async (tx) => {
          await lockSpaceInUse(tx, ownerId, spaceId);
          const proposal = await tx.wikiPlanProposal.findFirst({ where: { id, ownerId, spaceId, status: 'pending' }, select: { change: true } });
          const base = await this.latest(tx, ownerId, spaceId);
          if (!proposal || !base || base.status !== 'confirmed') return null;
          const { plan, target, baseContent, errors } = await this.applyProposal(tx, ownerId, spaceId, base, proposal.change);
          if (errors !== null) return null;
          const { version: made } = await this.storeIn(tx, ownerId, spaceId, base.version, {
            origin: 'maintenance',
            baseVersion: base.version,
            proposalId: id,
            plan,
            target,
            gate: report(plan, target, true, notesOf(base.gate)),
            repoCheck: carriedRepoCheck(base.repoCheck as unknown as WikiPlanRepoCheck | null, baseContent, plan),
            model: null,
            authorSessionId: null,
            authorJobId: by.wikiJobId,
            authorUserId: null,
          });
          const settled = await tx.wikiPlanProposal.updateMany({
            where: { id, ownerId, status: 'pending' },
            data: { status: 'accepted', decidedByUserId: null, decidedAt: new Date(), decisionNote: WIKI_PLAN_ACCEPTED_IN_AUTOMATIC, resultVersion: made },
          });
          if (settled.count !== 1) throw stale('this proposal was decided while maintenance took it up');
          await this.confirmIn(tx, ownerId, spaceId, made, null);
          return made;
        },
        loggedRetry(this.logger, 'wiki.acceptPlanProposalInAutomatic'),
      );
      if (version === null) continue;
      confirmed.push(version);
      await this.buildAfterConfirmation(ownerId, spaceId, version, null);
    }
    if (confirmed.length > 0) this.realtime?.publishWikiChanged(ownerId, spaceId);
    return confirmed;
  }

  // ── A chat's plan card (contract `agentSurface.chat.draft.plan`, `chat.presses.apply`; C12) ──────────

  /**
   * A plan card's change as wiki_draft sends it (contract `agentSurface.chat.draft.plan`), gated against the version in
   * force as a maintenance run's proposal is — schema, references, document count and protection — and answered as the
   * card keeps it. Its errors go back to the agent that wrote it (`plan.gate.author`): WIKI_PLAN_GATE with each path from
   * the request's root; WIKI_PLAN_UNCONFIRMED with no confirmed plan; WIKI_PLAN_STALE while a draft of the plan waits for
   * the owner, since a press confirms what it is built on and the owner has not seen that draft. Writes nothing.
   */
  async checkCardChange(ownerId: string, spaceId: string, value: unknown): Promise<WikiPlanCardChange> {
    const confirmed = await requireConfirmedPlan(this.prisma, { ownerId, spaceId });
    const latest = await this.latest(this.prisma, ownerId, spaceId);
    if (latest && latest.version !== confirmed.version) {
      throw stale(
        `this space's plan has a draft the owner has not confirmed (version ${latest.version}), and a plan card changes the version in force `
          + `(version ${confirmed.version}): the owner confirms or redrafts that draft on the Plan page first. Nothing was made.`,
      );
    }
    const row = await this.prisma.wikiPlan.findFirstOrThrow({ where: { id: confirmed.id }, select: VERSION_SELECT });
    const gated = await this.gateCardChange(this.prisma, ownerId, spaceId, row, value, 'The plan change');
    return { baseVersion: confirmed.version, version: null, docs: gated.docs.map(docInputOf), categories: gated.categories };
  }

  /**
   * Whether a plan card's change, without the changes the owner would drop, passes the plan's gate (contract
   * `chat.presses.check`): against the confirmed version, which must still be the one the card was drafted on, or
   * WIKI_REVISION_CONFLICT; a change the gate refuses throws its errors. Writes nothing.
   */
  async checkCardKept(ownerId: string, spaceId: string, change: WikiPlanCardChange, dropped: readonly string[]): Promise<void> {
    const confirmed = await requireConfirmedPlan(this.prisma, { ownerId, spaceId });
    if (confirmed.version !== change.baseVersion) {
      throw new WikiRefusalError({
        code: 'WIKI_REVISION_CONFLICT',
        message: `the plan moved off version ${change.baseVersion}, which this card was drafted on: ask the chat to draft it again from the plan as it is (Redo).`,
      });
    }
    const row = await this.prisma.wikiPlan.findFirstOrThrow({ where: { id: confirmed.id }, select: VERSION_SELECT });
    const kept = wikiPlanCardChangeKept(row, change, dropped);
    await this.gateCardChange(this.prisma, ownerId, spaceId, row, { docs: kept.docs, ...(kept.categories.length > 0 ? { categories: kept.categories } : {}) },
      'This plan change, without the changes you dropped,');
  }

  /**
   * A plan card's press (contract `chat.presses.apply`), in the press's own transaction once it holds the card: under the
   * space row's lock (`lockSpaceInUse` — a wiki moved to Trash since the card was held is the plain 404, and nothing is
   * written) the plan must still stand at the version the card was drafted on — another stored since is
   * WIKI_REVISION_CONFLICT; the change is applied to it and gated again, as an accepted proposal is
   * (`plan.proposals.accept`); the result is stored as a new version of origin owner, as the owner's edit is, and
   * confirmed, the version in force superseded. A refusal throws, and the caller's transaction writes nothing. Answers
   * the version made: its build is the caller's to ask for once that transaction commits (`buildAfterCardPress`).
   */
  async applyCardChangeIn(tx: Prisma.TransactionClient, card: { ownerId: string; userId: string; spaceId: string; change: WikiPlanCardChange }): Promise<{ version: number }> {
    const { ownerId, userId, spaceId, change } = card;
    await lockSpaceInUse(tx, ownerId, spaceId);
    const base = await this.latest(tx, ownerId, spaceId);
    if (!base || base.status !== 'confirmed' || base.version !== change.baseVersion) {
      throw new WikiRefusalError({
        code: 'WIKI_REVISION_CONFLICT',
        message: `the plan moved off version ${change.baseVersion}, which this card was drafted on: it stands at `
          + `${base ? `version ${base.version} (${base.status})` : 'no version'} now, so nothing was applied. Ask the chat to draft it again from `
          + 'the plan as it is (Redo).',
      });
    }
    const gated = await this.gateCardChange(tx, ownerId, spaceId, base, { docs: change.docs, ...(change.categories.length > 0 ? { categories: change.categories } : {}) },
      `This plan change, applied to version ${base.version},`);
    const { version } = await this.storeIn(tx, ownerId, spaceId, base.version, {
      origin: 'owner',
      baseVersion: base.version,
      proposalId: null,
      plan: gated.plan,
      target: gated.target,
      gate: report(gated.plan, gated.target, true, notesOf(base.gate)),
      repoCheck: carriedRepoCheck(base.repoCheck as unknown as WikiPlanRepoCheck | null, gated.base, gated.plan),
      model: null,
      authorSessionId: null,
      authorUserId: userId,
    });
    await this.confirmIn(tx, ownerId, spaceId, version, userId);
    return { version };
  }

  /**
   * A plan card's Undo (contract `chat.presses.undo`; C17), in the Undo's own transaction once it holds the card: under the
   * space row's lock (`lockSpaceInUse` — a wiki moved to Trash since the card was held is the plain 404, and nothing is
   * written) the plan must still stand at the version the card's press made — the newest, and confirmed — or the Undo is
   * refused WIKI_REVISION_CONFLICT. The version the card was drafted on is stored again word for word — its
   * categories, documents, sections and their keys, new fields, target, gate report and repository check: what the owner
   * had before the press, whose written sections the caller restores by their keys — as a new version of origin owner,
   * and confirmed. Nothing is gated again: it is a version this plan held, and the press's gate held the plan only to the
   * card's change. Answers the version made: its build is the caller's to ask for once that transaction commits.
   */
  async undoCardChangeIn(tx: Prisma.TransactionClient, card: { ownerId: string; userId: string; spaceId: string; change: WikiPlanCardChange }): Promise<{ version: number }> {
    const { ownerId, userId, spaceId, change } = card;
    await lockSpaceInUse(tx, ownerId, spaceId);
    const latest = await this.latest(tx, ownerId, spaceId);
    if (change.version === null || !latest || latest.status !== 'confirmed' || latest.version !== change.version) {
      throw new WikiRefusalError({
        code: 'WIKI_REVISION_CONFLICT',
        message: `the plan moved on since this card's press made version ${change.version ?? '(none)'}: it stands at `
          + `${latest ? `version ${latest.version} (${latest.status})` : 'no version'} now, so nothing was undone. Change the plan on the `
          + 'Plan page (Open in Plan).',
      });
    }
    const base = await tx.wikiPlan.findFirst({ where: { ownerId, spaceId, version: change.baseVersion }, select: VERSION_SELECT });
    if (!base) throw new ConflictException(`version ${change.baseVersion} of the plan, which this card was drafted on, is gone: nothing was undone`);
    const { version } = await this.storeIn(tx, ownerId, spaceId, latest.version, {
      origin: 'owner',
      baseVersion: latest.version,
      proposalId: null,
      plan: contentOf(base),
      target: { min: base.docsMin, max: base.docsMax },
      gate: base.gate as unknown as WikiPlanGateReport,
      repoCheck: base.repoCheck as unknown as WikiPlanRepoCheck | null,
      model: null,
      authorSessionId: null,
      authorUserId: userId,
    });
    await this.confirmIn(tx, ownerId, spaceId, version, userId);
    return { version };
  }

  /**
   * What a plan card's press asks for once its transaction commits: the build of the version it confirmed, as a
   * confirmation asks for one — logged, never thrown, the press standing. Answers the build asked for, or null.
   */
  async buildAfterCardPress(ownerId: string, userId: string, spaceId: string, version: number): Promise<string | null> {
    try {
      const answer = await requestWikiPlanBuild(this.prisma, { ownerId, spaceId, version, requestedByUserId: userId });
      return answer.jobId;
    } catch (error) {
      this.logger.warn(`the build of version ${version} of a space's plan, which a plan card's press confirmed, was not asked for: ${(error as Error).message}`);
      return null;
    } finally {
      this.realtime?.publishWikiChanged(ownerId, spaceId);
    }
  }

  /**
   * A plan card's Try again (contract `chat.presses.retry`): the documents of the version its press confirmed asked for
   * again, as the plan page's rebuild asks (`plan.jobs.rebuild`), while that version is in force; once another is, a 409.
   */
  async rebuildForCard(ownerId: string, userId: string, spaceId: string, version: number): Promise<WikiPlanBuildResult> {
    const row = await this.prisma.wikiPlan.findFirst({ where: { ownerId, spaceId, version }, select: { status: true } });
    if (row?.status !== 'confirmed') {
      throw new ConflictException(`version ${version} of the plan, which this card's press confirmed, is no longer the one in force: `
        + 'the documents are built from the version in force, and nothing was asked for');
    }
    const answer = await requestWikiPlanRebuild(this.prisma, { ownerId, spaceId, version, trigger: 'owner', requestedByUserId: userId, support: null });
    return this.buildAnswer(ownerId, spaceId, answer.jobId, answer.created);
  }

  /**
   * A plan card's change walked against a version, as a proposal's is (`plan.proposals.accept`) — every document of it
   * put in, and the plan they make gated once (C17): schema, the plan's own references and the ones a session condition
   * names (read through `db`), the document count and protection, and the sections keyed as the version they change keys
   * them. Refused WIKI_PLAN_GATE with every error, of every document.
   */
  private async gateCardChange(
    db: ReferenceReader,
    ownerId: string,
    spaceId: string,
    row: VersionRow,
    value: unknown,
    what: string,
  ): Promise<{ docs: PlanDoc[]; categories: PlanCategory[]; plan: PlanContent; base: PlanContent; target: { min: number; max: number } }> {
    const base = contentOf(row);
    const walk = new Walk(declaredOf(base.newFields));
    const { docs, categories, plan } = walkCardChange(walk, base, value);
    checkWhole(walk, plan, 'plan.');
    await this.resolve(walk, ownerId, spaceId, plan, db);
    const target = { min: row.docsMin, max: row.docsMax };
    checkDocCount(walk, plan, base.docs.length, target, 'plan.docs');
    checkProtected(walk, plan, base, 'plan.');
    if (walk.errors.length > 0 || docs.length === 0) throw gateRefusal(walk.errors, what);
    assignKeys(plan, base);
    // Each document as the plan holds it, keyed: putting in a later document copies the ones before it.
    return { docs: docs.map((doc) => plan.docs.find((one) => one.slug === doc.slug) ?? doc), categories, plan, base, target };
  }

  // ── The plan's jobs (contract `plan.jobs`) ────────────────────────────────────────────────────

  /**
   * The owner asks for a draft of the space's plan — with instructions, a revision of its newest version
   * (contract `plan.routes.redraft`). The owner channel only: a request with a session header is refused
   * before anything is read. The space's draft that has not ended answers it, asked again whether it may
   * be made now; otherwise a job is recorded, and made as the wiki-worker's job, or held with why.
   */
  async redraft(ownerId: string, spaceId: string, body: unknown, actingSessionId: string | null, actorId = ownerId): Promise<WikiPlanRedraftResult> {
    ownerChannel(actingSessionId, "asking for a draft of the space's plan");
    await this.requireSpace(ownerId, spaceId);
    const raw = body === undefined || body === null ? {} : body;
    if (typeof raw !== 'object' || Array.isArray(raw)) throw schemaRefusal('the body is an object: { instructions? }');
    const record = raw as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key !== 'instructions') throw schemaRefusal(`${key} is not a field of a redraft: instructions`);
    }
    let instructions: string | null = null;
    if (record.instructions !== undefined && record.instructions !== null) {
      if (typeof record.instructions !== 'string') throw schemaRefusal('instructions is a string: what the owner wants the plan to change');
      const text = record.instructions.trim();
      if (chars(text) > WIKI_PLAN_JOB_RULES.instructionsMaxChars) {
        throw schemaRefusal(`instructions are at most ${WIKI_PLAN_JOB_RULES.instructionsMaxChars} characters`);
      }
      instructions = text === '' ? null : text;
    }
    const answer = await requestWikiPlanJob(this.prisma, {
      ownerId,
      spaceId,
      kind: instructions ? 'revise' : 'draft',
      instructions,
      trigger: 'owner',
      requestedByUserId: actorId,
    });
    this.realtime?.publishWikiChanged(ownerId, spaceId);
    const job = await wikiPlanJobById(this.prisma, ownerId, answer.jobId);
    if (!job) throw new NotFoundException('no such plan job');
    return { created: answer.created, job };
  }

  /**
   * The owner asks for the documents of the version in force again (contract `plan.jobs.rebuild`): once its build
   * failed, or what was written went out of date and no maintenance run came to write it. The owner channel only, as
   * every route of the plan, and only of the version in force, which `version` names, so a page left on an older
   * version asks for nothing. That version's own build that has not ended answers a second request; otherwise a
   * build is made as a confirmation's is: the wiki-worker's `docs_build` job, and no task.
   */
  async requestBuild(ownerId: string, spaceId: string, version: number, actingSessionId: string | null, actorId = ownerId): Promise<WikiPlanBuildResult> {
    ownerChannel(actingSessionId, 'asking for the documents of the plan in force');
    await this.requireSpace(ownerId, spaceId);
    await this.inForce(ownerId, spaceId, version);
    const answer = await requestWikiPlanRebuild(this.prisma, {
      ownerId,
      spaceId,
      version,
      trigger: 'owner',
      requestedByUserId: actorId,
      support: null,
    });
    return this.buildAnswer(ownerId, spaceId, answer.jobId, answer.created);
  }

  /**
   * An administrator asks for the documents of an account's space again, for support (contract
   * `plan.jobs.rebuild.support`): its version in force, the same job the owner's request makes, and why — recorded in
   * the administrator's Activity row in the transaction that answers the job. A space that is nobody's is the plain
   * 404, and the wiki off for its owner is WIKI_DISABLED, as the owner's own door would answer.
   */
  async requestBuildForSupport(administratorId: string, spaceId: string, body: unknown): Promise<WikiPlanSupportBuildResult> {
    const reason = supportReasonOf(body);
    const space = await this.prisma.wikiSpace.findFirst({ where: { id: spaceId, deletedAt: null }, select: { ownerId: true } });
    if (!space) throw new NotFoundException('no such wiki space');
    const rollout = currentWikiRollout();
    if (!wikiOnFor(rollout, space.ownerId)) throw wikiDisabledError(rollout);
    const { version } = await requireConfirmedPlan(this.prisma, { ownerId: space.ownerId, spaceId });
    const answer = await requestWikiPlanRebuild(this.prisma, {
      ownerId: space.ownerId,
      spaceId,
      version,
      trigger: 'support',
      requestedByUserId: administratorId,
      support: { reason },
    });
    return { ...(await this.buildAnswer(space.ownerId, spaceId, answer.jobId, answer.created)), ownerId: space.ownerId };
  }

  /**
   * An account's spaces, as an administrator picks one to build (contract `plan.jobs.rebuild.supportSpaces`): each
   * one's title, its version in force, how many of that version's documents are written, and whether a build of it
   * is on its way — nothing the space knows. Oldest first. An account that does not exist is a 404.
   */
  async supportSpaces(userId: string): Promise<WikiSupportSpaces> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException('user not found');
    const spaces = await this.prisma.wikiSpace.findMany({
      where: { ownerId: userId, deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, title: true },
    });
    const confirmed = await this.prisma.wikiPlan.findMany({
      where: { ownerId: userId, status: 'confirmed' },
      select: { spaceId: true, version: true, docs: { select: { slug: true } } },
    });
    const written = await this.prisma.wikiDoc.findMany({ where: { ownerId: userId }, select: { spaceId: true, slug: true } });
    const building = await this.prisma.wikiPlanJob.findMany({
      where: { ownerId: userId, kind: 'build', state: { in: ['queued', 'held', 'made'] } },
      select: { spaceId: true },
    });
    const inForce = new Map(confirmed.map((plan) => [plan.spaceId, plan]));
    const busy = new Set(building.map((job) => job.spaceId));
    return {
      userId,
      serverExecutes: true,
      spaces: spaces.map((space) => {
        const plan = inForce.get(space.id);
        const slugs = new Set(plan?.docs.map((doc) => doc.slug) ?? []);
        return {
          id: space.id,
          title: space.title,
          confirmedVersion: plan?.version ?? null,
          docs: plan ? { written: written.filter((doc) => doc.spaceId === space.id && slugs.has(doc.slug)).length, total: slugs.size } : null,
          building: busy.has(space.id),
        };
      }),
    };
  }

  /** `version`, when it is the space's version in force (contract `plan.jobs.rebuild.version`); refused otherwise. */
  private async inForce(ownerId: string, spaceId: string, version: number): Promise<void> {
    const row = await this.prisma.wikiPlan.findFirst({ where: { ownerId, spaceId, version }, select: { status: true } });
    if (!row) throw new NotFoundException('no such version of this plan');
    if (row.status === 'confirmed') return;
    const { version: current } = await requireConfirmedPlan(this.prisma, { ownerId, spaceId });
    throw stale(row.status === 'draft'
      ? `version ${version} is a draft: its documents are written once it is confirmed. Version ${current} is the plan in force`
      : `version ${version} is superseded: version ${current} is the plan in force, and its documents are the ones written`);
  }

  /** A build asked for again, as the plan's read gives it, after the space is announced. */
  private async buildAnswer(ownerId: string, spaceId: string, jobId: string, created: boolean): Promise<WikiPlanBuildResult> {
    this.realtime?.publishWikiChanged(ownerId, spaceId);
    const job = await wikiPlanJobById(this.prisma, ownerId, jobId);
    if (!job) throw new NotFoundException('no such plan job');
    return { created, job };
  }

  /**
   * How a plan job ended (contract `plan.jobs.server`): what the wiki-worker's run says of it, held to the rules of a
   * job's end (`jobEndOf`) and kept on the plan job its wiki_job was made with. A draft that succeeded names a version
   * of this space this very wiki_job stored; a build, one its owner confirmed. Answers whether the plan job was ended
   * by it — one ended already keeps what it said first.
   */
  async finishServerJob(by: { ownerId: string; spaceId: string; planJobId: string; wikiJobId: string }, body: unknown): Promise<boolean> {
    const end = jobEndOf(body);
    const row = await this.prisma.wikiPlanJob.findFirst({
      where: { id: by.planJobId, ownerId: by.ownerId, spaceId: by.spaceId, jobId: by.wikiJobId },
      select: { kind: true },
    });
    if (!row) return false;
    if (end.outcome === 'succeeded') {
      const stored = await this.prisma.wikiPlan.findFirst({
        where: row.kind === 'build'
          ? { ownerId: by.ownerId, spaceId: by.spaceId, version: end.version!, confirmedAt: { not: null } }
          : { ownerId: by.ownerId, spaceId: by.spaceId, version: end.version!, authorJobId: by.wikiJobId },
        select: { id: true },
      });
      if (!stored) throw schemaRefusal(`version ${end.version} is not one this job ${row.kind === 'build' ? 'wrote from a confirmed version' : 'stored'}`);
    }
    const ended = await finishWikiPlanJob(this.prisma, by.planJobId, end, new Date(), row.kind as WikiPlanJob['kind'], by.wikiJobId);
    if (ended) this.realtime?.publishWikiChanged(by.ownerId, by.spaceId);
    return ended;
  }
}

/** A malformed request of the plan's jobs. */
function schemaRefusal(message: string): WikiRefusalError {
  return new WikiRefusalError({ code: 'WIKI_SCHEMA', message });
}

/** An administrator's reason for a support build (contract `plan.jobs.rebuild.support`): `{ reason }`, said in words. */
function supportReasonOf(body: unknown): string {
  const raw = body === undefined || body === null ? {} : body;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw schemaRefusal('the body is an object: { reason }');
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'reason') throw schemaRefusal(`${key} is not a field of a support build: reason`);
  }
  const reason = typeof record.reason === 'string' ? record.reason.trim() : '';
  if (reason === '') {
    throw schemaRefusal("reason is required: why the space's documents are asked for again — the support request it answers");
  }
  if (chars(reason) > WIKI_PLAN_REBUILD.reasonMaxChars) throw schemaRefusal(`reason is at most ${WIKI_PLAN_REBUILD.reasonMaxChars} characters`);
  return reason;
}

/** A run's end as it said it, checked (contract `plan.jobs.finish`). */
function jobEndOf(body: unknown): WikiPlanJobEnd {
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  if (!raw) throw schemaRefusal('the body is an object: { outcome, version?, errors?, error?, report?, draft?, attempt? }');
  const known = ['outcome', 'version', 'errors', 'error', 'report', 'draft', 'attempt'];
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) throw schemaRefusal(`${key} is not a field of a job's end: ${known.join(', ')}`);
  }
  if (!(WIKI_PLAN_JOB_OUTCOMES as readonly unknown[]).includes(raw.outcome)) {
    throw schemaRefusal(`outcome is one of ${WIKI_PLAN_JOB_OUTCOMES.join(', ')}`);
  }
  const outcome = raw.outcome as WikiPlanJobOutcome;
  const version = raw.version === undefined || raw.version === null ? null : raw.version;
  if (version !== null && (typeof version !== 'number' || !Number.isInteger(version) || version < 1)) {
    throw schemaRefusal('version is the number of the version the run stored, 1 or more');
  }
  if (outcome === 'succeeded' && version === null) throw schemaRefusal('a run that succeeded names the version its draft became');
  const errors: WikiPlanGateError[] = [];
  if (raw.errors !== undefined && raw.errors !== null) {
    if (!Array.isArray(raw.errors)) throw schemaRefusal('errors is a list of the gate\'s errors: [{ check, path, message }]');
    for (const item of raw.errors.slice(0, WIKI_PLAN_RULES.errorsMax)) {
      const error = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : null;
      if (!error || typeof error.check !== 'string' || typeof error.path !== 'string' || typeof error.message !== 'string') {
        throw schemaRefusal('each of errors is { check, path, message }, three strings');
      }
      errors.push({
        check: error.check.slice(0, 40) as WikiPlanGateCheck,
        path: error.path.slice(0, WIKI_PLAN_RULES.textMaxChars),
        message: error.message.slice(0, WIKI_PLAN_RULES.reasonMaxChars),
      });
    }
  }
  let error: string | null = null;
  if (raw.error !== undefined && raw.error !== null) {
    if (typeof raw.error !== 'string') throw schemaRefusal('error is what went wrong, in words');
    error = redactSecrets(raw.error.trim()).text.slice(0, WIKI_PLAN_JOB_RULES.errorMaxChars).trim() || null;
  }
  const object = (value: unknown, name: string, max: number): Record<string, unknown> | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'object' || Array.isArray(value)) throw schemaRefusal(`${name} is an object`);
    if (Buffer.byteLength(JSON.stringify(value), 'utf8') > max) throw schemaRefusal(`${name} is at most ${max} bytes of JSON`);
    return value as Record<string, unknown>;
  };
  const attempt = raw.attempt === undefined || raw.attempt === null ? null : raw.attempt;
  if (attempt !== null && (typeof attempt !== 'number' || !Number.isInteger(attempt) || attempt < 1 || attempt > WIKI_PLAN_JOB_RULES.attemptsMax)) {
    throw schemaRefusal(`attempt is the gate round the run ended on, from 1 to ${WIKI_PLAN_JOB_RULES.attemptsMax}`);
  }
  return {
    outcome,
    version: version as number | null,
    errors,
    error,
    report: object(raw.report, 'report', WIKI_PLAN_JOB_RULES.reportMaxBytes),
    draft: object(raw.draft, 'draft', WIKI_PLAN_JOB_RULES.draftMaxBytes),
    attempt: attempt as number | null,
  };
}

/**
 * A change shaped as a proposal's (contract `plan.proposals`): the document as it should read — one of the plan's by its
 * slug, or a new one — and the category it opens when it needs one the plan does not have, walked against `base` into
 * the plan it makes. Everything wrong goes into the walk, at paths from `change`. A maintenance run's proposal and a
 * chat's plan card are walked by this one function, so the two are held to the same shape.
 */
function walkChange(walk: Walk, base: PlanContent, value: unknown): { doc: PlanDoc | null; category: PlanCategory | null; plan: PlanContent } {
  const change = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (!change) walk.fail('schema', 'change', 'must be an object: { doc, category }');
  for (const key of Object.keys(change ?? {})) {
    if (!['doc', 'category'].includes(key)) walk.fail('schema', `change.${key}`, `${quoted(key)} is not a field of a change: doc, category`);
  }
  const doc = change ? walk.doc(change.doc, 'change.doc') : null;
  const category = change?.category === undefined || change?.category === null ? null : walk.category(change.category, 'change.category');
  const opens = category !== null && !base.categories.some((c) => c.key === category.key);
  if (category && !opens) {
    walk.fail('schema', 'change.category.key', `${quoted(category.key)} is already a category of the plan: leave category out, and file the document under it`);
  }
  return { doc, category: opens ? category : null, plan: doc ? applyChange(base, doc, opens ? category : null) : base };
}

/**
 * A plan card's change (contract `agentSurface.chat.draft.params.change`; C17): `{ docs, categories? }` — the documents
 * as they should read, each one of the plan's by its slug or a new one, and the categories the change opens, each with a
 * document of the change filed under it — or a proposal's `{ doc, category? }`, which is one document (`walkChange`).
 * Walked against `base` into the plan the documents make together, put in one after another as an accepted proposal
 * puts its one (`applyChange`), so a split's new document and the one it leaves are one edit. Everything wrong goes into
 * the walk, at paths from `change` (`change.docs[1].sections[2].covers`).
 */
function walkCardChange(walk: Walk, base: PlanContent, value: unknown): { docs: PlanDoc[]; categories: PlanCategory[]; plan: PlanContent } {
  const change = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (change && ('doc' in change || 'category' in change) && !('docs' in change) && !('categories' in change)) {
    const one = walkChange(walk, base, value);
    return { docs: one.doc ? [one.doc] : [], categories: one.category ? [one.category] : [], plan: one.plan };
  }
  if (!change) walk.fail('schema', 'change', 'must be an object: { docs, categories? }');
  for (const key of Object.keys(change ?? {})) {
    if (!['docs', 'categories'].includes(key)) walk.fail('schema', `change.${key}`, `${quoted(key)} is not a field of a change: docs, categories`);
  }
  const docs: PlanDoc[] = [];
  (change ? walk.list(change.docs, 'change.docs', 1) : []).forEach((item, i) => {
    const doc = walk.doc(item, `change.docs[${i}]`);
    if (!doc) return;
    if (doc.slug !== '' && docs.some((one) => one.slug === doc.slug)) {
      walk.fail('schema', `change.docs[${i}].slug`, `${quoted(doc.slug)} is the slug of an earlier document of this change: send each document once`);
      return;
    }
    docs.push(doc);
  });
  const categories: PlanCategory[] = [];
  (change ? walk.list(change.categories, 'change.categories') : []).forEach((item, i) => {
    const category = walk.category(item, `change.categories[${i}]`);
    if (!category) return;
    const at = `change.categories[${i}]`;
    if (base.categories.some((one) => one.key === category.key)) {
      walk.fail('schema', `${at}.key`, `${quoted(category.key)} is already a category of the plan: leave it out, and file the document under it`);
    } else if (categories.some((one) => one.key === category.key)) {
      walk.fail('schema', `${at}.key`, `${quoted(category.key)} is the key of an earlier category of this change`);
    } else if (!docs.some((doc) => doc.category === category.key)) {
      walk.fail('schema', at, `no document of this change is filed under ${quoted(category.key)}: open a category for a document that goes in it`);
    } else {
      categories.push(category);
    }
  });
  let plan: PlanContent = { categories: [...base.categories, ...categories], docs: base.docs, newFields: base.newFields };
  for (const doc of docs) plan = applyChange(plan, doc, null);
  return { docs, categories, plan };
}

/** A document's number in a plan, as the documents read numbers it (`numbering` in wiki-docs.ts): "3.1"; null when it has none. */
function docNumberIn(plan: { categories: ReadonlyArray<{ key: string }>; docs: ReadonlyArray<{ slug: string; category: string }> }, slug: string): string | null {
  const at = plan.docs.findIndex((doc) => doc.slug === slug);
  if (at < 0) return null;
  const { category } = plan.docs[at];
  const index = plan.categories.findIndex((one) => one.key === category);
  const n = plan.docs.slice(0, at + 1).filter((doc) => doc.category === category).length;
  return `${index < 0 ? plan.categories.length + 1 : index + 1}.${n}`;
}

const DOC_FIELDS = ['category', 'title', 'question', 'audience', 'scopeIn', 'scopeOut', 'length'] as const;
const SECTION_FIELDS = ['title', 'kind', 'covers', 'length', 'sources'] as const;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));

/** A document of a plan card's change as the card keeps it (`docInputOf`): what the view below reads of it. */
type CardDoc = { slug: string; title: string; category: string; sections: Array<{ key?: string; title: string } & Record<string, unknown>> } & Record<string, unknown>;

/**
 * What a plan card's change does to the version it was drafted on (contract `chat.drafts.read`, change; C17): each of
 * its documents in the plan's new order — numbered where the change puts it, as the press will —
 * with its own fields that change and each section it adds, changes (with the fields that change) or removes, matched
 * by key, in its new order and the removed ones after, a section's covers with it when it is added or its covers change;
 * and the sections it moves between its documents: one it takes out of a document, and one of the same title another
 * of its documents gains, each taken once, in the order the documents and their sections come. Both sides are read as
 * the gate reads them (`contentOf`, `docInputOf`), so a section the change copies as it was is no change.
 */
export function wikiPlanCardChangeOf(base: { categories: unknown; docs: VersionRow['docs'] } | null, change: WikiPlanCardChange): WikiChatPlanChangeView {
  const plan = base ? contentOf({ categories: base.categories, newFields: [], docs: base.docs } as unknown as VersionRow) : { categories: [], docs: [], newFields: [] };
  const nexts = change.docs as unknown as CardDoc[];
  // The documents' places once the change is in, as numbering reads them (`applyChange`): each in place of its slug's
  // while it keeps its category, else after its category's last.
  const order = plan.docs.map((doc) => ({ slug: doc.slug, category: doc.category }));
  for (const next of nexts) {
    const at = order.findIndex((one) => one.slug === next.slug);
    if (at >= 0 && order[at]!.category === next.category) {
      order[at] = { slug: next.slug, category: next.category };
    } else {
      if (at >= 0) order.splice(at, 1);
      const last = order.map((one) => one.category).lastIndexOf(next.category);
      order.splice(last < 0 ? order.length : last + 1, 0, { slug: next.slug, category: next.category });
    }
  }
  const categories = [...plan.categories, ...change.categories];
  const after = { categories, docs: order };
  const docs = [...nexts]
    .sort((a, b) => order.findIndex((one) => one.slug === a.slug) - order.findIndex((one) => one.slug === b.slug))
    .map((next) => {
      const before = plan.docs.find((doc) => doc.slug === next.slug) ?? null;
      const fields = before ? DOC_FIELDS.filter((field) => !same((before as unknown as Record<string, unknown>)[field], next[field])) : [];
      const sections: WikiChatPlanSectionChange[] = [];
      next.sections.forEach((section, i) => {
        const key = section.key ?? `s${i + 1}`;
        const was = before?.sections.find((one) => one.key === key) ?? null;
        if (!was) {
          sections.push({ key, title: section.title, number: i + 1, edit: 'added', fields: [], covers: String(section.covers ?? '') });
          return;
        }
        const changed = SECTION_FIELDS.filter((field) => !same((was as unknown as Record<string, unknown>)[field], section[field]));
        if (changed.length > 0) {
          sections.push({ key, title: section.title, number: i + 1, edit: 'changed', fields: changed, covers: changed.includes('covers') ? String(section.covers ?? '') : null });
        }
      });
      const kept = new Set(next.sections.map((section, i) => section.key ?? `s${i + 1}`));
      before?.sections.forEach((section, i) => {
        if (section.key !== null && !kept.has(section.key)) sections.push({ key: section.key, title: section.title, number: i + 1, edit: 'removed', fields: [], covers: null });
      });
      return {
        slug: next.slug,
        title: next.title,
        number: docNumberIn(after, next.slug) ?? next.slug,
        added: before === null,
        category: {
          key: next.category,
          title: categories.find((one) => one.key === next.category)?.title ?? next.category,
          opens: change.categories.some((one) => one.key === next.category),
        },
        fields,
        sections,
      };
    });
  // A section one document lets go of and another gains under the same title is a move, not a removal and an addition.
  const moves: WikiChatPlanMove[] = [];
  for (const from of docs) {
    for (const gone of from.sections.filter((one) => one.edit === 'removed')) {
      const into = docs.find((doc) => doc !== from && doc.sections.some((one) => one.edit === 'added' && one.title.trim() === gone.title.trim()));
      if (!into) continue;
      const arrived = into.sections.find((one) => one.edit === 'added' && one.title.trim() === gone.title.trim())!;
      const was = plan.docs.find((doc) => doc.slug === from.slug)!.sections.find((one) => one.key === gone.key)!;
      const now = nexts.find((doc) => doc.slug === into.slug)!.sections[arrived.number - 1]!;
      const changed = SECTION_FIELDS.filter((field) => field !== 'title' && !same((was as unknown as Record<string, unknown>)[field], now[field]));
      moves.push({
        title: arrived.title,
        from: { doc: from.slug, number: from.number, key: gone.key, section: gone.number },
        to: { doc: into.slug, number: into.number, key: arrived.key, section: arrived.number },
        fields: changed,
        covers: changed.includes('covers') ? String(now.covers ?? '') : null,
      });
      from.sections.splice(from.sections.indexOf(gone), 1);
      into.sections.splice(into.sections.indexOf(arrived), 1);
    }
  }
  return { baseVersion: change.baseVersion, version: change.version, docs, moves, draft: { docs: change.docs, categories: change.categories }, dropped: change.dropped ?? [] };
}

/**
 * The sections a plan card's press has its rebuild write (contract `chat.drafts.kinds.plan`; C17): in each of its
 * documents, in the plan's new order, the sections the change adds, changes or moves in, in the document's order.
 */
export function wikiPlanCardSections(view: WikiChatPlanChangeView): Array<{ doc: string; key: string }> {
  return view.docs.flatMap((doc) => [
    ...doc.sections.filter((one) => one.edit !== 'removed').map((one) => ({ key: one.key, number: one.number })),
    ...view.moves.filter((move) => move.to.doc === doc.slug).map((move) => ({ key: move.to.key, number: move.to.section })),
  ].sort((a, b) => a.number - b.number).map((one) => ({ doc: doc.slug, key: one.key })));
}

/**
 * A plan card's change with the changes the owner dropped taken out (contract `chat.presses.apply`, dropped; ids from
 * `wikiPlanChangeIds`): a document's dropped fields read as the version it was drafted on has them, a dropped added
 * section goes, a dropped changed section reads as it was, a dropped removal puts the section back after the nearest
 * section before it that the document still has, and a dropped move does both. A document left as it was is no change
 * of the card, and a new one left without sections goes too. Nothing is gated here: the caller gates what it answers.
 */
export function wikiPlanCardChangeKept(base: { categories: unknown; docs: VersionRow['docs'] } | null, change: WikiPlanCardChange, dropped: readonly string[]): WikiPlanCardChange {
  if (dropped.length === 0) return change;
  const view = wikiPlanCardChangeOf(base, change);
  const known = new Set(wikiPlanChangeIds(view));
  const errors = dropped.flatMap((id, i) => (known.has(id) ? [] : [{ path: `dropped[${i}]`, message: `${quoted(id)} is not a change of this card` }]));
  if (errors.length > 0) throw new WikiRefusalError({ code: 'WIKI_SCHEMA', message: 'dropped names the changes of this card to leave out', errors });
  const drop = new Set(dropped);
  const plan = base ? contentOf({ categories: base.categories, newFields: [], docs: base.docs } as unknown as VersionRow) : { categories: [], docs: [], newFields: [] };
  const befores = new Map(plan.docs.map((doc) => [doc.slug, docInputOf(doc)]));
  const copy = <T>(value: T): T => structuredClone(value);
  const docs = change.docs.map((doc) => copy(doc));
  const movedOut = (slug: string, key: string) => view.moves.some((move) => move.from.doc === slug && move.from.key === key && drop.has(wikiPlanMoveId(slug, key)));
  for (const doc of docs) {
    const before = befores.get(doc.slug) ?? null;
    if (before && drop.has(wikiPlanFieldsId(doc.slug))) {
      for (const field of DOC_FIELDS) (doc as unknown as Record<string, unknown>)[field] = copy((before as unknown as Record<string, unknown>)[field]);
    }
    doc.sections = doc.sections.flatMap((section) => {
      const key = section.key ?? '';
      const arrived = view.moves.find((move) => move.to.doc === doc.slug && move.to.key === key);
      if (arrived) return drop.has(wikiPlanMoveId(arrived.from.doc, arrived.from.key)) ? [] : [section];
      if (!drop.has(wikiPlanSectionId(doc.slug, key))) return [section];
      const was = before?.sections.find((one) => one.key === key);
      return was ? [copy(was)] : [];
    });
    if (!before) continue;
    before.sections.forEach((was, i) => {
      const key = was.key ?? '';
      if (doc.sections.some((one) => one.key === key)) return;
      if (!drop.has(wikiPlanSectionId(doc.slug, key)) && !movedOut(doc.slug, key)) return;
      let at = 0;
      for (let j = i - 1; j >= 0; j -= 1) {
        const k = doc.sections.findIndex((one) => one.key === before.sections[j].key);
        if (k >= 0) {
          at = k + 1;
          break;
        }
      }
      doc.sections.splice(at, 0, copy(was));
    });
  }
  const kept = docs.filter((doc) => {
    const before = befores.get(doc.slug);
    return before ? !same(before, doc) : doc.sections.length > 0;
  });
  if (kept.length === 0) {
    throw new WikiRefusalError({ code: 'WIKI_SCHEMA', message: 'every change of this card is dropped, so there is nothing to apply: Discard the card instead', errors: [{ path: 'dropped', message: 'leaves no change' }] });
  }
  return { ...change, docs: kept, categories: change.categories.filter((one) => kept.some((doc) => doc.category === one.key)), dropped: [...dropped] };
}

/** The version a plan card was drafted on, as `wikiPlanCardChangeOf` reads it; null for one that is gone. */
export async function wikiPlanCardBase(db: PlanReader, ownerId: string, spaceId: string, version: number): Promise<{ categories: unknown; docs: VersionRow['docs'] } | null> {
  return db.wikiPlan.findFirst({ where: { ownerId, spaceId, version }, select: { categories: true, docs: VERSION_SELECT.docs } });
}

/**
 * The plan with one document put in: in place of the one of its slug while it stays in its category; else — a new one,
 * or one moving to another category — after the last of its category, so that a move renumbers only the documents
 * behind it in the category it leaves, never the ones of the category it joins.
 */
export function applyChange(base: PlanContent, doc: PlanDoc, category: PlanCategory | null): PlanContent {
  const docs = base.docs.map((d) => ({ ...d, sections: d.sections.map((s) => ({ ...s })) }));
  const categories = category ? [...base.categories, category] : [...base.categories];
  const at = docs.findIndex((d) => d.slug === doc.slug);
  if (at >= 0 && docs[at]!.category === doc.category) {
    docs[at] = doc;
  } else {
    if (at >= 0) docs.splice(at, 1);
    const last = docs.map((d) => d.category).lastIndexOf(doc.category);
    docs.splice(last < 0 ? docs.length : last + 1, 0, doc);
  }
  return { categories, docs, newFields: base.newFields };
}

/** The document count a draft asks to be held to, or the contract's. */
function targetOf(walk: Walk, value: unknown): { min: number; max: number } {
  if (value === undefined || value === null) return { min: WIKI_PLAN_RULES.docsMin, max: WIKI_PLAN_RULES.docsMax };
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (!raw) {
    walk.fail('schema', 'target', 'must be an object: { min, max }');
    return { min: WIKI_PLAN_RULES.docsMin, max: WIKI_PLAN_RULES.docsMax };
  }
  for (const key of Object.keys(raw)) if (!['min', 'max'].includes(key)) walk.fail('schema', `target.${key}`, `${quoted(key)} is not a field of a target: min, max`);
  const min = walk.integer(raw.min, 'target.min', 1, WIKI_PLAN_RULES.docsCeiling);
  const max = walk.integer(raw.max, 'target.max', 1, WIKI_PLAN_RULES.docsCeiling);
  if (max < min) walk.fail('schema', 'target', 'max must not be below min');
  return { min, max };
}

/** What the drafting job reported of the repository references it checked, as it is kept (contract `plan.gate.repo`). */
/** What a drafting job's last round says to look at (contract `plan.gate.notes`). */
function notesOfDraft(walk: Walk, value: unknown): WikiPlanGateNote[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    walk.fail('schema', 'notes', 'must be a list');
    return [];
  }
  if (value.length > WIKI_PLAN_RULES.notesMax) walk.fail('schema', 'notes', `lists at most ${WIKI_PLAN_RULES.notesMax}`);
  return value.slice(0, WIKI_PLAN_RULES.notesMax).flatMap((item, i) => {
    const note = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : null;
    if (!note || !(WIKI_PLAN_GATE_CHECKS as readonly unknown[]).includes(note.check)) {
      walk.fail('schema', `notes[${i}]`, `must be an object: { check, text }, its check one of ${WIKI_PLAN_GATE_CHECKS.join(', ')}`);
      return [];
    }
    return [{ check: note.check as WikiPlanGateCheck, text: walk.text(note.text, `notes[${i}].text`, WIKI_PLAN_RULES.reasonMaxChars, true) }];
  });
}

function repoCheckOf(walk: Walk, value: unknown): WikiPlanRepoCheck {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (!raw) {
    walk.fail('schema', 'repoCheck', 'is required: { sha, checked, missing }, what the drafting job found when it checked the repository references at the space\'s snapshot');
    return { sha: '', checked: 0, missing: [] };
  }
  for (const key of Object.keys(raw)) if (!['sha', 'checked', 'missing'].includes(key)) walk.fail('schema', `repoCheck.${key}`, `${quoted(key)} is not a field of a repository check: sha, checked, missing`);
  const sha = typeof raw.sha === 'string' ? raw.sha.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{7,64}$/u.test(sha)) walk.fail('schema', 'repoCheck.sha', 'must be the commit the references were checked at: 7 to 64 hex characters');
  const checked = walk.integer(raw.checked, 'repoCheck.checked', 0, 1_000_000);
  const listed = Array.isArray(raw.missing) ? raw.missing : [];
  if (!Array.isArray(raw.missing)) walk.fail('schema', 'repoCheck.missing', 'must be a list, empty when every reference was found');
  if (listed.length > WIKI_PLAN_RULES.repoMissingMax) walk.fail('schema', 'repoCheck.missing', `lists at most ${WIKI_PLAN_RULES.repoMissingMax}`);
  const missing = listed.slice(0, WIKI_PLAN_RULES.repoMissingMax).flatMap((item, i) => {
    const at = `repoCheck.missing[${i}]`;
    const miss = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : null;
    if (!miss) {
      walk.fail('schema', at, 'must be an object: { kind, ref, at }');
      return [];
    }
    if (!(WIKI_PLAN_REPO_REF_KINDS as readonly unknown[]).includes(miss.kind)) walk.fail('schema', `${at}.kind`, `must be one of ${WIKI_PLAN_REPO_REF_KINDS.join(', ')}`);
    return [{
      kind: miss.kind as WikiPlanRepoRefKind,
      ref: walk.text(miss.ref, `${at}.ref`, WIKI_PLAN_RULES.textMaxChars, true),
      at: miss.at === undefined || miss.at === null ? null : walk.text(miss.at, `${at}.at`, 200, true),
    }];
  });
  return { sha, checked, missing };
}

function proposalView(row: ProposalRow): WikiPlanProposal {
  return {
    id: row.id,
    spaceId: row.spaceId,
    status: row.status as WikiPlanProposalStatus,
    baseVersion: row.baseVersion,
    reason: row.reason,
    change: row.change as unknown as WikiPlanProposal['change'],
    facts: row.facts as unknown as WikiPlanProposal['facts'],
    gate: row.gate as unknown as WikiPlanGateReport,
    authorSessionId: row.authorSessionId,
    authorJobId: row.authorJobId,
    decidedByUserId: row.decidedByUserId,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionNote: row.decisionNote,
    resultVersion: row.resultVersion,
    createdAt: row.createdAt.toISOString(),
  };
}

