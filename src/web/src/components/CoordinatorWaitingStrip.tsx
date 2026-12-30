import { useState } from 'react';
import { ExclamationCircleFilled, PauseCircleFilled } from '@ant-design/icons';
import {
  t as englishT,
  type CoordinatorHandoffSuccessor,
  type createTranslator,
  type MessageKey,
  type ProjectOpenItemRow,
} from '@orbit/shared';
import type { EngineChoice } from '../lib/sessionProviderChoices';
import { AppLink } from './AppLink';
import { type FailedSuccessorModel, SuccessorPicker } from './CoordinatorHandoff';
import type { PendingDecisionRow } from './DecisionRail';
import { routeId } from '../lib/idCodec';
import { useLocale } from '../lib/locale';
import { elapsedLabel } from '../lib/projectAttention';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** What each kind of waiting item is called. An item of any other kind is an exception. */
const KIND_LABELS = {
  TASK_FAILED: 'projects.projectItemTaskFailed',
  CHECK_UNAVAILABLE: 'projects.projectItemCheckUnavailable',
  INTEGRATION_CONFLICT: 'projects.projectBlockerMergeConflict',
  INTEGRATION_CHECK_FAILED: 'projects.landingFixCheckFailed',
  INTEGRATION_ERROR: 'projects.landingTaskError',
  DELIVERY_REVIEW: 'projects.projectKindDeliveryReview',
  LANDING_UNOBSERVED: 'projects.landingCheckLabel',
  EVIDENCE_UNDECIDED: 'projects.coordWaitEvidence',
  EVIDENCE: 'projects.coordWaitEvidence',
} as const satisfies Record<string, MessageKey>;

/**
 * Copy for the coordinator recovery & waiting-items strip rendered above the composer when a
 * project's coordinator is unavailable (`failed` with no auto-retry armed, or paused for
 * `COORDINATOR_ENDED`). The OrbitKit / Android copy-parity tests hold every client to these keys.
 */
export const coordinatorWaitingCopy = (t: TranslateFn) => ({
  failedTitle: (count: number, hasEvidence: boolean): string => {
    if (count <= 0) return t('sessions.projectCoordinatorFailed');
    return hasEvidence ? t('projects.coordWaitItems', { count }) : t('projects.coordWaitExceptions', { count });
  },
  failedHint: (count: number): string =>
    count <= 0 ? t('projects.coordWaitResumeHint') : t('projects.coordWaitHeldHint', { count }),
  endedTitle: (count: number): string =>
    count <= 0 ? t('projects.coordWaitPaused') : t('projects.coordWaitPausedItems', { count }),
  endedHint: (count: number): string =>
    count <= 0 ? t('projects.coordWaitResumeHint') : t('projects.coordWaitDeliverHint', { count }),
  resumeCoordinator: t('projects.coordWaitResume'),
  resumingCoordinator: t('sessions.consoleMergeResuming'),
  startNewCoordinator: t('sessions.composerNewCoordinator'),
  startingCoordinator: t('projects.projectChangeStarting'),
  replaceConfirmText: t('projects.coordWaitReplaceConfirm'),
  replaceConfirmAction: t('projects.coordWaitReplaceGo'),
  cancel: t('common.cancel'),
  show: t('projects.landingReviewShow'),
  hide: t('projects.landingReviewHide'),
  taskLink: t('projects.coordWaitTask'),
  evidenceTitle: (title: string, revision: string): string => t('projects.coordWaitEvidenceTitle', { title, revision }),
  kindLabel: (kind: string): string => t(KIND_LABELS[kind as keyof typeof KIND_LABELS] ?? 'projects.coordWaitException'),
});

/** {@link coordinatorWaitingCopy} in English. */
export const COORDINATOR_WAITING_COPY = coordinatorWaitingCopy(englishT);

export type CoordinatorWaitingMode = 'failed' | 'ended';

export interface CoordinatorWaitingEntry {
  key: string;
  kindLabel: string;
  title: string;
  waitingSince: string | null;
  taskId: string | null;
  isEvidence: boolean;
}

