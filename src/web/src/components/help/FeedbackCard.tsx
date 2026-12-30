import { useContext, useState } from 'react';
import { CloseOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { GuideFeedbackKind, UserFeedbackDetail } from '@orbit/shared';
import { useLocale } from '../../lib/locale';
import type { FeedbackAttachment } from '../../lib/feedbackReference';
import { sessionFeedbackQuery, userFeedbackQuery } from '../../lib/help/userFeedback';
import { PublicLinkResolverCtx } from '../../lib/publicLinks';
import { meQuery } from '../../lib/queries';
import { ExportCtx } from '../ToolBlocks';
import { FeedbackReport, FeedbackStatus } from './FeedbackParts';
import './FeedbackParts.css';

// A report from Admin → User feedback where a session is about it (docs/mocks/guide-in-ask board 10 part 2).

type Translate = ReturnType<typeof useLocale>['t'];

const facts = (t: Translate, kind: GuideFeedbackKind, sender: string, images: number) =>
  [t(kind === 'bug' ? 'common.feedbackBug' : 'common.feedbackRequest'), sender, images ? t('admin.userFeedbackImages', { count: images }) : null].filter(Boolean).join(' · ');

/** On the New Session composer: the report its message will carry, until it is removed. */
export function FeedbackDraftCard({ report, onRemove }: { report: FeedbackAttachment; onRemove: () => void }) {
  const { t } = useLocale();
  return (
    <span className="feedback-card">
      <span className="feedback-card-icon" aria-hidden>✦</span>
      <span className="feedback-card-words">
        <b>{report.title}</b>
        <small>{facts(t, report.kind, report.sender, report.images.length)}</small>
      </span>
      <button type="button" className="feedback-card-remove" onClick={onRemove} aria-label={t('sessions.consoleFeedbackRemove')}><CloseOutlined /></button>
    </span>
  );
}

interface CardProps {
  id: string;
  title: string;
  /** Set when the message was the report alone, so the card is what a find or a jump lands on. */
  seq?: number;
  turnId?: string;
}

/**
 * The report a session was started from, above the message that carried it, in the task start card's shape. Its title
 * is the message's own; the rest, and the way to it, are an administrator's.
 */
export function FeedbackStartCard(props: CardProps) {
  const outside = useContext(ExportCtx) !== null;
  const published = useContext(PublicLinkResolverCtx) !== null;
  return outside || published ? <StartCard {...props} /> : <SignedInStartCard {...props} />;
}

function SignedInStartCard(props: CardProps) {
  const admin = useQuery({ ...meQuery(), enabled: false }).data?.role === 'ADMIN';
  const { data } = useQuery({ ...userFeedbackQuery(props.id), enabled: admin });
  return <StartCard {...props} admin={admin} report={data} />;
}

function StartCard({ id, title, seq, turnId, admin, report }: CardProps & { admin?: boolean; report?: UserFeedbackDetail }) {
  const { t } = useLocale();
  const [shown, setShown] = useState(false);
  const folds = !!report && (report.report.includes('\n') || report.report.length > 140);
  return (
    <div className="tsc-wrap">
      <div className="tsc feedback-start" data-seq={seq} data-turn-id={turnId}>
        <div className="tsc-head">
          <span className="tsc-mark" aria-hidden>✦</span>
          <span>{t('sessions.consoleFeedbackFrom')}</span>
          {report && <FeedbackStatus status={report.status} />}
        </div>
        <div className="tsc-title">{title}</div>
        {report && <div className="tsc-where">{facts(t, report.feedback, report.sender.name, report.images)}</div>}
        {report && <div className={`tsc-desc${folds && !shown ? ' is-folded' : ''}`}><FeedbackReport report={report.report} /></div>}
        {admin && (
          <div className="tsc-links">
            {folds && (
              <button type="button" className="tsc-more" onClick={() => setShown(!shown)}>
                {t(shown ? 'projects.taskStartHideDetails' : 'projects.taskStartShowDetails')}
              </button>
            )}
            <Link to={`/admin/user-feedback/${id}`}>{t('sessions.consoleFeedbackOpen')}</Link>
          </div>
        )}
      </div>
    </div>
  );
}

/** The same card at the start of a session whose message names no report, being from before messages did. For administrators. */
export function SessionFeedbackCard({ sessionId }: { sessionId: string }) {
  const report = useQuery(sessionFeedbackQuery(sessionId)).data?.report;
  return report ? <FeedbackStartCard id={report.id} title={report.title} /> : null;
}
