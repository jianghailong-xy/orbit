import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DeleteOutlined, LeftOutlined, RightOutlined, RobotOutlined } from '@ant-design/icons';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  USER_FEEDBACK_NOTE_CHARS, USER_FEEDBACK_STATUSES, type GuideFeedbackKind, type UserFeedbackDetail, type UserFeedbackRow, type UserFeedbackSession,
  type UserFeedbackStatus, type UserFeedbackUpdate,
} from '@orbit/shared';
import { copyUserFeedbackImage, fetchUserFeedbackImageUrl } from '../api';
import { SameOriginLink } from '../components/SameOriginLink';
import { FEEDBACK_STATUS_KEY, FeedbackEvent, FeedbackReport, FeedbackSaid } from '../components/help/FeedbackParts';
import { SettingsHeader } from '../components/settings';
import { AttachmentImage, AttachmentResolverContext } from '../components/Transcript';
import { Avatar } from '../components/ui/Avatar';
import { Button } from '../components/ui/Button';
import { Popconfirm } from '../components/ui/Popconfirm';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import { Textarea } from '../components/ui/Textarea';
import { taskStatusLabel } from '../components/TaskStatusPill';
import { addUserFeedbackUpdate, deleteUserFeedbackUpdate, readFeedbackReplies, USER_FEEDBACK_KEY, userFeedbackListQuery, userFeedbackQuery } from '../lib/help/userFeedback';
import { isTypingTarget } from '../lib/helpDrawer';
import { keyFixTarget, setKeyFixHandoff } from '../lib/keyFixPrompt';
import { useLocale } from '../lib/locale';
import { timeAgo } from '../lib/modelTierAdaptive';
import { useSideFit } from '../lib/panelLayout';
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

/** Where the list and a report stop fitting side by side, beside the nav (docs/mocks/user-feedback-columns). */
const COLUMNS = { width: 400, keepMain: 460, dockAt: 1140 } as const;

/**
 * Admin → User feedback (docs/mocks/user-feedback-columns): the bug reports and feature requests people sent from the
 * assistant, for every administrator, grouped by status, and the one that is open beside them. It opens on the first
 * report. In a narrow window it shows the list or the report, one at a time.
 */
export function AdminUserFeedbackPage() {
  const { t } = useLocale();
  const { id } = useParams();
  const page = useRef<HTMLDivElement>(null);
  const both = useSideFit(page, COLUMNS) === 'docked';
  // What was typed for each report and not sent, so that looking at another one keeps it.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  return (
    <div ref={page} className="user-feedback-page" data-open={id ? '' : undefined}>
      {(both || !id) && <Reports openId={id} openFirst={both} />}
      {id ? (
        <Detail
          key={id}
          id={id}
          back={both ? null : <Link className="user-feedback-back" to={HOME}><LeftOutlined /> {t('admin.navUserFeedback')}</Link>}
          draft={drafts[id] ?? ''}
          onDraft={(draft) => setDrafts((all) => ({ ...all, [id]: draft }))}
        />
      ) : both && <div className="user-feedback-detail" />}
    </div>
  );
}

/** The first page also has the older reports with a new reply, which a later page repeats. */
const once = (rows: UserFeedbackRow[]) => [...new Map(rows.map((row) => [row.id, row])).values()];

