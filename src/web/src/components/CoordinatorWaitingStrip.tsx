import { useState } from 'react';
import { ExclamationCircleFilled, PauseCircleFilled } from '@ant-design/icons';
import type { ProjectOpenItemRow } from '@orbit/shared';
import { AppLink } from './AppLink';
import type { PendingDecisionRow } from './DecisionRail';
import { routeId } from '../lib/idCodec';
import { elapsedLabel } from '../lib/projectAttention';

/**
 * Copy for the coordinator waiting-items strip rendered above the composer when a project's
 * coordinator is unavailable (`failed` with no auto-retry armed, or paused for `COORDINATOR_ENDED`).
 * Kept as exported constants so OrbitKit / Android copy-parity tests can hold every client to the
 * same words.
 */
export const COORDINATOR_WAITING_COPY = {
  failedTitle: (count: number, hasEvidence: boolean): string => {
    const noun = hasEvidence ? (count === 1 ? 'item' : 'items') : (count === 1 ? 'exception' : 'exceptions');
    return `${count} ${noun} waiting for this coordinator`;
  },
  failedHint: (count: number): string =>
    count === 1
      ? 'Held until this coordinator runs again — retrying or sending a message delivers it automatically.'
      : 'Held until this coordinator runs again — retrying or sending a message delivers them automatically.',
  endedTitle: (count: number): string =>
    count <= 0
      ? 'Project paused — coordinator ended'
      : `Project paused — coordinator ended · ${count} ${count === 1 ? 'item' : 'items'} waiting`,
  endedHint: (count: number): string =>
    count <= 0
      ? 'Send a message below to resume this coordinator, or start a fresh coordinator.'
      : count === 1
        ? 'Send a message below to resume this coordinator and deliver it, or start a fresh coordinator.'
        : 'Send a message below to resume this coordinator and deliver them, or start a fresh coordinator.',
  startNewCoordinator: 'Start a new coordinator',
  startingCoordinator: 'Starting…',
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
 * Pinned strip in the composer band for a coordinator session that cannot currently receive work:
 * either its last turn failed with no auto-retry armed (shown only when items are actually waiting)
 * or its project is paused because the coordinator conversation ended (`COORDINATOR_ENDED`).
 *
 * Read-only by design: coordinator-owned items stay the coordinator's to handle, so nothing here
 * resolves or escalates them — recovering the coordinator delivers them automatically.
 */
export function CoordinatorWaitingStrip({
  mode,
  entries,
  now = Date.now(),
  onStartNewCoordinator,
  startingCoordinator = false,
}: {
  mode: CoordinatorWaitingMode;
  entries: readonly CoordinatorWaitingEntry[];
  now?: number;
  onStartNewCoordinator?: () => void;
  startingCoordinator?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  if (mode === 'failed' && entries.length === 0) return null;

  const hasEvidence = entries.some((entry) => entry.isEvidence);
  const title = mode === 'ended'
    ? COORDINATOR_WAITING_COPY.endedTitle(entries.length)
    : COORDINATOR_WAITING_COPY.failedTitle(entries.length, hasEvidence);
  const hint = mode === 'ended'
    ? COORDINATOR_WAITING_COPY.endedHint(entries.length)
    : COORDINATOR_WAITING_COPY.failedHint(entries.length);

  return (
    <div
      className={`coord-wait-strip is-${mode}`}
      role="status"
      data-coordinator-waiting={mode}
    >
      <button
        type="button"
        className="coord-wait-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        {mode === 'ended' ? (
          <PauseCircleFilled className="coord-wait-icon is-ended" aria-hidden="true" />
        ) : (
          <ExclamationCircleFilled className="coord-wait-icon is-failed" aria-hidden="true" />
        )}
        <span className="coord-wait-title">{title}</span>
        <span className="coord-wait-toggle" aria-hidden="true">
          {expanded ? `${COORDINATOR_WAITING_COPY.hide} ▴` : `${COORDINATOR_WAITING_COPY.show} ▾`}
        </span>
      </button>

      {expanded && (
        <div className="coord-wait-body">
          <div className="coord-wait-hint">{hint}</div>
          {entries.length > 0 && (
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
          {mode === 'ended' && onStartNewCoordinator && (
            <div className="coord-wait-foot">
              <button
                type="button"
                className="coord-wait-btn"
                disabled={startingCoordinator}
                onClick={onStartNewCoordinator}
              >
                {startingCoordinator
                  ? COORDINATOR_WAITING_COPY.startingCoordinator
                  : COORDINATOR_WAITING_COPY.startNewCoordinator}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
