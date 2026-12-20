package main

import (
	"path/filepath"
	"testing"
)

// candidateDetachedCheckout builds a retired read-only CANDIDATE_COMMIT worktree:
// detached at a pin that lived only on a candidate holding ref, with that pin
// recorded in refs/orbit-base/<session>. The holding ref is then deleted, as
// candidate settlement does, so HEAD is no longer reachable from a named ref.
func candidateDetachedCheckout(t *testing.T, session string) (*gcFixture, string, string) {
	t.Helper()
	f := newGCFixture(t)
	holding := "refs/remotes/origin/orbit/candidate/" + session
	mustGit(t, f.repo, "checkout", "-q", "-b", "tmp-candidate-"+session)
	commitFile(t, f.repo, "candidate.txt", "candidate work\n", "candidate commit")
	pin := mustGit(t, f.repo, "rev-parse", "HEAD")
	mustGit(t, f.repo, "checkout", "-q", "main")
	mustGit(t, f.repo, "branch", "-D", "tmp-candidate-"+session)
	mustGit(t, f.repo, "update-ref", holding, pin)

	path := filepath.Join(worktreesDir(), session)
	mustGit(t, f.repo, "worktree", "add", "-q", "--detach", path, pin)
	mustGit(t, f.repo, "update-ref", baseRefName(session), pin)
	mustGit(t, f.repo, "update-ref", "-d", holding)

	if named, err := detachedHeadHasNamedRef(path, pin); err != nil {
		t.Fatalf("checking named refs: %v", err)
	} else if named {
		t.Fatal("the candidate pin is still reachable from a named ref; the test would not exercise the retired-ref path")
	}
	if status := mustGit(t, path, "status", "--porcelain"); status != "" {
		t.Fatalf("candidate checkout must start clean, got %q", status)
	}
	return f, path, pin
}

func TestRetiredCandidateCommitCheckoutIsReclaimedAfterHoldingRefDeleted(t *testing.T) {
	session := "sess-cand-retired"
	f, path, pin := candidateDetachedCheckout(t, session)
	wt := &Worktree{Path: path, RepoDir: f.repo, Session: session}

	if !checkoutHeadIsCaptured(wt) {
		t.Fatal("a clean detached CANDIDATE_COMMIT checkout whose HEAD equals refs/orbit-base/<session> must count as captured")
	}

	gcWorktrees(f.transport, poolSupervising(), diskUnderTheFloor())

	requireCheckoutReclaimed(t, path, "retired CANDIDATE_COMMIT checkout after its holding ref was deleted")
	if _, err := git(f.repo, "cat-file", "-e", pin+"^{commit}"); err != nil {
		t.Fatalf("the candidate commit itself must remain in the object store: %v", err)
	}
}

func TestDetachedCheckoutAheadOfSessionBaseIsKept(t *testing.T) {
	session := "sess-cand-ahead"
	f, path, pin := candidateDetachedCheckout(t, session)
	commitFile(t, path, "extra.txt", "new work on detached HEAD\n", "commit past the pin")
	head := mustGit(t, path, "rev-parse", "HEAD")
	if head == pin {
		t.Fatal("the extra commit did not move HEAD")
	}
	if named, err := detachedHeadHasNamedRef(path, head); err != nil {
		t.Fatalf("checking named refs: %v", err)
	} else if named {
		t.Fatal("the extra commit must not be on a named ref")
	}

	wt := &Worktree{Path: path, RepoDir: f.repo, Session: session}
	if checkoutHeadIsCaptured(wt) {
		t.Fatal("a detached checkout with a commit past refs/orbit-base/<session> and no named ref must stay protected")
	}

	gcWorktrees(f.transport, poolSupervising(), diskUnderTheFloor())

	requireCheckoutOnDisk(t, path, "detached checkout with a commit past the session base")
	if got := mustGit(t, path, "rev-parse", "HEAD"); got != head {
		t.Fatalf("kept checkout HEAD = %s, want %s", got, head)
	}
}
