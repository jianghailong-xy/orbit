/**
 * The Wiki's plan on the web (criterion 10 revised 2026-09-28 and criterion 11, mocks 21, 22, 25, 26):
 * the plan page — the version shown and its history, the job that drafts it, the gate's report, the
 * categories and documents with every section's material, the changes a maintenance run proposed —
 * and the plan's card on the home page and its banner on a phone.
 *
 * ONE PLACE FOR THE WORDS, as in `lib/wikiDocs.ts`: OrbitKit's `WikiPlanCopy` says the same sentences,
 * `WikiPlanCopyParityTests` looks each one up here, and both ends are held to the cases in
 * `src/shared/src/wiki-docs.fixture.json`.
 *
 * TWO SHAPES OF A PLAN. A stored version is read back with ids, positions and its projects resolved
 * (`WikiPlanVersion`), and read into `WikiPlanShown` for the page. An owner's edit is sent in the DRAFT's
 * shape (`WikiPlanDraftInput`: no ids or positions, a session condition's projects as ids), never as it was read back.
 */
import {
  WIKI_PLAN_GATE_CHECKS,
  WIKI_PLAN_JOB_RULES,
  type UiLanguage,
  type WikiDocsDirectory,
  type WikiPlanCategoryInput,
  type WikiPlanDoc,
  type WikiPlanDocInput,
  type WikiPlanDraftInput,
  type WikiPlanGateCheck,
  type WikiPlanGateReport,
  type WikiPlanJob,
  type WikiPlanJobHeldReason,
  type WikiPlanProposal,
  type WikiPlanRepoCheck,
  type WikiPlanRepoRefKind,
  type WikiPlanSection,
  type WikiPlanSectionInput,
  type WikiPlanSectionKind,
  type WikiPlanSources,
  type WikiPlanState,
  type WikiPlanVersion,
  type WikiPlanVersionSummary,
} from '@orbit/shared';
import { currentLanguage, currentTranslator, englishTranslator, type Translator } from './localeState';
import { WIKI_PATH, shortSha } from './wiki';
import { wikiCount } from './wikiArticles';
import { wikiMonthDayTime, wikiSectionKindLabel } from './wikiDocs';
import { wikiAgo } from './wikiHealth';
import { wikiMonthDay } from './wikiReviewMode';
import { DECIDED_BY_READER, type DecidedBy } from './teamAccount';

type WikiT = Translator['t'];
const enT: WikiT = englishTranslator.t;
const activeT = (): WikiT => currentTranslator().t;
const activeLang = (): UiLanguage => currentLanguage();

export type {
  WikiPlanDoc,
  WikiPlanJob,
  WikiPlanProposal,
  WikiPlanState,
  WikiPlanVersion,
  WikiPlanVersionSummary,
} from '@orbit/shared';

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────

/** The plan page (`/wiki/orbit/plan`), a version of it (`?v=1`), and a phone's document and section pages. */
export const wikiPlanPath = (spaceSlug: string, version?: number | null): string =>
  `${WIKI_PATH}/${spaceSlug}/plan${version ? `?v=${version}` : ''}`;
/** Preview in wiki: the plan page with a plan card's draft laid over it (board wiki-plan-change-diff ③). */
export const wikiPlanPreviewPath = (spaceSlug: string, draftId: string): string =>
  `${WIKI_PATH}/${spaceSlug}/plan?preview=${encodeURIComponent(draftId)}`;
export const wikiPlanDocPath = (spaceSlug: string, slug: string, version?: number | null): string =>
  `${WIKI_PATH}/${spaceSlug}/plan/d/${slug}${version ? `?v=${version}` : ''}`;
export const wikiPlanSectionPath = (spaceSlug: string, slug: string, index: number, version?: number | null): string =>
  `${WIKI_PATH}/${spaceSlug}/plan/d/${slug}/${index + 1}${version ? `?v=${version}` : ''}`;

// ── The words ───────────────────────────────────────────────────────────────────────────────────

export const WIKI_PLAN_TITLE = enT('wiki.directoryPlan');
export const WIKI_PLAN_REDRAFT = enT('wiki.planRedraft');
export const WIKI_PLAN_CONFIRM = enT('wiki.planConfirm');
export const WIKI_PLAN_DRAFT = enT('wiki.planDraft');
export const WIKI_PLAN_OPEN = enT('wiki.planOpen');
export const WIKI_PLAN_EDIT = enT('wiki.planEdit');
export const WIKI_PLAN_ACCEPT = enT('wiki.planAccept');
export const WIKI_PLAN_REJECT = enT('wiki.planReject');
export const WIKI_PLAN_CANCEL = enT('wiki.cancel');
export const WIKI_PLAN_VIEW_RUN = enT('wiki.planViewRun');
export const WIKI_PLAN_SET_UP = enT('wiki.planSetUp');
export const WIKI_PLAN_VIEW_RUNNERS = enT('wiki.planViewRunners');
export const wikiPlanCompare = (version: number, t: WikiT = activeT()): string =>
  t('wiki.planCompare', { version: String(version) });
export const WIKI_PLAN_HIDE_COMPARE = enT('wiki.planHideCompare');

/** A version as the head and the version menu name it. */
export const wikiPlanVersionLabel = (version: number): string => `v${version}`;
export const WIKI_PLAN_STATUS_LABELS = {
  draft: enT('wiki.planStatusDraft'),
  confirmed: enT('wiki.planStatusConfirmed'),
  superseded: enT('wiki.planStatusSuperseded'),
} as const;

export function wikiPlanStatusLabel(status: keyof typeof WIKI_PLAN_STATUS_LABELS, t: WikiT = activeT()): string {
  switch (status) {
    case 'draft': return t('wiki.planStatusDraft');
    case 'confirmed': return t('wiki.planStatusConfirmed');
    case 'superseded': return t('wiki.planStatusSuperseded');
  }
}

/** The empty page (mock 21 ⑨ A, 22 ①). */
export const WIKI_PLAN_NONE = enT('wiki.planNone');
export const WIKI_PLAN_EMPTY_TITLE = enT('wiki.planEmptyTitle');
export const WIKI_PLAN_DRAFTER_SERVER = enT('wiki.planDrafterServer');
export const WIKI_PLAN_EMPTY_TEXT = enT('wiki.planEmptyText');
export const WIKI_PLAN_NOTE_SERVER = enT('wiki.planNoteServer');
export const WIKI_PLAN_EMPTY_NOTE_SERVER = enT('wiki.planEmptyNoteServer');

/** The documents list's heading on the version in force, under its changes (mock 21 ②). */
export const WIKI_PLAN_DOCUMENTS = enT('wiki.planDocuments');
export const WIKI_PLAN_IN_FORCE = enT('wiki.planInForce');

/** `3.1, 4.2 and 7.1`. */
export function wikiJoinAnd(items: readonly string[], t: WikiT = activeT()): string {
  if (items.length <= 1) return items[0] ?? '';
  return t('wiki.listJoinAnd', { head: items.slice(0, -1).join(', '), tail: items[items.length - 1]! });
}

// ── A plan, as the page draws it ────────────────────────────────────────────────────────────────

export interface WikiPlanShownSessions {
  projects: Array<{ id: string | null; title: string }>;
  since: string | null;
  until: string | null;
  keywords: string[];
  anchorPaths: string[];
  entryKinds: string[];
  topics: string[];
  evidence: string;
}

export interface WikiPlanShownSources {
  docs: Array<{ path: string; section: string | null }>;
  code: Array<{ path: string; symbols: string[] }>;
  contracts: Array<{ path: string }>;
  sessions: WikiPlanShownSessions | null;
}

export interface WikiPlanShownSection {
  key: string | null;
  title: string;
  kind: WikiPlanSectionKind;
  covers: string;
  length: number;
  sources: WikiPlanShownSources;
}

export interface WikiPlanShownDoc {
  /** Its place in the plan's `docs`: what a gate error's path names it by (`plan.docs[12]`). */
  index: number;
  number: string;
  slug: string;
  category: string;
  title: string;
  question: string;
  audience: string[];
  scopeIn: string[];
  scopeOut: Array<{ text: string; docs: string[] }>;
  length: { min: number; max: number };
  protected: boolean;
  sections: WikiPlanShownSection[];
  /** The stored document, when the version is stored: what an edit starts from. */
  stored: WikiPlanDoc | null;
}

export interface WikiPlanShownCategory {
  key: string;
  number: number;
  title: string;
  question: string;
  forAgents: boolean;
  docs: WikiPlanShownDoc[];
}

/** A version, read into the shape the page draws. */
export interface WikiPlanShown {
  version: number;
  status: 'draft' | 'confirmed' | 'superseded';
  origin: 'maintenance' | 'owner';
  baseVersion: number | null;
  proposalId: string | null;
  categories: WikiPlanShownCategory[];
  /** In the plan's order. */
  docs: WikiPlanShownDoc[];
  target: { min: number; max: number };
  gate: WikiPlanGateReport | null;
  repoCheck: WikiPlanRepoCheck | null;
  model: string | null;
  createdAt: string | null;
  confirmedAt: string | null;
  confirmedByUserId?: string | null;
}

const sessionsOf = (sessions: WikiPlanSources['sessions']): WikiPlanShownSessions | null =>
  sessions
    ? {
        projects: sessions.projects.map((project) => ({ id: project.id, title: project.title ?? project.id })),
        since: sessions.since,
        until: sessions.until,
        keywords: sessions.keywords,
        anchorPaths: sessions.anchorPaths,
        entryKinds: sessions.entryKinds,
        topics: sessions.topics,
        evidence: sessions.evidence,
      }
    : null;

/** Number the documents the way the directory does: `<category number>.<place in the category>`. */
function numbered(
  categories: ReadonlyArray<{ key: string; title: string; question?: string; forAgents?: boolean }>,
  docs: Array<Omit<WikiPlanShownDoc, 'number'>>,
): { categories: WikiPlanShownCategory[]; docs: WikiPlanShownDoc[] } {
  const byKey = new Map<string, WikiPlanShownCategory>();
  const shownCategories = categories.map((category, i) => {
    const row: WikiPlanShownCategory = {
      key: category.key,
      number: i + 1,
      title: category.title || category.key,
      question: category.question ?? '',
      forAgents: category.forAgents ?? false,
      docs: [],
    };
    byKey.set(category.key, row);
    return row;
  });
  const shownDocs = docs.map((doc) => {
    const category = byKey.get(doc.category);
    const number = category ? `${category.number}.${category.docs.length + 1}` : '—';
    const row: WikiPlanShownDoc = { ...doc, number };
    category?.docs.push(row);
    return row;
  });
  return { categories: shownCategories, docs: shownDocs };
}

