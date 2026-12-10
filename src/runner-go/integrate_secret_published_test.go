package main

import (
	"strings"
	"testing"
)

// publishedTaintRepo is the 2026-12-09 shape: a project line cut from main, then main moving on with a commit recorded
// as holding a secret's value (a fixture holding the owner's email), the grant itself gone. It returns the repo and
// main's tip before that commit.
func publishedTaintRepo(t *testing.T) (*integrationRepo, string) {
	t.Helper()
	t.Setenv("ORBIT_HOME", t.TempDir())
	r := newIntegrationRepo(t)
	base := r.rev("main")
	r.checkoutNew("project/line", "main")
	r.write("line.txt", "the line's own\n")
	r.commit("line")
	r.push("project/line")
	r.checkout("main")
	r.write("fixture.txt", "owner="+testSecretValue+"\n")
	r.commit("fixture holding the value")
	r.push("main")
	if err := recordSecretTaint(r.work, "refs/heads/main", newSecretRedactor([]string{testSecretValue}), base); err != nil {
		t.Fatalf("record: %v", err)
	}
	if !taintAppliesTo(r.work) {
		t.Fatal("fixture: nothing was recorded")
	}
	if runnerSecrets() != nil {
		t.Fatal("fixture: a grant is held")
	}
	return r, base
}

// (1) A landing onto a project line whose source carries main's recorded commit, published on origin's main and not on
// the line, is pushed: nothing in it is exposed anew.
func TestLandingCarryingTaintPublishedOnOriginMainIsPushed(t *testing.T) {
	r, _ := publishedTaintRepo(t)
	r.checkoutNew("task/synced", "main")
	r.write("task.txt", "the task's work\n")
	r.commit("task")
	r.push("task/synced")
	r.checkout("main")
	if gitIsAncestor(r.work, r.rev("main"), "refs/remotes/origin/project/line") {
		t.Fatal("fixture: the line already holds main")
	}

	result := runIntegrationJob(r.command("task/synced", "project/line"), silent)
	if result.State != "LANDED" {
		t.Fatalf("state = %s/%s %v, want LANDED", result.State, result.ErrorCode, result.ErrorDetail)
	}
	if got := r.originRev("refs/heads/project/line"); got != result.LandedSha || !gitIsAncestor(r.origin, r.originRev("refs/heads/main"), got) {
		t.Fatalf("origin's line is %s (result %s), want it to hold main", got, result.LandedSha)
	}
}

// (2) A recorded commit on no published ref is still refused, beside main's published one; its branch being on origin
// as a task branch publishes nothing.
func TestLandingCarryingUnpublishedTaintIsRefused(t *testing.T) {
	r, _ := publishedTaintRepo(t)
	r.checkoutNew("task/leak", "main")
	r.write("config.env", "KEY="+testSecretValue+"\n")
	r.commit("add key")
	r.write("more.txt", "more\n")
	r.commit("more")
	if err := recordSecretTaint(r.work, "refs/heads/task/leak", newSecretRedactor([]string{testSecretValue}), "--remotes=origin"); err != nil {
		t.Fatalf("record: %v", err)
	}
	r.push("task/leak")
	r.checkout("main")
	lineBefore := r.originRev("refs/heads/project/line")

	result := runIntegrationJob(r.command("task/leak", "project/line"), silent)
	if result.State != "ERROR" || result.ErrorCode != "PUSH_REJECTED" {
		t.Fatalf("result = %s/%s %v, want ERROR/PUSH_REJECTED", result.State, result.ErrorCode, result.ErrorDetail)
	}
	detail, _ := result.ErrorDetail["detail"].(string)
	if !strings.Contains(detail, "config.env") || strings.Contains(detail, "fixture.txt") || strings.Contains(detail, testSecretValue) {
		t.Fatalf("refusal names %q, want config.env only", detail)
	}
	if got := r.originRev("refs/heads/project/line"); got != lineBefore {
		t.Fatalf("the line moved: %s -> %s", lineBefore, got)
	}
}