/** Combine coordinator-held exception items and waiting evidence revisions, oldest first. */
export function buildCoordinatorWaitingEntries(
  openItems: readonly ProjectOpenItemRow[] | null | undefined,
  waitingEvidence: readonly PendingDecisionRow[] | null | undefined,
  now = Date.now(),
  t: TranslateFn = englishT,
): CoordinatorWaitingEntry[] {
  const copy = coordinatorWaitingCopy(t);
  const entries: CoordinatorWaitingEntry[] = [];
  for (const row of openItems ?? []) {
    entries.push({
      key: `item:${row.itemId}`,
      kindLabel: copy.kindLabel(row.kind),
      title: row.title,
      waitingSince: row.waitingSince ?? null,
      taskId: row.taskId ?? null,
      isEvidence: row.kind === 'EVIDENCE_UNDECIDED',
    });
  }
  for (const row of waitingEvidence ?? []) {
    const since = row.submittedAt
      ?? (Number.isFinite(row.ageSeconds) ? new Date(now - Math.max(0, row.ageSeconds) * 1000).toISOString() : null);
    entries.push({
      key: `evidence:${row.taskId}:${row.evidenceRevision}`,
      kindLabel: copy.kindLabel('EVIDENCE'),
      title: copy.evidenceTitle(row.title, row.evidenceRevision),
      waitingSince: since,
      taskId: row.taskId,
      isEvidence: true,
    });
  }
  entries.sort((a, b) => {
    const ta = a.waitingSince ? Date.parse(a.waitingSince) : Number.POSITIVE_INFINITY;
    const tb = b.waitingSince ? Date.parse(b.waitingSince) : Number.POSITIVE_INFINITY;
    if (ta !== tb) return ta - tb;
    return a.key.localeCompare(b.key);
  });
  return entries;
}

/**
 * Pinned recovery & waiting-items strip in the composer band for a coordinator session that cannot
 * currently receive work: either its last turn failed with no auto-retry armed (shown even with 0
 * waiting items so the owner has direct Resume / Start-new controls) or its project is paused
 * because the coordinator conversation ended (`COORDINATOR_ENDED`).
 *
 * Coordinator-owned waiting items stay read-only: recovering or replacing the coordinator delivers
 * them automatically.
 */
