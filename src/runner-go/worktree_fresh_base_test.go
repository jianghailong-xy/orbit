package main

import (
	"context"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestWorkspaceFreshBase(t *testing.T) {
	for _, scenario := range []string{"origin-ahead", "local-ahead", "diverged", "failed-fetch", "pinned-source", "old-claim", "existing-branch"} {
		t.Run(scenario, func(t *testing.T) {
			t.Setenv("ORBIT_HOME", t.TempDir())
			origin := initRepo(t)
			repo := filepath.Join(t.TempDir(), "clone")
			mustGit(t, origin, "clone", origin, repo)
			mustGit(t, repo, "config", "user.email", "test@orbit")
			mustGit(t, repo, "config", "user.name", "Test")
			job := &ClaimedSession{SessionID: "fresh", Branch: "orbit/fresh", WorkspaceFreshBase: true}
			initial := mustGit(t, repo, "rev-parse", "HEAD")

			if scenario != "local-ahead" {
				commitFile(t, origin, "remote.txt", "remote\n", "advance origin")
			}
			if scenario == "local-ahead" || scenario == "diverged" || scenario == "pinned-source" {
				commitFile(t, repo, "local.txt", "local\n", "advance local")
			}
			local := mustGit(t, repo, "rev-parse", "HEAD")
			want := local
			var notice string
			switch scenario {
			case "origin-ahead":
				// Even a broad mapping into local branches must not be applied.
				mustGit(t, repo, "config", "remote.origin.fetch", "+refs/heads/*:refs/heads/mirror/*")
				want = mustGit(t, origin, "rev-parse", "main")
			case "failed-fetch":
				mustGit(t, repo, "remote", "set-url", "origin", filepath.Join(repo, "nonexistent"))
				notice = fmt.Sprintf("Could not fetch latest main from GitHub; branched from local checkout %s.", shortSha(local))
			case "pinned-source":
				job = pinnedJob(repo, "fresh", initial)
				job.WorkspaceFreshBase = true // Even a claim carrying the flag must honor its pin.
				want = initial
			case "old-claim":
				job.WorkspaceFreshBase = false
			case "existing-branch":
				mustGit(t, repo, "branch", job.Branch, initial)
			}
			dir := setupWorktree(job, repo)
			if job.WT == nil || job.WT.baseSha() != want {
				t.Fatalf("worktree = %+v, want base %s (refusal: %+v)", job.WT, want, job.SourceRefusal)
			}
			if got := mustGit(t, dir, "rev-parse", "HEAD"); got != want {
				t.Errorf("checkout HEAD = %s, want %s", got, want)
			}
			if got := job.FreshBaseNotice; got != notice {
				t.Errorf("fresh-base session notice = %q, want %q", got, notice)
			}
			if got := mustGit(t, repo, "symbolic-ref", "HEAD"); got != "refs/heads/main" {
				t.Errorf("shared checkout switched to %s", got)
			}
			if got := mustGit(t, repo, "rev-parse", "main"); got != local {
				t.Errorf("shared branch moved to %s, want %s", got, local)
			}
			if got := mustGit(t, repo, "for-each-ref", "refs/heads/mirror", "refs/orbit/fresh-base"); got != "" {
				t.Errorf("temporary or mapped local refs remained: %s", got)
			}
			if scenario == "pinned-source" || scenario == "existing-branch" || scenario == "old-claim" {
				if _, err := git(repo, "rev-parse", "--verify", "FETCH_HEAD"); err == nil {
					t.Error("checkout unexpectedly fetched from origin")
				}
			}
		})
	}
}

func TestWorkspaceFreshBaseTimeoutFallsBackWithNotice(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the slow fixture uses a POSIX upload-pack command")
	}
	repo := initRepo(t)
	origin := initRepo(t)
	mustGit(t, repo, "remote", "add", "origin", origin)
	mustGit(t, repo, "config", "remote.origin.uploadpack", "sh -c 'exec sleep 10' --")
	local := mustGit(t, repo, "rev-parse", "HEAD")
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()
	start := time.Now()
	got, notice := freshWorkspaceBase(ctx, repo, "main", local)
	if ctx.Err() != context.DeadlineExceeded || time.Since(start) > 6*time.Second {
		t.Fatalf("fetch did not stop at the deadline: %v after %v", ctx.Err(), time.Since(start))
	}
	if got != local || !strings.Contains(notice, "branched from local checkout "+shortSha(local)) {
		t.Fatalf("base = %s, session notice = %q", got, notice)
	}
}