// (3) A rebased copy of a recorded commit, a new commit id carrying the recorded blob that origin does not have, is
// still refused.
func TestLandingCarryingARebasedCopyOfUnpublishedTaintIsRefused(t *testing.T) {
	r, base := publishedTaintRepo(t)
	r.checkoutNew("orbit/leak", base)
	r.write("config.env", "KEY="+testSecretValue+"\n")
	leak := r.commit("add key")
	if err := recordSecretTaint(r.work, "refs/heads/orbit/leak", newSecretRedactor([]string{testSecretValue}), "--remotes=origin"); err != nil {
		t.Fatalf("record: %v", err)
	}
	r.checkoutNew("task/copy", "main")
	r.write("other.txt", "other\n")
	r.commit("other")
	mustRun(t, r.work, "git", "cherry-pick", leak)
	mustRun(t, r.work, "git", "branch", "-D", "orbit/leak")
	r.push("task/copy")
	r.checkout("main")
	if gitIsAncestor(r.work, leak, "refs/heads/task/copy") {
		t.Fatal("fixture: the copy holds the recorded commit itself")
	}
	lineBefore := r.originRev("refs/heads/project/line")

	result := runIntegrationJob(r.command("task/copy", "project/line"), silent)
	if result.State != "ERROR" || result.ErrorCode != "PUSH_REJECTED" {
		t.Fatalf("result = %s/%s %v, want ERROR/PUSH_REJECTED", result.State, result.ErrorCode, result.ErrorDetail)
	}
	if detail, _ := result.ErrorDetail["detail"].(string); !strings.Contains(detail, "config.env") || strings.Contains(detail, "fixture.txt") {
		t.Fatalf("refusal names %q, want config.env only", detail)
	}
	if got := r.originRev("refs/heads/project/line"); got != lineBefore {
		t.Fatalf("the line moved: %s -> %s", lineBefore, got)
	}
}

// A RUNNER_LOCAL upstream is a local branch, published nowhere: what it holds is not left out.
func TestSecretPushExcludesLeavesOutOnlyOriginsFetchedUpstream(t *testing.T) {
	if got := secretPushExcludes(true, "up", "target"); len(got) != 1 || got[0] != "target" {
		t.Fatalf("local = %v", got)
	}
	if got := secretPushExcludes(false, "", "target"); len(got) != 1 || got[0] != "target" {
		t.Fatalf("no upstream = %v", got)
	}
	if got := secretPushExcludes(false, "up", "target"); len(got) != 2 || got[0] != "target" || got[1] != "up" {
		t.Fatalf("remote = %v", got)
	}
}

