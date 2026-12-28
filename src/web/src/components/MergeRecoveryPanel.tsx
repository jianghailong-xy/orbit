import { useState, type ReactNode } from 'react';
import { CheckCircleFilled, CloseCircleFilled, LoadingOutlined, MessageFilled, WarningFilled } from '@ant-design/icons';
import { mergeRecoveryCommitOrigin, mergeRecoveryConfirmable, mergeRecoveryReady, mergeRecoveryTargetRelation,
  t as englishT, type createTranslator, type MergeRecovery, type MergeRecoveryAction, type UiLanguage } from '@orbit/shared';
import type { MergeRepairSession, SessionDetail } from '../api';
import { useLocale } from '../lib/locale';
import { relTime } from './Transcript';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

const ORIGIN_LABEL = {
  local: 'projects.mergeRecoveryOriginLocal', merge: 'projects.mergeRecoveryOriginMerge', session: 'projects.mergeRecoveryOriginSession',
} as const;
const REPAIR_RUNNING = ['PENDING', 'QUEUED', 'RUNNING'];
/** How long after a repair turn ends the check Orbit runs after it is still expected to appear. The server queues
 *  that check as the turn settles, so this only bridges a detail read in between. */
const REPAIR_CHECK_GRACE_MS = 60_000;
type RepairRowKind = 'running' | 'checking' | 'ready' | 'conflict' | 'reply' | 'failed' | 'finished';
const REPAIR_ICON: Record<RepairRowKind, ReactNode> = {
  running: <LoadingOutlined spin />, checking: <LoadingOutlined spin />, ready: <CheckCircleFilled />,
  conflict: <WarningFilled />, reply: <MessageFilled />, failed: <CloseCircleFilled />, finished: null,
};

const repairRunStateOf = (s?: MergeRepairSession | null) => (s?.runState ?? s?.runStatus ?? s?.status ?? '').toUpperCase();
/** When the repair session's last turn ended. */
const repairTurnEndedAt = (s: MergeRepairSession) => s.lastTurnAt ?? s.finishedAt ?? null;
/** The recovery on screen was checked after the repair's last turn ended, so it is that repair's result. */
const checkedAfterRepair = (r: MergeRecovery, s: MergeRepairSession) =>
  Date.parse(r.checkedAt ?? '') >= Date.parse(repairTurnEndedAt(s) ?? '');

/** A check of the recovery is running or owed: a preview in flight, or the check a repair turn left waiting for this
 *  session's own turn to end. Orbit starts both by itself; clients only show them. */
export function mergeRecoveryChecking(d: Pick<SessionDetail, 'mergeStatus' | 'mergeRecoveryAction' | 'mergeRepairTurnEndedAt'>): boolean {
  return (d.mergeStatus === 'pending' && d.mergeRecoveryAction === 'preview') || !!d.mergeRepairTurnEndedAt;
}

/** Whether the session detail keeps polling for its repair loop: while the repair session runs, and from when it stops
 *  until the check Orbit runs after it has answered — running, owed, or not yet queued for a turn that just ended. */
export function mergeRepairLoopLive(d: Pick<SessionDetail, 'mergeRecovery' | 'mergeRepairSession' | 'mergeStatus' |
  'mergeRecoveryAction' | 'mergeRepairTurnEndedAt'>, now = Date.now()): boolean {
  const s = d.mergeRepairSession;
  if (!d.mergeRecovery || !s) return false;
  if (REPAIR_RUNNING.includes(repairRunStateOf(s)) || mergeRecoveryChecking(d)) return true;
  return !checkedAfterRepair(d.mergeRecovery, s) && now - Date.parse(repairTurnEndedAt(s) ?? '') < REPAIR_CHECK_GRACE_MS;
}

type RepairRow = { kind: RepairRowKind; head: string; note?: string | null };
type RepairLoop = 'running' | 'checking' | 'settled' | null;

/** Where a recovery's repair loop stands, and the row that says so: the repair session runs, Orbit checks what it left,
 *  and the next step follows that result (docs/mocks/merge-recovery-repair-loop-ios.html). No loop without a repair
 *  session, nor once the work is on origin: nothing is left to repair. */
