import { useMemo, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  USER_FEEDBACK_NOTE_CHARS, USER_FEEDBACK_STATUSES, type GuideFeedbackKind, type UserFeedbackDetail, type UserFeedbackStatus,
} from '@orbit/shared';
import { copyUserFeedbackImage, fetchUserFeedbackImageUrl } from '../api';
import { SameOriginLink } from '../components/SameOriginLink';
import { FEEDBACK_STATUS_KEY, FeedbackReport, FeedbackStatus } from '../components/help/FeedbackParts';
import { SettingsCard, SettingsHeader } from '../components/settings';
import { AttachmentImage, AttachmentResolverContext } from '../components/Transcript';
import { Button } from '../components/ui/Button';
import { Radio, RadioGroup } from '../components/ui/Radio';
import { Segmented } from '../components/ui/Segmented';
import { Spinner } from '../components/ui/Spinner';
import { Textarea } from '../components/ui/Textarea';
import { answerUserFeedback, createUserFeedbackTask, USER_FEEDBACK_KEY, userFeedbackListQuery, userFeedbackQuery } from '../lib/help/userFeedback';
import { keyFixTarget, setKeyFixHandoff } from '../lib/keyFixPrompt';
import { useLocale } from '../lib/locale';
import { timeAgo } from '../lib/modelTierAdaptive';
import { workspacesQuery } from '../lib/queries';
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

