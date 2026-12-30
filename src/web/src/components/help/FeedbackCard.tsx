import { useContext } from 'react';
import { CloseOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useLocale } from '../../lib/locale';
import type { FeedbackAttachment } from '../../lib/feedbackReference';
import { sessionFeedbackQuery, userFeedbackQuery } from '../../lib/help/userFeedback';
import { PublicLinkResolverCtx } from '../../lib/publicLinks';
import { meQuery } from '../../lib/queries';
import { ExportCtx } from '../ToolBlocks';
import { FEEDBACK_STATUS_KEY } from './FeedbackParts';
import './FeedbackParts.css';

// A report from Admin → User feedback where a session is about it (docs/mocks/guide-in-ask board 10 part 2).

function Words({ title, kind, sender, images }: { title: string; kind?: FeedbackAttachment['kind']; sender?: string; images?: number }) {
  const { t } = useLocale();
  return (
    <>
      <span className="feedback-card-icon" aria-hidden>✦</span>
      <span className="feedback-card-words">
        <b>{title}</b>
        {kind && (
          <small>
            {[t(kind === 'bug' ? 'common.feedbackBug' : 'common.feedbackRequest'), sender, images ? t('admin.userFeedbackImages', { count: images }) : null].filter(Boolean).join(' · ')}
          </small>
        )}
      </span>
    </>
  );
}

/** On the New Session composer: the report its message will carry, until it is removed. */
export function FeedbackDraftCard({ report, onRemove }: { report: FeedbackAttachment; onRemove: () => void }) {
  const { t } = useLocale();
  return (
    <span className="feedback-card">
      <Words title={report.title} kind={report.kind} sender={report.sender} images={report.images.length} />
      <button type="button" className="feedback-card-remove" onClick={onRemove} aria-label={t('sessions.consoleFeedbackRemove')}><CloseOutlined /></button>
    </span>
  );
}

/** On the message that carried it. Its title is the message's own; the rest, and the way to it, are an administrator's. */
export function FeedbackMessageCard({ id, title }: { id: string; title: string }) {
  const outside = useContext(ExportCtx) !== null;
  const published = useContext(PublicLinkResolverCtx) !== null;
  if (outside || published) return <span className="feedback-card"><Words title={title} /></span>;
  return <AdminMessageCard id={id} title={title} />;
}

function AdminMessageCard({ id, title }: { id: string; title: string }) {
  const admin = useQuery({ ...meQuery(), enabled: false }).data?.role === 'ADMIN';
  const { data } = useQuery({ ...userFeedbackQuery(id), enabled: admin });
  const words = <Words title={title} kind={data?.feedback} sender={data?.sender.name} images={data?.images} />;
  return admin ? <Link className="feedback-card" to={`/admin/user-feedback/${id}`}>{words}</Link> : <span className="feedback-card">{words}</span>;
}

/** Under the title of a session started from a report, for administrators: the way back to it, and where it stands. */
export function SessionFeedbackLine({ sessionId }: { sessionId: string }) {
  const { t } = useLocale();
  const report = useQuery(sessionFeedbackQuery(sessionId)).data?.report;
  if (!report) return null;
  return (
    <div className="session-feedback-line">
      <span>{t('sessions.consoleFeedbackFrom')}</span>
      <Link to={`/admin/user-feedback/${report.id}`}>{report.title}</Link>
      <span>{t(FEEDBACK_STATUS_KEY[report.status])}</span>
    </div>
  );
}
