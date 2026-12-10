package main

import (
	"fmt"
	"strings"
	"testing"
)

// The push secret check and commits origin already publishes (integrate.go, secretPushExcludes), with a grant held.
//
// integrate_secret_published_test.go covers a recorded taint with no grant held, in file content. These cases hold
// the value as a live grant and match it in commit messages, as the 2026-12-09 incident did: a landing onto a project
// line was refused PUSH_REJECTED for 27 objects, every one a commit already on origin/main that the landing's main
// sync brought in (8e4510dab9 is a one-line deletion). What origin already has publishes nothing new, so it is not
// refused; what the branch adds is refused as before.

// mainCommitHoldingSecret moves main by a one-line deletion whose commit message holds the value, as the incident's
// commits did, and pushes it.
func mainCommitHoldingSecret(r *integrationRepo) string {
	r.t.Helper()
	r.checkout("main")
	r.write("README.md", "")
	sha := r.commit("drop the base line\n\nrotated " + testSecretValue)
	r.push("main")
	return sha
}

// lineWithCommit is project/line with one commit of its own, pushed, cut from main.
func lineWithCommit(r *integrationRepo) string {
	r.t.Helper()
	r.checkoutNew("project/line", "main")
	r.write("line.txt", "on the line\n")
	tip := r.commit("project branch")
	r.push("project/line")
	return tip
}

func refusalDetail(result integrationResult) string {
	return fmt.Sprint(result.ErrorDetail["detail"])
}

// (a) A value only in commits origin/main already has does not refuse a landing onto a project line: brought in by
// the landing's own main sync, by a task branch that merged main, or pushed as the main sync an ALREADY_LANDED rests
// on, or staged to a task's holding ref.
func TestSecretOnlyInOriginMainCommitsDoesNotRefuseALanding(t *testing.T) {
	t.Run("the landing's main sync brings it in", func(t *testing.T) {
		holdTestSecret(t, testSecretValue)
		r := newIntegrationRepo(t)
		lineTip := lineWithCommit(r)
		mainCommitHoldingSecret(r)
		r.checkoutNew("task/a", lineTip)
		r.write("a.txt", "from a\n")
		r.commit("task a")
		r.push("task/a")
		r.checkout("main")

		result := runIntegrationJob(r.command("task/a", "project/line"), silent)
		if result.State != "LANDED" {
			t.Fatalf("state = %s / %s (%s: %s), want LANDED", result.State, result.Phase, result.ErrorCode, refusalDetail(result))
		}
		if result.MainSyncSha == "" {
			t.Fatal("main had moved and the landing did not sync it: the case is not the incident's")
		}
	})

	t.Run("the task branch merged origin/main", func(t *testing.T) {
		holdTestSecret(t, testSecretValue)
		r := newIntegrationRepo(t)
		lineTip := lineWithCommit(r)
		mainCommitHoldingSecret(r)
		r.checkoutNew("task/a", lineTip)
		r.write("a.txt", "from a\n")
		r.commit("task a")
		mustRun(t, r.work, "git", "fetch", "--quiet", "origin")
		mustRun(t, r.work, "git", "merge", "--quiet", "--no-ff", "-m", "merge origin/main", "origin/main")
		r.push("task/a")
		r.checkout("main")

		result := runIntegrationJob(r.command("task/a", "project/line"), silent)
		if result.State != "LANDED" {
			t.Fatalf("state = %s / %s (%s: %s), want LANDED", result.State, result.Phase, result.ErrorCode, refusalDetail(result))
		}
	})

	t.Run("the main sync an ALREADY_LANDED pushes", func(t *testing.T) {
		holdTestSecret(t, testSecretValue)
		r := newIntegrationRepo(t)
		before := lineWithCommit(r)
		// The batch queue merged the task into main; main then moved by the commit holding the value.
		r.checkoutNew("task/v", "main")
		r.write("v.txt", "from v\n")
		r.commit("task v")
		r.push("task/v")
		r.checkout("main")
		mustRun(t, r.work, "git", "merge", "--quiet", "--no-ff", "-m", "batch merge of task/v", "task/v")
		mainCommitHoldingSecret(r)

		command := r.command("task/v", "project/line")
		command.SessionBaseSha = before
		result := runIntegrationJob(command, silent)
		if result.State != "ALREADY_LANDED" {
			t.Fatalf("state = %s / %s (%s: %s), want ALREADY_LANDED", result.State, result.Phase, result.ErrorCode, refusalDetail(result))
		}
		if after := r.originRev("refs/heads/project/line"); after == before {
			t.Fatalf("the line stayed at %s: the main sync was not pushed", before)
		}
	})

	t.Run("a task branch that merged origin/main is staged to its holding ref", func(t *testing.T) {
		holdTestSecret(t, testSecretValue)
		r := newIntegrationRepo(t)
		base := r.rev("main")
		mainCommitHoldingSecret(r)
		r.checkoutNew("orbit/task-a", base)
		r.write("a.txt", "from a\n")
		r.commit("task a")
		mustRun(t, r.work, "git", "merge", "--quiet", "--no-ff", "-m", "merge origin/main", "origin/main")
		delivered := r.rev("HEAD")
		r.checkout("main")

		cmd := r.stageCommand("orbit/task-a", delivered, taskHoldingRefPrefix+"a")
		cmd.SessionBaseSha = base
		result := runIntegrationJob(cmd, silent)
		if result.State != "LANDED" {
			t.Fatalf("state = %s / %s (%s: %s), want LANDED", result.State, result.Phase, result.ErrorCode, refusalDetail(result))
		}
	})
}