/** A stored version, as the page draws it. */
export function wikiPlanFromVersion(version: WikiPlanVersion): WikiPlanShown {
  const { categories, docs } = numbered(
    version.categories,
    version.docs.map((doc, index) => ({
      index,
      slug: doc.slug,
      category: doc.category,
      title: doc.title,
      question: doc.question,
      audience: doc.audience,
      scopeIn: doc.scopeIn,
      scopeOut: doc.scopeOut,
      length: doc.length,
      protected: doc.protected,
      sections: doc.sections.map((section) => ({
        key: section.key,
        title: section.title,
        kind: section.kind,
        covers: section.covers,
        length: section.length,
        sources: {
          docs: section.sources.docs,
          code: section.sources.code,
          contracts: section.sources.contracts,
          sessions: sessionsOf(section.sources.sessions),
        },
      })),
      stored: doc,
    })),
  );
  return {
    version: version.version,
    status: version.status,
    origin: version.origin,
    baseVersion: version.baseVersion,
    proposalId: version.proposalId,
    categories,
    docs,
    target: version.target,
    gate: version.gate,
    repoCheck: version.repoCheck,
    model: version.model,
    createdAt: version.createdAt,
    confirmedAt: version.confirmedAt,
    confirmedByUserId: version.confirmedByUserId,
  };
}

/** The newest version the space has stored, draft or confirmed. */
export function wikiPlanNewest(state: Pick<WikiPlanState, 'confirmed' | 'draft'>): WikiPlanVersion | null {
  return state.draft ?? state.confirmed;
}

/**
 * The job whose failure the page and the home still show: a draft or a revision that left no draft, with
 * no version stored since it was asked for — a later draft, edit or confirmation answers it.
 */
export function wikiPlanFailedJob(state: Pick<WikiPlanState, 'confirmed' | 'draft' | 'job'>): WikiPlanJob | null {
  const job = state.job;
  if (!job || job.state !== 'failed' || job.kind === 'build') return null;
  const newest = wikiPlanNewest(state);
  if (newest && Date.parse(newest.createdAt) > Date.parse(job.requestedAt)) return null;
  return job;
}

/** The job still on its way: queued, held or running — a draft or a revision. */
export function wikiPlanOpenJob(state: Pick<WikiPlanState, 'job'>): WikiPlanJob | null {
  const job = state.job;
  return job && job.kind !== 'build' && (job.state === 'queued' || job.state === 'held' || job.state === 'running') ? job : null;
}

/** The number the next version gets. */
export function wikiPlanNextVersion(state: Pick<WikiPlanState, 'confirmed' | 'draft'>): number {
  return Math.max(state.confirmed?.version ?? 0, state.draft?.version ?? 0) + 1;
}

/** What the page shows with no version asked for: the draft waiting, the version in force — or nothing, the empty page. */
export function wikiPlanDefault(state: WikiPlanState): WikiPlanShown | null {
  if (state.draft) return wikiPlanFromVersion(state.draft);
  if (state.confirmed) return wikiPlanFromVersion(state.confirmed);
  return null;
}

// ── The head (mock 21 ①) ────────────────────────────────────────────────────────────────────────

const counts = (shown: WikiPlanShown, t: WikiT, lang: UiLanguage): string => {
  const sections = shown.docs.reduce((sum, doc) => sum + doc.sections.length, 0);
  return `${t('wiki.categoryCount', { count: shown.categories.length, formatted: wikiCount(shown.categories.length, lang) })} · ${t('wiki.documentCount', { count: shown.docs.length, formatted: wikiCount(shown.docs.length, lang) })} · ${t('wiki.sectionCount', { count: sections, formatted: wikiCount(sections, lang) })}`;
};

export function wikiPlanMeta(
  shown: WikiPlanShown,
  context: { job?: WikiPlanJob | null; docs?: { written: number; total: number } | null } = {},
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
  decidedBy: DecidedBy = DECIDED_BY_READER,
): string[] {
  const parts: string[] = [];
  if (shown.status === 'confirmed') {
    const name = decidedBy(shown.confirmedByUserId);
    const day = wikiMonthDay(shown.confirmedAt ?? '', lang);
    const byMaintenance = wikiPlanByMaintenance(shown);
    parts.push(
      byMaintenance
        ? day
          ? t('wiki.planConfirmedOnByMaintenance', { day })
          : t('wiki.planConfirmedByMaintenance')
        : day
          ? name ? t('wiki.planConfirmedOnByMember', { name, day }) : t('wiki.planConfirmedOnByYou', { day })
          : name ? t('wiki.planConfirmedByMember', { name }) : t('wiki.planConfirmedByYou'),
    );
    parts.push(counts(shown, t, lang));
    const docs = context.docs;
    if (docs && docs.written < docs.total) {
      parts.push(t('wiki.planDocsWrittenProgress', { written: wikiCount(docs.written, lang), left: wikiCount(docs.total - docs.written, lang) }));
    }
    return parts;
  }
  if (shown.status === 'superseded') {
    parts.push(t('wiki.planSupersededMade', { when: wikiMonthDayTime(shown.createdAt, lang) ?? '' }));
    parts.push(counts(shown, t, lang));
    return parts;
  }
  const asked = context.job?.trigger === 'owner';
  if (shown.origin === 'owner') {
    parts.push(shown.proposalId ? t(decidedBy(null) ? 'wiki.planOriginAcceptedByMember' : 'wiki.planOriginAccepted', { base: String(shown.baseVersion) }) : t('wiki.planOriginEdit', { base: String(shown.baseVersion) }));
  } else if (shown.baseVersion !== null) {
    parts.push(asked ? t('wiki.planOriginRedraftedAsked', { base: String(shown.baseVersion) }) : t('wiki.planOriginRedrafted', { base: String(shown.baseVersion) }));
  } else {
    parts.push(asked ? t('wiki.planOriginFirstDraftAsked') : t('wiki.planOriginFirstDraft'));
  }
  const when = wikiMonthDayTime(shown.createdAt, lang);
  const made = [shown.model, when].filter((part): part is string => !!part).join(' · ');
  if (made) parts.push(made);
  parts.push(counts(shown, t, lang));
  return parts;
}

/**
 * A version an Automatic space's maintenance made from a proposal and confirmed itself (contract
 * `plan.proposals.automatic`): the only kind of maintenance version that names a proposal.
 */
export const wikiPlanByMaintenance = (version: { origin: string; proposalId?: string | null }): boolean =>
  version.origin === 'maintenance' && !!version.proposalId;

/** A row of the version menu (mock 21 strip): `v2` · `Redraft · Sep 28, 20:43 · waiting for you` · Draft. */
export interface WikiPlanVersionRow {
  version: number;
  status: keyof typeof WIKI_PLAN_STATUS_LABELS;
  note: string;
}

export function wikiPlanVersionRows(
  versions: readonly WikiPlanVersionSummary[],
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
  decidedBy: DecidedBy = DECIDED_BY_READER,
): WikiPlanVersionRow[] {
  const rows: WikiPlanVersionRow[] = versions.map((row) => {
    const at = wikiMonthDayTime(row.confirmedAt ?? row.createdAt, lang) ?? '';
    const byMaintenance = wikiPlanByMaintenance(row);
    const name = decidedBy(row.confirmedByUserId);
    const made = byMaintenance
      ? t('wiki.planVerMaintenanceAccepted')
      : row.origin === 'owner'
        ? (row.proposalId ? t('wiki.planVerAccepted') : t('wiki.planVerEdit'))
        : row.baseVersion !== null ? t('wiki.planVerRedraft') : t('wiki.planVerFirstDraft');
    const note = row.status === 'confirmed'
      ? (byMaintenance ? t('wiki.planVerConfirmedByMaintenance', { at }) : name ? t('wiki.planVerConfirmedByMember', { name, at }) : t('wiki.planVerConfirmed', { at }))
      : row.status === 'draft'
        ? t('wiki.planVerWaiting', { made, at })
        : `${made} · ${at}`;
    return { version: row.version, status: row.status, note };
  });
  return rows.sort((a, b) => b.version - a.version);
}

// ── The job (mock 21 ⑨, 22 ⑩) ────────────────────────────────────────────────────────────────────

/** Why a job cannot go on: the server's two held reasons, and the runner that is offline (owner's call 2026-09-29). */
export type WikiPlanHeld = WikiPlanJobHeldReason | 'runner_offline';

/** Why a draft or a revision is held (mock 21 ⑨, 22 ⑩). */
export const WIKI_PLAN_HELD_TEXT: Record<WikiPlanHeld, string> = {
  no_maintenance_workspace: enT('wiki.planHeldNoWorkspace'),
  maintenance_provider_unusable: enT('wiki.planHeldProvider'),
  runner_offline: enT('wiki.planHeldRunnerOffline'),
};

/** Why the documents of a confirmed version are held: the same two reasons, said of the writing. */
export const WIKI_PLAN_BUILD_HELD_TEXT: Record<WikiPlanHeld, string> = {
  no_maintenance_workspace: enT('wiki.planBuildHeldNoWorkspace'),
  maintenance_provider_unusable: enT('wiki.planBuildHeldProvider'),
  runner_offline: enT('wiki.planBuildHeldRunnerOffline'),
};

/** A held job's sentence, by what it does. */
export const wikiPlanHeldText = (job: Pick<WikiPlanJob, 'kind'>, held: WikiPlanHeld, t: WikiT = activeT()): string => {
  if (job.kind === 'build') {
    switch (held) {
      case 'no_maintenance_workspace': return t('wiki.planBuildHeldNoWorkspace');
      case 'maintenance_provider_unusable': return t('wiki.planBuildHeldProvider');
      case 'runner_offline': return t('wiki.planBuildHeldRunnerOffline');
    }
  }
  switch (held) {
    case 'no_maintenance_workspace': return t('wiki.planHeldNoWorkspace');
    case 'maintenance_provider_unusable': return t('wiki.planHeldProvider');
    case 'runner_offline': return t('wiki.planHeldRunnerOffline');
  }
};

/**
 * Why a job is held, if it is: what the server stored — or a job whose run has not started while the
 * maintenance workspace's runner is offline (`runnerOnline`, read from that runner; null when unknown).
 * Never the daily limit: the owner's draft and the build their confirmation asks for are not counted
 * against maintenance's runs a day (owner's call 2026-09-29).
 */
export function wikiPlanHeld(job: WikiPlanJob | null, runnerOnline: boolean | null): WikiPlanHeld | null {
  if (!job) return null;
  if (job.state === 'held') return job.held?.reason ?? 'no_maintenance_workspace';
  if ((job.state === 'running' || job.state === 'queued') && !job.startedAt && runnerOnline === false) return 'runner_offline';
  return null;
}