export function mergeRepairLoop(r: MergeRecovery, repairSession: MergeRepairSession | null | undefined, checking: boolean,
  repairStarting = false, t: TranslateFn = englishT): { loop: RepairLoop; row: RepairRow | null } {
  const repairRunState = repairRunStateOf(repairSession);
  const repairRunning = REPAIR_RUNNING.includes(repairRunState) || repairStarting;
  const loop: RepairLoop = !repairSession || r.code === 'ALREADY_LANDED' ? null : repairRunning ? 'running' : checking ? 'checking' : 'settled';
  if (!loop) return { loop, row: null };
  const checkedAgo = r.checkedAt ? relTime(r.checkedAt, t) : '';
  const conflicts = r.conflicts?.length ?? 0;
  const fresh = checkedAfterRepair(r, repairSession!);
  const asked = repairSession!.lastAssistantText?.replace(/\s+/g, ' ').trim();
  const finished = t('projects.mergeRecoveryRepairFinished');
  const row: RepairRow = loop === 'running'
    ? { kind: 'running', head: t('projects.mergeRecoveryRepairRunning'), note: t('projects.mergeRecoveryRepairRunningNote') }
    : repairRunState === 'FAILED' ? { kind: 'failed', head: t('projects.mergeRecoveryRepairFailed'), note: repairSession!.error }
    : loop === 'checking' ? { kind: 'checking', head: finished, note: t('projects.mergeRecoveryCheckingResult') }
    : !fresh ? { kind: 'finished', head: finished }
    : r.code === 'REPAIR_IN_PROGRESS' ? { kind: 'reply', head: t('projects.mergeRecoveryRepairNeedsReply'),
      note: asked ? t('projects.mergeRecoveryAsked', { text: asked, ago: relTime(repairTurnEndedAt(repairSession!)!, t) }) : null }
    : mergeRecoveryReady(r) ? { kind: 'ready', head: finished, note: t('projects.mergeRecoveryCheckedReady', { ago: checkedAgo }) }
    : r.code === 'CONFLICT' ? { kind: 'conflict', head: finished,
      note: t('projects.mergeRecoveryCheckedConflicts', { ago: checkedAgo, count: conflicts }) }
    : { kind: 'finished', head: finished, note: checkedAgo && t('projects.mergeRecoveryChecked', { ago: checkedAgo }) };
  return { loop, row };
}

/** The step the strip's repair row carries, which the panel under it then leaves out. */
type RepairStepKey = 'open' | 'apply' | 'repair';
/** The ready check's main step, on the panel and on the row alike. */
const mergeLabel = (r: MergeRecovery, t: TranslateFn) => {
  const local = r.localCommits?.length ?? 0;
  const push = r.pushCommits;
  return local && push ? t('projects.mergeRecoveryPushAndMerge', { count: push.length })
    : t('projects.mergeRecoveryMergeInto', { branch: r.targetBranch });
};
/** The repair session takes the next step and carries on from its earlier rounds (S2), except a failed one: the server
 *  opens a new repair session in its place, so that step is named as a new repair is. */
const repairStepLabel = (r: MergeRecovery, s: MergeRepairSession | null | undefined, t: TranslateFn) =>
  t(repairRunStateOf(s) === 'FAILED' ? 'projects.mergeRecoveryResolveInRepair'
    : r.code === 'REPAIR_IN_PROGRESS' ? 'projects.mergeRecoveryReplyInRepair' : 'projects.mergeRecoveryContinueRepair');

/** The target moved after a finished repair, the check kept that repair and merged the new tips into it, and that merge
 *  is what conflicts. A kept repair keeps the branch an earlier check named after its previewId, while a repair that
 *  starts over is named after this check's. A kept repair that conflicts replaying the source saw no target move. */
export function mergeRecoveryTargetMovedAfterRepair(r: MergeRecovery): boolean {
  return r.code === 'CONFLICT' && r.phase === 'TARGET_SYNC' && !!r.repairBranch && !!r.previewId &&
    r.repairBranch !== `orbit/recovery/${r.previewId}`;
}

/** A ready check whose push only adds this session's own commits on top of an origin the local target matches: nothing
 *  for the owner to decide, so the merge slot offers a plain Merge on its preview instead of this panel. Older runners
 *  leave pushCommits out, and then the panel still lists what the push adds. */
