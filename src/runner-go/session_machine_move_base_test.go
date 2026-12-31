package main

import (
	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// relayMove passes a push report on as the server does, by field name, so a side that does not know
// a field drops it. omit leaves out what an older server or runner would not have sent.
func relayMove(t *testing.T, report any, rest map[string]any, into any, omit ...string) {
	t.Helper()
	raw, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	var sent map[string]any
	if err := json.Unmarshal(raw, &sent); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"moveSyncRef", "moveSyncSha", "moveSyncBaseSha"} {
		if v, ok := sent[key]; ok && !slices.Contains(omit, key) {
			rest[key] = v
		}
	}
	if raw, err = json.Marshal(rest); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, into); err != nil {
		t.Fatal(err)
	}
}

// arriveOn is both steps of a switch on the new machine: the fetch it confirms, then the first claim.
func arriveOn(t *testing.T, a *ClaimedSession, report any, repo string, source *SessionSource, omit ...string) *ClaimedSession {
	t.Helper()
	var cmd SessionMoveCommand
	relayMove(t, report, map[string]any{"action": "fetch", "moveSyncId": "in", "sessionId": a.SessionID, "workDir": repo, "branch": a.Branch}, &cmd, omit...)
	if res := runSessionMove(context.Background(), newSessionPool(1), cmd); res.Status != "fetched" {
		t.Fatalf("not fetched: %+v", res)
	}
	var claim ReclaimSession
	relayMove(t, report, map[string]any{"sessionId": a.SessionID, "branch": a.Branch, "source": source}, &claim, omit...)
	b := claimedSessionFromReclaim(claim)
	settleSessionCheckout(b, setupWorktree(b, repo))
	if b.WT == nil {
		t.Fatalf("no checkout: %+v", b.SourceRefusal)
	}
	return b
}

func wantChanged(t *testing.T, when string, wt *Worktree, want string) {
	t.Helper()
	files, _ := stagedLiveDiff(wt, false)
	paths := changedPaths(files)
	slices.Sort(paths)
	got := strings.Join(paths, " ")
	t.Logf("%s: base %s, changed files: %s", when, shortSha(wt.baseSha()), got)
	if got != want {
		t.Errorf("%s: changed files = %q, want %q", when, got, want)
	}
}

// movePair is a workspace on two machines. B cloned it before other people's work reached main, and
// has not fetched since, so its local and its remote-tracking main are both behind A's.
type movePair struct{ repoA, homeA, repoB, homeB, origin, old, start string }

const sessionFiles = "base.txt committed.txt new.txt"

func newMovePair(t *testing.T) movePair {
	t.Helper()
	p := movePair{homeA: t.TempDir(), homeB: t.TempDir(), repoA: initRepo(t), repoB: t.TempDir()}
	p.origin = moveOrigin(t, p.repoA)
	mustGit(t, p.repoB, "clone", p.origin, ".")
	mustGit(t, p.repoB, "config", "user.name", "B")
	mustGit(t, p.repoB, "config", "user.email", "b@local")
	p.old = mustGit(t, p.repoB, "rev-parse", "main")
	for _, name := range []string{"other-1.txt", "other-2.txt", "other-3.txt"} {
		commitFile(t, p.repoA, name, name, "someone else's "+name)
	}
	mustGit(t, p.repoA, "push", "origin", "main")
	p.start = mustGit(t, p.repoA, "rev-parse", "main")
	t.Setenv("ORBIT_HOME", p.homeA)
	return p
}

// session starts one on A from its up-to-date main. work leaves it a commit, an edit and a new file.
func (p movePair) session(t *testing.T, source *SessionSource, work bool) *ClaimedSession {
	t.Helper()
	job := runnerStopJob(t, sessionMoveID)
	job.WorkDir, job.Branch, job.Source = p.repoA, "orbit/machine-switch", source
	t.Setenv("ORBIT_HOME", p.homeA)
	dir := setupWorktree(job, p.repoA)
	if job.WT == nil {
		t.Fatalf("no checkout: %+v", job.SourceRefusal)
	}
	if work {
		commitFile(t, dir, "committed.txt", "committed", "session commit")
		writeTestFile(t, filepath.Join(dir, "base.txt"), "edited")
		writeTestFile(t, filepath.Join(dir, "new.txt"), "untracked")
	}
	return job
}

