/**
 * The review mode's words and readings (criterion 8): the Wiki settings page, the Auto / Unreviewed /
 * Web-derived marks an entry wears, the owner's Confirm and Reject, one run's page with its Revert,
 * and the answers a challenge card offers.
 *
 * A FILE OF ITS OWN, beside `lib/wiki.ts` rather than inside it, for the reason that file gives for
 * existing at all: every sentence here is one OrbitKit says too (`WikiModeCopy`), held to this one by
 * `WikiReviewModeCopyParityTests` and by the cases in `src/shared/src/wiki-review-mode.fixture.json`,
 * which both clients are proved against. The words are the mocks' (docs/mocks/wiki 17–20), as the
 * owner confirmed them on 2026-09-28.
 *
 * A RUN IS READ BY ITS OWN ID (`GET /api/wiki/changesets/:id`, contract `reviewModes.run`), whatever of
 * it still waits in Review: the server counts what it did and says whether Revert run… would take
 * anything back, so every run — an Automatic one nothing of which waits anywhere included — folds into
 * one row, opens and reverts. What the server does not say yet, these readings leave out rather than
 * invent: how many sessions a run read.
 */
import {
  formatUiDate,
  formatUiNumber,
  WIKI_DEFAULT_MAINTENANCE_SETTINGS,
  WIKI_LIMITS,
  WIKI_REVIEW_RULES,
  type UiLanguage,
  type WikiAnchor,
  type WikiChangesetOp,
  type WikiChangesetView,
  type WikiEntry,
  type WikiReviewMode,
  type WikiSpaceSettings,
  type WikiTrust,
} from '@orbit/shared';
import { encodeId } from './idCodec';
import { currentLanguage, currentTranslator, englishTranslator, type Translator } from './localeState';
import { WIKI_HISTORY_MAINTENANCE, shortSha } from './wiki';
import { machineName } from './machineSetup';

type WikiT = Translator['t'];
const enT: WikiT = englishTranslator.t;
const activeT = (): WikiT => currentTranslator().t;
const activeLang = (): UiLanguage => currentLanguage();

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────

/** A wiki's settings: its page in Settings' Wikis group (docs/mocks/wiki-settings-to-settings). */
export const wikiSettingsPath = (spaceSlug: string): string => `/settings/wikis/${spaceSlug}`;
export const wikiRunPath = (spaceSlug: string, changesetId: string): string =>
  `/wiki/${spaceSlug}/run/${encodeId(changesetId)}`;

// ── Wiki settings (mocks 19–20) ─────────────────────────────────────────────────────────────────

/** The gear in the Wiki's head, and the crumb over the page it opens. */
export const WIKI_SETTINGS = enT('wiki.settings');
export const WIKI_SETTINGS_TITLE = enT('wiki.settingsTitle');

export const WIKI_REVIEW_MODE = enT('wiki.reviewMode');
export const WIKI_REVIEW_MODE_HINT = enT('wiki.reviewModeHint');
export const WIKI_REVIEW_MODE_LEAD = enT('wiki.reviewModeLead');

/** The Workspaces card (mock 38, contract `space.workspaces`): who is in this wiki, which the owner can change. */
export const WIKI_WORKSPACES = enT('wiki.workspaces');
export const WIKI_WORKSPACES_LEAD = enT('wiki.workspacesLead');
export const WIKI_WORKSPACE_LEFT_OUT = enT('wiki.workspaceLeftOut');
export const WIKI_WORKSPACES_JOIN = enT('wiki.workspacesJoin');
export const WIKI_WORKSPACES_JOIN_NO_REPOSITORY = enT('wiki.workspacesJoinNoRepository');
export const WIKI_WORKSPACES_EMPTY = enT('wiki.workspacesEmpty');
export const WIKI_ADD_WORKSPACE = enT('wiki.addWorkspace');
export const WIKI_ADD_WORKSPACE_GROUP = enT('wiki.addWorkspaceGroup');

/**
 * The wiki's Trash (docs/mocks/wiki-trash, contract `space.trash`): the foot of Wiki settings, the question Move to Trash
 * asks, the ways to Trash, and Trash itself. Every client says these words; `wiki-review-mode.fixture.json` holds them.
 */
export const WIKI_DANGER_ZONE = enT('wiki.dangerZone');
export const WIKI_TRASH_TITLE = enT('wiki.trashTitle');
export const WIKI_TRASH_OPEN = enT('wiki.trashOpen');
export const WIKI_TRASH_CONFIRM = enT('wiki.trashConfirm');
export const WIKI_TRASH_NOTE = enT('wiki.trashNote');
export const WIKI_TRASH_LEAVES = enT('wiki.trashLeaves');
export const WIKI_TRASH_KEPT = enT('wiki.trashKept');
export const wikiTrashQuestion = (name: string, t: WikiT = activeT()): string => t('wiki.trashQuestion', { name });
export const wikiMovedToTrash = (name: string, t: WikiT = activeT()): string => t('wiki.movedToTrash', { name });
/** What a wiki with a repository does while it is in Trash: `bindOnFirstUse` makes a new one. */
export const wikiTrashComesBack = (repository: string, t: WikiT = activeT()): string =>
  t('wiki.trashComesBack', { repository });