export function mergeRecoveryFastForward(r: MergeRecovery): boolean {
  const rel = mergeRecoveryTargetRelation(r);
  return mergeRecoveryReady(r) && !r.addsMergeCommit && !!rel && !rel.ahead && !rel.behind &&
    !!r.pushCommits?.length && r.pushCommits.every((c) => mergeRecoveryCommitOrigin(r, c) === 'session');
}

/** Past this a pending merge operation is overdue: the server's own WORKTREE_OPERATION_STALE_MS. */
const MERGE_OPERATION_OVERDUE_MS = 5 * 60_000;

/** The one line the merge slot shows while a merge operation is pending: what Orbit is doing, since when, and on which
 *  runner. It takes the place of the panel and every button, so nothing reads as a check that isn't running. */
export function MergeOperationLine({ action, target, requestedAt, runner, now = Date.now() }: {
  action?: MergeRecoveryAction | null;
  target: string;
  requestedAt?: string | null;
  runner?: { name?: string | null; displayName?: string | null; lastHeartbeatAt?: string | null } | null;
  now?: number;
}) {
  const { t } = useLocale();
  const runnerName = runner?.displayName || runner?.name;
  const overdue = !!requestedAt && now - Date.parse(requestedAt) > MERGE_OPERATION_OVERDUE_MS;
  const what = t(action === 'preview' ? (overdue ? 'projects.mergeRecoveryOpStillChecking' : 'projects.mergeRecoveryOpChecking')
    : action === 'sync-local' ? (overdue ? 'projects.mergeRecoveryOpStillSyncing' : 'projects.mergeRecoveryOpSyncing')
    : overdue ? 'projects.mergeRecoveryOpStillMerging' : 'projects.mergeRecoveryOpMerging', { branch: target });
  const since = requestedAt && runnerName ? t('projects.mergeRecoveryOpStartedOn', { ago: relTime(requestedAt, t), runner: runnerName })
    : requestedAt ? t('projects.mergeRecoveryOpStarted', { ago: relTime(requestedAt, t) })
    : runnerName ? t('projects.mergeRecoveryOpOn', { runner: runnerName }) : '';
  return <div className={`wt-merge-op${overdue ? ' is-overdue' : ''}`} role="status">
    {!overdue && <LoadingOutlined spin aria-hidden="true" />}
    <strong>{what}</strong>
    {since && <span>· {since}</span>}
    {overdue && runnerName && runner?.lastHeartbeatAt && <span>· {t('projects.mergeRecoveryOpLastReported', { runner: runnerName, ago: relTime(runner.lastHeartbeatAt, t) })}</span>}
  </div>;
}

