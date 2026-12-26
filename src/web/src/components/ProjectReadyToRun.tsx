import {
  ArrowRightOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  LoadingOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { encodeId } from '../lib/idCodec';
import { runningLabel } from '../lib/projectDependencyGraph';
import {
  projectReadyToRunQuery,
  type ProjectReadyToRunItem,
} from '../lib/queries';
import { newRunRequestToken, runRequestResend } from '../lib/runRequestToken';
import { refreshTaskScheduleViews } from '../lib/taskSchedule';
import { useToast } from '../lib/toast';
import { Alert } from './ui/Alert';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Popconfirm } from './ui/Popconfirm';
import { Spinner } from './ui/Spinner';
import { Tooltip } from './ui/Tooltip';
import './ui/Typography.css';
import { useLocale } from '../lib/locale';
import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

type RunToast = Pick<ReturnType<typeof useToast>, 'success' | 'error'>;

/** The one name attached to a user's press, reused only when that same request is resent. */
export interface RunReadyTaskVars {
  triggerId: string;
}

export interface ResumePausedListVars {
  listId: string;
}

/**
 * Start one row through the same endpoint and refresh boundary as every other manual Run action.
 *
 * The project prefix includes this card's ready query, so an accepted run keeps its button in the
 * loading state until the refetch has removed the now-busy task. A refusal refreshes nothing: the
 * task is still ready according to the last successful read, and the error tells the reader why
 * the attempted transition did not happen.
 */
export function runReadyTaskMutationOptions(
  qc: QueryClient,
  message: RunToast,
  projectId: string,
  taskId: string, t: TranslateFn = englishT,
) {
  return {
    ...runRequestResend,
    mutationFn: ({ triggerId }: RunReadyTaskVars) =>
      api(`/tasks/${encodeURIComponent(taskId)}/execute`, {
        method: 'POST',
        body: { triggerId },
      }),
    onSuccess: () => {
      message.success(t('projects.projectRunStarted'));
      return refreshTaskScheduleViews(qc, taskId, projectId);
    },
    onError: (error: Error) => message.error(t('projects.projectRunFailed'), error.message),
  };
}

/** Resume the whole owning list, then refresh every task surface whose dispatch gates changed. */
export function resumePausedListMutationOptions(
  qc: QueryClient,
  message: RunToast,
  projectId: string, t: TranslateFn = englishT,
) {
  return {
    mutationFn: ({ listId }: ResumePausedListVars) =>
      api(`/task-lists/${encodeURIComponent(listId)}`, {
        method: 'PATCH',
        body: {
          paused: false,
          note: 'Resumed from the project Run queue',
        },
      }),
    onSuccess: () => {
      message.success(t('projects.projectListResumed'));
      return Promise.all([
        qc.invalidateQueries({ queryKey: ['project', projectId] }),
        qc.invalidateQueries({ queryKey: ['tasks'] }),
        qc.invalidateQueries({ queryKey: ['task-lists'] }),
      ]);
    },
    onError: (error: Error) => message.error(t('projects.projectListResumeFailed'), error.message),
  };
}

/**
 * The project's active and next executable work.
 *
 * The old card ranked every unfinished blocker, including tasks that could not actually start,
 * and offered a chart/table toggle. This card asks a narrower, actionable question: which tasks
 * can be run now, and which of those releases the most work? A row stays put after Run and changes
 * from Starting to Queued/Running until the work Session ends. Ready rows own an explicit Run
 * button; otherwise-ready work in a paused list owns an explicit, scope-confirmed Resume action.
 */
