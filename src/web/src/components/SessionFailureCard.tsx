import {
  failureLimitName,
  failureProviderName,
  knownFailureClass,
  parseQuotaResetAt,
  sessionFailureCard,
  type createTranslator,
  type UiLanguage,
} from '@orbit/shared';
import { useEffect, useState } from 'react';
import { useLocale } from '../lib/locale';
import { CLAUDE_HOLD_URL, isClaudeHold } from '../lib/claudeHold';
import { isOrbitModelsStop } from '../lib/orbitModels';
import type { SessionStateSource } from '../lib/sessionState';
import { FailureCardFrame, type FailureCardFacts, type FailureCardPresses } from './FailureCardFrame';
import { OrbitModelsStopCard } from './OrbitModelsStopCard';
import { RunNeverStartedCard } from './RunNeverStartedCard';
import { AutoRetryCard, AutoRetryCtx, formatClock, formatCountdown, type AutoRetryHelp } from './Transcript';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** Who and where, as the card's sentences name them. */
export interface SessionFailureNames {
  /** The session's provider slug, and a configured one's label. */
  provider: string;
  providerLabel?: string | null;
  /** The engine's product name. */
  engine: string;
  machine?: string | null;
  /** The account (or machine) whose limit it is; none for a configured key, whose provider says it. */
  account?: string | null;
  apiKey: boolean;
  /** That key's page shows its account's balance. */
  keyBalance?: boolean;
}

/** `at 6:20 PM` today, `on Wed, Aug 6, 1:00 PM` beyond it. */
const resetsWhen = (at: Date, language: UiLanguage, t: TranslateFn): string =>
  t(at.toDateString() === new Date().toDateString() ? 'sessions.failureResetsAt' : 'sessions.failureResetsOn', {
    time: formatClock(at, language),
  });

function signedInTitle(engine: string, account: string | null, machine: string | null | undefined, t: TranslateFn): string {
  if (account && machine) return t('sessions.failureAuthSignedInTitleAccountMachine', { engine, account, machine });
  if (account) return t('sessions.failureAuthSignedInTitleAccount', { engine, account });
  if (machine) return t('sessions.failureAuthSignedInTitleMachine', { engine, machine });
  return t('sessions.failureAuthSignedInTitle', { engine });
}

/**
 * The AUTH card's facts. With nothing of the reader's to send again its retry is Continue, and once the refused sign-in
 * has been done again (on this page, on Machines & models, or on the machine) it says so and puts that press first.
 */
function authFacts(
  facts: FailureCardFacts,
  names: SessionFailureNames,
  signedIn: { account: string | null } | null,
  retrying: string | null,
  continues: boolean,
  t: TranslateFn,
): FailureCardFacts {
  const resend = continues ? 'CONTINUE' : 'TRY_AGAIN';
  const [main, second] = facts.copy.actions;
  if (!signedIn) {
    return second === 'TRY_AGAIN' ? { ...facts, copy: { ...facts.copy, actions: [main, resend] } } : facts;
  }
  return {
    ...facts,
    signedIn: true,
    copy: {
      ...facts.copy,
      title: signedInTitle(names.engine, signedIn.account, names.machine, t),
      body: retrying
        ? t('sessions.failureAuthSignedInBodyRetrying', { retrying })
        : continues
          ? t('sessions.failureAuthSignedInBodyContinue')
          : t('sessions.failureAuthSignedInBodyResend'),
      tone: 'grey',
      actions: retrying ? facts.copy.actions : [resend, 'OPEN_MACHINES_AND_MODELS'],
    },
  };
}

/**
 * The card of a failed session, by its failure's class (docs/mocks/session-failure-cards). Drawn by the cards that
 * already knew those situations: AutoRetryCard for the provider classes, with its switch, and RunNeverStartedCard for
 * a run that was stopped before it started. An unknown class, or an older server's none, is "This run failed".
 */
