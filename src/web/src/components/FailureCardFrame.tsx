import { CheckCircleFilled, ClockCircleFilled, CloseCircleFilled, WarningFilled } from '@ant-design/icons';
import {
  sessionFailureActionLabel,
  sessionFailureDetails,
  type SessionFailureAction,
  type SessionFailureCard as FailureCardCopy,
} from '@orbit/shared';
import { createContext, type ReactNode } from 'react';
import { copyText } from '../lib/clipboard';
import { useLocale } from '../lib/locale';

/**
 * The chrome every failure card shares (docs/mocks/session-failure-cards): the icon and title in the class's colour,
 * one sentence, the presses, and Show details. AutoRetryCard draws it for the provider classes, RunNeverStartedCard
 * for a run that never started, and SessionFailureCard for the rest. The words are @orbit/shared's sessionFailureCopy.
 */

export interface FailureCardFacts {
  copy: FailureCardCopy;
  /** The raw error, whole; what the card's own sentence replaces. */
  error: string | null;
  code: string | null;
  sessionId: string;
  /** A refused sign-in that is signed in again: the card is ready to send, and draws a check for its icon. */
  signedIn?: boolean;
}

/** What each press does. One with no handler is not drawn: a press that goes nowhere is worse than none. */
export interface FailureCardPresses extends Partial<Record<SessionFailureAction, () => void>> {
  /** The model RETRY_ON_MODEL names. */
  modelLabel?: string;
  /** Run on another provider: the held Claude account's card. */
  useAnotherProvider?: () => void;
  /** Connect a model of one's own: the card of a run Orbit's models stopped. */
  connectOwnModel?: () => void;
  /** A press is already in flight, so none is offered twice. */
  busy?: boolean;
}

/** The failure the card under the transcript says, so the transcript does not draw it a second time: its error, and
 *  the seq of the last message before it. Null where no failure card is drawn. */
export const FailureCardShownCtx = createContext<{ error: string; after: number } | null>(null);

const ICON = { red: CloseCircleFilled, amber: WarningFilled, grey: ClockCircleFilled } as const;

function Details({ facts }: { facts: FailureCardFacts }) {
  const { t } = useLocale();
  const details = sessionFailureDetails(t);
  const { error, code, sessionId } = facts;
  return (
    <details className="failure-details">
      <summary>{details.summary}</summary>
      {error && <div className="failure-raw">{error}</div>}
      {code && (
        <div>
          {details.code} <code>{code}</code>
        </div>
      )}
      <div>
        {details.sessionId} <code>{sessionId}</code>
      </div>
      <button
        type="button"
        className="chat-quota-retry"
        onClick={() => void copyText([error, code, sessionId].filter(Boolean).join('\n'))}
      >
        {details.copy}
      </button>
    </details>
  );
}

export function FailureCardFrame({
  facts,
  presses,
  neverStarted = false,
  autoRetry = null,
  instead = null,
}: {
  facts: FailureCardFacts;
  presses: FailureCardPresses;
  neverStarted?: boolean;
  /** The provider classes' switch: drawn in place of the AUTO_RETRY action. */
  autoRetry?: { on: boolean; onToggle?: () => void } | null;
  /** Drawn in place of the presses: the task has moved on to another run, or the card brings its own. */
  instead?: ReactNode;
}) {
  const { t } = useLocale();
  const { copy } = facts;
  const Icon = facts.signedIn ? CheckCircleFilled : ICON[copy.tone];
  const drawn = copy.actions.filter((id) => id === 'SHOW_DETAILS' || (id !== 'AUTO_RETRY' && presses[id]));
  const detailsInline = drawn.includes('SHOW_DETAILS');
  const primary = autoRetry ? undefined : drawn[0];
  const autoRetryLabel = sessionFailureActionLabel('AUTO_RETRY', t);
  return (
    <div
      className={neverStarted ? 'chat-authfix failure-card' : 'chat-quota failure-card'}
      data-tone={copy.tone}
      data-failure-code={facts.code ?? undefined}
      data-signed-in={facts.signedIn ? 'true' : undefined}
    >
      <div className="chat-quota-head">
        <Icon className="failure-icon" />
        <div className="chat-quota-title">{copy.title}</div>
      </div>
      <div className={neverStarted ? 'chat-authfix-desc' : 'chat-quota-msg'}>{copy.body}</div>
      {autoRetry && !instead && (
        <div className="chat-quota-auto">
          <div className="chat-quota-auto-txt">
            <div className="chat-quota-auto-l">{autoRetryLabel}</div>
            {copy.autoRetryNote && <div className="chat-quota-auto-d">{copy.autoRetryNote}</div>}
          </div>
          <button
            type="button"
            className="sw"
            role="switch"
            aria-label={autoRetryLabel}
            aria-checked={autoRetry.on}
            data-on={autoRetry.on}
            disabled={!autoRetry.onToggle}
            onClick={autoRetry.onToggle}
          />
        </div>
      )}
      {instead ?? (drawn.length > 0 && (
        <div className="chat-quota-actions">
          {drawn.map((id) =>
            id === 'SHOW_DETAILS' ? (
              <Details key={id} facts={facts} />
            ) : (
              <button
                key={id}
                type="button"
                className="chat-quota-retry"
                data-action={id}
                data-primary={id === primary}
                disabled={!!presses.busy}
                onClick={presses[id]}
              >
                {sessionFailureActionLabel(id, t, presses.modelLabel ?? '')}
              </button>
            ),
          )}
        </div>
      ))}
      {!detailsInline || instead ? <Details facts={facts} /> : null}
    </div>
  );
}