func pushed(t *testing.T, report MoveSyncReport) MoveSyncReport {
	t.Helper()
	if report.MoveSyncError != "" || report.MoveSyncSha == "" {
		t.Fatalf("not pushed: %+v", report)
	}
	return report
}

func (p movePair) mainUnmovedOnB(t *testing.T) {
	t.Helper()
	for _, ref := range []string{"refs/heads/main", "refs/remotes/origin/main"} {
		if got := mustGit(t, p.repoB, "rev-parse", ref); got != p.old {
			t.Errorf("the switch moved B's %s to %s", ref, got)
		}
	}
}

func TestMachineMoveListsOnlyTheSessionsFiles(t *testing.T) {
	p := newMovePair(t)
	a := p.session(t, nil, true)
	wantChanged(t, "on A", a.WT, sessionFiles)
	report := pushed(t, releaseForMachineMove(t, a, "out", true).MoveSyncReport)

	t.Setenv("ORBIT_HOME", p.homeB)
	b := arriveOn(t, a, report, p.repoB, nil)
	p.mainUnmovedOnB(t)
	wantChanged(t, "on B", b.WT, sessionFiles)
	if got := b.WT.baseSha(); got != p.start {
		t.Errorf("base on B = %s, want %s, where the session started", got, p.start)
	}
	commitFile(t, b.WT.Path, "from-b.txt", "b", "work on B")
	writeTestFile(t, filepath.Join(b.WT.Path, "pending-b.txt"), "b")
	const both = "base.txt committed.txt from-b.txt new.txt pending-b.txt"
	wantChanged(t, "after more work on B", b.WT, both)

	restarted := &ClaimedSession{SessionID: a.SessionID, Branch: a.Branch}
	setupWorktree(restarted, p.repoB)
	wantChanged(t, "after a restart of B", restarted.WT, both)

	// Back to A, which still has its own record of the session.
	back := runSessionMove(context.Background(), newSessionPool(1), SessionMoveCommand{Action: "push", MoveSyncID: "back", SessionID: a.SessionID, WorkDir: p.repoB, Branch: a.Branch})
	pushed(t, back.MoveSyncReport)
	t.Setenv("ORBIT_HOME", p.homeA)
	again := arriveOn(t, a, back, p.repoA, nil)
	wantChanged(t, "back on A", again.WT, both)
	if got := again.WT.baseSha(); got != p.start {
		t.Errorf("base back on A = %s, want %s", got, p.start)
	}
}

// A main that is behind must not make a session that committed nothing read as landed once it catches up.
func TestMachineMoveWithoutCommitsIsNotMerged(t *testing.T) {
	p := newMovePair(t)
	a := p.session(t, nil, false)
	report := pushed(t, releaseForMachineMove(t, a, "out", true).MoveSyncReport)
	t.Setenv("ORBIT_HOME", p.homeB)
	b := arriveOn(t, a, report, p.repoB, nil)
	wantChanged(t, "on B", b.WT, "")
	if branchMergedInto(b.WT) {
		t.Error("merged before main caught up")
	}
	mustGit(t, p.repoB, "pull", "--ff-only", "origin", "main")
	wantChanged(t, "once B's main caught up", b.WT, "")
	if branchMergedInto(b.WT) {
		t.Error("a session that committed nothing reads as merged")
	}
}

// The new machine's workspace can stand on a branch that already holds the session's commits. Its merge-base with
// the session is then the session's own tip, which would read as a session that did nothing.
func TestMachineMoveOntoABranchHoldingTheWork(t *testing.T) {
	p := newMovePair(t)
	a := p.session(t, nil, false)
	commitFile(t, a.WT.Path, "committed.txt", "committed", "session commit")
	mustGit(t, p.repoA, "push", "origin", a.Branch+":refs/heads/develop")
	report := pushed(t, releaseForMachineMove(t, a, "out", true).MoveSyncReport)
	t.Setenv("ORBIT_HOME", p.homeB)
	mustGit(t, p.repoB, "fetch", "origin", "develop:develop")
	mustGit(t, p.repoB, "checkout", "develop")
	b := arriveOn(t, a, report, p.repoB, nil)
	wantChanged(t, "on B", b.WT, "committed.txt")
	if branchMergedInto(b.WT) {
		t.Error("work that is not in main reads as merged")
	}
	if got := replayAnchor(p.repoB, a.SessionID, report.MoveSyncSha, ""); got != p.start {
		t.Errorf("a merge would replay from %q, want %s", got, p.start)
	}
}

