import { Link } from 'react-router-dom';
import {
  MANAGED_RUNNER_COPY,
  managedRunnerCopy,
  managedRunnerNextTry,
  t as englishT,
  type createTranslator,
  type ManagedRunnerDisplay,
  type ManagedRunnerNextTry,
  type ManagedRunnerStatus,
  type PlainMessageKey,
  type UiLanguage,
} from '@orbit/shared';
import { encodeId } from '../lib/idCodec';
import { useLocale } from '../lib/locale';
import { useManagedRunnerActions, type ManagedRunner } from '../lib/managedRunner';
import { dateLocales } from '../lib/timeWords';
import { Button } from './ui/Button';
import { useConfirm } from './ui/ConfirmDialog';
import { Spinner } from './ui/Spinner';
import './ManagedRunnerNotice.css';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** "Attempt 6 · next automatic try at Oct 9, 8:30 AM", under the cause of a runner restarting or failed with a next try. */
export function nextTryLine(next: ManagedRunnerNextTry, t: TranslateFn = englishT, language: UiLanguage = 'en'): string {
  const attempt = String(next.attempt);
  if (!next.at) return t('sessions.managedNoticeAttemptDue', { attempt });
  const time = next.at.toLocaleString(dateLocales(language), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return t('sessions.managedNoticeAttemptAt', { attempt, time });
}

/**
 * The web's words for a managed runner with no model (board docs/mocks/free-model-trial/04-connect-a-model.png ②):
 * the machine by the name its row has, and no page name — the press is Connect a model. The shared copy, which the
 * native apps' fixture pins, keeps its own until their boards.
 */
export const modelUnavailableCopy = (t: TranslateFn = englishT) => ({
  title: t('sessions.managedNoticeNeedsModel', { runner: t('settings.managedRunnerLabel') }),
  detail: t('sessions.managedNoticeNeedsModelDetail'),
  action: t('sessions.managedNoticeConnectModel'),
});
export const MODEL_UNAVAILABLE_COPY = modelUnavailableCopy();

/** Each state's title and detail (shared MANAGED_RUNNER_COPY) by its catalog key. */
const STATE_KEYS: Record<ManagedRunnerDisplay['kind'], { title: PlainMessageKey; detail: PlainMessageKey }> = {
  setup: { title: 'sessions.consoleManagedSetupTitle', detail: 'sessions.consoleManagedSetupDetail' },
  notOffered: { title: 'sessions.consoleManagedNoneTitle', detail: 'sessions.consoleManagedNoneDetail' },
  preparing: { title: 'sessions.consoleManagedPreparingTitle', detail: 'sessions.consoleManagedPreparingDetail' },
  waking: { title: 'sessions.consoleManagedWakingTitle', detail: 'sessions.consoleManagedWakingDetail' },
  modelUnavailable: { title: 'sessions.consoleManagedNeedsModelTitle', detail: 'sessions.consoleManagedNeedsModelDetail' },
  waitingCapacity: { title: 'sessions.consoleManagedWaitingCapacity', detail: 'sessions.consoleManagedWaitingCapacityDetail' },
  available: { title: 'sessions.consoleManagedReadyTitle', detail: 'sessions.consoleManagedReadyDetail' },
  unresponsive: { title: 'sessions.consoleManagedUnresponsiveTitle', detail: 'sessions.consoleManagedUnresponsiveDetail' },
  stopping: { title: 'sessions.consoleManagedStoppingTitle', detail: 'sessions.consoleManagedStoppingDetail' },
  sleeping: { title: 'sessions.consoleManagedAsleepTitle', detail: 'sessions.consoleManagedAsleepDetail' },
  waitingOperator: { title: 'sessions.consoleManagedWaitingOperator', detail: 'sessions.consoleManagedWaitingOperatorDetail' },
  failed: { title: 'sessions.consoleManagedFailedTitle', detail: 'sessions.consoleManagedFailedDetail' },
  removing: { title: 'sessions.consoleManagedRemovingTitle', detail: 'sessions.consoleManagedRemovingDetail' },
  removed: { title: 'sessions.consoleManagedRemovedTitle', detail: 'sessions.consoleManagedRemovedDetail' },
};

/** A state's detail: its own words, or as sent where the server says why instead. */
const stateDetail = ({ kind, detail }: ManagedRunnerDisplay, t: TranslateFn): string =>
  detail === managedRunnerCopy(t).detail[kind] || detail === MANAGED_RUNNER_COPY.detail[kind]
    ? t(STATE_KEYS[kind].detail)
    : detail;

/** The kinds that ask for somebody's attention rather than time. */
const ATTENTION = new Set(['failed', 'waitingOperator', 'removed', 'removing', 'notOffered', 'modelUnavailable']);

/**
 * The managed runner's state in the shared display's words, with only the actions the server
 * allows: Retry (POST /managed-runner/retry; Retry now while an automatic try is scheduled anyway), Set up (POST /managed-runner/ensure), and the way to
 * the runner's runtimes when what it lacks is one signed in. Above the composer of a workspace on
 * the managed runner, and on the default landing of an account with nothing to open yet.
 */
export function ManagedRunnerNotice({
  managed,
  className,
  confirmEnsure = false,
  sharedRunnerId,
  ensureLabel,
  onEnsured,
  onConnectModel,
}: {
  managed: ManagedRunner;
  className?: string;
  sharedRunnerId?: string;
  ensureLabel?: string;
  /**
   * Ask before Set up (D3 of docs/managed-runner-existing-account-entry-design.md): an account that already
   * has a runner or a workspace is told what it adds. The new account's landing sets up at one click.
   */
  confirmEnsure?: boolean;
  /** The server's answer to Set up, when it took it. */
  onEnsured?: (status: ManagedRunnerStatus) => void;
  /** Opens Connect a model where the host has it (the conversation): offered, for a runner with no model, in place
   *  of the link to the runner's page. */
  onConnectModel?: () => void;
}) {
  const { t, resolved } = useLocale();
  const { retry, ensure } = useManagedRunnerActions(sharedRunnerId);
  const [confirm, confirmation] = useConfirm();
  const { status, display } = managed;
  const setUp = () => ensure.mutate(undefined, { onSuccess: (answer) => onEnsured?.(answer) });
  const pressSetUp = () => {
    if (!confirmEnsure) return setUp();
    void confirm({
      title: t('sessions.consoleManagedConfirm'),
      description: t('sessions.consoleManagedConfirmBody'),
      cancelText: t('common.cancel'),
      confirmText: ensureLabel ?? t('sessions.consoleManagedSetUp'),
      onConfirm: setUp,
    });
  };
  const tone = ATTENTION.has(display.kind) ? ' attention' : '';
  const noModel = display.kind === 'modelUnavailable';
  const modelWords = modelUnavailableCopy(t);
  const title = noModel ? modelWords.title : t(STATE_KEYS[display.kind].title);
  const detail = noModel ? modelWords.detail : stateDetail(display, t);
  const connect = noModel && onConnectModel;
  // A stopped instance restarting, or failed with its slow retry scheduled: the attempt and when it is tried again.
  const next = managedRunnerNextTry(status);
  return (
    <div
      className={`managed-runner-notice${tone}${className ? ` ${className}` : ''}`}
      role="status"
      data-kind={display.kind}
    >
      {display.moving ? (
        <Spinner size="small" aria-hidden />
      ) : (
        <span className="managed-runner-notice-dot" aria-hidden />
      )}
      <div className="managed-runner-notice-text">
        <div className="managed-runner-notice-title">{title}</div>
        <div className="managed-runner-notice-detail">{detail}</div>
        {next && <div className="managed-runner-notice-next">{nextTryLine(next, t, resolved)}</div>}
      </div>
      {(display.retry || display.ensure || display.signIn) && (
        <div className="managed-runner-notice-actions">
          {connect ? (
            <Button size="small" variant="primary" onClick={onConnectModel}>
              {modelWords.action}
            </Button>
          ) : (
            display.signIn && status.runnerId && (
              // Elsewhere (the landing, the runner's own pages) the way is the runner's page, by its name.
              <Link to={`/settings/machines/${encodeId(status.runnerId)}`}>{t('sessions.managedNoticeOpen', { runner: t('settings.managedRunnerLabel') })}</Link>
            )
          )}
          {display.retry && (
            <Button size="small" loading={retry.isPending} onClick={() => retry.mutate(status)}>
              {t(next ? 'sessions.transcriptRetryNow' : 'common.retry')}
            </Button>
          )}
          {display.ensure && (
            <Button size="small" variant="primary" loading={ensure.isPending} onClick={pressSetUp}>
              {ensureLabel ?? t('sessions.consoleManagedSetUp')}
            </Button>
          )}
        </div>
      )}
      {confirmation}
    </div>
  );
}

/**
 * The default landing of an account with no runner and no workspace while managed runners are on:
 * its managed runner's state instead of the registration guide, which stays one link away.
 */
export function ManagedRunnerLanding({ managed }: { managed: ManagedRunner }) {
  const { t } = useLocale();
  return (
    <main className="app-main">
      <div className="app-view app-view--doc managed-runner-landing panel">
        <ManagedRunnerNotice managed={managed} />
        <Link className="managed-runner-landing-register" to="/runners/register">
          {t('sessions.managedNoticeRegisterOwn')}
        </Link>
      </div>
    </main>
  );
}
