package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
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

func moveDestination(t *testing.T, origin string) string {
	t.Helper()
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := t.TempDir()
	mustGit(t, repo, "clone", origin, ".")
	mustGit(t, repo, "config", "user.name", "B")
	mustGit(t, repo, "config", "user.email", "b@local")
	commitFile(t, repo, "only-on-b", "different base", "move B's main forward")
	return repo
}

func checkMovedBranch(t *testing.T, source *ClaimedSession, dir, origin string) {
	t.Helper()
	tip := mustGit(t, source.WorkDir, "rev-parse", "refs/heads/"+source.Branch)
	tree := mustGit(t, source.WorkDir, "rev-parse", tip+"^{tree}")
	got := mustGit(t, dir, "rev-parse", "HEAD")
	gotTree := mustGit(t, dir, "rev-parse", "HEAD^{tree}")
	t.Logf("A released tip %s tree %s, B checked out tip %s tree %s", tip, tree, got, gotTree)
	if got != tip || gotTree != tree || mustGit(t, dir, "symbolic-ref", "--short", "HEAD") != source.Branch {
		t.Fatal("wrong branch, commit or tree")
	}
	if mustGit(t, dir, "log", "-1", "--format=%s", "HEAD^") != "session commit" {
		t.Fatal("checkpoint does not follow A's own commit")
	}
	for name, want := range map[string]string{"committed.txt": "committed", "base.txt": "edited", "new.txt": "untracked"} {
		if readFile(t, filepath.Join(dir, name)) != want {
			t.Fatalf("%s missing or changed", name)
		}
	}
	if mustGit(t, origin, "for-each-ref", sessionMoveRef(source.SessionID)) != "" {
		t.Fatal("sync ref still published after checkout")
	}
}

func TestSessionMachineMoveClaim(t *testing.T) {
	a := machineMoveSource(t)
	origin := moveOrigin(t, a.WorkDir)
	r := releaseForMachineMove(t, a, "switch", true)
	if r.MoveSyncError != "" {
		t.Fatal(r.MoveSyncError)
	}
	repo := moveDestination(t, origin)
	b := &ClaimedSession{SessionID: a.SessionID, Branch: a.Branch, MoveSyncRef: r.MoveSyncRef, MoveSyncSha: r.MoveSyncSha}
	dir := setupWorktree(b, repo)
	if b.WT == nil || b.WT.BaseSha != a.WT.BaseSha {
		t.Fatalf("bad checkout or fork point %+v, refusal %+v", b.WT, b.SourceRefusal)
	}
	settleSessionCheckout(b, dir)
	checkMovedBranch(t, a, dir, origin)
	commitFile(t, dir, "later", "B's work", "later")
	writeTestFile(t, filepath.Join(dir, "pending"), "unsaved")
	again := claimedSessionFromReclaim(ReclaimSession{SessionID: a.SessionID, Branch: a.Branch, MoveSyncRef: r.MoveSyncRef, MoveSyncSha: r.MoveSyncSha})
	if setupWorktree(again, repo) != dir || mustGit(t, dir, "log", "-1", "--format=%s") != "later" || readFile(t, filepath.Join(dir, "pending")) != "unsaved" {
		t.Fatalf("repeated claim lost work or required the deleted ref: %+v", again.SourceRefusal)
	}
}