export function SessionFailureCard({
  session,
  sessionId,
  names,
  workRan,
  failedAt,
  signedIn = null,
  help,
  presses,
}: {
  session: SessionStateSource & { sourceRef?: string | null; sourceRefusalDetail?: { ref?: string } | null };
  sessionId: string;
  names: SessionFailureNames;
  workRan: boolean;
  /** When the run failed (ISO): what a limit's "resets 6:20pm" counts from. */
  failedAt?: string | null;
  /** AUTH: the sign-in that was refused has been done again since, on this account (null is the machine's own). */
  signedIn?: { account: string | null } | null;
  help: AutoRetryHelp;
  presses: FailureCardPresses;
}) {
  const { resolved: language, t } = useLocale();
  const retryAt = help.retryAt ? new Date(help.retryAt) : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!retryAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [retryAt?.getTime()]);
  // What a re-send would carry, where the page does not hold it (AutoRetryHelp.onNeedRetryText).
  const needsRetryText = help.retryWordsAreTheReaders === false;
  useEffect(() => {
    if (needsRetryText) help.onNeedRetryText?.();
  }, [needsRetryText]);

  const reason = session.failureReason;
  const cls = knownFailureClass(reason?.class);
  const error = session.error?.trim() || null;
  const msLeft = retryAt ? retryAt.getTime() - now : 0;
  const resetAt = cls === 'PROVIDER_LIMIT' ? (parseQuotaResetAt(error, failedAt ? new Date(failedAt) : new Date()) ?? retryAt) : null;
  const retrying = retryAt ? (msLeft > 0 ? formatCountdown(msLeft, t) : t('sessions.failureRetryingNow')) : null;
  const facts: FailureCardFacts = {
    copy: sessionFailureCard(
      {
        reason,
        error,
        provider: failureProviderName(names.provider, names.providerLabel, t),
        engine: names.engine,
        machine: names.machine,
        account: names.account,
        apiKey: names.apiKey,
        keyBalance: names.keyBalance,
        retrying,
        workRan,
        limit: failureLimitName(error, t),
        resets: resetAt ? resetsWhen(resetAt, language, t) : null,
        branch: session.sourceRef ?? session.sourceRefusalDetail?.ref,
      },
      t,
    ),
    error,
    code: reason?.code ?? null,
    sessionId,
  };
  // Read off the words too, for a runner too old to classify them. Nothing here runs again until Anthropic lifts it.
  if (isClaudeHold(reason?.said ?? error)) {
    return (
      <FailureCardFrame
        facts={{
          ...facts,
          copy: { ...facts.copy, title: t('sessions.failureClaudeHoldTitle'), body: t('sessions.failureClaudeHoldBody'), tone: 'amber' },
        }}
        presses={presses}
        instead={
          <div className="chat-quota-actions">
            <a className="chat-quota-retry" data-primary="true" href={CLAUDE_HOLD_URL} target="_blank" rel="noreferrer">
              {t('sessions.failureClaudeHoldAppeal')} ↗
            </a>
            {presses.useAnotherProvider && (
              <button type="button" className="chat-quota-retry" onClick={presses.useAnotherProvider}>
                {t('settings.claudeRegionUseAnotherProvider')}
              </button>
            )}
          </div>
        }
      />
    );
  }
  // The run Orbit's own models stopped says what the transcript says for such a turn.
  if (isOrbitModelsStop(reason?.code)) return <OrbitModelsStopCard code={reason.code} onConnect={presses.connectOwnModel} live />;
  switch (cls) {
    case 'PROVIDER_LIMIT':
    case 'PROVIDER_UNAVAILABLE':
      return (
        <AutoRetryCtx.Provider value={help}>
          <AutoRetryCard
            message={error ?? ''}
            ts={failedAt ?? undefined}
            variant={cls === 'PROVIDER_LIMIT' ? 'quota' : 'apiError'}
            failure={{ facts, presses }}
          />
        </AutoRetryCtx.Provider>
      );
    case 'AUTH':
      return <FailureCardFrame facts={authFacts(facts, names, signedIn, retrying, !!help.nothingToResend, t)} presses={presses} />;
    case 'SETUP':
    case 'POLICY_GATE':
      return <RunNeverStartedCard failure={{ facts, presses }} />;
    default:
      return <FailureCardFrame facts={facts} presses={presses} />;
  }
}
