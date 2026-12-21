import { useRef, useState, type JSX, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import {
  t as englishT,
  type createTranslator,
  type DeliveryMode,
  type IntegrationCheckResult,
  type IntegrationLine,
  type ProjectLandTask,
  type ProjectOpenItemRow,
  type ProjectOpenItemsView,
  type ProjectPromotionView,
} from '@orbit/shared';
import { CardActionButton, CardActions } from './CardAction';
import { ReviewCard } from './ReviewCard';
import { useIsMobile } from '../lib/useMediaQuery';
import { SHORTCUT_HINT, useApproveHotkey, useCardKeyClaim } from './CardHotkey';
import { blockerHeadline, type ProjectBlocker } from './ProjectBlockers';
import { revealOpenItemCard } from './DecisionRail';
import { itemStandingLine } from './ProjectProgressStatus';
import { api } from '../api';
import { checkDuration } from '../lib/checkDuration';
import {
  chatRefusalLabel,
  coordinatorChatPath,
  itemChat,
  type CoordinatorChatSubject,
} from '../lib/coordinatorChat';
import { encodeId } from '../lib/idCodec';
import {
  projectOpenItemsQuery,
  projectPromotionQuery,
} from '../lib/queries';
import { pollWhileInFlight, promotionInFlight, streamPoll } from '../lib/listBudget';
import { formatSpan } from '../lib/watches';
import { cardAgo } from '../lib/cardAgo';
import { renderSegments, useLocale } from '../lib/locale';
import { spanWords } from '../lib/timeWords';
import {
  promotionBlockedBy,
  promotionEventLine,
  promotionReceiptLine,
} from '../lib/projectMerge';
import { DEFAULT_MAIN_BRANCH, RUN_DELIVERY_ANCHOR, mainBranchName, revealRunDelivery } from '../lib/projectStart';
import { useProjectIntegration } from '../lib/pollOwner';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The card that asks the account owner to merge a project branch into main (mock 4,
 * `docs/mocks/project-progress/04-merge-to-main.html`; contract §3.3, §3.6, §7.5).
 *
 * WHY THIS IS THE ONE MERGE SOMEBODY PRESSES. Everything else on an integration line happens on its
 * own: a finished task is rebased, checked on the combined tree and landed on the project branch by
 * the platform, because each of those steps has one right answer. Merging that branch into main does
 * not — "is this ready to be on main" is a judgement, and M7 gives it to the account owner. It is
 * given back in exactly one case (owner decisions 2026-09-23, M-T11, and 2026-12-04): a project that
 * integrates on a branch of its own, and a check that came back clean. Then this card is never
 * asked — the merge happens and state C is drawn as its receipt, saying Orbit made it and how to
 * take it back. Every other merge into main still has this card as its only door.
 *
 * WHAT IT HAS TO SAY BEFORE SOMEBODY CAN ANSWER IT. Four facts, which is why the card is a list of
 * rows rather than a sentence: which tasks would arrive on main, what was run on the combined tree
 * and what it came to, whether main has moved underneath the check, and how far the project's own
 * criteria have got — because merging into main is NOT the project finishing, and a card that let a
 * reader assume it was would be asking them to confirm something other than what happens (M8).
 *
 * FOUR STATES, ONE CARD. A asks; B says it is under way and there is nothing to do; C is the
 * receipt; D says it cannot happen yet, who is on it and when it becomes the reader's problem. They
 * are one component because they are one thing at four moments — and because the alternative, four
 * cards, is four places for the branch's name and the tasks' fate to be worded differently.
 *
 * WHAT IS DRAWN IS WHAT THE SERVER SERVES. Every row is a field of `ProjectPromotionView`, every
 * press is one of the three doors §3.4 M-F3 built, and the two facts the candidate itself does not
 * carry — who is holding a blocked one, and how far the criteria have got — are read from the item
 * and the project document rather than guessed. A row it cannot fill is left out; none is invented.
 * The one press that is no door is D's `Chat about this`: a message to the coordinator conversation
 * about the candidate (`lib/coordinatorChat`), whose availability is the item's, as the server
 * decided it — so a blocked card is never a grey press with nothing beside it.
 */

/** The three presses, and the words the mock gives them. Exported because the tests press by name
 *  and both hosts should be able to say "the card with the Merge to main button". */
export const MERGE_TO_MAIN = englishT('sessions.approvalMergeTo', { branch: DEFAULT_MAIN_BRANCH });
/** The same press, said of the branch the candidate merges into: the project's main branch, by name. */
export function mergeTo(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('sessions.approvalMergeTo', { branch: main });
}
export const NOT_NOW = englishT('sessions.ownerRequestNotNow');
export const MERGING = englishT('sessions.transcriptBandMerging');
export const CANCEL_MERGE = englishT('common.cancel');
export const OPEN_COORDINATOR = englishT('projects.projectOpenCoordinator');
/** State D's press, which reads rather than acts: who has the branch, and for how long. It moved
 *  onto the button from the body's `Who` row (owner decision 2026-09-24) because the grey
 *  `Merge to main` it used to say reads as "you cannot press this" — the opposite of what state D
 *  means, which is that the reader does not have to. */
export const RESOLVING = englishT('projects.promoteResolving');
/** The same press when the clock has handed the item to the reader: the `Who` row's other holder,
 *  carried so that moving the sentence onto the button loses nothing. */
export const IT_IS_YOURS = englishT('projects.promoteYours');
/** State D's way to where its handling is shown, inside the conversation that handles it: the
 *  exception card the item is drawn as there, with its handling rows and whose move it is. Outside
 *  that conversation the same way in is `Open coordinator`. */
export const SEE_THE_EXCEPTION = englishT('projects.promoteSeeException');

/** State C's heading, and state B's one sentence about what the reader has to do (nothing). */
export const MERGED_HEADING = englishT('projects.mergePageMerged', { branch: DEFAULT_MAIN_BRANCH });
/** State C's heading when nobody pressed Merge: Orbit merged the project's own branch because the
 *  check was clean (§3.3 M-T11). The receipt is the only place the owner learns
 *  it happened, so it says so first. */
export const MERGED_AUTOMATICALLY_HEADING = englishT('projects.mergePageMergedAuto', { branch: DEFAULT_MAIN_BRANCH });
/** The two headings above, said of the branch the candidate merged into. */
export function mergedHeading(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.mergePageMerged', { branch: main });
}
export function mergedAutomaticallyHeading(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.mergePageMergedAuto', { branch: main });
}
/** Who merged it, where a pressed merge says "by you". */
export const BY_ORBIT = englishT('projects.promoteByOrbit');
export const NOTHING_TO_DO = englishT('projects.promoteNothingToDo');
/** Why a card asks (owner decision 2026-11-10): the project lands directly on main, where no merge
 *  happens by itself — the line's rule — and the way not to be asked, which opens How it runs. */
export function promotionAsksBecauseMain(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.promoteAsksBecauseMain', { branch: main });
}
export const LET_THE_AGENT_PUSH_INSTEAD = englishT('projects.promoteLetAgentPush');
/** B5: what merging does to a blocker somebody was still going to decide. */
export const BLOCKERS_DECIDED_TOO = englishT('projects.promoteBlockersDecidedToo');

/**
 * The moment a candidate is drawn at in a conversation, or null while it is drawn at the tail.
 *
 * The pane's card strip is where the questions that are open NOW live, and two of the four states
 * are not questions: a merge has happened (its receipt is drawn at `merged.at`), and a BLOCKED
 * candidate has already failed to be offered (drawn at `decidedAt`). Held in the strip as well, both
 * sat at the bottom of the pane under every later message for as long as they stood — reading as
 * though they had just happened, which is what the owner reported for the merge on 2026-09-21 and
 * for the exceptions on 2026-09-22 — where a conversation is a record of what happened in an order.
 *
 * A stamp nothing can parse is NOT a moment: both callers fall back to the strip, so a candidate is
 * never dropped for a clock this build cannot read (the same fallback `DeliveryAnchor.exception`
 * keeps on the native ends). Exported because the HOST places the row — the anchor is a fact about
 * a transcript only the view holds.
 */
export function promotionRecordMoment(promotion: ProjectPromotionView): string | null {
  const at =
    promotion.state === 'MERGED'
      ? promotion.merged?.at ?? null
      : promotion.state === 'BLOCKED'
        ? promotion.decidedAt
        : null;
  return at !== null && !Number.isNaN(Date.parse(at)) ? at : null;
}

/** The part of the project document this card reads (M8): how far the criteria have got, and how
 *  much work the branch still has after this merge. Structural, so `ProjectDetail` satisfies it. */
export interface PromotionProjectView {
  acceptanceCriteriaItems?: Array<{ ordinal: number; satisfied?: boolean; landing?: string }>;
  tasksByStatus?: Record<string, number>;
  /** The project's open blockers, for B5's row below. */
  blockers?: { open: ProjectBlocker[] };
  /** The project's coordinator conversation: where state D's chat goes when no item has been filed
   *  for the candidate to say so itself. */
  coordinatorSessionId?: string | null;
  /** The line's settings half: whether a READY card says why it asks (one line, only while both are
   *  known and say a main line that Orbit lands). */
  integration?: { line: IntegrationLine | null; deliveryMode?: DeliveryMode } | null;
}

/** The states that ask or tell the reader something. `CHECKING` is the moment before the question
 *  exists, and the rest are candidates nothing is waiting on (§3.3). */
const DRAWN_STATES = ['READY', 'CONFIRMED', 'RECHECKING', 'MERGED', 'BLOCKED'] as const;

/** What the card's preview says under the branch. */
function stateMeta(state: ProjectPromotionView['state'], t: TranslateFn): string {
  switch (state) {
    case 'READY': return t('projects.promoteReadyMeta');
    case 'CONFIRMED': return t('projects.promoteStateConfirmed');
    case 'RECHECKING': return t('projects.promoteStateRechecking');
    case 'BLOCKED': return t('projects.promoteStateBlocked');
    case 'MERGED': return t('projects.promoteStateMerged');
    default: return state.toLowerCase();
  }
}

/** A branch as a person says it: `main`, not `refs/heads/main`. */
function shortRef(ref: string): string {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}

function shortSha(sha: string | null): string | null {
  return sha ? sha.slice(0, 7) : null;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The heading, which is the whole of what the card is at a glance (§3.3's four states). */
export function promotionHeading(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  const source = shortRef(promotion.sourceRef);
  const upstream = mainBranchName(promotion.upstreamRef);
  switch (promotion.state) {
    case 'MERGED':
      return promotion.merged?.automatic ? mergedAutomaticallyHeading(upstream, t) : mergedHeading(upstream, t);
    case 'CONFIRMED':
    case 'RECHECKING':
      if (promotion.execution?.state === 'QUEUED') return t('projects.promoteHeadingQueued', { source, branch: upstream });
      if (promotion.execution?.state !== 'RUNNING') return t('projects.promoteHeadingConfirmed', { source, branch: upstream });
      if (promotion.execution.phase === 'CHECK') return t('projects.promoteHeadingRechecking', { source, branch: upstream });
      return t('projects.promoteHeadingMerging', { source, branch: upstream });
    case 'BLOCKED':
      return t('projects.promoteHeadingBlocked', { source, branch: upstream });
    default:
      return t('projects.promoteHeadingAsk', { source, branch: upstream });
  }
}

/** Whether a check ran and ended the way it was asked to. */
function passed(check: IntegrationCheckResult): boolean {
  return !check.timedOut && check.exitCode === check.expectedExitCode;
}

/** One check, as the mock writes it: the command and what it took, after the verdict. */
function CheckLine({ check }: { check: IntegrationCheckResult }): JSX.Element {
  const { t } = useLocale();
  return (
    <>
      {' · '}
      <span className="promotion-mono">{check.command}</span>
      {' · '}
      {spanWords(checkDuration(check.durationMs), t)}
    </>
  );
}

/** An id inside a sentence, in the monospaced face. */
const MONO = { 0: (children: ReactNode) => <span className="promotion-mono">{children}</span> };

/** A row of the card's body. The key column is fixed-width, so four rows read as a table. */
function Row({ k, children }: { k: string; children: ReactNode }): JSX.Element {
  return (
    <div className="criteria-decision-kv promotion-row">
      <span className="criteria-decision-k">{k}</span>
      <span className="criteria-decision-v">{children}</span>
    </div>
  );
}

/** M8: how many of the project's stated criteria this branch has met, from the project document
 *  rather than from anything the promotion itself claims. Null when the document was not read. */
function criteriaTally(project: PromotionProjectView | null): { met: number; total: number } | null {
  const items = project?.acceptanceCriteriaItems;
  if (!items || items.length === 0) return null;
  return { met: items.filter((item) => item.satisfied === true).length, total: items.length };
}

/** "3 of 6 met on this branch — merging does not close the project", or null before the document
 *  was read: the line the sessions page's merge card carries (OrbitKit `PromotionCards.criteriaLine`). */
export function promotionCriteriaLine(project: PromotionProjectView | null, t: TranslateFn = englishT): string | null {
  const tally = criteriaTally(project);
  return tally ? t('projects.promoteCriteriaMet', { met: String(tally.met), total: String(tally.total) }) : null;
}

/** The criteria whose work this merge puts on the upstream — the ones the receipt says now read
 *  "on main". Empty when the document was not read, and then the receipt says nothing about them. */
function landingCriteria(project: PromotionProjectView | null): number[] {
  return (project?.acceptanceCriteriaItems ?? [])
    .filter((item) => item.landing === 'LANDED')
    .map((item) => item.ordinal);
}

/**
 * B5 / appendix A-Q14: the blockers a person still has to decide, on the tasks this merge would
 * bring in.
 *
 * They do not stop work reaching the project branch any more — the owner decided on 2026-09-14
 * that holding the branch for them helped nobody — so this card is where they surface instead.
 * Merging into main with one of these open is a decision about the blocker too, and the reader
 * makes it here rather than finding out afterwards.
 */
function humanBlockers(
  project: PromotionProjectView | null,
  taskIds: string[],
): ProjectBlocker[] {
  const brought = new Set(taskIds);
  return (project?.blockers?.open ?? []).filter(
    (blocker) =>
      blocker.owner === 'USER' && blocker.subjectType === 'TASK' && brought.has(blocker.subjectId),
  );
}

function openTasks(project: PromotionProjectView | null): number | null {
  const byStatus = project?.tasksByStatus;
  if (!byStatus) return null;
  return (byStatus.OPEN ?? 0) + (byStatus.IN_PROGRESS ?? 0);
}

/** State A's body: what would land, what was run, where main is, and what this does to the goal. */
function ReadyRows({
  promotion,
  project,
  now,
}: {
  promotion: ProjectPromotionView;
  project: PromotionProjectView | null;
  now: number;
}): JSX.Element {
  const { t, segments } = useLocale();
  const upstream = mainBranchName(promotion.upstreamRef);
  const tally = criteriaTally(project);
  // The blockers row reads the row's own ids rather than the titles beside them: it asks which of
  // the tasks this merge would carry are still holding somebody up, and that is the recorded set.
  const blockers = humanBlockers(project, promotion.taskIds);
  const tree = shortSha(promotion.landsTreeSha);
  const checked = shortSha(promotion.upstreamShaChecked);
  return (
    <>
      <Row k={t('sessions.approvalMergeBranch')}>
        <span className="promotion-mono">{shortRef(promotion.sourceRef)}</span>
        {promotion.commitsAhead != null
          ? ` · ${t('projects.mergeCommitsAhead', { count: promotion.commitsAhead, branch: upstream })}`
          : null}
      </Row>
      <Row k={t('projects.projectTasks')}>
        {t('projects.promoteTasksLanded', { count: String(promotion.tasks.length) })}
        <ul className="project-promotion-tasks">
          {promotion.tasks.map((task) => (
            <li key={task.taskId}>{task.title}</li>
          ))}
        </ul>
      </Row>
      <Row k={t('sessions.approvalMergeChecks')}>
        {promotion.checks.length === 0 ? (
          t('projects.promoteNoCheck')
        ) : (
          <>
            <span className="promotion-ok">{t('projects.promoteChecksPassed')}</span>
            {promotion.checks.map((check, index) => (
              <CheckLine key={`${check.name}-${index}`} check={check} />
            ))}
          </>
        )}
      </Row>
      {/* When the branch last took main in (M1), which is what the owner is being asked to move
          forward — and, for a branch that has never absorbed it, the commit the check ran against
          instead, because that is the branch's whole relationship with main so far. */}
      <Row k={upstream}>
        {promotion.upstream.syncedAt ? (
          `${t('projects.promoteSynced', { ago: cardAgo(promotion.upstream.syncedAt, now, t) })} · `
        ) : checked ? (
          <>
            {renderSegments(segments('projects.promoteCheckedAgainst', { sha: checked }), MONO)}
            {' · '}
          </>
        ) : null}
        {promotion.upstream.conflicts ? (
          <span className="promotion-bad">
            {t('projects.mergeReasonConflict', { count: promotion.conflicts.length })}
          </span>
        ) : (
          <span className="promotion-ok">{t('projects.mergeNoConflicts')}</span>
        )}
      </Row>
      {tally ? <Row k={t('sessions.approvalMergeCriteria')}>{promotionCriteriaLine(project, t)}</Row> : null}
      {blockers.length > 0 ? (
        <Row k={t('projects.projectBlockers')}>
          <span className="promotion-warn">{t('projects.promoteBlockersOpen', { count: blockers.length })}</span>
          {` — ${t('projects.promoteBlockersDecidedToo')}`}
          <ul className="project-promotion-blockers">
            {blockers.map((blocker) => (
              <li key={blocker.id}>
                {[blockerHeadline(blocker, t).title, blocker.subjectTitle].filter(Boolean).join(' · ')}
              </li>
            ))}
          </ul>
        </Row>
      ) : null}
      <Row k={t('sessions.approvalMergeLands')}>
        {tree ? (
          <>
            {renderSegments(segments('projects.promoteTestedTree', { sha: tree }), MONO)}
            {' · '}
          </>
        ) : null}
        {promotion.landsAs === 'MERGE_COMMIT' ? t('projects.promoteAsMergeCommit') : t('projects.promoteFastForward')}
        {promotion.filesChanged != null ? ` · ${t('projects.checkoutFiles', { count: promotion.filesChanged })}` : null}
      </Row>
    </>
  );
}

/** State B's body: why it is still going, and that the reader is not the one it is waiting for. */
function MergingRows({ promotion, now }: { promotion: ProjectPromotionView; now: number }): JSX.Element {
  const { t } = useLocale();
  const upstream = mainBranchName(promotion.upstreamRef);
  const execution = promotion.execution;
  const running = execution?.state === 'RUNNING';
  const rechecking = running && execution.phase === 'CHECK';
  // The re-check's own numbers when the server has them, and what the row already carried when it
  // does not: a promotion re-checked before the platform counted anything still says how long it
  // has been running rather than going silent.
  const startedAt = promotion.recheck?.startedAt ?? promotion.recheckedAt;
  const since = startedAt ? spanWords(formatSpan(now - Date.parse(startedAt)), t) : null;
  const movedBy = promotion.recheck?.upstreamMovedBy ?? null;
  const typical = promotion.recheck?.typicalMs ?? null;
  const phaseStatus = (): string => {
    switch (execution?.phase) {
      case 'FETCH': return t('projects.mergeStatusFetching');
      case 'MAIN_SYNC': return t('projects.mergeStatusSyncing');
      case 'REBASE': return t('projects.mergeStatusRebasing');
      case 'MERGE': return t('projects.mergeStatusPreparing');
      case 'VERIFY': return t('projects.mergeStatusVerifying');
      case 'PUSH': return t('projects.mergeStatusPublishing', { branch: upstream });
      case 'OBSERVE': return t('projects.promoteStatusObserving');
      default: return t('projects.mergeStatusStarting');
    }
  };
  const recheckStatus = (): string => {
    const status = promotion.state !== 'RECHECKING'
      ? t('projects.mergeStatusRechecking')
      : movedBy != null
        ? t('projects.promoteStatusMovedBy', { branch: upstream, count: movedBy })
        : t('projects.mergeStatusMovedRechecking', { branch: upstream });
    if (!since) return status;
    return status + (typical != null
      ? t('projects.promoteElapsedOf', { span: since, typical: spanWords(formatSpan(typical), t) })
      : t('projects.promoteElapsed', { span: since }));
  };
  return (
    <>
      <Row k={t('sessions.approvalMergeStatus')}>
        {running && <span className="promotion-spin" aria-hidden="true" />}
        {execution?.state === 'QUEUED'
          ? t('projects.mergeStatusQueued', { branch: upstream })
          : !running
            ? t('projects.mergeStatusWaiting')
            : rechecking ? recheckStatus() : phaseStatus()}
      </Row>
      <Row k={t('projects.projectWhoYou')}>{t('projects.promoteNothingToDo')}</Row>
    </>
  );
}

/**
 * State C's body: the commit, what is on main because of it, and what the branch still owes.
 *
 * A merge Orbit made by itself also says how to take it back. The owner watched a pressed
 * merge happen and chose it; this one happened without them, and a receipt for a change to main
 * nobody was asked about owes them the one command that undoes it (`git revert -m 1 <merge>`).
 */
function MergedRows({
  promotion,
  project,
  now,
}: {
  promotion: ProjectPromotionView;
  project: PromotionProjectView | null;
  now: number;
}): JSX.Element | null {
  const { t } = useLocale();
  const merged = promotion.merged;
  if (!merged) return null;
  const source = shortRef(promotion.sourceRef);
  const ordinals = landingCriteria(project);
  const open = openTasks(project);
  return (
    <>
      <Row k={t('sessions.approvalMergeCommit')}>
        <span className="promotion-mono">{shortSha(merged.sha)}</span>
        {` · ${t('projects.promoteMergeOf', { source })} · ${
          merged.automatic ? t('projects.promoteByOrbit') : t('projects.mergeByYou')
        } · ${cardAgo(merged.at, now, t)}`}
      </Row>
      <Row k={t('projects.promoteNowOn', { branch: mainBranchName(promotion.upstreamRef) })}>
        {t('projects.mergeTaskCount', { count: promotion.taskIds.length })}
        {ordinals.length > 0
          ? ` · ${t('projects.promoteCriteriaShow', {
              count: ordinals.length,
              ordinals: ordinals.join(t('sessions.ownerRequestListSeparator')),
              branch: mainBranchName(promotion.upstreamRef),
            })}`
          : null}
        {/* By name: a count says how much went onto main, not what. */}
        {(promotion.tasks ?? []).length > 0 ? (
          <ul className="project-promotion-tasks">
            {promotion.tasks.map((task) => (
              <li key={task.taskId}>{task.title}</li>
            ))}
          </ul>
        ) : null}
      </Row>
      {merged.automatic && merged.revert ? (
        <Row k={t('common.undo')}>
          <span className="promotion-mono">{merged.revert}</span>
        </Row>
      ) : null}
      <Row k={t('projects.promoteNextLabel')}>
        {open == null
          ? t('projects.promoteKeepsGoing', { source })
          : open > 0
            ? t('projects.promoteKeepsGoingOpen', { source, count: open })
            : t('projects.promoteNoOpenTasks', { source })}
      </Row>
    </>
  );
}

/**
 * State D's body: why it cannot merge, and what happens when whoever has it is done — or when they
 * are not. Who has it is NOT a row here any more: it is on the press (`resolvingPress`), which is
 * the thing the reader looks at, and saying it twice was the whole of what this card got wrong.
 * The "when" still comes from the exception item, which is where the platform records whose
 * problem this is; a card without one says the reason and stops.
 */
function BlockedRows({
  promotion,
  item,
  landings,
  now,
}: {
  promotion: ProjectPromotionView;
  item: ProjectOpenItemRow | null;
  /** The landings the project's own line has in flight, for WHO is in front of this merge. */
  landings: readonly ProjectLandTask[] | null;
  now: number;
}): JSX.Element {
  const { t, segments } = useLocale();
  const inFront = promotionBlockedBy(promotion, landings, t);
  const upstream = mainBranchName(promotion.upstreamRef);
  const failed = promotion.checks.filter((check) => !passed(check));
  const escalatesIn =
    item?.escalateAt != null ? Date.parse(item.escalateAt) - now : null;
  return (
    <>
      <Row k={t('sessions.subagentWhy')}>
        {/* The job's own reason first (0409): nothing to merge, and an error before any check, both
            leave no checks and no conflicts behind, which read as a build that failed. */}
        {promotion.blockedReason === 'ALREADY_LANDED' ? (
          <span className="promotion-bad">
            {t('projects.promoteNothingToMerge', { source: shortRef(promotion.sourceRef), branch: upstream })}
          </span>
        ) : promotion.blockedReason === 'ERROR' ? (
          <span className="promotion-bad">{t('projects.promoteStoppedOnError')}</span>
        ) : promotion.conflicts.length > 0 ? (
          <>
            {renderSegments(
              segments('projects.promoteConflicts', { count: promotion.conflicts.length, branch: upstream }),
              { 0: (children) => <span className="promotion-bad">{children}</span> },
            )}
            {promotion.conflicts.map((path, index) => (
              <span key={path}>
                {index > 0 ? t('sessions.ownerRequestListSeparator') : null}
                <span className="promotion-mono">{path}</span>
              </span>
            ))}
          </>
        ) : failed.length > 0 ? (
          <>
            <span className="promotion-bad">{t('projects.promoteChecksFailed')}</span>
            {failed.map((check, index) => (
              <CheckLine key={`${check.name}-${index}`} check={check} />
            ))}
          </>
        ) : (
          <span className="promotion-bad">
            {t('projects.promoteTreeNotBuilt', { branch: upstream })}
          </span>
        )}
      </Row>
      {/* Who is in front of it, when the project's own line is busy: the landing holding this
          branch, and — in that landing's own `blockingReason` — what is holding IT. Absent when
          the line is doing nothing on these branches. */}
      {inFront ? <Row k={t('projects.mergeBlockedBy')}>{inFront}</Row> : null}
      <Row k={t('projects.promoteThenLabel')}>
        {t('projects.promoteThen', { source: shortRef(promotion.sourceRef), branch: upstream })}
        {escalatesIn != null && escalatesIn > 0
          ? ` · ${t('projects.promoteGoesToYouAfter', { span: spanWords(formatSpan(escalatesIn), t) })}`
          : item?.assignee === 'COORDINATOR'
            ? ` · ${t('projects.promoteGoesToYouLate')}`
            : null}
      </Row>
    </>
  );
}

/** State D's `Why` row in words, for a chat about the candidate: the same answers, in the same
 *  order, that `BlockedRows` draws. */
function blockedWhy(promotion: ProjectPromotionView): string {
  const upstream = mainBranchName(promotion.upstreamRef);
  if (promotion.blockedReason === 'ALREADY_LANDED') {
    return `nothing to merge — ${shortRef(promotion.sourceRef)} is already on ${upstream}`;
  }
  if (promotion.blockedReason === 'ERROR') return 'the merge stopped on an error — no check failed';
  if (promotion.conflicts.length > 0) {
    return `${plural(promotion.conflicts.length, 'file')} conflict with ${upstream} after syncing: `
      + promotion.conflicts.join(', ');
  }
  const failed = promotion.checks.filter((check) => !passed(check));
  if (failed.length > 0) {
    const verdict = (check: IntegrationCheckResult): string =>
      check.timedOut ? 'timed out' : `exit ${check.exitCode ?? '?'}`;
    return 'checks failed on the combined tree: '
      + failed.map((check) => `${check.command} · ${verdict(check)}`).join('; ');
  }
  return `the combined tree could not be built on ${upstream}`;
}

/** What the composer's bar says once state D's "Chat about this" armed it. */
export function promotionChatBanner(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  return t('projects.promoteChatBanner', { heading: promotionHeading(promotion, t) });
}

/**
 * What state D's "Chat about this" carries ahead of the reader's message: the project, the merge
 * and why it cannot happen, the exception item holding it, and where that item's handling stands —
 * the same facts the card draws, because the conversation that reads them may not have this
 * candidate in front of it. With the ids, so an answer about a candidate the branch has since moved
 * past can be told apart from one about this one.
 *
 * It describes; it confirms nothing. Merging into main stays the owner's press on this card.
 */
export function promotionChatContext({
  projectTitle,
  projectId,
  promotion,
  item,
  now,
}: {
  projectTitle: string | null;
  projectId: string;
  promotion: ProjectPromotionView;
  item: ProjectOpenItemRow | null;
  now: number;
}): string {
  const source = shortRef(promotion.sourceRef);
  const upstream = mainBranchName(promotion.upstreamRef);
  const ids = [
    `project ${projectId}`,
    `promotion ${promotion.promotionId}`,
    ...(item ? [`open item ${item.itemId}`] : []),
    ...(promotion.decidedAt ? [`blocked at ${promotion.decidedAt}`] : []),
  ];
  return [
    `About the merge of ${source} into ${upstream}${projectTitle ? ` in “${projectTitle}”` : ''}, `
      + 'which can’t happen yet:',
    '',
    `Why: ${blockedWhy(promotion)}`,
    ...(item ? [`Exception: ${item.title}${item.detailLine ? ` — ${item.detailLine}` : ''}`] : []),
    `Where it stands: ${
      item ? itemStandingLine(item, now, upstream) : 'no exception item has been filed for it yet'
    }`,
    '',
    `(${ids.join(' · ')})`,
  ].join('\n');
}

/**
 * The exception item holding a candidate, off the project's open items: `undefined` while that read
 * has not come back, `null` when it has and no item names the candidate — nobody holds it.
 */
export function promotionItem(
  items: Pick<ProjectOpenItemsView, 'needsYou' | 'withCoordinator'> | undefined,
  promotionId: string,
): ProjectOpenItemRow | null | undefined {
  if (!items) return undefined;
  return [...(items.needsYou ?? []), ...(items.withCoordinator ?? [])]
    .find((row) => row.promotionId === promotionId) ?? null;
}

/**
 * State D's press: who has the branch and how long they have had it, which is the sentence the
 * body's `Who` row used to carry, and whether the mark over it turns.
 *
 * The mark is `.promotion-spin`, the card's one moving part, and it says somebody else is working
 * on the branch — so it is drawn over the coordinator's sentence and not over the reader's own,
 * which is waiting on them rather than on anybody. A card whose item has not been read
 * (`undefined`) says who state D means and stops, exactly as the row did without one: the wait is
 * the item's to know. One whose project's items were read with none holding it (`null`) has
 * nobody to name, and has no press: on 2026-10-09 it said "Coordinator is resolving it", mark
 * turning, about work the coordinator had closed as already on main.
 */
export function resolvingPress(
  item: ProjectOpenItemRow | null | undefined,
  now: number,
  t: TranslateFn = englishT,
): { label: string; spinning: boolean } | null {
  if (item === null) return null;
  const waited = item ? spanWords(formatSpan(now - Date.parse(item.waitingSince)), t) : null;
  if (item && item.assignee !== 'COORDINATOR') {
    return { label: `${t('projects.promoteYours')}${waited ? ` · ${t('projects.promoteWaiting', { span: waited })}` : ''}`, spinning: false };
  }
  return { label: `${t('projects.promoteResolving')}${waited ? ` · ${waited}` : ''}`, spinning: true };
}

/**
 * A merge's one line in the coordinator conversation (owner decision 2026-10-06): the card lives on
 * the project's sessions view, and the conversation keeps where each moment happened. The line says
 * the card's own state in a few words (`promotionEventLine`), orange only while it waits on the
 * reader, and opens the full card as its review.
 */
export function PromotionLineContent({
  text,
  action = null,
}: {
  text: string;
  action?: string | null;
}): JSX.Element {
  return (
    <>
      <span className="promotion-line-text">{text}</span>
      {action ? <span className="promotion-line-action">{`· ${action}`}</span> : null}
      <span className="promotion-line-chev" aria-hidden="true">›</span>
    </>
  );
}

/** `POST /projects/:id/promotions/:promotionId/{confirm|decline|cancel}` — the owner's three doors
 *  (§3.4 M-F3). The confirmation names the SHA the card was drawn from, so a candidate the branch
 *  has moved past is refused rather than merged as whatever is on the branch now. */
export function decidePromotion(
  projectId: string,
  promotionId: string,
  door: 'confirm' | 'decline' | 'cancel',
  body: Record<string, unknown>,
): Promise<ProjectPromotionView> {
  return api<ProjectPromotionView>(
    `/projects/${encodeURIComponent(projectId)}/promotions/${encodeURIComponent(promotionId)}/${door}`,
    { method: 'POST', body },
  );
}

/**
 * The card, for a candidate that is asking or telling somebody something.
 *
 * Takes the promotion, the item and the project rather than reading them, so that the project page
 * and the coordinator's conversation can hand it what they already have — and so a test can draw
 * all four states without a server.
 */
export function ProjectPromotionCard({
  projectId,
  promotion,
  item,
  project,
  landings = null,
  now,
  onChat,
  asLine = false,
  bare = false,
}: {
  projectId: string;
  promotion: ProjectPromotionView;
  /** The exception item holding a BLOCKED candidate (`promotionItem`): undefined while the
   *  project's items have not been read, null when they have and none holds it. */
  item: ProjectOpenItemRow | null | undefined;
  /** The project's current landings, for the row that says what is in front of a blocked candidate
   *  (`promotionBlockedBy`). Null where the host has not read them. */
  landings?: readonly ProjectLandTask[] | null;
  /** The project document, for the criteria tally (M8). Null when it has not been read. */
  project: PromotionProjectView | null;
  /** Passed in so a test reads a fixed clock; the hosts give it `Date.now()`. */
  now: number;
  /** State D's "Chat about this" into the host's own composer — given by the coordinator
   *  conversation, which is where the chat is held. Without it the press opens that conversation. */
  onChat?: (subject: CoordinatorChatSubject) => void;
  /** Drawn as its one line on every width, the card itself the review it opens: how the
   *  coordinator conversation draws it now that its home is the project's sessions view. */
  asLine?: boolean;
  /** The card alone, with no preview or review of its own — for a host that already put it in one. */
  bare?: boolean;
}): JSX.Element | null {
  const { t } = useLocale();
  const qc = useQueryClient();
  const [reviewOpen, setReviewOpen] = useState(false);
  const navigate = useNavigate();
  const narrow = useIsMobile();
  const decide = useMutation({
    mutationFn: (door: 'confirm' | 'decline' | 'cancel') =>
      decidePromotion(projectId, promotion.promotionId, door, {
        ...(door === 'confirm' ? { sourceSha: promotion.sourceSha } : {}),
      }),
    // Merged, declined or refused, everything this card is drawn from is re-read: the candidate
    // itself, the item that was holding it, and the project whose criteria have just moved.
    // Returned rather than fired off, so the press stays in flight until the candidate has been
    // re-read: until then it still says READY, and its button and keys would come back lit.
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: projectPromotionQuery(projectId).queryKey }),
        qc.invalidateQueries({ queryKey: projectOpenItemsQuery(projectId).queryKey }),
        qc.invalidateQueries({ queryKey: ['project', projectId] }),
      ]),
  });
  // ⌘/Ctrl + Enter is `Merge to main` while this card is asking and is the highest card asking
  // (`CardHotkey.ts`) — the chord rather than the bare key, because this press changes main.
  const anchor = useRef<HTMLDivElement>(null);
  const keys = useCardKeyClaim(
    (bare || !(narrow || asLine) || reviewOpen) && promotion.state === 'READY' && !decide.isPending,
    anchor,
  );
  useApproveHotkey(keys, () => decide.mutate('confirm'), { anchor });

  if (!DRAWN_STATES.includes(promotion.state as (typeof DRAWN_STATES)[number])) return null;

  const merged = promotion.state === 'MERGED';
  const merging = promotion.state === 'CONFIRMED' || promotion.state === 'RECHECKING';
  const blocked = promotion.state === 'BLOCKED';
  // D's press says who has the branch, and the body's rows no longer repeat it (`BlockedRows`).
  const resolving = resolvingPress(item, now, t);
  // D's chat: the item's, as the server decided it — where the conversation is and whether it can
  // be had — or, with no item filed yet, the project's own coordinator conversation. A host with a
  // composer of its own can always take the message; one without has to know where to send it.
  const chat = item ? itemChat(item) : null;
  const coordinator =
    chat?.sessionId ?? item?.delivery.sessionId ?? project?.coordinatorSessionId ?? null;
  const chatRefusal = chat?.refusal ?? (!onChat && !coordinator ? 'NO_COORDINATOR' : null);
  const chatSubject: CoordinatorChatSubject = { kind: 'promotion', promotion, item: item ?? null };
  const chatAbout = (): void => {
    if (chatRefusal != null) return;
    setReviewOpen(false);
    if (onChat) onChat(chatSubject);
    else if (coordinator) navigate(coordinatorChatPath(coordinator, chatSubject));
  };

  const line = promotionEventLine(promotion, t);
  // Why this card asks: the project lands directly on main and Orbit lands its work. Said only while
  // both of those facts are known.
  const asksBecauseMain = promotion.state === 'READY'
    && project?.integration?.line === 'MAIN'
    && project.integration.deliveryMode === 'PLATFORM';
  const letTheAgentPush = (): void => {
    setReviewOpen(false);
    // How it runs is on the project page: there it is brought into view; anywhere else the page is
    // opened at it.
    if (!revealRunDelivery()) navigate(`/projects/${encodeId(projectId)}#${RUN_DELIVERY_ANCHOR}`);
  };
  const card = (
    <div
      ref={anchor}
      className={`approval-card criteria-decision project-promotion is-${promotion.state.toLowerCase()}`}
      id={merged && !bare ? `promotion-${promotion.promotionId}` : undefined}
      data-state={promotion.state}
    >
      <div className="approval-head project-promotion-head">
        <span className="criteria-decision-heading">{promotionHeading(promotion, t)}</span>
        <Tooltip content={t('projects.projectFromOrbitTitle')} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className={`criteria-provenance${merged ? ' prov-neutral' : ''}`}>
            {t('projects.projectFromOrbit')}
          </span>
        </Tooltip>
      </div>
      <div className="approval-body is-plan project-promotion-body">
        {merged ? (
          <MergedRows promotion={promotion} project={project} now={now} />
        ) : merging ? (
          <MergingRows promotion={promotion} now={now} />
        ) : blocked ? (
          <BlockedRows promotion={promotion} item={item ?? null} landings={landings} now={now} />
        ) : (
          <ReadyRows promotion={promotion} project={project} now={now} />
        )}
      </div>
      {asksBecauseMain ? (
        <div className="project-promotion-reason">
          <div>{promotionAsksBecauseMain(mainBranchName(promotion.upstreamRef), t)}</div>
          <Button variant="link" size="small" className="project-promotion-reason-link" onClick={letTheAgentPush}>
            {t('projects.promoteLetAgentPush')}
          </Button>
        </div>
      ) : null}
      {decide.isError ? (
        <Alert
          type="error"
          className="project-promotion-error"
          title={t('projects.promoteNotMerged', { source: shortRef(promotion.sourceRef) })}
          description={(decide.error as Error).message}
        />
      ) : null}
      {/* A receipt asks for nothing, so it has no action row at all. */}
      {merged ? null : (
        <CardActions
          className={`approval-actions project-promotion-actions${
            blocked && chatRefusal != null ? ' has-chat-refusal' : ''
          }`}
        >
          {/* A blocked candidate nobody holds has nobody to name, so it has no press at all. */}
          {blocked && resolving === null ? null : (
            <CardActionButton
              tone="primary"
              // The one rule `CardAction` exists for: a press that the door would refuse — a merge
              // while the tree is blocked, or one already under way — is disabled, never lit. A
              // blocked one is disabled AND says who has the branch instead, so a grey button reads
              // as a state rather than as a refusal (`resolvingPress`).
              disabled={merging || blocked || decide.isPending}
              onClick={() => decide.mutate('confirm')}
            >
              {merging ? (
                promotion.execution?.state === 'QUEUED' ? t('sessions.displayQueued')
                  : promotion.execution?.state !== 'RUNNING' ? t('sessions.ownerRequestConfirmed')
                    : promotion.execution.phase === 'CHECK' ? t('projects.promoteRechecking') : t('sessions.transcriptBandMerging')
              ) : blocked && resolving ? (
                <>
                  {resolving.spinning ? (
                    <span className="promotion-spin" aria-hidden="true" />
                  ) : null}
                  {resolving.label}
                </>
              ) : (
                <>
                  {mergeTo(mainBranchName(promotion.upstreamRef), t)}
                  {keys && <span className="approval-kbd">{SHORTCUT_HINT}</span>}
                </>
              )}
            </CardActionButton>
          )}
          {merging ? (
            <CardActionButton disabled={decide.isPending || promotion.execution?.phase === 'PUSH'} onClick={() => decide.mutate('cancel')}>
              {t('common.cancel')}
            </CardActionButton>
          ) : blocked ? (
            // What a candidate that cannot merge still offers: the conversation about it. A message,
            // not a door — the merge stays the disabled press beside it, and the doors on the item
            // stay where they were.
            <CardActionButton disabled={chatRefusal != null} onClick={chatAbout}>
              {t('sessions.ownerRequestChat')}
            </CardActionButton>
          ) : (
            <CardActionButton disabled={decide.isPending} onClick={() => decide.mutate('decline')}>
              {t('sessions.ownerRequestNotNow')}
            </CardActionButton>
          )}
          {/* Where its handling is shown: in the conversation that handles it, the item's own card
              there; anywhere else, that conversation. */}
          {blocked && onChat && item ? (
            <a
              className="project-promotion-link"
              href={`#open-item-${item.itemId}`}
              onClick={(event) => {
                // The candidate is read in its review: that gives way, and the item's card is brought
                // into view the way the pinned line brings it.
                event.preventDefault();
                setReviewOpen(false);
                revealOpenItemCard(item.itemId);
              }}
            >
              {t('projects.promoteSeeException')}
            </a>
          ) : blocked && !onChat && coordinator ? (
            <Link
              className="project-promotion-link"
              to={`/sessions/${encodeURIComponent(encodeId(coordinator))}`}
            >
              {t('projects.projectOpenCoordinator')}
            </Link>
          ) : null}
          {blocked && chatRefusal != null ? (
            <span className="project-promotion-chat-refusal">{chatRefusalLabel(chatRefusal, t)}</span>
          ) : null}
          {/* Only on the card that is asking: "asked 2h ago" under a card that is merging, or that
              cannot merge, would be timing a question nobody is being asked. */}
          {promotion.askedAt && promotion.state === 'READY' ? (
            <span className="project-promotion-asked">{t('projects.mergeAsked', { ago: cardAgo(promotion.askedAt, now, t) })}</span>
          ) : null}
        </CardActions>
      )}
    </div>
  );
  if (bare) return card;
  return (
    <ReviewCard enabled={!merged} title={promotionHeading(promotion, t)}
      summary={shortRef(promotion.sourceRef)} meta={stateMeta(promotion.state, t)}
      id={`promotion-${promotion.promotionId}`} open={reviewOpen} onOpenChange={setReviewOpen}
      preview={asLine ? {
        className: `promotion-line is-${line.tone}`,
        content: <PromotionLineContent text={line.text} action={line.tone === 'needsYou' ? t('projects.mergeReview') : null} />,
      } : undefined}>
      {card}
    </ReviewCard>
  );
}