// Runner A releases. Runner B must answer a real heartbeat before the server
// assigns the session. The first claim then has only the receipt to rely on.
func TestSessionMachineMoveConfirmBeforeReassignment(t *testing.T) {
	a := machineMoveSource(t)
	homeA := os.Getenv("ORBIT_HOME")
	origin := moveOrigin(t, a.WorkDir)
	r := releaseForMachineMove(t, a, "out", true)
	// The confirmation repeats the ref and the commit, not the base.
	confirmed := r.MoveSyncReport
	confirmed.MoveSyncBaseSha = ""
	repo := moveDestination(t, origin)
	pool := newSessionPool(1)
	cmd := SessionMoveCommand{Action: "fetch", MoveSyncID: "out", LeaseOwner: "owner", SessionID: a.SessionID, WorkDir: repo, Branch: a.Branch, MoveSyncRef: r.MoveSyncRef, MoveSyncSha: r.MoveSyncSha}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if caps := req.Header.Get(runnerCapabilitiesHeader); !strings.Contains(","+caps+",", ",session-machine-move/v1,") {
			t.Errorf("missing capability on heartbeat: %q", caps)
		}
		var body struct {
			Results []SessionMoveResult `json:"sessionMoveResults"`
		}
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if len(body.Results) == 0 {
			_ = json.NewEncoder(w).Encode(map[string]any{"sessionMoveRequests": []SessionMoveCommand{cmd}})
			return
		}
		if len(body.Results) != 1 || body.Results[0].Status != "fetched" || body.Results[0].MoveSyncReport != confirmed || body.Results[0].SessionID != a.SessionID {
			t.Errorf("wrong confirmation %+v", body.Results)
		}
		t.Logf("heartbeat declared session-machine-move/v1 and confirmed %+v", body.Results)
		_, _ = w.Write([]byte("{}"))
	}))
	defer api.Close()
	tr := NewTransport(api.URL, "token")
	var moves sessionMoves
	var ops countedOps
	beats := 0
	beat := func() {
		t.Helper()
		sent := moves.results()
		resp, err := tr.heartbeat(HeartbeatRequest{LeaseOwner: "owner", SessionMoveResults: sent})
		if err != nil {
			t.Fatal(err)
		}
		moves.reconcile(context.Background(), pool, "owner", resp.SessionMoveRequests, sent, &ops, func() { beats++ })
		ops.Wait()
	}
	beat()
	if res := moves.results(); len(res) != 1 || res[0].Status != "fetched" || beats != 1 {
		t.Fatalf("missing fetch result %+v", res)
	}
	checkMovedBranch(t, a, filepath.Join(worktreesDir(), a.SessionID), origin)
	// A repeated request while the answer is in flight must not fetch the deleted ref.
	moves.reconcile(context.Background(), pool, "owner", []SessionMoveCommand{cmd}, moves.results(), &ops, func() { beats++ })
	ops.Wait()
	beat()
	if len(moves.results()) != 0 || beats != 1 {
		t.Fatal("fetch repeated or result not acknowledged")
	}
	b := claimedSessionFromReclaim(ReclaimSession{SessionID: a.SessionID, Branch: a.Branch, MoveSyncRef: r.MoveSyncRef, MoveSyncSha: r.MoveSyncSha})
	dir := setupWorktree(b, repo)
	if b.WT == nil {
		t.Fatal(b.SourceRefusal)
	}
	if !arrivedByMachineMove(a.SessionID) {
		t.Fatal("B does not know the session was switched to it")
	}
	settleSessionCheckout(b, dir)
	checkMovedBranch(t, a, dir, origin)

	// Return to A with an additional edit and no live supervisor on B.
	writeTestFile(t, filepath.Join(dir, "from-b"), "back")
	back := runSessionMove(context.Background(), pool, SessionMoveCommand{Action: "push", MoveSyncID: "back", SessionID: a.SessionID, WorkDir: repo, Branch: a.Branch})
	if back.Status != "pushed" || mustGit(t, dir, "rev-parse", "HEAD^") != r.MoveSyncSha {
		t.Fatalf("retry push %+v", back)
	}
	t.Setenv("ORBIT_HOME", homeA)
	got := runSessionMove(context.Background(), newSessionPool(1), SessionMoveCommand{Action: "fetch", MoveSyncID: "back", SessionID: a.SessionID, WorkDir: a.WorkDir, Branch: a.Branch, MoveSyncRef: back.MoveSyncRef, MoveSyncSha: back.MoveSyncSha})
	if got.Status != "fetched" || mustGit(t, a.WT.Path, "rev-parse", "HEAD") != back.MoveSyncSha || readFile(t, filepath.Join(a.WT.Path, "from-b")) != "back" {
		t.Fatalf("return to original machine %+v", got)
	}
}