// It can also hold only the first of them, while main has just a copy of the second.
func TestMachineMoveOntoABranchHoldingPartOfTheWork(t *testing.T) {
	p := newMovePair(t)
	a := p.session(t, nil, false)
	commitFile(t, a.WT.Path, "one.txt", "1", "first commit")
	mustGit(t, p.repoA, "push", "origin", a.Branch+":refs/heads/develop")
	commitFile(t, a.WT.Path, "two.txt", "2", "second commit")
	report := pushed(t, releaseForMachineMove(t, a, "out", true).MoveSyncReport)
	t.Setenv("ORBIT_HOME", p.homeB)
	mustGit(t, p.repoB, "fetch", "origin", "develop:develop")
	mustGit(t, p.repoB, "checkout", "develop")
	b := arriveOn(t, a, report, p.repoB, nil)
	wantChanged(t, "on B, its main still behind", b.WT, "one.txt two.txt")
	mustGit(t, p.repoB, "checkout", "main")
	mustGit(t, p.repoB, "pull", "--ff-only", "origin", "main")
	mustGit(t, p.repoB, "cherry-pick", report.MoveSyncSha)
	mustGit(t, p.repoB, "checkout", "develop")
	wantChanged(t, "on B, its main caught up", b.WT, "one.txt two.txt")
	if branchMergedInto(b.WT) {
		t.Error("merged, though main lacks the first commit")
	}
	if got := replayAnchor(p.repoB, a.SessionID, report.MoveSyncSha, ""); got != p.start {
		t.Errorf("a merge would replay from %q, want %s", got, p.start)
	}
}

// wantBase checks what else starts from the base: what a merge replays, and that the work does not read as merged.
func wantBase(t *testing.T, when, repo string, wt *Worktree, want string) {
	t.Helper()
	got := replayAnchor(repo, wt.Session, mustGit(t, repo, "rev-parse", wt.Branch), "")
	merged := branchMergedInto(wt)
	t.Logf("%s: a merge would replay from %s, reads as merged: %v", when, shortSha(got), merged)
	if got != want {
		t.Errorf("%s: a merge would replay from %s, want %s", when, shortSha(got), shortSha(want))
	}
	if merged {
		t.Errorf("%s: reads as merged, though main lacks work of the session", when)
	}
}

// restartOf is the session's checkout as a restarted runner finds it, with only the repository's own refs to go by.
func restartOf(t *testing.T, a *ClaimedSession, repo string) *Worktree {
	t.Helper()
	job := &ClaimedSession{SessionID: a.SessionID, Branch: a.Branch}
	setupWorktree(job, repo)
	if job.WT == nil {
		t.Fatal("no checkout after a restart")
	}
	return job.WT
}

