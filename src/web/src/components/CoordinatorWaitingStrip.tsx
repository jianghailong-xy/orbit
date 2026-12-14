import { useState } from 'react';
import { ExclamationCircleFilled, PauseCircleFilled } from '@ant-design/icons';
import type { CoordinatorHandoffSuccessor, ProjectOpenItemRow } from '@orbit/shared';
import type { EngineChoice } from '../lib/sessionProviderChoices';
import { AppLink } from './AppLink';
import { type FailedSuccessorModel, type SuccessorCatalog, SuccessorPicker } from './CoordinatorHandoff';
import type { PendingDecisionRow } from './DecisionRail';
import { routeId } from '../lib/idCodec';
import { elapsedLabel } from '../lib/projectAttention';

/**
 * Copy for the coordinator recovery & waiting-items strip rendered above the composer when a
 * project's coordinator is unavailable (`failed` with no auto-retry armed, or paused for
 * `COORDINATOR_ENDED`). Kept as exported constants so OrbitKit / Android copy-parity tests can
 * hold every client to the same words.
 */
export const COORDINATOR_WAITING_COPY = {
  failedTitle: (count: number, hasEvidence: boolean): string => {
    if (count <= 0) return 'Coordinator failed';
    const noun = hasEvidence ? (count === 1 ? 'item' : 'items') : (count === 1 ? 'exception' : 'exceptions');
    return `${count} ${noun} waiting for this coordinator`;
  },
  failedHint: (count: number): string =>
    count <= 0
      ? 'Resume this coordinator to continue the project, or start a fresh coordinator.'
      : count === 1
        ? 'Held until this coordinator runs again — resuming delivers it automatically, or start a fresh coordinator.'
        : 'Held until this coordinator runs again — resuming delivers them automatically, or start a fresh coordinator.',
  endedTitle: (count: number): string =>
    count <= 0
      ? 'Project paused — coordinator ended'
      : `Project paused — coordinator ended · ${count} ${count === 1 ? 'item' : 'items'} waiting`,
  endedHint: (count: number): string =>
    count <= 0
      ? 'Resume this coordinator to continue the project, or start a fresh coordinator.'
      : count === 1
        ? 'Resume this coordinator to deliver it, or start a fresh coordinator.'
        : 'Resume this coordinator to deliver them, or start a fresh coordinator.',
  resumeCoordinator: 'Resume coordinator',
  resumingCoordinator: 'Resuming…',
  startNewCoordinator: 'Start a new coordinator',
  startingCoordinator: 'Starting…',
  replaceConfirmText: "Complete this failed conversation and open a fresh coordinator with the project's state digest?",
  replaceConfirmAction: 'Complete and start new',
  cancel: 'Cancel',
  show: 'Show',
  hide: 'Hide',
  taskLink: 'Task ↗',
  evidenceTitle: (title: string, revision: string): string => `${title} (rev ${revision})`,
  kindLabels: {
    TASK_FAILED: 'Task failed',
    INTEGRATION_CONFLICT: 'Merge conflict',
    INTEGRATION_CHECK_FAILED: 'Check failed',
    INTEGRATION_ERROR: 'Landing error',
    DELIVERY_REVIEW: 'Delivery review',
    LANDING_UNOBSERVED: 'Landing check',
    EVIDENCE_UNDECIDED: 'Evidence waiting',
    EVIDENCE: 'Evidence waiting',
    DEFAULT: 'Exception',
  } as const,
} as const;

export type CoordinatorWaitingMode = 'failed' | 'ended';

export interface CoordinatorWaitingEntry {
  key: string;
  kindLabel: string;
  title: string;
  waitingSince: string | null;
  taskId: string | null;
  isEvidence: boolean;
}

const kindLabelFor = (kind: string): string =>
  (COORDINATOR_WAITING_COPY.kindLabels as Record<string, string>)[kind]
    ?? COORDINATOR_WAITING_COPY.kindLabels.DEFAULT;

/** Combine coordinator-held exception items and waiting evidence revisions, oldest first. */
export function buildCoordinatorWaitingEntries(
  openItems: readonly ProjectOpenItemRow[] | null | undefined,
  waitingEvidence: readonly PendingDecisionRow[] | null | undefined,
  now = Date.now(),
): CoordinatorWaitingEntry[] {
  const entries: CoordinatorWaitingEntry[] = [];
  for (const row of openItems ?? []) {
    entries.push({
      key: `item:${row.itemId}`,
      kindLabel: kindLabelFor(row.kind),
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
      kindLabel: COORDINATOR_WAITING_COPY.kindLabels.EVIDENCE,
      title: COORDINATOR_WAITING_COPY.evidenceTitle(row.title, row.evidenceRevision),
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
  runnerId,
  catalog,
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
  runnerId?: string;
  catalog?: SuccessorCatalog;
  /** The model this coordinator failed on (quota, sign-in): the confirm then waits for another pick. */
  failedModel?: FailedSuccessorModel | null;
  /** Ask in the strip before replacing; off where the press only opens the New Session page, which ends nothing. */
  confirmReplace?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const [confirmingReplace, setConfirmingReplace] = useState(false);
  // A failed coordinator is often failing on its model (a quota, a signed-out provider): the
  // replacement's model is picked here, or it would start on the same one.
  const [successor, setSuccessor] = useState<CoordinatorHandoffSuccessor>();

  const hasEntries = entries.length > 0;
  const hasEvidence = entries.some((entry) => entry.isEvidence);
  const title = mode === 'ended'
    ? COORDINATOR_WAITING_COPY.endedTitle(entries.length)
    : COORDINATOR_WAITING_COPY.failedTitle(entries.length, hasEvidence);
  const hint = mode === 'ended'
    ? COORDINATOR_WAITING_COPY.endedHint(entries.length)
    : COORDINATOR_WAITING_COPY.failedHint(entries.length);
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
          {expanded ? `${COORDINATOR_WAITING_COPY.hide} ▴` : `${COORDINATOR_WAITING_COPY.show} ▾`}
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
                const age = elapsedLabel(entry.waitingSince, now);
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
                        {COORDINATOR_WAITING_COPY.taskLink}
                      </AppLink>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {confirmingReplace && mode === 'failed' && onStartNewCoordinator ? (
            <div className="coord-wait-confirm">
              <div className="coord-wait-confirm-text">{COORDINATOR_WAITING_COPY.replaceConfirmText}</div>
              {engines && engines.length > 0 && (
                <SuccessorPicker engines={engines} runnerId={runnerId} catalog={catalog} successor={successor} failed={failedModel} onChange={setSuccessor} disabled={busy} />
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
                    ? COORDINATOR_WAITING_COPY.startingCoordinator
                    : COORDINATOR_WAITING_COPY.replaceConfirmAction}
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
                  {COORDINATOR_WAITING_COPY.cancel}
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
                    ? COORDINATOR_WAITING_COPY.resumingCoordinator
                    : COORDINATOR_WAITING_COPY.resumeCoordinator}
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
                    ? COORDINATOR_WAITING_COPY.startingCoordinator
                    : COORDINATOR_WAITING_COPY.startNewCoordinator}
                </button>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
