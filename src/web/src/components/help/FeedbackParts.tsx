import type { UserFeedbackStatus } from '@orbit/shared';
import { englishTranslator, useLocale } from '../../lib/locale';
import './FeedbackParts.css';

// What the sender's card (GuideFeedback.tsx) and Admin → User feedback (pages/AdminUserFeedbackPage.tsx) both draw.

export const FEEDBACK_STATUS_KEY = {
  new: 'common.feedbackStatusNew',
  planned: 'common.feedbackStatusPlanned',
  resolved: 'common.feedbackStatusResolved',
  declined: 'common.feedbackStatusDeclined',
} as const satisfies Record<UserFeedbackStatus, string>;

export function FeedbackStatus({ status }: { status: UserFeedbackStatus }) {
  const { t } = useLocale();
  return <span className="feedback-status" data-status={status}>{t(FEEDBACK_STATUS_KEY[status])}</span>;
}

/** The headings the server writes in a report (help-ask-feedback.ts `draftReport`), drawn bold where they stand. */
const HEADINGS = [
  'server.feedbackDid', 'server.feedbackHappened', 'server.feedbackExpected', 'server.feedbackWhere', 'server.feedbackOften',
  'server.feedbackDifficulty', 'server.feedbackWish',
] as const;

/** A report as plain text: nothing in it is a link or a picture. */
export function FeedbackReport({ report }: { report: string }) {
  const { t } = useLocale();
  // The sender's language may be another one than the reader's.
  const headings = new Set<string>(HEADINGS.flatMap((key) => [t(key), englishTranslator.t(key)]));
  return (
    <div className="guide-feedback-report">
      {report.split('\n').map((line, i) => (headings.has(line) ? <b key={i}>{line}</b> : <span key={i}>{line}</span>))}
    </div>
  );
}