// The old machine's workspace can be the one on such a branch. Its base has then moved up to the session's own first
// commit, which main lacks and the new machine, on main, would never list.
func TestMachineMoveFromABranchHoldingPartOfTheWork(t *testing.T) {
	for _, landed := range []string{"as committed", "rebased first", "committed on a side branch",
		"fast-forwarded from another checkout", "merged in from another checkout", "with its reflog expired", "after its branch was put back"} {
		t.Run(landed, func(t *testing.T) {
			p := newMovePair(t)
			mustGit(t, p.repoB, "pull", "--ff-only", "origin", "main")
			mustGit(t, p.repoA, "checkout", "-b", "develop")
			a := p.session(t, nil, false)
			want := p.start
			if landed == "committed on a side branch" {
				mustGit(t, a.WT.Path, "checkout", "-b", "side")
			}
			another := strings.HasSuffix(landed, "another checkout")
			if another {
				helper := filepath.Join(t.TempDir(), "helper")
				mustGit(t, p.repoA, "worktree", "add", "-b", "helper", helper, "develop")
				commitFile(t, helper, "one.txt", "1", "first commit")
			} else {
				commitFile(t, a.WT.Path, "one.txt", "1", "first commit")
			}
			switch landed {
			case "fast-forwarded from another checkout":
				mustGit(t, a.WT.Path, "merge", "--ff-only", "helper")
			case "merged in from another checkout":
				mustGit(t, a.WT.Path, "merge", "--no-ff", "--no-edit", "helper")
			case "rebased first":
				commitFile(t, p.repoA, "theirs.txt", "x", "someone else's commit on develop")
				want = mustGit(t, p.repoA, "rev-parse", "develop")
				mustGit(t, a.WT.Path, "rebase", "develop")
			case "committed on a side branch":
				mustGit(t, a.WT.Path, "checkout", a.Branch)
				mustGit(t, a.WT.Path, "merge", "--ff-only", "side")
			}
			mustGit(t, p.repoA, "merge", "--ff-only", a.Branch)
			commitFile(t, a.WT.Path, "two.txt", "2", "second commit")
			freshenBaseSha(a.WT)
			switch landed {
			case "after its branch was put back":
				mustGit(t, p.repoA, "update-ref", absentRefName(a.SessionID), "refs/heads/"+a.Branch)
				mustGit(t, a.WT.Path, "checkout", "--detach")
				mustGit(t, p.repoA, "branch", "-D", a.Branch)
				restoreBranchOfAbsentCheckout(p.repoA, a.SessionID, a.Branch)
				mustGit(t, a.WT.Path, "checkout", a.Branch)
				mustGit(t, a.WT.Path, "reflog", "expire", "--expire=now", "HEAD")
			case "with its reflog expired":
				mustGit(t, p.repoA, "reflog", "expire", "--expire=now", "--all")
				mustGit(t, a.WT.Path, "reflog", "expire", "--expire=now", "HEAD")
			}
			t.Logf("on A: base %s, develop %s", shortSha(a.WT.baseSha()), shortSha(mustGit(t, p.repoA, "rev-parse", "develop")))
			report := pushed(t, releaseForMachineMove(t, a, "out", true).MoveSyncReport)

			t.Setenv("ORBIT_HOME", p.homeB)
			b := arriveOn(t, a, report, p.repoB, nil)
			const files = "one.txt two.txt"
			wantChanged(t, "on B", b.WT, files)
			wantBase(t, "on B", p.repoB, b.WT, want)
			mustGit(t, p.repoB, "cherry-pick", report.MoveSyncSha)
			for _, when := range []string{"once main has a copy of the second commit", "after a restart of B"} {
				wantChanged(t, when, b.WT, files)
				wantBase(t, when, p.repoB, b.WT, want)
				b.WT = restartOf(t, a, p.repoB)
			}
		})
	}
}

// Other people's commits are not the session's, whether or not main has them: a session that takes in a newer develop
// has the base follow it, as on a machine it never left.
func TestMachineMoveBetweenWorkspacesOnDevelop(t *testing.T) {
	for _, how := range []string{"merge", "rebase"} {
		t.Run(how, func(t *testing.T) {
			p := newMovePair(t)
			mustGit(t, p.repoA, "checkout", "-b", "develop")
			commitFile(t, p.repoA, "develop.txt", "d", "someone else's commit on develop")
			mustGit(t, p.repoA, "push", "origin", "develop")
			mustGit(t, p.repoB, "fetch", "origin", "develop:develop")
			mustGit(t, p.repoB, "checkout", "develop")
			fork := mustGit(t, p.repoA, "rev-parse", "develop")

			a := p.session(t, nil, false)
			commitFile(t, a.WT.Path, "one.txt", "1", "first commit")
			wantChanged(t, "on A", a.WT, "one.txt")
			report := pushed(t, releaseForMachineMove(t, a, "out", true).MoveSyncReport)
			t.Setenv("ORBIT_HOME", p.homeB)
			wt := arriveOn(t, a, report, p.repoB, nil).WT
			wantChanged(t, "on B", wt, "one.txt")
			wantBase(t, "on B", p.repoB, wt, fork)

			files := "one.txt"
			for _, name := range []string{"theirs-1.txt", "theirs-2.txt"} {
				commitFile(t, p.repoB, name, name, "someone else's "+name)
				theirs := mustGit(t, p.repoB, "rev-parse", "develop")
				args := []string{how, "develop"}
				if how == "merge" {
					args = []string{how, "--no-edit", "develop"}
				}
				mustGit(t, wt.Path, args...)
				wantChanged(t, "after the "+how+" of "+name, wt, files)
				wantBase(t, "after the "+how+" of "+name, p.repoB, wt, theirs)
				wt = restartOf(t, a, p.repoB)
				wantChanged(t, "after a restart of B", wt, files)
				wantBase(t, "after a restart of B", p.repoB, wt, theirs)
				commitFile(t, wt.Path, "more-"+name, "m", "more work on B")
				files = strings.Replace(files, "one.txt", "more-"+name+" one.txt", 1)
				if name == "theirs-1.txt" {
					wantChanged(t, "after more work", wt, files)
					wantBase(t, "after more work", p.repoB, wt, theirs)
				}
			}
			if how == "rebase" {
				return // A still has the branch as it was, and refuses the rebased one
			}
			mustGit(t, p.repoB, "push", "origin", "develop")
			back := runSessionMove(context.Background(), newSessionPool(1), SessionMoveCommand{Action: "push", MoveSyncID: "back", SessionID: a.SessionID, WorkDir: p.repoB, Branch: a.Branch})
			pushed(t, back.MoveSyncReport)
			t.Setenv("ORBIT_HOME", p.homeA)
			wt = arriveOn(t, a, back, p.repoA, nil).WT
			wantChanged(t, "back on A", wt, files)
			mustGit(t, p.repoA, "pull", "--ff-only", "origin", "develop")
			commitFile(t, p.repoA, "theirs-3.txt", "3", "someone else's theirs-3.txt")
			mustGit(t, wt.Path, "merge", "--no-edit", "develop")
			for _, when := range []string{"back on A, after a merge", "after a restart of A"} {
				wantChanged(t, when, wt, files)
				wantBase(t, when, p.repoA, wt, mustGit(t, p.repoA, "rev-parse", "develop"))
				wt = restartOf(t, a, p.repoA)
			}
		})
	}
}

