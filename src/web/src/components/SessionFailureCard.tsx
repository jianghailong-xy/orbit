import {
  failureLimitName,
  failureProviderName,
  knownFailureClass,
  parseQuotaResetAt,
  sessionFailureCard,
} from '@orbit/shared';
import { useEffect, useState } from 'react';
import type { SessionStateSource } from '../lib/sessionState';
import { FailureCardFrame, type FailureCardFacts, type FailureCardPresses } from './FailureCardFrame';
import { RunNeverStartedCard } from './RunNeverStartedCard';
import { AutoRetryCard, AutoRetryCtx, formatClock, formatCountdown, type AutoRetryHelp } from './Transcript';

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
}

/** `at 6:20 PM` today, `on Wed, Aug 6, 1:00 PM` beyond it. */
const resetsWhen = (at: Date): string =>
  `${at.toDateString() === new Date().toDateString() ? 'at' : 'on'} ${formatClock(at)}`;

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
      title: `Signed in to ${names.engine}${signedIn.account ? ` (${signedIn.account})` : ''}${names.machine ? ` on “${names.machine}”` : ''}`,
      body: retrying
        ? `This runner is ready. Trying again ${retrying}.`
        : continues
          ? 'This runner is ready — nothing to re-send, so continue where it left off.'
          : 'This runner is ready. Send your message again to continue.',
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
  const retryAt = help.retryAt ? new Date(help.retryAt) : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!retryAt) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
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
  const retrying = retryAt ? (msLeft > 0 ? formatCountdown(msLeft) : 'now') : null;
  const facts: FailureCardFacts = {
    copy: sessionFailureCard({
      reason,
      error,
      provider: failureProviderName(names.provider, names.providerLabel),
      engine: names.engine,
      machine: names.machine,
      account: names.account,
      apiKey: names.apiKey,
      retrying,
      workRan,
      limit: failureLimitName(error),
      resets: resetAt ? resetsWhen(resetAt) : null,
      branch: session.sourceRef ?? session.sourceRefusalDetail?.ref,
    }),
    error,
    code: reason?.code ?? null,
    sessionId,
  };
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
      return <FailureCardFrame facts={authFacts(facts, names, signedIn, retrying, !!help.nothingToResend)} presses={presses} />;
    case 'SETUP':
    case 'POLICY_GATE':
      return <RunNeverStartedCard failure={{ facts, presses }} />;
    default:
      return <FailureCardFrame facts={facts} presses={presses} />;
  }
}
