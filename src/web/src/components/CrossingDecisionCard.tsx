import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RightOutlined, UpOutlined } from '@ant-design/icons';
import { useOwnerCardFlip } from './TranslationParts';
import { CardActionButton, CardActions } from './CardAction';
import { decideCrossing } from './ProjectCrossingsCard';
import type { TranscriptInsert } from './Transcript';
import { api } from '../api';
import { projectCrossingsQuery, sessionTaskMovesQuery } from '../lib/queries';
import { streamPoll } from '../lib/listBudget';
import { placeTimelineMarker, type TimelinePlacementInput } from '../lib/decisionReceipt';
import { useLocale } from '../lib/locale';
import { useDecidedBy } from '../lib/teamAccount';
import { CROSSING_STATE_LABEL_KEY, wordsFor, type ProjectCrossingRow } from '../lib/attribution';
import {
  CROSSING_SHOWN_ROWS,
  anotherEndLine,
  answeredBadge,
  answeredTitle,
  approveConsequence,
  batchDecidedAt,
  batchDecidedBy,
  batchReasons,
  batchVerdict,
  crossingBatches,
  crossingListHead,
  crossingSummary,
  crossingTitle,
  decisionLabels,
  isLive,
  moveBatchAnswer,
  moveBatches,
  notRecordedNote,
  pendingRows,
  reasonsHead,
  receiptVerdict,
  requestedCriterionLine,
  showMore,
  subjectTitle,
  waitingLine,
  withdrawnCriterionLine,
  type CrossingBatch,
} from '../lib/crossingBatches';
import './CrossingDecisionCard.css';

/**
 * A batch of cross-project requests into the project this conversation coordinates, as ONE inline
 * decision card in the conversation: while live, the full card with its route, tasks, reason and
 * Approve/Refuse actions stands inline (like every other live decision card on web); once answered,
 * it folds into a compact record card that expands and collapses in place (like
 * `AnsweredQuestionCard`, never a modal pop-up).
 *
 * Task moves come from the session's own read (`GET /sessions/:id/task-moves`), so the card is drawn
 * both in the session that asked for them and in the target project's coordinator, and one press
 * is ONE `POST /sessions/:id/task-moves/decision` with every move and its crossing key: the server
 * writes nothing if any move no longer matches, and its refusal is shown on the card. Filings and
 * dependencies still come from the project's crossings read and go through the existing decision
 * door one crossing at a time (`decideCrossing`); a crossing that door refuses keeps its reason on
 * its row, and the ones it took are not undone.
 */

/** How an answered batch is receipted. */
export type CrossingReceipt =
  | { kind: 'BY_YOU'; at: string }
  | { kind: 'ANOTHER_END' };

/** A door's refusal of one crossing, keyed by the crossing's row id. */
export type CrossingRefusals = Readonly<Record<string, Error>>;

function refusalText(error: Error): string {
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? `${code} ${error.message}` : error.message;
}

function CrossingItem({ row, refusal, showState }: { row: ProjectCrossingRow; refusal: Error | undefined; showState: boolean }) {
  const { t } = useLocale();
  const requested = requestedCriterionLine(row, t);
  const withdrawn = withdrawnCriterionLine(row, t);
  return (
    <li className="crossing-decision-item">
      <span className="crossing-decision-item-title">{subjectTitle(row)}</span>
      {requested ? <span className="crossing-decision-item-crit">{requested}</span> : null}
      {withdrawn ? <span className="crossing-decision-item-crit">{withdrawn}</span> : null}
      {!showState || row.state === 'PENDING' ? null : (
        <span className="crossing-decision-item-crit">{wordsFor(CROSSING_STATE_LABEL_KEY, row.state, t)}</span>
      )}
      {refusal ? (
        <span className="crossing-decision-item-refused" role="alert">
          <strong>{t('projects.crossingNotRecorded')}</strong> {refusalText(refusal)}
        </span>
      ) : null}
    </li>
  );
}

function ReceiptLine({ batch, receipt }: { batch: CrossingBatch; receipt: CrossingReceipt }) {
  const { t, resolved } = useLocale();
  const verdict = batchVerdict(batch);
  const name = useDecidedBy()(batchDecidedBy(batch));
  return (
    <span className="crossing-decision-receipt">
      {receipt.kind === 'BY_YOU' ? (
        <>
          {`${t('sessions.approvalDecisionRecorded')} · `}
          <span className="crossing-decision-verdict">{receiptVerdict(verdict, receipt.at, t, resolved, name)}</span>
        </>
      ) : (
        `${t('sessions.approvalDecisionRecorded')} · ${anotherEndLine(verdict, t)}`
      )}
    </span>
  );
}

