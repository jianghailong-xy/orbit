import type { ReactNode } from 'react';
import { AuditOutlined, CheckCircleFilled, RollbackOutlined } from '@ant-design/icons';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import {
  t as englishT,
  type ConfirmationAnswersCard,
  type ConfirmationReturnCard,
  type ConfirmationReviewRequestCard,
} from '@orbit/shared';
import { routeId } from '../lib/idCodec';
import { useLocale } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';
import { AppLink } from './AppLink';
import { Button } from './ui/Button';
import { decisionReceiptTime } from './EvidenceDecisionCard';
import { reviewDue } from './OwnerConfirmationReview';
import { useDecidedBy } from '../lib/teamAccount';

/**
 * The three turns a confirmation review puts into a conversation, drawn as the cards they are rather
 * than as the reader's own bubble (docs/owner-confirmation-review-contract.md §2 D7, §8 B6). Nobody
 * typed either: the words are a block Orbit wrote for the agent, which rides at the foot as the
 * control plane's note.
 *
 *  - In the REVIEWER's conversation, `Review requested`: which task's report it is asked to review,
 *    by when, and the way onto the run that reported (`Open task session`, the exception card's own
 *    press).
 *  - In the RUN's conversation, `Sent back by the reviewer`: who sent the report back, why, and each
 *    problem — the reviewer's words, under the reviewer's name, never the owner's.
 *  - In the REVIEWER's conversation again, `You confirmed`: the owner's answers to the reviewer's
 *    questions, handed to it once the owner confirmed (§7 Q5). The words the agent read fold away.
 */

/** The press onto the run's session — the exception card's words for the same door. */
export const OPEN_TASK_SESSION = englishT('sessions.approvalOpenTaskSession');

/**
 * The press itself, where there is a router to route with — a route, so the app does not reload.
 *
 * The hook lives here rather than in the card because `useNavigate` throws outside a router
 * ("may be used only in the context of a <Router> component"), and the card is drawn outside one:
 * the standalone HTML export renders the transcript through `renderToStaticMarkup` into a fresh
 * tree (lib/sessionExport), which is why a reviewer's conversation — the one place a review request
 * appears — could not be exported at all. The card draws this component only inside a router and
 * the whole URL without one, the way AppLink draws every other door on this card.
 */
function OpenTaskSessionPress({ sessionId }: { sessionId: string }) {
  const { t } = useLocale();
  const navigate = useNavigate();
  return (
    <Button size="small" onClick={() => navigate(`/sessions/${encodeURIComponent(sessionId)}`)}>
      {t('sessions.approvalOpenTaskSession')}
    </Button>
  );
}

export function ReviewRequestedCard({
  card,
  seq,
  ts,
  undelivered = false,
  queued,
}: {
  card: ConfirmationReviewRequestCard;
  seq?: number;
  ts?: string;
  undelivered?: boolean;
  /** The queue's own line, while the turn still waits behind a running one. */
  queued?: ReactNode;
}) {
  const { t, resolved } = useLocale();
  const inRouter = useInRouterContext();
  // Out of a payload read defensively, so through the codec that degrades on a spelling it does not
  // know instead of the one that throws: a card must not take the transcript down with it.
  const task = routeId(card.taskId);
  const run = routeId(card.runSessionId);
  return (
    <div className="crc-wrap">
      <div
        className={`crc${queued ? ' is-queued' : ''}`}
        data-seq={seq}
        data-orbit-round
      >
        <div className="crc-head">
          <span className="crc-mark"><AuditOutlined /></span>
          <span>{t('projects.confirmReviewRequested')}</span>
        </div>
        <div className="crc-title">
          {task ? <AppLink to={`/tasks/${encodeURIComponent(task)}`}>{card.title}</AppLink> : card.title}
        </div>
        <div className="crc-meta">
          {card.dueAt ? reviewDue(decisionReceiptTime(card.dueAt, undefined, dateLocales(resolved)), t) : null}
          {ts ? ` · ${decisionReceiptTime(ts, undefined, dateLocales(resolved))}` : ''}
        </div>
        {run ? (
          <div className="crc-actions">
            {inRouter
              ? <OpenTaskSessionPress sessionId={run} />
              : <AppLink to={`/sessions/${encodeURIComponent(run)}`}>{t('sessions.approvalOpenTaskSession')}</AppLink>}
          </div>
        ) : null}
        {undelivered && <div className="crc-undelivered">{t('sessions.ownerAnswerUndelivered')}</div>}
        {queued && <div className="crc-queued">{queued}</div>}
      </div>
    </div>
  );
}