// Job 3RluGUWVcatsGoHzAfYFXv shape (2026-12-09): a project line behind origin/main, a task branch cut from
// the project line, and tainted commits already published on origin/main.
func TestLandingProjectLineBehindMainWithPublishedTaintOnOriginMainIsPushed(t *testing.T) {
	t.Run("task based on project line behind main with tainted main commit", func(t *testing.T) {
		r, base := publishedTaintRepo(t)
		// Add a second commit on main whose commit header/message itself holds the secret value (like a merge
		// commit authored with the owner's email) and record main's tip against the earlier base.
		r.checkout("main")
		r.write("other.txt", "clean content\n")
		r.commit("Merge refs/heads/project/p (" + testSecretValue + ")")
		r.push("main")
		if err := recordSecretTaint(r.work, "refs/heads/main", newSecretRedactor([]string{testSecretValue}), base); err != nil {
			t.Fatalf("record: %v", err)
		}

		// Task branch cut from the project line (behind main), carrying only clean work.
		r.checkoutNew("task/android", "project/line")
		r.write("android.txt", "fix test\n")
		r.commit("fix android unit test")
		r.checkout("main")

		cmd := r.command("task/android", "project/line")
		cmd.SessionBaseSha = r.rev("project/line")
		result := runIntegrationJob(cmd, silent)
		if result.State != "LANDED" {
			t.Fatalf("state = %s/%s %v, want LANDED", result.State, result.ErrorCode, result.ErrorDetail)
		}
		if got := r.originRev("refs/heads/project/line"); got != result.LandedSha || !gitIsAncestor(r.origin, r.originRev("refs/heads/main"), got) {
			t.Fatalf("origin's line is %s (result %s), want it to hold main", got, result.LandedSha)
		}
	})

	t.Run("task branch recorded by turn-end scan after absorbing origin main", func(t *testing.T) {
		r, _ := publishedTaintRepo(t)
		lineBase := r.rev("project/line")
		// Main also gains a commit whose header/message holds the value.
		r.checkout("main")
		r.write("main-change.txt", "from main\n")
		r.commit("Merge project into main (" + testSecretValue + ")")
		r.push("main")

		// Task starts from project/line (behind main), absorbs origin/main, and adds a clean task commit.
		// At turn end while a grant is held, recordWorktreeTaint scans wt.baseSha()..HEAD (without --remotes=origin),
		// recording entry.Commit = taskTip (unpublished) while every tainted object is already on origin/main.
		r.checkoutNew("task/absorbed", "project/line")
		mustRun(t, r.work, "git", "merge", "--no-ff", "-m", "absorb main", "origin/main")
		r.write("task-work.txt", "clean work\n")
		taskTip := r.commit("clean task work")
		if err := recordSecretTaint(r.work, taskTip, newSecretRedactor([]string{testSecretValue}), lineBase); err != nil {
			t.Fatalf("record: %v", err)
		}
		r.checkout("main")

		cmd := r.command("task/absorbed", "project/line")
		cmd.SessionBaseSha = lineBase
		result := runIntegrationJob(cmd, silent)
		if result.State != "LANDED" {
			t.Fatalf("state = %s/%s %v, want LANDED", result.State, result.ErrorCode, result.ErrorDetail)
		}
		if got := r.originRev("refs/heads/project/line"); got != result.LandedSha || !gitIsAncestor(r.origin, r.originRev("refs/heads/main"), got) {
			t.Fatalf("origin's line is %s (result %s), want it to hold main", got, result.LandedSha)
		}
	})

	t.Run("stageTaskHoldingRef without UpstreamRef excludes origin default branch", func(t *testing.T) {
		r, _ := publishedTaintRepo(t)
		lineBase := r.rev("project/line")
		r.checkoutNew("task/staged", "main")
		r.write("staged.txt", "clean staged work\n")
		stagedTip := r.commit("staged work")
		r.checkout("main")

		cmd := r.command("task/staged", "orbit/task/t-published")
		cmd.Kind = "STAGE_TASK"
		cmd.UpstreamRef = ""
		cmd.SourceSha = stagedTip
		cmd.SessionBaseSha = lineBase
		result := runIntegrationJob(cmd, silent)
		if result.State != "LANDED" {
			t.Fatalf("state = %s/%s %v, want LANDED", result.State, result.ErrorCode, result.ErrorDetail)
		}
		if got := r.originRev("refs/heads/orbit/task/t-published"); got != stagedTip {
			t.Fatalf("holding ref = %s, want %s", got, stagedTip)
		}
	})

	t.Run("landing onto non-default upstream excludes origin default branch", func(t *testing.T) {
		r, base := publishedTaintRepo(t)
		// A release upstream cut before main's tainted commit; origin/main already publishes the tainted commit.
		r.checkoutNew("release/1.0", base)
		r.write("rel.txt", "release 1.0\n")
		r.commit("release branch")
		r.push("release/1.0")
		r.checkoutNew("project/rel", "release/1.0")
		r.write("proj-rel.txt", "project on release\n")
		r.commit("project on release")
		r.push("project/rel")
		// Task carries main's published commit onto project/rel -> release/1.0.
		r.checkoutNew("task/rel", "project/rel")
		mustRun(t, r.work, "git", "merge", "--no-ff", "-m", "bring in main", "origin/main")
		r.write("rel-fix.txt", "clean release fix\n")
		r.commit("clean release fix")
		r.checkout("main")

		landCmd := r.command("task/rel", "project/rel")
		landCmd.UpstreamRef = "refs/heads/release/1.0"
		result := runIntegrationJob(landCmd, silent)
		if result.State != "LANDED" {
			t.Fatalf("LAND_TASK state = %s/%s %v, want LANDED", result.State, result.ErrorCode, result.ErrorDetail)
		}

		// Promote project/rel into release/1.0 (promoteOnce).
		promoCmd := r.command("project/rel", "release/1.0")
		promoCmd.Kind = "LAND_PROMOTION"
		promoCmd.UpstreamRef = "refs/heads/release/1.0"
		promoCmd.SourceRef = "refs/heads/project/rel"
		promoCmd.SourceSha = result.LandedSha
		promoResult := runIntegrationJob(promoCmd, silent)
		if promoResult.State != "LANDED" {
			t.Fatalf("LAND_PROMOTION state = %s/%s %v, want LANDED", promoResult.State, promoResult.ErrorCode, promoResult.ErrorDetail)
		}

		// Also verify LAND_CANDIDATE onto a separate non-default upstream release/2.0 that does not yet have main.
		r.checkoutNew("release/2.0", base)
		r.write("rel2.txt", "release 2.0\n")
		r.commit("release 2.0 branch")
		r.push("release/2.0")
		r.checkoutNew("cand/rel2", "release/2.0")
		mustRun(t, r.work, "git", "merge", "--no-ff", "-m", "bring in main for candidate", "origin/main")
		r.write("cand-fix.txt", "candidate fix\n")
		candSha := r.commit("candidate fix")
		candTree := r.rev(candSha + "^{tree}")
		candRef := "refs/heads/orbit/candidate/c-published"
		mustRun(t, r.work, "git", "push", "--quiet", "origin", candSha+":"+candRef)
		r.checkout("main")

		candCmd := IntegrationJobCommand{
			JobID:              "land-cand-non-default-upstream",
			Kind:               "LAND_CANDIDATE",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			UpstreamRef:        "refs/heads/release/2.0",
			TargetRef:          "refs/heads/release/2.0",
			CandidateID:        "c-published",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			scratchRoot:        r.scratch,
		}
		candResult := runIntegrationJob(candCmd, silent)
		if candResult.State != "LANDED" {
			t.Fatalf("LAND_CANDIDATE state = %s/%s %v, want LANDED", candResult.State, candResult.ErrorCode, candResult.ErrorDetail)
		}
	})
}

