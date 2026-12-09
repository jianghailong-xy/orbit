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
