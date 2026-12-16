package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func moveOrigin(t *testing.T, repo string) string {
	t.Helper()
	origin := t.TempDir()
	mustGit(t, origin, "init", "--bare", "-b", "main")
	mustGit(t, repo, "remote", "add", "origin", origin)
	mustGit(t, repo, "push", "origin", "main")
	return origin
}

// Drive the supervisor's cancellation, final lease check and actual HTTP report.
// No engine is needed for an idle session that the server ends for a move.
func releaseForMachineMove(t *testing.T, job *ClaimedSession, moveID string, offered bool) RunFinalizeRequest {
	t.Helper()
	var report RunFinalizeRequest
	done := make(chan struct{})
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/takeover-leases"):
			_ = json.NewEncoder(w).Encode(map[string]string{"moveSyncId": moveID, "status": stRunning})
		case strings.HasSuffix(r.URL.Path, "/release"), strings.HasSuffix(r.URL.Path, "/finalize"):
			if strings.HasSuffix(r.URL.Path, "/release") != offered {
				t.Errorf("wrong release route %s", r.URL.Path)
			}
			if err := json.NewDecoder(r.Body).Decode(&report); err != nil {
				t.Error(err)
			}
			close(done)
			_, _ = w.Write([]byte(`{"ok":true,"keepCheckout":true}`))
		default:
			_, _ = w.Write([]byte(`{"ok":true}`))
		}
	}))
	defer api.Close()
	tr := NewTransport(api.URL, "token")
	tr.noteSessionReleaseOffer(&HeartbeatResponse{SessionReleaseV1: offered})
	pool := newSessionPool(1)
	ctx, cancel := context.WithCancel(context.Background())
	live, _ := pool.register(job, cancel, false)
	cancel()
	runInteractiveSession(tr, job, ctx, context.Background(), job.WT.Path, nil, pool, live)
	pool.finish(live)
	select {
	case <-done:
	default:
		t.Fatal("missing release report")
	}
	return report
}

func machineMoveSource(t *testing.T) *ClaimedSession {
	t.Helper()
	job := runnerStopJob(t, sessionMoveID)
	job.WorkDir, job.Branch = initRepo(t), "orbit/machine-switch"
	dir := setupWorktree(job, job.WorkDir)
	if job.WT == nil {
		t.Fatal(job.SourceRefusal)
	}
	commitFile(t, dir, "committed.txt", "committed", "session commit")
	writeTestFile(t, filepath.Join(dir, "base.txt"), "edited")
	writeTestFile(t, filepath.Join(dir, "new.txt"), "untracked")
	return job
}

func TestSessionMachineMoveRelease(t *testing.T) {
	for _, tc := range []struct{ name, wantError string }{
		{"push", ""}, {"no origin", "no origin"}, {"push refused", "push"}, {"ordinary release", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			job := machineMoveSource(t)
			moveID := "move-1"
			if tc.name == "ordinary release" {
				moveID = ""
			}
			var origin string
			if tc.name != "no origin" {
				origin = moveOrigin(t, job.WorkDir)
				if tc.name == "push refused" {
					mustGit(t, origin, "config", "receive.hideRefs", "refs/orbit/")
				}
			}
			before := mustGit(t, job.WT.Path, "rev-parse", "HEAD")
			r := releaseForMachineMove(t, job, moveID, tc.name != "push refused")
			tip := mustGit(t, job.WorkDir, "rev-parse", "refs/heads/"+job.Branch)
			if mustGit(t, job.WorkDir, "rev-parse", tip+"^") != before || mustGit(t, job.WorkDir, "show", tip+":new.txt") != "untracked" {
				t.Fatal("A did not retain both the commit and the checkpoint")
			}
			if r.MoveSyncID != moveID || r.BranchSha != before {
				t.Fatalf("unexpected release %+v, branchSha %s", r.MoveSyncReport, r.BranchSha)
			}
			ref := sessionMoveRef(job.SessionID)
			if tc.name == "push" {
				if r.MoveSyncSha != tip || r.MoveSyncRef != ref || r.MoveSyncError != "" || mustGit(t, origin, "rev-parse", ref) != tip {
					t.Fatalf("expected pushed checkpoint %s, got %+v", tip, r.MoveSyncReport)
				}
			} else {
				if r.MoveSyncSha != "" || !strings.Contains(r.MoveSyncError, tc.wantError) || moveID == "" && r.MoveSyncReport != (MoveSyncReport{}) {
					t.Fatalf("unexpected report %+v", r.MoveSyncReport)
				}
				if origin != "" && mustGit(t, origin, "for-each-ref", ref) != "" {
					t.Fatal("unexpected publication")
				}
			}
			t.Logf("A retained %s after %s, report %+v", tip, tc.name, r.MoveSyncReport)
		})
	}
}