func TestSessionMachineMoveRefusals(t *testing.T) {
	a := machineMoveSource(t)
	origin := moveOrigin(t, a.WorkDir)
	r := releaseForMachineMove(t, a, "switch", true)
	repo := moveDestination(t, origin)
	pool := newSessionPool(1)
	cmd := SessionMoveCommand{Action: "fetch", MoveSyncID: "switch", SessionID: a.SessionID, WorkDir: repo, Branch: a.Branch, MoveSyncRef: r.MoveSyncRef, MoveSyncSha: r.MoveSyncSha}
	refuse := func(c SessionMoveCommand, reason string) {
		t.Helper()
		res := runSessionMove(context.Background(), pool, c)
		if res.Status != "failed" || res.MoveSyncSha != "" || !strings.Contains(res.MoveSyncError, reason) {
			t.Fatalf("expected %q, got %+v", reason, res)
		}
		if mustGit(t, a.WorkDir, "rev-parse", a.Branch) != r.MoveSyncSha || mustGit(t, origin, "rev-parse", r.MoveSyncRef) != r.MoveSyncSha {
			t.Fatal("refusal changed A's branch or the sync ref")
		}
		t.Logf("%s A and origin retained %s", res.MoveSyncError, r.MoveSyncSha)
	}
	bad := cmd
	bad.MoveSyncSha = r.BranchSha // the very real commit UNDER the checkpoint
	refuse(bad, "expected SHA")
	rejected := &ClaimedSession{SessionID: a.SessionID, Branch: a.Branch, MoveSyncRef: r.MoveSyncRef, MoveSyncSha: bad.MoveSyncSha}
	assertRefusedWithoutCheckout(t, rejected, setupWorktree(rejected, repo), "SESSION_MOVE_SYNC_FAILED")
	bad = cmd
	bad.MoveSyncRef = "refs/heads/main"
	refuse(bad, "Invalid")
	if branchExists(repo, a.Branch) {
		t.Fatal("refusal created a local branch")
	}
	pool.holdWorktreeForBackgroundJob(a.SessionID, "job", "writer")
	refuse(cmd, "background")
	pool.releaseWorktreeBackgroundJob(a.SessionID, "job")
	mustGit(t, repo, "remote", "remove", "origin")
	refuse(cmd, "fetch")
	// A valid but different origin has no copy of A's transfer ref.
	moveOrigin(t, repo)
	refuse(cmd, "Could not fetch the session branch from origin")
	if branchExists(repo, a.Branch) {
		t.Fatal("different origin left a session branch on B")
	}
	mustGit(t, repo, "remote", "set-url", "origin", origin)
	conflict := moveCheckout(t, repo, a.Branch)
	tip := mustGit(t, conflict, "rev-parse", "HEAD")
	refuse(cmd, "conflicting commits")
	if mustGit(t, conflict, "rev-parse", "HEAD") != tip {
		t.Fatal("target work overwritten")
	}
}

func TestSessionMachineMoveLogsWhatGitSaid(t *testing.T) {
	repo := t.TempDir()
	mustGit(t, repo, "init")
	mustGit(t, repo, "remote", "add", "origin", "https://user:hunter22@127.0.0.1:1/x.git")
	_, err := networkGitContext(context.Background(), repo, "fetch", "origin")
	if err == nil {
		t.Fatal("fetched from nothing")
	}
	if got := moveGitDetail(err); !strings.Contains(got, "127.0.0.1") || strings.Contains(got, "hunter22") || strings.Contains(got, "\n") {
		t.Fatalf("logged %q", got)
	}
	held := errors.New("exit status 128: error: unable to write file ./objects/ab/cd: Permission denied\nfatal: https://user:hunter22@host/x")
	if got := moveGitDetail(held); got != "exit status 128: error: unable to write file ./objects/ab/cd: Permission denied fatal: https://host/x" {
		t.Fatalf("logged %q", got)
	}
}

func TestSessionMachineMoveCaptureFailure(t *testing.T) {
	a := machineMoveSource(t)
	origin := moveOrigin(t, a.WorkDir)
	tip := mustGit(t, a.WT.Path, "rev-parse", "HEAD")
	gitDir := mustGit(t, a.WT.Path, "rev-parse", "--absolute-git-dir")
	writeTestFile(t, filepath.Join(gitDir, "index.lock"), "busy")
	r := releaseForMachineMove(t, a, "blocked", true)
	if r.CaptureError == "" || r.MoveSyncError == "" || r.MoveSyncSha != "" || mustGit(t, origin, "for-each-ref", sessionMoveRef(a.SessionID)) != "" {
		t.Fatalf("failed capture was not refused: %+v", r.MoveSyncReport)
	}
	if mustGit(t, a.WorkDir, "rev-parse", a.Branch) != tip || readFile(t, filepath.Join(a.WT.Path, "new.txt")) != "untracked" {
		t.Fatal("capture failure lost work on A")
	}
}