// Unpublished taint in a commit message/header (no tainted blob) is still refused and names the commit.
func TestLandingCarryingUnpublishedCommitMessageTaintIsRefused(t *testing.T) {
	r, _ := publishedTaintRepo(t)
	r.checkoutNew("task/msg-leak", "project/line")
	r.write("clean.txt", "clean file\n")
	leakCommit := r.commit("secret in message: " + testSecretValue)
	if err := recordSecretTaint(r.work, leakCommit, newSecretRedactor([]string{testSecretValue}), "project/line"); err != nil {
		t.Fatalf("record: %v", err)
	}
	r.checkout("main")
	lineBefore := r.originRev("refs/heads/project/line")

	result := runIntegrationJob(r.command("task/msg-leak", "project/line"), silent)
	if result.State != "ERROR" || result.ErrorCode != "PUSH_REJECTED" {
		t.Fatalf("result = %s/%s %v, want ERROR/PUSH_REJECTED", result.State, result.ErrorCode, result.ErrorDetail)
	}
	detail, _ := result.ErrorDetail["detail"].(string)
	if !strings.Contains(detail, "commit "+leakCommit) || strings.Contains(detail, "fixture.txt") || strings.Contains(detail, testSecretValue) {
		t.Fatalf("refusal names %q, want commit %s only", detail, leakCommit)
	}
	if got := r.originRev("refs/heads/project/line"); got != lineBefore {
		t.Fatalf("the line moved: %s -> %s", lineBefore, got)
	}
}

// A RUNNER_LOCAL landing never excludes local main, even when local main holds the tainted commit.
func TestLandingRunnerLocalStillRefusesLocalMainTaint(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	r := newIntegrationRepo(t)
	base := r.rev("main")
	r.checkoutNew("project/local-line", "main")
	r.write("line.txt", "local line\n")
	r.commit("line")
	r.checkout("main")
	r.write("local-secret.env", "KEY="+testSecretValue+"\n")
	r.commit("local secret on main only, never pushed")
	if err := recordSecretTaint(r.work, "refs/heads/main", newSecretRedactor([]string{testSecretValue}), base); err != nil {
		t.Fatalf("record: %v", err)
	}
	r.checkoutNew("task/local", "project/local-line")
	r.write("task.txt", "task\n")
	r.commit("task")
	r.checkout("main")

	cmd := r.command("task/local", "project/local-line")
	cmd.RefAuthority = "RUNNER_LOCAL"
	result := runIntegrationJob(cmd, silent)
	if result.State != "ERROR" || result.ErrorCode != "PUSH_REJECTED" {
		t.Fatalf("result = %s/%s %v, want ERROR/PUSH_REJECTED", result.State, result.ErrorCode, result.ErrorDetail)
	}
	if detail, _ := result.ErrorDetail["detail"].(string); !strings.Contains(detail, "local-secret.env") {
		t.Fatalf("refusal names %q, want local-secret.env", detail)
	}
}