/** The reports, grouped by status as the session list groups its rows. Each status is read by itself, a page at a time. */
function Reports({ openId, openFirst }: { openId: string | undefined; openFirst: boolean }) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const lists = {
    new: useInfiniteQuery(userFeedbackListQuery('new')),
    planned: useInfiniteQuery(userFeedbackListQuery('planned')),
    resolved: useInfiniteQuery(userFeedbackListQuery('resolved')),
    declined: useInfiniteQuery(userFeedbackListQuery('declined')),
  };
  const groups = USER_FEEDBACK_STATUSES.map((status) => ({ status, list: lists[status], rows: once(lists[status].data?.pages.flatMap((page) => page.rows) ?? []) }));
  const pending = groups.some(({ list }) => list.isPending);
  const failed = groups.find(({ list }) => list.isError && !list.data)?.list.error;
  // Not before the groups above it are read.
  const top = groups.find(({ list, rows }) => list.isPending || rows.length > 0)?.rows[0]?.id;
  // In the address, so that it stays open when its status changes.
  useEffect(() => {
    if (openFirst && !openId && top) navigate(`${HOME}/${top}`, { replace: true });
  }, [openFirst, openId, top, navigate]);
  // Up/Down open the report above or below, as in the session list, and stop at the ends. Read at the key press and moved
  // on by it, so that a key pressed again before the page has drawn takes the next step.
  const ids = groups.flatMap(({ rows }) => rows.map((row) => row.id));
  const cursor = useRef({ ids, openId });
  useLayoutEffect(() => { cursor.current = { ids, openId }; });
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!openFirst) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || isTypingTarget(e.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      // The closed status menu opens on them.
      if (e.target instanceof Element && e.target.closest('[role="combobox"]')) return;
      const { ids, openId } = cursor.current;
      const down = e.key === 'ArrowDown';
      const at = ids.indexOf(openId ?? '');
      const next = ids[at === -1 ? (down ? 0 : ids.length - 1) : at + (down ? 1 : -1)];
      if (!next) return;
      e.preventDefault();
      cursor.current = { ids, openId: next };
      navigate(`${HOME}/${next}`);
      const row = list.current?.querySelector<HTMLElement>(`[data-report="${CSS.escape(next)}"]`);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openFirst, navigate]);
  const now = Date.now();
  return (
    <section className="user-feedback-list" aria-label={t('admin.navUserFeedback')}>
      <h1>{t('admin.navUserFeedback')}</h1>
      <div ref={list} className="user-feedback-rows autohide-scrollbar">
        {groups.map(({ status, list, rows }) => rows.length > 0 && (
          <Fragment key={status}>
            <h2 className="session-section-head">{t(FEEDBACK_STATUS_KEY[status])}</h2>
            {rows.map((row) => (
              <Link key={row.id} className="user-feedback-row" data-row-focus data-report={row.id} aria-current={row.id === openId || undefined} to={`${HOME}/${row.id}`}>
                <span className="user-feedback-row-title">{row.newReply && <span className="user-feedback-new" aria-hidden />}<Kind kind={row.feedback} />{row.title}</span>
                <span className="user-feedback-row-meta">
                  {row.newReply && <><b>{t('admin.userFeedbackNewReply')}</b> · </>}
                  {[
                    row.sender.name,
                    timeAgo(row.sentAt, now, t),
                    row.page,
                    row.images > 0 ? t('admin.userFeedbackImages', { count: row.images }) : null,
                    row.sessions.length > 0 ? t('admin.userFeedbackSessions', { count: row.sessions.length }) : null,
                    row.task ? t('admin.userFeedbackTaskLine', { title: row.task.title }) : null,
                  ].filter(Boolean).join(' · ')}
                </span>
              </Link>
            ))}
            {list.hasNextPage && (
              <Button className="user-feedback-more" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('admin.userFeedbackMore')}</Button>
            )}
          </Fragment>
        ))}
        {pending && <Spinner />}
        {failed && <p className="admin-signin-error" role="alert">{t('admin.userFeedbackLoadError', { error: failed.message })}</p>}
        {!pending && !failed && groups.every(({ rows }) => rows.length === 0) && <p className="user-feedback-empty">{t('admin.userFeedbackEmpty')}</p>}
      </div>
    </section>
  );
}

interface Draft { draft: string; onDraft: (draft: string) => void }

/** One report: what was sent, the sessions started from it, what its sender was told since, and where the next update is written. */
function Detail({ id, back, ...draft }: { id: string; back: ReactNode } & Draft) {
  const { t } = useLocale();
  const one = useQuery(userFeedbackQuery(id));
  if (one.data) return <Report report={one.data} back={back} {...draft} />;
  return (
    <div className="user-feedback-detail">
      <div className="user-feedback-scroll">
        <div className="user-feedback-measure">
          {back}
          {one.isError ? <p className="admin-signin-error" role="alert">{t('admin.userFeedbackLoadError', { error: one.error.message })}</p> : <Spinner />}
        </div>
      </div>
    </div>
  );
}

