import { useState, type ReactNode } from 'react';
import { CheckCircleFilled, ExclamationCircleFilled } from '@ant-design/icons';
import { t as englishT, type OpenItemDeliveryCard as Delivery, type OpenItemKind } from '@orbit/shared';
import { routeId } from '../lib/idCodec';
import { useLocale } from '../lib/locale';
import { AppLink } from './AppLink';
import { revealOpenItemCard } from './DecisionRail';
import { relTime } from './Transcript';

/**
 * An exception item's delivery to the coordinator, drawn as the card it already was in every other
 * surface — instead of 30 lines of prose inside the reader's own bubble.
 *
 * The prose is written for the AGENT: it names the tools to call and the ids to call them with, and
 * it says out loud that the platform will not retry. A person watching the conversation gets none
 * of that from a card, so this draws what the payload records (`OpenItemDeliveryCard`, read by
 * lib/openItemDelivery): what kind of item it is, what it is about, the facts the item was opened
 * with — the files a merge conflicted on, the check that disagreed, the attempt that failed — the
 * doors the coordinator has on it, and the one thing the platform already knows and the coordinator
 * otherwise re-checks by hand every time: whether the work is on the target branch.
 *
 * The words the agent read are not thrown away — they are one disclosure away at the bottom, which
 * is also where a reader finds the instruction this card deliberately does not repeat.
 */

/** How many conflicting files the card lists before folding the rest away. */
const FILES_SHOWN = 3;

/** The kinds a delivery can be about. Partial: a start request (`START_REQUEST`) is the owner's and is
 *  never delivered to a coordinator, and a kind the table lacks is called 'Exception item'. */
type KindLabelKey =
  | 'sessions.openItemKindConflict'
  | 'sessions.openItemKindCheckFailed'
  | 'sessions.openItemKindIntegrationError'
  | 'sessions.openItemKindTaskFailed'
  | 'sessions.openItemKindPromotionApproval'
  | 'sessions.openItemKindCoordinatorQuestion'
  | 'sessions.openItemKindFusePaused';

const KIND_LABEL_KEY: Partial<Record<OpenItemKind, KindLabelKey>> = {
  INTEGRATION_CONFLICT: 'sessions.openItemKindConflict',
  INTEGRATION_CHECK_FAILED: 'sessions.openItemKindCheckFailed',
  INTEGRATION_ERROR: 'sessions.openItemKindIntegrationError',
  TASK_FAILED: 'sessions.openItemKindTaskFailed',
  PROMOTION_APPROVAL: 'sessions.openItemKindPromotionApproval',
  COORDINATOR_QUESTION: 'sessions.openItemKindCoordinatorQuestion',
  FUSE_PAUSED: 'sessions.openItemKindFusePaused',
};

/** The link to the item's own card, where its doors are pressed (board card-ui-polish ②): this
 *  card is the notice, that one is where the item is acted on. */
export const GO_TO_ITEM_CARD = englishT('sessions.openItemGoToCard');
export const ITEM_CARD_NOT_HERE = englishT('sessions.openItemCardNotHere');
export const SENT_TO_COORDINATOR = englishT('sessions.ownerAnswerSentNoTime');

function howKey(how: string | null) {
  switch (how) {
    case 'ACCEPTANCE_EXIT_MISMATCH': return 'sessions.openItemHowExitMismatch';
    case 'RUN_FAILED': return 'sessions.openItemHowRunFailed';
    case 'RUNNER_FINALIZED_FAILED': return 'sessions.openItemHowRunnerFinalizedFailed';
    case 'REAPED_API_ERROR': return 'sessions.openItemHowReapedApiError';
    case 'ATTEMPT_LOST_RUNNER_OFFLINE': return 'sessions.openItemHowLostOffline';
    case 'ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED': return 'sessions.openItemHowLostRuntime';
    case 'REPORTED_FAILED': return 'sessions.openItemHowReportedFailed';
    default: return 'sessions.openItemHowTaskFailed';
  }
}

