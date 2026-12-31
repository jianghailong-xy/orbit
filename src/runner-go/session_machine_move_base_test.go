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

// switched is one switch of a session whose base is not simply where main was.
type switched struct {
	movePair
	t    *testing.T
	a    *ClaimedSession
	repo string // where the session is now
	wt   *Worktree
	got  []string
}

func newSwitched(t *testing.T) *switched { return &switched{movePair: newMovePair(t), t: t} }

func (m *switched) git(dir string, args ...string) string {
	m.t.Helper()
	return mustGit(m.t, dir, args...)
}

func (m *switched) commit(dir, name string) string {
	m.t.Helper()
	commitFile(m.t, dir, name+".txt", name, name)
	return m.git(dir, "rev-parse", "HEAD")
}

// begin starts the session on A. target is the branch its claims name to merge into, if any.
func (m *switched) begin(target string) {
	m.t.Helper()
	m.a = m.session(m.t, nil, false)
	m.repo, m.wt = m.repoA, m.a.WT
	rememberMergeTarget(m.a.SessionID, target)
	m.t.Cleanup(func() { forgetMergeTarget(m.a.SessionID) })
}

func (m *switched) release() MoveSyncReport {
	m.t.Helper()
	freshenBaseSha(m.wt)
	return pushed(m.t, releaseForMachineMove(m.t, m.a, "out", true).MoveSyncReport)
}

func (m *switched) arrive(report any, home, repo string, omit ...string) {
	m.t.Helper()
	m.t.Setenv("ORBIT_HOME", home)
	m.repo, m.wt = repo, arriveOn(m.t, m.a, report, repo, nil, omit...).WT
}

// pushOn is a switch away from where the session is, once it has ended there. Only the server knows its target then.
func (m *switched) pushOn() MoveSyncReport {
	m.t.Helper()
	freshenBaseSha(m.wt)
	target := mergeTargetFor(m.a.SessionID)
	forgetMergeTarget(m.a.SessionID)
	defer rememberMergeTarget(m.a.SessionID, target)
	var cmd SessionMoveCommand
	relayMove(m.t, nil, map[string]any{"action": "push", "moveSyncId": "on", "sessionId": m.a.SessionID, "workDir": m.repo, "branch": m.a.Branch, "mergeTarget": target}, &cmd)
	return pushed(m.t, runSessionMove(context.Background(), newSessionPool(1), cmd).MoveSyncReport)
}

// see records what starts from the base: the files listed, what a merge replays, and whether the work reads as merged.
func (m *switched) see(when string) {
	m.t.Helper()
	files, _ := stagedLiveDiff(m.wt, false)
	paths := changedPaths(files)
	slices.Sort(paths)
	anchor := replayAnchor(m.repo, m.wt.Session, m.git(m.repo, "rev-parse", m.wt.Branch), "")
	if anchor == "" {
		anchor = "all"
	} else {
		anchor = m.git(m.repo, "log", "-1", "--format=%s", anchor)
	}
	merged := map[bool]string{true: "merged", false: "not merged"}[branchMergedInto(m.wt)]
	line := when + ": " + strings.ReplaceAll(strings.Join(paths, " "), ".txt", "") + " | " + anchor + " | " + merged
	m.t.Log("STATE " + m.t.Name() + " | " + line)
	m.got = append(m.got, line)
}

// seeAll is that on arrival, once the branch named has a copy of commit (if any), and after a restart.
func (m *switched) seeAll(branch, commit string) {
	m.t.Helper()
	m.see("arrived")
	if commit != "" {
		on := m.git(m.repo, "symbolic-ref", "--short", "HEAD")
		m.git(m.repo, "checkout", branch)
		m.git(m.repo, "cherry-pick", commit)
		m.git(m.repo, "checkout", on)
		m.see(branch + " has a copy of two")
	}
	m.restart()
}

func (m *switched) restart() {
	m.t.Helper()
	m.wt = restartOf(m.t, m.a, m.repo)
	m.see("restarted")
}

