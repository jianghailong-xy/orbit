package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

// switched is a session that goes between machines of one workspace. B cloned it before other people's work reached
// main, and before develop and project/x moved on, so everything it compares with is behind A's.
type switched struct {
	t       *testing.T
	current bool // B's branches are brought up to date before the session arrives
	a       *ClaimedSession
	target  string // the branch its claims name to merge into, if any
	source  *SessionSource
	wt      *Worktree
	repo    string // where the session is now
	got     []string

	repoA, homeA, repoB, homeB, others, origin string
}

func newSwitched(t *testing.T, current bool) *switched {
	t.Helper()
	m := &switched{t: t, current: current, homeA: t.TempDir(), homeB: t.TempDir(), repoA: initRepo(t)}
	m.origin = moveOrigin(t, m.repoA)
	for _, branch := range []string{"develop", "project/x"} {
		m.git(m.repoA, "push", "origin", "main:refs/heads/"+branch)
	}
	m.repoB, m.others = m.clone(), m.clone()
	m.git(m.repoB, "branch", "develop", "origin/develop")
	for _, name := range []string{"other-1", "other-2"} {
		m.elsewhere("main", name)
	}
	m.git(m.repoA, "pull", "--ff-only", "origin", "main")
	return m
}

func (m *switched) git(dir string, args ...string) string {
	m.t.Helper()
	return mustGit(m.t, dir, args...)
}

func (m *switched) clone() string {
	m.t.Helper()
	repo := m.t.TempDir()
	m.git(repo, "clone", m.origin, ".")
	m.git(repo, "config", "user.name", "B")
	m.git(repo, "config", "user.email", "b@local")
	return repo
}

func (m *switched) commit(dir, name string) string {
	m.t.Helper()
	commitFile(m.t, dir, name+".txt", name, name)
	return m.git(dir, "rev-parse", "HEAD")
}

// elsewhere is someone else's commit on a branch of origin. do makes it, or it adds the file named.
func (m *switched) elsewhere(branch, name string, do ...string) {
	m.t.Helper()
	m.git(m.others, "fetch", "origin")
	m.git(m.others, "checkout", "-B", branch, "origin/"+branch)
	if len(do) == 0 {
		m.commit(m.others, name)
	} else {
		m.git(m.others, do...)
	}
	m.git(m.others, "push", "--force", "origin", branch)
}

// update brings a machine's own branches, where it has them, up to origin's.
func (m *switched) update(repo string, branches ...string) {
	m.t.Helper()
	m.git(repo, "fetch", "origin")
	on := m.git(repo, "symbolic-ref", "--short", "HEAD")
	for _, branch := range branches {
		switch {
		case !branchExists(repo, branch):
		case branch == on:
			m.git(repo, "merge", "--ff-only", "origin/"+branch)
		case gitIsAncestor(repo, branch, "origin/"+branch):
			m.git(repo, "branch", "-f", branch, "origin/"+branch)
		}
	}
}

// begin starts the session on A.
func (m *switched) begin(target string) {
	m.t.Helper()
	m.target = target
	m.a = runnerStopJob(m.t, sessionMoveID)
	m.a.WorkDir, m.a.Branch, m.a.Source = m.repoA, "orbit/machine-switch", m.source
	m.t.Setenv("ORBIT_HOME", m.homeA)
	setupWorktree(m.a, m.repoA)
	if m.a.WT == nil {
		m.t.Fatalf("no checkout: %+v", m.a.SourceRefusal)
	}
	m.repo, m.wt = m.repoA, m.a.WT
	rememberMergeTarget(m.a.SessionID, target)
	m.t.Cleanup(func() { forgetMergeTarget(sessionMoveID) })
}

func (m *switched) release() MoveSyncReport {
	m.t.Helper()
	freshenBaseSha(m.wt)
	return m.pushed(releaseForMachineMove(m.t, m.a, "out", true).MoveSyncReport)
}

// pushOn is a switch away from where the session is, once it has ended there.
func (m *switched) pushOn() MoveSyncReport {
	m.t.Helper()
	freshenBaseSha(m.wt)
	forgetMergeTarget(m.a.SessionID)
	return m.pushed(runSessionMove(context.Background(), newSessionPool(1), SessionMoveCommand{Action: "push", MoveSyncID: "on", SessionID: m.a.SessionID, WorkDir: m.repo, Branch: m.a.Branch}).MoveSyncReport)
}

