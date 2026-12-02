package main

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// No identity anywhere: the isolated global config names nobody and forbids git's guess, and the
// repository's own config names nobody either. None of these run in parallel (t.Setenv).
const noIdentityGlobalConfig = "[user]\n\tuseConfigOnly = true\n[commit]\n\tgpgSign = false\n"

func dropRepoIdentity(t *testing.T, repo string) {
	t.Helper()
	mustGit(t, repo, "config", "--unset", "user.name")
	mustGit(t, repo, "config", "--unset", "user.email")
	if !gitIdentityMissing(repo) {
		t.Fatal("the repository still has a git identity")
	}
}

// repoWrites is everything a refused write must leave as it was: every commit object in the
// repository (reachable or not), every ref, every worktree's HEAD, and the bytes of the repository's
// .git/config and of the global config.
type repoWrites struct{ commits, refs, worktrees, config, global string }

func readRepoWrites(t *testing.T, repo, globalPath string) repoWrites {
	t.Helper()
	objects := strings.Split(mustGit(t, repo, "cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)"), "\n")
	var commits []string
	for _, o := range objects {
		if strings.HasPrefix(o, "commit ") {
			commits = append(commits, o)
		}
	}
	sort.Strings(commits)
	common := mustGit(t, repo, "rev-parse", "--path-format=absolute", "--git-common-dir")
	return repoWrites{
		commits:   strings.Join(commits, "\n"),
		refs:      mustGit(t, repo, "for-each-ref", "--format=%(refname) %(objectname)"),
		worktrees: mustGit(t, repo, "worktree", "list", "--porcelain"),
		config:    readFileString(t, filepath.Join(common, "config")),
		global:    readFileString(t, globalPath),
	}
}

// identityRefusal is what one write path answered: its code (the shared one, or "" when it reported
// none) and the repository it named.
type identityRefusal struct{ code, root string }

func refusalOf(t *testing.T, err error) identityRefusal {
	t.Helper()
	ie := asGitIdentityError(err)
	if ie == nil {
		t.Fatalf("error %v is not a missing git identity", err)
	}
	return identityRefusal{gitIdentityMissingCode, ie.Root}
}

// identityWorld is one write path's setup: the repository it writes, and the write itself.
type identityWorld struct {
	repo  string
	write func(t *testing.T) identityRefusal
}

