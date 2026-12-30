import { useMemo, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DeleteOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  USER_FEEDBACK_NOTE_CHARS, USER_FEEDBACK_STATUSES, type GuideFeedbackKind, type UserFeedbackDetail, type UserFeedbackSession,
  type UserFeedbackStatus, type UserFeedbackUpdate,
} from '@orbit/shared';
import { copyUserFeedbackImage, fetchUserFeedbackImageUrl } from '../api';
import { SameOriginLink } from '../components/SameOriginLink';
import { FEEDBACK_STATUS_KEY, FeedbackReport, FeedbackStatus } from '../components/help/FeedbackParts';
import { SettingsCard, SettingsHeader } from '../components/settings';
import { AttachmentImage, AttachmentResolverContext } from '../components/Transcript';
import { Button } from '../components/ui/Button';
import { Popconfirm } from '../components/ui/Popconfirm';
import { Radio, RadioGroup } from '../components/ui/Radio';
import { Segmented } from '../components/ui/Segmented';
import { Spinner } from '../components/ui/Spinner';
import { Textarea } from '../components/ui/Textarea';
import { taskStatusLabel } from '../components/TaskStatusPill';
import { addUserFeedbackUpdate, deleteUserFeedbackUpdate, USER_FEEDBACK_KEY, userFeedbackListQuery, userFeedbackQuery } from '../lib/help/userFeedback';
import { keyFixTarget, setKeyFixHandoff } from '../lib/keyFixPrompt';
import { useLocale } from '../lib/locale';
import { timeAgo } from '../lib/modelTierAdaptive';
import { workspacesQuery } from '../lib/queries';
import { SESSION_MARKS, sessionDisplayState, sessionMarks, sessionMarkWord } from '../lib/sessionDisplay';
import { settingsReturnPath } from '../lib/settingsReturn';
import { sessionHref } from '../lib/taskRunHandoff';
import { useToast } from '../lib/toast';
import './AdminUserFeedbackPage.css';

const HOME = '/admin/user-feedback';

function Kind({ kind }: { kind: GuideFeedbackKind }) {
  const { t } = useLocale();
  return <span className="user-feedback-kind" data-kind={kind}>{t(kind === 'bug' ? 'common.feedbackBug' : 'common.feedbackRequest')}</span>;
}

/**
 * Admin → User feedback (docs/mocks/guide-in-ask board 09 part 1): the bug reports and feature requests people sent from
 * the assistant, for every administrator, by status. It opens on New.
 */
export function AdminUserFeedbackPage() {
  const { t } = useLocale();
  const [params, setParams] = useSearchParams();
  const asked = params.get('status') ?? 'new';
  const status = (USER_FEEDBACK_STATUSES as readonly string[]).includes(asked) ? (asked as UserFeedbackStatus) : null;
  const list = useInfiniteQuery(userFeedbackListQuery(status));
  const counts = list.data?.pages[0].counts;
  const now = Date.now();
  const label = (words: string, count: number | undefined) => <>{words}{count !== undefined && <span className="user-feedback-count">{count}</span>}</>;
  return (
    <div className="settings-page">
      <SettingsHeader title={t('admin.navUserFeedback')} description={t('admin.userFeedbackDesc')} />
      <Segmented
        className="user-feedback-filter"
        aria-label={t('admin.userFeedbackStatusAria')}
        value={status ?? 'all'}
        onValueChange={(next) => setParams(next === 'new' ? {} : { status: next }, { replace: true })}
        options={[
          ...USER_FEEDBACK_STATUSES.map((value) => ({ value: value as string, label: label(t(FEEDBACK_STATUS_KEY[value]), counts?.[value]) })),
          { value: 'all', label: label(t('admin.userFeedbackAll'), counts && Object.values(counts).reduce((sum, n) => sum + n, 0)) },
        ]}
      />
      {list.isPending ? (
        <Spinner />
      ) : list.isError && !list.data ? (
        <p className="admin-signin-error" role="alert">{t('admin.userFeedbackLoadError', { error: list.error.message })}</p>
      ) : (
        <SettingsCard>
          {list.data.pages[0].rows.length === 0 && <p className="user-feedback-empty">{t('admin.userFeedbackEmpty')}</p>}
          {list.data.pages.flatMap((page) => page.rows).map((row) => (
            <Link key={row.id} className="user-feedback-row" data-row-focus to={`${HOME}/${row.id}`}>
              <span className="user-feedback-row-text">
                <span className="user-feedback-row-title"><Kind kind={row.feedback} />{row.title}</span>
                <span className="user-feedback-row-meta">
                  {[
                    row.sender.name,
                    timeAgo(row.sentAt, now, t),
                    row.page,
                    row.images > 0 ? t('admin.userFeedbackImages', { count: row.images }) : null,
                    row.sessions.length > 0 ? t('admin.userFeedbackSessions', { count: row.sessions.length }) : null,
                    row.task ? t('admin.userFeedbackTaskLine', { title: row.task.title }) : null,
                  ].filter(Boolean).join(' · ')}
                </span>
              </span>
              <FeedbackStatus status={row.status} />
              <RightOutlined className="user-feedback-chevron" />
            </Link>
          ))}
        </SettingsCard>
      )}
      {list.hasNextPage && (
        <Button className="user-feedback-more" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('admin.userFeedbackMore')}</Button>
      )}
    </div>
  );
}

