import { useMemo, useState } from 'react';
import { EyeOutlined, LoadingOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { WatchTargetView, WatchView } from '@orbit/shared';
import { watchesQuery } from '../lib/queries';
import {
  STRIP_LABEL,
  STRIP_OPEN_COORDINATOR,
  STRIP_OPEN_SESSION,
  STRIP_OPEN_TASK,
  describeCondition,
  describeProgress,
  expiryLabel,
  isLiveWatch,
  progressOf,
  sessionTargetStanding,
  sessionTargetWord,
  stripCounts,
  stripLine,
  stripStaleLine,
  landingTargetWord,
  LANDING_TARGET_SUCCESS,
  stripTargetHref,
  targetName,
  waitedOn,
  waitsBeyondTasks,
  watchProblem,
  watchesFollowedBy,
  watchesFollowing,
} from '../lib/watches';
import { cardAgo } from '../lib/cardAgo';
import { useLocale } from '../lib/locale';
import { CountLine } from './SessionCreatedTasksStrip';
import { TaskStatusPill } from './TaskStatusPill';
import { WatchEditorModal } from './WatchEditor';
import { ObserverLink, WatchStatePill, useNow } from './WatchParts';
import { Button } from './ui/Button';
import { Popover } from './ui/Popover';
import { Tooltip } from './ui/Tooltip';

const rowsOf = (data: unknown): WatchView[] => (Array.isArray(data) ? (data as WatchView[]) : []);

/** One watch on one line, where it is shown beside what it relates to rather than on its own. */
export function WatchRow({ watch }: { watch: WatchView }) {
  const { t } = useLocale();
  const now = useNow();
  const problem = watchProblem(watch, t);
  const expiry = isLiveWatch(watch) ? expiryLabel(watch, now, t) : null;
  // The line is worded whole; the session it wakes is a link in the middle of it.
  const [beforeSession, afterSession] = t('projects.watchThenResume', { session: '\u0000' }).split('\u0000');
  return (
    <div className={`watch-row${problem ? ` tone-${problem.tone}` : ''}`} data-watch-id={watch.id}>
      <WatchStatePill state={watch.state} />
      <div className="watch-row-main">
        <div className="watch-row-condition">{describeCondition(watch.predicate, watch.targets, t)}</div>
        <div className="watch-row-sub">
          {problem ? (
            problem.title
          ) : watch.action === 'NOTIFY_USER' ? (
            t('projects.watchThenNotify')
          ) : (
            <>
              {beforeSession}
              {watch.observerSessionId ? (
                <ObserverLink sessionId={watch.observerSessionId} />
              ) : (
                t('projects.watchWaitingSession')
              )}
              {afterSession}
            </>
          )}
          {` · ${describeProgress(progressOf(watch), undefined, t)} · `}
          {watch.lastEvaluatedAt
            ? t('projects.watchChecked', { ago: cardAgo(watch.lastEvaluatedAt, now, t) })
            : t('projects.watchCheckedNever')}
          {expiry ? ` · ${t('projects.watchExpires', { when: expiry.text })}` : ''}
        </div>
      </div>
    </div>
  );
}

function WatchRowList({ watches }: { watches: readonly WatchView[] }) {
  return (
    <div className="watch-row-list">
      {watches.map((w) => (
        <WatchRow key={w.id} watch={w} />
      ))}
    </div>
  );
}

/**
 * A task's Followed by: the live watches that name it, and the way to follow it. Ended ones are not
 * listed.
 */
export function TaskFollowedBy({ taskId, hideWhenEmpty = false }: { taskId: string; hideWhenEmpty?: boolean }) {
  const { t } = useLocale();
  const watchesQ = useQuery(watchesQuery());
  const [following, setFollowing] = useState(false);
  const related = useMemo(
    () => watchesFollowedBy(rowsOf(watchesQ.data), 'TASK', taskId),
    [watchesQ.data, taskId],
  );
  const live = related.filter(isLiveWatch);
  // The task page asks for nothing when nothing follows the task: it offers Follow task in its own
  // menu, and an empty block saying so is noise there.
  if (hideWhenEmpty && !following && (watchesQ.isPending || watchesQ.isError || related.length === 0)) return null;
  return (
    <section className="tdp-section watch-relations" aria-label={t('projects.watchFollowedBy')}>
      <div className="tdp-section-title watch-relations-title">
        <span>{t('projects.watchFollowedByCount', { count: String(live.length) })}</span>
        <Button size="small" icon={<EyeOutlined />} onClick={() => setFollowing(true)}>
          {t('projects.watchFollowTask')}
        </Button>
      </div>
      {watchesQ.isPending ? (
        <div className="tdp-muted">{t('projects.watchLoading')}</div>
      ) : watchesQ.isError ? (
        <div className="tdp-muted">{t('projects.watchLoadFailed')}</div>
      ) : live.length === 0 ? (
        <div className="tdp-muted">{t('projects.watchNoneOnTask')}</div>
      ) : (
        <WatchRowList watches={live} />
      )}
      {following && (
        <WatchEditorModal
          targets={[{ kind: 'TASK', id: taskId }]}
          onClose={() => setFollowing(false)}
        />
      )}
    </section>
  );
}

/**
 * A session's Followed by, in its header: the live watches that name it, opening their watch rows;
 * Follow creates a watch on this session. What the session itself waits on is not here: a task is an
 * eye in its Tasks card, anything else is the Watching strip above the composer.
 */
export function SessionWatchBadges({ sessionId, follow = true }: { sessionId: string; follow?: boolean }) {
  const { t } = useLocale();
  const watchesQ = useQuery(watchesQuery());
  const [following, setFollowing] = useState(false);
  const rows = rowsOf(watchesQ.data);
  const watchedBy = watchesFollowedBy(rows, 'SESSION', sessionId).filter(isLiveWatch);
  return (
    <span className="watch-badges">
      {watchedBy.length > 0 && (
        <Popover
          side="bottom"
          align="start"
          title={t('projects.watchOnSession')}
          popupClassName="watch-popover"
          trigger={
            <button type="button" className="watch-chip is-quiet">
              {t('projects.watchFollowedByChip', { count: String(watchedBy.length) })}
            </button>
          }
        >
          <WatchRowList watches={watchedBy} />
        </Popover>
      )}
      {/* A wide session header offers Follow… in its ⋯ instead (docs/mocks/session-header-compact). */}
      {follow && <Tooltip content={t('projects.watchFollowSessionHint')} side="bottom" align="end"><button
        type="button"
        className="watch-chip is-action"
        onClick={() => setFollowing(true)}
      >
        {t('projects.watchFollow')}
      </button></Tooltip>}
      {following && (
        <WatchEditorModal
          targets={[{ kind: 'SESSION', id: sessionId }]}
          onClose={() => setFollowing(false)}
        />
      )}
    </span>
  );
}

/**
 * Above the composer: the watches this session is waiting on beyond its tasks (a session, say), while
 * any is live — a task it waits on is an eye in the Tasks card instead — in the Background
 * processes tray's own shell (`.bg-tray`), so the stack above the composer reads as one system, the
 * way Tasks created here does. Always one line first: a lone target by name with where it stands, in
 * its own list's pill; several by what the wait needs, with Tasks created here's sentence over where
 * they stand. Opened, each watch lists its targets and only adds a freshness reminder when needed; a
 * lone target is already on the line, so it gets a way to it instead. Read-only: a wait is changed
 * by talking to the agent. Its own card on purpose — a watch is not a
 * process, and contract §9.2 keeps it out of the Background processes tray beside it.
 */
export function SessionWatchStrip({ sessionId }: { sessionId: string }) {
  const { t } = useLocale();
  const watchesQ = useQuery(watchesQuery());
  const now = useNow();
  const [open, setOpen] = useState(false);
  // Only what waits beyond tasks: a task the session waits on, or its run session, is an eye in its
  // Tasks card.
  const waitingOn = watchesFollowing(rowsOf(watchesQ.data), sessionId)
    .filter(isLiveWatch)
    .filter(waitsBeyondTasks);
  if (waitingOn.length === 0) return null;
  const { live, single, targetLine } = stripLine(waitingOn, t);
  const toggle = () => setOpen((o) => !o);
  return (
    <div className={`bg-tray watch-strip${open ? ' bg-open' : ''}`}>
      <div className="bg-tray-row" onClick={toggle}>
        <EyeOutlined className="bg-tray-ico" />
        <span className="bg-tray-title ct-head">{t(STRIP_LABEL)}</span>
        {single ? (
          <>
            <Tooltip content={targetName(single)} truncatedOnly>
              <span className="ct-one">
                {targetName(single)}
              </span>
            </Tooltip>
            <WatchTargetPill target={single} />
          </>
        ) : (
          <>
            <span className="watch-strip-target">{targetLine}</span>
            <span className="bg-tray-count ct-count">
              <CountLine counts={stripCounts(live)} />
            </span>
          </>
        )}
        <span className="wt-spacer" />
        <button
          type="button"
          className="wt-expand"
          onClick={(e) => {
            e.stopPropagation();
            toggle();
          }}
          aria-label={t(open ? 'projects.watchStripHide' : 'projects.watchStripShow')}
        >
          {open ? '▾' : '▸'}
        </button>
      </div>
      {open && (
        <>
          <div className="ct-list">
            {waitingOn.map((w) => (
              <StripWatch key={w.id} watch={w} now={now} listsTargets={!single} />
            ))}
          </div>
          {single && (
            <div className="ct-foot">
              <Link to={stripTargetHref(single)}>
                {t(single.targetLanding?.coordinatorSessionId
                  ? STRIP_OPEN_COORDINATOR
                  : single.targetKind === 'SESSION' ? STRIP_OPEN_SESSION : STRIP_OPEN_TASK)}
              </Link>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The session run states' pill colours, as the app's pills use them (index.css `.status-pill`). */
const SESSION_TARGET_TONE: Record<string, string> = {
  QUEUED: 'queued',
  RUNNING: 'running',
  AWAITING_INPUT: 'todo',
  INTERRUPTED: 'cancelled',
  SUCCEEDED: 'done',
  FAILED: 'failed',
  ENDED: 'cancelled',
};

/**
 * Where a target itself stands, in the pill its own list uses: a task's `TaskStatusPill`, so one task
 * reads the same word and colour on this strip, in Tasks created here and in the task list; a session
 * as its own row words it (`sessionTargetStanding`). Nothing when the watch carries no standing for it.
 */
function WatchTargetPill({ target }: { target: WatchTargetView }) {
  const { t } = useLocale();
  const standing = target.targetStatus;
  if (!standing) return null;
  if (target.targetKind === 'TASK') {
    return <TaskStatusPill status={standing.status} running={standing.running} queued={standing.queued} />;
  }
  // A landing's run state says AWAITING_INPUT for as long as it is open: it reads by its landing instead.
  const landing = target.targetLanding;
  if (landing) {
    const settled = landing.settledAs;
    const landingTone = settled == null ? 'todo' : LANDING_TARGET_SUCCESS.includes(settled) ? 'done' : 'cancelled';
    return (
      <span className={`status-pill ${landingTone}`}>
        <span className="status-dot" />
        {landingTargetWord(settled, t)}
      </span>
    );
  }
  // Worded as its own row words it; from an older server, and once released, by its run state.
  const display = sessionTargetStanding(standing, t);
  const tone = display?.tone ?? SESSION_TARGET_TONE[standing.status] ?? 'cancelled';
  return (
    <span className={`status-pill ${tone}`}>
      {tone === 'running' ? <LoadingOutlined spin /> : <span className="status-dot" />}
      {display?.word ?? sessionTargetWord(standing.status, t)}
    </span>
  );
}

/**
 * One watch in the opened strip: its targets and the line it adds when nobody is checking it; when
 * the line above names no one target, each target opens its own page. A task's run session is listed
 * as that task (`waitedOn`), once, as the line above counts it. What
 * the condition has already met goes first, a stable sort, so the watch's own order holds within each
 * group.
 */
function StripWatch({ watch, now, listsTargets }: { watch: WatchView; now: number; listsTargets: boolean }) {
  const { t } = useLocale();
  const stale = stripStaleLine(watch, now, t);
  const targets = [
    ...new Map(
      watch.targets
        .filter((t) => t.state !== 'GONE')
        .map(waitedOn)
        .map((t) => [`${t.targetKind}:${t.targetResourceId}`, t] as const),
    ).values(),
  ].sort((a, b) => Number(a.state !== 'SATISFIED') - Number(b.state !== 'SATISFIED'));
  return (
    <div className="watch-strip-watch" data-watch-id={watch.id}>
      {stale && (
        <div className="watch-say">
          <span className="watch-say-stale">{stale}</span>
        </div>
      )}
      {listsTargets &&
        targets.map((t) => (
          <Link
            key={`${t.targetKind}:${t.targetResourceId}`}
            className="ct-row"
            data-row-focus=""
            to={stripTargetHref(t)}
          >
            <span className="ct-pill">
              <WatchTargetPill target={t} />
            </span>
            <Tooltip content={targetName(t)} truncatedOnly>
              <span className="ct-title">
                {targetName(t)}
              </span>
            </Tooltip>
            <span className="ct-caret">›</span>
          </Link>
        ))}
    </div>
  );
}
