import { t as englishT, type createTranslator, type UiLanguage } from '@orbit/shared';
import type { ProjectCrossingRow } from './attribution';
import { dateLocales } from './timeWords';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * CROSS-PROJECT REQUESTS AS ONE DECISION CARD PER BATCH
 * =====================================================
 * An agent that asks to move eight tasks into a project files eight crossings, and the owner used
 * to be sent to the project page to find eight raw ids. The coordinator conversation of the target
 * project draws them instead as ONE card in the criteria decision card's shape (owner-approved board
 * docs/mocks/handoff-in-chat, 2026-11-11): one batch is the crossings of one source project, one
 * kind, asked while an earlier one of them was still waiting — and one Approve answers all of them,
 * each through the existing decision door with its own crossing key.
 *
 * The rule is the same on every client (OrbitKit `CrossingBatches`, Android `CrossingBatches`), so a
 * phone and a browser draw the same cards from the same read.
 */

export type CrossingKind = 'MOVE_TASK' | 'FILE_TASK' | 'DEPEND_ON_TASK';

export interface CrossingBatch {
  /** `crossing-batch-<first row's id>`: the card's DOM id and its key everywhere. */
  id: string;
  kind: string;
  fromProjectId: string;
  /** The source project by name, never by id. */
  sourceTitle: string;
  /** A request to take tasks out of every project (`toProjectId` null), drawn in the SOURCE
   *  project's coordinator conversation because it has no target to be drawn in. */
  out: boolean;
  /** Oldest first. */
  rows: ProjectCrossingRow[];
  /** The first row's requestedAt: where the card is drawn in the conversation. */
  moment: string;
  /** The target project by name, in a conversation that does not coordinate it (the session that
   *  asked for the moves); absent where the target is this conversation's own project. */
  targetTitle?: string | null;
}

/**
 * The task moves one session draws as one card, as `GET /sessions/:id/task-moves` serves them: one
 * asker, one source project, one target project. While waiting it is every PENDING move of the
 * three; once answered, the moves one answer settled. The same batch is read by the session that
 * asked and by the target project's coordinator, and answered by one
 * `POST /sessions/:id/task-moves/decision` with every move and its crossing key.
 */
export interface TaskMoveBatch {
  batchKey: string;
  requestedBySessionId: string;
  fromProjectId: string;
  /** null: the moves take their tasks out of every project, answered by the source's coordinator. */
  toProjectId: string | null;
  state: string;
  since: string;
  decidedAt: string | null;
  /** Whether this session asked for these moves, coordinates the project they go into, or both. */
  drawnAs: ReadonlyArray<'REQUESTER' | 'TARGET_COORDINATOR'>;
  moves: ProjectCrossingRow[];
}

/** The card id a batch of moves keeps from waiting to answered: its oldest move's. */
function batchId(first: ProjectCrossingRow): string {
  return `crossing-batch-${first.publicId ?? first.id}`;
}

/** The session read's batches of task moves as the decision card draws them, oldest first. */
export function moveBatches(read: readonly TaskMoveBatch[], t: TranslateFn = englishT): CrossingBatch[] {
  return read
    .filter((batch) => batch.moves.length > 0)
    .map((batch) => {
      const rows = [...batch.moves].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
      const first = rows[0];
      return {
        id: batchId(first),
        kind: 'MOVE_TASK',
        fromProjectId: batch.fromProjectId,
        sourceTitle: first.fromProject?.title ?? t('projects.crossingUnnamedProject'),
        rows,
        moment: first.requestedAt,
        out: batch.toProjectId == null,
        targetTitle: batch.toProjectId == null || batch.drawnAs.includes('TARGET_COORDINATOR')
          ? null
          : first.toProject?.title ?? t('projects.crossingUnnamedProject'),
      };
    })
    .sort((a, b) => a.moment.localeCompare(b.moment));
}

/** The batch answer: every waiting move with the crossing key the card was drawn from. */
export function moveBatchAnswer(
  batch: CrossingBatch,
  decision: 'APPROVE' | 'DENY',
): { decision: 'APPROVE' | 'DENY'; moves: Array<{ handoffId: string; crossingKey: string }> } {
  return {
    decision,
    moves: pendingRows(batch).map((row) => ({ handoffId: row.publicId ?? row.id, crossingKey: row.crossingKey })),
  };
}

