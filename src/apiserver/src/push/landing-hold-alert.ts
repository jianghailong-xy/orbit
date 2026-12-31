import type { LandingHold } from '@prisma/client';
import type { LandingHoldSubject, UiLanguage } from '@orbit/shared';

import { serverTranslator } from '../common/server-locale';
import type { LandingHoldRequestFacts } from '../projects/landing-hold';
import { branchName } from '../projects/project-criterion-landing';

/** What is said about a hold: it is asked for, it ends soon, or it has ended. */
export type LandingHoldNotice = 'REQUEST' | 'REMINDER' | 'RESULT';

/** The longest title of a landing an alert carries before it is cut with an ellipsis. */
const TITLE_MAX = 80;

function line(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= TITLE_MAX ? flat : `${flat.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}

/** The words of an alert about a hold (docs/landing-hold-design.md §6 A, F). Every figure is one the server worked out. */
export function landingHoldAlert(
  notice: LandingHoldNotice,
  hold: Pick<LandingHold, 'branchRef' | 'outcome' | 'reason' | 'expiresAt' | 'requestFacts'>,
  about: { subject: LandingHoldSubject; waiting: number; now: Date },
  locale: UiLanguage = 'en',
): { title: string; body: string } {
  const { t } = serverTranslator(locale);
  const branch = branchName(hold.branchRef);
  const title = about.subject.title === null ? null : line(about.subject.title);
  const what = title === null ? t('server.pushLandingHoldWhatPrivate') : t('server.pushLandingHoldWhat', { title });

  if (notice === 'REQUEST') {
    const facts = hold.requestFacts as unknown as LandingHoldRequestFacts;
    return {
      title: title === null
        ? t('server.pushLandingHoldRequestPrivateTitle', { branch })
        : t('server.pushLandingHoldRequestTitle', { branch, title }),
      body: [
        ...(facts.movesDuringChecks > 0 ? [t('server.pushLandingHoldRequestMoved', { branch, count: facts.movesDuringChecks })] : []),
        ...(facts.checkMinutes === null ? [] : [t('server.pushLandingHoldRequestCheck', { minutes: String(facts.checkMinutes) })]),
        t('server.pushLandingHoldRequestMoves', { branch, count: facts.movesLast24Hours }),
        t('server.pushLandingHoldRequestLimit', { minutes: String(facts.defaultLimitMinutes) }),
      ].join(' '),
    };
  }
  if (notice === 'REMINDER') {
    const minutes = Math.max(1, Math.ceil((hold.expiresAt!.getTime() - about.now.getTime()) / 60_000));
    return { title: t('server.pushLandingHoldReminderTitle', { branch, count: minutes }), body: t('server.pushLandingHoldReminderBody', { what }) };
  }

  const free = t('server.pushLandingHoldFree', { branch });
  const goesOn = t('server.pushLandingHoldFreeGoesOn', { branch });
  switch (hold.outcome) {
    case 'LANDED':
      return {
        title: t('server.pushLandingHoldLanded', { what }),
        body: about.waiting > 0 ? t('server.pushLandingHoldNext', { count: about.waiting }) : free,
      };
    case 'FAILED':
      return {
        title: hold.reason === 'CONFLICT'
          ? t('server.pushLandingHoldConflict', { what, branch }) : t('server.pushLandingHoldFailed', { what }),
        body: free,
      };
    case 'EXPIRED':
      return {
        title: hold.reason === 'OWNER_NO_ANSWER' ? t('server.pushLandingHoldNoAnswer', { what }) : t('server.pushLandingHoldExpired', { what }),
        body: goesOn,
      };
    case 'PULL_REQUEST':
      return { title: t('server.pushLandingHoldPullRequest', { what }), body: free };
    case 'RELEASED':
      return {
        title: hold.reason === 'SWITCHED_OFF' ? t('server.pushLandingHoldSwitchedOff') : t('server.pushLandingHoldReleased', { what, branch }),
        body: goesOn,
      };
    default:
      return { title: t('server.pushLandingHoldCancelled', { what }), body: free };
  }
}
