import type { MergeCommand } from '@orbit/shared';

/**
 * A session merge that goes in with the commit it had when it was queued (`session.merge_pinned_sha`,
 * docs/design/parallel-landing-queue.md §3.12.3), and what the server does about a runner that can only merge the tip.
 */

/**
 * How the pinned commit travels. A runner that declared `merge-pinned-commit/v1` merges it and leaves later commits on
 * the branch. Any other is held to it with `requiredSourceSha`, which every runner compares with the branch's tip: the
 * branch as it was queued merges as always, and one that has moved is refused with nothing merged.
 */
export function pinnedMergeCommand(
  pinnedSha: string, runnerMergesPinned: boolean,
): Pick<MergeCommand, 'pinnedSourceSha' | 'requiredSourceSha'> {
  return runnerMergesPinned ? { pinnedSourceSha: pinnedSha } : { requiredSourceSha: pinnedSha };
}

export const PINNED_MERGE_BRANCH_MOVED =
  'New commits were added to this branch after the merge was queued, and the runner on this machine can only merge the '
  + 'newest one, so nothing was merged. Queue the merge again to merge the branch as it is now.';

/**
 * What the requester reads about a merge that did not happen. The refusal of a runner held to the pinned commit speaks
 * of a verified checkpoint, which this merge may not have; it found another tip, so the answer is to queue it again. A
 * runner that merges pinned commits reports the pinned one as its source, and its refusals are its own words.
 */
export function mergeFailureMessage(
  pinnedSha: string | null | undefined, dto: { status: string; message?: string; sourceSha?: string },
): string | null {
  const message = dto.message ?? null;
  const branchMoved = !!pinnedSha && dto.status === 'error' && !!message?.startsWith('BRANCH_TIP_MISMATCH')
    && !!dto.sourceSha && dto.sourceSha.toLowerCase() !== pinnedSha.toLowerCase();
  return branchMoved ? PINNED_MERGE_BRANCH_MOVED : message;
}

/**
 * Whether a landed pinned merge left commits on the branch, by the last tip the runner reported. Such a branch is not
 * merged and still forks from where it did: recorded otherwise, the session's next merge would be answered with the
 * receipt of this one (mergeDispatchGate) and the later commits would never go in.
 */
export function pinnedMergeLeftCommits(
  session: { mergePinnedSha: string | null; branchSha: string | null }, landedSourceSha: string | null | undefined,
): boolean {
  return !!session.mergePinnedSha && !!session.branchSha && !!landedSourceSha
    && session.branchSha.toLowerCase() !== landedSourceSha.toLowerCase();
}
