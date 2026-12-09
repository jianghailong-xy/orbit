package main

import (
	"testing"
)

// The unattended writes the control plane pauses on GIT_IDENTITY_MISSING, end to end on the runner: each is refused
// naming the repository, the owner's answer arrives as the main-checkout set_identity action for that repository (what
// POST /owner-requests/:id/git-identity sends), and the same write asked for again — a session's Commit, a Merge, the
// next generation of a landing — then succeeds and commits under exactly the answered identity, written to the
// repository's .git/config and nowhere else.
func TestUnattendedWritesResumeAfterSetIdentity(t *testing.T) {
	const name, email = "Ada Lovelace", "ada@example.invalid"
	const identity = name + " <" + email + ">"

	// answer is the owner's answer as the runner receives it: set_identity on the root the refusal named.
	answer := func(t *testing.T, root, owned string) {
		t.Helper()
		res, err := runMainCheckoutAction(MainCheckoutActionCommand{MainCheckoutActionRequest: MainCheckoutActionRequest{
			Kind: mainCheckoutSetIdentity, Root: root, Name: name, Email: email, RequestID: "git-identity:" + t.Name(),
		}}, mainCheckoutDeps{owns: ownsOnly(owned)})
		if err != nil || res.Status != mainCheckoutDone {
			t.Fatalf("set_identity on %s: %+v %v", root, res, err)
		}
	}

	t.Run("session commit", func(t *testing.T) {
		globalPath := isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
		repo, wt := sessionWorld(t)
		dropRepoIdentity(t, repo)
		out := commitWorktree(CommitCommand{SessionID: wt.Session, Branch: wt.Branch})
		if out.Status != "error" || out.Code != gitIdentityMissingCode || out.Root != resolvedPath(t, repo) {
			t.Fatalf("commit before the answer: %+v", out)
		}
		answer(t, out.Root, resolvedPath(t, repo))
		if out := commitWorktree(CommitCommand{SessionID: wt.Session, Branch: wt.Branch}); out.Status != "committed" {
			t.Fatalf("commit after the answer: %+v", out)
		}
		if got := mustGit(t, wt.Path, "show", "-s", "--format=%an <%ae>|%cn <%ce>", "HEAD"); got != identity+"|"+identity {
			t.Fatalf("commit identity %q", got)
		}
		if readFileString(t, globalPath) != noIdentityGlobalConfig {
			t.Fatal("the global config changed")
		}
	})

	// The commit at a run's end: the work stays in the checkout, and the paused write is the session's Commit.
	t.Run("finalize then commit", func(t *testing.T) {
		isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
		repo, wt := sessionWorld(t)
		dropRepoIdentity(t, repo)
		var req RunFinalizeRequest
		finalizeWorktreeReport(&req, wt.Session, wt, stSucceeded)
		if req.CaptureErrorCode != gitIdentityMissingCode || req.CaptureErrorRoot != resolvedPath(t, repo) || !req.WorktreeDirty {
			t.Fatalf("finalize before the answer: %+v", req)
		}
		answer(t, req.CaptureErrorRoot, resolvedPath(t, repo))
		if out := commitWorktree(CommitCommand{SessionID: wt.Session, Branch: wt.Branch}); out.Status != "committed" {
			t.Fatalf("commit after the answer: %+v", out)
		}
		if got := mustGit(t, wt.Path, "show", "-s", "--format=%an <%ae>", "HEAD"); got != identity {
			t.Fatalf("commit identity %q", got)
		}
	})

	// A merge replays the session's commits onto main, keeping their author: the replay is committed by the answer.
	t.Run("merge", func(t *testing.T) {
		isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
		repo, base, _ := branchWorld(t)
		dropRepoIdentity(t, repo)
		cmd := MergeCommand{WorkDir: repo, SessionID: "identity", Branch: "orbit/identity", BaseSha: base}
		out := mergeToMain(cmd)
		if out.Status != "error" || out.Code != gitIdentityMissingCode || out.Root != resolvedPath(t, repo) {
			t.Fatalf("merge before the answer: %+v", out)
		}
		answer(t, out.Root, resolvedPath(t, repo))
		if out := mergeToMain(cmd); out.Status != "merged" {
			t.Fatalf("merge after the answer: %+v", out)
		}
		if got := mustGit(t, repo, "show", "-s", "--format=%cn <%ce>", "main"); got != identity {
			t.Fatalf("merge committer %q", got)
		}
		if got := mustGit(t, repo, "show", "-s", "--format=%s", "main"); got != "session work" {
			t.Fatalf("main's tip is %q, not the session's replayed commit", got)
		}
	})

	// A landing job: refused before anything is staged or pushed, then the next generation lands, replayed by the answer.
	t.Run("landing", func(t *testing.T) {
		isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
		r := newIntegrationRepo(t)
		r.checkoutNew("task/a", "main")
		r.write("a.txt", "from a\n")
		r.commit("task a")
		r.push("task/a")
		r.checkout("main")
		r.write("m.txt", "main moved on\n")
		r.commit("main moved")
		mustRun(t, r.work, "git", "push", "--quiet", "origin", "main")
		dropRepoIdentity(t, r.work)

		res := runIntegrationJob(r.command("task/a", "project/line"), silent)
		root, _ := res.ErrorDetail["root"].(string)
		if res.State != "ERROR" || res.ErrorCode != gitIdentityMissingCode || root != resolvedPath(t, r.work) {
			t.Fatalf("landing before the answer: %+v", res)
		}
		if r.originRev("refs/heads/project/line") != "" {
			t.Fatal("the refused landing pushed the target")
		}
		answer(t, root, resolvedPath(t, r.work))
		cmd := r.command("task/a", "project/line")
		cmd.JobID += "-2"
		res = runIntegrationJob(cmd, silent)
		if res.State != "LANDED" {
			t.Fatalf("landing after the answer: %s %s %v", res.State, res.ErrorCode, res.ErrorDetail)
		}
		landed := r.originRev("refs/heads/project/line")
		if landed == "" || landed != res.LandedSha {
			t.Fatalf("origin holds %q, the result claims %q", landed, res.LandedSha)
		}
		if got := mustGit(t, r.origin, "show", "-s", "--format=%an|%cn <%ce>", landed); got != "orbit|"+identity {
			t.Fatalf("landed commit %q: want the task's author kept and the answer as committer", got)
		}
	})
}