export function CoordinatorWaitingStrip({
  mode,
  entries,
  now = Date.now(),
  onResumeCoordinator,
  resumingCoordinator = false,
  onStartNewCoordinator,
  startingCoordinator = false,
  engines,
  failedModel,
  confirmReplace = true,
}: {
  mode: CoordinatorWaitingMode;
  entries: readonly CoordinatorWaitingEntry[];
  now?: number;
  onResumeCoordinator?: () => void;
  resumingCoordinator?: boolean;
  onStartNewCoordinator?: (successor?: CoordinatorHandoffSuccessor) => void;
  startingCoordinator?: boolean;
  /** The engines the replace confirm offers for the new coordinator; without them it keeps the last one's. */
  engines?: readonly EngineChoice[];
  /** The model this coordinator failed on (quota, sign-in): the confirm then waits for another pick. */
  failedModel?: FailedSuccessorModel | null;
  /** Ask in the strip before replacing; off where the press only opens the New Session page, which ends nothing. */
  confirmReplace?: boolean;
}) {
  const { t } = useLocale();
  const copy = coordinatorWaitingCopy(t);
  const [expanded, setExpanded] = useState(true);
  const [confirmingReplace, setConfirmingReplace] = useState(false);
  // A failed coordinator is often failing on its model (a quota, a signed-out provider): the
  // replacement's model is picked here, or it would start on the same one.
  const [successor, setSuccessor] = useState<CoordinatorHandoffSuccessor>();

  const hasEntries = entries.length > 0;
  const hasEvidence = entries.some((entry) => entry.isEvidence);
  const title = mode === 'ended'
    ? copy.endedTitle(entries.length)
    : copy.failedTitle(entries.length, hasEvidence);
  const hint = mode === 'ended'
    ? copy.endedHint(entries.length)
    : copy.failedHint(entries.length);
  const busy = resumingCoordinator || startingCoordinator;

  const headContent = (
    <>
      {mode === 'ended' ? (
        <PauseCircleFilled className="coord-wait-icon is-ended" aria-hidden="true" />
      ) : (
        <ExclamationCircleFilled className="coord-wait-icon is-failed" aria-hidden="true" />
      )}
      <span className="coord-wait-title">{title}</span>
      {hasEntries && (
        <span className="coord-wait-toggle" aria-hidden="true">
          {expanded ? `${copy.hide} ▴` : `${copy.show} ▾`}
        </span>
      )}
    </>
  );

  const showBody = !hasEntries || expanded;

  return (
    <div
      className={`coord-wait-strip is-${mode}`}
      role="status"
      data-coordinator-waiting={mode}
    >
      {hasEntries ? (
        <button
          type="button"
          className="coord-wait-head"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {headContent}
        </button>
      ) : (
        <div className="coord-wait-head coord-wait-head-static">{headContent}</div>
      )}

      {showBody && (
        <div className="coord-wait-body">
          <div className="coord-wait-hint">{hint}</div>
          {hasEntries && (
            <ul className="coord-wait-list">
              {entries.map((entry) => {
                const age = elapsedLabel(entry.waitingSince, now, t);
                const taskPublic = entry.taskId ? routeId(entry.taskId) : null;
                return (
                  <li className="coord-wait-item" key={entry.key}>
                    <span className="coord-wait-kind">{entry.kindLabel}</span>
                    <span className="coord-wait-task">{entry.title}</span>
                    {age && <span className="coord-wait-age">{age}</span>}
                    {taskPublic && (
                      <AppLink
                        className="coord-wait-link"
                        to={`/tasks/${encodeURIComponent(taskPublic)}`}
                      >
                        {copy.taskLink}
                      </AppLink>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {confirmingReplace && mode === 'failed' && onStartNewCoordinator ? (
            <div className="coord-wait-confirm">
              <div className="coord-wait-confirm-text">{copy.replaceConfirmText}</div>
              {engines && engines.length > 0 && (
                <SuccessorPicker engines={engines} successor={successor} failed={failedModel} onChange={setSuccessor} disabled={busy} />
              )}
              <div className="coord-wait-foot">
                <button
                  type="button"
                  className="coord-wait-btn is-primary"
                  // Its own model can't run, so there is nothing to start until another one is picked.
                  disabled={busy || (!!failedModel && !!engines?.length && !successor)}
                  onClick={() => {
                    setConfirmingReplace(false);
                    onStartNewCoordinator(successor);
                  }}
                >
                  {startingCoordinator
                    ? copy.startingCoordinator
                    : copy.replaceConfirmAction}
                </button>
                <button
                  type="button"
                  className="coord-wait-btn is-ghost"
                  disabled={busy}
                  onClick={() => {
                    setConfirmingReplace(false);
                    setSuccessor(undefined);
                  }}
                >
                  {copy.cancel}
                </button>
              </div>
            </div>
          ) : (onResumeCoordinator || onStartNewCoordinator) ? (
            <div className="coord-wait-foot">
              {onResumeCoordinator && (
                <button
                  type="button"
                  className="coord-wait-btn is-primary"
                  disabled={busy}
                  onClick={onResumeCoordinator}
                >
                  {resumingCoordinator
                    ? copy.resumingCoordinator
                    : copy.resumeCoordinator}
                </button>
              )}
              {onStartNewCoordinator && (
                <button
                  type="button"
                  className="coord-wait-btn"
                  disabled={busy}
                  onClick={() => {
                    if (mode === 'failed' && confirmReplace) setConfirmingReplace(true);
                    else onStartNewCoordinator();
                  }}
                >
                  {startingCoordinator
                    ? copy.startingCoordinator
                    : copy.startNewCoordinator}
                </button>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