/** The one line that says what happened, out of the kind's own fields. */
function headline(card: Delivery, t: ReturnType<typeof useLocale>['t']): string | null {
  const target = card.targetRef ? t('sessions.openItemIntoTarget', { target: card.targetRef }) : '';
  if (card.kind === 'TASK_FAILED' && card.failure) {
    const exit = card.failure.exitCode !== null
      ? t('sessions.openItemExitDetail', { exit: String(card.failure.exitCode), expected: String(card.failure.expectedExitCode ?? 0) })
      : '';
    return t('sessions.openItemTaskFailedHeadline', {
      how: t(howKey(card.failure.how)),
      exit,
      attempt: String(card.failure.attempt),
      limit: String(card.failure.limit),
    });
  }
  if (card.kind === 'INTEGRATION_CONFLICT') {
    const branch = card.targetRef?.replace(/^refs\/heads\//u, '');
    return branch
      ? t('sessions.openItemConflictBranch', { branch })
      : t('sessions.openItemConflictNoBranch');
  }
  if (card.kind === 'INTEGRATION_CHECK_FAILED' && card.check) {
    return t('sessions.openItemCheckFailedHeadline', {
      name: card.check.name,
      exit: String(card.check.exitCode ?? '?'),
      expected: String(card.check.expectedExitCode ?? '?'),
    });
  }
  if (card.kind === 'INTEGRATION_ERROR') {
    return t('sessions.openItemIntegrationErrorHeadline', {
      error: card.errorCode ?? t('sessions.openItemAnError'),
      into: target,
    });
  }
  if (card.kind === 'DELIVERY_REVIEW') {
    return t('sessions.openItemDeliveryReviewHeadline');
  }
  return null;
}

function landingLine(card: Delivery, t: ReturnType<typeof useLocale>['t']): { text: string; tone: 'landed' | 'unknown' } | null {
  const landing = card.landing;
  if (!landing) return null;
  if (landing.state === 'ON_UPSTREAM') {
    return {
      tone: 'landed',
      text: t('sessions.openItemLandingOnUpstream', { upstream: landing.upstream }),
    };
  }
  if (landing.state === 'ON_INTEGRATION_LINE') {
    return {
      tone: 'landed',
      text: t('sessions.openItemLandingOnIntegration', { integration: landing.integration, upstream: landing.upstream }),
    };
  }
  const receipts = landing.receipts;
  return {
    tone: 'unknown',
    text: receipts === 0
      ? t('sessions.openItemLandingNoReceipts')
      : t('sessions.openItemLandingReceipts', { count: receipts, upstream: landing.upstream }),
  };
}

export function OpenItemDeliveryCard({
  card,
  text,
  seq,
  ts,
  undelivered,
  queued,
}: {
  card: Delivery;
  /** The words the agent was handed, verbatim — the record this card is drawn from. */
  text: string;
  /** Unset while the delivery is still queued: it is no event yet, so ⌘F has nothing to land on. */
  seq?: number;
  ts?: string;
  undelivered?: boolean;
  /** The queued tail's status line, while the delivery still waits behind the running turn. */
  queued?: ReactNode;
}) {
  const { t } = useLocale();
  const [allFiles, setAllFiles] = useState(false);
  const [cardMissing, setCardMissing] = useState(false);
  const files = allFiles ? card.files : card.files.slice(0, FILES_SHOWN);
  const label = t(KIND_LABEL_KEY[card.kind] ?? 'sessions.openItemHeader');
  const why = headline(card, t);
  const landing = landingLine(card, t);
  // The ids come out of a payload read defensively, so they go through the normalizing codec that
  // degrades on a spelling it does not know instead of the one that throws — a card must not be
  // able to take the transcript down with it.
  const taskPublic = card.task ? routeId(card.task.id) : null;
  const sessionPublic = routeId(card.task?.sessionId);
  const taskHref = taskPublic ? `/tasks/${encodeURIComponent(taskPublic)}` : null;
  const sessionHref = sessionPublic ? `/sessions/${encodeURIComponent(sessionPublic)}` : null;
  // The landing this attempt belongs to (§2.9 LS6, board v4 06 b): the third link, AFTER the two
  // main's card already had — the failed session stays where it was, and the landing is where the
  // attempt is read step by step. A delivery whose item recorded no landing draws nothing.
  return (
    <div className="oic-wrap">
      {/* `data-orbit-round`: Orbit opened this round, so the sticky bar at the top of the transcript
          hides over it rather than naming a message nobody typed (WorkspaceView). */}
      <div
        className={`oic${queued ? ' is-queued' : ''}`}
        data-seq={seq}
        data-orbit-round
      >
        <div className="oic-head">
          <span className="oic-mark"><ExclamationCircleFilled /></span>
          <span>{t('sessions.openItemHeader')}</span>
          <span className="oic-kind">{label}</span>
        </div>
        <div className="oic-title">{card.title}</div>
        {card.task && taskHref && (
          <div className="oic-where">
            {t('sessions.openItemTaskLabel')} <AppLink to={taskHref}>{card.task.title}</AppLink>
          </div>
        )}
        {why && <div className="oic-why">{why}</div>}
        {card.files.length > 0 && (
          <>
            <ul className="oic-files">
              {files.map((file) => <li key={file}>{file}</li>)}
            </ul>
            {card.files.length > FILES_SHOWN && (
              <button className="oic-more" onClick={() => setAllFiles(!allFiles)}>
                {allFiles ? t('sessions.openItemShowFewerFiles') : t('sessions.openItemShowMoreFiles', { count: String(card.files.length - FILES_SHOWN) })}
              </button>
            )}
          </>
        )}
        {landing && (
          <div className={`oic-facts is-${landing.tone}`}>
            <span className="oic-facts-mark">
              {landing.tone === 'landed' ? <CheckCircleFilled /> : '◌'}
            </span>
            <span>{landing.text}</span>
          </div>
        )}
        <div className="oic-links">
          {cardMissing ? (
            <span className="oic-missing">{t('sessions.openItemCardNotHere')}</span>
          ) : (
            <button
              type="button"
              className="oic-goto"
              onClick={() => setCardMissing(!revealOpenItemCard(card.itemId))}
            >
              {t('sessions.openItemGoToCard')}
            </button>
          )}
            {taskHref && <AppLink to={taskHref}>{t('sessions.openItemOpenTask')}</AppLink>}
            {sessionHref && <AppLink to={sessionHref}>{t('sessions.openItemOpenSession')}</AppLink>}
        </div>
        {ts ? <div className="oic-meta">{t('sessions.ownerAnswerSent', { time: relTime(ts, t) })}</div> : null}
        {undelivered && (
          <div className="oic-undelivered">{t('sessions.ownerAnswerUndelivered')}</div>
        )}
        <details className="oic-raw">
          <summary>{t('sessions.ownerAnswerTold')}</summary>
          <div className="oic-raw-id">{t('sessions.openItemItemId', { id: routeId(card.itemId) ?? card.itemId })}</div>
          <pre>{text}</pre>
        </details>
        {queued && <div className="oic-queued">{queued}</div>}
      </div>
    </div>
  );
}