// (b) The value in a commit origin does not have is refused still: the task's own commit, rebased or merged in, and a
// commit of the local main that was never pushed, whatever main's published commits hold.
func TestSecretInACommitOriginDoesNotHaveStillRefusesALanding(t *testing.T) {
	t.Run("the task's own commit message", func(t *testing.T) {
		holdTestSecret(t, testSecretValue)
		r := newIntegrationRepo(t)
		lineTip := lineWithCommit(r)
		mainCommitHoldingSecret(r)
		r.checkoutNew("task/a", lineTip)
		r.write("a.txt", "from a\n")
		r.commit("task a\n\nuses " + testSecretValue)
		r.push("task/a")
		r.checkout("main")
		lineBefore := r.originRev("refs/heads/project/line")

		result := runIntegrationJob(r.command("task/a", "project/line"), silent)
		if result.State != "ERROR" || result.ErrorCode != "PUSH_REJECTED" {
			t.Fatalf("state = %s / %s, want ERROR / PUSH_REJECTED", result.State, result.ErrorCode)
		}
		if detail := refusalDetail(result); !strings.Contains(detail, "commit ") || strings.Contains(detail, testSecretValue) {
			t.Fatalf("refusal = %q, want it to name a commit without the value", detail)
		}
		if after := r.originRev("refs/heads/project/line"); after != lineBefore {
			t.Fatalf("the line moved %s -> %s despite the refusal", lineBefore, after)
		}
	})

	t.Run("a commit of the local main origin never had", func(t *testing.T) {
		holdTestSecret(t, testSecretValue)
		r := newIntegrationRepo(t)
		lineTip := lineWithCommit(r)
		mainCommitHoldingSecret(r)
		r.write("local.txt", "not pushed\n")
		local := r.commit("local only\n\nrotated " + testSecretValue)
		r.checkoutNew("task/a", lineTip)
		r.write("a.txt", "from a\n")
		r.commit("task a")
		mustRun(t, r.work, "git", "merge", "--quiet", "--no-ff", "-m", "merge the local main", "main")
		r.push("task/a")
		r.checkout("main")

		result := runIntegrationJob(r.command("task/a", "project/line"), silent)
		if result.State != "ERROR" || result.ErrorCode != "PUSH_REJECTED" {
			t.Fatalf("state = %s / %s, want ERROR / PUSH_REJECTED", result.State, result.ErrorCode)
		}
		if detail := refusalDetail(result); !strings.Contains(detail, "commit "+local) {
			t.Fatalf("refusal = %q, want it to name the unpushed commit %s", detail, local)
		}
	})
}

// (c) The value in a file the task adds is refused still, with main's published commits holding it too.
func TestSecretInAFileTheTaskAddsStillRefusesALanding(t *testing.T) {
	holdTestSecret(t, testSecretValue)
	r := newIntegrationRepo(t)
	lineTip := lineWithCommit(r)
	mainCommitHoldingSecret(r)
	r.checkoutNew("task/a", lineTip)
	r.write("leaked.env", "K_KEY="+testSecretValue+"\n")
	r.commit("task a")
	mustRun(t, r.work, "git", "fetch", "--quiet", "origin")
	mustRun(t, r.work, "git", "merge", "--quiet", "--no-ff", "-m", "merge origin/main", "origin/main")
	r.push("task/a")
	r.checkout("main")
	lineBefore := r.originRev("refs/heads/project/line")

	result := runIntegrationJob(r.command("task/a", "project/line"), silent)
	if result.State != "ERROR" || result.ErrorCode != "PUSH_REJECTED" {
		t.Fatalf("state = %s / %s, want ERROR / PUSH_REJECTED", result.State, result.ErrorCode)
	}
	if detail := refusalDetail(result); !strings.Contains(detail, "leaked.env") || strings.Contains(detail, testSecretValue) {
		t.Fatalf("refusal = %q, want it to name leaked.env without the value", detail)
	}
	if after := r.originRev("refs/heads/project/line"); after != lineBefore {
		t.Fatalf("the line moved %s -> %s despite the refusal", lineBefore, after)
	}
}