/** One report (board 10): what was sent, the sessions started from it, and what its sender was told since (board 11). */
export function AdminUserFeedbackDetailPage() {
  const { t } = useLocale();
  const { id = '' } = useParams();
  const one = useQuery(userFeedbackQuery(id));
  return (
    <div className="settings-page user-feedback-detail">
      <Link className="user-feedback-back" to={HOME}><LeftOutlined /> {t('admin.navUserFeedback')}</Link>
      {one.isPending ? (
        <Spinner />
      ) : one.isError && !one.data ? (
        <p className="admin-signin-error" role="alert">{t('admin.userFeedbackLoadError', { error: one.error.message })}</p>
      ) : (
        <Report key={one.data.id} report={one.data} />
      )}
    </div>
  );
}

function Report({ report }: { report: UserFeedbackDetail }) {
  const { t, resolved } = useLocale();
  const time = (at: string) => new Date(at).toLocaleString(resolved, { dateStyle: 'medium', timeStyle: 'short' });
  const resolveImage = useMemo(() => (id: string) => fetchUserFeedbackImageUrl(report.id, id), [report.id]);
  return (
    <>
      <SettingsHeader
        title={<><Kind kind={report.feedback} />{report.title}</>}
        description={[report.sender.name, report.sender.email, time(report.sentAt), report.page, report.client].filter(Boolean).join(' · ')}
        action={<NewSession report={report} />}
      />
      <div className="user-feedback-columns">
        <div className="user-feedback-column">
          <section className="user-feedback-card user-feedback-report">
            <FeedbackReport report={report.report} />
            {report.attachmentIds.length > 0 && (
              <AttachmentResolverContext.Provider value={resolveImage}>
                <div className="user-feedback-images">{report.attachmentIds.map((id) => <AttachmentImage key={id} id={id} />)}</div>
              </AttachmentResolverContext.Provider>
            )}
          </section>
          <Sessions report={report} time={time} />
        </div>
        <Updates report={report} time={time} />
      </div>
    </>
  );
}

/** What a change to a report answers with is shown at once; the lists and the nav's count are read again. */
function useKeepReport() {
  const qc = useQueryClient();
  return (next: UserFeedbackDetail) => {
    qc.setQueryData(userFeedbackQuery(next.id).queryKey, next);
    void qc.invalidateQueries({ queryKey: [...USER_FEEDBACK_KEY, 'list'] });
  };
}