// Where the base is not simply where main was, a switch may do no worse than the runners before it that sent none.
func TestMachineMoveIsNoWorseThanWithoutABase(t *testing.T) {
	const start = "someone else's other-3.txt" // where the session began
	catchUp := func(m *switched) { m.git(m.repoB, "pull", "--ff-only", "origin", "main") }
	landedInMainOnly := func(m *switched, leave func() MoveSyncReport) {
		m.git(m.repoA, "push", "origin", "main:refs/heads/develop")
		m.git(m.repoB, "fetch", "origin", "develop:develop")
		m.begin("develop")
		m.commit(m.wt.Path, "one")
		m.git(m.repoA, "merge", "--ff-only", m.a.Branch)
		m.git(m.repoA, "push", "origin", "main")
		m.commit(m.wt.Path, "two")
		r := leave()
		m.arrive(r, m.homeB, m.repoB)
		m.seeAll("develop", r.MoveSyncSha)
	}
	for _, tc := range []struct {
		name string
		run  func(m *switched)
		want []string
	}{
		{"A's develop holds the first commit", func(m *switched) {
			catchUp(m)
			m.git(m.repoA, "checkout", "-b", "develop")
			m.begin("")
			m.commit(m.wt.Path, "one")
			m.git(m.repoA, "merge", "--ff-only", m.a.Branch)
			m.commit(m.wt.Path, "two")
			r := m.release()
			m.arrive(r, m.homeB, m.repoB)
			m.seeAll("main", r.MoveSyncSha)
		}, []string{
			"arrived: one two | " + start + " | not merged",
			"main has a copy of two: one two | " + start + " | not merged",
			"restarted: one two | " + start + " | not merged",
		}},
		{"A's main holds the first commit, not pushed", func(m *switched) {
			catchUp(m)
			m.begin("")
			m.commit(m.wt.Path, "one")
			m.git(m.repoA, "merge", "--ff-only", m.a.Branch)
			m.commit(m.wt.Path, "two")
			r := m.release()
			m.arrive(r, m.homeB, m.repoB)
			m.seeAll("main", r.MoveSyncSha)
		}, []string{
			"arrived: one two | " + start + " | not merged",
			"main has a copy of two: one two | " + start + " | not merged",
			"restarted: one two | " + start + " | not merged",
		}},
		{"rebased onto a develop with a copy of the first commit", func(m *switched) {
			catchUp(m)
			m.git(m.repoA, "checkout", "-b", "develop")
			m.begin("")
			one := m.commit(m.wt.Path, "one")
			m.commit(m.repoA, "theirs")
			m.git(m.repoA, "cherry-pick", one)
			m.commit(m.wt.Path, "two")
			m.git(m.wt.Path, "rebase", "develop")
			r := m.release()
			m.arrive(r, m.homeB, m.repoB)
			m.seeAll("main", r.MoveSyncSha)
		}, []string{
			"arrived: one theirs two | " + start + " | not merged",
			"main has a copy of two: one theirs two | " + start + " | not merged",
			"restarted: one theirs two | " + start + " | not merged",
		}},
		{"on a branch cut from an earlier one, checkout made again", func(m *switched) {
			catchUp(m)
			m.git(m.repoA, "checkout", "-b", "develop")
			m.begin("")
			m.commit(m.wt.Path, "one")
			m.git(m.repoA, "merge", "--ff-only", m.a.Branch)
			m.git(m.wt.Path, "checkout", "-b", "next")
			m.a.Branch, m.wt.Branch = "next", "next"
			m.commit(m.wt.Path, "two")
			freshenBaseSha(m.wt)
			m.git(m.repoA, "worktree", "remove", "--force", m.wt.Path)
			m.git(m.repoA, "worktree", "add", m.wt.Path, "next")
			r := m.release()
			m.arrive(r, m.homeB, m.repoB)
			m.seeAll("main", r.MoveSyncSha)
		}, []string{
			"arrived: one two | " + start + " | not merged",
			"main has a copy of two: one two | " + start + " | not merged",
			"restarted: one two | " + start + " | not merged",
		}},
		{"on to a third machine from a develop holding the first commit", func(m *switched) {
			m.begin("")
			m.commit(m.wt.Path, "one")
			m.git(m.repoA, "push", "origin", m.a.Branch+":refs/heads/develop")
			m.commit(m.wt.Path, "two")
			r := m.release()
			m.git(m.repoB, "fetch", "origin", "develop:develop")
			m.git(m.repoB, "checkout", "develop")
			m.arrive(r, m.homeB, m.repoB, "moveSyncBaseSha")
			on := m.pushOn()
			repoC := m.t.TempDir()
			m.git(repoC, "clone", m.origin, ".")
			m.git(repoC, "config", "user.name", "C")
			m.git(repoC, "config", "user.email", "c@local")
			m.arrive(on, m.t.TempDir(), repoC)
			m.seeAll("main", on.MoveSyncSha)
		}, []string{
			"arrived: one two | " + start + " | not merged",
			"main has a copy of two: one two | " + start + " | not merged",
			"restarted: one two | " + start + " | not merged",
		}},
		{"B's develop holds the first commit", func(m *switched) {
			m.begin("")
			m.commit(m.wt.Path, "one")
			m.git(m.repoA, "push", "origin", m.a.Branch+":refs/heads/develop")
			m.commit(m.wt.Path, "two")
			r := m.release()
			catchUp(m)
			m.git(m.repoB, "fetch", "origin", "develop:develop")
			m.git(m.repoB, "checkout", "develop")
			m.arrive(r, m.homeB, m.repoB)
			m.seeAll("main", r.MoveSyncSha)
		}, []string{
			"arrived: two | one | not merged",
			"main has a copy of two: two | one | merged",
			"restarted: two | one | merged",
		}},
		{"the first commit is in a target B does not have", func(m *switched) {
			catchUp(m)
			m.git(m.repoA, "checkout", "-b", "project/x")
			m.begin("project/x")
			m.commit(m.wt.Path, "one")
			m.git(m.repoA, "merge", "--ff-only", m.a.Branch)
			m.git(m.repoA, "push", "origin", "project/x")
			m.commit(m.wt.Path, "two")
			r := m.release()
			m.arrive(r, m.homeB, m.repoB)
			m.seeAll("main", r.MoveSyncSha)
		}, []string{
			"arrived: one two | " + start + " | not merged",
			"main has a copy of two: one two | " + start + " | not merged",
			"restarted: one two | " + start + " | not merged",
		}},
		{"the first commit is in main, not in the target", func(m *switched) { landedInMainOnly(m, m.release) }, []string{
			"arrived: one two | " + start + " | not merged",
			"develop has a copy of two: one two | " + start + " | not merged",
			"restarted: one two | " + start + " | not merged",
		}},
		{"the first commit is in main, not in the target, and the session has ended", func(m *switched) { landedInMainOnly(m, m.pushOn) }, []string{
			"arrived: one two | " + start + " | not merged",
			"develop has a copy of two: one two | " + start + " | not merged",
			"restarted: one two | " + start + " | not merged",
		}},
		{"back on A, whose develop start was not sent", func(m *switched) {
			m.git(m.repoA, "checkout", "-b", "develop")
			m.commit(m.repoA, "theirs")
			m.begin("")
			m.commit(m.wt.Path, "one")
			m.arrive(m.release(), m.homeB, m.repoB)
			m.commit(m.wt.Path, "two")
			m.git(m.repoA, "checkout", "main")
			m.arrive(m.pushOn(), m.homeA, m.repoA)
			m.seeAll("", "")
		}, []string{
			"arrived: one two | theirs | not merged",
			"restarted: one two | theirs | not merged",
		}},
		{"B is on a develop without the session's start, taken in on A", func(m *switched) {
			m.git(m.repoB, "checkout", "-b", "develop")
			m.commit(m.repoB, "theirs")
			m.git(m.repoB, "push", "origin", "develop")
			m.git(m.repoA, "fetch", "origin")
			m.begin("")
			m.commit(m.wt.Path, "one")
			m.git(m.wt.Path, "merge", "--no-edit", "origin/develop")
			m.arrive(m.release(), m.homeB, m.repoB)
			m.seeAll("", "")
		}, []string{
			"arrived: one other-1 other-2 other-3 | theirs | not merged",
			"restarted: one other-1 other-2 other-3 | theirs | not merged",
		}},
		{"B is on a develop without the session's start, taken in on B", func(m *switched) {
			m.git(m.repoB, "checkout", "-b", "develop")
			m.begin("")
			m.commit(m.wt.Path, "one")
			m.arrive(m.release(), m.homeB, m.repoB)
			m.see("arrived")
			m.commit(m.repoB, "theirs")
			m.git(m.wt.Path, "merge", "--no-edit", "develop")
			m.see("took it in")
			m.restart()
		}, []string{
			"arrived: one other-1 other-2 other-3 | base | not merged",
			"took it in: one other-1 other-2 other-3 | theirs | not merged",
			"restarted: one other-1 other-2 other-3 | theirs | not merged",
		}},
		{"back on A, whose develop start was not sent, main taken in on B", func(m *switched) {
			m.git(m.repoA, "checkout", "-b", "develop", m.old)
			m.commit(m.repoA, "theirs")
			m.begin("")
			m.commit(m.wt.Path, "one")
			m.arrive(m.release(), m.homeB, m.repoB)
			catchUp(m)
			m.git(m.wt.Path, "merge", "--no-edit", "main")
			m.arrive(m.pushOn(), m.homeA, m.repoA)
			m.seeAll("", "")
		}, []string{
			"arrived: one other-1 other-2 other-3 | theirs | not merged",
			"restarted: one other-1 other-2 other-3 | theirs | not merged",
		}},
		{"claimed again after its base moved on", func(m *switched) {
			m.begin("")
			m.commit(m.wt.Path, "one")
			r := m.release()
			m.arrive(r, m.homeB, m.repoB)
			catchUp(m)
			m.commit(m.repoB, "theirs")
			m.git(m.wt.Path, "merge", "--no-edit", "main")
			m.see("merged main in")
			var claim ReclaimSession
			relayMove(m.t, r, map[string]any{"sessionId": m.a.SessionID, "branch": m.a.Branch}, &claim)
			b := claimedSessionFromReclaim(claim)
			settleSessionCheckout(b, setupWorktree(b, m.repoB))
			m.wt = b.WT
			m.see("claimed again")
			m.restart()
		}, []string{
			"merged main in: one | theirs | not merged",
			"claimed again: one | theirs | not merged",
			"restarted: one | theirs | not merged",
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newSwitched(t)
			tc.run(m)
			wantStates(t, m.got, tc.want)
		})
	}
	// Someone else's commit on develop, taken in on B in each way git has for it.
	for _, how := range []string{"merge", "rebase"} {
		for _, by := range []string{"develop", "its SHA", "FETCH_HEAD", "its SHA, A's reflogs expired"} {
			t.Run(how+" of "+by, func(t *testing.T) {
				m := newSwitched(t)
				m.git(m.repoA, "checkout", "-b", "develop")
				m.commit(m.repoA, "develop")
				m.git(m.repoA, "push", "origin", "develop")
				m.git(m.repoB, "fetch", "origin", "develop:develop")
				m.git(m.repoB, "checkout", "develop")
				m.begin("")
				m.commit(m.wt.Path, "one")
				if strings.HasSuffix(by, "expired") {
					m.git(m.repoA, "reflog", "expire", "--expire=now", "--all")
					m.git(m.wt.Path, "reflog", "expire", "--expire=now", "HEAD")
				}
				m.arrive(m.release(), m.homeB, m.repoB)
				m.see("arrived")
				theirs := m.commit(m.repoB, "theirs")
				from := map[string]string{"develop": "develop", "FETCH_HEAD": "FETCH_HEAD"}[by]
				if from == "" {
					from = theirs
				}
				if by == "FETCH_HEAD" {
					m.git(m.repoB, "push", "origin", "develop")
					m.git(m.wt.Path, "fetch", "origin", "develop")
				}
				if how == "merge" {
					m.git(m.wt.Path, "merge", "--no-edit", from)
				} else {
					m.git(m.wt.Path, "rebase", from)
				}
				m.see("took it in")
				m.restart()
				m.commit(m.wt.Path, "two")
				m.see("more work")
				wantStates(t, m.got, []string{
					"arrived: one | develop | not merged",
					"took it in: one | theirs | not merged",
					"restarted: one | theirs | not merged",
					"more work: one two | theirs | not merged",
				})
			})
		}
	}
}

func wantStates(t *testing.T, got, want []string) {
	t.Helper()
	if g, w := strings.Join(got, "\n"), strings.Join(want, "\n"); g != w {
		t.Errorf("got:\n%s\nwant:\n%s", g, w)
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
