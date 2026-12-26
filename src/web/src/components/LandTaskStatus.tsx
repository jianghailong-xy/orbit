import { landingCheckCopy } from '../lib/landingCheck';
import { useLocale } from '../lib/locale';
import { dateLocales, spanWords } from '../lib/timeWords';
import {
  t as englishT,
  type createTranslator,
  INTEGRATION_CLAIM_STALE_MS,
  type IntegrationJobLiveness,
  type IntegrationJobState,
  type LandTaskIntegrationView,
  type TaskIntegrationView,
} from '@orbit/shared';
import { DEFAULT_MAIN_BRANCH } from '../lib/projectStart';
import { formatSpan } from '../lib/watches';
import { LandingPullRequest } from './LandingPullRequest';
import { jobPhases, landingNoReportFor } from './ProjectPanoramaHeader';
import { taskStatusLabel } from './TaskStatusPill';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * §7.2 V6's fields, when the task's own landing carries them. The shared read model does not
 * require them on `landTask` yet; this row takes them where a server sends them and keeps its own
 * claim-lease reading only where it does not ("新字段缺席时与 main 相同").
 */
type LandTaskLive = LandTaskIntegrationView & {
  liveness?: IntegrationJobLiveness | null;
  runnerName?: string | null;
};

/**
 * A task's newest LAND_TASK, as the server's read model describes it
 * (`docs/project-integration-line-contract.md` §2.7a) — on the task's page and on the project's
 * integration view, in the same words, from the same fields.
 *
 * DONE is the task's status; this is its landing. The two are drawn apart because a DONE task whose
 * work is still waiting, running or stopped is not on its branch yet, and a page that showed only
 * the first read as finished work that had not arrived anywhere.
 *
 * Read-only by design: no retry, merge or release button. Those stay behind the owner-only doors
 * and the exception cards that already hold them; this only says what is happening and why.
 */

type Tone = 'muted' | 'blue' | 'green' | 'red' | 'amber';

/** What each state of a landing attempt is called, wherever one is shown. */
const LANDING_LABELS = {
  QUEUED: 'projects.landingTaskQueued',
  RUNNING: 'projects.landingTaskRunning',
  LANDED: 'projects.landingTaskLanded',
  ALREADY_LANDED: 'projects.landingTaskAlreadyLanded',
  NOTHING_TO_LAND: 'projects.landingTaskNothingToLand',
  READY: 'projects.landingTaskReady',
  CONFLICT: 'projects.landingTaskConflict',
  CHECK_FAILED: 'projects.landingTaskCheckFailed',
  ERROR: 'projects.landingTaskError',
  CANCELLED: 'projects.landingTaskCancelled',
  SUPERSEDED: 'projects.landingTaskSuperseded',
  OBSERVED: 'projects.landingTaskObserved',
  // docs/design/protected-branch-landing.md §11.2 (a): the landing waits for GitHub on its pull request.
  PULL_REQUEST: 'projects.landingTaskPullRequest',
} as const satisfies Record<IntegrationJobState, Parameters<TranslateFn>[0]>;

const TONES: Record<IntegrationJobState, Tone> = {
  QUEUED: 'amber',
  RUNNING: 'blue',
  LANDED: 'green',
  ALREADY_LANDED: 'green',
  NOTHING_TO_LAND: 'muted',
  READY: 'amber',
  CONFLICT: 'red',
  CHECK_FAILED: 'red',
  ERROR: 'red',
  CANCELLED: 'muted',
  SUPERSEDED: 'muted',
  OBSERVED: 'muted',
  PULL_REQUEST: 'blue',
};

/**
 * The badge a task's page puts beside its status: the newest attempt when there is one, otherwise
 * where the receipts say the work is — on `main`, the project's main branch by name. Null when the
 * task has no landing to speak of.
 */
