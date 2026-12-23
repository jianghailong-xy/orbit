package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// refusingHook makes git refuse, times times, what runs hook name in repo. Git then stops with no path in conflict,
// as it does on Windows when another process holds a file it has to write.
func refusingHook(t *testing.T, repo, name string, times int) (runs func() int) {
	t.Helper()
	count := filepath.Join(t.TempDir(), "runs")
	script := "#!/bin/sh\necho run >> '" + filepath.ToSlash(count) + "'\n" +
		"[ $(wc -l < '" + filepath.ToSlash(count) + "') -gt " + string(rune('0'+times)) + " ] && exit 0\n" +
		"echo 'held by another process' >&2\nexit 1\n"
	hooks := filepath.Join(repo, ".git", "hooks")
	if err := os.MkdirAll(hooks, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(hooks, name), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return func() int {
		data, _ := os.ReadFile(count)
		return strings.Count(string(data), "run")
	}
}

// A replay or merge git refuses once with no path in conflict is not a conflict: it is made again, and lands.
func TestIntegrationRetriesWhatGitRefusedWithNoPathInConflict(t *testing.T) {
	for _, hook := range []string{"pre-rebase", "pre-merge-commit"} {
		t.Run(hook, func(t *testing.T) {
			r := newIntegrationRepo(t)
			r.checkoutNew("project/line", "main")
			r.write("first.txt", "first\n")
			r.commit("first")
			r.push("project/line")
			r.checkout("main")
			r.write("upstream.txt", "upstream\n")
			r.commit("main advance")
			r.push("main")
			r.checkoutNew("task/b", "project/line")
			base := r.rev("HEAD")
			r.write("second.txt", "second\n")
			delivered := r.commit("task b")
			r.checkout("main")
			runs := refusingHook(t, r.work, hook, 1)

			cmd := r.stageCommand("", delivered, "refs/heads/project/line")
			cmd.SessionBaseSha = base
			var result integrationResult
			logs := captureLogs(t, func() { result = runIntegrationJob(cmd, silent) })
			if result.State != "LANDED" {
				t.Fatalf("state=%s phase=%s conflicts=%v, want LANDED; log: %s", result.State, result.Phase, result.Conflicts, logs)
			}
			if n := runs(); n != 2 {
				t.Fatalf("the hook ran %d times, want 2", n)
			}
			if !strings.Contains(logs, "held by another process") {
				t.Fatalf("git's reason is not in the log: %q", logs)
			}
			for _, path := range []string{"first.txt", "upstream.txt", "second.txt"} {
				if _, err := git(r.origin, "cat-file", "-e", result.LandedSha+":"+path); err != nil {
					t.Fatalf("the landed commit has no %s: %v", path, err)
				}
			}
		})
	}
}

// What git keeps refusing is given up on, and a real conflict is answered the first time.
func TestIntegrationRetriesAreBoundedAndNotForAConflict(t *testing.T) {
	r := newIntegrationRepo(t)
	r.checkoutNew("task/a", "main")
	r.write("README.md", "from the task\n")
	source := r.commit("task a")
	base := r.rev("main")
	r.checkout("main")
	r.write("README.md", "from main\n")
	r.commit("main advance")
	runs := refusingHook(t, r.work, "pre-rebase", 0)
	if _, conflicts, err := integrationRebase(r.work, "main", base, source); err == nil || strings.Join(conflicts, ",") != "README.md" {
		t.Fatalf("conflicts=%v err=%v, want README.md in conflict", conflicts, err)
	}
	if n := runs(); n != 1 {
		t.Fatalf("a conflict was replayed %d times, want 1", n)
	}
	runs = refusingHook(t, r.work, "pre-rebase", 9)
	if _, conflicts, err := integrationRebase(r.work, "main", base, source); err == nil || len(conflicts) != 0 {
		t.Fatalf("conflicts=%v err=%v, want a refusal with no path", conflicts, err)
	}
	if n := runs(); n != 1+len(gitRefusalRetryDelays) {
		t.Fatalf("a standing refusal was tried %d times, want %d", n, 1+len(gitRefusalRetryDelays))
	}
}