// sessionWorld is a repository with a session worktree under worktreesDir() holding uncommitted work.
func sessionWorld(t *testing.T) (string, *Worktree) {
	t.Helper()
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := realRepo(t)
	wt := &Worktree{Path: filepath.Join(worktreesDir(), "identity"), RepoDir: repo,
		Branch: "orbit/identity", Session: "identity", BaseSha: headSha(repo)}
	mustGit(t, repo, "worktree", "add", "-b", wt.Branch, wt.Path)
	if err := os.WriteFile(filepath.Join(wt.Path, "work.txt"), []byte("the session's work\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return repo, wt
}

// branchWorld is a repository whose session branch carries a commit main does not, and main a commit
// the branch does not: a merge or replay has something to write.
func branchWorld(t *testing.T) (repo, base, source string) {
	t.Helper()
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo = realRepo(t)
	base = headSha(repo)
	mustGit(t, repo, "checkout", "-q", "-b", "orbit/identity")
	commitFile(t, repo, "work.txt", "the session's work\n", "session work")
	source = headSha(repo)
	mustGit(t, repo, "checkout", "-q", "main")
	commitFile(t, repo, "other.txt", "main advanced\n", "advance main")
	return repo, base, source
}

func mainCheckoutWorld(t *testing.T, cmd func(t *testing.T, repo string) MainCheckoutActionCommand) identityWorld {
	t.Helper()
	f := newMoveFixture(t)
	mcWrite(t, f.repo, "a.txt", "one\nTWO\nthree\n")
	mcWrite(t, f.repo, "loose.txt", "untracked\n")
	c := cmd(t, f.repo)
	return identityWorld{repo: f.repo, write: func(t *testing.T) identityRefusal {
		res, err := runMainCheckoutAction(c, mainCheckoutDeps{owns: ownsOnly(f.repo), turnRunning: func(string) bool { return false }})
		if err != nil {
			t.Fatal(err)
		}
		if res.Status != mainCheckoutRefused || res.RequestID != c.RequestID || res.Kind != c.Kind || res.FinishedAt == "" {
			t.Fatalf("result %+v", res)
		}
		return identityRefusal{res.Code, res.Root}
	}}
}

var identityWritePaths = []struct {
	name  string
	world func(t *testing.T) identityWorld
}{
	{"rescue branch", func(t *testing.T) identityWorld {
		repo := realRepo(t)
		mcWrite(t, repo, "base.txt", "changed\n")
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			_, err := rescueWorkingTree(repo, inspectRepoRoot(repo))
			return refusalOf(t, err)
		}}
	}},
	{"clean up checkout", func(t *testing.T) identityWorld {
		repo := realRepo(t)
		mcWrite(t, repo, "base.txt", "changed\n")
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			out := cleanupRepoRoot(repo, nil)
			if out.Status != "failed" || !strings.Contains(out.Message, repo) {
				t.Fatalf("cleanup %+v", out)
			}
			return identityRefusal{out.Code, repo}
		}}
	}},
	{"main checkout move", func(t *testing.T) identityWorld {
		var f *moveFixture
		return mainCheckoutWorld(t, func(t *testing.T, repo string) MainCheckoutActionCommand {
			f = &moveFixture{repo: repo}
			return f.cmd(t, "a.txt")
		})
	}},
	{"main checkout save and clean", func(t *testing.T) identityWorld {
		return mainCheckoutWorld(t, func(t *testing.T, repo string) MainCheckoutActionCommand {
			return MainCheckoutActionCommand{MainCheckoutActionRequest: MainCheckoutActionRequest{
				Kind: mainCheckoutRescue, Root: repo, Fingerprint: mustScan(t, repo).Snapshot.Fingerprint, RequestID: "req-rescue",
			}}
		})
	}},
	{"main checkout discard", func(t *testing.T) identityWorld {
		return mainCheckoutWorld(t, func(t *testing.T, repo string) MainCheckoutActionCommand {
			return discardCmd(t, repo, "a.txt", "loose.txt")
		})
	}},
	{"main checkout commit", func(t *testing.T) identityWorld {
		return mainCheckoutWorld(t, func(t *testing.T, repo string) MainCheckoutActionCommand {
			return commitCmd(mustScan(t, repo), "Commit the change", "a.txt")
		})
	}},
	{"session commit", func(t *testing.T) identityWorld {
		repo, wt := sessionWorld(t)
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			out := commitWorktree(CommitCommand{SessionID: wt.Session, Branch: wt.Branch})
			if out.Status != "error" || out.Summary == "" {
				t.Fatalf("commit %+v", out)
			}
			return identityRefusal{out.Code, out.Root}
		}}
	}},
	{"finalize", func(t *testing.T) identityWorld {
		repo, wt := sessionWorld(t)
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			var req RunFinalizeRequest
			finalizeWorktreeReport(&req, wt.Session, wt, stSucceeded)
			if req.CaptureError == "" || !req.WorktreeDirty {
				t.Fatalf("finalize %+v", req)
			}
			return identityRefusal{req.CaptureErrorCode, req.CaptureErrorRoot}
		}}
	}},
	{"park checkpoint", func(t *testing.T) identityWorld {
		repo, wt := sessionWorld(t)
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			var req RunFinalizeRequest
			finalizeWorktreeReport(&req, wt.Session, wt, stCancelled)
			if req.CaptureError == "" || !req.WorktreeDirty {
				t.Fatalf("checkpoint %+v", req)
			}
			return identityRefusal{req.CaptureErrorCode, req.CaptureErrorRoot}
		}}
	}},
	{"released work save", func(t *testing.T) identityWorld {
		repo, wt := sessionWorld(t)
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			sha, err := saveReleasedWork(wt.Session, wt)
			if sha != "" {
				t.Fatalf("committed %s", sha)
			}
			return refusalOf(t, err)
		}}
	}},
	{"discarded work save", func(t *testing.T) identityWorld {
		repo, wt := sessionWorld(t)
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			out := commitWorktreeDiscard(t, wt)
			if fileState(t, wt.Path, "work.txt") != "the session's work\n" {
				t.Fatal("the work was discarded without being saved")
			}
			return identityRefusal{out.Code, out.Root}
		}}
	}},
	{"merge", func(t *testing.T) identityWorld {
		repo, base, _ := branchWorld(t)
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			out := mergeToMain(MergeCommand{WorkDir: repo, SessionID: "identity", Branch: "orbit/identity", BaseSha: base})
			if out.Status != "error" {
				t.Fatalf("merge %+v", out)
			}
			return identityRefusal{out.Code, out.Root}
		}}
	}},
	{"landed rebase", func(t *testing.T) identityWorld {
		repo, base, source := branchWorld(t)
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			mustGit(t, repo, "checkout", "-q", "--detach", source)
			defer mustGit(t, repo, "checkout", "-q", "main")
			_, err := replaySource(repo, "main", base, source, map[string]bool{base: true})
			return refusalOf(t, err)
		}}
	}},
	{"merge recovery", func(t *testing.T) identityWorld {
		t.Setenv("ORBIT_HOME", t.TempDir())
		repo, base, _ := branchWorld(t)
		addOriginBare(t, repo)
		advanceOriginMain(t, repo, "remote.txt", "remote advanced\n")
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			out := mergeToMain(MergeCommand{WorkDir: repo, SessionID: "identity", Branch: "orbit/identity", BaseSha: base, RecoveryAction: "preview"})
			if out.Status != "error" || out.Recovery == nil || out.Recovery.Code != gitIdentityMissingCode || out.Recovery.RepairBranch != "" {
				t.Fatalf("recovery %+v", out)
			}
			return identityRefusal{out.Code, out.Root}
		}}
	}},
	{"integration merge", func(t *testing.T) identityWorld {
		repo, _, source := branchWorld(t)
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			_, _, err := integrationMerge(repo, source, "Merge the work")
			return refusalOf(t, err)
		}}
	}},
	{"integration rebase", func(t *testing.T) identityWorld {
		repo, base, source := branchWorld(t)
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			defer mustGit(t, repo, "checkout", "-q", "main")
			_, _, err := integrationRebase(repo, "main", base, source)
			return refusalOf(t, err)
		}}
	}},
	{"integration landing job", func(t *testing.T) identityWorld {
		r := newIntegrationRepo(t)
		r.checkoutNew("task/a", "main")
		r.write("a.txt", "from a\n")
		r.commit("task a")
		r.push("task/a")
		r.checkout("main")
		return identityWorld{r.work, func(t *testing.T) identityRefusal {
			res := runIntegrationJob(r.command("task/a", "project/line"), silent)
			if res.State != "ERROR" || r.originRev("refs/heads/project/line") != "" {
				t.Fatalf("job %+v", res)
			}
			root, _ := res.ErrorDetail["root"].(string)
			return identityRefusal{res.ErrorCode, root}
		}}
	}},
	{"integration promotion job", func(t *testing.T) identityWorld {
		r := newIntegrationRepo(t)
		r.checkoutNew("project/line", "main")
		r.write("p.txt", "from the line\n")
		r.commit("line work")
		r.push("project/line")
		r.checkout("main")
		return identityWorld{r.work, func(t *testing.T) identityRefusal {
			before := r.originRev("refs/heads/main")
			res := runIntegrationJob(r.promotionCommand("LAND_PROMOTION", "project/line", "PROJECT_BRANCH"), silent)
			if res.State != "ERROR" || r.originRev("refs/heads/main") != before {
				t.Fatalf("job %+v", res)
			}
			root, _ := res.ErrorDetail["root"].(string)
			return identityRefusal{res.ErrorCode, root}
		}}
	}},
	{"fork snapshot", func(t *testing.T) identityWorld {
		repo, wt := sessionWorld(t)
		return identityWorld{repo, func(t *testing.T) identityRefusal {
			_, _, err := snapshotCheckout(wt.Path, "Snapshot for a fork")
			return refusalOf(t, err)
		}}
	}},
}