func (m *switched) pushed(report MoveSyncReport) MoveSyncReport {
	m.t.Helper()
	if report.MoveSyncError != "" || report.MoveSyncSha == "" {
		m.t.Fatalf("not pushed: %+v", report)
	}
	return report
}

// arrive is both steps of a switch on the new machine: the fetch it confirms, then the first claim. Only the claim
// names the merge target.
func (m *switched) arrive(report MoveSyncReport, home, repo string) {
	m.t.Helper()
	if m.current {
		m.update(repo, "main", "develop", "project/x")
	}
	m.t.Setenv("ORBIT_HOME", home)
	forgetMergeTarget(m.a.SessionID)
	own := m.git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/main", "refs/heads/develop", "refs/heads/project")
	if res := runSessionMove(context.Background(), newSessionPool(1), SessionMoveCommand{Action: "fetch", MoveSyncID: "in", SessionID: m.a.SessionID,
		WorkDir: repo, Branch: m.a.Branch, MoveSyncRef: report.MoveSyncRef, MoveSyncSha: report.MoveSyncSha}); res.Status != "fetched" {
		m.t.Fatalf("not fetched: %+v", res)
	}
	m.repo = repo
	m.claim(report)
	if now := m.git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/main", "refs/heads/develop", "refs/heads/project"); now != own {
		m.t.Errorf("the switch moved the machine's own branches:\n%s\nto\n%s", own, now)
	}
}

func (m *switched) claim(report MoveSyncReport) {
	m.t.Helper()
	rememberMergeTarget(m.a.SessionID, m.target)
	b := claimedSessionFromReclaim(ReclaimSession{SessionID: m.a.SessionID, Branch: m.a.Branch, Source: m.source, MoveSyncRef: report.MoveSyncRef, MoveSyncSha: report.MoveSyncSha})
	settleSessionCheckout(b, setupWorktree(b, m.repo))
	if b.WT == nil {
		m.t.Fatalf("no checkout: %+v", b.SourceRefusal)
	}
	m.wt = b.WT
}

func (m *switched) note(line string) {
	m.t.Helper()
	m.t.Log("STATE " + m.t.Name() + " | " + line)
	m.got = append(m.got, line)
}

func fileNames(files string) string {
	list := strings.Fields(strings.ReplaceAll(files, ".txt", ""))
	slices.Sort(list)
	if len(list) == 0 {
		return "none"
	}
	return strings.Join(list, " ")
}

// see notes what starts from the base: the files listed, what a merge replays, and whether the work reads as merged.
func (m *switched) see(when string) {
	m.t.Helper()
	files, _ := stagedLiveDiff(m.wt, false)
	anchor := replayAnchor(m.repo, m.wt.Session, m.git(m.repo, "rev-parse", m.wt.Branch), "")
	if anchor == "" {
		anchor = "all"
	} else {
		anchor = m.git(m.repo, "log", "-1", "--format=%s", anchor)
	}
	merged := map[bool]string{true: "merged", false: "not merged"}[branchMergedInto(m.wt)]
	m.note(when + ": " + fileNames(strings.Join(changedPaths(files), " ")) + " | " + anchor + " | " + merged)
}

// restart is the session's checkout as a restarted runner finds it, with only the repository's own refs to go by.
func (m *switched) restart() {
	m.t.Helper()
	job := &ClaimedSession{SessionID: m.a.SessionID, Branch: m.a.Branch, Source: m.source}
	setupWorktree(job, m.repo)
	if job.WT == nil {
		m.t.Fatal("no checkout after a restart")
	}
	m.wt = job.WT
	m.see("restarted")
}

// merge lands the session's work, and notes the files that reach the target on origin with it.
func (m *switched) merge(target string) {
	m.t.Helper()
	tip := func() string { return m.git(m.origin, "rev-parse", "refs/heads/"+target) }
	before := tip()
	out := mergeToMain(MergeCommand{WorkDir: m.repo, Branch: m.wt.Branch, SessionID: m.a.SessionID, TargetBranch: target})
	landed := fileNames(m.git(m.origin, "diff", "--name-only", before, tip()))
	m.note("merge into " + target + ": " + out.Status + ", lands " + landed)
}

func (m *switched) all(target string) {
	m.t.Helper()
	m.see("arrived")
	m.restart()
	m.merge(target)
}

