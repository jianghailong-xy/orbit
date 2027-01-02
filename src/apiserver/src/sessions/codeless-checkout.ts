import { createHash } from 'node:crypto';
import { CODELESS_CHECKOUT_V1 } from '@orbit/shared';
import { slugify } from './naming';

/**
 * Task runs created with no branch, from before every run on a workspace with worktrees on got one at create
 * (docs/task-fork-from-session-design.md §3, option B2). Nothing creates them any more; this lets the ones that
 * exist finish. The claim asks the runner for a detached checkout at the run's base (`git worktree add
 * --detach`); at finalize the runner removes that checkout when nothing changed, so no branch ever exists, or
 * creates `codelessBranch` there, commits and reports it with its changed files. The finalize door accepts a
 * branch first reported then for this kind of session only.
 */

/** The facts that make a session one of these runs, all of them on its own row. */
export interface BranchlessRunFacts {
  taskId: string | null;
  branch: string | null;
  sourceKind: string | null;
  startsTaskWork: boolean;
  isolationStatus: string | null;
}

/**
 * Whether this session is a task's run that is isolated with no branch. One that starts from a SOURCE is not: a
 * pinned run always has its branch, and a landing candidate's is read-only. Once it has run, `isolationStatus`
 * says whether it had a checkout of its own, so a run that worked in the workspace's folder stays there.
 */
function isBranchlessTaskRun(session: BranchlessRunFacts): boolean {
  return session.taskId != null && session.branch == null && session.sourceKind == null
    && (session.isolationStatus === 'worktree' || (session.isolationStatus == null && session.startsTaskWork));
}

/**
 * The branch such a run's work goes on if it has any: `orbit/<slug>-<6 hex>`, as `makeBranchName` names
 * every session branch, but derived from the session id rather than drawn at random, so every claim of the
 * same session names the same branch.
 */
export function codelessBranchName(title: string, sessionId: string): string {
  const slug = slugify(title);
  const suffix = createHash('sha256').update(sessionId).digest('hex').slice(0, 6);
  return slug ? `orbit/${slug}-${suffix}` : `orbit/session-${suffix}`;
}

/**
 * The claim's half (QueueService.buildSession): what such a run is handed. A runner that declares
 * `codeless-checkout/v1` gets the detached checkout and the branch to make if anything changes; an older one is
 * handed the branch up front, so it is still isolated (and the branch it then reports at finalize is accepted
 * below).
 */
export function codelessClaimFields(
  session: BranchlessRunFacts & { id: string; title: string },
  workspace: { enableWorktree: boolean } | null | undefined,
  runnerCapabilities: readonly string[] | null | undefined,
): { branch?: string; codelessCheckout?: true; codelessBranch?: string } {
  if (!workspace?.enableWorktree || !isBranchlessTaskRun(session)) return {};
  const name = codelessBranchName(session.title, session.id);
  return (runnerCapabilities ?? []).includes(CODELESS_CHECKOUT_V1)
    ? { codelessCheckout: true, codelessBranch: name }
    : { branch: name };
}

/**
 * The finalize door's half: the branch a finalize report may write. A session that has a branch keeps
 * taking what the runner reports, as it always has. One with none takes a reported branch only when it is one
 * of these runs, whose branch is made at finalize; any other report of a branch nobody created the session
 * with is ignored.
 */
export function acceptedFinalizeBranch(
  current: BranchlessRunFacts,
  reported: string | null | undefined,
): string | undefined {
  if (!reported) return undefined;
  return current.branch != null || isBranchlessTaskRun(current) ? reported : undefined;
}