/**
 * This project's merge card, wherever the owner is: under the project page's Open items, and in the
 * coordinator's own conversation (§7.5).
 *
 * Reads nothing without a project — an ordinary session coordinates none — and draws nothing while
 * no candidate is asking or telling anything, so neither host has to know whether there is one.
 *
 * `drawRecords` is the one thing the two hosts disagree about. What a candidate that already has a
 * moment is — a merge that happened, a candidate a check blocked — is a RECORD, and the
 * conversation draws each where it happened instead, anchored by `decisionReceiptAnchor`
 * (`ProjectPromotionReceipt`, and the card itself for a blocked one): held here as well they sat at
 * the bottom of the pane for the life of the project, under every later message and in
 * conversations started long afterwards, and once the branch was offered again this same strip
 * described a different merge in the same place. The project page has no transcript to draw a
 * moment into, so it keeps them where they always were — beside the branch they are about.
 */
export function ProjectPromotion({
  projectId,
  now = Date.now(),
  drawRecords = true,
  onChat,
  asLine = false,
  bare = false,
}: {
  projectId: string | null | undefined;
  now?: number;
  /** Whether a candidate this project already has a moment for is drawn HERE. See this function's
   *  own note. */
  drawRecords?: boolean;
  /** State D's "Chat about this" into the host's composer (`ProjectPromotionCard`). */
  onChat?: (subject: CoordinatorChatSubject) => void;
  /** `ProjectPromotionCard`'s two ways of being drawn somewhere other than the project page. */
  asLine?: boolean;
  bare?: boolean;
}): JSX.Element | null {
  // No event says when a merge check ends, so a candidate being checked or merged is read on its own
  // cadence; otherwise the card follows the stream (listBudget).
  const promotion = useQuery({
    ...projectPromotionQuery(projectId ?? ''),
    enabled: Boolean(projectId),
    refetchInterval: pollWhileInFlight(20_000, (query) => promotionInFlight(query.state.data)),
  });
  const items = useQuery({
    ...projectOpenItemsQuery(projectId ?? ''),
    enabled: Boolean(projectId),
    refetchInterval: streamPoll(20_000),
  });
  const project = useQuery({
    queryKey: ['project', projectId],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<PromotionProjectView>(`/projects/${encodeURIComponent(projectId!)}`),
    enabled: Boolean(projectId),
  });
  // What the project's line is landing, read only while that is worth saying: a blocked candidate
  // names the landing in front of it, and the three states that are not blocked have nothing to
  // look past.
  const blocked = promotion.data?.state === 'BLOCKED';
  const integration = useProjectIntegration(projectId ?? '', blocked);
  const current = promotion.data;
  if (!projectId || !current) return null;
  // A candidate with a moment is drawn by the transcript, and one whose stamp nothing can read
  // stays here rather than going nowhere (`promotionRecordMoment`).
  if (!drawRecords && promotionRecordMoment(current) !== null) return null;
  return (
    <ProjectPromotionCard
      projectId={projectId}
      promotion={current}
      item={promotionItem(items.data, current.promotionId)}
      project={project.data ?? null}
      landings={integration.data?.landTasks ?? null}
      now={now}
      onChat={onChat}
      asLine={asLine}
      bare={bare}
    />
  );
}

