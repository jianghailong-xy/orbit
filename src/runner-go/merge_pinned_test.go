package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A merge that waited its turn goes in with the commit it was queued with (docs/design/parallel-landing-queue.md
// §3.12.3). These hold the three halves of it: what is merged, what is refused, and that a merge naming no commit is
// the one it always was.

// pinnedSession is a session with a live checkout: `queued` is the commit its merge was queued with, and two more
// commits and an uncommitted edit came after. main moved on origin meanwhile, so the merge replays.
type pinnedSession struct {
	repo, bare, path string
	job              *ClaimedSession
	queued, tip      string
}

func newPinnedSession(t *testing.T) pinnedSession {
	t.Helper()
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	bare := addOriginBare(t, repo)
	job := &ClaimedSession{SessionID: "s-pinned", Branch: "orbit/pinned"}
	path := setupWorktree(job, repo)
	if job.WT == nil {
		t.Fatalf("no worktree was set up at %s", path)
	}
	commitFile(t, path, "queued.txt", "queued\n", "the commit the merge was queued with")
	queued := mustGit(t, path, "rev-parse", "HEAD")
	commitFile(t, path, "later.txt", "later\n", "a later commit")
	commitFile(t, path, "queued.txt", "queued, then edited\n", "a later edit of the same file")
	writeUnder(t, path, "uncommitted.txt", "in progress\n")
	advanceOriginMain(t, repo, "elsewhere.txt", "elsewhere\n")
	return pinnedSession{repo: repo, bare: bare, path: path, job: job, queued: queued, tip: mustGit(t, path, "rev-parse", "HEAD")}
}

func (p pinnedSession) command() MergeCommand {
	return MergeCommand{WorkDir: p.repo, Branch: p.job.Branch, SessionID: p.job.SessionID, BaseSha: p.job.WT.baseSha()}
}

func (p pinnedSession) onOriginMain(t *testing.T, file string) (string, bool) {
	t.Helper()
	content, err := git(p.bare, "show", "main:"+file)
	return content, err == nil
}

func TestMergeToMainMergesThePinnedCommitAndLeavesLaterOnes(t *testing.T) {
	p := newPinnedSession(t)
	req := p.command()
	req.PinnedSourceSha = p.queued
	out := mergeToMain(req)
	if out.Status != "merged" || out.AlreadyMerged {
		t.Fatalf("merge = %+v, want merged", out)
	}
	if out.SourceSha != p.queued {
		t.Errorf("SourceSha = %s, want the pinned commit %s", out.SourceSha, p.queued)
	}
	if out.TargetBranch != "main" || out.MergedSha != mustGit(t, p.bare, "rev-parse", "main") {
		t.Errorf("target %q at %s, want origin's main", out.TargetBranch, out.MergedSha)
	}
	if got, _ := p.onOriginMain(t, "queued.txt"); got != "queued" {
		t.Errorf("main has queued.txt = %q, want it as the pinned commit left it", got)
	}
	if _, there := p.onOriginMain(t, "later.txt"); there {
		t.Error("a commit made after the pinned one was merged")
	}

	// The branch, its checkout and what is uncommitted there are as the session left them.
	if got := mustGit(t, p.repo, "rev-parse", "refs/heads/"+p.job.Branch); got != p.tip {
		t.Errorf("the branch moved to %s, want it still at %s", got, p.tip)
	}
	if got := currentBranch(p.job.WT); got != p.job.Branch {
		t.Errorf("the checkout is on %q, want %q", got, p.job.Branch)
	}
	if got := mustGit(t, p.path, "status", "--porcelain"); got != "?? uncommitted.txt" {
		t.Errorf("the checkout's status is %q, want only its own uncommitted file", got)
	}
	if branchMergedInto(p.job.WT) {
		t.Error("the branch reads as merged while two of its commits are not")
	}

	// And the session goes on: it commits again, and its next merge brings the rest without repeating the first.
	if err := os.Remove(filepath.Join(p.path, "uncommitted.txt")); err != nil {
		t.Fatal(err)
	}
	commitFile(t, p.path, "next.txt", "next\n", "work after the merge")
	next := mergeToMain(p.command())
	if next.Status != "merged" {
		t.Fatalf("the next merge = %+v, want merged", next)
	}
	if n := mustGit(t, p.bare, "rev-list", "--count", out.MergedSha+"..main"); n != "3" {
		t.Errorf("the next merge added %s commits, want the 3 that were left", n)
	}
	if got, _ := p.onOriginMain(t, "queued.txt"); got != "queued, then edited" {
		t.Errorf("main has queued.txt = %q after the next merge", got)
	}
}

func TestMergeToMainRefusesAPinnedCommitThatIsNotOnTheBranch(t *testing.T) {
	refused := func(t *testing.T, p pinnedSession, pinned string) {
		t.Helper()
		mainBefore, originBefore := mergeReflog(t, p.repo, "main"), mustGit(t, p.bare, "rev-parse", "main")
		req := p.command()
		req.PinnedSourceSha = pinned
		out := mergeToMain(req)
		if out.Status != "error" || !strings.Contains(out.Message, "is not on "+p.job.Branch) ||
			!strings.Contains(out.Message, "Queue the merge again") {
			t.Fatalf("merge = %q (%s), want it refused as not on the branch", out.Status, out.Message)
		}
		if got := mustGit(t, p.bare, "rev-parse", "main"); got != originBefore {
			t.Errorf("a refused merge moved origin's main to %s", got)
		}
		if got := mergeReflog(t, p.repo, "main"); got != mainBefore {
			t.Errorf("a refused merge wrote to main:\n%s", got)
		}
	}

	t.Run("a commit the branch was rewritten without", func(t *testing.T) {
		p := newPinnedSession(t)
		mustGit(t, p.path, "reset", "-q", "--hard", p.queued+"^")
		commitFile(t, p.path, "rewritten.txt", "rewritten\n", "the branch, rewritten")
		refused(t, p, p.queued)
	})
	t.Run("another branch's commit", func(t *testing.T) {
		p := newPinnedSession(t)
		mustGit(t, p.repo, "checkout", "-q", "-b", "orbit/other")
		commitFile(t, p.repo, "other.txt", "other\n", "another session's work")
		other := mustGit(t, p.repo, "rev-parse", "HEAD")
		mustGit(t, p.repo, "checkout", "-q", "main")
		refused(t, p, other)
	})
	t.Run("a commit this repository does not have", func(t *testing.T) {
		refused(t, newPinnedSession(t), strings.Repeat("ab", 20))
	})
}

// No commit pinned: the tip is merged, later commits and all.
func TestMergeToMainWithoutAPinMergesTheTip(t *testing.T) {
	p := newPinnedSession(t)
	out := mergeToMain(p.command())
	if out.Status != "merged" || out.SourceSha != p.tip {
		t.Fatalf("merge = %+v, want the tip %s merged", out, p.tip)
	}
	if _, there := p.onOriginMain(t, "later.txt"); !there {
		t.Error("the branch's last commits were left out of a merge that named no commit")
	}
}

// A verified checkpoint is still held to the commit being merged: the pinned one, when there is a pin.
func TestMergeToMainHoldsThePinnedCommitToTheCheckpoint(t *testing.T) {
	p := newPinnedSession(t)
	req := p.command()
	req.PinnedSourceSha, req.RequiredSourceSha = p.queued, p.tip
	if out := mergeToMain(req); out.Status != "error" || !strings.Contains(out.Message, "BRANCH_TIP_MISMATCH") {
		t.Fatalf("merge = %q (%s), want the unverified pinned commit refused", out.Status, out.Message)
	}
	req.RequiredSourceSha = p.queued
	if out := mergeToMain(req); out.Status != "merged" || out.SourceSha != p.queued {
		t.Fatalf("merge = %+v, want the verified pinned commit merged", out)
	}
}

// The branch an empty target resolves to is named in every worktree report, and is the one the merge then moves.
func TestWorktreeReportsNameTheDefaultMergeTarget(t *testing.T) {
	setup := func(t *testing.T, rename string) (string, *ClaimedSession) {
		t.Helper()
		t.Setenv("ORBIT_HOME", t.TempDir())
		repo := initRepo(t)
		if rename != "main" {
			mustGit(t, repo, "branch", "-m", "main", rename)
		}
		job := &ClaimedSession{SessionID: "s-default", Branch: "orbit/default"}
		commitFile(t, setupWorktree(job, repo), "work.txt", "work\n", "work")
		return repo, job
	}
	reported := func(t *testing.T, job *ClaimedSession) string {
		t.Helper()
		samples := collectHeartbeatSessionStates(context.Background(), []heartbeatTelemetryTarget{{
			sessionID: job.SessionID, isolationStatus: isoWorktree, worktree: job.WT.heartbeatCopy(), permitGeneration: 1,
		}})
		if len(samples) != 1 {
			t.Fatalf("the heartbeat reported %d sessions, want 1", len(samples))
		}
		var final RunFinalizeRequest
		finalizeWorktreeReport(&final, job.SessionID, job.WT, stSucceeded)
		if final.DefaultMergeTarget != samples[0].state.DefaultMergeTarget {
			t.Errorf("finalize reports %q and the heartbeat %q", final.DefaultMergeTarget, samples[0].state.DefaultMergeTarget)
		}
		wire, err := json.Marshal(samples[0].state)
		if err != nil {
			t.Fatal(err)
		}
		var got struct{ DefaultMergeTarget string }
		if err := json.Unmarshal(wire, &got); err != nil {
			t.Fatal(err)
		}
		return got.DefaultMergeTarget
	}

	for _, name := range []string{"main", "master"} {
		t.Run(name, func(t *testing.T) {
			repo, job := setup(t, name)
			if got := reported(t, job); got != name {
				t.Fatalf("reported %q, want %q", got, name)
			}
			out := mergeToMain(MergeCommand{WorkDir: repo, Branch: job.Branch, SessionID: job.SessionID})
			if out.Status != "merged" || out.TargetBranch != name {
				t.Fatalf("a merge with no target = %+v, want it to go into %s as reported", out, name)
			}
		})
	}
	t.Run("neither", func(t *testing.T) {
		_, job := setup(t, "trunk")
		if got := reported(t, job); got != "" {
			t.Fatalf("reported %q for a repository with neither main nor master", got)
		}
	})
}

func TestRunnerDeclaresThePinnedCommitCapability(t *testing.T) {
	t.Parallel()
	for _, declared := range strings.Split(runnerCapabilitiesV1, ",") {
		if declared == "merge-pinned-commit/v1" {
			return
		}
	}
	t.Errorf("merge-pinned-commit/v1 is not declared: %s", runnerCapabilitiesV1)
}

// The end of a turn names it too: a turn shorter than a heartbeat has no other report.
func TestTurnCompleteNamesTheDefaultMergeTarget(t *testing.T) {
	pool := newSessionPoolWithClock(1, newFakePoolClock())
	s := superviseClaudeSessionInWorktree(t, pool, selfDrivenScript(ownToolCallEnds...)...)
	s.awaitParked("turn-1")
	if got := s.settledTurn("turn-1").DefaultMergeTarget; got != "main" {
		t.Fatalf("the turn's end reported %q, want main", got)
	}
}