export function CrossingDecisionCard({
  batch: asFiled,
  receipt = null,
  busy = false,
  refusals = {},
  batchRefusal = null,
  onDecide,
}: {
  batch: CrossingBatch;
  /** Null while any crossing of the batch still waits. */
  receipt?: CrossingReceipt | null;
  busy?: boolean;
  refusals?: CrossingRefusals;
  /** The server's refusal of a whole batch answer (task moves): nothing of it was written. */
  batchRefusal?: Error | null;
  onDecide: (decision: 'APPROVE' | 'DENY') => void;
}): JSX.Element {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  // Each crossing's title and reason are the agent's words: one flip for the batch's card (board
  // 04-owner-cards.html). The decision goes by the rows' ids, which translation never touches.
  const flip = useOwnerCardFlip(...asFiled.rows.map((row) => row.translation));
  const batch: CrossingBatch = {
    ...asFiled,
    rows: asFiled.rows.map((row) => {
      const translated = flip.pick(row.translation);
      if (!translated) return row;
      const title = translated.title || row.title;
      return {
        ...row,
        title,
        reason: row.reason ? translated.reason || row.reason : row.reason,
        // A move names its task by the task's own title, which is the crossing's when they agree.
        subjectTask: row.subjectTask && row.subjectTask.title === row.title ? { ...row.subjectTask, title } : row.subjectTask,
      };
    }),
  };
  const live = isLive(batch);
  const verdict = batchVerdict(batch);
  const title = live
    ? crossingTitle(batch.kind, batch.rows.length, batch.targetTitle, batch.out, t)
    : answeredTitle(batch.kind, batch.rows.length, verdict, batch.targetTitle, batch.out, t);
  const badge = live ? waitingLine(batch, t) : answeredBadge(batch.kind, verdict, batch.out, t);
  // Once every row went the same way the receipt says it; a row's own state only tells a mixed or
  // still-open batch apart.
  const rowStates = live || verdict === 'MIXED';
  const labels = decisionLabels(batch, t);
  const summary = crossingSummary(batch, t);
  const refused = batch.rows.filter((row) => refusals[row.id]).length;
  const shown = all ? batch.rows : batch.rows.slice(0, CROSSING_SHOWN_ROWS);
  const hidden = batch.rows.length - shown.length;
  const reasons = batchReasons(batch);
  const detailsBody = (
    <div className="approval-body crossing-decision-body">
      <p className="crossing-decision-provenance">{t('projects.crossingProvenance')}</p>
      <p className="crossing-decision-route"><span>{t('sessions.messageFrom')}</span> {batch.sourceTitle}</p>
      <p className="crossing-decision-route"><span>{t('projects.criteriaMoveTo')}</span> {batch.out ? t('projects.crossingNoProjectEnd') : batch.targetTitle ?? t('projects.crossingThisProject')}</p>
      <p className="crossing-decision-label">{crossingListHead(batch.kind, batch.out, t)}</p>
      <ul className="crossing-decision-list">
        {shown.map((row) => (
          <CrossingItem key={row.id} row={row} refusal={refusals[row.id]} showState={rowStates} />
        ))}
        {hidden > 0 ? (
          <li className="crossing-decision-item">
            <button type="button" className="crossing-decision-more" onClick={() => setAll(true)}>
              {showMore(hidden, t)}
            </button>
          </li>
        ) : null}
      </ul>
      {reasons.length > 0 ? <p className="crossing-decision-label">{reasonsHead(reasons.length, t)}</p> : null}
      {reasons.map((reason) => (
        <p key={reason} className="crossing-decision-quote">{`“${reason}”`}</p>
      ))}
      {flip.foot}
      {live ? <p className="crossing-decision-note">{approveConsequence(batch, t)}</p> : null}
      {live && refused > 0 ? <p className="crossing-decision-refused-note">{notRecordedNote(refused, t)}</p> : null}
      {live && batchRefusal ? (
        <p className="crossing-decision-item-refused" role="alert">
          <strong>{t('projects.crossingNotRecorded')}</strong> {refusalText(batchRefusal)}
        </p>
      ) : null}
    </div>
  );

  if (live) {
    return (
      <div className="crossing-decision-wrap" data-crossing-batch={batch.id}>
        <div className="approval-card crossing-decision" id={batch.id}>
          <div className="approval-head crossing-decision-head">
            <span className="crossing-decision-icon" aria-hidden="true">⇄</span>
            <span className="crossing-decision-title">{title}</span>
            <span className="crossing-decision-badge">{badge}</span>
          </div>
          {detailsBody}
          <CardActions className="approval-actions crossing-decision-actions">
            <CardActionButton tone="primary" disabled={busy} onClick={() => onDecide('APPROVE')}>
              {labels.approve}
            </CardActionButton>
            <CardActionButton tone="secondary" disabled={busy} onClick={() => onDecide('DENY')}>
              {labels.refuse}
            </CardActionButton>
          </CardActions>
        </div>
      </div>
    );
  }

  // Answered: folded compact record card that expands and collapses in place (never a modal sheet),
  // matching AnsweredQuestionCard (board card-ui-polish ③).
  return (
    <div className="crossing-decision-wrap is-answered" data-crossing-batch={batch.id}>
      <div className={`review-card crossing-decision-inline${open ? ' is-open' : ''}`} id={batch.id}>
        <button
          type="button"
          className="review-card-preview crossing-decision-preview is-answered"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="crossing-decision-head">
            <span className="crossing-decision-icon" aria-hidden="true">⇄</span>
            <span className="crossing-decision-title">{title}</span>
            <span className="crossing-decision-badge">{badge}</span>
          </span>
          <span className="crossing-decision-summary">{summary}</span>
          {receipt ? <ReceiptLine batch={batch} receipt={receipt} /> : null}
          {open ? null : (
            <span className="crossing-decision-link">
              <span>{t('projects.startViewDetails')}</span>
              <RightOutlined aria-hidden="true" />
            </span>
          )}
        </button>
        <div className="approval-card crossing-decision is-answered" hidden={!open}>
          {detailsBody}
          <button
            type="button"
            className="crossing-decision-hide"
            aria-expanded
            onClick={() => setOpen(false)}
          >
            {t('sessions.approvalCoordinatorHideDetails')}
            <UpOutlined aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

/** One card the pinned strip can take the reader to: a batch still waiting. */
export interface CrossingPointer {
  id: string;
  label: string;
  ageSeconds: number | null;
  /** Whether its card sits above the reader's current transcript window. */
  above?: boolean;
  /** When the batch was first asked, used to tell whether an unmounted pre-window card sits above. */
  moment?: string;
}

/** Answer a batch of task moves in one call, every move with its crossing key. */
export function decideTaskMoveBatch(
  sessionId: string,
  batch: CrossingBatch,
  decision: 'APPROVE' | 'DENY',
): Promise<unknown> {
  return api(`/sessions/${encodeURIComponent(sessionId)}/task-moves/decision`, {
    method: 'POST',
    body: moveBatchAnswer(batch, decision),
  });
}

/**
 * The wired cards for one conversation: the task moves it asked for or that go into the project it
 * coordinates (the session's task-moves read), the filings and dependencies into that project (the
 * project's crossings read), each batch drawn into the transcript where its first request was
 * asked, and the pointers the pinned strip counts. What this window saw waiting and what it pressed
 * are kept in-process: the one fact the reads cannot carry is whether the answer was given here or
 * at another end. `moveSignal` is what the session's row says is waiting (`taskMoveSignal`): no
 * realtime event names this read, so it is re-asked the moment that changes — a move asked, or
 * answered at the other end.
 */
export function useCrossingDecisionCards(
  sessionId: string | null | undefined,
  projectId: string | null | undefined,
  placement: TimelinePlacementInput,
  moveSignal = '',
  conversationCreatedAt?: string | null,
): { inserts: TranscriptInsert[]; pointers: CrossingPointer[] } {
  const { t } = useLocale();
  const qc = useQueryClient();
  const read = useQuery({
    ...projectCrossingsQuery(projectId ?? ''),
    enabled: Boolean(projectId),
    refetchInterval: streamPoll(20_000),
  });
  const moves = useQuery({
    ...sessionTaskMovesQuery(sessionId ?? ''),
    enabled: Boolean(sessionId),
    refetchInterval: streamPoll(20_000),
  });
  const signalRead = useRef(moveSignal);
  const refetchMoves = moves.refetch;
  useEffect(() => {
    if (signalRead.current === moveSignal) return;
    signalRead.current = moveSignal;
    if (sessionId) void refetchMoves();
  }, [moveSignal, sessionId, refetchMoves]);
  const [seenLive, setSeenLive] = useState<ReadonlySet<string>>(() => new Set());
  const [pressed, setPressed] = useState<Readonly<Record<string, string>>>({});
  const [refusals, setRefusals] = useState<CrossingRefusals>({});
  const [batchRefusals, setBatchRefusals] = useState<CrossingRefusals>({});
  const [busy, setBusy] = useState<string | null>(null);

  const batches = useMemo(
    () => [
      // Task moves are drawn from the session's read alone, so both ends draw the same batches.
      ...(projectId && read.data
        ? crossingBatches(read.data, projectId, t).filter((batch) => batch.kind !== 'MOVE_TASK')
        : []),
      // An older control plane has no such read; an answer that is not a list draws no moves.
      ...(sessionId && Array.isArray(moves.data) ? moveBatches(moves.data, t) : []),
    ].sort((a, b) => a.moment.localeCompare(b.moment)),
    [projectId, read.data, sessionId, moves.data, t],
  );

  useEffect(() => {
    const live = batches.filter(isLive).map((batch) => batch.id);
    if (live.length === 0) return;
    setSeenLive((previous) => {
      if (live.every((id) => previous.has(id))) return previous;
      return new Set([...previous, ...live]);
    });
  }, [batches]);

  const answer = useMutation({
    mutationFn: async ({ batch, decision }: { batch: CrossingBatch; decision: 'APPROVE' | 'DENY' }) => {
      const rows = pendingRows(batch);
      if (batch.kind === 'MOVE_TASK') {
        // One answer for the whole batch: the server takes all of it or none of it.
        const [result] = await Promise.allSettled([decideTaskMoveBatch(sessionId ?? '', batch, decision)]);
        return { batch, rows: [], results: [], refusal: result.status === 'rejected' ? result.reason : null };
      }
      const results = await Promise.allSettled(
        rows.map((row) => decideCrossing(projectId ?? '', row, decision)),
      );
      return { batch, rows, results, refusal: null };
    },
    onMutate: ({ batch }) => setBusy(batch.id),
    onSuccess: ({ batch, rows, results, refusal }) => {
      setBatchRefusals((previous) => {
        const next: Record<string, Error> = { ...previous };
        if (refusal) next[batch.id] = refusal instanceof Error ? refusal : new Error(String(refusal));
        else delete next[batch.id];
        return next;
      });
      // Nothing was written: the card stays waiting, and this window did not answer it.
      if (!refusal) setPressed((previous) => ({ ...previous, [batch.id]: new Date().toISOString() }));
      setRefusals((previous) => {
        const next: Record<string, Error> = { ...previous };
        results.forEach((result, index) => {
          const id = rows[index].id;
          if (result.status === 'rejected') {
            next[id] = result.reason instanceof Error ? result.reason : new Error(String(result.reason));
          } else {
            delete next[id];
          }
        });
        return next;
      });
      // Returned, so the card stays busy until the reads have caught up with the presses.
      return Promise.all([
        qc.invalidateQueries({ queryKey: ['project', projectId ?? ''] }),
        qc.invalidateQueries({ queryKey: ['session-task-moves', sessionId ?? ''] }),
      ]);
    },
    onSettled: () => setBusy(null),
  });

  const inserts = useMemo(() => {
    return batches.flatMap((batch): TranscriptInsert[] => {
      const live = isLive(batch);
      const anchor = placeTimelineMarker(
        placement,
        'crossing_batch',
        batch.id,
        {
          at: batch.moment,
          historical: !live,
          live,
          createdAt: live ? null : conversationCreatedAt,
        },
      );
      if (anchor === null) return [];
      let receipt: CrossingReceipt | null = null;
      if (!live) {
        const at = batchDecidedAt(batch) ?? pressed[batch.id] ?? batch.moment;
        receipt = pressed[batch.id] || !seenLive.has(batch.id)
          ? { kind: 'BY_YOU', at }
          : { kind: 'ANOTHER_END' };
      }
      return [{
        anchor,
        moment: batch.moment,
        live,
        key: batch.id,
        needsReader: isLive(batch),
        element: (
          <CrossingDecisionCard
            batch={batch}
            receipt={receipt}
            busy={busy === batch.id}
            refusals={refusals}
            batchRefusal={batchRefusals[batch.id] ?? null}
            onDecide={(decision) => answer.mutate({ batch, decision })}
          />
        ),
      }];
    });
    // `answer.mutate` is stable; the mutation object itself is not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batches, placement, conversationCreatedAt, pressed, seenLive, refusals, batchRefusals, busy]);

  const pointers = useMemo(
    () =>
      batches.filter(isLive).map((batch) => {
        const at = Date.parse(batch.moment);
        return {
          id: batch.id,
          label: crossingTitle(batch.kind, batch.rows.length, batch.targetTitle, batch.out, t),
          ageSeconds: Number.isFinite(at) ? Math.max(0, Math.floor((Date.now() - at) / 1000)) : null,
          moment: batch.moment,
        };
      }),
    [batches, t],
  );

  return { inserts, pointers };
}

/** What a session's row says is waiting in task moves: the read is re-asked when it changes. */
export function taskMoveSignal(
  row: { taskMoves?: ReadonlyArray<{ handoffIds?: readonly string[] }> } | null | undefined,
): string {
  return (row?.taskMoves ?? []).flatMap((group) => group.handoffIds ?? []).join(',');
}