/**
 * The record a merge leaves, drawn where it happened: which commit it put on main, which branch it
 * came from, and the tasks it carried.
 *
 * A RECORD IS NOT A QUESTION, so it is not the card the strip draws: no press is on it, and where it
 * lands is the caller's — `WorkspaceView` anchors it at `merged.at` with `decisionReceiptAnchor`,
 * the rule the criteria, evidence, owner and settlement receipts beside it are drawn by, and a
 * moment older than every event the client holds leads at the HEAD of the window — nothing is
 * drawn at the tail, and nothing is dropped (`decisionReceiptAnchor`).
 *
 * WHAT IT SAYS IS THE MERGE'S OWN, read off the terminal row. The two rows the live card adds about
 * where the branch stands NOW — how many criteria read "on main", how many tasks are still open —
 * are deliberately not here: they are readings of the present (`project={null}` is that choice,
 * made once rather than at every call site), and a record that re-reads the present is a record that
 * says something different every time somebody scrolls past it.
 */
export function ProjectPromotionReceipt({
  promotion,
  now = Date.now(),
  asLine = false,
}: {
  promotion: ProjectPromotionView;
  /** Passed in so a test reads a fixed clock; the hosts give it `Date.now()`. */
  now?: number;
  /** One line where the merge happened, the record the review it opens: how the coordinator
   *  conversation draws it (owner decision 2026-10-06). */
  asLine?: boolean;
}): JSX.Element | null {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  if (promotion.state !== 'MERGED' || !promotion.merged) return null;
  const record = (
    <div
      className="approval-card project-promotion is-merged project-promotion-receipt"
      id={asLine ? undefined : `promotion-receipt-${promotion.promotionId}`}
      data-state={promotion.state}
    >
      <div className="approval-head project-promotion-head">
        <span className="criteria-decision-heading">{promotionHeading(promotion, t)}</span>
        <Tooltip content={t('projects.projectFromOrbitTitle')} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="criteria-provenance prov-neutral">
            {t('projects.projectFromOrbit')}
          </span>
        </Tooltip>
      </div>
      <div className="approval-body is-plan project-promotion-body">
        <MergedRows promotion={promotion} project={null} now={now} />
      </div>
    </div>
  );
  if (!asLine) return record;
  return (
    <ReviewCard title={promotionHeading(promotion, t)} summary={shortRef(promotion.sourceRef)}
      id={`promotion-receipt-${promotion.promotionId}`} open={open} onOpenChange={setOpen}
      preview={{
        className: 'promotion-line is-receipt',
        content: <PromotionLineContent text={promotionReceiptLine(promotion, t)} />,
      }}>
      {record}
    </ReviewCard>
  );
}