func TestSessionMachineMoveStaleCleanup(t *testing.T) {
	a := machineMoveSource(t)
	origin := moveOrigin(t, a.WorkDir)
	r := releaseForMachineMove(t, a, "first", true)
	commitFile(t, a.WT.Path, "again", "more work", "new attempt")
	again := runSessionMove(context.Background(), newSessionPool(1), SessionMoveCommand{
		MoveSyncID: "next", Action: "push", SessionID: a.SessionID, WorkDir: a.WorkDir, Branch: a.Branch,
	})
	if again.Status != "pushed" || again.MoveSyncSha == r.MoveSyncSha {
		t.Fatalf("could not replace leftover handoff: %+v", again)
	}
	if err := updateMoveRef(context.Background(), a.WorkDir, r.MoveSyncRef, "", r.MoveSyncSha); err == nil {
		t.Fatal("stale cleanup succeeded")
	}
	if mustGit(t, origin, "rev-parse", r.MoveSyncRef) != again.MoveSyncSha {
		t.Fatal("stale cleanup removed the next move")
	}
}

// What the reflogs say is the session's, and what it only took from a shared branch.
func TestOwnCommitsAreAllButTheSharedBranches(t *testing.T) {
	p := newMovePair(t)
	mustGit(t, p.repoA, "checkout", "-b", "develop")
	a := p.session(t, nil, false)
	wt, theirs, helper := a.WT.Path, t.TempDir(), filepath.Join(t.TempDir(), "helper")
	mustGit(t, theirs, "clone", p.origin, ".")
	mustGit(t, theirs, "config", "user.name", "C")
	mustGit(t, theirs, "config", "user.email", "c@local")
	mustGit(t, theirs, "checkout", "-b", "develop")
	other := func(name string) {
		t.Helper()
		commitFile(t, theirs, name, name, "theirs: "+name)
		mustGit(t, theirs, "push", "origin", "develop")
		mustGit(t, wt, "fetch", "origin", "develop:refs/remotes/origin/develop")
	}
	helps := func(name string) {
		t.Helper()
		mustGit(t, p.repoA, "worktree", "add", "-B", "helper", helper, a.Branch)
		commitFile(t, helper, name, name, "own: "+name)
		mustGit(t, p.repoA, "worktree", "remove", helper)
	}
	other("fast-forward")
	mustGit(t, wt, "merge", "--ff-only", "origin/develop")
	commitFile(t, wt, "a", "a", "own: a commit that names main")
	mustGit(t, wt, "commit", "--amend", "-m", "own: an amend that names develop")
	other("merge")
	mustGit(t, wt, "merge", "-m", "own: merge", "origin/develop")
	other("conflicted merge")
	mustGit(t, wt, "merge", "--no-commit", "--no-ff", "origin/develop")
	mustGit(t, wt, "commit", "--no-edit")
	helps("helper fast-forward")
	mustGit(t, wt, "merge", "--ff-only", "helper")
	helps("helper merge")
	mustGit(t, wt, "merge", "--no-ff", "-m", "own: merge of a helper", "helper")
	helps("helper conflicted merge")
	mustGit(t, wt, "merge", "--no-commit", "--no-ff", "helper")
	mustGit(t, wt, "commit", "--no-edit")
	mustGit(t, wt, "checkout", "-b", "side")
	commitFile(t, wt, "b", "b", "own: side branch")
	mustGit(t, wt, "checkout", a.Branch)
	mustGit(t, wt, "merge", "--ff-only", "side")
	other("pull --rebase")
	mustGit(t, wt, "pull", "--rebase", "origin", "develop")
	other("reset")
	mustGit(t, wt, "reset", "--hard", "origin/develop")
	commitFile(t, wt, "c", "c", "own: for main")
	other("rebase")
	mustGit(t, wt, "rebase", "origin/develop")
	rebased := mustGit(t, wt, "rev-parse", "HEAD")
	other("new branch")
	mustGit(t, wt, "checkout", "-b", "next", "origin/develop")

	own := unboundedWorktreeGitOps.ownCommits(p.repoA, a.SessionID, a.Branch, "refs/heads/main")
	made := map[string]bool{}
	for sha := range own {
		subject := mustGit(t, p.repoA, "show", "-s", "--format=%s", sha)
		made[subject] = true
		if strings.HasPrefix(subject, "theirs: ") {
			t.Errorf("%q counts as the session's", subject)
		}
	}
	for _, want := range []string{"a commit that names main", "an amend that names develop", "merge", "helper fast-forward", "helper merge",
		"merge of a helper", "helper conflicted merge", "side branch", "for main"} {
		if !made["own: "+want] {
			t.Errorf("the session's %q is missing", want)
		}
	}
	// The copies a rebase makes are the session's too.
	if !own[rebased] {
		t.Errorf("the rebased tip %s is missing", rebased)
	}
}