/**
 * The space's build — the documents of the version the owner confirmed, being written (contract
 * `plan.jobs`, kind `build`) — while it has not ended: queued behind the maintenance run that is going,
 * held with why, or running with how far it has got.
 */
export function wikiPlanBuildJob(state: Pick<WikiPlanState, 'job'>): WikiPlanJob | null {
  const job = state.job;
  return job && job.kind === 'build' && (job.state === 'queued' || job.state === 'held' || job.state === 'running') ? job : null;
}

/** A build of the version in force that ended failed, and nothing asked since: its documents are not all written. */
export function wikiPlanFailedBuild(state: Pick<WikiPlanState, 'job' | 'confirmed'>): WikiPlanJob | null {
  const job = state.job;
  return job && job.kind === 'build' && job.state === 'failed' && state.confirmed && job.version === state.confirmed.version ? job : null;
}

/**
 * How far the writing has got: the build's own count while it reports one (`progress`), else what the
 * directory counts as written of the version in force.
 */
export function wikiPlanBuildCounts(
  build: Pick<WikiPlanJob, 'progress'> | null,
  docs: { written: number; total: number } | null | undefined,
): { done: number; total: number } | null {
  if (build?.progress) return { done: build.progress.docs.done, total: build.progress.docs.total };
  return docs ? { done: docs.written, total: docs.total } : null;
}

/** The document a build is writing now, as the plan numbers it: `3.4 会话搜索`. */
export function wikiPlanWritingDoc(build: Pick<WikiPlanJob, 'progress'> | null, directory: WikiDocsDirectory | null | undefined): string | null {
  const current = build?.progress?.current;
  if (!current) return null;
  for (const category of directory?.categories ?? []) {
    const doc = category.docs.find((row) => row.slug === current.slug);
    if (doc) return `${doc.number} ${current.title || doc.title}`;
  }
  return current.title || current.slug;
}

export type WikiPlanJobLook = 'queued' | 'drafting' | 'held' | 'failed' | 'writing';

/** The job's card under the head: what it is doing, and the one thing to press. */
export interface WikiPlanJobCard {
  look: WikiPlanJobLook;
  title: string;
  text: string;
  /** run: the session of the run it waits for or runs; settings: the space's Maintenance; runners: Infrastructure. */
  link: { label: string; to: 'run' | 'settings' | 'runners'; sessionId: string | null } | null;
  /** Writing: how far, and the document being written now. */
  progress: { done: number; total: number; now: string | null } | null;
}

export const WIKI_PLAN_QUEUED = enT('wiki.planQueued');
export const WIKI_PLAN_DRAFTING = enT('wiki.planDrafting');
export const WIKI_PLAN_HELD = enT('wiki.planHeld');
export const WIKI_PLAN_READY = enT('wiki.planReady');
export const WIKI_PLAN_PASSED = enT('wiki.planPassed');
export const WIKI_PLAN_WRITING = enT('wiki.planWriting');
export const WIKI_PLAN_JOB_FAILED = enT('wiki.planJobFailed');
export const WIKI_PLAN_REDRAFT_FAILED = enT('wiki.planRedraftFailed');
export const WIKI_PLAN_BUILD_FAILED = enT('wiki.planBuildFailed');
/** What stands after a queued job's title: it waits for the maintenance run that is going. */
export const WIKI_PLAN_QUEUED_TEXT = enT('wiki.planQueuedText');

/** Why a job left no draft, and what stands: its own words, then the version nothing happened to. */
export function wikiPlanFailedText(
  job: Pick<WikiPlanJob, 'error'>,
  state: Pick<WikiPlanState, 'confirmed' | 'draft'>,
  t: WikiT = activeT(),
): string {
  const why = job.error ?? t('wiki.planEndedNoDraft');
  if (state.draft) return t('wiki.planFailedDraftUnchanged', { why, version: String(state.draft.version) });
  return state.confirmed
    ? t('wiki.planFailedConfirmedStays', { why, version: String(state.confirmed.version) })
    : t('wiki.planFailedNothingSaved', { why });
}

/** The run a job's card opens: the session of a job a task made before server execution, which kept it. */
const runLink = (sessionId: string | null | undefined, t: WikiT): WikiPlanJobCard['link'] =>
  sessionId ? { label: t('wiki.planViewRun'), to: 'run', sessionId } : null;

export function wikiPlanJobCard(
  job: WikiPlanJob | null,
  context: {
    now: number;
    runnerOnline: boolean | null;
    failed?: { job: WikiPlanJob; state: Pick<WikiPlanState, 'confirmed' | 'draft'> } | null;
    inForce?: boolean;
    directory?: WikiDocsDirectory | null;
  },
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): WikiPlanJobCard | null {
  const draft = job && job.kind !== 'build' && (job.state === 'queued' || job.state === 'held' || job.state === 'running') ? job : null;
  const build = context.inForce ? wikiPlanBuildJob({ job }) : null;
  const open = draft ?? build;
  const held = wikiPlanHeld(open, context.runnerOnline);
  if (open && held) {
    return {
      look: 'held',
      title: t('wiki.planHeld'),
      text: wikiPlanHeldText(open, held, t),
      link: held === 'runner_offline' ? { label: t('wiki.planViewRunners'), to: 'runners', sessionId: null } : { label: t('wiki.planSetUp'), to: 'settings', sessionId: null },
      progress: null,
    };
  }
  if (open?.state === 'queued') {
    return { look: 'queued', title: t('wiki.planQueued'), text: t('wiki.planQueuedText'), link: null, progress: null };
  }
  if (draft?.state === 'running') {
    const drafter = t('wiki.planDrafterServer');
    const text = draft.startedAt
      ? t('wiki.planDraftingAttempt', { drafter, attempt: String(draft.attempt ?? 1), max: String(draft.attemptsMax), ago: wikiAgo(draft.startedAt, context.now, t) })
      : t('wiki.planDraftingWaiting', { drafter });
    return { look: 'drafting', title: t('wiki.planDrafting'), text, link: runLink(draft.sessionId, t), progress: null };
  }
  if (build?.state === 'running') {
    const counts = wikiPlanBuildCounts(build, context.directory?.plan ? context.directory.docs : null);
    const written = counts ? t('wiki.planWritingProgress', { done: wikiCount(counts.done, lang), total: wikiCount(counts.total, lang) }) : t('wiki.planWritingSoon');
    return {
      look: 'writing',
      title: t('wiki.planWriting'),
      text: build.startedAt ? t('wiki.planWritingProgressStarted', { written, ago: wikiAgo(build.startedAt, context.now, t) }) : written,
      link: runLink(build.sessionId, t),
      progress: counts ? { done: counts.done, total: counts.total, now: wikiPlanWritingDoc(build, context.directory) } : null,
    };
  }
  const failed = context.failed ?? null;
  if (failed) {
    const title = failed.state.confirmed || failed.state.draft ? t('wiki.planRedraftFailed') : t('wiki.planJobFailed');
    return { look: 'failed', title, text: wikiPlanFailedText(failed.job, failed.state, t), link: runLink(failed.job.sessionId, t), progress: null };
  }
  const stopped = context.inForce && job && job.kind === 'build' && job.state === 'failed' ? job : null;
  if (stopped) {
    return { look: 'failed', title: t('wiki.planBuildFailed'), text: wikiPlanBuildFailedText(stopped, t), link: runLink(stopped.sessionId, t), progress: null };
  }
  return null;
}

/** A build whose run has not reported a count yet. */
export const WIKI_PLAN_WRITING_SOON = enT('wiki.planWritingSoon');

/** Why the writing stopped short, and what writes the rest. */
export const wikiPlanBuildFailedText = (job: Pick<WikiPlanJob, 'error'>, t: WikiT = activeT()): string =>
  job.error ? t('wiki.planBuildFailedWithError', { error: job.error }) : t('wiki.planBuildFailedText');

/** The line under a writing card's bar, before the document being written: `Writing now: 3.4 会话搜索`. */
export const WIKI_PLAN_WRITING_NOW = enT('wiki.planWritingNow');

/**
 * The head of a job that has no version to show yet (mock 21 ⑨ B–D): `First draft · you asked Sep 29, 00:41`.
 */