export function ProjectReadyToRun({
  projectId,
  limit = 5,
}: {
  projectId: string;
  limit?: number;
}) {
  const { t } = useLocale();
  const ready = useQuery(projectReadyToRunQuery(projectId, limit));
  const data = ready.data;
  const items = Array.isArray(data?.items) ? data.items : [];
  const queuedCount = data?.queuedCount ?? 0;
  const runningCount = data?.runningCount ?? 0;
  const pausedCount = data?.pausedCount ?? 0;
  const activeCount = queuedCount + runningCount;
  const qc = useQueryClient();
  const message = useToast();
  const resumeList = useMutation(resumePausedListMutationOptions(qc, message, projectId, t));
  const resumingListId = resumeList.isPending ? (resumeList.variables?.listId ?? null) : null;
  const summary = data
    ? queueSummary(
        data.readyCount,
        queuedCount,
        runningCount,
        pausedCount,
        data.impactTruncated != null, t,
      )
    : null;

  return (
    <section aria-labelledby="project-ready-to-run-heading" style={{ marginBottom: 24 }}>
      <h4
        className="project-ready-heading orbit-typography"
        id="project-ready-to-run-heading"
        style={{ marginBottom: 8 }}
      >
        <span className="project-ready-heading-label">{t('projects.projectRunQueue')}</span>
        {summary ? (
          <Tooltip content={summary} truncatedOnly>
            <span
              className="project-ready-summary orbit-typography orbit-typography-secondary"
              style={{ fontSize: 12, fontWeight: 400 }}
            >
              {' '}
              {summary}
            </span>
          </Tooltip>
        ) : null}
      </h4>

      {ready.isLoading ? (
        <div style={{ padding: 32, textAlign: 'center' }}>
          <Spinner aria-busy="true" />
        </div>
      ) : ready.isError ? (
        <Alert
          type="error"
          title={t('projects.projectRunQueueUnreadable')}
          description={ready.error instanceof Error ? ready.error.message : undefined}
          action={
            <Button size="small" danger onClick={() => void ready.refetch()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : data ? (
        <>
          {data.impactTruncated ? (
            <Alert
              style={{ marginBottom: 12 }}
              type="warning"
              title={t('projects.projectImpactNotComputed')}
              description={t('projects.projectImpactNotComputedBody', { count: String(data.impactTruncated.maxTasks) })}
            />
          ) : null}

          {items.length === 0 ? (
            <div className="orbit-typography orbit-typography-secondary" style={{ marginBottom: 0 }}>
              {t('projects.projectRunQueueEmpty')}
            </div>
          ) : (
            <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {items.map((item) => (
                <ReadyTaskRow
                  key={item.taskId}
                  projectId={projectId}
                  item={item}
                  resumingListId={resumingListId}
                  onResumeList={(listId) => resumeList.mutate({ listId })}
                />
              ))}
            </ol>
          )}

          {items.length > 0 ? (
            <span className="orbit-typography orbit-typography-secondary" style={{ fontSize: 12 }}>
              {queueHelp(data.readyCount, activeCount, pausedCount, t)}
            </span>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function queueSummary(
  readyCount: number,
  queuedCount: number,
  runningCount: number,
  pausedCount: number,
  impactTruncated: boolean, t: TranslateFn = englishT,
): string {
  const parts: string[] = [];
  if (runningCount > 0) parts.push(t('projects.projectQueueRunning', { count: String(runningCount) }));
  if (queuedCount > 0) parts.push(t('projects.projectQueueQueued', { count: String(queuedCount) }));
  parts.push(t('projects.projectQueueReady', { count: String(readyCount) }));
  if (pausedCount > 0) parts.push(t('projects.projectQueueReadyPaused', { count: String(pausedCount) }));
  const ranking = impactTruncated
    ? runningCount + queuedCount > 0
      ? t('projects.projectQueueOrderActiveStable')
      : t('projects.projectQueueOrderStable')
    : runningCount + queuedCount > 0
      ? t('projects.projectQueueOrderReadyByImpact')
      : t('projects.projectQueueOrderByImpact');
  return `${parts.join(' · ')} · ${ranking}`;
}

function queueHelp(readyCount: number, activeCount: number, pausedCount: number, t: TranslateFn = englishT): string {
  const parts: string[] = [];
  if (activeCount > 0) parts.push(t('projects.projectQueueHelpActive'));
  if (readyCount > 0) parts.push(t('projects.projectQueueHelpReady'));
  if (pausedCount > 0) {
    parts.push(
      t('projects.projectQueueHelpPaused'),
    );
  }
  return parts.join(' ');
}

function resumeDescription(item: ProjectReadyToRunItem, t: TranslateFn = englishT): string {
  const list = item.pausedList;
  if (!list) return t('projects.projectResumeNeeded');
  
  const immediate =
    list.autoRunReadyCount > 0
      ? t('projects.projectResumeImmediate', { count: list.autoRunReadyCount })
      : '';
  return t('projects.projectResumeBody', { count: list.readyCount, immediate });
}

const RUN_STATE_WORD = {
  RUNNING: 'common.running',
  PAUSED: 'projects.projectPaused',
  QUEUED: 'projects.projectQueued',
  READY: 'projects.projectQueued',
} as const satisfies Record<NonNullable<ProjectReadyToRunItem['runState']>, string>;

function ReadyTaskRow({
  projectId,
  item,
  resumingListId,
  onResumeList,
}: {
  projectId: string;
  item: ProjectReadyToRunItem;
  resumingListId: string | null;
  onResumeList: (listId: string) => void;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const navigate = useNavigate();
  const run = useMutation(runReadyTaskMutationOptions(qc, message, projectId, item.taskId, t));
  // Treat a response from an older server as READY during a rolling deploy.
  const runState = item.runState ?? 'READY';
  const impact =
    item.downstreamBlocked == null
      ? runState === 'READY'
        ? t('projects.projectReadyNow')
        : runState === 'PAUSED'
          ? t('projects.projectReadyAfterResume')
          : t('projects.projectImpactNotRanked')
      : t('projects.projectUnblocks', { count: item.downstreamBlocked });

  return (
    <li
      className="project-ready-row"
      data-testid="ready-task-row"
      style={{
        display: 'grid',
        alignItems: 'center',
        gap: 20,
        minHeight: 68,
        padding: '10px 0',
        borderTop: '1px solid var(--border-subtle)',
      }}
    >
      <div style={{ minWidth: 0 }}>
        <Tooltip content={item.title} truncatedOnly>
          <div
            style={{
              color: 'var(--text-1)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              marginBottom: 4,
            }}
          >
            {item.title}
          </div>
        </Tooltip>
        <span
          className="orbit-typography orbit-typography-secondary"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}
        >
          {runState === 'RUNNING' ? (
            <>
              <LoadingOutlined aria-hidden spin style={{ color: 'var(--brand)' }} />
              {/* What the run is doing — a turn, a background job, a wake-up it waits for — when
                  the server says; an older one does not, and the row reads as it always has. */}
              {runningLabel(item, t) ?? t('projects.projectWorkInProgress')}
            </>
          ) : runState === 'QUEUED' ? (
            <>
              <ClockCircleOutlined aria-hidden style={{ color: 'var(--brand)' }} />
              {t('projects.projectWaitingForRunner')}
            </>
          ) : runState === 'PAUSED' ? (
            <>
              <PauseCircleOutlined aria-hidden style={{ color: 'var(--warning-solid)' }} />
              {t('projects.projectListPaused')}
              {item.pausedList?.title ? ` · ${item.pausedList.title}` : ''}
            </>
          ) : (
            <>
              <CheckCircleFilled aria-hidden style={{ color: 'var(--success, #22a06b)' }} />
              {t('projects.projectPrerequisitesComplete')}
            </>
          )}
        </span>
      </div>

      <span
        className="project-ready-impact orbit-typography orbit-typography-secondary"
        style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
      >
        {impact}
      </span>

      {runState === 'READY' ? (
        <Button
          className="project-ready-action"
          variant="primary"
          icon={<PlayCircleOutlined />}
          loading={run.isPending}
          disabled={run.isPending}
          aria-label={t('projects.projectRunTask', { title: item.title })}
          onClick={() => run.mutate({ triggerId: newRunRequestToken() })}
        >
          {run.isPending ? t('projects.projectRunStarting') : t('projects.projectRun')}
        </Button>
      ) : runState === 'PAUSED' && item.pausedList ? (
        <Popconfirm
          title={t('projects.projectResumeTitle', { title: item.pausedList.title })}
          description={resumeDescription(item, t)}
          confirmText={t('projects.projectResumeList')}
          cancelText={t('common.cancel')}
          confirmLoading={resumingListId === item.pausedList.id}
          onConfirm={() => onResumeList(item.pausedList!.id)}
          trigger={
            <Button
              className="project-ready-action"
              icon={<PlayCircleOutlined />}
              loading={resumingListId === item.pausedList.id}
              disabled={resumingListId !== null}
              aria-label={t('projects.projectResumeListFor', { list: item.pausedList.title, title: item.title })}
            >
              {t('projects.projectResumeList')}
            </Button>
          }
        />
      ) : (runState === 'RUNNING' || runState === 'QUEUED') && item.sessionId ? (
        <Button
          className="project-ready-action"
          variant="link"
          icon={<ArrowRightOutlined />}
          aria-label={t('projects.projectOpenSessionFor', { title: item.title })}
          onClick={() => navigate(`/sessions/${encodeId(item.sessionId!)}`)}
        >
          {t('projects.projectOpenSession')}
        </Button>
      ) : (
        <Badge
          className="project-ready-action"
          tone={
            runState === 'RUNNING' ? 'info' : runState === 'PAUSED' ? 'warning' : 'default'
          }
          icon={
            runState === 'RUNNING' ? (
              <LoadingOutlined spin />
            ) : runState === 'PAUSED' ? (
              <PauseCircleOutlined />
            ) : (
              <ClockCircleOutlined />
            )
          }
          aria-label={`${t(RUN_STATE_WORD[runState])} ${item.title}`}
          style={{ marginInlineEnd: 0 }}
        >
          {t(RUN_STATE_WORD[runState])}
        </Badge>
      )}
    </li>
  );
}