const fmtNum = (count: number, lang: UiLanguage = activeLang()): string => formatUiNumber(count, lang);

/**
 * What the question says Trash keeps. `entries` is null until the health read answers, or when it fails: the sentence
 * still says what stays, with no number in it.
 */
export function wikiTrashBody(entries: number | null, documents: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string {
  const hasDocs = documents > 0;
  const docs = hasDocs ? t('wiki.documentCount', { count: documents, formatted: fmtNum(documents, lang) }) : '';
  if (entries === null) {
    return hasDocs ? t('wiki.trashBodyUnknownEntriesAndDocs', { docs }) : t('wiki.trashBodyUnknownEntries');
  }
  if (entries > 0) {
    if (hasDocs) {
      return t('wiki.trashBodyEntriesAndDocs', {
        entries: t('wiki.entryCount', { count: entries, formatted: fmtNum(entries, lang) }),
        docs,
      });
    }
    return t('wiki.trashBodyEntries', { count: entries, formatted: fmtNum(entries, lang) });
  }
  if (hasDocs) return t('wiki.trashBodyDocs', { count: documents, formatted: fmtNum(documents, lang) });
  return t('wiki.trashBodyEmpty');
}

/** The ways to Trash: the line under Wiki settings' card, and the one on the first-wiki card when no wiki is left. */
export const WIKI_TRASH_OPEN_TRASH = enT('wiki.trashOpenTrash');
export const wikiTrashHolds = (wikis: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.trashHolds', { count: wikis, formatted: fmtNum(wikis, lang) });
export const wikiTrashHoldsWhenEmpty = (wikis: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.trashHoldsWhenEmpty', { count: wikis, formatted: fmtNum(wikis, lang) });
/** The native clients' row for it, beside the word Trash. */
export const wikiTrashRowCount = (wikis: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.trashRowCount', { count: wikis, formatted: fmtNum(wikis, lang) });

/** Trash itself. */
export const WIKI_TRASH_PAGE_TITLE = enT('wiki.trashPageTitle');
export const WIKI_TRASH_PAGE_LEAD = enT('wiki.trashPageLead');
export const WIKI_TRASH_PAGE_EMPTY = enT('wiki.trashPageEmpty');
export const WIKI_TRASH_RESTORE = enT('wiki.trashRestore');
export const WIKI_TRASH_DELETE_PERMANENTLY = enT('wiki.trashDeletePermanently');
export const WIKI_TRASH_CLOSE = enT('wiki.trashClose');
export const wikiRestored = (name: string, t: WikiT = activeT()): string => t('wiki.restored', { name });
const trashDate = (iso: string, lang: UiLanguage = activeLang()): string =>
  formatUiDate(new Date(iso), lang, { month: 'short', day: 'numeric', year: 'numeric' });
/** One wiki's line in Trash: when it was moved, what it holds, and when it goes. */
export const wikiTrashRowLine = (
  row: { deletedAt: string; purgeAt: string; entries: number },
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): string =>
  t('wiki.trashRowLine', {
    deleted: trashDate(row.deletedAt, lang),
    entries: t('wiki.entryCount', { count: row.entries, formatted: fmtNum(row.entries, lang) }),
    purge: trashDate(row.purgeAt, lang),
  });
export const WIKI_TRASH_PURGE_QUESTION = enT('wiki.trashPurgeQuestion');
export const WIKI_TRASH_PURGE_CONFIRM = enT('wiki.trashPurgeConfirm');
/** What Delete permanently says it takes, as the session Trash's own question does. */
export function wikiTrashPurgeBody(entries: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string {
  if (entries === 0) return t('wiki.trashPurgeBodyEmpty');
  return t('wiki.trashPurgeBodyEntries', { count: entries, formatted: fmtNum(entries, lang) });
}
export const WIKI_MODE_DEFAULT = enT('wiki.modeDefault');

/** The three modes, in the order both clients list them, each with its one sentence. */
export const WIKI_MODE_LABELS: Record<WikiReviewMode, string> = {
  manual: enT('wiki.modeManual'),
  tiered: enT('wiki.modeTiered'),
  automatic: enT('wiki.modeAutomatic'),
};
export const WIKI_MODE_NOTES: Record<WikiReviewMode, string> = {
  manual: enT('wiki.modeNoteManual'),
  tiered: enT('wiki.modeNoteTiered'),
  automatic: enT('wiki.modeNoteAutomatic'),
};
export function wikiModeLabel(mode: WikiReviewMode, t: WikiT = activeT()): string {
  switch (mode) {
    case 'manual': return t('wiki.modeManual');
    case 'tiered': return t('wiki.modeTiered');
    case 'automatic': return t('wiki.modeAutomatic');
  }
}
export function wikiModeNote(mode: WikiReviewMode, t: WikiT = activeT()): string {
  switch (mode) {
    case 'manual': return t('wiki.modeNoteManual');
    case 'tiered': return t('wiki.modeNoteTiered');
    case 'automatic': return t('wiki.modeNoteAutomatic');
  }
}
/** The mode a space is made with, which the list tags `default`. */
export const WIKI_DEFAULT_REVIEW_MODE: WikiReviewMode = 'automatic';
export const WIKI_MODE_ORDER: readonly WikiReviewMode[] = ['manual', 'tiered', 'automatic'];

/** The floors, said once under the three modes: what no mode lets through. */
export const WIKI_FLOORS_LEAD = enT('wiki.floorsLead');
export const WIKI_FLOORS_NOTE = enT('wiki.floorsNote');

/**
 * What the page says when the space changed its own mode: Automatic's verification sent it back to
 * Tiered, or the spot checks sent it back to Manual. Said while that is still the mode the space is
 * in — a mode the owner chose since is theirs, and needs no explaining.
 */
export function wikiModeFallback(
  settings: Pick<WikiSpaceSettings, 'reviewMode' | 'reviewModeChangedAt' | 'reviewModeChangedBy'>,
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): string | null {
  const on = settings.reviewModeChangedAt ? wikiMonthDay(settings.reviewModeChangedAt, lang) : null;
  if (settings.reviewModeChangedBy === 'verification' && settings.reviewMode === 'tiered') {
    return on ? t('wiki.modeFallbackVerificationOn', { day: on }) : t('wiki.modeFallbackVerification');
  }
  if (settings.reviewModeChangedBy === 'spot_checks' && settings.reviewMode === 'manual') {
    return on ? t('wiki.modeFallbackSpotChecksOn', { day: on }) : t('wiki.modeFallbackSpotChecks');
  }
  return null;
}

/** `Sep 27` (or localized month+day): the day a thing happened, in the words the fallback sentence uses. */
export function wikiMonthDay(iso: string, lang: UiLanguage = activeLang()): string | null {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return null;
  return formatUiDate(at, lang, { month: 'short', day: 'numeric' });
}

/** Maintenance: the card, its Set up form, and the rows it shows once it is on. */
export const WIKI_MAINTENANCE = enT('wiki.maintenance');
export const WIKI_MAINTENANCE_NAME = WIKI_HISTORY_MAINTENANCE;
export const WIKI_OFF = enT('wiki.off');
export const WIKI_ON = enT('wiki.on');
export const WIKI_SET_UP = enT('wiki.setUp');
export const WIKI_SET_UP_TITLE = enT('wiki.setUpTitle');
export const WIKI_STATUS = enT('wiki.status');
export const WIKI_DAILY_LIMIT = enT('wiki.dailyLimit');
export const WIKI_RUNS_A_DAY = enT('wiki.runsADayUnit');
export const wikiRunsADay = (runs: number, t: WikiT = activeT()): string => t('wiki.runsADay', { count: runs });
export const WIKI_DAILY_LIMIT_NOTE = enT('wiki.dailyLimitNote');
/** How far back maintenance starts reading when it is turned on (contract `space.settings.maintenance.lookbackDays`). */
export const WIKI_LOOKBACK = enT('wiki.lookback');
export const WIKI_LOOKBACK_NOTE = enT('wiki.lookbackNote');
export const WIKI_LOOKBACK_NOW = enT('wiki.lookbackNow');
export const WIKI_LOOKBACK_ALL = enT('wiki.lookbackAll');
export const WIKI_LOOKBACK_UNIT = enT('wiki.lookbackUnit');
/** `Last 14 days`, `From now on`, `All history`: a look-back as its row and its picker say it. */
export const wikiLookbackLabel = (days: number | null, t: WikiT = activeT()): string =>
  days === null ? t('wiki.lookbackAll') : days === 0 ? t('wiki.lookbackNow') : t('wiki.lookbackDays', { count: days });
/** The three ways a look-back is picked, in the order both clients list them: none, some days, all of history. */
export const WIKI_LOOKBACK_CHOICES = ['now', 'days', 'all'] as const;
export type WikiLookbackChoice = (typeof WIKI_LOOKBACK_CHOICES)[number];
export const wikiLookbackChoice = (days: number | null): WikiLookbackChoice =>
  days === null ? 'all' : days === 0 ? 'now' : 'days';
/** The setting a pick writes: 0 from now on, null all of history, and `days` for the days picked. */
export const wikiLookbackDays = (choice: WikiLookbackChoice, days: number): number | null =>
  choice === 'now' ? 0 : choice === 'all' ? null : days;
/** The days `Last … days` starts on: the setting's own when it looks back some days, else the default's. */
export const wikiLookbackDaysOffered = (days: number | null): number =>
  days !== null && days > 0 ? days : WIKI_DEFAULT_MAINTENANCE_SETTINGS.lookbackDays!;
export const WIKI_CANCEL = enT('wiki.cancel');
export const WIKI_TURN_ON = enT('wiki.turnOn');
export const WIKI_TURN_OFF = enT('wiki.turnOff');
export const WIKI_MAINTENANCE_EDIT = enT('wiki.maintenanceEdit');
export const WIKI_SAVE = enT('wiki.save');
/** What the workspace picker says before the owner has picked one. */
export const WIKI_NO_WORKSPACE = enT('wiki.noWorkspace');

/**
 * Maintenance as the server executes the wiki (design §2.2, mock 35 ①②; contract `jobs.executor.read`): there is no
 * provider — the model is the deployment's System model, said read-only with its state — the workspace is where the
 * repository is read from, and one sentence says where the material goes.
 */
export const WIKI_REPO_FROM = enT('wiki.repoFrom');
export const WIKI_REPO_FROM_NOTE = enT('wiki.repoFromNote');
export const WIKI_MODEL = enT('wiki.model');
export const WIKI_MODEL_NOTE = enT('wiki.modelNote');
export const WIKI_MAINTENANCE_NOTE_SERVER = enT('wiki.maintenanceNoteServer');
export const WIKI_PRIVACY_NOTE = enT('wiki.privacyNote');

/** A workspace as the picker lists it: its name, and the runner it lives on (Orbit Cloud for the managed one). */
export function wikiWorkspaceLabel(
  workspace: {
    name?: string | null;
    runnerId?: string | null;
    runner?: { id?: string; name?: string | null; displayName?: string | null } | null;
  },
  managedRunnerId: string | null = null,
): string {
  const runner = workspace.runner
    ? machineName(
        { ...workspace.runner, id: workspace.runner.id ?? workspace.runnerId ?? undefined, name: workspace.runner.name ?? undefined },
        managedRunnerId,
      ) || null
    : null;
  const name = workspace.name || '—';
  return runner ? `${name} · ${runner}` : name;
}

/**
 * The sections of the settings page, top to bottom — the order both clients draw them in, which
 * `WikiReviewModeCopyParityTests` reads out of the page and holds `WikiLogic.SettingsSection` to.
 */
export const WIKI_SETTINGS_SECTIONS = [WIKI_REVIEW_MODE, WIKI_WORKSPACES, WIKI_MAINTENANCE, WIKI_DANGER_ZONE] as const;

// ── The marks an entry wears, and the owner's two answers (mocks 17–18) ─────────────────────────

export const WIKI_CONFIRM = enT('wiki.confirm');
export const WIKI_CONFIRMED = enT('wiki.confirmed');
export const WIKI_REJECTED = enT('wiki.rejected');
/** Under the reason menu of an entry's Reject: there is no session to send it back to. */
export const WIKI_REJECT_ON_RECORD = enT('wiki.rejectOnRecord');
/** Where it's used, for an entry the push leaves out until the owner confirms it. */
export const WIKI_NOT_SENT_UNREVIEWED = enT('wiki.notSentUnreviewed');

export type WikiMarkTone = 'green' | 'muted' | 'amber';

/** The bar under an entry's head: what its mark means for agents, and the answer that changes it. */
export interface WikiMarkBanner {
  tone: WikiMarkTone;
  lead: string;
  text: string;
}

export const WIKI_BANNER_AUTO = enT('wiki.bannerAuto');
export const WIKI_BANNER_UNREVIEWED = enT('wiki.bannerUnreviewed');
export const WIKI_BANNER_WEB_DERIVED = enT('wiki.bannerWebDerived');

/**
 * Whether the owner's two answers apply to an entry: it is live, and it is what a review mode applied
 * with nobody vouching for it (contract `reviewModes.entryReject` / `entryConfirm`). Anything else is
 * decided elsewhere — a proposal in Review, and what the owner wrote or confirmed by retiring it.
 */
export function wikiEntryAnswerable(entry: Pick<WikiEntry, 'status' | 'trust'>): boolean {
  return entry.status === 'active' && (entry.trust === 'auto' || entry.trust === 'unreviewed');
}

/** Confirm is for what agents are not sent yet: an Auto entry is already pushed, so it has Reject alone. */
export function wikiCanConfirm(entry: Pick<WikiEntry, 'status' | 'trust'>): boolean {
  return wikiEntryAnswerable(entry) && entry.trust === 'unreviewed';
}

/** The bar an entry's page draws under its head, or none for an entry no mode applied. */
export function wikiMarkBanner(entry: Pick<WikiEntry, 'status' | 'trust' | 'tainted'>, t: WikiT = activeT()): WikiMarkBanner | null {
  if (!wikiEntryAnswerable(entry)) return null;
  if (entry.tainted) return { tone: 'amber', lead: t('wiki.trustExternal'), text: t('wiki.bannerWebDerived') };
  if (entry.trust === 'auto') return { tone: 'green', lead: t('wiki.trustAuto'), text: t('wiki.bannerAuto') };
  return { tone: 'muted', lead: t('wiki.trustUnreviewed'), text: t('wiki.bannerUnreviewed') };
}

/** A verdict as the bar's second line says it. */
export const WIKI_VERDICT_WORDS: Record<string, string> = {
  supported: enT('wiki.verdictSupported'),
  partial: enT('wiki.verdictPartial'),
  unsupported: enT('wiki.verdictUnsupported'),
  duplicate: enT('wiki.verdictDuplicate'),
};
export function wikiVerdictWord(verdict: string, t: WikiT = activeT()): string {
  switch (verdict) {
    case 'supported': return t('wiki.verdictSupported');
    case 'partial': return t('wiki.verdictPartial');
    case 'unsupported': return t('wiki.verdictUnsupported');
    case 'duplicate': return t('wiki.verdictDuplicate');
    default: return verdict;
  }
}
export const WIKI_CAPPED_AT_UNREVIEWED = enT('wiki.cappedAtUnreviewed');

/** A verdict that what it could read held at Unreviewed, whatever it said (contract `reviewModes.verification.evidence`). */
function wikiEvidenceCaps(evidence: string | null | undefined): boolean {
  return evidence === 'second_hand' || evidence === 'unreadable';
}

/**
 * The bar's second line: who checked it and what they said, when that is known, then who applied it
 * and when — `Checked by qwen3.8: partly supported · Wiki maintenance, 2h ago`.
 */
export function wikiCheckedLine(input: {
  verification?: { verdict: string; model: string; evidence?: string | null } | null;
  tainted: boolean;
  who: string | null;
  when: string | null;
}, t: WikiT = activeT()): string {
  const parts: string[] = [];
  if (input.verification) {
    const verdict = wikiVerdictWord(input.verification.verdict, t);
    parts.push(t('wiki.checkedBy', { model: input.verification.model, verdict }));
    if (input.tainted || wikiEvidenceCaps(input.verification.evidence)) parts.push(t('wiki.cappedAtUnreviewed'));
  }
  if (input.who) parts.push(input.when ? `${input.who}, ${input.when}` : input.who);
  return parts.join(' · ');
}

// ── One run (mock 17 ⑧, 18 ④⑤) ──────────────────────────────────────────────────────────────────

export const WIKI_RUN = enT('wiki.runWord');
export const WIKI_VIEW_RUN = enT('wiki.viewRun');
export const WIKI_REVERT_RUN = enT('wiki.revertRun');
export const WIKI_REVERT_RUN_CONFIRM = enT('wiki.revertRunConfirm');
export const WIKI_REVERT_TITLE = enT('wiki.revertTitle');
export const WIKI_REVERT_KEEPS = enT('wiki.revertKeeps');
export const WIKI_REVERTED = enT('wiki.reverted');
export const WIKI_OPEN_SESSION = enT('wiki.openSession');
export const WIKI_RUN_ADDED = enT('wiki.runAdded');
export const WIKI_RUN_AMENDED = enT('wiki.runAmended');
export const WIKI_RUN_REINFORCED = enT('wiki.runReinforced');
export const WIKI_RUN_SETTLED = enT('wiki.runSettled');
export const WIKI_SETTLED_RETIRED = enT('wiki.settledRetired');
export const WIKI_SETTLED_AMENDED = enT('wiki.settledAmended');
export const WIKI_SETTLED_REPAIRED = enT('wiki.settledRepaired');
export const WIKI_SETTLED_BEFORE = enT('wiki.settledBefore');
export const WIKI_SETTLED_UNDO = enT('wiki.settledUndo');
export const WIKI_SETTLED_UNDONE = enT('wiki.settledUndone');

/** Who a run was, as its page's kicker and its Recently changed row name it. */
export const WIKI_ORIGIN_WORDS: Record<string, string> = {
  maintenance: WIKI_HISTORY_MAINTENANCE,
  import: enT('wiki.originImport'),
  agent: enT('wiki.originAgent'),
  watch: enT('wiki.originWatch'),
  owner: enT('wiki.originOwner'),
};

export function wikiOriginWord(origin: string, t: WikiT = activeT()): string {
  switch (origin) {
    case 'maintenance': return t('wiki.historyMaintenance');
    case 'import': return t('wiki.originImport');
    case 'agent': return t('wiki.originAgent');
    case 'watch': return t('wiki.originWatch');
    case 'owner': return t('wiki.originOwner');
    default: return origin;
  }
}

export const wikiRunKicker = (origin: string, t: WikiT = activeT()): string =>
  t('wiki.runKicker', { origin: wikiOriginWord(origin, t) });
/** `Sep 28, 07:41`: when a run was recorded, as its page's meta line says it. */
export function wikiRunWhen(iso: string, lang: UiLanguage = activeLang()): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return '';
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${wikiMonthDay(iso, lang)}, ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}
export const wikiAppliedChanges = (count: number, t: WikiT = activeT()): string =>
  t('wiki.appliedChanges', { count });
export const wikiRejectedByCheck = (count: number, t: WikiT = activeT()): string =>
  t('wiki.rejectedByCheck', { count: String(count) });
export const wikiToReview = (count: number, t: WikiT = activeT()): string =>
  t('wiki.toReviewCount', { count: String(count) });

/** One entry a run changed, as its page lists it. */
export interface WikiRunRow {
  op: WikiChangesetOp;
  entryId: string | null;
  title: string;
  summary: string;
  /** The entry's trust as it stands now — none once it has ended — else what the op's verdict applied it with. */
  trust: WikiTrust | null;
}

/**
 * What one run did, as its page and its Recently changed row say it: the server's counts, its entries
 * grouped Added / Amended / Reinforced, and what Revert run… would undo.
 */
export interface WikiRunSummary {
  /** Every op whose effect the run left standing: what the mode applied, and what applied by itself. */
  applied: number;
  auto: number;
  unreviewed: number;
  rejectedByCheck: number;
  toReview: number;
  added: WikiRunRow[];
  amended: WikiRunRow[];
  reinforced: WikiRunRow[];
  /** What it settled about challenged entries and spot checks, in their own group rather than Amended. */
  settled: WikiSettledRow[];
  /** Whether the server says Revert run… would take anything back now. */
  revertible: boolean;
  /** What it would undo, as the server counts it by the revert's own rules. */
  revertAdds: number;
  revertAmends: number;
  revertRetires: number;
  revertSupersedes: number;
}

/** Whether an op's effect stands from the run itself — the mode applied it, or it needed nobody. */
export function wikiOpApplied(op: Pick<WikiChangesetOp, 'decision' | 'spotCheck' | 'appliedByMode'>): boolean {
  if (op.decision === 'auto_applied') return true;
  if (op.appliedByMode === null || op.appliedByMode === undefined) return false;
  return (op.decision === 'pending' && op.spotCheck) || op.decision === 'accepted' || op.decision === 'edited';
}

/**
 * Whether a changeset is a run a person can take back: some op of it was applied by its review mode —
 * which the server says as the changeset's `appliedByMode`, and the timeline as each item's
 * `changesetAppliedByMode`.
 */
export function wikiIsRun(changeset: { appliedByMode?: string | null }): boolean {
  return changeset.appliedByMode !== null && changeset.appliedByMode !== undefined;
}

/**
 * One run as its read answers it: the server's counts and what Revert would undo, and its entries
 * grouped Added / Amended / Reinforced, as its page lists them.
 */
export function wikiRunSummary(changeset: WikiChangesetView): WikiRunSummary {
  const entries = new Map(changeset.entries.map((entry) => [entry.id, entry]));
  const summary: WikiRunSummary = {
    ...changeset.counts,
    added: [],
    amended: [],
    reinforced: [],
    settled: [],
    revertible: changeset.revertible,
    revertAdds: changeset.revert?.adds ?? 0,
    revertAmends: changeset.revert?.amends ?? 0,
    revertRetires: changeset.revert?.retires ?? 0,
    revertSupersedes: changeset.revert?.supersedes ?? 0,
  };
  for (const op of [...changeset.ops].sort((a, b) => a.seq - b.seq)) {
    if (!wikiOpApplied(op)) continue;
    const settles = (op.payload ?? {}) as { answersChallenge?: unknown; settlesSpotCheck?: unknown };
    // What maintenance settled about a challenged entry, or about a spot check (`reviewModes.spotChecks.settled`).
    if ((typeof settles.answersChallenge === 'string' || typeof settles.settlesSpotCheck === 'string') && (op.op === 'amend' || op.op === 'retire')) {
      summary.settled.push(settledRow(op, entries, changeset.undoableOpIds ?? [], changeset.undoneOpIds ?? []));
      continue;
    }
    const row = runRow(op, entries);
    if (op.op === 'add') summary.added.push(row);
    else if (op.op === 'amend') summary.amended.push(row);
    else if (op.op === 'reinforce') summary.reinforced.push(row);
  }
  return summary;
}

/** One challenged entry a run settled: what was done, why, what it said or pointed at before, and whether it can be undone alone or was. */
export interface WikiSettledRow extends WikiRunRow {
  did: string;
  reason: string;
  before: string[];
  undoable: boolean;
  undone: boolean;
}

function settledRow(
  op: WikiChangesetOp, entries: ReadonlyMap<string, WikiEntry>, undoable: readonly string[], undone: readonly string[], t: WikiT = activeT(),
): WikiSettledRow {
  const payload = (op.payload ?? {}) as {
    reason?: unknown; changes?: Record<string, unknown>;
    before?: { title?: unknown; summary?: unknown; fields?: Record<string, unknown>; anchors?: Array<{ path?: unknown }> };
  };
  const before = payload.before ?? {};
  const changes = payload.changes ?? {};
  const said: string[] = [];
  if (op.op === 'retire' || changes.summary !== undefined) said.push(String(before.summary ?? ''));
  if (changes.title !== undefined) said.push(String(before.title ?? ''));
  for (const key of Object.keys((changes.fields ?? {}) as Record<string, unknown>)) {
    const was = before.fields?.[key];
    if (JSON.stringify(was) !== JSON.stringify((changes.fields as Record<string, unknown>)[key])) said.push(`${key}: ${typeof was === 'string' ? was : JSON.stringify(was ?? null)}`);
  }
  const wording = op.op === 'retire' || ['title', 'summary', 'fields'].some((key) => changes[key] !== undefined);
  if (!wording && Array.isArray(before.anchors)) said.push(before.anchors.map((anchor) => String(anchor.path ?? '')).filter(Boolean).join(', '));
  return {
    ...runRow(op, entries),
    did: op.op === 'retire' ? t('wiki.settledRetired') : wording ? t('wiki.settledAmended') : t('wiki.settledRepaired'),
    reason: typeof payload.reason === 'string' ? payload.reason : '',
    before: said.filter((line) => line !== ''),
    undoable: undoable.includes(op.id),
    undone: undone.includes(op.id),
  };
}

function runRow(op: WikiChangesetOp, entries: ReadonlyMap<string, WikiEntry>): WikiRunRow {
  const entryId = op.op === 'add' || op.op === 'supersede' ? (op.resultEntryId ?? op.entryId) : op.entryId;
  const entry = entryId ? entries.get(entryId) : undefined;
  const payload = (op.payload ?? {}) as { entry?: { title?: unknown; summary?: unknown }; changes?: { title?: unknown; summary?: unknown } };
  const draft = payload.entry ?? payload.changes ?? {};
  const verdictTrust =
    op.verification?.verdict === 'supported' ? 'auto' : op.verification?.verdict === 'partial' ? 'unreviewed' : null;
  return {
    op,
    entryId: entryId ?? null,
    title: entry?.title ?? (typeof draft.title === 'string' ? draft.title : '—'),
    summary: entry?.summary ?? (typeof draft.summary === 'string' ? draft.summary : ''),
    // An entry that has ended since (retired with its run, rejected) wears no mark: nothing it was applied with stands.
    trust: entry
      ? (entry.status === 'active' ? entry.trust : null)
      : (op.tainted || wikiEvidenceCaps(op.verification?.evidence)) && verdictTrust ? 'unreviewed' : verdictTrust,
  };
}

/** The run's counts in a line, as its page's summary and its Recently changed row say them. */
export function wikiRunCounts(
  summary: Pick<WikiRunSummary, 'auto' | 'unreviewed' | 'rejectedByCheck' | 'toReview'>,
  t: WikiT = activeT(),
): string[] {
  const parts: string[] = [];
  if (summary.auto > 0) parts.push(t('wiki.runCountAuto', { count: String(summary.auto) }));
  if (summary.unreviewed > 0) parts.push(t('wiki.runCountUnreviewed', { count: String(summary.unreviewed) }));
  if (summary.rejectedByCheck > 0) parts.push(wikiRejectedByCheck(summary.rejectedByCheck, t));
  if (summary.toReview > 0) parts.push(wikiToReview(summary.toReview, t));
  return parts;
}

/**
 * What the Revert dialog says it will do: how many changes, the adds withdrawn and the amends put
 * back, and that agents stop getting them. The count is what Revert undoes — the adds and amends the
 * mode applied that nobody answered — so the sentence and the outcome agree.
 */
export function wikiRevertBody(
  summary: Pick<WikiRunSummary, 'revertAdds' | 'revertAmends'> & Partial<Pick<WikiRunSummary, 'revertRetires' | 'revertSupersedes'>>,
  t: WikiT = activeT(),
): string {
  const retires = summary.revertRetires ?? 0;
  const supersedes = summary.revertSupersedes ?? 0;
  const total = summary.revertAdds + summary.revertAmends + retires + supersedes;
  const clauses: string[] = [];
  if (summary.revertAdds > 0) clauses.push(t('wiki.revertClauseAdded', { count: summary.revertAdds }));
  if (summary.revertAmends > 0) clauses.push(t('wiki.revertClauseAmended', { count: summary.revertAmends }));
  if (retires > 0) clauses.push(t('wiki.revertClauseRetired', { count: retires }));
  if (supersedes > 0) clauses.push(t('wiki.revertClauseSuperseded', { count: supersedes }));
  if (clauses.length === 0) return t('wiki.revertBodySimple', { count: total });
  const joined = clauses.length === 1
    ? clauses[0]!
    : t('wiki.listJoinAnd', { head: clauses.slice(0, -1).join(', '), tail: clauses[clauses.length - 1]! });
  if ((retires > 0 || supersedes > 0) && summary.revertAdds === 0 && summary.revertAmends === 0) {
    return t('wiki.revertBodyRestored', { count: total, clauses: joined });
  }
  return t('wiki.revertBodyStandard', { count: total, clauses: joined });
}

// ── Recently changed: one run is one row ────────────────────────────────────────────────────────

/** What the fold reads of a timeline item: the op, when, and the changeset it came in (`WikiTimelineItem`). */
export interface WikiRecentItem {
  opId: string;
  at: string;
  origin: string;
  changesetId?: string | null;
  changesetAppliedByMode?: string | null;
}

/** A row of Recently changed: one op, or every op of a run, which opens by its changeset's id. */
export type WikiRecentRow<T extends WikiRecentItem> =
  | { kind: 'op'; item: T }
  | { kind: 'run'; changesetId: string; origin: string; at: string; items: T[] };

/**
 * The feed with each run folded into one row, at the place of its newest change.
 *
 * EVERY RUN FOLDS: each item names its changeset and the review mode that applied any of it (contract
 * `reviewModes.run.timeline`), so an op some mode's run applied joins that run's row whether or not
 * anything of the run still waits in Review. An op of no run — the owner's own write, a proposal the
 * owner accepted, a revert — stays a row of its own.
 */
export function wikiRecentRows<T extends WikiRecentItem>(items: readonly T[]): Array<WikiRecentRow<T>> {
  const rows: Array<WikiRecentRow<T>> = [];
  const folded = new Map<string, { kind: 'run'; changesetId: string; origin: string; at: string; items: T[] }>();
  for (const item of items) {
    const changesetId = item.changesetId ?? null;
    if (!changesetId || !wikiIsRun({ appliedByMode: item.changesetAppliedByMode })) {
      rows.push({ kind: 'op', item });
      continue;
    }
    const row = folded.get(changesetId);
    if (row) {
      row.items.push(item);
      continue;
    }
    const created = { kind: 'run' as const, changesetId, origin: item.origin, at: item.at, items: [item] };
    folded.set(changesetId, created);
    rows.push(created);
  }
  return rows;
}

// ── A challenge's answers (contract `anchorRules.verify.answers`) ──────────────────────────────

// The answers say what becomes of the entry (owner, 2026-11-07, docs/mocks/wiki-challenge-answers): Keep is
// `reconfirm` — the word Review's Retire card already uses for "the entry stays" — and the two that ask first end
// in an ellipsis. None of them is the card's filled answer: Review's filled button means "do what this card
// proposes", and a challenge has no such answer. WIKI_AMEND and WIKI_RETIRE stay the words of the form and the
// dialog the two open.
export const WIKI_RECONFIRM = enT('wiki.reconfirm');
export const WIKI_AMEND = enT('wiki.amend');
export const WIKI_AMEND_ANSWER = enT('wiki.amendAnswer');
export const WIKI_RETIRE = enT('wiki.retire');
export const WIKI_RETIRE_ANSWER = enT('wiki.retireAnswer');
/** The After row above the answers: what each one does to the entry, and that Retire cannot be undone. */
export const WIKI_CHALLENGE_AFTER_KEEP = enT('wiki.challengeAfterKeep');
export const WIKI_CHALLENGE_AFTER_AMEND = enT('wiki.challengeAfterAmend');
export const WIKI_CHALLENGE_AFTER_RETIRE = enT('wiki.challengeAfterRetire');
export const WIKI_CHALLENGE_WAITS = enT('wiki.challengeWaits');
export const WIKI_CHALLENGED = enT('wiki.challenged');
export const WIKI_AMEND_NOTE = enT('wiki.amendNote');
export const wikiCheckedOnMain = (ref: string, t: WikiT = activeT()): string =>
  t('wiki.checkedOnMain', { ref: shortSha(ref) });

/** One anchor that no longer holds, in the words the server's own challenge reason uses. */
export interface WikiBrokenAnchor {
  state: 'changed' | 'missing';
  /** `path src/a.ts`, `symbol foo in src/a.ts`, `commit 1588c3b`. */
  label: string;
}

/**
 * The anchors a challenge is about: every one whose last check found it changed or missing, said the
 * way `anchorChallengeReason` on the server says them. Empty for a challenge a session filed about
 * something else, which the card then explains with its own reason.
 */
export function wikiBrokenAnchors(anchors: readonly WikiAnchor[] | null | undefined, t: WikiT = activeT()): WikiBrokenAnchor[] {
  return (anchors ?? []).flatMap((anchor): WikiBrokenAnchor[] => {
    const state = anchor.check?.state;
    if (state !== 'changed' && state !== 'missing') return [];
    return [{ state, label: wikiAnchorWords(anchor, t) }];
  });
}

export function wikiAnchorWords(anchor: WikiAnchor, t: WikiT = activeT()): string {
  const row = anchor as unknown as { type?: string; path?: string; symbol?: string; sha?: string };
  switch (row.type) {
    case 'path':
      return t('wiki.anchorPath', { path: row.path ?? '' });
    case 'symbol':
      return t('wiki.anchorSymbolIn', { symbol: row.symbol ?? '', path: row.path ?? '' });
    case 'commit':
      return t('wiki.anchorCommit', { sha: shortSha(row.sha ?? '') });
    default:
      return t('wiki.anchorUnknown', { type: row.type ?? 'unknown' });
  }
}

/** The ref the broken anchors were checked on — the newest check among them. */
export function wikiChallengeRef(anchors: readonly WikiAnchor[] | null | undefined): string | null {
  const refs = (anchors ?? [])
    .map((anchor) => anchor.check)
    .filter((check): check is NonNullable<WikiAnchor['check']> => !!check && (check.state === 'changed' || check.state === 'missing'))
    .sort((a, b) => ((a.at ?? '') < (b.at ?? '') ? 1 : (a.at ?? '') > (b.at ?? '') ? -1 : 0));
  return refs[0]?.ref ?? null;
}

/** The numbers the settings sentences quote, kept here so a test can hold the words to the rules. */
export const WIKI_SETTINGS_NUMBERS = {
  breakerMaxChangedPercent: WIKI_REVIEW_RULES.breakerMaxChangedPercent,
  verificationWindow: WIKI_REVIEW_RULES.verificationWindow,
  verificationMaxUnsupportedPercent: WIKI_REVIEW_RULES.verificationMaxUnsupportedPercent,
  spotCheckWindow: WIKI_REVIEW_RULES.spotCheckWindow,
  spotCheckMaxRejectPercent: WIKI_REVIEW_RULES.spotCheckMaxRejectPercent,
  opsPerChangeset: WIKI_LIMITS.opsPerChangeset,
} as const;