/** Who wrote the card, not where the tasks come from: the From/To lines under it say that. */
export const CROSSING_PROVENANCE = englishT('projects.crossingProvenance');
/** The project page's confirm prompt says the same of one task. */
export const MOVE_OUT_APPROVE_CONSEQUENCE = englishT('projects.crossingOutApprove');
export const MOVE_OUT_MANY_APPROVE_CONSEQUENCE = englishT('projects.crossingOutManyApprove');
export const MOVE_TASKS_APPROVE_CONSEQUENCE = englishT('projects.crossingMovesApprove');
export const FILE_APPROVE_CONSEQUENCE = englishT('projects.crossingFileApprove');
export const CROSSING_LINK_ANSWERED = englishT('projects.startViewDetails');
export const CROSSING_HIDE_DETAILS = englishT('sessions.approvalCoordinatorHideDetails');
export const CROSSING_SHOWN_ROWS = 3;

/** Whether a row names this project as its target, by either spelling of the id. */
function targets(row: ProjectCrossingRow, projectId: string): boolean {
  return row.toProjectId === projectId || row.toProjectPublicId === projectId;
}

/** A request to take a task out of every project, asked about this one: it has no target, so the
 *  source's coordinator conversation draws it (the server's `crossingCardSessionId`). */
function movesOutOf(row: ProjectCrossingRow, projectId: string): boolean {
  return row.toProjectId == null && row.kind === 'MOVE_TASK'
    && (row.fromProjectId === projectId || row.fromProjectPublicId === projectId);
}

/** A batch is still open at `at` while any member is undecided, or was decided after `at`. */
function openAt(rows: ProjectCrossingRow[], at: string): boolean {
  return rows.some((row) => row.decidedAt == null || row.decidedAt > at);
}