// develop can hold the session's own commit below someone else's. One base can't leave out the second and keep the
// first, so it stays below both: a file too many is listed, and none of the session's work goes missing.
func TestMachineMoveKeepsOwnWorkBelowSomeoneElses(t *testing.T) {
	p := newMovePair(t)
	mustGit(t, p.repoB, "checkout", "-b", "develop")
	a := p.session(t, nil, false)
	commitFile(t, a.WT.Path, "one.txt", "1", "first commit")
	report := pushed(t, releaseForMachineMove(t, a, "out", true).MoveSyncReport)
	t.Setenv("ORBIT_HOME", p.homeB)
	wt := arriveOn(t, a, report, p.repoB, nil).WT
	commitFile(t, wt.Path, "two.txt", "2", "second commit")
	mustGit(t, p.repoB, "merge", "--ff-only", a.Branch)
	commitFile(t, p.repoB, "theirs.txt", "x", "someone else's commit")
	mustGit(t, wt.Path, "merge", "--ff-only", "develop")
	commitFile(t, wt.Path, "three.txt", "3", "third commit")
	for _, when := range []string{"on B", "after a restart of B"} {
		wantChanged(t, when, wt, "one.txt theirs.txt three.txt two.txt")
		wantBase(t, when, p.repoB, wt, p.start)
		wt = restartOf(t, a, p.repoB)
	}
}

func TestMachineMoveOfASessionThatMergedMainIn(t *testing.T) {
	for _, side := range []string{"A", "B"} {
		t.Run("on "+side, func(t *testing.T) {
			p := newMovePair(t)
			a := p.session(t, nil, true)
			mergeMain := func(repo string, wt *Worktree) string {
				t.Helper()
				if !checkoutWorkIsCaptured(wt) {
					mustGit(t, wt.Path, "add", "-A")
					mustGit(t, wt.Path, "commit", "-m", "before the merge")
				}
				mustGit(t, repo, "pull", "--ff-only", "origin", "main")
				mustGit(t, wt.Path, "merge", "--no-edit", "main")
				return mustGit(t, repo, "rev-parse", "main")
			}
			// More of other people's work reaches main while the session is running.
			other := t.TempDir()
			mustGit(t, other, "clone", p.origin, ".")
			mustGit(t, other, "config", "user.name", "C")
			mustGit(t, other, "config", "user.email", "c@local")
			commitFile(t, other, "later.txt", "later", "someone else's later work")
			mustGit(t, other, "push", "origin", "main")

			want := p.start
			if side == "A" {
				want = mergeMain(p.repoA, a.WT)
				wantChanged(t, "on A after the merge", a.WT, sessionFiles)
			}
			report := pushed(t, releaseForMachineMove(t, a, "out", true).MoveSyncReport)
			t.Setenv("ORBIT_HOME", p.homeB)
			b := arriveOn(t, a, report, p.repoB, nil)
			p.mainUnmovedOnB(t)
			wantChanged(t, "on B", b.WT, sessionFiles)
			if got := b.WT.baseSha(); got != want {
				t.Errorf("base on B = %s, want A's %s", got, want)
			}
			if side == "B" {
				want = mergeMain(p.repoB, b.WT)
				wantChanged(t, "on B after the merge", b.WT, sessionFiles)
			}
			// A's main has not seen a merge made on B.
			back := runSessionMove(context.Background(), newSessionPool(1), SessionMoveCommand{Action: "push", MoveSyncID: "back", SessionID: a.SessionID, WorkDir: p.repoB, Branch: a.Branch})
			pushed(t, back.MoveSyncReport)
			t.Setenv("ORBIT_HOME", p.homeA)
			again := arriveOn(t, a, back, p.repoA, nil)
			wantChanged(t, "back on A", again.WT, sessionFiles)
			if got := again.WT.baseSha(); got != want {
				t.Errorf("base back on A = %s, want B's %s", got, want)
			}
		})
	}
}