func commitWorktreeDiscard(t *testing.T, wt *Worktree) commitOutcome {
	t.Helper()
	out := discardWorktree(CommitCommand{SessionID: wt.Session, Branch: wt.Branch, Discard: true})
	if out.Status != "error" || out.Summary == "" {
		t.Fatalf("discard %+v", out)
	}
	return out
}

// Every runner write that makes a commit, run against a repository with no git identity anywhere,
// refuses with the one shared code naming the repository, and leaves no new commit, ref or branch,
// and .git/config and the global config byte for byte as they were.
func TestGitWritesRefuseMissingIdentity(t *testing.T) {
	for _, path := range identityWritePaths {
		t.Run(path.name, func(t *testing.T) {
			globalPath := isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
			resetMainCheckoutSeen(t)
			w := path.world(t)
			dropRepoIdentity(t, w.repo)
			before := readRepoWrites(t, w.repo, globalPath)
			got := w.write(t)
			if got.code != gitIdentityMissingCode {
				t.Fatalf("code %q, want %s", got.code, gitIdentityMissingCode)
			}
			if want := resolvedPath(t, w.repo); got.root != want {
				t.Fatalf("root %q, want the repository %q", got.root, want)
			}
			after := readRepoWrites(t, w.repo, globalPath)
			if after.commits != before.commits {
				t.Fatalf("a commit was written:\nbefore %s\nafter  %s", before.commits, after.commits)
			}
			if after.refs != before.refs || after.worktrees != before.worktrees {
				t.Fatalf("a ref or worktree changed:\nbefore %s\n%s\nafter  %s\n%s", before.refs, before.worktrees, after.refs, after.worktrees)
			}
			if after.config != before.config {
				t.Fatalf(".git/config changed:\nbefore %q\nafter  %q", before.config, after.config)
			}
			if after.global != noIdentityGlobalConfig {
				t.Fatalf("the global config changed: %q", after.global)
			}
		})
	}
}

