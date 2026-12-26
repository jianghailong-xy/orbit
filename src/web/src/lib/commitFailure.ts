import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * How the worktree bar speaks about a commit that failed — SessionOutputs' failure panel, the
 * "Commit failed" card, and what "Resolve in session" hands the session. The runner sends two
 * things: git's own words (`commitError`) and, when it can, its own plain sentence about why and
 * what to do (`commitResultMessage` on an error). A lock problem is named as one: git's refusal
 * names index.lock whatever language it speaks, which is how the runner itself tells.
 */
export interface CommitFailureCopy {
  headline: string;
  why: string;
  /** git's words, for "Show git output"; null when they would only repeat `why`. */
  gitOutput: string | null;
}

export function commitFailureCopy(
  commitError?: string | null,
  summary?: string | null,
  t: TranslateFn = englishT,
): CommitFailureCopy {
  const raw = commitError?.trim() ?? '';
  const lockBusy = raw.includes('index.lock');
  const firstLine = raw.split('\n').find((line) => line.trim())?.trim() ?? '';
  // The lock sentence is for a failure reported by a runner too old to explain it.
  const why = summary?.trim() || (lockBusy ? t('projects.worktreeCommitLockBusy') : firstLine) || t('projects.worktreeCommitFailedTryAgain');
  return {
    headline: t(lockBusy ? 'projects.worktreeCommitGitBusy' : 'sessions.consoleCommitFailed'),
    why,
    gitOutput: raw && raw !== why ? raw : null,
  };
}

/** What "Resolve in session" asks the session's agent to do about a failed commit. The agent reads it, so it stays
 *  English: pass the English `why`. */
export function resolveCommitPrompt(branch: string, why: string): string {
  return (
    'The Commit button on the worktree bar could not commit this session\'s work. It said: "' +
    why +
    '"\n\n' +
    "You're in this session's isolated git worktree, checked out on " +
    branch +
    '. Find out what stopped the commit and clear it: let a git command that is still running' +
    ' here finish; an index.lock that no process has open was left behind by a git that died and' +
    ' is safe to remove. Then commit the work on this branch with a message that describes it.' +
    ' Do not push.'
  );
}