func TestMachineMoveOfAPinnedSession(t *testing.T) {
	for _, known := range []bool{true, false} {
		t.Run(map[bool]string{true: "base sent", false: "base not sent"}[known], func(t *testing.T) {
			p := newMovePair(t)
			// Pinned to a project's line, which neither machine's main has.
			mustGit(t, p.repoA, "checkout", "-b", "project/line")
			commitFile(t, p.repoA, "line.txt", "line", "another task of the project")
			pin := mustGit(t, p.repoA, "rev-parse", "HEAD")
			mustGit(t, p.repoA, "checkout", "main")
			source := &SessionSource{State: sourceStatePinned, BaseSha: pin}
			a := p.session(t, source, true)
			report := pushed(t, releaseForMachineMove(t, a, "out", true).MoveSyncReport)
			t.Setenv("ORBIT_HOME", p.homeB)
			var omit []string
			if !known {
				omit = []string{"moveSyncBaseSha"}
			}
			b := arriveOn(t, a, report, p.repoB, source, omit...)
			wantChanged(t, "on B", b.WT, sessionFiles)
			restarted := &ClaimedSession{SessionID: a.SessionID, Branch: a.Branch, Source: source}
			setupWorktree(restarted, p.repoB)
			wantChanged(t, "after a restart of B", restarted.WT, sessionFiles)
			if got := restarted.WT.baseSha(); got != pin {
				t.Errorf("base = %s, want the pin %s", got, pin)
			}
		})
	}
}

// Without a usable base the new machine works it out from its own refs, as before the field existed.
func TestMachineMoveWithoutAUsableBase(t *testing.T) {
	for _, tc := range []struct{ name, base string }{
		{"a peer that does not send it", ""},
		{"not a commit ID", "main"},
		{"a commit the new machine does not have", strings.Repeat("a", 40)},
		{"a commit off the session's branch", "unrelated"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := newMovePair(t)
			a := p.session(t, nil, true)
			report := pushed(t, releaseForMachineMove(t, a, "out", true).MoveSyncReport)
			t.Setenv("ORBIT_HOME", p.homeB)
			base := tc.base
			if base == "unrelated" {
				mustGit(t, p.repoB, "checkout", "-b", "unrelated")
				commitFile(t, p.repoB, "unrelated.txt", "x", "unrelated")
				base = mustGit(t, p.repoB, "rev-parse", "HEAD")
				mustGit(t, p.repoB, "checkout", "main")
			}
			sent := map[string]any{"moveSyncRef": report.MoveSyncRef, "moveSyncSha": report.MoveSyncSha}
			if base != "" {
				sent["moveSyncBaseSha"] = base
			}
			b := arriveOn(t, a, sent, p.repoB, nil)
			if got := b.WT.baseSha(); got != p.old {
				t.Errorf("base = %s, want %s, the merge-base with B's own main", got, p.old)
			}
			if head := mustGit(t, b.WT.Path, "rev-parse", "HEAD"); head != report.MoveSyncSha {
				t.Errorf("checked out %s, want %s", head, report.MoveSyncSha)
			}
			if branchMergedInto(b.WT) {
				t.Error("reads as merged")
			}
		})
	}
}
