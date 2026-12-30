import { type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ExclamationCircleFilled, FullscreenExitOutlined, FullscreenOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BranchCommit, RunnerRepoHealth, MergeRecoveryAction } from '@orbit/shared';
import { MergeOperationLine, MergeRepairStrip, mergeRecoveryChecking, mergeRecoveryFastForward } from './MergeRecoveryPanel';
import { MainCheckoutBar } from './MainCheckout';
import { MergeHoldNote, QueuedMergeNote, QueuedMergePlace, useMergeFirst } from './LandingHold';
import { pullRequestCard } from './LandingPullRequest';
import { useMainCheckoutHost } from '../lib/mainCheckout';
import { mergeSessionToMain, refreshSessionDiff } from '../api';
import type { SessionChangedFile, SessionDetail, SessionFilePatch } from '../api';
import { copyText } from '../lib/clipboard';
import { commitFailureCopy } from '../lib/commitFailure';
import { renderSegments, useLocale } from '../lib/locale';
import { sessionDiffQuery, worktreeFileQuery } from '../lib/queries';
import { isDrawnPicture } from '../lib/worktreeFile';
import { useToast } from '../lib/toast';
import { Checkbox } from './ui/Checkbox';
import { Drawer } from './ui/Drawer';
import { Input } from './ui/Input';
import { Menu, type MenuItem } from './ui/Menu';
import { Segmented } from './ui/Segmented';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import { WorktreeFilePreview } from './WorktreeFilePreview';
import {
  CommitHead,
  CommitRailTitle,
  CommitList,
  CommitRail,
  CommitRailTabs,
  CommitSummary,
  commitChangedFiles,
  shortSha,
} from './SessionCommits';
import hljs from 'highlight.js/lib/core';
import typescript from 'highlight.js/lib/languages/typescript';
import javascript from 'highlight.js/lib/languages/javascript';
import python from 'highlight.js/lib/languages/python';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import swift from 'highlight.js/lib/languages/swift';
import json from 'highlight.js/lib/languages/json';
import css from 'highlight.js/lib/languages/css';
import scss from 'highlight.js/lib/languages/scss';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import bash from 'highlight.js/lib/languages/bash';
import markdown from 'highlight.js/lib/languages/markdown';
import sql from 'highlight.js/lib/languages/sql';
import java from 'highlight.js/lib/languages/java';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import { useMachineName } from '../lib/managedRunner';
import { runUseBranch } from '../lib/projectStart';

// Register only the languages this repo (and common config) actually uses; anything else falls
// back to plain text. Keeps the highlighter to a focused subset rather than all ~37 grammars.
for (const [name, lang] of Object.entries({
  typescript, javascript, python, go, rust, swift, json, css, scss, xml, yaml, bash, markdown, sql, java, c, cpp,
})) {
  hljs.registerLanguage(name, lang);
}

/**
 * Worktree status bar shown directly above the composer: the branch this session's work
 * lives on + its diff, collapsed to one line by default and expandable to the changed-file
 * list. The diff updates live each turn (uncommitted working-tree state) and settles to the
 * committed branch once the session ends. For a session that runs directly in its workspace's
 * folder (no worktree) it becomes an amber notice that says why, offers Initialize git… and closes.
 *
 * Clicking a file opens a right-side drawer with that file's unified diff (lazily fetched
 * from /sessions/:id/diff — the patch text never rides the session payload), with the file
 * list alongside so you can flip between files without leaving the drawer.
 */