/** What the admins and their agents told the sender, and where the next one is written (board 11 part 2). */
function Updates({ report, time }: { report: UserFeedbackDetail; time: (at: string) => string }) {
  const { t } = useLocale();
  const toast = useToast();
  const keep = useKeepReport();
  const { name } = report.sender;
  // Null until the administrator picks one, so that an agent's change shows here.
  const [picked, setPicked] = useState<UserFeedbackStatus | null>(null);
  const status = picked ?? report.status;
  const [note, setNote] = useState('');
  const send = useMutation({
    mutationFn: () => addUserFeedbackUpdate(report.id, { note, ...(status !== report.status ? { status } : {}) }),
    onSuccess: (next) => { keep(next); setPicked(null); setNote(''); toast.success(t('admin.userFeedbackUpdateSent')); },
    onError: (error: Error) => toast.error(t('admin.userFeedbackUpdateError'), error.message),
  });
  return (
    <section className="user-feedback-card">
      <h2>{t('admin.userFeedbackUpdates', { name })}</h2>
      {report.updates.length === 0 && <p>{t('admin.userFeedbackUpdatesNone')}</p>}
      {report.updates.map((update) => <Update key={update.id} report={report} update={update} time={time(update.at)} />)}
      <RadioGroup className="user-feedback-statuses" aria-label={t('admin.userFeedbackUpdateStatusAria')} value={status} disabled={send.isPending} onValueChange={setPicked}>
        {USER_FEEDBACK_STATUSES.map((value) => <Radio key={value} value={value}>{t(FEEDBACK_STATUS_KEY[value])}</Radio>)}
      </RadioGroup>
      <Textarea
        aria-label={t('admin.userFeedbackUpdateAria')}
        placeholder={t('admin.userFeedbackUpdatePlaceholder')}
        autoSize={{ minRows: 2, maxRows: 10 }}
        maxLength={USER_FEEDBACK_NOTE_CHARS}
        value={note}
        readOnly={send.isPending}
        onChange={(e) => setNote(e.target.value)}
      />
      <p>{t('admin.userFeedbackUpdateHint', { name })}</p>
      <div className="user-feedback-save">
        <Button variant="primary" disabled={status === report.status && !note.trim()} loading={send.isPending} onClick={() => send.mutate()}>{t('admin.userFeedbackSendUpdate')}</Button>
      </div>
    </section>
  );
}

function Update({ report, update, time }: { report: UserFeedbackDetail; update: UserFeedbackUpdate; time: string }) {
  const { t } = useLocale();
  const toast = useToast();
  const keep = useKeepReport();
  const by = update.mine
    ? t(update.agent ? 'admin.userFeedbackYourAgent' : 'admin.userFeedbackYou')
    : update.by && (update.agent ? t('common.feedbackByAgent', { name: update.by }) : update.by);
  const facts = [
    by,
    update.session && <SameOriginLink href={sessionHref(update.session.id)}>{update.session.title}</SameOriginLink>,
    time,
    update.status && t('common.feedbackMarked', { status: t(FEEDBACK_STATUS_KEY[update.status]) }),
    t(update.read ? 'admin.userFeedbackRead' : 'admin.userFeedbackUnread'),
  ].filter(Boolean);
  return (
    <div className="user-feedback-update">
      <div>
        {update.note}
        <small>{facts.map((fact, i) => <span key={i}>{i > 0 && ' · '}{fact}</span>)}</small>
      </div>
      <Popconfirm
        trigger={<button type="button" className="user-feedback-delete" aria-label={t('admin.userFeedbackDeleteUpdate')}><DeleteOutlined /></button>}
        title={t('admin.userFeedbackDeleteUpdate')}
        description={t('admin.userFeedbackDeleteUpdateBody', { name: report.sender.name })}
        confirmText={t('common.delete')}
        danger
        onConfirm={() => deleteUserFeedbackUpdate(report.id, update.id).then(keep, (error: Error) => toast.error(t('admin.userFeedbackDeleteUpdateError'), error.message))}
      />
    </div>
  );
}