export function wikiPlanJobHead(job: WikiPlanJob, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string {
  const what = job.kind === 'revise' ? t('wiki.planVerRedraft') : t('wiki.planVerFirstDraft');
  if (job.trigger === 'space_created') return t('wiki.planJobHeadSpaceCreated', { what });
  return t('wiki.planJobHeadAsked', { what, when: wikiMonthDayTime(job.requestedAt, lang) ?? '' });
}

// ── The gate's report (mock 21 ①②) ───────────────────────────────────────────────────────────────

export const WIKI_PLAN_GATE_TITLES: Record<WikiPlanGateCheck, string> = {
  docCount: enT('wiki.planGateDocCount'),
  protected: enT('wiki.planGateProtected'),
  references: enT('wiki.planGateReferences'),
  schema: enT('wiki.planGateSchema'),
};

function gateTitle(check: WikiPlanGateCheck, t: WikiT): string {
  switch (check) {
    case 'docCount': return t('wiki.planGateDocCount');
    case 'protected': return t('wiki.planGateProtected');
    case 'references': return t('wiki.planGateReferences');
    case 'schema': return t('wiki.planGateSchema');
  }
}

/** The report's rows in the order the page lists them: what the reader weighs first, fields last. */
export const WIKI_PLAN_GATE_ORDER: readonly WikiPlanGateCheck[] = ['docCount', 'protected', 'references', 'schema'];

export interface WikiPlanGateRow {
  check: WikiPlanGateCheck;
  ok: boolean;
  title: string;
  text: string;
}

/** One reference the gate could not find (mock 21 ①'s table): where, what kind, what, and why. */
export interface WikiPlanRefRow {
  where: string;
  kind: string;
  ref: string;
  why: string;
}

export interface WikiPlanGate {
  passed: boolean;
  title: string;
  line: string;
  /** `local-vllm tried 3 times`, `attempt 2`. */
  aside: string | null;
  rows: WikiPlanGateRow[];
  /** The references not found, counted by kind (`23 symbols · 11 topics`), and listed. */
  refKinds: string[];
  refs: WikiPlanRefRow[];
}

/** How many of a draft's references not found the report lists before `Show N more`. */
export const WIKI_PLAN_REFS_SHOWN = 6;
/** The phone's, which lists fewer. */
export const WIKI_PLAN_REFS_SHOWN_PHONE = 3;

type RefKindKey =
  | 'Symbol' | 'CodePath' | 'DocSection' | 'DocPath' | 'Contract'
  | 'Project' | 'Topic' | 'AnchorPath' | 'EntryKind' | 'Document' | 'Category' | 'Reference';

function refKindKey(path: string): RefKindKey {
  if (/\.sources\.code\[\d+\]\.symbols\[\d+\]$/u.test(path)) return 'Symbol';
  if (/\.sources\.code\[\d+\](\.path)?$/u.test(path)) return 'CodePath';
  if (/\.sources\.docs\[\d+\]\.section$/u.test(path)) return 'DocSection';
  if (/\.sources\.docs\[\d+\](\.path)?$/u.test(path)) return 'DocPath';
  if (/\.sources\.contracts\[\d+\]/u.test(path)) return 'Contract';
  if (/\.sessions\.projects\[\d+\]$/u.test(path)) return 'Project';
  if (/\.sessions\.topics\[\d+\]$/u.test(path)) return 'Topic';
  if (/\.sessions\.anchorPaths\[\d+\]$/u.test(path)) return 'AnchorPath';
  if (/\.sessions\.entryKinds\[\d+\]$/u.test(path)) return 'EntryKind';
  if (/\.scopeOut\[\d+\]/u.test(path)) return 'Document';
  if (/\.category$/u.test(path)) return 'Category';
  return 'Reference';
}

function refKindLabel(key: RefKindKey, t: WikiT): string {
  return t(`wiki.planRef${key}` as 'wiki.planRefReference');
}

function refKindCountLabel(key: RefKindKey, count: number, t: WikiT, lang: UiLanguage): string {
  return t(`wiki.planRefCount${key}` as 'wiki.planRefCountReference', { count, formatted: wikiCount(count, lang) });
}

/** The document and section a reference's path names: `plan.docs[12].sections[2]…` is `7.2 §3`. */
export function wikiPlanErrorWhere(shown: WikiPlanShown, path: string): { doc: WikiPlanShownDoc | null; where: string } {
  const doc = /(?:^|\.)docs\[(\d+)\]/u.exec(path);
  const section = /\.sections\[(\d+)\]/u.exec(path);
  const row = doc ? (shown.docs[Number(doc[1])] ?? null) : null;
  if (!row) return { doc: null, where: '—' };
  return { doc: row, where: section ? `${row.number} §${Number(section[1]) + 1}` : row.number };
}

/** The sections a protected document of the base lost in the shown draft, and where each went. */
export function wikiPlanLostSections(
  shown: WikiPlanShown,
  base: WikiPlanShown | null,
  slug: string,
): Array<{ number: number; title: string; movedTo: string | null }> {
  const before = base?.docs.find((doc) => doc.slug === slug);
  const now = shown.docs.find((doc) => doc.slug === slug);
  if (!before || !now || !before.protected) return [];
  const kept = new Set(now.sections.map((section) => section.title));
  return before.sections.flatMap((section, i) => {
    if (kept.has(section.title)) return [];
    const into = shown.docs.find((doc) => doc.slug !== slug && doc.sections.some((other) => other.title === section.title));
    return [{ number: i + 1, title: section.title, movedTo: into?.number ?? null }];
  });
}

const sameDoc = (a: WikiPlanShownDoc, b: WikiPlanShownDoc): boolean =>
  JSON.stringify([a.title, a.question, a.audience, a.scopeIn, a.scopeOut, a.length, a.sections.map((s) => [s.title, s.kind, s.covers, s.length])])
  === JSON.stringify([b.title, b.question, b.audience, b.scopeIn, b.scopeOut, b.length, b.sections.map((s) => [s.title, s.kind, s.covers, s.length])]);

/**
 * The protection row's sentence: each protected document of the base the draft changed, and how —
 * `3.1 lost §7 已知的坑 (moved to 11.3), §8 决策与理由 (moved to 11.1); 7.1 lost §7 … (moved to 11.3).
 * 4.2 is unchanged.` — or, when none changed, `3.1, 4.2 and 7.1 unchanged`.
 */
export function wikiPlanProtectedText(shown: WikiPlanShown, base: WikiPlanShown | null, t: WikiT = activeT()): string {
  const kept = (base?.docs ?? []).filter((doc) => doc.protected);
  if (kept.length === 0) return t('wiki.planGateNoProtected');
  const changed: string[] = [];
  const unchanged: string[] = [];
  for (const doc of kept) {
    const now = shown.docs.find((row) => row.slug === doc.slug);
    const number = now?.number ?? doc.number;
    const lost = wikiPlanLostSections(shown, base, doc.slug);
    if (!now) changed.push(t('wiki.planGateProtectedLeftOut', { number }));
    else if (lost.length > 0) {
      const sections = lost
        .map((s) => `§${s.number} ${s.title}${s.movedTo ? t('wiki.planGateProtectedMovedTo', { target: s.movedTo }) : ''}`)
        .join(', ');
      changed.push(t('wiki.planGateProtectedLost', { number, sections }));
    } else if (!sameDoc(doc, now)) changed.push(t('wiki.planGateProtectedChanged', { number }));
    else unchanged.push(number);
  }
  if (changed.length === 0) return t('wiki.planGateProtectedUnchanged', { list: wikiJoinAnd(unchanged, t) });
  if (unchanged.length > 0) {
    return t('wiki.planGateProtectedRestUnchanged', {
      count: unchanged.length,
      changed: changed.join('; '),
      list: wikiJoinAnd(unchanged, t),
    });
  }
  return `${changed.join('; ')}.`;
}

/** What a reference not found was looked for in: why the report lists it. */
function missWhy(kind: WikiPlanRepoRefKind, t: WikiT): string {
  switch (kind) {
    case 'file': return t('wiki.planMissFile');
    case 'docSection': return t('wiki.planMissDocSection');
    case 'symbol': return t('wiki.planMissSymbol');
    case 'contract': return t('wiki.planMissContract');
  }
}

/** How many things a stored draft says to look at: its references not found, a count outside its target, its notes. */
export function wikiPlanToLook(version: { gate: WikiPlanGateReport | null; repoCheck: WikiPlanRepoCheck | null; target: { min: number; max: number }; docs: readonly unknown[] }): number {
  const docs = version.gate?.docs ?? version.docs.length;
  const target = version.gate?.target ?? version.target;
  const outside = docs < target.min || docs > target.max;
  return (version.repoCheck?.missing.length ?? 0) + (version.gate?.notes?.length ?? 0) + (outside ? 1 : 0);
}

export function wikiPlanGate(
  shown: WikiPlanShown,
  context: { base: WikiPlanShown | null; job: WikiPlanJob | null },
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): WikiPlanGate {
  const sha = shown.repoCheck ? shortSha(shown.repoCheck.sha) : null;
  const at = sha ? t('wiki.planGateRefsCheckedAt', { sha }) : '';
  const gate = shown.gate;
  const docs = gate?.docs ?? shown.docs.length;
  const target = gate?.target ?? shown.target;
  const skipped = gate?.checks.protected === 'skipped';
  const newFields = gate?.needsNewFields ?? [];
  const notes = gate?.notes ?? [];
  const missing = shown.repoCheck?.missing ?? [];
  const outside = docs < target.min || docs > target.max;
  const toLook = wikiPlanToLook(shown);
  const attempt = context.job?.version === shown.version && context.job.attempt
    ? t('wiki.planGateAttempt', { attempt: String(context.job.attempt) })
    : null;
  const rowOf = (check: WikiPlanGateCheck): WikiPlanGateRow => {
    const title = gateTitle(check, t);
    if (check === 'docCount') {
      const docsStr = t('wiki.documentCount', { count: docs, formatted: wikiCount(docs, lang) });
      return outside
        ? { check, ok: false, title, text: t('wiki.planGateDocsOutside', { docs: docsStr, min: String(target.min), max: String(target.max) }) }
        : { check, ok: true, title, text: t('wiki.planGateDocsWithin', { docs: docsStr, min: String(target.min), max: String(target.max) }) };
    }
    if (check === 'protected') return { check, ok: true, title, text: skipped ? t('wiki.planGateProtectedSkipped') : wikiPlanProtectedText(shown, context.base, t) };
    if (check === 'references') {
      if (missing.length > 0) {
        const checked = shown.repoCheck!.checked;
        return {
          check,
          ok: false,
          title,
          text: t('wiki.planGateRefsMissing', { found: wikiCount(Math.max(0, checked - missing.length), lang), checked: wikiCount(checked, lang), sha: sha ?? '' }),
        };
      }
      return {
        check,
        ok: true,
        title,
        text: shown.repoCheck ? t('wiki.planGateRefsAllFound', { checked: wikiCount(shown.repoCheck.checked, lang), sha: sha ?? '' }) : t('wiki.planGateRefsLocal'),
      };
    }
    return {
      check,
      ok: true,
      title,
      text: newFields.length === 0
        ? t('wiki.planGateFieldsOk')
        : t('wiki.planGateFieldsToAdd', {
            count: newFields.length,
            formatted: wikiCount(newFields.length, lang),
            list: newFields.map((field) => `${field.name} (${field.at})`).join(', '),
          }),
    };
  };
  const kinds = new Map<RefKindKey, number>();
  const refs: WikiPlanRefRow[] = missing.map((miss) => {
    const path = miss.at ?? '';
    const key = refKindKey(path);
    kinds.set(key, (kinds.get(key) ?? 0) + 1);
    return { where: wikiPlanErrorWhere(shown, path).where, kind: refKindLabel(key, t), ref: miss.ref, why: missWhy(miss.kind, t) };
  });
  return {
    passed: toLook === 0,
    title: toLook === 0 ? t('wiki.planPassed') : t('wiki.planReady'),
    line: toLook === 0
      ? `${t('wiki.planGateChecks', { count: String(WIKI_PLAN_GATE_CHECKS.length) })}${at}`
      : `${t('wiki.planGateToLookAt', { count: wikiCount(toLook, lang) })}${at}`,
    aside: attempt,
    rows: WIKI_PLAN_GATE_ORDER.flatMap((check) => [
      rowOf(check),
      ...notes.filter((note) => note.check === check).map((note): WikiPlanGateRow => ({ check, ok: false, title: gateTitle(check, t), text: note.text })),
    ]),
    refKinds: [...kinds.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => refKindCountLabel(key, count, t, lang)),
    refs,
  };
}

// ── Categories, documents and sections (mock 21 ③④, 22 ②–⑤) ─────────────────────────────────────

/** `1,200–2,000 chars`. */
export const wikiPlanChars = (length: { min: number; max: number }, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  length.min === length.max
    ? t('wiki.planCharsExact', { count: wikiCount(length.min, lang) })
    : t('wiki.planCharsRange', { min: wikiCount(length.min, lang), max: wikiCount(length.max, lang) });
/** A section's length: `~800 chars`. */
export const wikiPlanSectionChars = (length: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.planSectionChars', { count: wikiCount(length, lang) });

/** A category's line beside its title: `3 documents`. */
export const wikiPlanCategoryLine = (category: Pick<WikiPlanShownCategory, 'docs'>, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.documentCount', { count: category.docs.length, formatted: wikiCount(category.docs.length, lang) });
/** A document's line: `5 sections · 1,200–2,000 chars`. */
export const wikiPlanDocLine = (doc: Pick<WikiPlanShownDoc, 'sections' | 'length'>, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  `${t('wiki.sectionCount', { count: doc.sections.length, formatted: wikiCount(doc.sections.length, lang) })} · ${wikiPlanChars(doc.length, t, lang)}`;
export const wikiPlanNotFoundCount = (count: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.planNotFoundCount', { count: wikiCount(count, lang) });
export const wikiPlanChangeCount = (count: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.planChangeCount', { count, formatted: wikiCount(count, lang) });

/** The references not found in one document. */
export function wikiPlanDocMissing(shown: WikiPlanShown, doc: Pick<WikiPlanShownDoc, 'index'>): WikiPlanRepoCheck['missing'] {
  // From the path's start: `.sources.docs[1]` further along is a section's source, not the second document.
  const at = new RegExp(`^(?:plan\\.)?docs\\[${doc.index}\\](?:\\.|$)`, 'u');
  return (shown.repoCheck?.missing ?? []).filter((miss) => !!miss.at && at.test(miss.at));
}

export const WIKI_PLAN_QUESTION = enT('wiki.docQuestion');
export const WIKI_PLAN_WRITTEN_FOR = enT('wiki.docWrittenFor');
export const WIKI_PLAN_COVERS = enT('wiki.docCovers');
export const WIKI_PLAN_NOT_COVERED = enT('wiki.docNotCovered');
export const WIKI_PLAN_LENGTH = enT('wiki.planLength');
export const WIKI_PLAN_PROTECTED = enT('wiki.planProtected');
export const WIKI_PLAN_DRAWS_ON = enT('wiki.planDrawsOn');
export const WIKI_PLAN_SECTIONS = enT('wiki.planSections');
export const WIKI_PLAN_PROTECTED_NOTE = enT('wiki.planProtectedNote');
export const WIKI_PLAN_NOT_PROTECTED_NOTE = enT('wiki.planNotProtectedNote');
export const wikiPlanSectionsHint = (count: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.planSectionsHint', { count: wikiCount(count, lang) });

/** What a document's sections draw on, together (mock 21 ④): `3 design docs · 4 code paths · topics sessions, agent-tooling · 4 projects`. */
export function wikiPlanDrawsOn(doc: Pick<WikiPlanShownDoc, 'sections'>, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string {
  const docs = new Set<string>();
  const code = new Set<string>();
  const contracts = new Set<string>();
  const topics = new Set<string>();
  const projects = new Set<string>();
  let sessions = false;
  for (const section of doc.sections) {
    section.sources.docs.forEach((source) => docs.add(source.path));
    section.sources.code.forEach((source) => code.add(source.path));
    section.sources.contracts.forEach((source) => contracts.add(source.path));
    if (section.sources.sessions) {
      sessions = true;
      section.sources.sessions.topics.forEach((topic) => topics.add(topic));
      section.sources.sessions.projects.forEach((project) => projects.add(project.id ?? project.title));
    }
  }
  const parts: string[] = [];
  if (docs.size > 0) parts.push(t('wiki.planDesignDocCount', { count: docs.size, formatted: wikiCount(docs.size, lang) }));
  if (code.size > 0) parts.push(t('wiki.planCodePathCount', { count: code.size, formatted: wikiCount(code.size, lang) }));
  if (contracts.size > 0) parts.push(t('wiki.planContractCount', { count: contracts.size, formatted: wikiCount(contracts.size, lang) }));
  if (topics.size > 0) parts.push(t('wiki.planTopicsList', { topics: [...topics].join(', ') }));
  else if (sessions) parts.push(t('wiki.planSessionsWord'));
  if (projects.size > 0) parts.push(t('wiki.planProjectCount', { count: projects.size, formatted: wikiCount(projects.size, lang) }));
  return parts.length > 0 ? parts.join(' · ') : t('wiki.planNothingYet');
}

/** A section's sources in one line (mock 21 ④'s last column): `3 doc sections · 3 code files`, or `sessions`. */
export function wikiPlanSourcesSummary(section: Pick<WikiPlanShownSection, 'kind' | 'sources'>, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string {
  const parts: string[] = [];
  if (section.sources.docs.length > 0) parts.push(t('wiki.planDocSectionCount', { count: section.sources.docs.length, formatted: wikiCount(section.sources.docs.length, lang) }));
  if (section.sources.code.length > 0) parts.push(t('wiki.planCodeFileCount', { count: section.sources.code.length, formatted: wikiCount(section.sources.code.length, lang) }));
  if (section.sources.contracts.length > 0) parts.push(t('wiki.planContractCount', { count: section.sources.contracts.length, formatted: wikiCount(section.sources.contracts.length, lang) }));
  if (section.sources.sessions) parts.push(t('wiki.planSessionsWord'));
  if (parts.length > 0) return parts.join(' · ');
  return section.kind === 'overview' ? t('wiki.planOverviewSumsUp') : t('wiki.planNoSourcesYet');
}

/** A section's second line on a phone (mock 22 ③): `Flow · ~800 chars · 3 doc sections · 3 code files`. */
export const wikiPlanSectionLine = (section: WikiPlanShownSection, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  [wikiSectionKindLabel(section.kind, t), wikiPlanSectionChars(section.length, t, lang), wikiPlanSourcesSummary(section, t, lang)].join(' · ');


/** A section's sources, opened (mock 21 ④, 22 ④⑤). */
export const WIKI_PLAN_SOURCE_DOCS = enT('wiki.planSourceDocs');
export const WIKI_PLAN_SOURCE_CODE = enT('wiki.planSourceCode');
export const WIKI_PLAN_SOURCE_CONTRACTS = enT('wiki.planSourceContracts');
export const WIKI_PLAN_SOURCE_SESSIONS = enT('wiki.planSourceSessions');
export const WIKI_PLAN_SOURCE_SESSIONS_SHORT = enT('wiki.planSourceSessionsShort');
export const WIKI_PLAN_SESSION_PROJECTS = enT('wiki.planSessionProjects');
export const WIKI_PLAN_SESSION_TIME = enT('wiki.planSessionTime');
export const WIKI_PLAN_SESSION_KEYWORDS = enT('wiki.planSessionKeywords');
export const WIKI_PLAN_SESSION_ANCHORS = enT('wiki.planSessionAnchors');
export const WIKI_PLAN_SESSION_KINDS = enT('wiki.planSessionKinds');
export const WIKI_PLAN_SESSION_TOPICS = enT('wiki.planSessionTopics');
export const WIKI_PLAN_SESSION_EVIDENCE = enT('wiki.planSessionEvidence');
export const WIKI_PLAN_FOUND = enT('wiki.planFound');
export const WIKI_PLAN_NOT_FOUND = enT('wiki.planNotFound');

/** A session condition's window: `2026-08-19 → now`. */
export function wikiPlanTime(since: string | null, until: string | null, t: WikiT = activeT()): string {
  if (!since && !until) return t('wiki.planTimeAny');
  return `${since ?? t('wiki.planTimeStart')} → ${until ?? t('wiki.planTimeNow')}`;
}

/** A section page's line under its title (mock 22 ④): `Flow · ~800 chars · references checked at 99cd3c4`. */
export function wikiPlanSectionMeta(shown: WikiPlanShown, section: WikiPlanShownSection, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string {
  const parts = [wikiSectionKindLabel(section.kind, t), wikiPlanSectionChars(section.length, t, lang)];
  if (section.sources.sessions && section.sources.docs.length + section.sources.code.length + section.sources.contracts.length === 0) {
    parts.push(t('wiki.planSessionsWord'));
  } else if (shown.repoCheck) {
    parts.push(t('wiki.planRefsCheckedAt', { sha: shortSha(shown.repoCheck.sha) }));
  }
  return parts.join(' · ');
}

/**
 * Whether a section's repository source was found: the check says what it missed, at a path
 * (`docs[3].sections[2].code[0]`). Null for a version no check reached, which the page marks neither way.
 */
export function wikiPlanSourceFound(
  shown: WikiPlanShown,
  doc: Pick<WikiPlanShownDoc, 'index'>,
  section: number,
  kind: 'docs' | 'code' | 'contracts',
  at: number,
): boolean | null {
  const tail = `docs[${doc.index}].sections[${section}].sources.${kind}[${at}]`;
  const plain = `docs[${doc.index}].sections[${section}].${kind}[${at}]`;
  const missed = (shown.repoCheck?.missing ?? []).some((miss) => !!miss.at && (miss.at.includes(tail) || miss.at.includes(plain)));
  if (missed) return false;
  return shown.repoCheck ? true : null;
}

// ── The changes proposed (mock 21 ②⑩, 22 ⑥⑦) ─────────────────────────────────────────────────────

export const WIKI_PLAN_CHANGES = enT('wiki.planChanges');
export const wikiPlanChangesHint = (count: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.planChangesHint', { count: wikiCount(count, lang) });
export const WIKI_PLAN_PROPOSED_BY = enT('wiki.planProposedBy');
export const WIKI_PLAN_WHY = enT('wiki.planWhy');
export const WIKI_PLAN_CHANGE = enT('wiki.planChange');
export const WIKI_PLAN_SOURCES = enT('wiki.planSources');
export const WIKI_PLAN_FROM = enT('wiki.planFrom');
export const WIKI_PLAN_CHECK = enT('wiki.planCheck');
export const wikiPlanAndMore = (count: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.planAndMore', { count: wikiCount(count, lang) });

export type WikiPlanChangeOp = 'addSection' | 'removeSection' | 'addDocument' | 'changeDocument';
export const WIKI_PLAN_OP_LABELS: Record<WikiPlanChangeOp, string> = {
  addSection: enT('wiki.planOpAddSection'),
  removeSection: enT('wiki.planOpRemoveSection'),
  addDocument: enT('wiki.planOpAddDocument'),
  changeDocument: enT('wiki.planOpChangeDocument'),
};

export function wikiPlanOpLabel(op: WikiPlanChangeOp, t: WikiT = activeT()): string {
  switch (op) {
    case 'addSection': return t('wiki.planOpAddSection');
    case 'removeSection': return t('wiki.planOpRemoveSection');
    case 'addDocument': return t('wiki.planOpAddDocument');
    case 'changeDocument': return t('wiki.planOpChangeDocument');
  }
}

export interface WikiPlanChangeRow {
  mark: 'same' | 'add' | 'remove';
  n: string;
  title: string;
  note: string;
}

export interface WikiPlanChange {
  op: WikiPlanChangeOp;
  target: string;
  title: string;
  rows: WikiPlanChangeRow[];
  renumber: string | null;
  added: WikiPlanSectionInput[];
}

const sectionMatch = (a: { key?: string | null; title: string }, b: { key?: string | null; title: string }): boolean =>
  a.key && b.key ? a.key === b.key : a.title === b.title;

export function wikiPlanChange(
  proposal: Pick<WikiPlanProposal, 'change'>,
  base: WikiPlanShown | null,
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): WikiPlanChange {
  const doc = proposal.change.doc;
  const before = base?.docs.find((row) => row.slug === doc.slug) ?? null;
  const sections = doc.sections ?? [];
  const note = (section: WikiPlanSectionInput): string => `${wikiSectionKindLabel(section.kind, t)} · ${wikiPlanSectionChars(section.length, t, lang)}`;
  if (!before) {
    return {
      op: 'addDocument',
      target: doc.title,
      title: t('wiki.planChangeAddDoc', { title: doc.title }),
      rows: sections.map((section, i) => ({ mark: 'add', n: `+${i + 1}`, title: section.title, note: note(section) })),
      renumber: null,
      added: sections,
    };
  }
  const target = `${before.number} ${before.title}`;
  const added = sections.map((section, i) => ({ section, i })).filter(({ section }) => !before.sections.some((old) => sectionMatch(section, old)));
  const removed = before.sections.map((section, i) => ({ section, i })).filter(({ section }) => !sections.some((now) => sectionMatch(now, section)));
  const count = before.sections.length;
  const fmtRenumber = (from: number, end: number, delta: number): string | null => {
    if (from > end) return null;
    if (from === end) return t('wiki.planRenumberSingle', { from: String(from), to: String(from + delta) });
    return t('wiki.planRenumberRange', {
      fromStart: String(from),
      fromEnd: String(end),
      toStart: String(from + delta),
      toEnd: String(end + delta),
    });
  };
  if (added.length > 0 && removed.length === 0) {
    const first = added[0];
    const rows: WikiPlanChangeRow[] = [];
    if (first.i > 0) {
      const prev = sections[first.i - 1];
      rows.push({ mark: 'same', n: String(first.i), title: prev.title, note: wikiSectionKindLabel(prev.kind, t) });
    }
    for (const { section, i } of added) rows.push({ mark: 'add', n: `+${i + 1}`, title: section.title, note: note(section) });
    const from = first.i + 1;
    return {
      op: 'addSection',
      target,
      title: added.length === 1
        ? t('wiki.planChangeAddSection', { number: String(from), title: first.section.title })
        : t('wiki.planChangeAddSections', { count: String(added.length) }),
      rows,
      renumber: fmtRenumber(from, count, added.length),
      added: added.map(({ section }) => section),
    };
  }
  if (removed.length > 0 && added.length === 0) {
    const first = removed[0];
    const rows = removed.map(({ section, i }) => ({ mark: 'remove' as const, n: `−${i + 1}`, title: section.title, note: wikiSectionKindLabel(section.kind, t) }));
    const from = first.i + 2;
    return {
      op: 'removeSection',
      target,
      title: removed.length === 1
        ? t('wiki.planChangeRemoveSection', { number: String(first.i + 1), title: first.section.title })
        : t('wiki.planChangeRemoveSections', { count: String(removed.length) }),
      rows,
      renumber: fmtRenumber(from, count, -removed.length),
      added: [],
    };
  }
  return {
    op: 'changeDocument',
    target,
    title: t('wiki.planChangeDoc', { title: before.title }),
    rows: [
      ...added.map(({ section, i }) => ({ mark: 'add' as const, n: `+${i + 1}`, title: section.title, note: note(section) })),
      ...removed.map(({ section, i }) => ({ mark: 'remove' as const, n: `−${i + 1}`, title: section.title, note: wikiSectionKindLabel(section.kind, t) })),
    ],
    renumber: null,
    added: added.map(({ section }) => section),
  };
}

export function wikiPlanSourceLines(
  sources: WikiPlanSectionInput['sources'],
  projectTitle: (id: string) => string | null = () => null,
  t: WikiT = activeT(),
): string[] {
  const lines: string[] = [];
  for (const source of sources.docs ?? []) {
    lines.push(t('wiki.planSourceLineDoc', { path: `${source.path}${source.section ? ` § ${source.section}` : ''}` }));
  }
  for (const source of sources.code ?? []) {
    lines.push(t('wiki.planSourceLineCode', { path: `${source.path}${source.symbols?.length ? ` · ${source.symbols.join(' · ')}` : ''}` }));
  }
  for (const source of sources.contracts ?? []) lines.push(t('wiki.planSourceLineContract', { path: source.path }));
  const sessions = sources.sessions;
  if (sessions) {
    const projects = (sessions.projects ?? []).map((id) => `「${projectTitle(id) ?? id}」`);
    const words = [...(sessions.keywords ?? [])];
    lines.push(
      `${t('wiki.planSourceLineSessions')}${projects.length > 0 ? t('wiki.planSourceLineSessionsIn', { projects: projects.join(', ') }) : ''}${
        sessions.since ? t('wiki.planSourceLineSessionsSince', { since: sessions.since }) : ''
      }${words.length > 0 ? ` · ${words.join(' · ')}` : ''}`,
    );
  }
  return lines;
}

/** The facts a change came from, the first few shown and the rest counted (mock 21 ②'s From). */
export const WIKI_PLAN_FACTS_SHOWN = 2;

/**
 * What pressing Accept will do, under the buttons (mock 21 ⑩): with no other draft waiting it accepts and
 * confirms in one press — two requests, the second only if the first passed the gate — and with a draft
 * waiting it adds the change to a new draft, which waits to be confirmed in turn.
 */
export function wikiPlanAcceptNote(
  state: Pick<WikiPlanState, 'confirmed' | 'draft'>,
  op: WikiPlanChangeOp,
  t: WikiT = activeT(),
): string {
  const next = wikiPlanNextVersion(state);
  if (state.draft) {
    return t('wiki.planAcceptNoteDraft', { draft: String(state.draft.version), next: String(next) });
  }
  return op === 'addDocument' || op === 'changeDocument'
    ? t('wiki.planAcceptNoteConfirmDoc', { next: String(next) })
    : t('wiki.planAcceptNoteConfirmSection', { next: String(next) });
}

/** Whether Accept confirms too: only with no other unconfirmed draft (task 34WtVpkHCMNuDolv4K73K). */
export const wikiPlanAcceptConfirms = (state: Pick<WikiPlanState, 'draft'>): boolean => state.draft === null;

/** What the page says once a press has landed (mock 21 ⑩). */
export const wikiPlanConfirmed = (version: number, t: WikiT = activeT()): string =>
  t('wiki.planConfirmed', { version: String(version) });
export const wikiPlanChangeAdded = (version: number, t: WikiT = activeT()): string =>
  t('wiki.planChangeAdded', { version: String(version) });
export const WIKI_PLAN_CHANGE_REJECTED = enT('wiki.planChangeRejected');
export const wikiPlanDraftSaved = (version: number, t: WikiT = activeT()): string =>
  t('wiki.planDraftSaved', { version: String(version) });
export const WIKI_PLAN_REDRAFT_ASKED = enT('wiki.planRedraftAsked');
export const WIKI_PLAN_REDRAFT_ALREADY = enT('wiki.planRedraftAlready');
/** The gate refused an accepted change on the plan it now meets (the plan moved since it was proposed). */
export const WIKI_PLAN_ACCEPT_REFUSED = enT('wiki.planAcceptRefused');

// ── Update documents (contract `plan.jobs.rebuild`, owner's call 2026-10-17) ────────────────────

/** The version in force's action: its documents asked for again — what never got written, and what went out of date. */
export const WIKI_PLAN_UPDATE_DOCS = enT('wiki.planUpdateDocs');
export const wikiPlanUpdateAsked = (version: number, t: WikiT = activeT()): string =>
  t('wiki.planUpdateAsked', { version: String(version) });
export const WIKI_PLAN_UPDATE_ALREADY = enT('wiki.planUpdateAlready');
export const WIKI_PLAN_UPDATE_FAILED = enT('wiki.planUpdateFailed');

export function wikiPlanUpdateDocs(
  state: Pick<WikiPlanState, 'job' | 'confirmed'>,
  context: { inForce: boolean; serverExecutes: boolean },
): 'ready' | 'busy' | null {
  if (!context.inForce || !context.serverExecutes || !state.confirmed) return null;
  return wikiPlanBuildJob(state) ? 'busy' : 'ready';
}

// ── Redraft… (mock 21 ⑧, 22 ⑧) ──────────────────────────────────────────────────────────────────

export const WIKI_PLAN_REDRAFT_TITLE = enT('wiki.planRedraftTitle');
export const WIKI_PLAN_REDRAFT_GO = enT('wiki.planRedraftGo');
export const WIKI_PLAN_REDRAFT_PLACEHOLDER = enT('wiki.planRedraftPlaceholder');

/** Whether the words can be sent: a redraft reads the version stored, so it needs them; with none stored, it may go empty. */
export const wikiPlanRedraftReady = (state: Pick<WikiPlanState, 'confirmed' | 'draft'>, words: string): boolean =>
  wikiPlanNewest(state) === null || words.trim() !== '';

/** What the box opens holding: the words of the run that failed, to send again or change. */
export const wikiPlanRedraftWords = (state: Pick<WikiPlanState, 'confirmed' | 'draft' | 'job'>): string =>
  wikiPlanFailedJob(state)?.instructions ?? '';

/** The dialog's sentence: what drafts it again, and from which version. */
export function wikiPlanRedraftNote(from: { version: number; inForce: boolean } | null, t: WikiT = activeT()): string {
  if (!from) return t('wiki.planRedraftNote');
  return from.inForce
    ? t('wiki.planRedraftNoteInForce', { version: String(from.version) })
    : t('wiki.planRedraftNoteDraft', { version: String(from.version) });
}

export const WIKI_PLAN_START_OVER = enT('wiki.planStartOver');
export const WIKI_PLAN_START_OVER_TITLE = enT('wiki.planStartOverTitle');
export const WIKI_PLAN_START_OVER_GO = enT('wiki.planStartOverGo');
export const wikiPlanStartOverText = (version: number, t: WikiT = activeT()): string =>
  t('wiki.planStartOverText', { version: String(version) });

export function wikiPlanStartOver(state: Pick<WikiPlanState, 'confirmed' | 'draft' | 'job'>): number | null {
  return wikiPlanOpenJob(state) ? null : (wikiPlanNewest(state)?.version ?? null);
}

/** `Protected, kept as they are: 3.1 · 4.2 · 7.1`. */
export const wikiPlanProtectedKept = (numbers: readonly string[], t: WikiT = activeT()): string =>
  t('wiki.planProtectedKept', { numbers: numbers.join(' · ') });

// ── Edit (mock 21 ⑦, 22 ⑨) ───────────────────────────────────────────────────────────────────────

export const wikiPlanEditTitle = (number: string, t: WikiT = activeT()): string => t('wiki.planEditTitle', { number });
/** The drawer's first line: `Plan v2 · Draft · 3 会话`. */
export const wikiPlanEditHead = (
  shown: Pick<WikiPlanShown, 'version' | 'status'>,
  category: string,
  t: WikiT = activeT(),
): string =>
  t('wiki.planEditHead', { version: String(shown.version), status: wikiPlanStatusLabel(shown.status, t), category });
export const WIKI_PLAN_EDIT_TITLE_FIELD = enT('wiki.planEditTitleField');
export const WIKI_PLAN_EDIT_KIND = enT('wiki.planEditKind');
export const WIKI_PLAN_PROTECTED_SWITCH = enT('wiki.planProtectedSwitch');
export const WIKI_PLAN_DRAG = enT('wiki.planDrag');
export const WIKI_PLAN_ADD_SECTION = enT('wiki.planAddSection');
export const WIKI_PLAN_SAVE_DRAFT = enT('wiki.planSaveDraft');
export const WIKI_PLAN_ONE_PER_LINE = enT('wiki.planOnePerLine');
export const wikiPlanSaveNote = (next: number, t: WikiT = activeT()): string =>
  t('wiki.planSaveNote', { next: String(next) });
export const wikiPlanEditSection = (n: number, t: WikiT = activeT()): string =>
  t('wiki.planEditSection', { n: String(n) });

/** A section of the read, in the draft's shape: no id or position, projects by id. */
export function wikiPlanSectionInput(section: WikiPlanSection): WikiPlanSectionInput {
  const sessions = section.sources.sessions;
  const input: WikiPlanSectionInput = {
    key: section.key,
    title: section.title,
    kind: section.kind,
    covers: section.covers,
    length: section.length,
    sources: {
      docs: section.sources.docs.map((source) => ({ path: source.path, section: source.section })),
      code: section.sources.code.map((source) => ({ path: source.path, symbols: [...source.symbols] })),
      contracts: section.sources.contracts.map((source) => ({ path: source.path })),
      sessions: sessions
        ? {
            projects: sessions.projects.map((project) => project.id),
            since: sessions.since,
            until: sessions.until,
            keywords: [...sessions.keywords],
            anchorPaths: [...sessions.anchorPaths],
            entryKinds: [...sessions.entryKinds],
            topics: [...sessions.topics],
            evidence: sessions.evidence,
          }
        : null,
    },
  };
  if (Object.keys(section.extra ?? {}).length > 0) input.extra = section.extra;
  return input;
}

/** A document of the read, in the draft's shape (task 34WtVp5EjFkVmTvvJPWX5's delivery: edits carry the draft's). */
export function wikiPlanDocInput(doc: WikiPlanDoc): WikiPlanDocInput {
  const input: WikiPlanDocInput = {
    category: doc.category,
    slug: doc.slug,
    title: doc.title,
    question: doc.question,
    audience: [...doc.audience],
    scopeIn: [...doc.scopeIn],
    scopeOut: doc.scopeOut.map((out) => ({ text: out.text, docs: [...out.docs] })),
    length: { min: doc.length.min, max: doc.length.max },
    protected: doc.protected,
    sections: doc.sections.map(wikiPlanSectionInput),
  };
  if (Object.keys(doc.extra ?? {}).length > 0) input.extra = doc.extra;
  return input;
}

/** What the Edit drawer holds of a document. */
export interface WikiPlanDocForm {
  title: string;
  question: string;
  audience: string[];
  scopeIn: string[];
  length: { min: number; max: number };
  protected: boolean;
  /** In their new order. A row with a key is a section the document had; one without, a section added. */
  sections: Array<{ key: string | null; title: string; kind: WikiPlanSectionKind }>;
}

export function wikiPlanDocForm(doc: WikiPlanDoc): WikiPlanDocForm {
  return {
    title: doc.title,
    question: doc.question,
    audience: [...doc.audience],
    scopeIn: [...doc.scopeIn],
    length: { ...doc.length },
    protected: doc.protected,
    sections: doc.sections.map((section) => ({ key: section.key, title: section.title, kind: section.kind })),
  };
}

/** The length a section added in the drawer is written to until the owner says otherwise. */
export const WIKI_PLAN_NEW_SECTION_LENGTH = 500;

/**
 * The document the drawer sends: the form's fields over the document as it was — every section it kept
 * with its covers, length and sources as they were, and every section added covering what its title
 * says, with no sources yet, which the next maintenance run looks for.
 */
export function wikiPlanDocEdit(doc: WikiPlanDoc, form: WikiPlanDocForm): WikiPlanDocInput {
  const base = wikiPlanDocInput(doc);
  const byKey = new Map(base.sections.map((section) => [section.key, section]));
  const lines = (items: readonly string[]): string[] => items.map((item) => item.trim()).filter((item) => item !== '');
  return {
    ...base,
    title: form.title.trim(),
    question: form.question.trim(),
    audience: lines(form.audience),
    scopeIn: lines(form.scopeIn),
    length: { min: form.length.min, max: form.length.max },
    protected: form.protected,
    sections: form.sections.map((row) => {
      const kept = row.key ? byKey.get(row.key) : undefined;
      if (kept) return { ...kept, title: row.title.trim(), kind: row.kind };
      return { title: row.title.trim(), kind: row.kind, covers: row.title.trim(), length: WIKI_PLAN_NEW_SECTION_LENGTH, sources: {} };
    }),
  };
}

/** The request an edit is sent as (`POST …/plan/edits`): one document, over the newest version. */
export function wikiPlanEditBody(version: number, doc: WikiPlanDocInput, slug: string): { baseVersion: number; docSlug: string; doc: WikiPlanDocInput } {
  return { baseVersion: version, docSlug: slug, doc };
}

/** One section, as the phone's section page edits it (`{ baseVersion, docSlug, sectionKey, section }`). */
export function wikiPlanSectionEditBody(
  version: number,
  slug: string,
  section: WikiPlanSection,
  form: { title: string; kind: WikiPlanSectionKind; covers: string; length: number },
): { baseVersion: number; docSlug: string; sectionKey: string; section: WikiPlanSectionInput } {
  return {
    baseVersion: version,
    docSlug: slug,
    sectionKey: section.key,
    section: { ...wikiPlanSectionInput(section), title: form.title.trim(), kind: form.kind, covers: form.covers.trim(), length: form.length },
  };
}

/** A category a change would open, in the draft's shape. */
export type { WikiPlanCategoryInput };

// ── Compare with the version in force ───────────────────────────────────────────────────────────

export type WikiPlanDiff = 'new' | 'changed' | 'same';
export const WIKI_PLAN_DIFF_LABELS: Record<Exclude<WikiPlanDiff, 'same'>, string> = {
  new: enT('wiki.planDiffNew'),
  changed: enT('wiki.planDiffChanged'),
};

export function wikiPlanDiffLabel(diff: Exclude<WikiPlanDiff, 'same'>, t: WikiT = activeT()): string {
  return diff === 'new' ? t('wiki.planDiffNew') : t('wiki.planDiffChanged');
}

/** Each document of the shown plan against the version in force: new to it, changed, or the same. */
export function wikiPlanDiff(
  shown: WikiPlanShown,
  base: WikiPlanShown,
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): { docs: Map<string, WikiPlanDiff>; removed: WikiPlanShownDoc[]; line: string } {
  const before = new Map(base.docs.map((doc) => [doc.slug, doc]));
  const docs = new Map<string, WikiPlanDiff>();
  for (const doc of shown.docs) {
    const old = before.get(doc.slug);
    docs.set(doc.slug, !old ? 'new' : sameDoc(old, doc) && old.category === doc.category ? 'same' : 'changed');
  }
  const removed = base.docs.filter((doc) => !shown.docs.some((row) => row.slug === doc.slug));
  const added = [...docs.values()].filter((d) => d === 'new').length;
  const changed = [...docs.values()].filter((d) => d === 'changed').length;
  return {
    docs,
    removed,
    line: t('wiki.planDiffSummary', {
      version: String(base.version),
      added: wikiCount(added, lang),
      changed: wikiCount(changed, lang),
      removed: wikiCount(removed.length, lang),
    }),
  };
}

// ── The plan on the home page (mocks 25 ③, 26 ③) ────────────────────────────────────────────────

/** What the home says of the plan, in the order the looks win: what waits on the owner first. */
export type WikiPlanLook = 'held' | 'draftFailed' | 'draftReady' | 'changes' | 'drafting' | 'queued' | 'writing' | 'noPlan';
export const WIKI_PLAN_LOOKS: readonly WikiPlanLook[] = ['held', 'draftFailed', 'draftReady', 'changes', 'drafting', 'queued', 'writing', 'noPlan'];

/**
 * The plan's look on the home (owner's call 2026-09-29: the card tops the desktop's right rail, the
 * phone's second banner): amber while something waits on the owner — a draft or the writing held, a
 * draft that failed, a draft to confirm, changes to review — blue while a draft is on its way or the
 * documents of the version in force are being written, an invitation while there is no plan. Null: a
 * plan in force, nothing waiting and nothing being written.
 */
export function wikiPlanLook(state: WikiPlanState, context: { runnerOnline: boolean | null }): WikiPlanLook | null {
  const open = wikiPlanOpenJob(state);
  const build = wikiPlanBuildJob(state);
  if (wikiPlanHeld(open ?? build, context.runnerOnline)) return 'held';
  if (wikiPlanFailedJob(state)) return 'draftFailed';
  if (state.draft) return 'draftReady';
  if (state.proposals.length > 0) return 'changes';
  if (open?.state === 'running') return 'drafting';
  if (open?.state === 'queued') return 'queued';
  if (build && state.confirmed) return 'writing';
  if (!state.confirmed && !open) return 'noPlan';
  return null;
}

/** How many things of the plan wait on the owner: the directory's amber count beside Plan. */
export function wikiPlanPending(state: WikiPlanState, runnerOnline: boolean | null): number {
  const held = wikiPlanHeld(wikiPlanOpenJob(state) ?? wikiPlanBuildJob(state), runnerOnline) ? 1 : 0;
  return held + (wikiPlanFailedJob(state) ? 1 : 0) + (state.draft ? 1 : 0) + state.proposals.length;
}

/** A phone's banner (mock 26 ③): one line in the look's colour, pressed into the plan — or into Maintenance, held. */
export interface WikiPlanBanner {
  text: string;
  tone: 'amber' | 'blue';
  to: 'plan' | 'settings';
}

/** The documents of the version in force, written of how many: the build's count, else the directory's. */
const writingCounts = (state: WikiPlanState, docs: { written: number; total: number } | null): { done: number; total: number } =>
  wikiPlanBuildCounts(wikiPlanBuildJob(state), docs) ?? { done: 0, total: 0 };

export function wikiPlanBanner(
  look: WikiPlanLook,
  state: WikiPlanState,
  context: { now: number; docs: { written: number; total: number } | null; runnerOnline: boolean | null },
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): WikiPlanBanner {
  const job = wikiPlanOpenJob(state);
  switch (look) {
    case 'held': {
      const held = wikiPlanHeld(job ?? wikiPlanBuildJob(state), context.runnerOnline);
      if (job) {
        return held === 'runner_offline'
          ? { text: t('wiki.planBannerHeldDraftOffline'), tone: 'amber', to: 'plan' }
          : { text: t('wiki.planBannerHeldDraftSetup'), tone: 'amber', to: 'settings' };
      }
      return held === 'runner_offline'
        ? { text: t('wiki.planBannerHeldWriteOffline'), tone: 'amber', to: 'plan' }
        : { text: t('wiki.planBannerHeldWriteSetup'), tone: 'amber', to: 'settings' };
    }
    case 'draftFailed':
      return { text: t('wiki.planBannerDraftFailed'), tone: 'amber', to: 'plan' };
    case 'draftReady':
      return { text: t('wiki.planBannerDraftReady'), tone: 'amber', to: 'plan' };
    case 'changes':
      return { text: t('wiki.planBannerChanges', { count: state.proposals.length, formatted: wikiCount(state.proposals.length, lang) }), tone: 'amber', to: 'plan' };
    case 'drafting':
      return {
        text: job?.startedAt ? t('wiki.planBannerDraftingStarted', { ago: wikiAgo(job.startedAt, context.now, t) }) : t('wiki.planBannerDrafting'),
        tone: 'blue',
        to: 'plan',
      };
    case 'queued':
      return { text: t('wiki.planBannerQueued'), tone: 'blue', to: 'plan' };
    case 'writing': {
      const counts = writingCounts(state, context.docs);
      return { text: t('wiki.planBannerWriting', { done: wikiCount(counts.done, lang), total: wikiCount(counts.total, lang) }), tone: 'blue', to: 'plan' };
    }
    case 'noPlan':
    default:
      return { text: t('wiki.planBannerNoPlan'), tone: 'blue', to: 'plan' };
  }
}

export function wikiPlanWaitingBanners(
  state: WikiPlanState,
  context: { now: number; docs: { written: number; total: number } | null; runnerOnline: boolean | null },
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): Array<WikiPlanBanner & { look: WikiPlanLook; count: number }> {
  const held = wikiPlanHeld(wikiPlanOpenJob(state) ?? wikiPlanBuildJob(state), context.runnerOnline) ? 1 : 0;
  const waiting: Array<[WikiPlanLook, number]> = [
    ['held', held],
    ['draftFailed', wikiPlanFailedJob(state) ? 1 : 0],
    ['draftReady', state.draft ? 1 : 0],
    ['changes', state.proposals.length],
  ];
  return waiting
    .filter(([, count]) => count > 0)
    .map(([look, count]) => ({ ...wikiPlanBanner(look, state, context, t, lang), look, count }));
}

export interface WikiPlanCard {
  dot: 'amber' | 'blue' | 'grey' | null;
  count: number | null;
  sub: string | null;
  text: string | null;
  primary: { label: string; to: 'draft' | 'plan' | 'settings' };
  secondary: { label: string; to: 'plan' } | null;
  note: string | null;
}

export function wikiPlanCard(
  look: WikiPlanLook,
  state: WikiPlanState,
  context: {
    now: number;
    docs: { written: number; total: number } | null;
    runnerOnline: boolean | null;
  },
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
  decidedBy: DecidedBy = DECIDED_BY_READER,
): WikiPlanCard {
  const open = wikiPlanOpenJob(state);
  const inForce = state.confirmed ? state.confirmed.version : null;
  const topicArticles = state.confirmed ? '' : t('wiki.planCardTopicArticles');
  const planButton = { label: t('wiki.planOpen'), to: 'plan' as const };
  switch (look) {
    case 'held': {
      const job = open ?? wikiPlanBuildJob(state);
      const held = wikiPlanHeld(job, context.runnerOnline) ?? 'no_maintenance_workspace';
      const rawText = job ? wikiPlanHeldText(job, held, t) : wikiPlanHeldText({ kind: 'draft' }, held, t);
      const text = /^[A-Z]/u.test(rawText) ? `${rawText.charAt(0).toLowerCase()}${rawText.slice(1)}` : rawText;
      return {
        dot: 'amber',
        count: 1,
        sub: null,
        text: open ? t('wiki.planCardDraftHeld', { text }) : t('wiki.planCardWritingHeld', { text }),
        primary: { label: held === 'runner_offline' ? t('wiki.planOpen') : t('wiki.planSetUp'), to: held === 'runner_offline' ? 'plan' : 'settings' },
        secondary: held === 'runner_offline' ? null : { label: t('wiki.planOpen'), to: 'plan' },
        note: null,
      };
    }
    case 'draftFailed': {
      const job = wikiPlanFailedJob(state)!;
      const head = state.confirmed || state.draft ? t('wiki.planRedraftFailed') : t('wiki.planJobFailed');
      return {
        dot: 'amber',
        count: 1,
        sub: null,
        text: `${head}. ${wikiPlanFailedText(job, state, t)}`,
        primary: planButton,
        secondary: null,
        note: inForce !== null ? t('wiki.planCardRedraftOf', { version: String(inForce) }) : null,
      };
    }
    case 'draftReady': {
      const draft = state.draft!;
      const toLook = wikiPlanToLook(draft);
      return {
        dot: 'amber',
        count: 1,
        sub: null,
        text: toLook === 0
          ? t('wiki.planCardDraftPassed', { version: String(draft.version) })
          : t('wiki.planCardDraftToLook', { version: String(draft.version), toLook: wikiCount(toLook, lang) }),
        primary: planButton,
        secondary: null,
        note: `${t('wiki.categoryCount', { count: draft.categories.length, formatted: wikiCount(draft.categories.length, lang) })} · ${t('wiki.documentCount', { count: draft.docs.length, formatted: wikiCount(draft.docs.length, lang) })}`,
      };
    }
    case 'changes': {
      const changes = t('wiki.planChangeCount', { count: state.proposals.length, formatted: wikiCount(state.proposals.length, lang) });
      return {
        dot: 'amber',
        count: state.proposals.length,
        sub: inForce !== null
          ? t('wiki.planCardChangesSubInForce', { changes, version: String(inForce) })
          : t('wiki.planCardChangesSub', { changes }),
        text: null,
        primary: planButton,
        secondary: null,
        note: context.docs
          ? t('wiki.planCardWrittenOfDocs', {
              written: wikiCount(context.docs.written, lang),
              docs: t('wiki.documentCount', { count: context.docs.total, formatted: wikiCount(context.docs.total, lang) }),
            })
          : null,
      };
    }
    case 'drafting': {
      const drafter = t('wiki.planDrafterServer');
      const attempt = String(open?.attempt ?? 1);
      const max = String(open?.attemptsMax ?? WIKI_PLAN_JOB_RULES.attemptsMax);
      return {
        dot: 'blue',
        count: null,
        sub: null,
        text: open?.startedAt
          ? t('wiki.planCardDraftingStarted', { drafter, attempt, max, ago: wikiAgo(open.startedAt, context.now, t), extra: topicArticles })
          : t('wiki.planCardDrafting', { drafter, attempt, max, extra: topicArticles }),
        primary: planButton,
        secondary: null,
        note: null,
      };
    }
    case 'queued':
      return {
        dot: 'grey',
        count: null,
        sub: null,
        text: t('wiki.planCardQueued', { text: t('wiki.planQueuedText') }),
        primary: planButton,
        secondary: null,
        note: null,
      };
    case 'writing': {
      const counts = writingCounts(state, context.docs);
      const name = decidedBy(state.confirmed?.confirmedByUserId);
      const said = {
        version: String(inForce ?? ''),
        day: wikiMonthDay(state.confirmed?.confirmedAt ?? '', lang) ?? '',
        by: t('wiki.historyMaintenance'),
        done: wikiCount(counts.done, lang),
        total: wikiCount(counts.total, lang),
      };
      return {
        dot: 'blue',
        count: null,
        sub: null,
        text: name ? t('wiki.planCardWritingByMember', { name, ...said }) : t('wiki.planCardWriting', said),
        primary: planButton,
        secondary: null,
        note: null,
      };
    }
    case 'noPlan':
    default:
      return {
        dot: null,
        count: null,
        sub: null,
        text: t('wiki.planCardNoPlan'),
        primary: { label: t('wiki.planDraft'), to: 'draft' },
        secondary: null,
        note: t('wiki.planNoteServer'),
      };
  }
}

/** A change's row on the home card (mock 25 ③): its op chip, `7.4 · 自己的 Codex 池…`, and how long ago. */
export function wikiPlanCardRow(
  proposal: WikiPlanProposal,
  base: WikiPlanShown | null,
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): { op: string; text: string } {
  const change = wikiPlanChange(proposal, base, t, lang);
  const doc = base?.docs.find((row) => row.slug === proposal.change.doc.slug);
  const what = change.added[0]?.title ?? proposal.change.doc.title;
  return { op: wikiPlanOpLabel(change.op, t), text: doc ? `${doc.number} · ${what}` : what };
}

// ── The page's order ────────────────────────────────────────────────────────────────────────────

/** The plan page's blocks, top to bottom — the web phone's order, and the one iOS draws (mock 22 ②). */
export const WIKI_PLAN_PAGE_SECTIONS = ['crumb', 'title', 'meta', 'actions', 'job', 'gate', 'changes', 'documents'] as const;
/** A document's own page on a phone (mock 22 ③). */
export const WIKI_PLAN_DOC_SECTIONS = ['crumb', 'title', 'meta', 'fields', 'sections'] as const;
/** A section's own page on a phone (mock 22 ④⑤). */
export const WIKI_PLAN_SECTION_SECTIONS = ['crumb', 'title', 'meta', 'covers', 'sources'] as const;
/** A change's card, top to bottom (mock 21 ②, 22 ⑥). */
export const WIKI_PLAN_CHANGE_PARTS = ['head', 'title', 'why', 'change', 'sources', 'from', 'check', 'actions'] as const;