/** "Oct 11": the day a commit reached origin, with the year when it is not this one. */
function landedDay(iso: string, language: UiLanguage): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString(language === 'en' ? 'en-US' : language, d.getFullYear() === new Date().getFullYear()
    ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

export function MergeRecoveryPanel({ recovery: r, branch, message, busy, supported, checking = false, onAction, onRepair,
  repairSession, repairStarting, onOpenRepair, waitingForTurn = false, failed = false, underRow }: {
  recovery: MergeRecovery;
  /** The session's branch — where the pushed work comes from. */
  branch?: string | null;
  message?: string | null;
  busy: boolean;
  supported: boolean;
  /** A check of this recovery is running or owed (mergeRecoveryChecking). */
  checking?: boolean;
  onAction?: (action: MergeRecoveryAction, previewId?: string) => void;
  onRepair?: (preparePr: boolean) => void;
  repairSession?: MergeRepairSession | null;
  repairStarting?: boolean;
  onOpenRepair?: () => void;
  /** The session is running a turn: every write waits for it to end, and the panel says so. */
  waitingForTurn?: boolean;
  /** The last operation on this recovery failed and `message` says why. A ready check would otherwise show nothing of it. */
  failed?: boolean;
  /** Drawn opened under the strip's repair row, which carries this step (or 'row' when it carries none). */
  underRow?: RepairStepKey | 'row';
}) {
  const { t, resolved } = useLocale();
  const ready = mergeRecoveryReady(r);
  const pendingLocal = r.code === 'LOCAL_SYNC_PENDING';
  const retry = ['PUSH_FAILED', 'REMOTE_NOT_VERIFIED'].includes(r.code);
  const landed = r.code === 'ALREADY_LANDED';
  const unfinished = r.code === 'REPAIR_IN_PROGRESS';
  const repairRunning = REPAIR_RUNNING.includes(repairRunStateOf(repairSession)) || repairStarting;
  const target = r.targetBranch;
  const relation = mergeRecoveryTargetRelation(r);
  const push = r.pushCommits;
  const localOnly = r.localCommits?.length ?? 0;
  const conflicts = r.conflicts?.length ?? 0;
  const landedCommits = landed ? r.landedCommits ?? [] : [];
  const canAct = supported && !!onAction;
  // With a repair session attached, the panel follows its loop (mergeRepairLoop).
  const { loop, row } = mergeRepairLoop(r, repairSession, checking, repairStarting, t);
  const checkedAgo = r.checkedAt ? relTime(r.checkedAt, t) : '';
  const checkLabel = t(r.previewId ? 'projects.mergeRecoveryCheckAgain' : 'projects.mergeRecoveryCheckAndRepair');
  // Under the strip's row (MergeRepairStrip) the row says where the repair stands and carries the next step, so the
  // panel draws neither again.
  const shown = (step: RepairStepKey) => !underRow || underRow !== step;
  // Beside the time once the loop has settled. While the repair runs, a check could only say it isn't done yet.
  const checkLink = loop === 'settled' && canAct && !pendingLocal;
  const more = (!!message && (!ready || failed) && !landed) || (r.patch !== undefined && !!r.candidateSha) || !!r.check || ready || !!r.repairBranch;
  const title = pendingLocal ? t('projects.mergeRecoveryLocalSyncPending', { branch: target })
    : landed ? t('projects.mergeRecoveryAlreadyOn', { branch: target })
    : ready && failed && message ? t('projects.mergeRecoveryDidntGoThrough', { branch: target })
    : ready ? (localOnly ? t('projects.mergeRecoveryLocalHasCommits', { branch: target, count: localOnly })
      : r.addsMergeCommit ? t('projects.mergeRecoveryOriginMoved', { branch: target }) : t('projects.mergeRecoveryReadyToMerge', { branch: target }))
    : r.code === 'CONFLICT' ? (!conflicts
        ? (r.phase === 'TARGET_SYNC' ? t('projects.mergeRecoverySyncConflicts', { branch: target }) : t('projects.mergeRecoveryChangesConflict'))
      : r.phase === 'TARGET_SYNC' ? t('projects.mergeRecoveryLocalOriginConflict', { branch: target, count: conflicts })
      : t('projects.mergeRecoveryFilesConflict', { branch: target, count: conflicts }))
    : unfinished ? t('projects.mergeRecoveryUnfinished')
    : r.code === 'PREVIEW_CHANGED' ? t('projects.mergeRecoveryBranchesChanged')
    : r.code === 'FETCH_FAILED' ? t('projects.mergeRecoveryFetchFailed')
    : retry ? t('projects.mergeRecoveryPushUnconfirmed')
    : t('projects.mergeRecoveryNeedsSync', { branch: target });
  return <section className="wt-recovery" aria-label={t('projects.mergeRecoveryLabel')}>
    <strong>{title}</strong>
    {ready && failed && message && <p className="wt-recovery-failure">{message.split('\n')[0]}</p>}
    {loop === 'checking'
      ? <p className="wt-recovery-checked"><LoadingOutlined spin aria-hidden="true" /> {t('projects.mergeRecoveryCheckingRepair')}</p>
      : (checkedAgo || checkLink) && <p className="wt-recovery-checked">
        {checkedAgo && t('projects.mergeRecoveryChecked', { ago: checkedAgo })}{checkedAgo && checkLink && ' · '}
        {checkLink && <button type="button" className="wt-recovery-link" disabled={busy} onClick={() => onAction!('preview')}>{checkLabel}</button>}
      </p>}
    {unfinished && <p>{t('projects.mergeRecoveryUnresolvedFiles')}</p>}
    {landed && <p>{landedCommits.length ? t('projects.mergeRecoveryReached', { branch: target, date: landedDay(landedCommits[0].date, resolved) }) : ''}{t('projects.mergeRecoveryNothingLeft')}</p>}
    {row && onOpenRepair && !underRow && <button type="button" className={`wt-recovery-repair-status is-${row.kind}`} onClick={onOpenRepair}>
      {REPAIR_ICON[row.kind] && <span aria-hidden="true" className="wt-recovery-repair-icon">{REPAIR_ICON[row.kind]}</span>}
      <span className="wt-recovery-repair-status-copy">
        <strong>{row.head}</strong>
        <small>{repairSession!.title ?? t('projects.mergeRecoveryResolveFor', { branch: r.targetBranch })}</small>
        {row.note && <small className="wt-recovery-repair-note">{row.note}</small>}
      </span>
      <span aria-hidden="true" className="wt-recovery-repair-chevron">›</span>
    </button>}
    {/* What the last check found. While Orbit checks again it fades: the new result is about to replace it. */}
    <div className={`wt-recovery-snapshot${loop === 'checking' ? ' is-stale' : ''}`}>
      {(branch || relation) && <p className="wt-recovery-route">
        {branch && <><code>{branch}</code> → <code>{target}</code>{relation && ' · '}</>}
        {relation && (!relation.ahead && !relation.behind ? t('projects.mergeRecoveryMatches', { branch: target })
          : !relation.behind ? t('projects.mergeRecoveryAhead', { branch: target, ahead: String(relation.ahead) })
          : !relation.ahead ? t('projects.mergeRecoveryBehind', { branch: target, behind: String(relation.behind) })
          : t('projects.mergeRecoveryAheadBehind', { branch: target, ahead: String(relation.ahead), behind: String(relation.behind) }))}
      </p>}
      {landed && localOnly > 0 && <p>{t('projects.mergeRecoveryLocalOwn', { branch: target, count: localOnly })}</p>}
      {r.code === 'TARGET_DIVERGED' && <p>{t('projects.mergeRecoveryDiverged', { branch: target })}</p>}
      {r.code === 'TARGET_AHEAD' && <p>{t('projects.mergeRecoveryTargetAhead', { branch: target })}</p>}
      {!r.previewId && !landed && <p>{t('projects.mergeRecoveryCheckFirst')}</p>}
      {landedCommits.length > 0 && <div className="wt-recovery-histories">
        <details open className="wt-recovery-landed"><summary>{t('projects.mergeRecoveryOnOrigin', { branch: target, count: landedCommits.length })}</summary>
          {landedCommits.map((c) => <div key={c.sha}><strong>{c.subject}</strong><small>{t('projects.mergeRecoveryMergedOn', { date: landedDay(c.date, resolved) })} · {c.author} · {c.sha.slice(0, 8)}</small></div>)}
          {landedCommits.some((c) => c.sha !== c.sourceSha) && <p>{t('projects.mergeRecoveryMatchedByContent', { count: landedCommits.length })}</p>}
        </details>
      </div>}
      {!landed && (push || r.localCommits || r.remoteCommits) && <div className="wt-recovery-histories">
        {push ? <details open className="wt-recovery-push"><summary>{t('projects.mergeRecoveryPushesTo', { branch: target, count: push.length })}</summary>
          {push.map((c) => { const origin = mergeRecoveryCommitOrigin(r, c);
            return <div key={c.sha}><strong>{c.subject}</strong><small><span className={`wt-recovery-origin is-${origin}`}>{t(ORIGIN_LABEL[origin])}</span> · {c.author} · {relTime(c.date, t)} · {c.sha.slice(0, 8)}</small></div>; })}
          <p>{r.addsMergeCommit ? t('projects.mergeRecoveryJoins', { branch: target })
            : t('projects.mergeRecoveryFastForward', { branch: target })}
            {localOnly ? t('projects.mergeRecoveryIncludesLocal', { count: localOnly }) : ''}</p>
        </details>
        : r.localCommits && <details open><summary>{t('projects.mergeRecoveryLocalOnlyList', { count: String(r.localCommits.length) })}</summary>
          {r.localCommits.map((c) => <div key={c.sha}><strong>{c.subject}</strong><small>{c.author} · {relTime(c.date, t)} · {c.sha.slice(0, 8)}</small></div>)}
        </details>}
        {r.remoteCommits?.length ? <details><summary>{t('projects.mergeRecoveryRemoteOnlyList', { count: String(r.remoteCommits.length) })}</summary>
          {r.remoteCommits.map((c) => <div key={c.sha}><strong>{c.subject}</strong><small>{c.author} · {relTime(c.date, t)} · {c.sha.slice(0, 8)}</small></div>)}
        </details> : null}
      </div>}
      {r.conflicts?.length ? <div className="wt-recovery-files">
        <strong>{t(unfinished ? 'projects.mergeRecoveryStillUnresolved' : 'projects.mergeRecoveryConflicts')}</strong>
        <ul>{r.conflicts.map((path) => <li key={path}><code>{path}</code></li>)}</ul>
        {mergeRecoveryTargetMovedAfterRepair(r) && <p>{t('projects.mergeRecoveryMovedAfterRepair', { branch: target, count: conflicts })}</p>}
      </div> : null}
      {pendingLocal && <p>{t('projects.mergeRecoveryPendingLocal')}</p>}
      {/* Everything below the decision: the full diff, the configured check, the policy note and where the repair lives. */}
      {more && <details className="wt-recovery-more"><summary>{t('projects.mergeRecoveryDetails')}</summary>
        {message && (!ready || failed) && !landed && <pre>{message}</pre>}
        {r.patch !== undefined && r.candidateSha && <details className="wt-recovery-diff"><summary>{t('projects.mergeRecoveryCompleteDiff', { branch: target })}</summary><pre>{r.patch || t('projects.mergeRecoveryNoContentChanges')}</pre></details>}
        {r.check && <p>{t(r.check.status === 'unconfigured' ? 'projects.mergeRecoveryCheckUnconfigured' : r.check.status === 'passed' ? 'projects.mergeRecoveryCheckPassed' : 'projects.mergeRecoveryCheckFailed')}</p>}
        {r.check?.output && <details><summary>{t('projects.mergeRecoveryCheckOutput')}</summary><pre>{r.check.output}</pre></details>}
        {ready && <p>{!push && <>{t('projects.mergeRecoveryPreserves')}{r.addsMergeCommit ? t('projects.mergeRecoveryAddsMergeCommit') : ''}{localOnly ? t('projects.mergeRecoveryPushesLocalOnly') : ''} </>}{t('projects.mergeRecoveryPolicyNote')}</p>}
        {r.repairBranch && <details><summary>{t('projects.mergeRecoverySavedRepair')}</summary><code>{r.repairBranch}</code><br /><code>{r.repairWorktree}</code></details>}
      </details>}
    </div>
    <div className="wt-recovery-actions">
      {loop === 'running'
        ? shown('open') && <button type="button" className="wt-merge-btn" disabled={repairStarting || !onOpenRepair} onClick={onOpenRepair}>{t(repairStarting ? 'projects.mergeRecoveryOpening' : 'projects.mergeRecoveryOpenRepair')}</button>
        : loop === 'checking'
        ? <button type="button" className="wt-merge-btn" disabled><LoadingOutlined spin aria-hidden="true" /> {t('projects.mergeRecoveryChecking')}</button>
        : <>
          {canAct && (landed && mergeRecoveryConfirmable(r)
            ? <button type="button" className="wt-merge-btn" disabled={busy} onClick={() => onAction!('confirm-landed', r.previewId)}>{t('common.done')}</button>
            : pendingLocal
            ? <button type="button" disabled={busy} onClick={() => onAction!('sync-local', r.previewId)}>{t('projects.mergeRecoverySyncLocal')}</button>
            : <>
              {!loop && <button type="button" disabled={busy} onClick={() => onAction!('preview')}>{checkLabel}</button>}
              {ready && shown('apply') && <button type="button" className="wt-merge-btn" disabled={busy} onClick={() => onAction!('apply', r.previewId)}>{mergeLabel(r, t)}</button>}
              {retry && <button type="button" disabled={busy} onClick={() => onAction!('apply', r.previewId)}>{t('projects.mergeRecoveryRetryCandidate')}</button>}
            </>)}
          {r.repairWorktree && onRepair && !pendingLocal && (loop
            ? <>
              {!ready && shown('repair') && <button type="button" className={r.code === 'CONFLICT' || unfinished ? 'wt-merge-btn' : undefined} disabled={busy}
                onClick={() => onRepair(false)}>{repairStepLabel(r, repairSession, t)}</button>}
              {!unfinished && <button type="button" disabled={busy} onClick={() => onRepair(true)}>{t('projects.mergeRecoveryPreparePr')}</button>}
            </>
            : <>
              {r.code !== 'READY' && <button type="button" className={r.code === 'CONFLICT' ? 'wt-merge-btn' : undefined}
                disabled={busy || repairRunning} onClick={() => onRepair(false)}>{t(repairStarting ? 'projects.mergeRecoveryOpening' : 'projects.mergeRecoveryResolveInRepair')}</button>}
              <button type="button" disabled={busy || repairRunning} onClick={() => onRepair(true)}>{t('projects.mergeRecoveryPreparePr')}</button>
            </>)}
        </>}
    </div>
    {loop === 'running' && !underRow && <p className="wt-recovery-actions-note">{t('projects.mergeRecoveryChecksAgain')}</p>}
    {waitingForTurn && loop !== 'running' && <p className="wt-recovery-actions-note">{t('projects.mergeRecoveryAfterTurn')}</p>}
    {!supported && <p>{t('projects.mergeRecoveryUpdateRunner')}</p>}
  </section>;
}

/** A result that waits on the owner: the row opens itself once for it, so the panel is read before its step is taken. */
const NEEDS_YOU: RepairRowKind[] = ['ready', 'conflict', 'reply', 'failed'];

/** A recovery with a repair session, as one row of the parking strip (docs/mocks/merge-repair-strip-row, decided
 *  2026-11-14): where the repair stands and its next step, folded while the repair runs or Orbit checks it. The arrow
 *  opens the panel under it; a result that needs the owner opens it once by itself. */
export function MergeRepairStrip(props: Parameters<typeof MergeRecoveryPanel>[0]) {
  const { t } = useLocale();
  const { recovery: r, repairSession, repairStarting, checking = false, busy, supported, onAction, onRepair, onOpenRepair } = props;
  const { loop, row } = mergeRepairLoop(r, repairSession, checking, repairStarting, t);
  const pendingLocal = r.code === 'LOCAL_SYNC_PENDING';
  const ready = mergeRecoveryReady(r);
  const step: { key: RepairStepKey; label: string; run: () => void } | null = loop === 'running'
    ? onOpenRepair ? { key: 'open', label: t(repairStarting ? 'projects.mergeRecoveryRowOpening' : 'projects.mergeRecoveryRowOpen'), run: onOpenRepair } : null
    : loop !== 'settled' || pendingLocal ? null
    : ready ? supported && onAction ? { key: 'apply', label: mergeLabel(r, t), run: () => onAction('apply', r.previewId) } : null
    : r.repairWorktree && onRepair ? { key: 'repair', label: repairStepLabel(r, repairSession, t), run: () => onRepair(false) } : null;
  // This result, so a new one opens the row again, and folding it keeps it folded.
  const result = row && NEEDS_YOU.includes(row.kind)
    ? `${row.kind}|${r.checkedAt ?? ''}|${repairSession ? repairTurnEndedAt(repairSession) ?? '' : ''}` : null;
  const [opened, setOpened] = useState(false);
  const [foldedFor, setFoldedFor] = useState<string | null>(null);
  if (!row) return <MergeRecoveryPanel {...props} />;
  const open = opened || (!!result && foldedFor !== result);
  const toggle = () => { if (open) { setOpened(false); setFoldedFor(result); } else setOpened(true); };
  const note = loop === 'running' ? t('projects.mergeRecoveryRowRunning', { title: repairSession!.title ?? t('projects.mergeRecoveryResolveFor', { branch: r.targetBranch }) })
    : row.note || repairSession!.title;
  return <>
    <div className={`wt-repair-row is-${row.kind}`} onClick={toggle}>
      {REPAIR_ICON[row.kind] && <span aria-hidden="true" className="wt-repair-row-icon">{REPAIR_ICON[row.kind]}</span>}
      <span className="wt-repair-row-head">{row.head}</span>
      {note && <span className="wt-repair-row-note">· {note}</span>}
      <span className="wt-spacer" />
      {step && <button type="button" className={`wt-repair-row-step${step.key !== 'open' && row.kind !== 'finished' ? ' wt-merge-btn' : ''}`}
        disabled={step.key === 'open' ? !!repairStarting : busy}
        onClick={(e) => { e.stopPropagation(); step.run(); }}>{step.label}</button>}
      <button type="button" className="wt-expand" aria-expanded={open} aria-label={t(open ? 'projects.mergeRecoveryHide' : 'projects.mergeRecoveryShow')}
        onClick={(e) => { e.stopPropagation(); toggle(); }}>{open ? '▾' : '▸'}</button>
    </div>
    {open && <MergeRecoveryPanel {...props} underRow={step?.key ?? 'row'} />}
  </>;
}