function Report({ report, back, draft, onDraft }: { report: UserFeedbackDetail; back: ReactNode } & Draft) {
  const { t, resolved } = useLocale();
  const time = (at: string) => new Date(at).toLocaleString(resolved, { dateStyle: 'medium', timeStyle: 'short' });
  const resolveImage = useMemo(() => (id: string) => fetchUserFeedbackImageUrl(report.id, id), [report.id]);
  const scroll = useRef<HTMLDivElement>(null);
  // The update just sent goes last, which may be out of sight.
  const [sent, setSent] = useState(0);
  useEffect(() => {
    if (sent && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [sent]);
  return (
    <div className="user-feedback-detail">
      <div ref={scroll} className="user-feedback-scroll">
        <div className="user-feedback-measure">
          {back}
          <SettingsHeader
            title={<><Kind kind={report.feedback} />{report.title}</>}
            description={[report.sender.name, report.sender.email, time(report.sentAt), report.page, report.client].filter(Boolean).join(' · ')}
            action={<><Status report={report} /><NewSession report={report} /></>}
          />
          <FeedbackReport report={report.report} />
          {report.attachmentIds.length > 0 && (
            <AttachmentResolverContext.Provider value={resolveImage}>
              <div className="user-feedback-images">{report.attachmentIds.map((id) => <AttachmentImage key={id} id={id} />)}</div>
            </AttachmentResolverContext.Provider>
          )}
          <Sessions report={report} time={time} />
          <Discussion report={report} time={time} />
        </div>
      </div>
      <div className="user-feedback-measure">
        <Composer report={report} draft={draft} onDraft={onDraft} onSent={() => setSent((n) => n + 1)} />
      </div>
    </div>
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

/** The report's status, changed by itself: the sender sees the change as an update with no note. */
function Status({ report }: { report: UserFeedbackDetail }) {
  const { t } = useLocale();
  const toast = useToast();
  const keep = useKeepReport();
  const change = useMutation({
    mutationFn: (status: UserFeedbackStatus) => addUserFeedbackUpdate(report.id, { status }),
    onSuccess: keep,
    onError: (error: Error) => toast.error(t('admin.userFeedbackStatusError'), error.message),
  });
  const drawn = (status: UserFeedbackStatus) => <span className="user-feedback-status" data-status={status}>{t(FEEDBACK_STATUS_KEY[status])}</span>;
  return (
    <Select
      aria-label={t('admin.userFeedbackUpdateStatusAria')}
      value={change.isPending ? change.variables : report.status}
      loading={change.isPending}
      disabled={change.isPending}
      matchTriggerWidth={false}
      align="end"
      onValueChange={(next) => { if (next) change.mutate(next); }}
      options={USER_FEEDBACK_STATUSES.map((value) => ({ value, label: t(FEEDBACK_STATUS_KEY[value]) }))}
      renderOption={(option) => drawn(option.value)}
      renderValue={drawn}
    />
  );
}

/** Where the next update to the sender is written. */
function Composer({ report, draft, onDraft, onSent }: { report: UserFeedbackDetail; onSent: () => void } & Draft) {
  const { t } = useLocale();
  const toast = useToast();
  const keep = useKeepReport();
  const send = useMutation({
    mutationFn: () => addUserFeedbackUpdate(report.id, { note: draft }),
    onSuccess: (next) => { keep(next); onDraft(''); onSent(); toast.success(t('admin.userFeedbackUpdateSent')); },
    onError: (error: Error) => toast.error(t('admin.userFeedbackUpdateError'), error.message),
  });
  return (
    <div className="user-feedback-composer">
      <Textarea
        variant="borderless"
        aria-label={t('admin.userFeedbackUpdateAria')}
        placeholder={t('admin.userFeedbackUpdatePlaceholder', { name: report.sender.name })}
        autoSize={{ minRows: 2, maxRows: 6 }}
        maxLength={USER_FEEDBACK_NOTE_CHARS}
        value={draft}
        readOnly={send.isPending}
        onChange={(e) => onDraft(e.target.value)}
      />
      <div className="user-feedback-send">
        <p>{t('admin.userFeedbackUpdateHint', { name: report.sender.name })}</p>
        <Button variant="primary" disabled={!draft.trim()} loading={send.isPending} onClick={() => send.mutate()}>{t('admin.userFeedbackSendUpdate')}</Button>
      </div>
    </div>
  );
}

/** What the administrators and the sender said, oldest first (docs/mocks/user-feedback-replies). Shown here, the sender's replies are read. */
function Discussion({ report, time }: { report: UserFeedbackDetail; time: (at: string) => string }) {
  const { t } = useLocale();
  const { updates } = report;
  const qc = useQueryClient();
  // Which replies were new when the report was opened: their marks stay while it is.
  const fresh = useRef(new Set<string>());
  for (const update of updates) if (update.sender && !update.read) fresh.current.add(update.id);
  const lastNew = updates.filter((update) => update.sender && !update.read).at(-1)?.id;
  useEffect(() => {
    if (!lastNew) return;
    // It stays new when this fails, and is tried again the next time the report is opened.
    void readFeedbackReplies(report.id, lastNew).then(() => qc.invalidateQueries({ queryKey: USER_FEEDBACK_KEY }), () => undefined);
  }, [report.id, lastNew, qc]);
  // How far the sender has read, said once: of what they were told since they last wrote.
  const told = updates.slice(updates.map((update) => update.sender).lastIndexOf(true) + 1);
  const seen = told.filter((update) => update.read).at(-1);
  const said = updates.filter((update) => update.note !== null).length;
  return (
    <section className="user-feedback-section">
      <h2>{t('admin.userFeedbackDiscussion')}{said > 0 && <small>{said}</small>}</h2>
      {updates.length === 0 && <p>{t('admin.userFeedbackUpdatesNone')}</p>}
      <div className="feedback-thread">
        {updates.map((update) => (
          <Fragment key={update.id}>
            <Update report={report} update={update} time={time(update.at)} isNew={fresh.current.has(update.id)} />
            {update === (seen ?? told.at(-1)) && (
              <p className="user-feedback-seen">{t(seen ? 'admin.userFeedbackSeen' : 'admin.userFeedbackNotSeen', { name: report.sender.name })}</p>
            )}
          </Fragment>
        ))}
      </div>
    </section>
  );
}

function Update({ report, update, time, isNew }: { report: UserFeedbackDetail; update: UserFeedbackUpdate; time: string; isNew: boolean }) {
  const { t } = useLocale();
  const toast = useToast();
  const keep = useKeepReport();
  if (update.sender) {
    return (
      <FeedbackSaid sender mark={<Avatar size={22}>{initial(report.sender.name)}</Avatar>} name={report.sender.name} tag={t('admin.userFeedbackSender')} time={time} isNew={isNew}>
        {update.note ?? ''}
      </FeedbackSaid>
    );
  }
  const by = update.mine
    ? t(update.agent ? 'admin.userFeedbackYourAgent' : 'admin.userFeedbackYou')
    : update.by && (update.agent ? t('common.feedbackByAgent', { name: update.by }) : update.by);
  const remove = (
    <Popconfirm
      trigger={<button type="button" className="user-feedback-delete" aria-label={t('admin.userFeedbackDeleteUpdate')}><DeleteOutlined /></button>}
      title={t('admin.userFeedbackDeleteUpdate')}
      description={t('admin.userFeedbackDeleteUpdateBody', { name: report.sender.name })}
      confirmText={t('common.delete')}
      danger
      onConfirm={() => deleteUserFeedbackUpdate(report.id, update.id).then(keep, (error: Error) => toast.error(t('admin.userFeedbackDeleteUpdateError'), error.message))}
    />
  );
  return (
    <>
      {update.note !== null && (
        <FeedbackSaid
          sender={false}
          mark={update.agent ? <Avatar size={22} className="user-feedback-agent" icon={<RobotOutlined />} /> : <Avatar size={22} className="user-feedback-admin">{initial(update.by)}</Avatar>}
          name={by}
          time={time}
          from={update.session && <span>{t('admin.userFeedbackFrom')} <SameOriginLink href={sessionHref(update.session.id)}>{update.session.title}</SameOriginLink></span>}
          action={remove}
        >
          {update.note}
        </FeedbackSaid>
      )}
      {update.status && <FeedbackEvent status={update.status} name={by} time={time} action={update.note === null && remove} />}
    </>
  );
}

const initial = (name: string | null) => name?.trim().charAt(0).toUpperCase() || '?';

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
    <section className="user-feedback-section">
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
      <span className="user-feedback-work-text">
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