// The baseline of a directory that is not a repository yet: refused before git init, so not even a
// .git or a .gitignore is left behind.
func TestInitGitRepoRefusesMissingIdentityBeforeWriting(t *testing.T) {
	globalPath := isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
	dir := resolvedPath(t, t.TempDir())
	if err := os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("mine\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := refusalOf(t, initGitRepo(dir)); got.root != dir {
		t.Fatalf("root %q, want %q", got.root, dir)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 || entries[0].Name() != "notes.txt" {
		t.Fatalf("the directory gained files: %v %v", entries, err)
	}
	if readFileString(t, globalPath) != noIdentityGlobalConfig {
		t.Fatal("the global config changed")
	}
}

// git's own words for a missing identity are recognised, whatever path a write fails part way on.
func TestGitIdentityFailureText(t *testing.T) {
	for _, text := range []string{
		"Author identity unknown\n\n*** Please tell me who you are.",
		"fatal: no email was given and auto-detection is disabled",
		"fatal: no name was given and auto-detection is disabled",
		"fatal: unable to auto-detect email address (got 'root@host.(none)')",
		"fatal: empty ident name (for <a@b>) not allowed",
		"forkFromSession: GIT_IDENTITY_MISSING: git has no user name or email for /r",
	} {
		if !gitIdentityFailure(text) {
			t.Errorf("not recognised: %q", text)
		}
	}
	for _, text := range []string{"CONFLICT (content): Merge conflict in a.txt", "fatal: Unable to create '.git/index.lock': File exists."} {
		if gitIdentityFailure(text) {
			t.Errorf("recognised as a missing identity: %q", text)
		}
	}
	isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
	if gitIdentityMissing(filepath.Join(t.TempDir(), "absent")) {
		t.Error("a directory git cannot run in was reported as a missing identity")
	}
}

// The set-identity action writes the repository's own user.name and user.email and nothing else,
// refuses a blank or multi-line value without writing, and changes nothing when run again.
func TestSetGitIdentityWritesTheRepositoryOnly(t *testing.T) {
	globalPath := isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
	repo := realRepo(t)
	dropRepoIdentity(t, repo)
	configPath := filepath.Join(repo, ".git", "config")
	before := readFileString(t, configPath)
	for _, bad := range [][2]string{
		{"", "a@example.invalid"}, {"   ", "a@example.invalid"}, {"Ada", ""}, {"Ada", " \t"},
		{"Ada\nEvil", "a@example.invalid"}, {"Ada", "a@example.invalid\n[core]"}, {"Ada\r", "a@example.invalid"},
	} {
		if err := setGitIdentity(repo, bad[0], bad[1]); err == nil {
			t.Errorf("setGitIdentity(%q, %q) was accepted", bad[0], bad[1])
		}
		if readFileString(t, configPath) != before {
			t.Fatalf("a refused value was written: %q", readFileString(t, configPath))
		}
	}
	if err := setGitIdentity(repo, "Ada Lovelace", "ada@example.invalid"); err != nil {
		t.Fatal(err)
	}
	if got := mustGit(t, repo, "config", "--local", "--get", "user.name") + "|" + mustGit(t, repo, "config", "--local", "--get", "user.email"); got != "Ada Lovelace|ada@example.invalid" {
		t.Fatalf("local identity %q", got)
	}
	set := readFileString(t, configPath)
	if err := setGitIdentity(repo, "Ada Lovelace", "ada@example.invalid"); err != nil {
		t.Fatal(err)
	}
	if readFileString(t, configPath) != set {
		t.Fatal("setting the same identity again changed .git/config")
	}
	if readFileString(t, globalPath) != noIdentityGlobalConfig {
		t.Fatal("the global config changed")
	}
	if gitIdentityMissing(repo) {
		t.Fatal("git still has no identity for the repository")
	}
}

// On the main checkout: a Commit refused for want of an identity, the set_identity action answered,
// then the same Commit (its fingerprint checked as always) succeeds under exactly that identity —
// and a session worktree of the same repository commits under it too, since they share .git/config.
func TestMainCheckoutSetIdentityThenRetry(t *testing.T) {
	globalPath := isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
	repo, wt := sessionWorld(t)
	dropRepoIdentity(t, repo)
	mcWrite(t, repo, "base.txt", "reviewed change\n")
	deps := mainCheckoutDeps{owns: ownsOnly(repo)}
	commit := commitCmd(mustScan(t, repo), "Commit the reviewed change", "base.txt")
	res, err := runMainCheckoutAction(commit, deps)
	if err != nil || res.Code != mainCheckoutGitIdentityMissing || res.Root != repo {
		t.Fatalf("commit before the identity: %+v %v", res, err)
	}

	set := func(id, name, email string) MainCheckoutActionResult {
		t.Helper()
		res, err := runMainCheckoutAction(MainCheckoutActionCommand{MainCheckoutActionRequest: MainCheckoutActionRequest{
			Kind: mainCheckoutSetIdentity, Root: repo, Name: name, Email: email, RequestID: id,
		}}, deps)
		if err != nil || res.RequestID != id || res.Kind != mainCheckoutSetIdentity || res.FinishedAt == "" {
			t.Fatalf("set_identity: %+v %v", res, err)
		}
		return res
	}
	if res := set("set-blank", " ", "ada@example.invalid"); res.Status != mainCheckoutRefused || res.Code != mainCheckoutActionFailed || !strings.Contains(res.GitMessage, "blank") {
		t.Fatalf("blank name: %+v", res)
	}
	if res := set("set-lines", "Ada", "ada@example.invalid\nx"); res.Status != mainCheckoutRefused || !strings.Contains(res.GitMessage, "one line") {
		t.Fatalf("two-line email: %+v", res)
	}
	if !gitIdentityMissing(repo) {
		t.Fatal("a refused set_identity wrote an identity")
	}
	other := realRepo(t)
	if res, _ := runMainCheckoutAction(MainCheckoutActionCommand{MainCheckoutActionRequest: MainCheckoutActionRequest{
		Kind: mainCheckoutSetIdentity, Root: other, Name: "Ada", Email: "ada@example.invalid", RequestID: "set-other",
	}}, deps); res.Status != mainCheckoutRefused {
		t.Fatalf("set_identity in a checkout this runner does not own: %+v", res)
	}
	for _, id := range []string{"set-1", "set-2"} {
		if res := set(id, "Ada Lovelace", "ada@example.invalid"); res.Status != mainCheckoutDone || res.Code != "" {
			t.Fatalf("set_identity %s: %+v", id, res)
		}
	}

	commit.RequestID = "req-commit-again"
	res, err = runMainCheckoutAction(commit, deps)
	if err != nil || res.Status != mainCheckoutDone {
		t.Fatalf("commit after the identity: %+v %v", res, err)
	}
	const identity = "Ada Lovelace <ada@example.invalid>"
	if got := mustGit(t, repo, "show", "-s", "--format=%an <%ae>|%cn <%ce>", "HEAD"); got != identity+"|"+identity {
		t.Fatalf("commit identity %q", got)
	}
	if out := commitWorktree(CommitCommand{SessionID: wt.Session, Branch: wt.Branch}); out.Status != "committed" {
		t.Fatalf("session commit: %+v", out)
	}
	if got := mustGit(t, wt.Path, "show", "-s", "--format=%an <%ae>|%cn <%ce>", "HEAD"); got != identity+"|"+identity {
		t.Fatalf("session commit identity %q", got)
	}
	if readFileString(t, globalPath) != noIdentityGlobalConfig {
		t.Fatal("the global config changed")
	}
}

// A retry after set_identity still goes through the action's fingerprint check: a checkout that
// changed meanwhile is refused as stale, not committed.
func TestMainCheckoutRetryAfterSetIdentityChecksTheFingerprint(t *testing.T) {
	isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
	repo := realRepo(t)
	dropRepoIdentity(t, repo)
	mcWrite(t, repo, "base.txt", "reviewed change\n")
	deps := mainCheckoutDeps{owns: ownsOnly(repo)}
	commit := commitCmd(mustScan(t, repo), "Commit the reviewed change", "base.txt")
	if res, _ := runMainCheckoutAction(commit, deps); res.Code != mainCheckoutGitIdentityMissing {
		t.Fatalf("commit before the identity: %+v", res)
	}
	if err := setGitIdentity(repo, "Ada Lovelace", "ada@example.invalid"); err != nil {
		t.Fatal(err)
	}
	mcWrite(t, repo, "base.txt", "changed again after the review\n")
	head := headSha(repo)
	commit.RequestID = "req-commit-again"
	res, err := runMainCheckoutAction(commit, deps)
	if err != nil || res.Status != mainCheckoutRefused || res.Code != mainCheckoutFingerprintStale || headSha(repo) != head {
		t.Fatalf("stale retry: %+v %v", res, err)
	}
}

// A refusal carries the half of the identity git already has, so the card's form starts with it, and
// nothing when git has neither: the runner never offers a value git does not hold.
func TestMainCheckoutIdentityRefusalCarriesWhatGitHas(t *testing.T) {
	isolatedGitIdentityConfig(t, noIdentityGlobalConfig)
	repo := realRepo(t)
	dropRepoIdentity(t, repo)
	mcWrite(t, repo, "base.txt", "reviewed change\n")
	deps := mainCheckoutDeps{owns: ownsOnly(repo)}
	commit := commitCmd(mustScan(t, repo), "Commit the reviewed change", "base.txt")
	res, err := runMainCheckoutAction(commit, deps)
	if err != nil || res.Code != mainCheckoutGitIdentityMissing || res.IdentityName != "" || res.IdentityEmail != "" {
		t.Fatalf("no identity at all: %+v %v", res, err)
	}
	mustGit(t, repo, "config", "--local", "user.name", "Ada Lovelace")
	commit.RequestID = "req-commit-name-only"
	res, err = runMainCheckoutAction(commit, deps)
	if err != nil || res.Code != mainCheckoutGitIdentityMissing || res.IdentityName != "Ada Lovelace" || res.IdentityEmail != "" {
		t.Fatalf("name only: %+v %v", res, err)
	}
}

// readFileString is here, built on every platform, because this file runs on Windows too; it used to sit in
// managed_repo_recovery_test.go, which is linux || darwin only, and Windows vet failed on it.
func readFileString(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}