/** The cards one coordinator conversation draws for the crossings into its project, oldest first. */
export function crossingBatches(
  rows: readonly ProjectCrossingRow[],
  projectId: string,
  t: TranslateFn = englishT,
): CrossingBatch[] {
  const groups = new Map<string, ProjectCrossingRow[]>();
  for (const row of rows) {
    const out = movesOutOf(row, projectId);
    if (!out && !targets(row, projectId)) continue;
    const key = `${row.fromProjectId}\u0000${row.kind}\u0000${out ? 'out' : 'in'}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const batches: CrossingBatch[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
    let current: ProjectCrossingRow[] | null = null;
    for (const row of group) {
      if (current && openAt(current, row.requestedAt)) {
        current.push(row);
      } else {
        current = [row];
        const first = row;
        batches.push({
          id: batchId(first),
          kind: first.kind,
          fromProjectId: first.fromProjectId,
          sourceTitle: first.fromProject?.title ?? t('projects.crossingUnnamedProject'),
          out: first.toProjectId == null,
          rows: current,
          moment: first.requestedAt,
        });
      }
    }
  }
  return batches.sort((a, b) => a.moment.localeCompare(b.moment));
}

export function pendingRows(batch: CrossingBatch): ProjectCrossingRow[] {
  return batch.rows.filter((row) => row.state === 'PENDING');
}

export function isLive(batch: CrossingBatch): boolean {
  return pendingRows(batch).length > 0;
}

export type CrossingVerdict = 'APPROVED' | 'REFUSED' | 'MIXED';

/** Which way a fully answered batch went. */
export function batchVerdict(batch: CrossingBatch): CrossingVerdict {
  const approved = batch.rows.filter((row) => row.state === 'APPROVED' || row.state === 'APPLIED').length;
  if (approved === batch.rows.length) return 'APPROVED';
  if (approved === 0 && batch.rows.every((row) => row.state === 'DENIED')) return 'REFUSED';
  return 'MIXED';
}

/** The latest decision in the batch, or null. */
export function batchDecidedAt(batch: CrossingBatch): string | null {
  return batch.rows.reduce<string | null>(
    (latest, row) => (row.decidedAt && (!latest || row.decidedAt > latest) ? row.decidedAt : latest),
    null,
  );
}

/** Who gave the latest decision in the batch. */
export function batchDecidedBy(batch: CrossingBatch): string | null {
  const at = batchDecidedAt(batch);
  return batch.rows.find((row) => at && row.decidedAt === at)?.decidedByUserId ?? null;
}

// ── copy ────────────────────────────────────────────────────────────────────────────────────────

/** The card's question. `target` names the project the moves go into when it is not this
 *  conversation's own (the session that asked for them); `out` is a request to take tasks out of
 *  every project. */
export function crossingTitle(
  kind: string,
  count: number,
  target?: string | null,
  out = false,
  t: TranslateFn = englishT,
): string {
  if (out) return t('projects.crossingAskOut', { count });
  if (kind === 'FILE_TASK') return t('projects.crossingAskFile', { count });
  if (kind === 'DEPEND_ON_TASK') return t('projects.crossingAskDepend', { count });
  return target ? t('projects.crossingAskMoveTo', { count, target }) : t('projects.crossingAskMove', { count });
}

/** An answered card's heading: what happened, no longer a question. A mixed answer says only that. */
export function answeredTitle(
  kind: string,
  count: number,
  verdict: CrossingVerdict,
  target?: string | null,
  out = false,
  t: TranslateFn = englishT,
): string {
  if (verdict === 'MIXED') return t('projects.crossingAnswered', { count });
  if (verdict === 'REFUSED') {
    if (out) return t('projects.crossingKept', { count });
    if (kind === 'FILE_TASK') return t('projects.crossingFilingRefused', { count });
    if (kind === 'DEPEND_ON_TASK') return t('projects.crossingDependRefused', { count });
    return t('projects.crossingMoveRefused', { count });
  }
  if (out) return t('projects.crossingTakenOut', { count });
  if (kind === 'FILE_TASK') return t('projects.crossingFiled', { count });
  if (kind === 'DEPEND_ON_TASK') return t('projects.crossingDependAllowed', { count });
  return target ? t('projects.crossingMovedTo', { count, target }) : t('projects.crossingMoved', { count });
}

/** The label over the quoted reasons: they are the agent's words, under a card Orbit wrote. */
export function reasonsHead(count: number, t: TranslateFn = englishT): string {
  return t('projects.crossingReasonsHead', { count });
}

export function crossingBadge(kind: string, t: TranslateFn = englishT): string {
  if (kind === 'FILE_TASK') return t('projects.crossingBadgeFile');
  if (kind === 'DEPEND_ON_TASK') return t('projects.crossingBadgeDepend');
  return t('projects.crossingBadgeMove');
}

export function answeredBadge(kind: string, verdict: CrossingVerdict, out = false, t: TranslateFn = englishT): string {
  if (verdict === 'REFUSED') return t('projects.crossingBadgeRefused');
  if (verdict === 'MIXED') return t('projects.crossingBadgeAnswered');
  if (out) return t('projects.crossingBadgeTakenOut');
  return t(kind === 'MOVE_TASK' ? 'projects.crossingBadgeMoved' : 'projects.crossingBadgeApproved');
}

export function crossingListHead(kind: string, out = false, t: TranslateFn = englishT): string {
  if (out) return t('projects.crossingListOut');
  if (kind === 'FILE_TASK') return t('projects.crossingListFile');
  if (kind === 'DEPEND_ON_TASK') return t('projects.crossingListDepend');
  return t('projects.crossingListMove');
}

/** The criteria a batch asks for, by number: `4–11` when they are a run, else `4, 6, 9`. */
export function criteriaRange(ordinals: readonly number[], t: TranslateFn = englishT): string {
  const numbers = [...new Set(ordinals)].sort((a, b) => a - b);
  const contiguous = numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1);
  if (numbers.length > 1 && contiguous) return `${numbers[0]}–${numbers[numbers.length - 1]}`;
  return numbers.join(t('sessions.ownerRequestListSeparator'));
}

type NamedCriterion = { text: string | null; ordinal?: number | null };

/** What a person calls a criterion: `Criterion 4`, or its words from a server that sends no
 *  number. Never its key, which is an opaque id. Null when it has neither (deleted). */
export function criterionName(criterion: NamedCriterion, t: TranslateFn = englishT): string | null {
  if (criterion.ordinal != null) return t('projects.crossingCriterionName', { ordinal: String(criterion.ordinal) });
  return criterion.text?.trim() || null;
}

export function crossingSummary(batch: CrossingBatch, t: TranslateFn = englishT): string {
  const count = batch.rows.length;
  const source = batch.sourceTitle;
  if (batch.out) {
    if (isLive(batch)) return t('projects.crossingCountToTakeOut', { count, source });
    const verdict = batchVerdict(batch);
    if (verdict === 'APPROVED') return t('projects.crossingCountTakenOut', { count, source });
    if (verdict === 'REFUSED') return t('projects.crossingCountKept', { count, source });
    return t('projects.crossingCountTasks', { count, source });
  }
  const head = t(
    batch.kind === 'DEPEND_ON_TASK' ? 'projects.crossingCountDependencies' : 'projects.crossingCountTasks',
    { count, source },
  );
  const distinct = new Map<string, NamedCriterion>();
  for (const row of batch.rows) {
    if (row.requestedCriterion) distinct.set(row.requestedCriterion.key, row.requestedCriterion);
  }
  const criteria = [...distinct.values()];
  const ordinals = criteria.flatMap((c) => (c.ordinal != null ? [c.ordinal] : []));
  const texts = criteria.flatMap((c) => (c.ordinal == null && c.text?.trim() ? [`“${c.text.trim()}”`] : []));
  const named = new Set(ordinals).size + texts.length;
  if (named === 0) return head;
  const parts = [...(ordinals.length ? [criteriaRange(ordinals, t)] : []), ...texts];
  return `${head} · ${t('projects.crossingForCriteria', {
    count: named,
    criteria: parts.join(t('sessions.ownerRequestListSeparator')),
  })}`;
}

export function waitingLine(batch: CrossingBatch, t: TranslateFn = englishT): string {
  return `${crossingBadge(batch.kind, t)} · ${t('projects.crossingWaiting', { count: String(pendingRows(batch).length) })}`;
}

export function subjectTitle(row: ProjectCrossingRow): string {
  return row.kind === 'FILE_TASK' ? row.title : row.subjectTask?.title ?? row.title;
}

export function requestedCriterionLine(row: ProjectCrossingRow, t: TranslateFn = englishT): string | null {
  const requested = row.requestedCriterion;
  if (!requested) return null;
  return t('projects.crossingLabelled', {
    label: t('projects.crossingRequestedCriterion'),
    value: criterionName(requested, t) ?? t('projects.crossingCriterionGone'),
  });
}

export function withdrawnCriterionLine(row: ProjectCrossingRow, t: TranslateFn = englishT): string | null {
  const withdrawn = row.withdrawnCriterion;
  if (!withdrawn) return null;
  const name = criterionName(withdrawn, t);
  return name ? t('projects.crossingLabelled', { label: t('projects.crossingWithdrawnCriterion'), value: name }) : null;
}

/** Each distinct reason given, once. */
export function batchReasons(batch: CrossingBatch): string[] {
  return [...new Set(batch.rows.map((row) => row.reason?.trim() ?? '').filter(Boolean))];
}

export function approveConsequence(batch: CrossingBatch, t: TranslateFn = englishT): string {
  if (batch.out) return t(batch.rows.length === 1 ? 'projects.crossingOutApprove' : 'projects.crossingOutManyApprove');
  if (batch.kind !== 'MOVE_TASK') return t('projects.crossingFileApprove');
  return t(batch.rows.length === 1 ? 'projects.crossingMoveApprove' : 'projects.crossingMovesApprove');
}

/** The two buttons, in the words of what they do: a request to take tasks out says so. */
export function decisionLabels(batch: CrossingBatch, t: TranslateFn = englishT): { approve: string; refuse: string } {
  if (!batch.out) return { approve: t('sessions.approvalApprove'), refuse: t('projects.criteriaDecisionRefuse') };
  const count = batch.rows.length;
  return { approve: t('projects.crossingTakeOut', { count }), refuse: t('projects.crossingKeepHere', { count }) };
}

export function showMore(hidden: number, t: TranslateFn = englishT): string {
  return t('projects.startStartedShowMore', { count: String(hidden) });
}

export function notRecordedNote(count: number, t: TranslateFn = englishT): string {
  return t('projects.crossingAnswersNotRecorded', { count });
}

/** The receipt's clock: hours and minutes in the reader's locale, as the criteria receipt says it. */
export function crossingReceiptClock(at: string, language: UiLanguage = 'en'): string {
  return new Date(at).toLocaleTimeString(dateLocales(language), { hour: '2-digit', minute: '2-digit' });
}

/** `✓ Approved by you at 17:34` — the verdict half of the receipt. */
export function receiptVerdict(
  verdict: CrossingVerdict,
  at: string,
  t: TranslateFn = englishT,
  language: UiLanguage = 'en',
  /** The member who answered, or null when the reader did. */
  name: string | null = null,
): string {
  const time = crossingReceiptClock(at, language);
  if (name) {
    if (verdict === 'APPROVED') return t('projects.criteriaDecisionApprovedByMember', { name, time });
    if (verdict === 'REFUSED') return t('projects.criteriaDecisionRefusedByMember', { name, time });
    return t('projects.crossingAnsweredByMember', { name, time });
  }
  if (verdict === 'APPROVED') return t('projects.criteriaDecisionApprovedByYou', { time });
  if (verdict === 'REFUSED') return t('projects.criteriaDecisionRefusedByYou', { time });
  return t('projects.crossingAnsweredByYou', { time });
}

export function anotherEndLine(verdict: CrossingVerdict, t: TranslateFn = englishT): string {
  if (verdict === 'APPROVED') return t('projects.crossingApprovedElsewhere');
  if (verdict === 'REFUSED') return t('projects.crossingRefusedElsewhere');
  return t('projects.crossingAnsweredElsewhere');
}