// onDevelop puts both workspaces on develop, where B lacks a commit.
func (m *switched) onDevelop() {
	m.t.Helper()
	m.elsewhere("develop", "develop")
	m.git(m.repoA, "fetch", "origin", "develop:develop")
	m.git(m.repoA, "checkout", "develop")
	m.git(m.repoB, "checkout", "develop")
}

// takesDevelop is someone else's commit on develop, taken in on B in each way git has for it.
func (m *switched) takesDevelop(how, by string) {
	m.t.Helper()
	m.onDevelop()
	m.begin("")
	m.commit(m.wt.Path, "one")
	if by == "expired" {
		m.git(m.repoA, "reflog", "expire", "--expire=now", "--all")
		m.git(m.wt.Path, "reflog", "expire", "--expire=now", "HEAD")
	}
	m.arrive(m.release(), m.homeB, m.repoB)
	m.see("arrived")
	m.elsewhere("develop", "theirs")
	from := "develop"
	if by == "FETCH_HEAD" {
		m.git(m.wt.Path, "fetch", "origin", "develop")
		from = by
	} else {
		m.update(m.repoB, "develop")
		if by != "develop" {
			from = m.git(m.repoB, "rev-parse", "develop")
		}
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
	m.merge("main")
}

// copyOfTwo is a copy of the session's second commit reaching a branch that lacks the first.
func (m *switched) copyOfTwo(two, branch string) {
	m.t.Helper()
	m.git(m.others, "fetch", m.repo, two)
	m.elsewhere(branch, "", "cherry-pick", two)
	m.update(m.repo, branch)
	m.see(branch + " has a copy of two")
	m.restart()
	m.merge(branch)
}

type moveBaseCase struct {
	name string
	run  func(m *switched)
	want []string
}

// The states a machine that is behind has to show after a switch: those of one that is up to date.
var moveBaseCases = []moveBaseCase{
	{"the reported bug", func(m *switched) {
		m.begin("")
		m.commit(m.wt.Path, "committed")
		writeTestFile(m.t, filepath.Join(m.wt.Path, "base.txt"), "edited")
		writeTestFile(m.t, filepath.Join(m.wt.Path, "new.txt"), "untracked")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.see("arrived")
		m.commit(m.wt.Path, "from-b")
		writeTestFile(m.t, filepath.Join(m.wt.Path, "pending-b.txt"), "b")
		m.see("more work")
		m.restart()
		m.arrive(m.pushOn(), m.homeA, m.repoA)
		m.see("back on A")
		m.all("main")
	}, []string{
		"arrived: base committed new | other-2 | not merged",
		"more work: base committed from-b new pending-b | other-2 | not merged",
		"restarted: base committed from-b new pending-b | other-2 | not merged",
		"back on A: base committed from-b new pending-b | other-2 | not merged",
		"arrived: base committed from-b new pending-b | other-2 | not merged",
		"restarted: base committed from-b new pending-b | other-2 | not merged",
		"merge into main: merged, lands base committed from-b new pending-b",
	}},
	{"no work yet", func(m *switched) {
		m.begin("")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.see("arrived")
		m.update(m.repoB, "main")
		m.see("B up to date")
		m.restart()
	}, []string{
		"arrived: none | all | not merged",
		"B up to date: none | all | not merged",
		"restarted: none | all | not merged",
	}},
	{"main taken in on A", func(m *switched) {
		m.begin("")
		m.commit(m.wt.Path, "one")
		m.elsewhere("main", "later")
		m.git(m.repoA, "pull", "--ff-only", "origin", "main")
		m.git(m.wt.Path, "merge", "--no-edit", "main")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.see("arrived")
		m.restart()
		m.arrive(m.pushOn(), m.homeA, m.repoA)
		m.all("main")
	}, []string{
		"arrived: one | later | not merged",
		"restarted: one | later | not merged",
		"arrived: one | later | not merged",
		"restarted: one | later | not merged",
		"merge into main: merged, lands one",
	}},
	{"main taken in on B, then back", func(m *switched) {
		m.begin("")
		m.commit(m.wt.Path, "one")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.see("arrived")
		m.elsewhere("main", "later")
		m.update(m.repoB, "main")
		m.git(m.wt.Path, "merge", "--no-edit", "main")
		m.see("took it in")
		m.arrive(m.pushOn(), m.homeA, m.repoA) // A is behind now
		m.all("main")
	}, []string{
		"arrived: one | other-2 | not merged",
		"took it in: one | later | not merged",
		"arrived: one | later | not merged",
		"restarted: one | later | not merged",
		"merge into main: merged, lands one",
	}},
	{"a pinned source", func(m *switched) {
		m.elsewhere("project/x", "line")
		m.git(m.repoA, "fetch", "origin")
		m.source = &SessionSource{State: sourceStatePinned, BaseSha: m.git(m.repoA, "rev-parse", "origin/project/x")}
		m.begin("project/x")
		m.commit(m.wt.Path, "one")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.all("project/x")
	}, []string{
		"arrived: one | line | not merged",
		"restarted: one | line | not merged",
		"merge into project/x: merged, lands one",
	}},
	{"a pinned source, claimed again after its base moved on", func(m *switched) {
		m.elsewhere("project/x", "line")
		m.git(m.repoA, "fetch", "origin")
		m.source = &SessionSource{State: sourceStatePinned, BaseSha: m.git(m.repoA, "rev-parse", "origin/project/x")}
		m.begin("")
		m.commit(m.wt.Path, "one")
		r := m.release()
		m.arrive(r, m.homeB, m.repoB)
		m.elsewhere("main", "", "merge", "--no-edit", "origin/project/x")
		m.update(m.repoB, "main")
		m.git(m.wt.Path, "merge", "--no-edit", "main")
		m.see("took main in")
		m.git(m.repoB, "checkout", "develop")
		m.claim(r)
		m.see("claimed again")
		m.restart()
	}, []string{
		"took main in: one | Merge remote-tracking branch 'origin/project/x' | not merged",
		"claimed again: one other-1 other-2 | Merge remote-tracking branch 'origin/project/x' | not merged",
		"restarted: one | Merge remote-tracking branch 'origin/project/x' | not merged",
	}},
	{"on to a third machine", func(m *switched) {
		repoC := m.clone()
		m.git(repoC, "reset", "--hard", "HEAD~2")
		m.git(repoC, "update-ref", "refs/remotes/origin/main", "HEAD")
		m.begin("")
		m.commit(m.wt.Path, "one")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.see("arrived")
		m.arrive(m.pushOn(), m.t.TempDir(), repoC)
		m.all("main")
	}, []string{
		"arrived: one | other-2 | not merged",
		"arrived: one | other-2 | not merged",
		"restarted: one | other-2 | not merged",
		"merge into main: merged, lands one",
	}},
	// The note on revision 1.
	{"1.1 A's develop holds one", func(m *switched) {
		m.git(m.repoA, "checkout", "-b", "develop")
		m.begin("")
		m.commit(m.wt.Path, "one")
		m.git(m.repoA, "merge", "--ff-only", m.a.Branch)
		m.commit(m.wt.Path, "two")
		r := m.release()
		m.arrive(r, m.homeB, m.repoB)
		m.see("arrived")
		m.copyOfTwo(r.MoveSyncSha, "main")
	}, []string{
		"arrived: one two | other-2 | not merged",
		"main has a copy of two: one two | other-2 | not merged",
		"restarted: one two | other-2 | not merged",
		"merge into main: merged, lands one",
	}},
	{"1.2 B merges a newer develop", func(m *switched) { m.takesDevelop("merge", "develop") }, []string{
		"arrived: one | develop | not merged",
		"took it in: one | theirs | not merged",
		"restarted: one | theirs | not merged",
		"more work: one two | theirs | not merged",
		"merge into main: merged, lands one two",
	}},
	{"1.2 B rebases on a newer develop", func(m *switched) { m.takesDevelop("rebase", "develop") }, []string{
		"arrived: one | develop | not merged",
		"took it in: one | theirs | not merged",
		"restarted: one | theirs | not merged",
		"more work: one two | theirs | not merged",
		"merge into main: merged, lands one two",
	}},
	// The note on revision 2.
	{"2.1 A's main holds one, not pushed", func(m *switched) {
		m.begin("")
		m.commit(m.wt.Path, "one")
		m.git(m.repoA, "merge", "--ff-only", m.a.Branch)
		m.commit(m.wt.Path, "two")
		r := m.release()
		m.arrive(r, m.homeB, m.repoB)
		m.see("arrived")
		m.copyOfTwo(r.MoveSyncSha, "main")
	}, []string{
		"arrived: one two | other-2 | not merged",
		"main has a copy of two: one two | other-2 | not merged",
		"restarted: one two | other-2 | not merged",
		"merge into main: merged, lands one",
	}},
	{"2.2 rebased on a develop with a copy of one", func(m *switched) {
		m.onDevelop()
		m.begin("")
		one := m.commit(m.wt.Path, "one")
		m.commit(m.repoA, "theirs")
		m.git(m.repoA, "cherry-pick", one)
		m.git(m.repoA, "push", "origin", "develop")
		m.commit(m.wt.Path, "two")
		m.git(m.wt.Path, "rebase", "develop")
		m.git(m.repoB, "checkout", "main")
		r := m.release()
		m.arrive(r, m.homeB, m.repoB)
		m.see("arrived")
		m.copyOfTwo(r.MoveSyncSha, "main")
	}, []string{
		"arrived: develop one theirs two | base | not merged",
		"main has a copy of two: develop one theirs two | base | not merged",
		"restarted: develop one theirs two | base | not merged",
		"merge into main: merged, lands develop one theirs",
	}},
	{"2.3 a branch cut from an earlier one, A's checkout made again", func(m *switched) {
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
		m.see("arrived")
		m.copyOfTwo(r.MoveSyncSha, "main")
	}, []string{
		"arrived: one two | other-2 | not merged",
		"main has a copy of two: one two | other-2 | not merged",
		"restarted: one two | other-2 | not merged",
		"merge into main: merged, lands one",
	}},
	{"2.4 on from a develop that holds one", func(m *switched) {
		m.begin("")
		m.commit(m.wt.Path, "one")
		m.git(m.repoA, "push", "--force", "origin", m.a.Branch+":refs/heads/develop")
		m.commit(m.wt.Path, "two")
		m.git(m.repoB, "checkout", "develop")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.see("arrived")
		repoC := m.clone()
		m.git(repoC, "reset", "--hard", "HEAD~2")
		m.git(repoC, "update-ref", "refs/remotes/origin/main", "HEAD")
		r := m.pushOn()
		m.arrive(r, m.t.TempDir(), repoC)
		m.see("on C")
		m.copyOfTwo(r.MoveSyncSha, "main")
	}, []string{
		"arrived: two | one | not merged",
		"on C: one two | other-2 | not merged",
		"main has a copy of two: one two | other-2 | not merged",
		"restarted: one two | other-2 | not merged",
		"merge into main: merged, lands one",
	}},
	{"2.5 B merges develop by its SHA", func(m *switched) { m.takesDevelop("merge", "sha") }, []string{
		"arrived: one | develop | not merged",
		"took it in: one | theirs | not merged",
		"restarted: one | theirs | not merged",
		"more work: one two | theirs | not merged",
		"merge into main: merged, lands one two",
	}},
	{"2.5 B rebases on develop by its SHA", func(m *switched) { m.takesDevelop("rebase", "sha") }, []string{
		"arrived: one | develop | not merged",
		"took it in: one | theirs | not merged",
		"restarted: one | theirs | not merged",
		"more work: one two | theirs | not merged",
		"merge into main: merged, lands one two",
	}},
	{"2.5 B merges FETCH_HEAD", func(m *switched) { m.takesDevelop("merge", "FETCH_HEAD") }, []string{
		"arrived: one | develop | not merged",
		"took it in: one theirs | develop | not merged",
		"restarted: one theirs | develop | not merged",
		"more work: one theirs two | develop | not merged",
		"merge into main: merged, lands one theirs two",
	}},
	{"2.5 B rebases on FETCH_HEAD", func(m *switched) { m.takesDevelop("rebase", "FETCH_HEAD") }, []string{
		"arrived: one | develop | not merged",
		"took it in: one theirs | develop | not merged",
		"restarted: one theirs | develop | not merged",
		"more work: one theirs two | develop | not merged",
		"merge into main: merged, lands one theirs two",
	}},
	{"2.5 B merges develop, A's reflogs expired", func(m *switched) { m.takesDevelop("merge", "expired") }, []string{
		"arrived: one | develop | not merged",
		"took it in: one | theirs | not merged",
		"restarted: one | theirs | not merged",
		"more work: one two | theirs | not merged",
		"merge into main: merged, lands one two",
	}},
	{"2.5 B rebases on develop, A's reflogs expired", func(m *switched) { m.takesDevelop("rebase", "expired") }, []string{
		"arrived: one | develop | not merged",
		"took it in: one | theirs | not merged",
		"restarted: one | theirs | not merged",
		"more work: one two | theirs | not merged",
		"merge into main: merged, lands one two",
	}},
	// The note on revision 3.
	{"3.1 origin's main was reset below one", func(m *switched) {
		m.begin("")
		m.commit(m.wt.Path, "one")
		m.git(m.repoA, "merge", "--ff-only", m.a.Branch)
		m.git(m.repoA, "push", "origin", "main")
		m.commit(m.wt.Path, "two")
		m.elsewhere("main", "", "reset", "--hard", "HEAD~1")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.all("main")
	}, []string{
		"arrived: one two | other-2 | not merged",
		"restarted: one two | other-2 | not merged",
		"merge into main: merged, lands one two",
	}},
	{"3.2 one is in main, merged into a develop without it", func(m *switched) {
		m.begin("")
		m.commit(m.wt.Path, "one")
		m.git(m.repoA, "merge", "--ff-only", m.a.Branch)
		m.git(m.repoA, "push", "origin", "main")
		m.commit(m.wt.Path, "two")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.all("develop")
	}, []string{
		"arrived: two | one | not merged",
		"restarted: two | one | not merged",
		"merge into develop: merged, lands two",
	}},
	{"3.3 fast-forwarded to main, no commits since", func(m *switched) {
		m.begin("")
		m.elsewhere("main", "later")
		m.git(m.repoA, "pull", "--ff-only", "origin", "main")
		m.git(m.wt.Path, "merge", "--ff-only", "main")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.see("arrived")
		m.restart()
	}, []string{
		"arrived: none | all | not merged",
		"restarted: none | all | not merged",
	}},
	{"3.3 rebased onto main, no commits since", func(m *switched) {
		m.begin("")
		one := m.commit(m.wt.Path, "one")
		m.git(m.others, "fetch", m.repoA, m.a.Branch)
		m.elsewhere("main", "later")
		m.elsewhere("main", "", "cherry-pick", one)
		m.git(m.repoA, "pull", "--ff-only", "origin", "main")
		m.git(m.wt.Path, "rebase", "main")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.see("arrived")
		m.restart()
	}, []string{
		"arrived: none | all | not merged",
		"restarted: none | all | not merged",
	}},
	{"3.4 target develop, taken in on A", func(m *switched) {
		m.begin("develop")
		m.commit(m.wt.Path, "one")
		m.elsewhere("develop", "develop")
		m.git(m.repoA, "fetch", "origin")
		m.git(m.wt.Path, "merge", "--no-edit", "origin/develop")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.all("develop")
	}, []string{
		"arrived: develop one | other-2 | not merged",
		"restarted: develop one | other-2 | not merged",
		"merge into develop: merged, lands one",
	}},
	{"3.4 target develop with main in it, taken in on A", func(m *switched) {
		m.begin("develop")
		m.commit(m.wt.Path, "one")
		m.elsewhere("develop", "", "merge", "--no-edit", "origin/main")
		m.elsewhere("develop", "develop")
		m.git(m.repoA, "fetch", "origin")
		m.git(m.wt.Path, "merge", "--no-edit", "origin/develop")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.all("develop")
	}, []string{
		"arrived: one | develop | not merged",
		"restarted: one | develop | not merged",
		"merge into develop: merged, lands one",
	}},
	{"3.5 cut from a feature that reached main, main taken in", func(m *switched) {
		m.git(m.repoA, "checkout", "-b", "feature")
		m.commit(m.repoA, "feature")
		m.begin("")
		m.commit(m.wt.Path, "one")
		m.git(m.repoA, "push", "origin", "feature")
		m.elsewhere("main", "later")
		m.elsewhere("main", "", "merge", "--no-edit", "origin/feature")
		m.git(m.repoA, "fetch", "origin")
		m.git(m.wt.Path, "merge", "--no-edit", "origin/main")
		m.arrive(m.release(), m.homeB, m.repoB)
		m.all("main")
	}, []string{
		"arrived: one | Merge remote-tracking branch 'origin/feature' | not merged",
		"restarted: one | Merge remote-tracking branch 'origin/feature' | not merged",
		"merge into main: merged, lands one",
	}},
	{"3.6 claimed again on another branch, its base moved on", func(m *switched) {
		m.begin("")
		m.commit(m.wt.Path, "one")
		r := m.release()
		m.arrive(r, m.homeB, m.repoB)
		m.elsewhere("main", "later")
		m.update(m.repoB, "main")
		m.git(m.wt.Path, "merge", "--no-edit", "main")
		m.see("took main in")
		m.git(m.repoB, "checkout", "develop")
		m.claim(r)
		m.see("claimed again")
		m.restart()
	}, []string{
		"took main in: one | later | not merged",
		"claimed again: one | later | not merged",
		"restarted: one | later | not merged",
	}},
}

// A new machine that is behind lists, replays and judges a switched session as one that is up to date does.
func TestMachineMoveToAMachineThatIsBehind(t *testing.T) {
	for _, tc := range moveBaseCases {
		for _, b := range []string{"current", "behind"} {
			t.Run(tc.name+"/B "+b, func(t *testing.T) {
				m := newSwitched(t, b == "current")
				tc.run(m)
				if got, want := strings.Join(m.got, "\n"), strings.Join(tc.want, "\n"); got != want {
					t.Errorf("got:\n%s\nwant:\n%s", got, want)
				}
			})
		}
	}
}

// Where origin can't say where the branch is, or this machine's has commits of its own, the switch still succeeds, and
// the base is worked out from what the machine has.
func TestMachineMoveWithoutOriginsBranch(t *testing.T) {
	const want = "arrived: one other-1 other-2 | base | not merged\nrestarted: one other-1 other-2 | base | not merged"
	hangs := func(m *switched) {
		was := moveBaseFetchTimeout
		moveBaseFetchTimeout = time.Second
		m.t.Cleanup(func() { moveBaseFetchTimeout = was })
		m.laterFetches("exec sleep 300")
	}
	for _, tc := range []struct {
		name   string
		target string
		set    func(m *switched)
	}{
		{"origin has no such branch", "", func(m *switched) { m.git(m.repoB, "checkout", "-b", "only-here") }},
		{"origin's branch was deleted", "", func(m *switched) {
			m.git(m.repoB, "checkout", "develop")
			m.git(m.origin, "branch", "-D", "develop")
		}},
		{"the workspace has no branch checked out", "", func(m *switched) { m.git(m.repoB, "checkout", "--detach") }},
		{"its main has a commit origin lacks", "", func(m *switched) { m.commit(m.repoB, "only-here") }},
		{"the fetch fails", "", func(m *switched) { m.laterFetches("exit 1") }},
		{"the fetch hangs", "", hangs},
		{"the merge target's fetch fails", "develop", func(m *switched) { m.laterFetches("exit 1") }},
		{"the merge target's fetch hangs", "develop", hangs},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newSwitched(t, false)
			m.begin(tc.target)
			m.commit(m.wt.Path, "one")
			r := m.release()
			tc.set(m)
			before := time.Now()
			m.arrive(r, m.homeB, m.repoB)
			took := time.Since(before)
			m.see("arrived")
			m.restart()
			t.Logf("the switch took %s", took.Round(time.Millisecond))
			if took > 30*time.Second {
				t.Errorf("the switch took %s", took)
			}
			if got := strings.Join(m.got, "\n"); got != want {
				t.Errorf("got:\n%s\nwant:\n%s", got, want)
			}
		})
	}
}

// laterFetches has B's origin answer the fetch of the session's branch, and run a command for each one after it.
func (m *switched) laterFetches(do string) {
	m.t.Helper()
	if runtime.GOOS == "windows" {
		m.t.Skip("needs a shell script as origin's upload-pack")
	}
	script := filepath.Join(m.t.TempDir(), "upload-pack")
	writeTestFile(m.t, script, "#!/bin/sh\nif [ -e \"$0.once\" ]; then echo again >>\"$0.later\"; "+do+"; fi\ntouch \"$0.once\"\nexec git-upload-pack \"$@\"\n")
	if err := os.Chmod(script, 0o755); err != nil {
		m.t.Fatal(err)
	}
	m.git(m.repoB, "config", "remote.origin.uploadpack", script)
	m.t.Cleanup(func() {
		if !fileExists(script + ".later") {
			m.t.Error("no second fetch was tried")
		}
	})
}