export function landingBadge(
  integration: TaskIntegrationView | null | undefined,
  main: string = DEFAULT_MAIN_BRANCH,
  t: TranslateFn = englishT,
): { label: string; tone: Tone } | null {
  const job = integration?.landTask;
  if (job) return { label: job.state in LANDING_LABELS ? t(LANDING_LABELS[job.state]) : job.state, tone: TONES[job.state] ?? 'muted' };
  switch (integration?.state) {
    // Done code work on a line whose landing has not been queued yet (§2.3 J-T1d).
    case 'QUEUED': return { label: t(LANDING_LABELS.QUEUED), tone: TONES.QUEUED };
    case 'ON_INTEGRATION_LINE': return { label: t(LANDING_LABELS.LANDED), tone: TONES.LANDED };
    case 'ON_UPSTREAM': return { label: t('projects.landingTaskOn', { main }), tone: 'green' };
    default: return null;
  }
}

/** Whether a task's page should keep reading: the landing is waiting or moving. */
export function landingIsLive(integration: TaskIntegrationView | null | undefined): 'RUNNING' | 'QUEUED' | null {
  const state = integration?.landTask?.state ?? integration?.state;
  return state === 'RUNNING' || state === 'QUEUED' ? state : null;
}

const STOPPED = new Set<IntegrationJobState>(['CONFLICT', 'CHECK_FAILED', 'ERROR']);

/** `refs/heads/project/x` as a branch is spoken of. */
function branchOf(ref: string): string {
  return ref.replace(/^refs\/heads\//, '');
}

function Instant({ value }: { value: string | null }) {
  const { resolved } = useLocale();
  if (!value) return <>—</>;
  const at = new Date(value);
  return (
    <Tooltip content={value} delay={TEXT_TOOLTIP_DELAY_MS}>
      <time dateTime={value}>
        {Number.isFinite(at.getTime())
          ? at.toLocaleString(dateLocales(resolved), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })
          : value}
      </time>
    </Tooltip>
  );
}