export function SentBackByReviewerCard({
  card,
  seq,
  ts,
  undelivered = false,
  queued,
}: {
  card: ConfirmationReturnCard;
  seq?: number;
  ts?: string;
  undelivered?: boolean;
  queued?: ReactNode;
}) {
  const { t, resolved } = useLocale();
  const reviewer = card.reviewerTitle?.trim() || t('projects.confirmReviewer');
  const reviewerSession = card.reviewerSessionId ? routeId(card.reviewerSessionId) : null;
  return (
    <div className="crc-wrap">
      <div
        className={`crc is-returned${queued ? ' is-queued' : ''}`}
        data-seq={seq}
        data-orbit-round
      >
        <div className="crc-head">
          <span className="crc-mark"><RollbackOutlined /></span>
          <span>{t('projects.confirmReviewSentBack')}</span>
          {ts ? <span className="crc-when">{decisionReceiptTime(ts, undefined, dateLocales(resolved))}</span> : null}
        </div>
        <div className="crc-who">
          {reviewerSession
            ? <AppLink to={`/sessions/${encodeURIComponent(reviewerSession)}`}>{reviewer}</AppLink>
            : reviewer}
        </div>
        {card.reason.trim() !== '' ? <div className="crc-quote">{`“${card.reason}”`}</div> : null}
        {card.problems.length > 0 ? (
          <ul className="crc-problems">
            {card.problems.map((problem, index) => (
              <li key={problem.key || index}>
                <span className="crc-problem-label">{t('projects.confirmReviewProblem')}</span>
                <span>{problem.text}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {undelivered && <div className="crc-undelivered">{t('sessions.ownerAnswerUndelivered')}</div>}
        {queued && <div className="crc-queued">{queued}</div>}
      </div>
    </div>
  );
}

/** One answer as the owner gave it: the option's label, or their own words in quotes. */
export function confirmationAnswerText(answer: ConfirmationAnswersCard['answers'][number]): string {
  return answer.choice ?? `“${answer.text ?? ''}”`;
}

export function YouConfirmedCard({
  card,
  text,
  seq,
  undelivered = false,
  queued,
}: {
  card: ConfirmationAnswersCard;
  /** The block the reviewer was handed — the turn's own words, folded at the foot. */
  text: string;
  seq?: number;
  undelivered?: boolean;
  queued?: ReactNode;
}) {
  const { t, resolved } = useLocale();
  const task = routeId(card.taskId);
  const name = useDecidedBy()(card.decidedById);
  return (
    <div className="crc-wrap">
      <div
        className={`crc is-confirmed${queued ? ' is-queued' : ''}`}
        data-seq={seq}
        data-orbit-round
      >
        <div className="crc-head">
          <span className="crc-mark"><CheckCircleFilled /></span>
          <span>{name ? t('projects.confirmReviewMemberConfirmed', { name }) : t('projects.confirmReviewYouConfirmed')}</span>
          <span className="crc-when">{decisionReceiptTime(card.decidedAt, undefined, dateLocales(resolved))}</span>
        </div>
        <div className="crc-title">
          {task ? <AppLink to={`/tasks/${encodeURIComponent(task)}`}>{card.title}</AppLink> : card.title}
        </div>
        <div className="crc-lead">{name ? t('projects.confirmReviewMemberAnswersToReviewer', { name }) : t('projects.confirmReviewAnswersToReviewer')}</div>
        <ul className="crc-answers">
          {card.answers.map((answer, index) => (
            <li key={answer.key || index}>
              <div className="crc-answer-question">{answer.question}</div>
              <div className="crc-answer">{confirmationAnswerText(answer)}</div>
              {answer.notShown ? <div className="crc-answer-note">{name ? t('projects.confirmReviewAnswerNotShownToMember', { name }) : t('projects.confirmReviewAnswerNotShown')}</div> : null}
            </li>
          ))}
        </ul>
        {undelivered && <div className="crc-undelivered">{t('sessions.ownerAnswerUndelivered')}</div>}
        {text.trim() !== '' ? (
          <details className="crc-raw">
            <summary>{t('projects.confirmReviewerWasTold')}</summary>
            <pre>{text}</pre>
          </details>
        ) : null}
        {queued && <div className="crc-queued">{queued}</div>}
      </div>
    </div>
  );
}