export function SessionOutputs({
  detail,
  committed,
  onEnableIsolation,
  enabling,
  sharedFolder,
  onKeepShared,
  onMergeToMain,
  onRecoverMerge,
  onRepairRecovery,
  onOpenRepair,
  repairStarting,
  merging,
  onResolveInSession,
  resolving,
  onCommit,
  committing,
  onResolveCommitInSession,
  resolvingCommit,
  onAdopt,
  adopting,
  onDismissMergeFailure,
  turnActive,
  repoHealth,
  onCleanUpRepo,
  cleaningRepo,
  openDiffSignal,
}: {
  detail?: SessionDetail | null;
  /** Fallback for older runners that don't report `worktreeDirty`: true once the session has
   *  ended (work committed at completion) so the bar shows Merge, false while live so it shows
   *  the read-only "uncommitted" note. When the runner DOES report worktreeDirty, that drives
   *  the Commit-vs-Merge choice instead — for live and ended sessions alike. */
  committed?: boolean;
  /** True while a turn is actively in flight (live session, not awaiting input). The branch
   *  state is then transient — possibly a mid-turn committed checkpoint the workspace will build
   *  on — so the bar holds "Merge to main" (hidden) and "Commit" (disabled) until the turn
   *  finishes; committing a half-built mid-turn tree would capture an inconsistent snapshot. */
  turnActive?: boolean;
  /** Provided by the parent (which owns the mutation); the notice's Initialize git… button. */
  onEnableIsolation?: () => void;
  enabling?: boolean;
  /** The folder a session without a worktree edits directly, as the runner last saw it: the notice
   *  names it, and `isGit` tells a folder that is not a repository (Initialize git…) from a
   *  repository git could not branch. `settled`: the workspace already answered the notice —
   *  isolation turned off, or git initialization queued — so no session of it shows the notice. */
  sharedFolder?: { path?: string | null; isGit?: boolean | null; settled?: boolean } | null;
  /** Provided by the parent (owns the mutation): the ✕ on a folder that is not a repository. It
   *  keeps the folder as it is by turning worktree isolation off for the workspace, so later
   *  sessions do not raise the notice again. */
  onKeepShared?: () => void;
  /** Provided by the parent (owns the mutation); enables the "Merge to main" button. Receives
   *  the chosen target branch (undefined → the default, which the runner auto-detects: main,
   *  else master). The outcome surfaces via detail.mergeStatus/mergeError (parent polls). */
  onMergeToMain?: (target?: string) => void;
  merging?: boolean;
  onRecoverMerge?: (action: MergeRecoveryAction, previewId?: string) => void;
  onRepairRecovery?: (preparePr: boolean) => void;
  onOpenRepair?: () => void;
  repairStarting?: boolean;
  /** Provided by the parent; on a conflict, resumes the session so its workspace rebases the branch
   *  onto the merge target and resolves the conflicts (after which the merge fast-forwards).
   *  Receives the branch that conflicted, so the workspace rebases onto the right one. */
  onResolveInSession?: (target: string) => void;
  resolving?: boolean;
  /** Provided by the parent (owns the mutation); enables the "Commit" button shown while the
   *  live worktree is dirty. The outcome surfaces via detail.commitStatus/worktreeDirty. */
  onCommit?: () => void;
  committing?: boolean;
  /** Provided by the parent; on a failed commit, hands it to the session: its agent finds what
   *  stopped the commit (a held index.lock, most often), clears it, and commits. */
  onResolveCommitInSession?: () => void;
  resolvingCommit?: boolean;
  /** Provided by the parent (owns the mutation); enables the "Adopt branch" action shown when the
   *  worktree's real HEAD (detail.worktreeBranch) has diverged from the tracked `branch`. Adopting
   *  re-points the session to that branch so Merge/diff act on the real work. */
  onAdopt?: () => void;
  adopting?: boolean;
  /** Provided by the parent (owns the mutation); puts a ✕ on a failed merge's strip. Closing it
   *  clears the stored failure on the server, so the bar shows Merge (or "✓ In main") again. */
  onDismissMergeFailure?: () => void;
  /** Heartbeat-reported state of the shared checkout this session's workspace works in. Null when the
   *  runner is older than the report or the workDir isn't a git repo — both read as "unknown", so
   *  nothing is shown. A half-finished merge left in there blocks every merge on the machine, which
   *  is worth saying once here rather than as N identical per-session failures. */
  repoHealth?: RunnerRepoHealth | null;
  /** Provided by the parent (owns the mutation); enables the notice's one-click repair. */
  onCleanUpRepo?: () => void;
  cleaningRepo?: boolean;
  /** Moves when something outside asks to open this session's diff (a Move result line's View changes). */
  openDiffSignal?: number;
}) {
  const { t, segments } = useLocale();
  // The machine the merge runs on, as the app names it (Orbit Cloud for the managed runner).
  const machineNameOf = useMachineName();
  const message = useToast();
  const mainCheckout = useMainCheckoutHost();
  const mergeFirst = useMergeFirst();
  // The changed file whose diff is shown in the drawer (null = drawer closed). Reset when the
  // open session changes so a switched-to session never inherits the previous one's open file.
  const [openFile, setOpenFile] = useState<string | null>(null);
  // The commit the drawer shows (null = the whole branch, "All changes"), and whether the bar's
  // commit list is open. Both reset with the session, as the open file does.
  const [openCommit, setOpenCommit] = useState<string | null>(null);
  const [commitsOpen, setCommitsOpen] = useState(false);
  useEffect(() => {
    setOpenFile(null);
    setOpenCommit(null);
    setCommitsOpen(false);
  }, [detail?.id]);
  // The session whose no-branch notice was closed with ✕ (a repository git could not branch: the
  // workspace has nothing to change, so closing only hides it here).
  const [noticeHiddenFor, setNoticeHiddenFor] = useState<string | null>(null);
  const firstChanged = detail?.changedFiles?.[0]?.path ?? null;
  useEffect(() => {
    // An open that names no commit is the whole branch: All changes, never the commit last looked at.
    if (openDiffSignal && firstChanged) {
      setOpenCommit(null);
      setOpenFile(firstChanged);
    }
    // Only a new signal opens it; a file list that changes underneath must not reopen a closed drawer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openDiffSignal]);
  const copy = (text: string, what: 'branch' | 'command') => {
    const [done, failed] =
      what === 'branch'
        ? [t('sessions.consoleBranchCopied'), t('sessions.consoleBranchCopyFailed')]
        : [t('auth.enrollCommandCopied'), t('auth.enrollCopyCommandFailed')];
    void copyText(text).then((ok) => (ok ? message.success(done) : message.error(failed)));
  };

  // The machine's shared checkout is wedged (half-finished merge/rebase someone left in the dir
  // every session forks from): every merge on this runner fails until it's cleared, so say it once,
  // above the bar, instead of letting each session render its own red "merge failed".
  const iso = detail?.isolationStatus;
  const wedge = (
    <>
      {isBlockingRepoState(repoHealth?.state) && (
        <RepoWedgeNotice health={repoHealth!} onCleanUp={onCleanUpRepo} busy={cleaningRepo} />
      )}
      {/* The main checkout's own bar sits above the worktree bar, and is a Shared session's only one. */}
      {detail && <MainCheckoutBar shared={iso !== 'worktree'} />}
    </>
  );

  if (!iso) return wedge;

  // No worktree: the session edits its workspace's folder directly. Say why, offer the fix, and close.
  if (iso === 'shared-nogit') {
    if (sharedFolder?.settled || noticeHiddenFor === detail?.id) return wedge;
    // Unknown (an older runner never probed the folder) reads as the common case: not a repository.
    const notGit = sharedFolder?.isGit !== true;
    return (
      <>
        {wedge}
        <SharedFolderNotice
          path={sharedFolder?.path}
          notGit={notGit}
          onInitialize={notGit ? onEnableIsolation : undefined}
          initializing={enabling}
          onClose={notGit ? onKeepShared : () => setNoticeHiddenFor(detail?.id ?? null)}
        />
      </>
    );
  }
  if (iso !== 'worktree' || !detail?.branch) return wedge;

  const branch = detail.branch;
  // A coordinator's bar names the project's integration line while its worktree actions keep
  // using the session branch underneath. Task bars continue to show their own isolated branch.
  const displayBranch = detail.projectMembership?.role === 'COORDINATOR'
    ? (detail.projectIntegrationRef ?? branch)
    : branch;
  const mergeTargetName = detail.mergeTarget || 'main';
  // By-hand equivalent of the runner's rebase merge, as two commands because they run in two
  // places: Orbit's layout has the branch checked out in the session's worktree and the target in
  // the machine's checkout, and git refuses to check either out twice. (The old one-liner
  // `git rebase <target> <branch> && git checkout <target> && …` assumed one checkout held both,
  // so it aborted on the very layout it was printed under.)
  const manualRebaseCmd = `git rebase ${mergeTargetName}`;
  const manualFfCmd = `git merge --ff-only ${branch}`;
  const files = detail.changedFiles ?? [];
  // A worktree with no diff has nothing actionable or informative to show — hide the bar entirely.
  if (files.length === 0 && !detail.mergeRecovery) return wedge;
  const add = files.reduce((s, f) => s + Math.max(0, f.additions), 0);
  const del = files.reduce((s, f) => s + Math.max(0, f.deletions), 0);
  // Clicking the bar opens the review drawer (its tree is the file browser now — no separate
  // inline list) straight to the first viewable file, in the same order the tree shows them.
  const navFiles = treeFiles(buildFileTree(files));
  const firstFile = (navFiles.find((f) => f.additions >= 0 && f.deletions >= 0) ?? navFiles[0])?.path ?? null;
  // The branch's commits, when the runner reports them: the bar then counts commits, and its row
  // opens the commit list instead of the drawer. Null from an older runner keeps the file count.
  const commits: BranchCommit[] | null = Array.isArray(detail.branchCommits) ? detail.branchCommits : null;
  const dirtyNow = detail.worktreeDirty === true;
  const openAll = () => {
    setOpenCommit(null);
    setOpenFile(firstFile);
  };
  const openCommitDiff = (sha: string) => {
    const commit = commits?.find((c) => c.sha === sha);
    const first = commit ? treeFiles(buildFileTree(commitChangedFiles(commit)))[0]?.path ?? null : null;
    if (!first) return;
    setOpenCommit(sha);
    setOpenFile(first);
  };
  const toggleCommits = () => {
    const next = !commitsOpen;
    setCommitsOpen(next);
    // A live session's agent may have committed since the last turn ended: read the branch again.
    if (next && !committed) void refreshSessionDiff(detail.id).catch(() => {});
  };
  // A merge/commit failure has recovery info (reason + manual command) worth surfacing inline.
  const failed =
    detail.mergeStatus === 'conflict' || detail.mergeStatus === 'error' || detail.commitStatus === 'error';
  // A merge failure (conflict or precondition error) sits inset to the row's padding
  // (.wt-merge-inset); a failed commit's card brings its own.
  const mergeFailShown =
    (detail.mergeStatus === 'conflict' || detail.mergeStatus === 'error') && detail.commitStatus !== 'error';

  // Git-state-driven primary action. When the runner reports `worktreeDirty`, the bar shows
  // Commit while the worktree has uncommitted changes and Merge once it's clean. Older runners
  // don't report it (null) → fall back to the session lifecycle (`committed`): live shows the
  // read-only "uncommitted" note, ended shows Merge.
  const dirtyKnown = detail.worktreeDirty != null;
  // Dirty is dirty, ended or not. An ended session used to fall through to Merge whatever it
  // reported, because the runner was believed to have committed its work at completion — so the
  // one session that really needed Commit, the one whose finalize commit was refused and whose
  // branch therefore has nothing on it, was the one shown a Merge button with nothing to merge.
  // The backend admits an ended session on exactly this flag now.
  const showCommit = dirtyKnown && detail.worktreeDirty === true;
  const mergeReady = dirtyKnown ? !showCommit : !!committed;
  // Hold "Merge to main" while a turn is in flight: a clean worktree mid-turn is just a
  // transient checkpoint the workspace is still building on, not finished work ready for main.
  const showMerge = mergeReady && !turnActive;
  // Branch divergence: the workspace ran `git checkout -b` inside the worktree, so its real HEAD
  // (worktreeBranch) is no longer the branch Orbit tracks. Merge/diff/the "in main" verdict all
  // refer to the (often already-merged) tracked branch, which is misleading — so in the merge slot
  // we surface the untracked branch + an Adopt action instead of a stale "✓ In main" / Merge button.
  const worktreeBranch = detail.worktreeBranch ?? null;
  const diverged = !!worktreeBranch && worktreeBranch !== branch;
  // Merge recovery owns the merge slot: one state at a time. A pending operation is one line in place of the panel
  // (the repair loop's own check keeps the panel, which follows it); a plain fast-forward is a Merge button with no
  // panel; anything else is the panel, which holds every action, so the slot carries none of its own.
  const recovery = detail.mergeRecovery ?? null;
  const canRecover = !!recovery && detail.mergeRecoverySupported === true && !!onRecoverMerge;
  const recoveryOperating = !!recovery && detail.mergeStatus === 'pending' &&
    !(detail.mergeRepairSession && detail.mergeRecoveryAction === 'preview');
  // A failed attempt keeps the panel, which says what went wrong (`failed`).
  const recoveryFastForward = canRecover && !failed && mergeRecoveryFastForward(recovery!);
  // A landing holds the branch: this session's merge waits in line, or would if it were pressed now.
  const queuedMerge = detail.queuedMerge ?? null;
  const offersMerge = showMerge && !diverged && !!onMergeToMain && detail.branchMerged !== true
    && (!detail.mergeStatus || detail.mergeStatus === 'error');
  const mergeHold = !queuedMerge && offersMerge ? detail.mergeHold ?? null : null;
  const queues = (target: string | null | undefined) => !!mergeHold && (!mergeHold.branch || !target || target === mergeHold.branch);
  // Merge now, before anything is queued: the bar's own merge, which waits in line, and then its turn.
  const queueMerge = !recovery || recoveryFastForward ? async () => {
    const target = mergeHold!.branch ?? undefined;
    const answer = await (recoveryFastForward
      ? mergeSessionToMain(detail.id, target, 'apply', recovery!.previewId) : mergeSessionToMain(detail.id, target));
    return answer?.outcome === 'QUEUED_BEHIND_HOLD';
  } : undefined;

  return (
    <>
    {wedge}
    {mergeFirst.dialog}
    <div className="wt-bar">
      {/* Clicking the row opens the review drawer (whose tree is the file browser); the
          branch-copy and action buttons stop propagation so they don't trigger it. */}
      <div
        className={`wt-row wt-row-toggle${queuedMerge || mergeHold ? ' is-held' : ''}`}
        onClick={() => (commits ? toggleCommits() : firstFile && setOpenFile(firstFile))}
        aria-expanded={commits ? commitsOpen : undefined}
      >
        <Tooltip content={t('sessions.consoleCopyBranch')}>
          <button
            type="button"
            className="wt-branch"
            onClick={(e) => {
              e.stopPropagation();
              copy(displayBranch, 'branch');
            }}
          >
            <span className="wt-branch-ico">⎇</span>
            <BranchLabel branch={displayBranch} />
          </button>
        </Tooltip>
        {commits ? (
          <>
            <CommitSummary commits={commits} dirty={dirtyNow} fileCount={files.length} />
            <span className="wt-spacer" />
            <span className="wt-stat">
              <span className="wt-add">+{add}</span>
              <span className="wt-del">−{del}</span>
            </span>
          </>
        ) : (
          <>
            <span className="wt-stat">
              <span className="wt-add">+{add}</span>
              <span className="wt-del">−{del}</span>
              <span className="wt-files">
                {t(showMerge ? 'sessions.consoleWorktreeFilesCommitted' : 'sessions.consoleWorktreeFiles', { count: files.length })}
              </span>
            </span>
            <span className="wt-spacer" />
          </>
        )}
        {/* Divergence takes over the merge slot: while the worktree is on an untracked branch,
            Merge / "✓ In main" would act on the wrong (tracked) branch, so we show Adopt instead.
            Commit still works (it commits the real HEAD), so it's left available while dirty. */}
        {showCommit && (
          <CommitButton
            status={detail.commitStatus}
            busy={committing}
            turnActive={turnActive}
            onCommit={onCommit}
          />
        )}
        {queuedMerge ? <QueuedMergePlace queued={queuedMerge} onFirst={mergeFirst.ask} /> : showMerge &&
          (diverged ? (
            <AdoptButton
              worktreeBranch={worktreeBranch as string}
              trackedBranch={branch}
              busy={adopting}
              onAdopt={onAdopt}
            />
          ) : canRecover ? (
            recoveryFastForward && !recoveryOperating && (
              <button type="button" className="wt-merge-btn" disabled={merging}
                onClick={(e) => { e.stopPropagation(); onRecoverMerge!('apply', recovery!.previewId); }}>
                {merging ? t('sessions.transcriptBandMerging')
                  : queues(recovery!.targetBranch) ? t('projects.holdQueueMerge', { branch: recovery!.targetBranch })
                    : t('sessions.consoleMergeInto', { target: recovery!.targetBranch })}
              </button>
            )
          ) : (
            <MergeButton
              key={detail.id}
              status={detail.mergeStatus}
              mergeError={detail.mergeError}
              pullRequest={detail.mergePullRequest}
              busy={merging}
              targets={detail.mergeTargets ?? []}
              mergeTarget={detail.mergeTarget}
              workspaceDefaultTarget={detail.workspace?.defaultMergeTarget}
              alreadyMerged={detail.branchMerged === true}
              queues={queues}
              onMerge={onMergeToMain}
              onResolveInSession={onResolveInSession}
              resolving={resolving}
            />
          ))}
        {commits && (
          <span className="wt-commits-caret" aria-hidden="true">
            {commitsOpen ? '▾' : '▸'}
          </span>
        )}
      </div>
      {commits && commitsOpen && (
        <CommitList
          commits={commits}
          dirty={dirtyNow}
          fileCount={files.length}
          baseLabel={detail.baseSha ? `${mergeTargetName} @ ${shortSha(detail.baseSha)}` : null}
          onOpenCommit={openCommitDiff}
          onOpenAll={openAll}
        />
      )}
      {queuedMerge ? <QueuedMergeNote queued={queuedMerge} target={mergeTargetName} sessionId={detail.id} /> : null}
      {mergeHold ? <MergeHoldNote key={mergeHold.holdId} hold={mergeHold} target={mergeTargetName} sessionId={detail.id} queue={queueMerge} onFirst={mergeFirst.ask} /> : null}
      {recovery && recoveryOperating && <MergeOperationLine action={detail.mergeRecoveryAction}
        target={recovery.targetBranch} requestedAt={detail.mergeRequestedAt} runner={detail.assignedRunner && {
          ...detail.assignedRunner,
          displayName: machineNameOf({ ...detail.assignedRunner, id: detail.assignedRunnerId ?? undefined, name: detail.assignedRunner.name ?? undefined }) || null,
        }} />}
      {recovery && !queuedMerge && !recoveryOperating && !recoveryFastForward && <MergeRepairStrip recovery={recovery}
        branch={detail.branch}
        message={detail.mergeError}
        supported={detail.mergeRecoverySupported === true}
        busy={!!merging || !!turnActive || detail.mergeStatus === 'pending'}
        checking={mergeRecoveryChecking(detail)}
        onAction={onRecoverMerge}
        onRepair={onRepairRecovery}
        repairSession={detail.mergeRepairSession}
        repairStarting={repairStarting}
        onOpenRepair={onOpenRepair}
        waitingForTurn={!!turnActive}
        failed={detail.mergeStatus === 'error' || detail.mergeStatus === 'conflict'} />}
      {failed && (!detail.mergeRecovery || detail.commitStatus === 'error') && (
        <div className={`wt-merge wt-bar-fail${mergeFailShown ? ' wt-merge-inset' : ''}${mergeFailShown && onDismissMergeFailure ? ' wt-merge-closable' : ''}`}>
          {mergeFailShown && onDismissMergeFailure && (
            <Tooltip content={t('common.dismiss')}>
              <button
                type="button"
                className="wt-notice-close wt-merge-dismiss"
                aria-label={t('common.dismiss')}
                onClick={(e) => {
                  e.stopPropagation();
                  onDismissMergeFailure();
                }}
              >
                ✕
              </button>
            </Tooltip>
          )}
          {detail.commitStatus === 'error' ? (
            <CommitFailure
              key={detail.commitError ?? ''}
              error={detail.commitError}
              summary={detail.commitResultMessage}
              onResolveInSession={onResolveCommitInSession}
              resolving={resolvingCommit}
            />
          ) : detail.mergeStatus === 'conflict' ? (
            <div className="wt-merge-manual">
              <Tooltip content={detail.mergeError ?? undefined} delay={TEXT_TOOLTIP_DELAY_MS}>
                <div className="wt-merge-head">
                  <ExclamationCircleFilled className="wt-commit-fail-icon" aria-hidden="true" />
                  {t('sessions.consoleMergeConflictWith', { target: mergeTargetName })}
                </div>
              </Tooltip>
              <div className="wt-merge-why">
                {t('sessions.consoleMergeConflictAborted')}{' '}
                {onResolveInSession
                  ? renderSegments(segments('sessions.consoleMergeConflictUse', { action: t('common.resolveInSession') }), {
                      0: (action) => <b>{action}</b>,
                    })
                  : t('sessions.consoleMergeConflictByHand')}
              </div>
              <ol className="wt-merge-steps">
                <li>
                  <span className="wt-merge-step-n" aria-hidden="true">1</span>
                  <span className="wt-merge-where">{t('sessions.consoleMergeConflictInWorktree')}</span>
                  <Tooltip content={t('settings.runnerCopy')}>
                    <code className="wt-merge-cmd" onClick={() => copy(manualRebaseCmd, 'command')}>
                      {manualRebaseCmd}
                      <span className="wt-merge-cmd-copy" aria-hidden="true">{t('settings.runnerCopy')}</span>
                    </code>
                  </Tooltip>
                </li>
                <li>
                  <span className="wt-merge-step-n" aria-hidden="true">2</span>
                  <span className="wt-merge-where">{t('sessions.consoleMergeConflictInRepo')}</span>
                  <Tooltip content={t('settings.runnerCopy')}>
                    <code className="wt-merge-cmd" onClick={() => copy(manualFfCmd, 'command')}>
                      {manualFfCmd}
                      <span className="wt-merge-cmd-copy" aria-hidden="true">{t('settings.runnerCopy')}</span>
                    </code>
                  </Tooltip>
                </li>
              </ol>
            </div>
          ) : (
            // A precondition failure, not a conflict: no git command run here would help, and the
            // old copyable rebase actively misled (it can't run against a checkout it can't have).
            // The runner's message names what is in the way — that IS the next step.
            <Tooltip content={detail.mergeError ?? undefined} truncatedOnly>
              <span className="wt-merge-err">
                {detail.mergeError || t('sessions.consoleMergeFailedNothing')}
                {mainCheckout?.actionsSupported && isFfClash(detail.mergeError) && (
                  <>
                    {' '}
                    <button type="button" className="mck-link" onClick={() => mainCheckout.openReview()}>
                      {t('projects.checkoutReviewMainCheckout')}
                    </button>
                  </>
                )}
              </span>
            </Tooltip>
          )}
        </div>
      )}
    </div>
      <WorktreeDiffDrawer
        sessionId={detail.id}
        files={files}
        branch={displayBranch}
        committed={committed}
        openPath={openFile}
        onSelect={setOpenFile}
        onClose={() => {
          // The drawer opens again on All changes unless a commit is chosen.
          setOpenFile(null);
          setOpenCommit(null);
        }}
        commits={commits}
        openCommit={openCommit}
        onSelectCommit={(sha) => (sha ? openCommitDiff(sha) : openAll())}
        worktreeDirty={dirtyNow}
      />
    </>
  );
}

/** The runner's ffClash refusal (worktree.go mergeToMain): the merge would overwrite an uncommitted edit in the main
 *  checkout. Board 03 gives it a way to that edit. */
export function isFfClash(mergeError?: string | null): boolean {
  return !!mergeError && /checkout both change .+ uncommitted in /.test(mergeError);
}

/** Checkout states that block every merge into that checkout until someone resolves them. A
 *  merely dirty checkout is not one: git refuses only the files a fast-forward would overwrite,
 *  so merges keep working around a stray edit, and warning about it would be noise. */
const BLOCKING_REPO_STATES = new Set(['unmerged', 'merge', 'rebase', 'cherry-pick', 'revert']);

export function isBlockingRepoState(state?: string | null): boolean {
  return !!state && BLOCKING_REPO_STATES.has(state);
}

/** How each blocking state reads to someone who never touched that checkout. */
const REPO_STATE_LABEL = {
  unmerged: 'sessions.consoleRepoUnmerged',
  merge: 'sessions.consoleRepoMerge',
  rebase: 'sessions.consoleRepoRebase',
  'cherry-pick': 'sessions.consoleRepoCherryPick',
  revert: 'sessions.consoleRepoRevert',
} as const;

/**
 * The machine-level warning above the worktree bar.
 *
 * Sessions are isolated in their own worktrees, but they all fork from — and merge back into —
 * one shared checkout, and nothing stops a workspace from stepping into it (that's where the
 * toolchain lives) or from popping a repo-global stash there. When that leaves a half-finished
 * merge behind, every session's "Merge to main" on the machine fails with what reads like its own
 * problem. This says it once, names the checkout, and offers the repair.
 */
function RepoWedgeNotice({
  health,
  onCleanUp,
  busy,
}: {
  health: RunnerRepoHealth;
  onCleanUp?: () => void;
  busy?: boolean;
}) {
  const { t } = useLocale();
  const state = t(REPO_STATE_LABEL[health.state as keyof typeof REPO_STATE_LABEL] ?? 'sessions.consoleRepoOther');
  const paths = health.paths ?? [];
  const shown = paths.slice(0, 3);
  return (
    <div className="wt-bar wt-bar-wedged">
      <div className="wt-row">
        <span className="wt-warn">
          {t('sessions.consoleRepoStuck', { state })}
        </span>
        <span className="wt-spacer" />
        {onCleanUp && (
          <button type="button" className="wt-enable" disabled={busy} onClick={onCleanUp}>
            {t(busy ? 'sessions.consoleRepoCleaning' : 'sessions.consoleRepoCleanUp')}
          </button>
        )}
      </div>
      <div className="wt-row wt-wedge-detail">
        <code className="wt-wedge-root">{health.root}</code>
        {shown.length > 0 && (
          <span className="wt-wedge-files">
            {shown.join(', ')}
            {paths.length > shown.length ? t('sessions.consoleRepoMoreFiles', { count: String(paths.length - shown.length) }) : ''}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * The notice above the composer for a session without a worktree: it edits its workspace's folder
 * directly. Says why in plain words, names the folder and what that costs, and offers the way out —
 * Initialize git… for a folder that is not a repository — plus ✕.
 */
function SharedFolderNotice({
  path,
  notGit,
  onInitialize,
  initializing,
  onClose,
}: {
  path?: string | null;
  notGit: boolean;
  onInitialize?: () => void;
  initializing?: boolean;
  onClose?: () => void;
}) {
  const { t, segments } = useLocale();
  const folder = { 0: (name: ReactNode) => <code className="wt-notice-path">{name}</code> };
  return (
    <div className="wt-bar wt-bar-nogit">
      <div className="wt-row">
        <span className="wt-warn">
          {path
            ? renderSegments(segments(notGit ? 'sessions.consoleSharedFolderNotGit' : 'sessions.consoleSharedFolderNoBranch', { folder: path }), folder)
            : t(notGit ? 'sessions.consoleSharedFolderNotGitHere' : 'sessions.consoleSharedFolderNoBranchHere')}
        </span>
        <span className="wt-spacer" />
        {onInitialize && (
          <button type="button" className="wt-enable" disabled={initializing} onClick={onInitialize}>
            {t('sessions.consoleSharedFolderInitialize')}
          </button>
        )}
        {onClose && (
          <Tooltip
            content={t(notGit ? 'sessions.consoleSharedFolderKeepHelp' : 'sessions.consoleSharedFolderHide')}
          >
            <button
              type="button"
              className="wt-notice-close"
              aria-label={t(notGit ? 'sessions.consoleSharedFolderKeep' : 'sessions.consoleSharedFolderHide')}
              onClick={onClose}
            >
              ✕
            </button>
          </Tooltip>
        )}
      </div>
      <div className="wt-row wt-notice-detail">
        {t(notGit ? 'sessions.consoleSharedFolderNotGitDetail' : 'sessions.consoleSharedFolderNoBranchDetail')}
      </div>
    </div>
  );
}

/** What Initialize git… does, spelled out in its confirmation: the runner's `initGitRepo`, step by step. */
export function InitializeGitSteps({ path, workspace }: { path?: string | null; workspace?: string | null }) {
  const { t, segments } = useLocale();
  const code = (words: ReactNode) => <code>{words}</code>;
  return (
    <div className="wt-init-steps">
      {path && <code className="wt-wedge-root">{path}</code>}
      <p>{workspace ? t('sessions.consoleSharedFolderWillIn', { workspace }) : t('sessions.consoleSharedFolderWillHere')}</p>
      <ul>
        <li>{renderSegments(segments('sessions.consoleSharedFolderStepInit'), { 0: code })}</li>
        <li>{renderSegments(segments('sessions.consoleSharedFolderStepIgnore'), { 0: code, 1: code })}</li>
        <li>{t('sessions.consoleSharedFolderStepCommit')}</li>
      </ul>
      <p>{t('sessions.consoleSharedFolderAfter')}</p>
    </div>
  );
}

/** Shown in the merge slot when the worktree's real HEAD has diverged from the tracked branch (an
 *  in-worktree `git checkout -b`): names the untracked branch and offers Adopt, which re-points the
 *  session so Merge/diff act on the real work instead of a stale "✓ In main". */
function AdoptButton({
  worktreeBranch,
  trackedBranch,
  busy,
  onAdopt,
}: {
  worktreeBranch: string;
  trackedBranch: string;
  busy?: boolean;
  onAdopt?: () => void;
}) {
  const { t } = useLocale();
  return (
    <span className="wt-diverged">
      <Tooltip
        content={t('sessions.consoleDivergedTip', { worktree: worktreeBranch, tracked: trackedBranch })}
      >
        <span className="wt-diverged-label">{t('sessions.consoleDivergedOn', { branch: worktreeBranch })}</span>
      </Tooltip>
      {onAdopt && (
        <button
          type="button"
          className="wt-adopt"
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation();
            onAdopt();
          }}
        >
          {t(busy ? 'sessions.consoleAdopting' : 'sessions.consoleAdopt')}
        </button>
      )}
    </span>
  );
}

/** Whether typed text can name a new branch to merge into: git's own rules for a branch name, less
 *  Orbit's per-session `orbit/` branches. The runner checks again. */
function isNewBranchName(name: string): boolean {
  return !/[\s~^:?*[\\\x00-\x1f\x7f]|\.\.|@\{|\/\/|\/\.|\.lock(\/|$)|^[-/.]|[/.]$|^(@|HEAD)$|^orbit\//.test(name);
}

/** Compact Merge control on the worktree bar — a split button once the work is committed: the
 *  left segment merges into the server-resolved target (a project integration line for code tasks,
 *  otherwise the workspace/runner default), and a caret
 *  opens a dropdown of the repo's other branches (mergeTargets) to merge into instead. Drives
 *  off the server-reported mergeStatus: idle → the split button; pending → "Merging…"; merged →
 *  a ✓ chip (naming the target); pull_request → the pull request's state, linking to it
 *  (GitHub refused the direct push, design §4.6/§11.2); conflict → "Resolve in session" (resume so the workspace rebases the
 *  branch onto the target and fixes the conflicts); error →
 *  "Retry merge" (a precondition failure like a dirty main that a rebase can't fix — re-runs the
 *  same target). The failure detail + a copyable rebase fallback live in the expandable file
 *  panel below. With no reported targets (older runner) the caret is
 *  hidden and the button behaves exactly as before. With no driver at all only the ✓ can show. */
function MergeButton({
  status,
  mergeError,
  pullRequest,
  busy,
  targets,
  mergeTarget,
  workspaceDefaultTarget,
  alreadyMerged,
  queues,
  onMerge,
  onResolveInSession,
  resolving,
}: {
  status?: SessionDetail['mergeStatus'];
  /** Why the last merge failed (for an 'error'); surfaced on the failed button's hover. */
  mergeError?: string | null;
  /** The pull request a 'pull_request' merge waits on; absent until the server has read it. */
  pullRequest?: SessionDetail['mergePullRequest'];
  busy?: boolean;
  /** Candidate target branches reported by the runner (empty for older runners). */
  targets: string[];
  /** The server-resolved merge target: an explicit target, project integration line, or workspace
   *  default. */
  mergeTarget?: string | null;
  /** The workspace's remembered target (set when the user last switched in the dropdown), used
   *  when the server has no resolved session/project target. */
  workspaceDefaultTarget?: string | null;
  /** The branch tip is already in the default target (the runner's is-ancestor check). With no
   *  Orbit merge in flight (idle status) this shows a quiet "✓ In main" chip instead of a Merge
   *  button — the work already landed (e.g. an out-of-band command-line push). */
  alreadyMerged?: boolean;
  /** Whether a landing holds this target, so that a merge pressed now waits in line. */
  queues?: (target: string | undefined) => boolean;
  onMerge?: (target?: string) => void;
  onResolveInSession?: (target: string) => void;
  resolving?: boolean;
}) {
  const { t } = useLocale();
  // Local filter text for the merge-target dropdown. Declared before the early returns below to keep
  // hook order stable across the different button states.
  const [targetQuery, setTargetQuery] = useState('');
  // The branch the user picked in the caret dropdown — it only re-points the primary button's target;
  // the merge doesn't run until they click the primary button (picking no longer merges immediately).
  const [selectedTarget, setSelectedTarget] = useState<string | null>(null);
  if (status === 'merged') {
    // Annotate the target only when it's an unusual one — keep the common main/master merge clean.
    const elsewhere = mergeTarget && mergeTarget !== 'main' && mergeTarget !== 'master';
    return (
      <Tooltip content={t('sessions.consoleMergedInto', { target: mergeTarget || 'main' })} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className="wt-merge-done">
          {elsewhere ? t('sessions.consoleMergedArrow', { target: mergeTarget }) : t('sessions.consoleMerged')}
        </span>
      </Tooltip>
    );
  }
  // GitHub refused the push to the target because of its rules, so the runner opened a pull request and the
  // merge waits on it. Not a failure (design §11.2): the bar names the pull request's state and links to it.
  if (status === 'pull_request') {
    const target = mergeTarget || 'main';
    const card = pullRequest ? pullRequestCard(pullRequest, target, pullRequest.workspaceId, t) : null;
    const number = pullRequest?.number != null ? ` #${pullRequest.number}` : '';
    const label = card ? `${card.head}${card.stage === 'MERGED' ? '' : number}${card.right ? ` · ${card.right}` : ''}` : t('sessions.consoleMergePrOpen');
    const hint = card?.detail ?? t('sessions.consolePrRequired', { target });
    const url = pullRequest?.url ?? null;
    return (
      <Tooltip content={hint} delay={TEXT_TOOLTIP_DELAY_MS}>
        {url ? (
          <a className="wt-merge-pr" data-tone={card?.tone} href={url} target="_blank" rel="noreferrer"
            onClick={(e) => e.stopPropagation()}>
            {label} ↗
          </a>
        ) : (
          <span className="wt-merge-pr" data-tone={card?.tone}>{label}</span>
        )}
      </Tooltip>
    );
  }
  // The branch already landed in its target (merged out-of-band — a command-line push, or an
  // earlier session whose Orbit merge record was cleared on resume), and no Orbit merge is in
  // flight (idle status). A Merge button here would only re-run a redundant no-op, so show a
  // quiet "already there" chip instead. A pending/conflict/error status takes precedence — those
  // reflect an Orbit merge actually in progress / just failed and stay actionable below.
  if (alreadyMerged && !status) {
    const landed =
      mergeTarget || (targets.includes('main') ? 'main' : targets.includes('master') ? 'master' : 'main');
    return (
      <Tooltip content={t('sessions.consoleMergeAlreadyIn', { target: landed })} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className="wt-merge-done">
          {t('sessions.consoleMergeIn', { target: landed })}
        </span>
      </Tooltip>
    );
  }
  // The server's resolved target includes a project task's integration line. Fall back to the
  // workspace's remembered target and the runner's historical main/master order for old servers.
  // Retry re-runs the SAME target that failed; a fresh merge uses the resolved default.
  const remembered = workspaceDefaultTarget && targets.includes(workspaceDefaultTarget) ? workspaceDefaultTarget : undefined;
  const defaultTarget =
    mergeTarget ?? remembered ?? (targets.includes('main') ? 'main' : targets.includes('master') ? 'master' : targets[0]);
  const failed = status === 'conflict' || status === 'error';
  // The reason a failed merge shows on hover: the runner's precondition message for an 'error'
  // (e.g. "develop has uncommitted changes…"), or a fixed note for a 'conflict' (mirroring the
  // panel — the raw git conflict dump isn't shown). Replaces the old generic "expand for details"
  // title so the actual cause is visible without opening the panel.
  const failureHint =
    status === 'conflict'
      ? t('sessions.consoleMergeConflictHint')
      : mergeError || t('sessions.consoleMergeFailedHint');
  // Resolve-in-session has the workspace rebase the branch onto the merge target and fix the
  // conflicts — the only useful action after a *conflict*, whatever the target: the merge aborted
  // cleanly and moved neither tip, so retrying it replays the same rebase and conflicts
  // identically. An 'error' outcome is different — a precondition failure (a dirty target
  // checkout, the target checked out elsewhere, … — see the runner's mergeToMain) that a rebase
  // can't fix — so that one keeps the plain "Retry merge": the user clears the precondition, then
  // retries. A null mergeTarget means the runner auto-detected it; name it the same way the retry
  // label does.
  const conflictTarget = mergeTarget ?? defaultTarget ?? 'main';
  if (status === 'conflict' && onResolveInSession) {
    return (
      <Tooltip
        side="top"
        content={
          <>
            {failureHint}
            <br />
            {t('sessions.consoleMergeConflictResume', { target: conflictTarget })}
          </>
        }
      >
        <button
          type="button"
          className="wt-merge-btn wt-merge-btn-failed"
          disabled={resolving}
          onClick={(e) => {
            e.stopPropagation();
            onResolveInSession(conflictTarget);
          }}
        >
          {t(resolving ? 'sessions.consoleMergeResuming' : 'common.resolveInSession')}
        </button>
      </Tooltip>
    );
  }
  if (!onMerge) return null;
  const pending = busy || status === 'pending';

  // The target the primary button will merge into: the user's caret pick (which may be a branch that
  // doesn't exist yet), else the default. Picking in the caret only re-points this — the merge waits
  // for the primary click.
  const effectiveTarget = selectedTarget ?? defaultTarget;
  const isNewTarget = targets.length > 0 && !!effectiveTarget && !targets.includes(effectiveTarget)
    && !effectiveTarget.startsWith('project/');
  const primaryTarget = failed ? (mergeTarget ?? undefined) : effectiveTarget;
  const primaryLabel = pending
    ? t('sessions.transcriptBandMerging')
    : queues?.(primaryTarget)
      ? t('projects.holdQueueMerge', { branch: primaryTarget ?? 'main' })
    : failed
      ? t('sessions.consoleRetryMergeTo', { target: mergeTarget ?? defaultTarget ?? 'main' })
      : t('sessions.approvalMergeTo', { branch: effectiveTarget ?? 'main' });
  const hasMenu = targets.length > 0 && !pending;

  const mainBtn = (
    <button
      type="button"
      className={`wt-merge-btn${failed ? ' wt-merge-btn-failed' : ''}${hasMenu ? ' wt-merge-btn-split' : ''}`}
      disabled={pending}
      onClick={(e) => {
        e.stopPropagation();
        onMerge(primaryTarget);
      }}
    >
      {primaryLabel}
    </button>
  );
  // Hover says where it merges, or on failure the real reason, in the app's tooltip.
  const mainBtnEl = failed ? (
    <Tooltip content={failureHint} side="top">
      {mainBtn}
    </Tooltip>
  ) : (
    <Tooltip
      content={isNewTarget
        ? t('sessions.consoleMergeBranchIntoNew', { target: effectiveTarget })
        : t('sessions.consoleMergeBranchInto', { target: effectiveTarget ?? 'main' })}
      side="top"
    >
      {mainBtn}
    </Tooltip>
  );
  // Older runner (no reported targets) or mid-merge → the plain button, no caret.
  if (!hasMenu) return mainBtnEl;

  // The search field also takes the name of a branch that doesn't exist yet, so it is there however
  // short the list. The panel is always height-capped (see the CSS) so a long branch list scrolls
  // instead of running off the screen.
  const typed = targetQuery.trim();
  const q = typed.toLowerCase();
  const visible = q ? targets.filter((b) => b.toLowerCase().includes(q)) : targets;
  const items: MenuItem[] = visible.map((b) => ({
    key: b,
    label: (
      <span className="wt-merge-target">
        <span className="wt-merge-target-name">{b}</span>
        {b === effectiveTarget && <span className="wt-merge-target-tag">{t('sessions.consoleMergeSelected')}</span>}
      </span>
    ),
    textValue: b,
    // Picking only re-points the primary button (setSelectedTarget) — it no longer merges immediately.
    onSelect: () => setSelectedTarget(b),
  }));
  // Last, so it sits next to the field the name was typed in.
  const offersTyped = !!typed && !targets.includes(typed) && isNewBranchName(typed);
  if (offersTyped) {
    items.push({
      key: `new:${typed}`,
      label: runUseBranch(typed, t),
      textValue: typed,
      onSelect: () => setSelectedTarget(typed),
    });
  }

  return (
    <span className="wt-merge-split-wrap" onClick={(e) => e.stopPropagation()}>
      {mainBtnEl}
      <Menu
        side="top"
        align="end"
        popupClassName="wt-merge-menu"
        items={items}
        onOpenChange={(open) => {
          if (!open) setTargetQuery('');
        }}
        // Search sits at the BOTTOM of the panel: this dropdown opens upward from the worktree bar, so
        // the bottom edge is the one nearest the caret the user just clicked.
        footer={
          <>
            {items.length === 0 && <div className="wt-merge-menu-empty">{t('sessions.consoleMergeNoBranches')}</div>}
            {offersTyped && <div className="wt-merge-menu-note">{t('sessions.consoleMergeTypedNote')}</div>}
            <div className="wt-merge-menu-search">
              <Input
                size="small"
                autoFocus
                allowClear
                onClear={() => setTargetQuery('')}
                placeholder={t('projects.startRunTypeABranch')}
                value={targetQuery}
                onChange={(e) => setTargetQuery(e.target.value)}
              />
            </div>
          </>
        }
        tooltip={t('sessions.consoleMergeElsewhere')}
        trigger={
          <button
            type="button"
            className={`wt-merge-caret${failed ? ' wt-merge-btn-failed' : ''}`}
            aria-label={t('sessions.consoleMergeChooseBranch')}
            onClick={(e) => e.stopPropagation()}
          >
            ▾
          </button>
        }
      />
    </span>
  );
}

/** A failed commit, said the way the person who pressed Commit needs it: what happened, why, and
 *  what to do — with git's own words one click away for whoever is debugging (commitFailureCopy).
 *  Keyed on the error by its parent, so a new failure starts with git's words folded again. */
function CommitFailure({
  error,
  summary,
  onResolveInSession,
  resolving,
}: {
  error?: string | null;
  summary?: string | null;
  onResolveInSession?: () => void;
  resolving?: boolean;
}) {
  const { t } = useLocale();
  const [showGit, setShowGit] = useState(false);
  const copy = commitFailureCopy(error, summary, t);
  return (
    <div className="wt-commit-fail">
      <div className="wt-commit-fail-head">
        <ExclamationCircleFilled className="wt-commit-fail-icon" aria-hidden="true" />
        {copy.headline}
      </div>
      <div className="wt-commit-fail-why">{copy.why}</div>
      {(onResolveInSession || copy.gitOutput) && (
        <div className="wt-commit-fail-acts">
          {onResolveInSession && (
            <button
              type="button"
              className="wt-merge-btn wt-merge-btn-failed"
              disabled={resolving}
              onClick={(e) => {
                e.stopPropagation();
                onResolveInSession();
              }}
            >
              {t(resolving ? 'sessions.consoleMergeResuming' : 'common.resolveInSession')}
            </button>
          )}
          {copy.gitOutput && (
            <button
              type="button"
              className="wt-commit-fail-toggle"
              aria-expanded={showGit}
              onClick={(e) => {
                e.stopPropagation();
                setShowGit((shown) => !shown);
              }}
            >
              {t(showGit ? 'sessions.consoleGitOutputHide' : 'sessions.consoleGitOutputShow')}
            </button>
          )}
        </div>
      )}
      {showGit && copy.gitOutput && <pre className="wt-commit-fail-git">{copy.gitOutput}</pre>}
    </div>
  );
}

/** Compact "Commit" control on the worktree bar, shown while the live worktree has uncommitted
 *  changes (worktreeDirty). Commits them onto the branch via the runner (heartbeat round-trip);
 *  once the runner reports the tree clean the bar flips to MergeButton. Drives off commitStatus:
 *  idle → Commit; pending → "Committing…"; error → "Retry commit" (detail sits in the expanded
 *  panel). Disabled while a turn is in flight (turnActive) — the mid-turn tree is half-built, so
 *  committing it would capture an inconsistent snapshot. With no driver (no onCommit) it renders
 *  nothing. */
function CommitButton({
  status,
  busy,
  turnActive,
  onCommit,
}: {
  status?: SessionDetail['commitStatus'];
  busy?: boolean;
  turnActive?: boolean;
  onCommit?: () => void;
}) {
  const { t } = useLocale();
  if (!onCommit) return null;
  const pending = busy || status === 'pending';
  const failed = status === 'error';
  const tip = t(turnActive && !pending
    ? 'sessions.consoleCommitTipWait'
    : failed
      ? 'sessions.consoleCommitTipFailed'
      : 'sessions.consoleCommitTip');
  // The span takes the pointer while the button is disabled for a running turn, so the reason still shows.
  return (
    <Tooltip content={tip} side="top">
      <span style={{ display: 'inline-flex' }}>
        <button
          type="button"
          className={`wt-merge-btn${failed ? ' wt-merge-btn-failed' : ''}`}
          disabled={pending || turnActive}
          onClick={(e) => {
            // Don't let the click bubble to the row's toggle — committing shouldn't expand the panel.
            e.stopPropagation();
            onCommit();
          }}
        >
          {t(pending ? 'sessions.consoleCommitting' : failed ? 'sessions.consoleRetryCommit' : 'sessions.approvalMergeCommit')}
        </button>
      </span>
    </Tooltip>
  );
}

/** Render an auto-generated `orbit/<slug>-<hash>` branch with the prefix + hash dimmed so
 *  the meaningful slug reads first; falls back to the raw name for any other shape. */
function BranchLabel({ branch }: { branch: string }) {
  const m = branch.match(/^(orbit\/)(.+)(-[0-9a-f]{6})$/);
  if (!m) return <span className="wt-branch-name">{branch}</span>;
  return (
    <span className="wt-branch-name">
      <span className="wt-dim">{m[1]}</span>
      {m[2]}
      <span className="wt-dim">{m[3]}</span>
    </span>
  );
}

const WT_DIFF_WIDTH_KEY = 'wt-diff-width';
const WT_DIFF_WIDTH_MIN = 560;
const WT_DIFF_WIDTH_DEFAULT = 'min(1400px, 94vw)';
const WT_DIFF_MODE_KEY = 'wt-diff-mode';
const WT_DIFF_MAX_KEY = 'wt-diff-max';
const WT_DIFF_LIST_WIDTH_KEY = 'wt-diff-list-width';
const WT_DIFF_LIST_WIDTH_MIN = 160;
// The diff pane keeps at least this much room when the file list is dragged wider.
const WT_DIFF_PANE_MIN = 320;
// Render at most this many rows of a single file's diff up front; a giant file (e.g. a
// 2k-line new file) then offers a "show more" button rather than laying out everything at once.
const DIFF_ROW_CAP = 600;

/** Split a path into its (trailing-slash) directory and basename. */
function splitPath(path: string): { dir: string; name: string } {
  const i = path.lastIndexOf('/');
  return i < 0 ? { dir: '', name: path } : { dir: path.slice(0, i + 1), name: path.slice(i + 1) };
}

type TreeNode =
  | {
      kind: 'dir';
      /** Display segment — a compacted single-child chain like `Sources/OrbitApp`. */
      name: string;
      /** Full path from the root; the stable key for collapse state. */
      path: string;
      children: TreeNode[];
      add: number;
      del: number;
      fileCount: number;
      binaryOnly: boolean;
    }
  | { kind: 'file'; name: string; file: SessionChangedFile };

/** Build a nested directory tree from the changed-file paths, with two readability tricks: a
 *  chain of single-child directories is compacted into one node (VS Code "compact folders", so
 *  `a/b/c` is one row not three), and per-directory stats / binary-only flags are rolled up so a
 *  folder shows a summary and can fold away (build-output dirs like `.build/debug` default shut).
 *  Directories sort before files; both alphabetical. */
function buildFileTree(files: SessionChangedFile[]): TreeNode[] {
  type Raw = { dirs: Map<string, Raw>; files: SessionChangedFile[] };
  const root: Raw = { dirs: new Map(), files: [] };
  for (const f of files) {
    const segs = f.path.split('/');
    segs.pop(); // basename — the file lives in the dir named by the remaining segments
    let cur = root;
    for (const seg of segs) {
      let next = cur.dirs.get(seg);
      if (!next) {
        next = { dirs: new Map(), files: [] };
        cur.dirs.set(seg, next);
      }
      cur = next;
    }
    cur.files.push(f);
  }
  const convert = (raw: Raw, prefix: string): TreeNode[] => {
    const nodes: TreeNode[] = [];
    for (const dirName of [...raw.dirs.keys()].sort((a, b) => a.localeCompare(b))) {
      let seg = dirName;
      let node = raw.dirs.get(dirName)!;
      let path = prefix + dirName;
      // Compact a single-child chain (one subdir, no files of its own) into this row.
      while (node.files.length === 0 && node.dirs.size === 1) {
        const [childName, childRaw] = [...node.dirs.entries()][0];
        seg += '/' + childName;
        path += '/' + childName;
        node = childRaw;
      }
      const children = convert(node, path + '/');
      let add = 0;
      let del = 0;
      let fileCount = 0;
      let binaryOnly = true;
      for (const c of children) {
        if (c.kind === 'file') {
          fileCount += 1;
          if (c.file.additions > 0) add += c.file.additions;
          if (c.file.deletions > 0) del += c.file.deletions;
          if (c.file.additions >= 0 && c.file.deletions >= 0) binaryOnly = false;
        } else {
          fileCount += c.fileCount;
          add += c.add;
          del += c.del;
          if (!c.binaryOnly) binaryOnly = false;
        }
      }
      nodes.push({ kind: 'dir', name: seg, path, children, add, del, fileCount, binaryOnly });
    }
    for (const f of raw.files.sort((a, b) => a.path.localeCompare(b.path))) {
      nodes.push({ kind: 'file', name: f.path.slice(f.path.lastIndexOf('/') + 1), file: f });
    }
    return nodes;
  };
  return convert(root, '');
}

/** Files in tree (depth-first display) order — used for prev/next nav so it follows the list. */
function treeFiles(nodes: TreeNode[]): SessionChangedFile[] {
  const out: SessionChangedFile[] = [];
  for (const n of nodes) {
    if (n.kind === 'file') out.push(n.file);
    else out.push(...treeFiles(n.children));
  }
  return out;
}

/** The changed-file list for the drawer rail, rendered as a collapsible directory tree. Collapse
 *  state is keyed by each directory's full path; binary-only dirs (build artifacts) default shut
 *  until the shown file is in one, and the user's manual toggles win and persist while live
 *  heartbeats refresh `files`. */
function FileTree({
  files,
  activePath,
  onSelect,
}: {
  files: SessionChangedFile[];
  activePath?: string | null;
  onSelect: (path: string) => void;
}) {
  const tree = useMemo(() => buildFileTree(files), [files]);
  const [override, setOverride] = useState<Record<string, boolean>>({});
  const collapsed = (node: Extract<TreeNode, { kind: 'dir' }>) => override[node.path] ?? node.binaryOnly;
  // ‹ › pages through binary files too, so it can land inside a binary-only folder that starts
  // shut: open the folders on the way to the shown file, so the list says where it is.
  useEffect(() => {
    if (!activePath) return;
    const dirs = activePath.split('/').slice(0, -1);
    setOverride((o) => {
      const open = dirs.map((_, i) => dirs.slice(0, i + 1).join('/')).filter((dir) => o[dir] !== false);
      return open.length ? { ...o, ...Object.fromEntries(open.map((dir) => [dir, false])) } : o;
    });
  }, [activePath]);
  const toggle = (node: Extract<TreeNode, { kind: 'dir' }>) =>
    setOverride((o) => ({ ...o, [node.path]: !collapsed(node) }));
  return (
    <div className="wt-diff-files">
      <TreeNodes
        nodes={tree}
        depth={0}
        activePath={activePath}
        onSelect={onSelect}
        collapsed={collapsed}
        toggle={toggle}
      />
    </div>
  );
}

function TreeNodes({
  nodes,
  depth,
  activePath,
  onSelect,
  collapsed,
  toggle,
}: {
  nodes: TreeNode[];
  depth: number;
  activePath?: string | null;
  onSelect: (path: string) => void;
  collapsed: (node: Extract<TreeNode, { kind: 'dir' }>) => boolean;
  toggle: (node: Extract<TreeNode, { kind: 'dir' }>) => void;
}) {
  const { t } = useLocale();
  return (
    <>
      {nodes.map((node) =>
        node.kind === 'file' ? (
          <FileRow
            key={node.file.path}
            file={node.file}
            display="name"
            indent={depth}
            active={node.file.path === activePath}
            onClick={() => onSelect(node.file.path)}
          />
        ) : (
          <div key={node.path} className="wt-tree-dir">
            <Tooltip content={node.path} truncatedOnly mono>
              <button
                type="button"
                className="wt-diff-group-head"
                style={{ paddingLeft: 8 + depth * 16 }}
                onClick={() => toggle(node)}
              >
                <span className="wt-diff-group-caret">{collapsed(node) ? '▸' : '▾'}</span>
                <span className="wt-diff-group-dir">{node.name}/</span>
                <span className="wt-diff-group-meta">
                  <span className="wt-diff-group-n">{node.fileCount}</span>
                  {node.binaryOnly ? (
                    <span className="session-file-bin">{t('sessions.consoleDiffBinary')}</span>
                  ) : (
                    <>
                      <span className="add">+{node.add}</span>
                      <span className="del">−{node.del}</span>
                    </>
                  )}
                </span>
              </button>
            </Tooltip>
            {!collapsed(node) && (
              <TreeNodes
                nodes={node.children}
                depth={depth + 1}
                activePath={activePath}
                onSelect={onSelect}
                collapsed={collapsed}
                toggle={toggle}
              />
            )}
          </div>
        ),
      )}
    </>
  );
}

function FileRow({
  file,
  active,
  display = 'full',
  indent,
  onClick,
}: {
  file: SessionChangedFile;
  active?: boolean;
  /** 'full' shows the dimmed directory + bold basename; 'name' shows only the basename (for a
   *  row under a folder header that already carries the directory). */
  display?: 'full' | 'name';
  /** Tree depth — indents the row so it aligns under its folder. Omitted = flat (inline panel). */
  indent?: number;
  onClick?: () => void;
}) {
  const { t } = useLocale();
  const binary = file.additions < 0 || file.deletions < 0;
  const status = (file.status || 'M').slice(0, 1).toUpperCase();
  const { dir, name } = splitPath(file.path);
  return (
    <Tooltip content={t('sessions.consoleDiffOpen', { path: file.path })}>
      <button
        type="button"
        className={`session-file session-file-btn${active ? ' active' : ''}`}
        style={indent != null ? { paddingLeft: 8 + indent * 16 } : undefined}
        onClick={onClick}
      >
        <Tooltip content={status} truncatedOnly>
          <span className={`session-file-status st-${status.toLowerCase()}`}>
            {status}
          </span>
        </Tooltip>
        <span className="session-file-path">
          {display === 'full' && dir && <span className="session-file-dir">{dir}</span>}
          <span className="session-file-name">{name}</span>
        </span>
        {binary ? (
          <span className="session-file-bin">{t('sessions.consoleDiffBinary')}</span>
        ) : (
          <span className="session-file-stat">
            <span className="add">+{file.additions}</span>
            <span className="del">−{file.deletions}</span>
          </span>
        )}
      </button>
    </Tooltip>
  );
}

/** Where the drawer's files and patches come from when they are not a session's worktree: the main checkout
 *  (board 02), whose caller reads the patches, draws the header, ticks the files and owns the bottom bar. */
export interface DiffDrawerSource {
  patches: ReadonlyMap<string, SessionFilePatch>;
  loading: boolean;
  title: ReactNode;
  /** Above the file list ("Choose files to commit · 3 of 3"). */
  listHead?: ReactNode;
  /** Under the file list (what is not shown). */
  listFoot?: ReactNode;
  /** The drawer's bottom bar. */
  footer?: ReactNode;
  /** With `commits`: the rail's heading ("Not pushed · 4") in place of the Commits / All changes tabs. Each file's
   *  patch is then that commit's own, so a commit's diff is never mixed with the branch's. */
  commitsTitle?: string;
  checked?: (path: string) => boolean;
  onCheck?: (path: string, on: boolean) => void;
}

/** Right-side drawer showing one changed file's unified diff, with the full file list in a
 *  left rail so you can flip between files without closing it. The patch set is fetched lazily
 *  (only while the drawer is open) and cached under the session's query key, so reopening is
 *  instant and a turn end refreshes it. With a `source`, the same drawer shows the main checkout. */
export function WorktreeDiffDrawer({
  sessionId,
  files,
  branch,
  committed,
  openPath,
  onSelect,
  onClose,
  source,
  commits,
  openCommit,
  onSelectCommit,
  worktreeDirty,
}: {
  sessionId: string;
  files: SessionChangedFile[];
  branch: string;
  committed?: boolean;
  openPath: string | null;
  onSelect: (path: string) => void;
  onClose: () => void;
  source?: DiffDrawerSource;
  /** The branch's commits: the rail then switches between one commit's files and All changes. */
  commits?: BranchCommit[] | null;
  /** The commit shown (null = All changes, the whole branch against its base). */
  openCommit?: string | null;
  onSelectCommit?: (sha: string | null) => void;
  /** Uncommitted work: a commit's file diff may then hold more than that commit. */
  worktreeDirty?: boolean;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const q = useQuery({ ...sessionDiffQuery(sessionId), enabled: openPath != null && !source });
  const sessionPatches = useMemo(() => {
    const m = new Map<string, SessionFilePatch>();
    for (const p of q.data?.patches ?? []) m.set(p.path, p);
    return m;
  }, [q.data]);
  const patchByPath = source?.patches ?? sessionPatches;
  // One commit at a time: its own files, each shown with the branch's diff of that file (the
  // runner sends patches for the whole branch, not per commit — CommitHead says when they differ).
  const commitMode = (!source || !!source.commitsTitle) && !!commits && commits.length > 0;
  const commit = commitMode ? (commits!.find((c) => c.sha === openCommit) ?? null) : null;
  const commitFiles = useMemo(() => (commit ? commitChangedFiles(commit) : null), [commit]);
  const shown = commitFiles ?? files;
  const active = shown.find((f) => f.path === openPath) ?? null;
  const mixed =
    !source && !!commit && !!active &&
    (!!worktreeDirty || commits!.some((c) => c.sha !== commit.sha && c.files.some((f) => f.path === active.path)));

  // Drag the drawer's left edge to widen it for a roomier review; the width persists, and a
  // double-click on the handle resets to the default. null → the responsive CSS default.
  const [width, setWidth] = useState<number | null>(() => {
    const s = Number(localStorage.getItem(WT_DIFF_WIDTH_KEY));
    return s >= WT_DIFF_WIDTH_MIN ? s : null;
  });
  const [resizing, setResizing] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const startResize = (e: ReactMouseEvent): void => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width ?? bodyRef.current?.getBoundingClientRect().width ?? 1100;
    let latest = startW;
    setResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: MouseEvent): void => {
      // The drawer sits on the right, so dragging left (smaller clientX) widens it.
      latest = Math.min(window.innerWidth - 48, Math.max(WT_DIFF_WIDTH_MIN, startW + startX - ev.clientX));
      setWidth(latest);
    };
    const onUp = (): void => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setResizing(false);
      localStorage.setItem(WT_DIFF_WIDTH_KEY, String(Math.round(latest)));
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };
  const resetWidth = (): void => {
    setWidth(null);
    localStorage.removeItem(WT_DIFF_WIDTH_KEY);
  };

  // Drag the line between the file list and the diff to widen or narrow the list; the width
  // persists, and a double-click on the line resets it. null → the CSS default (248px).
  const [listWidth, setListWidth] = useState<number | null>(() => {
    const s = Number(localStorage.getItem(WT_DIFF_LIST_WIDTH_KEY));
    return s >= WT_DIFF_LIST_WIDTH_MIN ? s : null;
  });
  const [listResizing, setListResizing] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const startListResize = (e: ReactPointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    const handle = e.currentTarget;
    const pointerId = e.pointerId;
    handle.setPointerCapture(pointerId);
    const startX = e.clientX;
    const startW = listRef.current?.getBoundingClientRect().width ?? 248;
    const bodyW = bodyRef.current?.getBoundingClientRect().width ?? 1100;
    const maxW = Math.max(WT_DIFF_LIST_WIDTH_MIN, bodyW - WT_DIFF_PANE_MIN);
    let latest = startW;
    setListResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: PointerEvent): void => {
      latest = Math.min(maxW, Math.max(WT_DIFF_LIST_WIDTH_MIN, startW + ev.clientX - startX));
      setListWidth(latest);
    };
    const onUp = (): void => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setListResizing(false);
      localStorage.setItem(WT_DIFF_LIST_WIDTH_KEY, String(Math.round(latest)));
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  };
  const resetListWidth = (): void => {
    setListWidth(null);
    localStorage.removeItem(WT_DIFF_LIST_WIDTH_KEY);
  };

  // Split (default) vs unified rendering of the diff, remembered across reloads.
  const [viewMode, setViewMode] = useState<'unified' | 'split'>(() =>
    localStorage.getItem(WT_DIFF_MODE_KEY) === 'unified' ? 'unified' : 'split',
  );
  const changeViewMode = (m: 'unified' | 'split'): void => {
    setViewMode(m);
    localStorage.setItem(WT_DIFF_MODE_KEY, m);
  };

  // Panel (the resizable side rail) vs a full-screen review surface. Defaults to full so the
  // split view has room; Restore drops back to the side panel and is remembered.
  const [maximized, setMaximized] = useState<boolean>(() => localStorage.getItem(WT_DIFF_MAX_KEY) !== '0');
  const toggleMax = (): void => {
    setMaximized((m) => {
      const next = !m;
      localStorage.setItem(WT_DIFF_MAX_KEY, next ? '1' : '0');
      return next;
    });
  };

  // Prev/next file nav follows the grouped display order, binary files included: they preview too.
  const orderedPaths = useMemo(
    () => (source ? shown : treeFiles(buildFileTree(shown))).map((f) => f.path),
    [shown, source],
  );
  const navIdx = active ? orderedPaths.indexOf(active.path) : -1;
  const prevPath = navIdx > 0 ? orderedPaths[navIdx - 1] : null;
  const nextPath = navIdx >= 0 && navIdx < orderedPaths.length - 1 ? orderedPaths[navIdx + 1] : null;
  const navPos = navIdx >= 0 ? `${navIdx + 1}/${orderedPaths.length}` : '';

  // While a picture is shown, the pictures on either side are read ahead, so ‹ › lands on one already
  // drawn. Only once the shown picture's own bytes are in: until then they would share its download.
  const shownPicture = !source && !!active && isDrawnPicture(active);
  const shownRead = useQuery({ ...worktreeFileQuery(sessionId, active?.path ?? ''), enabled: false });
  const readAhead = shownPicture && shownRead.data !== undefined;
  useEffect(() => {
    if (!readAhead) return;
    for (const path of [prevPath, nextPath]) {
      const file = path ? shown.find((f) => f.path === path) : undefined;
      if (file && isDrawnPicture(file)) void qc.prefetchQuery(worktreeFileQuery(sessionId, file.path));
    }
    // Not keyed on `files`: the list is a new array on every heartbeat, while the neighbours it names rarely change.
  }, [readAhead, prevPath, nextPath, sessionId, qc]);

  // The file list refreshes on every heartbeat but the stored per-file patches only refresh at
  // turn boundaries, so a working-changes file changed since the last turn end can show in the
  // list with no diff. When that happens, ask the live runner to recompute now and poll until
  // the fresh diff lands. Skipped for committed snapshots (final — no live worktree to refresh)
  // and binary/too-large files (which have their own placeholders).
  const activePatch = active ? patchByPath.get(active.path) : undefined;
  const activeBinary = active ? active.additions < 0 || active.deletions < 0 : false;
  // A commit's file the branch no longer changes (added, then removed again) has no patch to wait for.
  const onBranch = !!active && (!commit || files.some((f) => f.path === active.path));
  const stale =
    !source && !committed && onBranch && !activeBinary && !activePatch?.patch && !activePatch?.truncated;
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    if (!stale) {
      setRefreshing(false);
      return;
    }
    setRefreshing(true);
    let tries = 0;
    void refreshSessionDiff(sessionId).catch(() => {});
    const iv = setInterval(() => {
      tries += 1;
      void qc.invalidateQueries({ queryKey: sessionDiffQuery(sessionId).queryKey });
      if (tries >= 8) {
        clearInterval(iv);
        setRefreshing(false); // gave up (~16s) — fall back to the empty placeholder
      }
    }, 2000);
    return () => clearInterval(iv);
  }, [stale, sessionId, active?.path, qc]);

  return (
    <Drawer
      className={`wt-diff-drawer${maximized ? ' wt-diff-max' : ''}`}
      // Full screen rises up from the bottom (a takeover sheet); the side panel slides in from
      // the right (a full-height rail next to the chat).
      placement={maximized ? 'bottom' : 'right'}
      width={maximized ? undefined : (width ?? WT_DIFF_WIDTH_DEFAULT)}
      height={maximized ? '100vh' : undefined}
      open={openPath != null}
      onClose={onClose}
      footer={source?.footer}
      title={
        source?.title ?? (
          <span className="wt-diff-head">
            <BranchLabel branch={branch} />
            <span className="wt-diff-head-sub">{t(committed ? 'sessions.consoleDiffCommitted' : 'sessions.consoleDiffWorking')}</span>
          </span>
        )
      }
      headerActions={
        <Tooltip content={t(maximized ? 'sessions.consoleDiffRestoreTip' : 'sessions.consoleDiffMaximizeTip')} side="bottom" align="end">
          <button type="button" className="wt-diff-max-btn" onClick={toggleMax}>
            {maximized ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
            {t(maximized ? 'sessions.consoleDiffRestore' : 'sessions.consoleDiffMaximize')}
          </button>
        </Tooltip>
      }
    >
      <div className="wt-diff-body" ref={bodyRef}>
        {!maximized && (
          <Tooltip content={t('sessions.consoleDiffResizeTip')} side="right" delay={TEXT_TOOLTIP_DELAY_MS}>
            <div
              className={`wt-diff-resizer${resizing ? ' resizing' : ''}`}
              onMouseDown={startResize}
              onDoubleClick={resetWidth}
            />
          </Tooltip>
        )}
        <div className="wt-diff-list" ref={listRef} style={listWidth != null ? { width: listWidth } : undefined}>
          {source && !commitMode ? (
            <>
              {source.listHead}
              <div className="wt-diff-files">
                {files.map((f) => (
                  <div key={f.path} className="mck-drawer-file">
                    {source.onCheck && (
                      <Checkbox
                        aria-label={t('sessions.consoleDiffCommitFile', { path: f.path })}
                        checked={source.checked?.(f.path) ?? false}
                        onCheckedChange={(on) => source.onCheck!(f.path, on)}
                      />
                    )}
                    <FileRow file={f} active={f.path === openPath} onClick={() => onSelect(f.path)} />
                  </div>
                ))}
              </div>
              {source.listFoot}
            </>
          ) : commitMode ? (
            <>
              {source?.commitsTitle ? (
                <CommitRailTitle>{source.commitsTitle}</CommitRailTitle>
              ) : (
                <CommitRailTabs
                  commitCount={commits!.length}
                  fileCount={files.length}
                  showingCommits={!!commit}
                  onCommits={() => onSelectCommit?.(commits![0].sha)}
                  onAll={() => onSelectCommit?.(null)}
                />
              )}
              {commit && <CommitRail commits={commits!} activeSha={commit.sha} onSelect={(sha) => onSelectCommit?.(sha)} />}
              <FileTree files={shown} activePath={openPath} onSelect={onSelect} />
            </>
          ) : (
            <FileTree files={files} activePath={openPath} onSelect={onSelect} />
          )}
        </div>
        <Tooltip content={t('sessions.consoleDiffResizeTip')} side="right" delay={TEXT_TOOLTIP_DELAY_MS}>
          <div
            className={`wt-diff-list-resizer${listResizing ? ' resizing' : ''}`}
            role="separator"
            aria-orientation="vertical"
            aria-label={t('sessions.consoleDiffResizeList')}
            onPointerDown={startListResize}
            onDoubleClick={resetListWidth}
          />
        </Tooltip>
        <div className="wt-diff-pane">
          {commit && <CommitHead commit={commit} mixed={mixed} />}
          {active ? (
            <DiffPane
              sessionId={sessionId}
              file={active}
              patch={activePatch}
              loading={source ? source.loading : q.isLoading}
              noPreview={!!source}
              refreshing={refreshing}
              viewMode={viewMode}
              onViewMode={changeViewMode}
              pos={navPos}
              onPrev={prevPath ? () => onSelect(prevPath) : undefined}
              onNext={nextPath ? () => onSelect(nextPath) : undefined}
            />
          ) : (
            <div className="wt-diff-empty">{t('sessions.consoleDiffSelect')}</div>
          )}
        </div>
      </div>
    </Drawer>
  );
}

/** One file's header (path + stat) and its diff body, or the right placeholder for an oversized,
 *  still-loading, or empty diff. A binary file has no diff: it previews instead (WorktreeFilePreview). */
function DiffPane({
  sessionId,
  file,
  patch,
  loading,
  refreshing,
  viewMode,
  onViewMode,
  pos,
  onPrev,
  onNext,
  noPreview,
}: {
  sessionId: string;
  /** No worktree to read a binary file's bytes from (the main checkout): say it is binary instead. */
  noPreview?: boolean;
  file: SessionChangedFile;
  patch?: SessionFilePatch;
  loading?: boolean;
  refreshing?: boolean;
  viewMode: 'unified' | 'split';
  onViewMode: (m: 'unified' | 'split') => void;
  /** "3/17" position of this file among the drawer's files. */
  pos: string;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const { t } = useLocale();
  const binary = file.additions < 0 || file.deletions < 0;
  const lang = useMemo(() => langFor(file.path), [file.path]);
  const head = (
    <>
      <span className="wt-diff-nav">
        <Tooltip side="bottom" content={t('sessions.consoleDiffPrevious')}>
          <button type="button" onClick={onPrev} disabled={!onPrev} aria-label={t('sessions.consoleDiffPrevious')}>
            ‹
          </button>
        </Tooltip>
        <span className="wt-diff-nav-pos">{pos}</span>
        <Tooltip side="bottom" content={t('sessions.consoleDiffNext')}>
          <button type="button" onClick={onNext} disabled={!onNext} aria-label={t('sessions.consoleDiffNext')}>
            ›
          </button>
        </Tooltip>
      </span>
      <span className="wt-diff-pane-path">{file.path}</span>
    </>
  );
  if (binary && noPreview) {
    return (
      <>
        <div className="wt-diff-pane-head">{head}</div>
        <div className="wt-diff-empty">{t('sessions.consoleDiffBinaryNone')}</div>
      </>
    );
  }
  if (binary) return <WorktreeFilePreview key={file.path} sessionId={sessionId} file={file} patch={patch} head={head} />;
  return (
    <>
      <div className="wt-diff-pane-head">
        {head}
        <span className="wt-diff-pane-stat">
          <span className="add">+{file.additions}</span>
          <span className="del">−{file.deletions}</span>
        </span>
        <Segmented
          size="small"
          aria-label={t('sessions.consoleDiffView')}
          value={viewMode}
          onValueChange={onViewMode}
          options={[
            { label: t('sessions.consoleDiffUnified'), value: 'unified' },
            { label: t('sessions.consoleDiffSplit'), value: 'split' },
          ]}
        />
      </div>
      {patch?.patch ? (
        viewMode === 'split' ? (
          <SplitDiffView patch={patch.patch} lang={lang} />
        ) : (
          <DiffView patch={patch.patch} lang={lang} />
        )
      ) : patch?.truncated ? (
        <div className="wt-diff-empty">{t('sessions.consoleDiffTooLarge')}</div>
      ) : loading ? (
        <div className="wt-diff-empty">{t('sessions.consoleDiffLoading')}</div>
      ) : refreshing ? (
        <div className="wt-diff-empty">{t('sessions.consoleDiffRefreshing')}</div>
      ) : (
        <div className="wt-diff-empty">{t('sessions.consoleDiffNone')}</div>
      )}
    </>
  );
}

type PatchLine = { type: 'add' | 'del' | 'ctx'; text: string; oldNo?: number; newNo?: number };
type PatchRow = PatchLine | { type: 'hunk'; text: string };

/** Parse a git unified diff for ONE file into render rows, carrying real file line numbers
 *  from each `@@ -old +new @@` header. File-header noise (diff --git/index/+++/---/mode) is
 *  dropped; only hunks and their lines remain. */
function parseUnifiedDiff(patch: string): PatchRow[] {
  const rows: PatchRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  for (const line of patch.split('\n')) {
    if (line === '') continue; // trailing-newline artifact; real blank ctx lines are " "
    if (line.startsWith('@@')) {
      const m = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[2]);
      }
      rows.push({ type: 'hunk', text: line });
      continue;
    }
    if (
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file') ||
      line.startsWith('deleted file') ||
      line.startsWith('old mode') ||
      line.startsWith('new mode') ||
      line.startsWith('similarity ') ||
      line.startsWith('rename ') ||
      line.startsWith('\\') // "\ No newline at end of file"
    ) {
      continue;
    }
    if (line.startsWith('+')) {
      rows.push({ type: 'add', text: line.slice(1), newNo: newNo++ });
    } else if (line.startsWith('-')) {
      rows.push({ type: 'del', text: line.slice(1), oldNo: oldNo++ });
    } else {
      rows.push({
        type: 'ctx',
        text: line.startsWith(' ') ? line.slice(1) : line,
        oldNo: oldNo++,
        newNo: newNo++,
      });
    }
  }
  return rows;
}

/** Render a parsed unified diff, reusing the transcript's .diff-* row styling (two line-number
 *  gutters + sign + text); hunk headers render like the collapsed-context "gap" rows. */
// File extension → highlight.js language (only those in the common build; unknown → no
// highlighting). Reuses the same hljs + global `.hljs-*` theme as the transcript code blocks,
// so it adds no real bundle weight.
const EXT_LANG: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', swift: 'swift',
  rb: 'ruby', php: 'php', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp',
  json: 'json', css: 'css', scss: 'scss', less: 'less', html: 'xml', xml: 'xml',
  yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', md: 'markdown',
  sh: 'bash', bash: 'bash', zsh: 'bash', sql: 'sql',
};
function langFor(path: string): string | null {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  const lang = EXT_LANG[ext];
  return lang && hljs.getLanguage(lang) ? lang : null;
}
/** Syntax-highlight one diff line to hljs token HTML (already escaped → safe to inject). Done per
 *  line, so a rare multi-line construct (an unterminated string) won't carry state across lines —
 *  an acceptable trade for a review preview. Returns null on failure → caller renders plain text. */
function hlLine(text: string, lang: string): string | null {
  if (!text) return '';
  try {
    return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}

function DiffView({ patch, lang }: { patch: string; lang: string | null }) {
  const { t } = useLocale();
  const rows = useMemo(() => parseUnifiedDiff(patch), [patch]);
  // Token HTML per row (null for hunk rows; the whole array null when the language is unknown →
  // plain text). Memoized so highlighting runs once per file, not on every scroll/re-render.
  const html = useMemo(
    () => (lang ? rows.map((r) => (r.type === 'hunk' ? null : hlLine(r.text, lang))) : null),
    [rows, lang],
  );
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [patch]); // a freshly opened file starts capped again
  const capped = !expanded && rows.length > DIFF_ROW_CAP;
  const shown = capped ? rows.slice(0, DIFF_ROW_CAP) : rows;
  return (
    <div className="chat-diff wt-diff-view">
      {shown.map((r, k) =>
        r.type === 'hunk' ? (
          <div key={k} className="diff-line diff-gap">
            <span className="diff-gutter" />
            <span className="diff-text">{r.text}</span>
          </div>
        ) : (
          <div key={k} className={`diff-line diff-${r.type}`}>
            <span className="diff-ln">{r.oldNo ?? ''}</span>
            <span className="diff-ln">{r.newNo ?? ''}</span>
            <span className="diff-sign">
              {r.type === 'add' ? '+' : r.type === 'del' ? '-' : ' '}
            </span>
            {html?.[k] != null ? (
              <span className="diff-text" dangerouslySetInnerHTML={{ __html: html[k]! }} />
            ) : (
              <span className="diff-text">{r.text}</span>
            )}
          </div>
        ),
      )}
      {capped && (
        <button type="button" className="wt-diff-more" onClick={() => setExpanded(true)}>
          {t('sessions.approvalToolShowMore', { count: String(rows.length - DIFF_ROW_CAP) })}
        </button>
      )}
    </div>
  );
}

type SplitCell = { text: string; no?: number; kind: 'ctx' | 'add' | 'del' } | null;
type SplitRow = { type: 'pair'; left: SplitCell; right: SplitCell } | { type: 'hunk'; text: string };

/** Re-fold a parsed unified diff into side-by-side rows: context lines mirror on both sides, and
 *  a run of deletions/additions within a change block zips row-by-row (deletion left, addition
 *  right) so a modified line shows old-vs-new aligned; the longer side's leftovers stand alone. */
function toSplitRows(rows: PatchRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  let dels: PatchLine[] = [];
  let adds: PatchLine[] = [];
  const flush = () => {
    const n = Math.max(dels.length, adds.length);
    for (let i = 0; i < n; i++) {
      const d = dels[i];
      const a = adds[i];
      out.push({
        type: 'pair',
        left: d ? { text: d.text, no: d.oldNo, kind: 'del' } : null,
        right: a ? { text: a.text, no: a.newNo, kind: 'add' } : null,
      });
    }
    dels = [];
    adds = [];
  };
  for (const r of rows) {
    if (r.type === 'hunk') {
      flush();
      out.push({ type: 'hunk', text: r.text });
    } else if (r.type === 'del') {
      dels.push(r);
    } else if (r.type === 'add') {
      adds.push(r);
    } else {
      flush();
      out.push({
        type: 'pair',
        left: { text: r.text, no: r.oldNo, kind: 'ctx' },
        right: { text: r.text, no: r.newNo, kind: 'ctx' },
      });
    }
  }
  flush();
  return out;
}

function SplitSide({ cell, html }: { cell: SplitCell; html?: string | null }) {
  if (!cell) {
    return (
      <div className="diff-split-cell diff-split-empty">
        <span className="diff-ln" />
        <span className="diff-text" />
      </div>
    );
  }
  return (
    <div className={`diff-split-cell diff-${cell.kind}`}>
      <span className="diff-ln">{cell.no ?? ''}</span>
      <span className="diff-sign">{cell.kind === 'add' ? '+' : cell.kind === 'del' ? '-' : ' '}</span>
      {html != null ? (
        <span className="diff-text" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <span className="diff-text">{cell.text}</span>
      )}
    </div>
  );
}

/** Side-by-side counterpart to DiffView: old on the left, new on the right. Shares the row cap. */
function SplitDiffView({ patch, lang }: { patch: string; lang: string | null }) {
  const { t } = useLocale();
  const rows = useMemo(() => toSplitRows(parseUnifiedDiff(patch)), [patch]);
  const html = useMemo(
    () =>
      lang
        ? rows.map((r) =>
            r.type === 'pair'
              ? { left: r.left ? hlLine(r.left.text, lang) : null, right: r.right ? hlLine(r.right.text, lang) : null }
              : null,
          )
        : null,
    [rows, lang],
  );
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [patch]);
  const capped = !expanded && rows.length > DIFF_ROW_CAP;
  const shown = capped ? rows.slice(0, DIFF_ROW_CAP) : rows;
  return (
    <div className="chat-diff wt-diff-view wt-diff-split">
      {shown.map((r, k) =>
        r.type === 'hunk' ? (
          <div key={k} className="diff-line diff-gap diff-split-hunk">
            <span className="diff-text">{r.text}</span>
          </div>
        ) : (
          <div key={k} className="diff-split-row">
            <SplitSide cell={r.left} html={html?.[k]?.left} />
            <SplitSide cell={r.right} html={html?.[k]?.right} />
          </div>
        ),
      )}
      {capped && (
        <button type="button" className="wt-diff-more" onClick={() => setExpanded(true)}>
          {t('sessions.consoleDiffMoreRows', { count: String(rows.length - DIFF_ROW_CAP) })}
        </button>
      )}
    </div>
  );
}