/** One report (board 09 part 2): what was sent, the answer its sender reads, and the task an administrator may make of it. */
export function AdminUserFeedbackDetailPage() {
  const { t } = useLocale();
  const { id = '' } = useParams();
  const one = useQuery(userFeedbackQuery(id));
  return (
    <div className="settings-page">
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
  const facts: Array<[string, string | null]> = [
    [t('admin.userFeedbackName'), report.sender.name],
    [t('admin.userFeedbackEmail'), report.sender.email],
    [t('admin.userFeedbackWhen'), time(report.sentAt)],
    [t('admin.userFeedbackPage'), report.page],
    [t('admin.userFeedbackVersion'), report.client],
  ];
  return (
    <>
      <SettingsHeader title={<><Kind kind={report.feedback} />{report.title}</>} />
      <div className="user-feedback-columns">
        <div className="user-feedback-column">
          <section className="user-feedback-card"><FeedbackReport report={report.report} /></section>
          {report.attachmentIds.length > 0 && (
            <section className="user-feedback-card">
              <h2>{t('admin.userFeedbackScreenshots')}</h2>
              <AttachmentResolverContext.Provider value={resolveImage}>
                <div className="user-feedback-images">{report.attachmentIds.map((id) => <AttachmentImage key={id} id={id} />)}</div>
              </AttachmentResolverContext.Provider>
            </section>
          )}
        </div>
        <div className="user-feedback-column">
          <Answer report={report} time={time} />
          <NewSession report={report} time={time} />
          <Task report={report} />
          <section className="user-feedback-card">
            <h2>{t('admin.userFeedbackSentBy')}</h2>
            <dl>{facts.map(([name, value]) => value && <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
          </section>
        </div>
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

function Answer({ report, time }: { report: UserFeedbackDetail; time: (at: string) => string }) {
  const { t } = useLocale();
  const toast = useToast();
  const keep = useKeepReport();
  const { answer } = report;
  const [status, setStatus] = useState(answer.status);
  const [note, setNote] = useState(answer.note ?? '');
  const save = useMutation({
    mutationFn: () => answerUserFeedback(report.id, { status, note }),
    onSuccess: (next) => { keep(next); toast.success(t('admin.userFeedbackSaved')); },
    onError: (error: Error) => toast.error(t('admin.userFeedbackSaveError'), error.message),
  });
  const changed = status !== answer.status || note.trim() !== (answer.note ?? '');
  return (
    <section className="user-feedback-card">
      <h2 id="user-feedback-status">{t('admin.userFeedbackStatus')}</h2>
      <RadioGroup className="user-feedback-statuses" aria-labelledby="user-feedback-status" value={status} disabled={save.isPending} onValueChange={setStatus}>
        {USER_FEEDBACK_STATUSES.map((value) => <Radio key={value} value={value}>{t(FEEDBACK_STATUS_KEY[value])}</Radio>)}
      </RadioGroup>
      <Textarea
        aria-label={t('admin.userFeedbackNoteAria')}
        placeholder={t('admin.userFeedbackNotePlaceholder')}
        autoSize={{ minRows: 2, maxRows: 10 }}
        maxLength={USER_FEEDBACK_NOTE_CHARS}
        value={note}
        readOnly={save.isPending}
        onChange={(e) => setNote(e.target.value)}
      />
      <p>{t('admin.userFeedbackNoteHint', { name: report.sender.name })}</p>
      {answer.by && answer.at && <p>{t('admin.userFeedbackAnsweredBy', { name: answer.by, time: time(answer.at) })}</p>}
      <Button variant="primary" className="user-feedback-save" disabled={!changed} loading={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</Button>
    </section>
  );
}

/** Opens New Session with the report as its first message and copies of its screenshots: the administrator picks where, and sends it. */
function NewSession({ report, time }: { report: UserFeedbackDetail; time: (at: string) => string }) {
  const { t } = useLocale();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const open = useMutation({
    mutationFn: async () => {
      const copies = await Promise.allSettled(report.attachmentIds.map((id, i) => copyUserFeedbackImage(report.id, id, `screenshot-${i + 1}`)));
      // One its sender deleted since, for example: the report goes without it.
      if (copies.some((copy) => copy.status === 'rejected')) toast.error(t('admin.userFeedbackSessionImagesError'));
      const ask = report.feedback === 'bug'
        ? 'Find out what causes this bug and fix it.'
        : 'Look into this feature request and propose how to build it before you change anything.';
      setKeyFixHandoff({
        label: report.title,
        text: `${ask}\n\nTitle: ${report.title}\n\n${report.description}`,
        feedback: { id: report.id, images: copies.flatMap((copy) => (copy.status === 'fulfilled' ? [copy.value] : [])) },
      });
      navigate(keyFixTarget(settingsReturnPath(), await qc.fetchQuery(workspacesQuery()).catch(() => undefined)));
    },
  });
  return (
    <section className="user-feedback-card">
      <h2>{t('admin.userFeedbackSession')}</h2>
      {report.sessions.length > 0 && (
        <ul className="user-feedback-sessions">
          {report.sessions.map((session) => (
            <li key={session.id}>
              {/* Whether another admin may open it is up to its account. */}
              {session.mine
                ? <SameOriginLink href={sessionHref(session.id)}>{session.title}</SameOriginLink>
                : t('admin.userFeedbackSessionOther', { name: session.startedBy ?? '—' })}
              <span>{time(session.startedAt)}</span>
            </li>
          ))}
        </ul>
      )}
      <p>{t('admin.userFeedbackSessionHint')}</p>
      <Button loading={open.isPending} onClick={() => open.mutate()}>{t('admin.userFeedbackNewSession')}</Button>
    </section>
  );
}

function Task({ report }: { report: UserFeedbackDetail }) {
  const { t } = useLocale();
  const toast = useToast();
  const keep = useKeepReport();
  const create = useMutation({
    mutationFn: () => createUserFeedbackTask(report.id),
    onSuccess: keep,
    onError: (error: Error) => toast.error(t('admin.userFeedbackCreateTaskError'), error.message),
  });
  const { task } = report;
  return (
    <section className="user-feedback-card">
      <h2>{t('admin.userFeedbackTask')}</h2>
      {!task ? (
        <>
          <p>{t('admin.userFeedbackTaskNone')}</p>
          <Button loading={create.isPending} onClick={() => create.mutate()}>{t('admin.userFeedbackCreateTask')}</Button>
        </>
      ) : task.mine ? (
        <SameOriginLink href={`/tasks/${encodeURIComponent(task.id)}`}>{t('admin.userFeedbackOpenTask')}</SameOriginLink>
      ) : (
        // It is in the other admin's own account.
        <p>{t('admin.userFeedbackTaskOther', { name: task.ownerName, title: task.title })}</p>
      )}
    </section>
  );
}