export function LandTaskStatus({
  integration,
  taskStatus,
  now = Date.now(),
  main = DEFAULT_MAIN_BRANCH,
}: {
  integration: TaskIntegrationView;
  /** The task's own status, printed apart from the landing; omitted where the row already says it. */
  taskStatus?: string;
  /** Passed in so a test reads a fixed clock; the hosts give it now. Only the "no report" age uses
   *  it — every other fact here is an instant the server sent. */
  now?: number;
  /** The project's main branch by name, where its work ends up; main where the host holds no read
   *  that names it. */
  main?: string;
}) {
  const { t, resolved } = useLocale();
  const badge = landingBadge(integration, main, t);
  if (!badge) return null;
  const job = integration.landTask ?? null;
  const step = job?.phase && (job.state === 'RUNNING' || STOPPED.has(job.state)) ? jobPhases(main, t)[job.phase] : null;
  const receipt = integration.state === 'ON_INTEGRATION_LINE' || integration.state === 'ON_UPSTREAM';
  // A claimed job whose runner has gone quiet: no report at all, or none since the claim lease the
  // server itself uses. Said apart from the state and from `blockingReason`, because a silent
  // runner is neither a stop nor a timeout — the job's own verdict is the only thing that ever
  // says "timed out", and it arrives as `blockingReason.summary` below.
  const heartbeat = job?.heartbeatAt ? Date.parse(job.heartbeatAt) : Number.NaN;
  const reported = Number.isFinite(heartbeat);
  const minutes = Number.isFinite(heartbeat) ? Math.max(0, Math.floor((now - heartbeat) / 60_000)) : 0;
  // §7.2 V6: a landing that carries the server's liveness is read from that verdict, never from
  // this page's own 10-minute lease rule — a legacy claim's healthy long check must not be painted
  // as a stall. LIVE and QUIET say nothing extra; SILENT says how long the runner has been quiet;
  // LEASE_EXPIRED is the one timeout; LEGACY says why silence is not inferred.
  const liveness = (job as LandTaskLive | null)?.liveness ?? null;
  const runner = (job as LandTaskLive | null)?.runnerName ?? null;
  const silent = liveness ? liveness === 'SILENT'
    : job?.state === 'RUNNING' && (!reported || now - heartbeat > INTEGRATION_CLAIM_STALE_MS);
  const noReport = liveness
    ? liveness === 'LEASE_EXPIRED'
      ? (reported ? landingNoReportFor(minutes, t) : t('projects.landingTaskNoReportYet'))
      : liveness === 'SILENT'
        ? (runner
          ? t('projects.landingPageNoWordFromRunner', { runner, minutes: String(minutes) })
          : t('projects.landingPageNoWordFromTheRunner', { minutes: String(minutes) }))
        : null
    : !silent ? null
      : reported ? landingNoReportFor(minutes, t)
        : t('projects.landingTaskNoReportYet');
  // The one liveness fact with no other place on this page: a legacy claim reports only between
  // steps, which is why a check 12 minutes in shows nothing moving.
  const legacy = liveness === 'LEGACY' ? t('projects.landingPageBetweenSteps') : null;
  return (
    <div className="land-task-status" data-land-task-state={job?.state ?? integration.state}>
      <div className="land-task-status-head">
        {taskStatus ? <span className="land-task-task-state">{t('projects.landingTaskStatus', {
          status: resolved === 'en' ? taskStatus : taskStatusLabel(taskStatus, false, false, false, t),
        })}</span> : null}
        <span className={`tdp-badge tone-${badge.tone}`}>{badge.label}</span>
        {job ? <span className="land-task-generation">{t('projects.landingTaskGeneration', { number: String(job.generation) })}</span> : null}
        {step ? <span className="land-task-step">{job!.state === 'RUNNING' ? step : t('projects.landingTaskStoppedWhile', { step })}</span> : null}
        {legacy ? <span className="land-task-no-report" data-liveness="LEGACY">{legacy}</span> : null}
        {noReport ? <span className="land-task-no-report" data-no-report="true">{noReport}</span> : null}
      </div>
      {job?.blockingReason ? (
        <div className="land-task-reason" data-blocking-reason={job.blockingReason.code}>
          {job.blockingReason.code === 'WAITING_BASELINE' && <strong>{landingCheckCopy(t).WAITING}</strong>}
          <div>{job.blockingReason.summary}</div>
          {job.blockingReason.code === 'WAITING_BASELINE' && <div>{landingCheckCopy(t).RESUMES}</div>}
        </div>
      ) : null}
      {!job && integration.state === 'QUEUED' ? (
        <div className="land-task-reason">{t('projects.landingTaskNotQueued')}</div>
      ) : null}
      {receipt && job && job.state !== 'LANDED' && job.state !== 'ALREADY_LANDED' ? (
        // A receipt says where the work IS, and no attempt after it takes that back.
        <div className="land-task-receipt">
          {integration.state === 'ON_UPSTREAM'
            ? t('projects.landingTaskReceipt', { branch: main })
            : t('projects.landingTaskReceiptProject')}
        </div>
      ) : null}
      {job?.pullRequest ? <LandingPullRequest pullRequest={job.pullRequest} main={branchOf(job.targetRef)} /> : null}
      {job ? (
        <dl className="land-task-facts">
          <div><dt>{t('projects.landingTaskTarget')}</dt><dd><Tooltip content={job.targetRef} delay={TEXT_TOOLTIP_DELAY_MS} mono><code>{branchOf(job.targetRef)}</code></Tooltip></dd></div>
          <div><dt>{t('projects.landingTaskQueueWait')}</dt><dd>{spanWords(job.waitMs < 1000 ? '0s' : formatSpan(job.waitMs), t)}</dd></div>
          <div><dt>{t('projects.landingTaskQueuedAt')}</dt><dd><Instant value={job.queuedAt} /></dd></div>
          <div><dt>{t('projects.landingTaskStartedAt')}</dt><dd><Instant value={job.startedAt} /></dd></div>
          <div><dt>{t('projects.landingTaskHeartbeat')}</dt><dd><Instant value={job.heartbeatAt} /></dd></div>
          <div><dt>{t('projects.landingTaskFinishedAt')}</dt><dd><Instant value={job.finishedAt} /></dd></div>
        </dl>
      ) : null}
    </div>
  );
}
