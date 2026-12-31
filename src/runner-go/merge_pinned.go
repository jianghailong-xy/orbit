package main

import (
	"fmt"
	"strings"
)

// The capability that says this runner merges a given commit of a session's branch rather than its tip
// (docs/design/parallel-landing-queue.md §3.12.3): a merge that waited its turn goes in with the commit it had when it
// was queued. The control plane sends pinnedSourceSha only to a runner that declared it; its apiserver twin is
// MERGE_PINNED_COMMIT_CAPABILITY in @orbit/shared.
const mergePinnedCommitCapabilityV1 = "merge-pinned-commit/v1"

// pinnedMergeSource resolves the commit a merge was queued with to the full name of a commit of branch, whose tip is
// tip. A commit that is not on the branch any more (it was rebased or reset since) is refused, with the sentence the
// requester reads: merging it would put in work the branch no longer has.
func pinnedMergeSource(repoRoot, branch, tip, pinned string) (sha, refusal string) {
	pinned = strings.TrimSpace(pinned)
	sha, err := git(repoRoot, "rev-parse", "--verify", "--quiet", pinned+"^{commit}")
	if err != nil || !targetContainsSource(repoRoot, sha, tip) {
		return "", fmt.Sprintf("commit %s, which this merge was queued with, is not on %s, so nothing was merged. Queue the merge again to merge the branch as it is now.",
			shortSha(pinned), branch)
	}
	return sha, ""
}