/** Opens New Session with the report on its message and copies of its screenshots: the administrator picks where, and sends it. */
function NewSession({ report }: { report: UserFeedbackDetail }) {
  const { t } = useLocale();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const open = useMutation({
    mutationFn: async () => {
      const copies = await Promise.allSettled(report.attachmentIds.map((id, i) => copyUserFeedbackImage(report.id, id, `screenshot-${i + 1}`)));
      // One its sender deleted since, for example: the report goes without it.
      if (copies.some((copy) => copy.status === 'rejected')) toast.error(t('admin.userFeedbackSessionImagesError'));
      setKeyFixHandoff({
        label: report.title,
        text: report.feedback === 'bug'
          ? 'Find out what causes this bug and fix it.'
          : 'Look into this feature request and propose how to build it before you change anything.',
        feedback: {
          id: report.id, title: report.title, kind: report.feedback, sender: report.sender.name,
          images: copies.flatMap((copy) => (copy.status === 'fulfilled' ? [copy.value] : [])),
        },
      });
      navigate(keyFixTarget(settingsReturnPath(), await qc.fetchQuery(workspacesQuery()).catch(() => undefined)));
    },
  });
  return <Button variant="primary" loading={open.isPending} onClick={() => open.mutate()}>{t('admin.userFeedbackNewSession')}</Button>;
}

type Translate = ReturnType<typeof useLocale>['t'];

/** Where a session stands, in one word: what it is doing or waits for first, then what came of it. */
function sessionStanding(session: UserFeedbackSession, t: Translate): { word: string; tone: 'running' | 'amber' | 'green' | 'red' | 'grey' } | null {
  const state = session.facts && sessionDisplayState(session.facts, t);
  const mark = (session.facts && sessionMarks(session.facts))?.[0];
  if (state?.phase === 'RUNNING' && mark !== 'NEEDS_YOU') return { word: state.word, tone: 'running' };
  // Another administrator's waits on them, not on the reader.
  if (mark === 'NEEDS_YOU' && session.mine) return { word: sessionMarkWord(mark, t), tone: 'amber' };
  if (session.merged) return { word: t('admin.userFeedbackMerged'), tone: 'green' };
  if (session.completed) return { word: t('common.statusCompleted'), tone: 'grey' };
  if (mark && mark !== 'NEEDS_YOU') return { word: sessionMarkWord(mark, t), tone: SESSION_MARKS[mark].tone };
  return state && { word: state.word, tone: 'grey' };
}

/** The work on the report: the sessions started from it, after the task one made before board 10 may have. */
function Sessions({ report, time }: { report: UserFeedbackDetail; time: (at: string) => string }) {
  const { t } = useLocale();
  const { task, sessions } = report;
  return (
    <section className="user-feedback-card">
      <h2>{t('admin.userFeedbackSessionsTitle')}</h2>
      {!task && sessions.length === 0 && <p>{t('admin.userFeedbackSessionsNone')}</p>}
      {task && (
        <Work
          // It is in the other admin's own account.
          href={task.mine ? `/tasks/${encodeURIComponent(task.id)}` : null}
          title={task.mine ? t('admin.userFeedbackTaskLine', { title: task.title }) : t('admin.userFeedbackTaskOther', { name: task.ownerName })}
          about={task.mine ? t('admin.userFeedbackYou') : null}
          standing={{ word: taskStatusLabel(task.status, undefined, undefined, undefined, t), tone: 'grey' }}
        />
      )}
      {sessions.map((session) => (
        <Work
          key={session.id}
          // Whether another admin may open it is up to its account.
          href={session.mine ? sessionHref(session.id) : null}
          title={session.mine ? session.title : t('admin.userFeedbackSessionOther', { name: session.startedBy ?? '—' })}
          about={[session.mine ? t('admin.userFeedbackYou') : null, session.workspace, time(session.startedAt)].filter(Boolean).join(' · ')}
          standing={sessionStanding(session, t)}
        />
      ))}
    </section>
  );
}

function Work({ href, title, about, standing }: { href: string | null; title: string | null; about: string | null; standing: ReturnType<typeof sessionStanding> }) {
  const row = (
    <>
      <span className="user-feedback-dot" data-tone={standing?.tone} />
      <span className="user-feedback-row-text">
        <span className="user-feedback-work-title">{title}</span>
        {about && <span className="user-feedback-row-meta">{about}</span>}
      </span>
      {standing && <span className="user-feedback-standing" data-tone={standing.tone}>{standing.word}</span>}
      <RightOutlined className="user-feedback-chevron" style={href ? undefined : { visibility: 'hidden' }} />
    </>
  );
  return href
    ? <SameOriginLink className="user-feedback-work" href={href}>{row}</SameOriginLink>
    : <div className="user-feedback-work">{row}</div>;
}
