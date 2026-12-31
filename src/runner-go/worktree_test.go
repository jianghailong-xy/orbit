package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A combined `git diff` over three files: a modify, an add (+++ b/…), and a delete (+++ is
// /dev/null, so the path must fall back to the `diff --git` header).
const sampleDiff = `diff --git a/foo.txt b/foo.txt
index e69de29..d95f3ad 100644
--- a/foo.txt
+++ b/foo.txt
@@ -1,2 +1,3 @@
 line one
-line two
+line two changed
+line three
diff --git a/sub/new.txt b/sub/new.txt
new file mode 100644
index 0000000..b6fc4c6
--- /dev/null
+++ b/sub/new.txt
@@ -0,0 +1 @@
+hello
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index b6fc4c6..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-was here`

func TestSplitPatchKeysByNewPath(t *testing.T) {
	got := splitPatch(sampleDiff)
	for _, p := range []string{"foo.txt", "sub/new.txt", "gone.txt"} {
		if got[p] == "" {
			t.Fatalf("splitPatch missing segment for %q (keys: %v)", p, keys(got))
		}
		if !strings.HasPrefix(got[p], "diff --git ") {
			t.Errorf("segment %q should start with the diff header, got:\n%s", p, got[p])
		}
	}
	if len(got) != 3 {
		t.Errorf("expected 3 file segments, got %d (%v)", len(got), keys(got))
	}
	// The modify segment must carry its hunk + both the removed and added lines.
	foo := got["foo.txt"]
	for _, want := range []string{"@@ -1,2 +1,3 @@", "-line two", "+line two changed"} {
		if !strings.Contains(foo, want) {
			t.Errorf("foo.txt segment missing %q:\n%s", want, foo)
		}
	}
	if strings.Contains(got["sub/new.txt"], "gone.txt") {
		t.Error("new.txt segment leaked into the next file")
	}
}

func TestSplitPatchEmpty(t *testing.T) {
	if got := splitPatch(""); len(got) != 0 {
		t.Errorf("empty diff should yield no segments, got %v", got)
	}
}

// A filename with spaces must keep its real status (here "A") rather than falling back to the
// default "M": both --numstat and --name-status are tab-delimited, so parseNumstat must split
// on tab, not whitespace, to key them together.
func TestParseNumstatSpacedFilename(t *testing.T) {
	num := "6012\t0\tSample of Orbit.txt\n5\t2\tsrc/a b.swift"
	status := "A\tSample of Orbit.txt\nM\tsrc/a b.swift"
	got := parseNumstat(num, status)
	if len(got) != 2 {
		t.Fatalf("expected 2 files, got %d: %+v", len(got), got)
	}
	if got[0].Path != "Sample of Orbit.txt" || got[0].Status != "A" || got[0].Additions != 6012 {
		t.Errorf("spaced add row wrong: %+v", got[0])
	}
	if got[1].Path != "src/a b.swift" || got[1].Status != "M" {
		t.Errorf("spaced modify row wrong: %+v", got[1])
	}
}

func TestBuildFilePatches(t *testing.T) {
	byPath := splitPatch(sampleDiff)
	files := []ChangedFile{
		{Path: "foo.txt", Additions: 2, Deletions: 1, Status: "M"},
		{Path: "logo.png", Additions: -1, Deletions: -1, Status: "M"}, // binary → skipped
		{Path: "sub/new.txt", Additions: 1, Deletions: 0, Status: "A"},
		{Path: "untracked-no-patch.txt", Additions: 3, Deletions: 0, Status: "A"}, // no segment → skipped
	}
	out := buildFilePatches(files, byPath)
	if len(out) != 2 {
		t.Fatalf("expected 2 patches (binary + missing-segment dropped), got %d: %+v", len(out), out)
	}
	if out[0].Path != "foo.txt" || out[0].Patch == "" || out[0].Truncated {
		t.Errorf("foo.txt should carry a non-truncated patch, got %+v", out[0])
	}
	if out[1].Path != "sub/new.txt" || out[1].Patch == "" {
		t.Errorf("sub/new.txt should carry a patch, got %+v", out[1])
	}
}

func TestBuildFilePatchesTruncatesOversize(t *testing.T) {
	big := "diff --git a/big.txt b/big.txt\n--- a/big.txt\n+++ b/big.txt\n@@ -0,0 +1 @@\n" +
		strings.Repeat("+padding line to exceed the per-file cap\n", 2000) // > maxFilePatchBytes
	if len(big) <= maxFilePatchBytes {
		t.Fatalf("test setup: big patch (%d bytes) must exceed cap %d", len(big), maxFilePatchBytes)
	}
	files := []ChangedFile{{Path: "big.txt", Additions: 2000, Deletions: 0, Status: "M"}}
	out := buildFilePatches(files, map[string]string{"big.txt": big})
	if len(out) != 1 || !out[0].Truncated || out[0].Patch != "" {
		t.Fatalf("oversize file should be marked truncated with no patch text, got %+v", out)
	}
}

// wideWorktree returns a session checkout whose diff against its base is wider than
// maxChangedFiles allows.
func wideWorktree(t *testing.T, session string) *Worktree {
	t.Helper()
	wt := sessionWorktree(t, session)
	for i := 0; i <= maxChangedFiles; i++ {
		name := filepath.Join(wt.Path, fmt.Sprintf("wide-%05d.txt", i))
		if err := os.WriteFile(name, []byte("x\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return wt
}

// A diff that spans more files than the cap is a moved base rather than this session's work:
// the payload carries the first maxChangedFiles entries and no patch text at all. This is the
// shape that keeps turn-complete under the control plane's 10MB JSON body limit — on 2026-10-08
// a session whose merge made its live diff 39,501 files wide had every completion answered 413,
// so its turn was never ACKed and the inbox lease re-delivered it every five minutes.
func TestLiveDiffCapsWideDiffs(t *testing.T) {
	wt := wideWorktree(t, "sWideLive")

	files, patches := liveDiff(wt)
	if len(files) != maxChangedFiles {
		t.Fatalf("a diff wider than the cap should report exactly %d files, got %d", maxChangedFiles, len(files))
	}
	if len(patches) != 0 {
		t.Fatalf("a diff over the cap should ship no patches, got %d", len(patches))
	}
}

// The finalize payload is built from the committed branch but goes to the control plane through
// the same body limit, so it carries the same bound (see TestLiveDiffCapsWideDiffs).
func TestFinalizeCapsWideDiffs(t *testing.T) {
	wt := wideWorktree(t, "sWideFinalize")

	files, patches, err := finalizeWorktree(wt, false)
	if err != nil {
		t.Fatalf("finalize: %v", err)
	}
	if len(files) != maxChangedFiles {
		t.Fatalf("finalize over the cap should report exactly %d files, got %d", maxChangedFiles, len(files))
	}
	if len(patches) != 0 {
		t.Fatalf("finalize over the cap should ship no patches, got %d", len(patches))
	}
}

// mustGit runs a git command in dir and fails the test on error.
func mustGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := git(dir, args...)
	if err != nil {
		t.Fatalf("git %s: %v (%s)", strings.Join(args, " "), err, gitStderr(err))
	}
	return out
}

// initRepo makes a temp git repo on `main` with a single base commit and returns its path.
func initRepo(t *testing.T) string {
	t.Helper()
	repo := t.TempDir()
	mustGit(t, repo, "init", "-b", "main")
	mustGit(t, repo, "config", "user.email", "test@orbit")
	mustGit(t, repo, "config", "user.name", "Test")
	commitFile(t, repo, "base.txt", "base\n", "base")
	return repo
}

func writeUnder(t *testing.T, path, rel, content string) string {
	t.Helper()
	file := filepath.Join(path, rel)
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return file
}

// commitFile writes content to repo/name, stages it, and commits with msg.
func commitFile(t *testing.T, repo, name, content, msg string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(repo, name), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, repo, "add", ".")
	mustGit(t, repo, "commit", "-m", msg)
}

// A file can intentionally remain on disk after the branch stops tracking it (for example,
// `git rm --cached` followed by a .gitignore rule). The live diff must preserve HEAD's committed
// deletion instead of letting the ignored local copy make the branch look unchanged. At the same
// time, an ignored file that HEAD still tracks must not become a phantom deletion.
func TestLiveDiffReportsCommittedDeletionWhenIgnoredCopyRemains(t *testing.T) {
	repo := initRepo(t)
	if err := os.WriteFile(filepath.Join(repo, ".gitignore"), []byte("/kept-local.txt\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "kept-local.txt"), []byte("local copy\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, repo, "add", ".gitignore")
	mustGit(t, repo, "add", "-f", "kept-local.txt")
	mustGit(t, repo, "commit", "-m", "track ignored local file")
	baseSha := mustGit(t, repo, "rev-parse", "HEAD")
	wt := &Worktree{Path: repo, BaseSha: baseSha}

	if files, _ := liveDiff(wt); len(files) != 0 {
		t.Fatalf("tracked ignored file should not be a phantom deletion, got %+v", files)
	}

	mustGit(t, repo, "rm", "--cached", "--", "kept-local.txt")
	mustGit(t, repo, "commit", "-m", "stop tracking local file")
	if _, err := os.Stat(filepath.Join(repo, "kept-local.txt")); err != nil {
		t.Fatalf("ignored local copy should remain on disk: %v", err)
	}
	if status := mustGit(t, repo, "status", "--porcelain"); status != "" {
		t.Fatalf("worktree should be clean after the tracking-only deletion, got:\n%s", status)
	}

	files, patches := liveDiff(wt)
	if len(files) != 1 {
		t.Fatalf("expected one committed deletion, got %+v", files)
	}
	if got := files[0]; got.Path != "kept-local.txt" || got.Status != "D" || got.Additions != 0 || got.Deletions != 1 {
		t.Fatalf("committed deletion reported incorrectly: %+v", got)
	}
	if len(patches) != 1 || patches[0].Path != "kept-local.txt" || !strings.Contains(patches[0].Patch, "deleted file mode") {
		t.Fatalf("committed deletion patch missing or incorrect: %+v", patches)
	}
}

// The temp index is HEAD read over a copy of the checkout's own index, so the stat data git cached
// for every unchanged file carries over and `add -A` hashes only what changed. Read into an empty
// index, it hashed every tracked file: 1.5–14 s per turn on Orbit's own checkout under load, and
// the turn's completion waited on it, leaving a stopped session Running that long. A clean filter
// that logs each file git hashes shows which ones were read.
func TestLiveDiffHashesOnlyWhatChanged(t *testing.T) {
	repo := initRepo(t)
	hashed := filepath.Join(t.TempDir(), "hashed")
	mustGit(t, repo, "config", "filter.spy.clean", "echo %f >> '"+hashed+"'; cat")
	if err := os.WriteFile(filepath.Join(repo, ".gitattributes"), []byte("*.txt filter=spy\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	names := []string{"a.txt", "b.txt", "c.txt"}
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(repo, name), []byte(name+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mustGit(t, repo, "add", ".")
	mustGit(t, repo, "commit", "-m", "files the turn leaves alone")
	baseSha := mustGit(t, repo, "rev-parse", "HEAD")
	// Cache every file's stat well before the index's own mtime, as a checkout at rest has it.
	then := time.Now().Add(-time.Hour)
	for _, name := range append([]string{".gitattributes", "base.txt"}, names...) {
		if err := os.Chtimes(filepath.Join(repo, name), then, then); err != nil {
			t.Fatal(err)
		}
	}
	mustGit(t, repo, "update-index", "--refresh")
	if err := os.WriteFile(filepath.Join(repo, "b.txt"), []byte("changed\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(hashed); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}

	files, _ := liveDiff(&Worktree{Path: repo, BaseSha: baseSha})
	if len(files) != 1 || files[0].Path != "b.txt" || files[0].Status != "M" {
		t.Fatalf("only b.txt changed, got %+v", files)
	}
	log, err := os.ReadFile(hashed)
	if err != nil {
		t.Fatalf("git should have hashed the changed file: %v", err)
	}
	for _, name := range strings.Fields(string(log)) {
		if name != "b.txt" {
			t.Fatalf("only the changed file should be hashed, git hashed %q", strings.Fields(string(log)))
		}
	}
}

// The checkout a session runs in is a linked worktree, whose index lives under the repo's .git. Its
// own staging (here a new file) is in that index but not in HEAD, so the seeded index drops it as
// `read-tree HEAD` would, and `add -A` puts it back from disk.
func TestLiveDiffSeedsItsIndexFromTheCheckouts(t *testing.T) {
	wt := sessionWorktree(t, "sSeeded") // leaves work.txt untracked
	if err := os.WriteFile(filepath.Join(wt.Path, "base.txt"), []byte("edited\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wt.Path, "staged.txt"), []byte("staged\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, wt.Path, "add", "staged.txt")

	idx := filepath.Join(t.TempDir(), "index")
	env := append(os.Environ(), "GIT_INDEX_FILE="+idx)
	if !unboundedWorktreeGitOps.seedIndexFromCheckout(wt.Path, idx, env) {
		t.Fatal("a linked worktree's index should seed the temp index")
	}
	if entries := mustGitEnv(t, wt.Path, env, "ls-files"); entries != "base.txt" {
		t.Fatalf("the seeded index should hold exactly HEAD's entries, got %q", entries)
	}

	files, _ := liveDiff(wt)
	want := []ChangedFile{
		{Path: "base.txt", Additions: 1, Deletions: 1, Status: "M"},
		{Path: "staged.txt", Additions: 1, Deletions: 0, Status: "A"},
		{Path: "work.txt", Additions: 1, Deletions: 0, Status: "A"},
	}
	if fmt.Sprint(files) != fmt.Sprint(want) {
		t.Fatalf("live diff = %+v, want %+v", files, want)
	}
}

// An edit git can only catch by content (same size and mtime as the cached entry, made in the
// instant the index was written) must still show. Git catches it by comparing the entry's mtime
// with the index file's own, so the copy the temp index starts from keeps the original's. Stamped
// with the time of the copy, the edit read as clean and was missing from the live diff.
func TestLiveDiffSeesARacilyCleanEdit(t *testing.T) {
	repo := initRepo(t)
	// An edit always moves the file's ctime, the one stat field a test cannot put back.
	mustGit(t, repo, "config", "core.trustctime", "false")
	commitFile(t, repo, "f.txt", "aaaa\n", "f")
	baseSha := mustGit(t, repo, "rev-parse", "HEAD")
	f := filepath.Join(repo, "f.txt")
	then := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := os.Chtimes(f, then, then); err != nil {
		t.Fatal(err)
	}
	mustGit(t, repo, "update-index", "--refresh") // the index caches f.txt's stat as of `then`
	if err := os.WriteFile(f, []byte("bbbb\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{f, filepath.Join(repo, ".git", "index")} {
		if err := os.Chtimes(p, then, then); err != nil {
			t.Fatal(err)
		}
	}
	if changed := mustGit(t, repo, "diff-files", "--name-only"); changed != "f.txt" {
		t.Fatalf("test setup: git itself should see the racily clean edit, got %q", changed)
	}

	files, _ := liveDiff(&Worktree{Path: repo, BaseSha: baseSha})
	if len(files) != 1 || files[0].Path != "f.txt" || files[0].Status != "M" {
		t.Fatalf("the racily clean edit should be reported as a modification, got %+v", files)
	}
}

// Mid-conflict the checkout's index holds unmerged entries, which `read-tree -m` refuses. The live
// diff then starts from an empty index, as it always did, and still reports what is on disk.
func TestLiveDiffFallsBackToAnEmptyIndexMidConflict(t *testing.T) {
	repo := initRepo(t)
	mustGit(t, repo, "checkout", "-b", "other")
	commitFile(t, repo, "base.txt", "other\n", "other side")
	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, "base.txt", "main\n", "main side")
	baseSha := mustGit(t, repo, "rev-parse", "HEAD")
	if _, err := git(repo, "merge", "other"); err == nil {
		t.Fatal("test setup: the merge should conflict")
	}
	idx := filepath.Join(t.TempDir(), "index")
	if unboundedWorktreeGitOps.seedIndexFromCheckout(repo, idx, append(os.Environ(), "GIT_INDEX_FILE="+idx)) {
		t.Fatal("an index with unmerged entries should not seed the temp index")
	}

	files, _ := liveDiff(&Worktree{Path: repo, BaseSha: baseSha})
	if len(files) != 1 || files[0].Path != "base.txt" || files[0].Status != "M" {
		t.Fatalf("the conflicted file should be reported from the checkout, got %+v", files)
	}
}

// mustGitEnv is mustGit with extra environment (GIT_INDEX_FILE).
func mustGitEnv(t *testing.T, dir string, env []string, args ...string) string {
	t.Helper()
	out, err := gitEnv(dir, env, args...)
	if err != nil {
		t.Fatalf("git %s: %v", strings.Join(args, " "), err)
	}
	return out
}

// TestMergeToMainRebaseLinear: a branch forked before main advanced rebases onto main's tip,
// leaving a linear history (no merge commit) without rewriting the session branch.
func TestMergeToMainRebaseLinear(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir()) // throwaway worktree lands under a temp ORBIT_HOME
	repo := initRepo(t)

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	featBefore := mustGit(t, repo, "rev-parse", "orbit/feat")

	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, "other.txt", "other\n", "main advance") // main diverges from the fork point

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s1"})
	if out.Status != "merged" {
		t.Fatalf("expected merged, got %q (%s)", out.Status, out.Message)
	}
	if merges, _ := git(repo, "log", "--merges", "--format=%H", "main"); merges != "" {
		t.Errorf("main should be linear, found merge commits:\n%s", merges)
	}
	if _, err := git(repo, "cat-file", "-e", "main:feat.txt"); err != nil {
		t.Errorf("main should carry feat.txt after rebase: %v", err)
	}
	if _, err := git(repo, "cat-file", "-e", "main:other.txt"); err != nil {
		t.Errorf("main should still carry its own advance (other.txt): %v", err)
	}
	if featAfter, _ := git(repo, "rev-parse", "orbit/feat"); featAfter != featBefore {
		t.Errorf("session branch must not be rewritten: %s → %s", featBefore, featAfter)
	}
	if out.MergedSha == featBefore {
		t.Errorf("rebased commit should have a new sha, got the original %s", featBefore)
	}
	if out.SourceSha != featBefore {
		t.Errorf("SourceSha = %s, want pre-rebase source tip %s", out.SourceSha, featBefore)
	}
	if branchExists(repo, "orbit/_rebase-s1") {
		t.Error("the replay must never stage a branch of its own")
	}
	// The staging worktree is kept for this repository's next merge (reuse is the point of it),
	// and left with nothing of this replay behind.
	assertScratchIdle(t, repo)
}

// TestMergeToMainRebaseAdaptsOverlappingPatch reproduces the false-negative that motivated the
// merge source receipt. Main has already made half of one feature commit's changes, so rebase
// cleanly drops that half and records only the remainder. The original and replayed commits then
// have different patch IDs even though all feature content landed.
func TestMergeToMainRebaseAdaptsOverlappingPatch(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	commitFile(t, repo, "base.txt", "one\nold-a\nthree\nfour\nfive\nsix\nseven\neight\nold-b\nten\n", "expand base")
	baseSha := mustGit(t, repo, "rev-parse", "main")

	mustGit(t, repo, "checkout", "-b", "orbit/overlap")
	commitFile(t, repo, "base.txt", "one\nnew-a\nthree\nfour\nfive\nsix\nseven\neight\nnew-b\nten\n", "feature edits two lines")
	sourceSha := mustGit(t, repo, "rev-parse", "orbit/overlap")

	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, "base.txt", "one\nnew-a\nthree\nfour\nfive\nsix\nseven\neight\nold-b\nten\n", "main makes half the feature change")

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/overlap", SessionID: "overlap"})
	if out.Status != "merged" {
		t.Fatalf("expected clean adapted merge, got %q (%s)", out.Status, out.Message)
	}
	if out.SourceSha != sourceSha {
		t.Fatalf("SourceSha = %s, want original source tip %s", out.SourceSha, sourceSha)
	}
	if got := mustGit(t, repo, "show", "main:base.txt"); got != "one\nnew-a\nthree\nfour\nfive\nsix\nseven\neight\nnew-b\nten" {
		t.Fatalf("main content = %q, want all feature changes", got)
	}

	wt := &Worktree{RepoDir: repo, Branch: "orbit/overlap", BaseSha: baseSha}
	if branchMergedInto(wt) {
		t.Fatal("adapted replay should reproduce the conservative ancestry/patch-id false-negative")
	}
	if cherry := mustGit(t, repo, "cherry", "main", "orbit/overlap"); !strings.HasPrefix(cherry, "+") {
		t.Fatalf("test setup: original feature patch should be non-equivalent after adaptation, got %q", cherry)
	}
}

// TestMergeToMainRebaseConflict: a branch that edits the same lines as main's advance conflicts
// on rebase; the attempt aborts cleanly, leaving main and the working tree untouched.
func TestMergeToMainRebaseConflict(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "base.txt", "feature change\n", "feat edits base")

	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, "base.txt", "main change\n", "main edits base")
	mainBefore := mustGit(t, repo, "rev-parse", "main")

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s2"})
	if out.Status != "conflict" {
		t.Fatalf("expected conflict, got %q (%s)", out.Status, out.Message)
	}
	if mainAfter, _ := git(repo, "rev-parse", "main"); mainAfter != mainBefore {
		t.Errorf("main must be untouched on conflict: %s → %s", mainBefore, mainAfter)
	}
	if st, _ := git(repo, "status", "--porcelain"); st != "" {
		t.Errorf("working tree should be clean after an aborted rebase, got:\n%s", st)
	}
	if branchExists(repo, "orbit/_rebase-s2") {
		t.Error("the replay must never stage a branch of its own")
	}
	// The conflict is aborted out of the scratch, not left in it: the next merge stages over this
	// worktree, and a replay git thinks is still in progress would refuse to start.
	assertScratchIdle(t, repo)
}

// assertScratchIdle checks the replay's staging worktree was kept — one per repository, reused by
// the next merge, which is what makes pressing Merge cheap — and left with no replay in progress
// and nothing staged for the next merge to trip over.
func assertScratchIdle(t *testing.T, repo string) {
	t.Helper()
	tmp := rebaseScratchDir(repo)
	if _, err := os.Stat(tmp); err != nil {
		t.Fatalf("the staging worktree should be kept for this repository's next merge: %v", err)
	}
	if !worktreeRegistered(repo, tmp) {
		t.Error("the staging worktree should stay registered with its repository")
	}
	if scratchMidOperation(tmp) {
		t.Error("the staging worktree was left mid-replay")
	}
	if st, _ := git(tmp, "status", "--porcelain"); st != "" {
		t.Errorf("the staging worktree was left dirty:\n%s", st)
	}
}

// TestMergeToMainReusesRebaseScratch: the staging worktree is created once per repository and
// reused. Every merge used to pay a full checkout of the repository just to replay a handful of
// commits into it — on the 28k-file checkout this was measured on that was ~4s of a ~12s merge,
// the largest single cost of pressing Merge — and the replay only ever needed the tree to exist.
func TestMergeToMainReusesRebaseScratch(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)

	scratch := rebaseScratchDir(repo)
	if _, err := os.Stat(scratch); !os.IsNotExist(err) {
		t.Fatalf("setup: nothing should be staged before the first merge (%v)", err)
	}

	landBranchForksFromMain(t, repo, "orbit/first", "first.txt")
	first, err := os.Stat(scratch)
	if err != nil {
		t.Fatalf("the first merge should leave the staging worktree in place: %v", err)
	}
	landBranchForksFromMain(t, repo, "orbit/second", "second.txt")
	second, err := os.Stat(scratch)
	if err != nil {
		t.Fatalf("the second merge should have reused the staging worktree, not removed it: %v", err)
	}
	if !os.SameFile(first, second) {
		t.Error("the second merge rebuilt the staging worktree instead of restaging the kept one")
	}
	if _, err := git(repo, "cat-file", "-e", "main:second.txt"); err != nil {
		t.Errorf("the second merge should have landed its work: %v", err)
	}
	assertScratchIdle(t, repo)
}

// TestMergeToMainRebuildsUnusableScratch: the kept staging worktree can be damaged behind the
// runner's back, and the next merge has to rebuild rather than fail on it. It is an optimization —
// no merge may ever depend on the state a previous one left behind.
func TestMergeToMainRebuildsUnusableScratch(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)

	landBranchForksFromMain(t, repo, "orbit/one", "one.txt")

	// The directory is gone (a reclaim sweep, a manual rm) while git still has it registered.
	if err := os.RemoveAll(rebaseScratchDir(repo)); err != nil {
		t.Fatal(err)
	}
	landBranchForksFromMain(t, repo, "orbit/two", "two.txt")
	assertScratchIdle(t, repo)

	// A replay killed midway: git's own marker for a rebase in progress, with nothing under it for
	// `rebase --abort` to restore — the case the abort itself cannot clear.
	gitDir := mustGit(t, rebaseScratchDir(repo), "rev-parse", "--absolute-git-dir")
	if err := os.MkdirAll(filepath.Join(gitDir, "rebase-merge"), 0o755); err != nil {
		t.Fatal(err)
	}
	if !scratchMidOperation(rebaseScratchDir(repo)) {
		t.Fatal("setup: the scratch should look mid-replay")
	}
	landBranchForksFromMain(t, repo, "orbit/three", "three.txt")
	assertScratchIdle(t, repo)
}

// landBranchForksFromMain forks branch off main, commits file onto it, moves main on so the merge
// has real replay work rather than a no-op, and merges the branch into main.
func landBranchForksFromMain(t *testing.T, repo, branch, file string) {
	t.Helper()
	mustGit(t, repo, "checkout", "-b", branch, "main")
	commitFile(t, repo, file, "work\n", "work on "+branch)
	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, file+"-main.txt", "main\n", "main moves on after "+branch+" forked")
	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: branch, SessionID: branch})
	if out.Status != "merged" {
		t.Fatalf("merge %s = %q (%s)", branch, out.Status, out.Message)
	}
}

// TestMergeToMainRebaseNonRootTarget: merging into a target that ISN'T the root checkout (here
// `develop`, with root left on main) advances the target's ref directly, still linearly, and
// never disturbs the root checkout.
func TestMergeToMainRebaseNonRootTarget(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)

	mustGit(t, repo, "checkout", "-b", "develop")
	mustGit(t, repo, "checkout", "-b", "orbit/feat") // forks from develop
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")

	mustGit(t, repo, "checkout", "develop")
	commitFile(t, repo, "dev.txt", "dev\n", "develop advance") // diverges from feat's fork point

	mustGit(t, repo, "checkout", "main") // root sits on main, NOT the target
	rootHead := mustGit(t, repo, "rev-parse", "HEAD")

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", TargetBranch: "develop", SessionID: "s3"})
	if out.Status != "merged" {
		t.Fatalf("expected merged, got %q (%s)", out.Status, out.Message)
	}
	if merges, _ := git(repo, "log", "--merges", "--format=%H", "develop"); merges != "" {
		t.Errorf("develop should be linear, found merge commits:\n%s", merges)
	}
	for _, f := range []string{"feat.txt", "dev.txt"} {
		if _, err := git(repo, "cat-file", "-e", "develop:"+f); err != nil {
			t.Errorf("develop should carry %s after rebase: %v", f, err)
		}
	}
	if cur, _ := git(repo, "rev-parse", "--abbrev-ref", "HEAD"); cur != "main" {
		t.Errorf("root checkout must stay on main, got %q", cur)
	}
	if head, _ := git(repo, "rev-parse", "HEAD"); head != rootHead {
		t.Errorf("root checkout (main) must be untouched: %s → %s", rootHead, head)
	}
	if st, _ := git(repo, "status", "--porcelain"); st != "" {
		t.Errorf("root working tree should be clean, got:\n%s", st)
	}
}

// TestBranchMergedInto: the status bar's "✓ In main" signal. True only when the branch tip is
// already contained in the repo's default target (main, else master) — e.g. merged out-of-band
// on the command line — so the bar drops the redundant Merge button. Conservative false when the
// branch is ahead, there's no default target, the branch is the target, or there's no worktree.
func TestBranchMergedInto(t *testing.T) {
	repo := initRepo(t) // main + base commit

	// A branch forked from main with its own commit is AHEAD of main → not yet merged.
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	feat := &Worktree{Branch: "orbit/feat", RepoDir: repo}
	if branchMergedInto(feat) {
		t.Error("a branch ahead of main must report not-merged")
	}

	// Land it in main (fast-forward) — the branch tip is now an ancestor of main → merged.
	mustGit(t, repo, "checkout", "main")
	mustGit(t, repo, "merge", "--ff-only", "orbit/feat")
	if !branchMergedInto(feat) {
		t.Error("a branch already contained in main must report merged")
	}

	// The branch IS the default target (main into main): can't merge into itself → not-merged.
	if branchMergedInto(&Worktree{Branch: "main", RepoDir: repo}) {
		t.Error("branch == target must report not-merged")
	}

	// No main/master at all (default branch renamed away) → no target to compare → not-merged.
	noMain := initRepo(t)
	mustGit(t, noMain, "branch", "-m", "trunk") // rename current 'main' → 'trunk'
	mustGit(t, noMain, "checkout", "-b", "orbit/x")
	if branchMergedInto(&Worktree{Branch: "orbit/x", RepoDir: noMain}) {
		t.Error("with no main/master, must report not-merged (no default target)")
	}

	// Degenerate inputs fall back to not-merged.
	if branchMergedInto(nil) {
		t.Error("nil worktree must report not-merged")
	}
	if branchMergedInto(&Worktree{Branch: "", RepoDir: repo}) {
		t.Error("empty branch must report not-merged")
	}
}

// TestBranchMergedInto_ZeroCommitsPastFork: a session whose branch never committed anything
// still has its tip sitting at the fork point, which is already in main's history — so a naive
// is-ancestor check would falsely report "✓ In main" for a session that did no work. With a
// known BaseSha we require ≥1 commit past the fork before claiming the work landed.
func TestBranchMergedInto_ZeroCommitsPastFork(t *testing.T) {
	repo := initRepo(t) // main + base commit
	base := mustGit(t, repo, "rev-parse", "HEAD")

	// Fork a branch at main's HEAD but never commit on it — tip == base == in main.
	mustGit(t, repo, "checkout", "-b", "orbit/empty")
	empty := &Worktree{Branch: "orbit/empty", BaseSha: base, RepoDir: repo}
	if branchMergedInto(empty) {
		t.Error("a branch with zero commits past its fork must report not-merged, not '✓ In main'")
	}

	// Once it has a commit and is ff-merged into main, it must report merged even with BaseSha set.
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")
	mustGit(t, repo, "merge", "--ff-only", "orbit/empty")
	if !branchMergedInto(empty) {
		t.Error("a branch with real commits already in main must report merged")
	}
}

// TestBranchMergedInto_PatchEquivalent: a branch whose commit landed in the target under a
// DIFFERENT sha — a squash/rebase merge, or Orbit's own rebase-based "Merge to main" — is still
// merged even though is-ancestor can't see it. This is the false-positive Merge button the
// patch-id fallback fixes.
func TestBranchMergedInto_PatchEquivalent(t *testing.T) {
	repo := initRepo(t) // main + base commit
	base := mustGit(t, repo, "rev-parse", "HEAD")

	// Fork a branch and commit real work on it.
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	tip := mustGit(t, repo, "rev-parse", "HEAD")
	feat := &Worktree{Branch: "orbit/feat", BaseSha: base, RepoDir: repo}

	// Advance main on its own first, then replay the branch's patch on top: a different parent (and
	// tree) forces a NEW sha — the real "branch forked, main moved on, the work landed ahead under a
	// fresh hash" shape a squash/rebase merge (and Orbit's "Merge to main") produces. A bare
	// cherry-pick onto the same base could reuse the identical sha and defeat the point.
	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, "unrelated.txt", "unrelated\n", "unrelated main work")
	mustGit(t, repo, "cherry-pick", tip)

	// Precondition: is-ancestor no longer sees it (main's copy carries a different sha).
	if _, err := git(repo, "merge-base", "--is-ancestor", "orbit/feat", "main"); err == nil {
		t.Fatal("precondition: a re-hashed merge must leave the branch tip NOT an ancestor of main")
	}
	if !branchMergedInto(feat) {
		t.Error("a branch whose patch already landed in main (different sha) must report merged")
	}

	// A branch with work genuinely absent from main still reports not-merged via the same fallback
	// (cherry marks its commit '+'), so the actionable Merge button stays.
	mustGit(t, repo, "checkout", "-b", "orbit/other")
	commitFile(t, repo, "other.txt", "other\n", "other work")
	other := &Worktree{Branch: "orbit/other", BaseSha: base, RepoDir: repo}
	if branchMergedInto(other) {
		t.Error("a branch with work not in main must report not-merged")
	}
}

// TestBranchMergedInto_RememberedTarget: the reported case — an agent whose merge target is
// `develop` merges there successfully, then the session is resumed (which clears mergeStatus, so
// the bar falls back to this check). Judged against main the work looks unmerged and the bar
// wrongly re-offers "Merge to develop"; judged against the session's remembered target it is
// correctly "✓ In develop".
func TestBranchMergedInto_RememberedTarget(t *testing.T) {
	repo := initRepo(t) // main + base commit
	base := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "branch", "develop")

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	feat := &Worktree{Branch: "orbit/feat", BaseSha: base, RepoDir: repo, Session: "s-remembered"}

	// Land the work in develop only; main never sees it.
	mustGit(t, repo, "checkout", "develop")
	mustGit(t, repo, "merge", "--ff-only", "orbit/feat")

	// With no remembered target the check falls back to main, where the work isn't — the
	// conservative not-merged that keeps an actionable Merge button.
	if branchMergedInto(feat) {
		t.Error("without a remembered target, main is the yardstick and the work isn't there")
	}

	// Once the session's target is known (from the merge it ran, or the claim payload), the same
	// branch must report merged.
	rememberMergeTarget(feat.Session, "develop")
	defer forgetMergeTarget(feat.Session)
	if !branchMergedInto(feat) {
		t.Error("work landed in the session's merge target (develop) must report merged")
	}

	// An empty target means "auto-detect": it must drop the remembered entry, not keep it.
	rememberMergeTarget(feat.Session, "")
	if branchMergedInto(feat) {
		t.Error("an empty target must clear the remembered branch and fall back to main")
	}
}

// addOriginBare wires a throwaway bare repo as 'origin' and pushes repo's main to it, so
// origin/<branch> remote-tracking refs exist for the merge-sync tests.
func addOriginBare(t *testing.T, repo string) string {
	t.Helper()
	bare := t.TempDir()
	mustGit(t, bare, "init", "--bare", "-b", "main")
	mustGit(t, repo, "remote", "add", "origin", bare)
	mustGit(t, repo, "push", "origin", "main")
	return bare
}

// advanceOriginMain lands a new commit on origin/main WITHOUT moving the repo's local main —
// simulating other work pushed upstream (an agent's `git push origin HEAD:main`, another merge)
// while this runner's local main stays behind.
func advanceOriginMain(t *testing.T, repo, file, content string) {
	t.Helper()
	mustGit(t, repo, "checkout", "-b", "_up")
	commitFile(t, repo, file, content, "upstream "+file)
	mustGit(t, repo, "push", "origin", "_up:main")
	mustGit(t, repo, "checkout", "main")
	mustGit(t, repo, "branch", "-D", "_up")
}

// TestMergeToMainSyncsStaleLocalTargetFromOrigin: when origin/main has advanced past the runner's
// local main, the merge fast-forwards local main to origin FIRST, then rebases the branch on top —
// so main ends up with both the upstream commit and the branch's work, never replaying onto a
// stale base. This is the fix for the phantom conflict the "Resolve in session" loop couldn't clear.
func TestMergeToMainSyncsStaleLocalTargetFromOrigin(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	addOriginBare(t, repo)

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	featBefore := mustGit(t, repo, "rev-parse", "orbit/feat")

	mustGit(t, repo, "checkout", "main")
	advanceOriginMain(t, repo, "upstream.txt", "upstream\n") // origin/main ahead; local main stale

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s4"})
	if out.Status != "merged" {
		t.Fatalf("expected merged, got %q (%s)", out.Status, out.Message)
	}
	if merges, _ := git(repo, "log", "--merges", "--format=%H", "main"); merges != "" {
		t.Errorf("main should be linear, found merge commits:\n%s", merges)
	}
	for _, f := range []string{"upstream.txt", "feat.txt"} {
		if _, err := git(repo, "cat-file", "-e", "main:"+f); err != nil {
			t.Errorf("main should carry %s after sync+rebase: %v", f, err)
		}
	}
	if featAfter, _ := git(repo, "rev-parse", "orbit/feat"); featAfter != featBefore {
		t.Errorf("session branch must not be rewritten: %s → %s", featBefore, featAfter)
	}
}

// TestMergeToMainAlreadyMergedUpstreamNoConflict: the exact reported case — the branch's commits
// are ALREADY in origin/main (an agent pushed them) but local main lagged. Syncing local main to
// origin first makes the rebase a no-op, so it merges cleanly instead of re-conflicting on commits
// already reconciled upstream.
func TestMergeToMainAlreadyMergedUpstreamNoConflict(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	addOriginBare(t, repo)

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "shared.txt", "branch version\n", "feat edits shared")
	mustGit(t, repo, "push", "origin", "orbit/feat:main") // origin/main now contains the branch
	mustGit(t, repo, "checkout", "main")                  // local main still at base (stale)

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s5"})
	if out.Status != "merged" {
		t.Fatalf("expected clean merge (branch already upstream), got %q (%s)", out.Status, out.Message)
	}
	if _, err := git(repo, "cat-file", "-e", "main:shared.txt"); err != nil {
		t.Errorf("main should carry the branch's file: %v", err)
	}
}

// TestMergeToMainDivergedLocalTargetErrors: a local main carrying commits that aren't on origin
// (e.g. a prior local-only "merge to main") has genuinely diverged from origin/main; rather than
// rebase onto the wrong base, the merge reports an actionable error and leaves main untouched.
func TestMergeToMainDivergedLocalTargetErrors(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	addOriginBare(t, repo)

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")

	mustGit(t, repo, "checkout", "main")
	advanceOriginMain(t, repo, "upstream.txt", "upstream\n")                      // origin/main = base+upstream
	commitFile(t, repo, "local.txt", "local only\n", "local-only commit on main") // local main = base+local
	mainBefore := mustGit(t, repo, "rev-parse", "main")

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s6"})
	if out.Status != "error" {
		t.Fatalf("expected error on diverged local target, got %q (%s)", out.Status, out.Message)
	}
	if !strings.Contains(out.Message, "diverged") {
		t.Errorf("error message should name the divergence, got: %s", out.Message)
	}
	if mainAfter, _ := git(repo, "rev-parse", "main"); mainAfter != mainBefore {
		t.Errorf("main must be untouched on a diverged-target error: %s → %s", mainBefore, mainAfter)
	}
	if st, _ := git(repo, "status", "--porcelain"); st != "" {
		t.Errorf("working tree should stay clean, got:\n%s", st)
	}
}

// TestMergeToMainPushesResultToOrigin: a clean merge pushes the rebased result back to
// origin/<target>, so origin and local main stay in lockstep — local merges never pile up unpushed
// (the state that eventually diverges from origin and blocks the next merge).
func TestMergeToMainPushesResultToOrigin(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	bare := addOriginBare(t, repo)

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s7"})
	if out.Status != "merged" {
		t.Fatalf("expected merged, got %q (%s)", out.Status, out.Message)
	}
	localMain := mustGit(t, repo, "rev-parse", "main")
	originMain := mustGit(t, bare, "rev-parse", "main")
	if localMain != originMain {
		t.Errorf("origin/main should match local main after merge: local %s, origin %s", localMain, originMain)
	}
	if out.MergedSha != localMain {
		t.Errorf("MergedSha %s should equal local main %s", out.MergedSha, localMain)
	}
	if _, err := git(bare, "cat-file", "-e", "main:feat.txt"); err != nil {
		t.Errorf("origin/main should carry the merged file: %v", err)
	}
}

// TestMergeToMainNoOriginStaysLocal: with no 'origin' remote the merge still advances local main
// and reports merged — the push is skipped, not an error.
func TestMergeToMainNoOriginStaysLocal(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s8"})
	if out.Status != "merged" {
		t.Fatalf("expected merged with no origin, got %q (%s)", out.Status, out.Message)
	}
	if _, err := git(repo, "cat-file", "-e", "main:feat.txt"); err != nil {
		t.Errorf("local main should carry the merged file: %v", err)
	}
}

// TestIsNonFastForward: only origin-moved rejections are retryable; auth/network/empty output is not.
func TestIsNonFastForward(t *testing.T) {
	rejected := "To github.com:o/r.git\n ! [rejected]        main -> main (non-fast-forward)\nerror: failed to push some refs\nhint: Updates were rejected because the remote contains work; fetch first"
	if !isNonFastForward(rejected) {
		t.Errorf("rejected push should classify as non-fast-forward: %q", rejected)
	}
	for _, other := range []string{
		"fatal: Authentication failed for 'https://github.com/o/r.git'",
		"ssh: connect to host github.com port 22: Connection timed out",
		"",
	} {
		if isNonFastForward(other) {
			t.Errorf("non-rejection output should not classify as non-fast-forward: %q", other)
		}
	}
}

// TestParkCheckpointRoundTrip: a park finalize (checkpoint=true) commits the in-progress work
// tagged with the park trailer, and a later resume (uncommitParkCheckpoint) soft-resets it back
// to an uncommitted working tree with content intact — leaving no checkpoint commit in history.
func TestParkCheckpointRoundTrip(t *testing.T) {
	repo := initRepo(t)
	base := mustGit(t, repo, "rev-parse", "HEAD")
	wt := &Worktree{Path: repo, Branch: "main", BaseSha: base, RepoDir: repo, Session: "sP"}

	// The agent left an uncommitted change behind when the session was parked.
	if err := os.WriteFile(filepath.Join(repo, "work.txt"), []byte("in progress\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	finalizeWorktree(wt, true) // park → checkpoint commit
	if st, _ := git(repo, "status", "--porcelain"); st != "" {
		t.Fatalf("checkpoint should commit all work, tree not clean:\n%s", st)
	}
	if msg := mustGit(t, repo, "log", "-1", "--format=%B"); !strings.Contains(msg, parkCheckpointTrailer+": sP") {
		t.Fatalf("checkpoint commit should carry the park trailer, got:\n%s", msg)
	}
	if _, err := git(repo, "cat-file", "-e", "HEAD:work.txt"); err != nil {
		t.Fatalf("checkpoint must capture work.txt: %v", err)
	}

	uncommitParkCheckpoint(wt) // resume → undo the checkpoint
	if after := mustGit(t, repo, "rev-parse", "HEAD"); after != base {
		t.Fatalf("resume should soft-reset the checkpoint back to base %s, HEAD=%s", base, after)
	}
	if st, _ := git(repo, "status", "--porcelain"); !strings.Contains(st, "work.txt") {
		t.Fatalf("work should return as a pending change after undo, status:\n%s", st)
	}
	if content, err := os.ReadFile(filepath.Join(repo, "work.txt")); err != nil || string(content) != "in progress\n" {
		t.Fatalf("work.txt content must survive the undo: %q (%v)", content, err)
	}
}

// TestPermanentEndNotUndone: a real end (SUCCEEDED/FAILED → checkpoint=false) commits WITHOUT the
// park trailer, so uncommitParkCheckpoint is a no-op and the commit stays permanent on resume.
func TestPermanentEndNotUndone(t *testing.T) {
	// A `claude` that declines to write the end commit's message, so it takes its diffstat
	// fallback without anything leaving the machine.
	bin := t.TempDir()
	writeFakeBin(t, bin, "claude", "exit 1")
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	repo := initRepo(t)
	base := mustGit(t, repo, "rev-parse", "HEAD")
	wt := &Worktree{Path: repo, Branch: "main", BaseSha: base, RepoDir: repo, Session: "sE"}

	if err := os.WriteFile(filepath.Join(repo, "done.txt"), []byte("done\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	finalizeWorktree(wt, false) // permanent end
	endSha := mustGit(t, repo, "rev-parse", "HEAD")
	if endSha == base {
		t.Fatal("end commit should advance HEAD past base")
	}

	uncommitParkCheckpoint(wt) // no park trailer → must not touch the commit
	if after := mustGit(t, repo, "rev-parse", "HEAD"); after != endSha {
		t.Fatalf("permanent end commit must not be undone: %s → %s", endSha, after)
	}
}

func keys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

// TestCleanCommitMessage: the model's reply is stripped of fences/quotes the prompt told it to
// omit, trimmed, and reduced to "" when nothing usable remains (so the caller can fall back).
func TestCleanCommitMessage(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"plain", "fix: handle nil session\n", "fix: handle nil session"},
		{"fenced", "```\nfeat: add commit summaries\n```", "feat: add commit summaries"},
		{"fenced-lang", "```text\nchore: bump deps\n```\n", "chore: bump deps"},
		{"double-quoted", "\"fix: trim output\"", "fix: trim output"},
		{"backtick-wrapped", "`fix: trim output`", "fix: trim output"},
		{"with-body", "feat: x\n\nWhy this matters.", "feat: x\n\nWhy this matters."},
		{"blank", "   \n  ", ""},
	}
	for _, c := range cases {
		if got := cleanCommitMessage(c.in); got != c.want {
			t.Errorf("%s: cleanCommitMessage(%q) = %q, want %q", c.name, c.in, got, c.want)
		}
	}
}

// TestDiffstatFallbackMessage: the deterministic fallback names the staged files (capped at a
// summary past three) and degrades to the bare branch slug when nothing is staged.
func TestDiffstatFallbackMessage(t *testing.T) {
	repo := initRepo(t)

	if got := diffstatFallbackMessage(repo, "orbit/x"); got != "orbit: commit orbit/x" {
		t.Errorf("no staged changes: got %q", got)
	}

	mustWrite(t, repo, "alpha.txt")
	mustGit(t, repo, "add", "alpha.txt")
	if got := diffstatFallbackMessage(repo, "orbit/x"); got != "Update alpha.txt" {
		t.Errorf("one file: got %q", got)
	}

	mustWrite(t, repo, "bravo.txt")
	mustWrite(t, repo, "charlie.txt")
	mustGit(t, repo, "add", ".")
	if got := diffstatFallbackMessage(repo, "orbit/x"); got != "Update alpha.txt, bravo.txt, charlie.txt" {
		t.Errorf("three files: got %q", got)
	}

	mustWrite(t, repo, "delta.txt")
	mustGit(t, repo, "add", ".")
	if got := diffstatFallbackMessage(repo, "orbit/x"); got != "Update alpha.txt and 3 more files" {
		t.Errorf("four files: got %q", got)
	}
}

// mustWrite creates repo/name with throwaway content (the fallback only counts/names files).
func mustWrite(t *testing.T, repo, name string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(repo, name), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestResolveBaseSha: the base-ref healer behind every session diff. A recorded base is kept
// only while it is a real ancestor of the branch; a drifted one (a re-created checkout stamped
// with a repo HEAD that had moved on) or a missing one heals to the true fork point
// (merge-base) and is re-persisted, so diffs stop counting other people's commits.
func TestResolveBaseSha(t *testing.T) {
	repo := initRepo(t)
	fork := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, "main.txt", "main\n", "main advance") // HEAD moves past the fork

	// A persisted base that IS an ancestor of the branch is kept verbatim.
	if got := resolveBaseSha(repo, "s1", "orbit/feat", fork); got != fork {
		t.Errorf("valid ancestor base must be kept, got %s want %s", got, fork)
	}
	// A drifted base (the moved repo HEAD — not in the branch's history) heals to the fork.
	head := mustGit(t, repo, "rev-parse", "HEAD")
	if got := resolveBaseSha(repo, "s1", "orbit/feat", head); got != fork {
		t.Errorf("drifted base must heal to the fork point, got %s want %s", got, fork)
	}
	if ref := mustGit(t, repo, "rev-parse", baseRefName("s1")); ref != fork {
		t.Errorf("healed base must be re-persisted to the ref, got %s want %s", ref, fork)
	}
	// A missing base resolves straight to the fork.
	if got := resolveBaseSha(repo, "s2", "orbit/feat", ""); got != fork {
		t.Errorf("missing base must resolve to the fork point, got %s want %s", got, fork)
	}
}

// A branch forked off a NON-HEAD branch (develop, while the root checkout sits on main) records
// a fork the merge-base-with-HEAD candidate can't see; its tighter recorded base must be kept,
// not loosened to the main/develop split point (which would count develop's commits as session
// work). And a fully-merged branch (tip == candidate) keeps its old fork, so the bar still shows
// the session's cumulative work and the ≥1-commit "✓ In main" guard keeps holding.
func TestResolveBaseShaKeepsTighterAndMergedForks(t *testing.T) {
	repo := initRepo(t)
	mustGit(t, repo, "checkout", "-b", "develop")
	commitFile(t, repo, "dev.txt", "dev\n", "develop advance")
	devFork := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "checkout", "-b", "orbit/feat") // forks from develop
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main") // root sits on main; split point is behind devFork
	if got := resolveBaseSha(repo, "s4", "orbit/feat", devFork); got != devFork {
		t.Errorf("a tighter non-HEAD fork must be kept, got %s want %s", got, devFork)
	}

	// Fully merged: tip == merge-base(HEAD, branch) → the old fork is kept verbatim.
	repo2 := initRepo(t)
	fork2 := mustGit(t, repo2, "rev-parse", "HEAD")
	mustGit(t, repo2, "checkout", "-b", "orbit/done")
	commitFile(t, repo2, "done.txt", "done\n", "done work")
	mustGit(t, repo2, "checkout", "main")
	mustGit(t, repo2, "merge", "--ff-only", "orbit/done")
	if got := resolveBaseSha(repo2, "s5", "orbit/done", fork2); got != fork2 {
		t.Errorf("a fully-merged branch must keep its old fork, got %s want %s", got, fork2)
	}
}

// A branch rebased onto a newer target and then fast-forwarded in has fully landed, but its old fork
// also spans the target commits the rebase brought in: the bar counted them as this session's work.
// The last rebase's onto point is the fork then, still with the session's commit ahead of it.
func TestResolveBaseShaLandedAfterRebaseUsesTheRebaseOnto(t *testing.T) {
	repo := initRepo(t)
	oldFork := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, "other.txt", "other\n", "someone else's work")
	onto := mustGit(t, repo, "rev-parse", "main")
	mustGit(t, repo, "checkout", "orbit/feat")
	mustGit(t, repo, "rebase", "main")
	mustGit(t, repo, "checkout", "main")
	mustGit(t, repo, "merge", "--ff-only", "orbit/feat")

	if got := resolveBaseSha(repo, "s6", "orbit/feat", oldFork); got != onto {
		t.Errorf("a branch landed after a rebase must fork at the rebase's onto point, got %s want %s", got, onto)
	}
	if ref := mustGit(t, repo, "rev-parse", baseRefName("s6")); ref != onto {
		t.Errorf("the tighter fork must be persisted, got %s want %s", ref, onto)
	}
	if n := mustGit(t, repo, "rev-list", "--count", onto+"..orbit/feat"); n != "1" {
		t.Errorf("the session's one commit must stay ahead of the fork, got %s", n)
	}
	// Stable: asked again with the healed base, it stays.
	if got := resolveBaseSha(repo, "s6", "orbit/feat", onto); got != onto {
		t.Errorf("the healed fork must be stable, got %s", got)
	}
}

// A task forked off a project's integration line, whose line then took in main and which was
// rebased onto the line's new tip, while the shared checkout sits on main. Against main the recorded
// fork never tightened (the line has commits main lacks), so every file main brought into the line
// counted as this task's change. Against the session's merge target the fork is the rebase point,
// and the diff holds the task's own file alone.
func TestResolveBaseShaTightensAgainstTheMergeTarget(t *testing.T) {
	repo := initRepo(t)
	mustGit(t, repo, "checkout", "-b", "project/p1")
	commitFile(t, repo, "line.txt", "line\n", "project line work")
	oldFork := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "checkout", "-b", "orbit/task")
	commitFile(t, repo, "task.txt", "task\n", "task work")
	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, "main.txt", "main\n", "main advance")
	mustGit(t, repo, "checkout", "project/p1")
	mustGit(t, repo, "merge", "--no-ff", "-m", "Merge main into project/p1", "main")
	newTip := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "checkout", "orbit/task")
	mustGit(t, repo, "rebase", "project/p1")
	mustGit(t, repo, "checkout", "main")

	// Without a remembered target the candidate is HEAD's (main's) merge-base, which the old fork
	// is not an ancestor of: it is kept, and main.txt counts as the task's.
	if got := resolveBaseSha(repo, "s7", "orbit/task", oldFork); got != oldFork {
		t.Fatalf("without a target the old fork is kept, got %s want %s", got, oldFork)
	}
	rememberMergeTarget("s7", "project/p1")
	t.Cleanup(func() { forgetMergeTarget("s7") })
	got := resolveBaseSha(repo, "s7", "orbit/task", oldFork)
	if got != newTip {
		t.Fatalf("the fork must tighten to the merge target's tip the branch was rebased onto, got %s want %s", got, newTip)
	}
	if ref := mustGit(t, repo, "rev-parse", baseRefName("s7")); ref != newTip {
		t.Errorf("the tighter fork must be persisted, got %s want %s", ref, newTip)
	}
	if files := mustGit(t, repo, "diff", "--name-only", got, "orbit/task"); files != "task.txt" {
		t.Errorf("the diff must hold the task's own file alone, got %q", files)
	}
	// A target that does not exist here falls back to HEAD.
	rememberMergeTarget("s8", "project/gone")
	t.Cleanup(func() { forgetMergeTarget("s8") })
	if got := resolveBaseSha(repo, "s8", "orbit/task", oldFork); got != oldFork {
		t.Errorf("a missing target must fall back to HEAD, got %s want %s", got, oldFork)
	}
}

// TestFreshenBaseShaAfterRebase: a branch rebased mid-session leaves the recorded fork outside
// its history — the live/final diffs must re-base onto the NEW fork instead of counting the
// target's commits as session work (the "+3170 −532 phantom diff" symptom).
func TestFreshenBaseShaAfterRebase(t *testing.T) {
	repo := initRepo(t)
	oldFork := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, "main.txt", "main\n", "main advance")
	mustGit(t, repo, "checkout", "orbit/feat")
	mustGit(t, repo, "rebase", "main")
	newFork := mustGit(t, repo, "rev-parse", "main")
	// The root checkout sits on main in real deployments (the branch lives in a separate
	// worktree); the candidate fork is computed against the ROOT's HEAD, not the branch.
	mustGit(t, repo, "checkout", "main")
	wtPath := filepath.Join(t.TempDir(), "wt")
	mustGit(t, repo, "worktree", "add", wtPath, "orbit/feat")

	wt := &Worktree{Path: wtPath, Branch: "orbit/feat", BaseSha: oldFork, RepoDir: repo, Session: "s3"}
	freshenBaseSha(wt)
	if wt.BaseSha != newFork {
		t.Errorf("rebased branch must re-base onto the new fork, got %s want %s", wt.BaseSha, newFork)
	}
	// And a still-valid base is left untouched (single is-ancestor check, no ref churn).
	freshenBaseSha(wt)
	if wt.BaseSha != newFork {
		t.Errorf("healthy base must be stable, got %s", wt.BaseSha)
	}
}

// A rebase can consume every committed change because the target already contains it, leaving
// the session branch exactly at the target tip and the next unit of work only in the worktree.
// The old base is still an ancestor in that shape, so the ordinary merge-base healer keeps it and
// reports all intervening upstream commits as this session's diff. Once dirty work exists, and the
// old committed range is proven landed in the remembered target, the tip becomes the new base.
func TestFreshenBaseShaReanchorsDirtyFullyLandedTip(t *testing.T) {
	repo := initRepo(t)
	fork := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "already-landed.txt", "landed\n", "session work")
	mustGit(t, repo, "checkout", "main")
	mustGit(t, repo, "merge", "--ff-only", "orbit/feat")
	commitFile(t, repo, "upstream.txt", "upstream\n", "main advances")
	targetTip := mustGit(t, repo, "rev-parse", "main")

	// With no unique commits left, rebase fast-forwards the session branch exactly to main. This is
	// the production edge case: branch tip == target tip, with later work still uncommitted.
	mustGit(t, repo, "checkout", "orbit/feat")
	mustGit(t, repo, "rebase", "main")
	if got := mustGit(t, repo, "rev-parse", "orbit/feat"); got != targetTip {
		t.Fatalf("rebased branch tip = %s, want target tip %s", got, targetTip)
	}
	mustGit(t, repo, "checkout", "main")
	wtPath := filepath.Join(t.TempDir(), "wt")
	mustGit(t, repo, "worktree", "add", wtPath, "orbit/feat")
	const sessionID = "s-dirty-landed"
	mustGit(t, repo, "update-ref", baseRefName(sessionID), fork)
	wt := &Worktree{
		Path: wtPath, Branch: "orbit/feat", BaseSha: fork, RepoDir: repo, Session: sessionID,
	}
	rememberMergeTarget(sessionID, "main")
	defer forgetMergeTarget(sessionID)

	// Clean merged branches retain their cumulative fork and merged verdict.
	freshenBaseSha(wt)
	if got := wt.baseSha(); got != fork {
		t.Fatalf("clean merged branch base = %s, want original fork %s", got, fork)
	}
	if !branchMergedInto(wt) {
		t.Fatal("clean landed branch lost its merged verdict")
	}

	if err := os.WriteFile(filepath.Join(wtPath, "new-work.txt"), []byte("new\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	files, _ := liveDiff(wt)
	if got := wt.baseSha(); got != targetTip {
		t.Fatalf("dirty landed branch base = %s, want frozen target tip %s", got, targetTip)
	}
	if got := mustGit(t, repo, "rev-parse", baseRefName(sessionID)); got != targetTip {
		t.Fatalf("persisted dirty-work base = %s, want %s", got, targetTip)
	}
	if len(files) != 1 || files[0].Path != "new-work.txt" {
		t.Fatalf("dirty diff should contain only new work, got %+v", files)
	}
	if branchMergedInto(wt) {
		t.Fatal("new dirty-work epoch must not retain the old merged verdict")
	}
}

// Exact regression shape: the session branch has no commits at all (tip == its old base), main
// advances independently, then `git rebase main` fast-forwards the branch to main. The only work
// attributable to this session is still uncommitted. The old-base..tip range consists entirely of
// upstream commits, so none of them may appear in the worktree bar.
func TestFreshenBaseShaReanchorsDirtyBranchFastForwardedFromItsBase(t *testing.T) {
	repo := initRepo(t)
	oldBase := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "branch", "orbit/empty")
	commitFile(t, repo, "upstream-one.txt", "one\n", "main one")
	commitFile(t, repo, "upstream-two.txt", "two\n", "main two")
	targetTip := mustGit(t, repo, "rev-parse", "main")
	mustGit(t, repo, "checkout", "orbit/empty")
	mustGit(t, repo, "rebase", "main")
	if got := mustGit(t, repo, "rev-parse", "orbit/empty"); got != targetTip {
		t.Fatalf("fast-forwarded branch tip = %s, want target tip %s", got, targetTip)
	}
	mustGit(t, repo, "checkout", "main")

	wtPath := filepath.Join(t.TempDir(), "wt")
	mustGit(t, repo, "worktree", "add", wtPath, "orbit/empty")
	const sessionID = "s-empty-fast-forward"
	mustGit(t, repo, "update-ref", baseRefName(sessionID), oldBase)
	wt := &Worktree{
		Path: wtPath, Branch: "orbit/empty", BaseSha: oldBase, RepoDir: repo, Session: sessionID,
	}
	rememberMergeTarget(sessionID, "main")
	defer forgetMergeTarget(sessionID)
	if err := os.WriteFile(filepath.Join(wtPath, "only-session-work.txt"), []byte("new\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	files, _ := liveDiff(wt)
	if got := wt.baseSha(); got != targetTip {
		t.Fatalf("dirty fast-forwarded branch base = %s, want %s", got, targetTip)
	}
	if len(files) != 1 || files[0].Path != "only-session-work.txt" {
		t.Fatalf("upstream commits leaked into the session diff: %+v", files)
	}
}

// repoRoot HEAD is not necessarily the branch this session will merge into. Main may contain the
// session while its remembered target (develop here) does not; tightening merely because
// tip==merge-base(HEAD, branch) would then move replayAnchor past work develop still needs.
func TestFreshenBaseShaDoesNotReanchorAgainstWrongTarget(t *testing.T) {
	repo := initRepo(t)
	fork := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "branch", "develop")
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feature.txt", "feature\n", "session work")
	mustGit(t, repo, "checkout", "main")
	mustGit(t, repo, "merge", "--ff-only", "orbit/feat")
	tip := mustGit(t, repo, "rev-parse", "main")
	if got := mustGit(t, repo, "merge-base", "HEAD", "orbit/feat"); got != tip {
		t.Fatalf("test requires tip == merge-base(repo HEAD, branch), got %s want %s", got, tip)
	}

	wtPath := filepath.Join(t.TempDir(), "wt")
	mustGit(t, repo, "worktree", "add", wtPath, "orbit/feat")
	const sessionID = "s-other-target"
	mustGit(t, repo, "update-ref", baseRefName(sessionID), fork)
	wt := &Worktree{
		Path: wtPath, Branch: "orbit/feat", BaseSha: fork, RepoDir: repo, Session: sessionID,
	}
	rememberMergeTarget(sessionID, "develop")
	defer forgetMergeTarget(sessionID)
	if err := os.WriteFile(filepath.Join(wtPath, "new-work.txt"), []byte("new\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	files, _ := liveDiff(wt)
	if got := wt.baseSha(); got != fork {
		t.Fatalf("base advanced to %s even though develop lacks the old work; want %s", got, fork)
	}
	if got := mustGit(t, repo, "rev-parse", baseRefName(sessionID)); got != fork {
		t.Fatalf("persisted base advanced against the wrong target: got %s want %s", got, fork)
	}
	paths := map[string]bool{}
	for _, file := range files {
		paths[file.Path] = true
	}
	if !paths["feature.txt"] || !paths["new-work.txt"] || len(paths) != 2 {
		t.Fatalf("diff must retain old work needed by develop plus new dirty work, got %+v", files)
	}
}

// effectiveBranch falls back to wt.Branch while HEAD is detached, which is useful for read-only
// status during a rebase. It must not authorize a durable base advance: a dirty detached checkout
// can be an in-progress/conflicted rebase whose final branch tip is not known yet.
func TestFreshenBaseShaDoesNotReanchorDetachedDirtyCheckout(t *testing.T) {
	repo := initRepo(t)
	fork := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feature.txt", "feature\n", "session work")
	mustGit(t, repo, "checkout", "main")
	mustGit(t, repo, "merge", "--ff-only", "orbit/feat")

	wtPath := filepath.Join(t.TempDir(), "wt")
	mustGit(t, repo, "worktree", "add", wtPath, "orbit/feat")
	mustGit(t, wtPath, "checkout", "--detach")
	if current := currentBranch(&Worktree{Path: wtPath}); current != "" {
		t.Fatalf("detached checkout unexpectedly reported branch %q", current)
	}
	const sessionID = "s-detached-dirty"
	mustGit(t, repo, "update-ref", baseRefName(sessionID), fork)
	wt := &Worktree{
		Path: wtPath, Branch: "orbit/feat", BaseSha: fork, RepoDir: repo, Session: sessionID,
	}
	rememberMergeTarget(sessionID, "main")
	defer forgetMergeTarget(sessionID)
	if err := os.WriteFile(filepath.Join(wtPath, "in-progress.txt"), []byte("partial\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	freshenBaseSha(wt)
	if got := wt.baseSha(); got != fork {
		t.Fatalf("detached dirty checkout advanced base to %s, want %s", got, fork)
	}
	if got := mustGit(t, repo, "rev-parse", baseRefName(sessionID)); got != fork {
		t.Fatalf("detached dirty checkout persisted base %s, want %s", got, fork)
	}
}

// TestBranchMergedInto_AfterMergeRecommit is the after-merge re-commit acceptance case: once a
// session's branch is merged, committing MORE work on the same branch must re-enable Merge (the
// branch is no longer fully in main) and re-base the diff on the merge point so it shows only the
// new delta — not the already-merged commits. Models production, where the repo root sits on the
// merge target (main) while isolated sessions run in their own worktrees, so resolveBaseSha's
// merge-base(HEAD, branch) candidate advances the base the moment new work lands.
func TestBranchMergedInto_AfterMergeRecommit(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir()) // throwaway rebase worktree lands under a temp ORBIT_HOME
	repo := initRepo(t)                 // main + base commit
	fork := mustGit(t, repo, "rev-parse", "HEAD")

	// A session forks orbit/foo at the fork point and commits one unit of work.
	mustGit(t, repo, "checkout", "-b", "orbit/foo")
	commitFile(t, repo, "a.txt", "a\n", "A")
	mustGit(t, repo, "checkout", "main")

	// Merge it to main (root is on main → fast-forward in place, as in production).
	if out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/foo", SessionID: "s1"}); out.Status != "merged" {
		t.Fatalf("merge failed: %q %s", out.Status, out.Message)
	}
	mergeTip := mustGit(t, repo, "rev-parse", "main")

	// Right after the merge: base stays at the fork, and the branch reads as "in main".
	base1 := resolveBaseSha(repo, "s1", "orbit/foo", fork)
	if base1 != fork {
		t.Errorf("base should stay at fork right after merge: want %s, got %s", fork, base1)
	}
	if !branchMergedInto(&Worktree{Branch: "orbit/foo", BaseSha: base1, RepoDir: repo, Session: "s1"}) {
		t.Error("branch should read as merged (✓ In main) right after the merge")
	}

	// The session commits MORE work on the same branch after the merge.
	mustGit(t, repo, "checkout", "orbit/foo")
	commitFile(t, repo, "g.txt", "g\n", "C (post-merge work)")
	mustGit(t, repo, "checkout", "main")

	// Base must advance to the merge tip (so the diff drops the already-merged commit)…
	base2 := resolveBaseSha(repo, "s1", "orbit/foo", base1)
	if base2 != mergeTip {
		t.Errorf("base must advance to the merge tip after new work: want %s, got %s", mergeTip, base2)
	}
	// …the branch must no longer read as merged (Merge button returns)…
	if branchMergedInto(&Worktree{Branch: "orbit/foo", BaseSha: base2, RepoDir: repo, Session: "s1"}) {
		t.Error("branch must NOT read as merged after new post-merge work — Merge should re-enable")
	}
	// …and the diff on the advanced base shows ONLY the new file, not the already-merged one.
	files := diffFiles(repo, base2, "orbit/foo")
	if len(files) != 1 || files[0].Path != "g.txt" {
		t.Errorf("diff should show only the new post-merge delta (g.txt), got %+v", files)
	}
}

// TestBranchMergedInto_CheckoutBFollowsNewBranch: when the agent runs `git checkout -b` inside the
// worktree, the merged-verdict must follow the worktree's ACTUAL HEAD, not the frozen fork branch.
// A session whose original branch is already in main but whose worktree has moved to a fresh,
// unmerged branch must read as NOT merged — so the bar surfaces the new branch instead of a stale
// "✓ In main".
func TestBranchMergedInto_CheckoutBFollowsNewBranch(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)

	// orbit/foo forks, does work, and is merged to main.
	mustGit(t, repo, "checkout", "-b", "orbit/foo")
	commitFile(t, repo, "a.txt", "a\n", "A")
	mustGit(t, repo, "checkout", "main")
	if out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/foo", SessionID: "s2"}); out.Status != "merged" {
		t.Fatalf("merge failed: %q %s", out.Status, out.Message)
	}

	// The session runs in a real worktree checked out on the (now-merged) orbit/foo.
	wtPath := filepath.Join(t.TempDir(), "wt")
	mustGit(t, repo, "worktree", "add", wtPath, "orbit/foo")
	wt := &Worktree{Path: wtPath, Branch: "orbit/foo", RepoDir: repo, Session: "s2"}

	// Baseline: still on the tracked branch → reads as merged (✓ In main).
	if got := currentBranch(wt); got != "orbit/foo" {
		t.Fatalf("worktree should be on orbit/foo, got %q", got)
	}
	originalTip := mustGit(t, repo, "rev-parse", "orbit/foo")
	if got := effectiveBranchSha(wt); got != originalTip {
		t.Fatalf("effective branch sha = %q, want tracked branch tip %q", got, originalTip)
	}
	if !branchMergedInto(wt) {
		t.Error("baseline: merged branch on its own worktree should read as In main")
	}

	// The agent starts fresh work on a new branch inside the worktree.
	mustGit(t, wtPath, "checkout", "-b", "feature-2")
	if err := os.WriteFile(filepath.Join(wtPath, "n.txt"), []byte("new\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, wtPath, "add", ".")
	mustGit(t, wtPath, "commit", "-m", "new branch work")

	// The verdict must follow the real HEAD (feature-2, unmerged) — NOT the frozen orbit/foo.
	if got := currentBranch(wt); got != "feature-2" {
		t.Fatalf("worktree should be on feature-2, got %q", got)
	}
	newTip := mustGit(t, repo, "rev-parse", "feature-2")
	if got := effectiveBranchSha(wt); got != newTip {
		t.Fatalf("effective branch sha = %q, want newly checked-out branch tip %q", got, newTip)
	}
	if newTip == originalTip {
		t.Fatal("test setup: new branch must advance past the original tip")
	}
	if branchMergedInto(wt) {
		t.Error("after checkout -b to an unmerged branch, must NOT read as In main (surface the new branch)")
	}
}

func TestEffectiveBranchShaMissingWorktree(t *testing.T) {
	if got := effectiveBranchSha(nil); got != "" {
		t.Fatalf("nil worktree sha = %q, want empty", got)
	}
	if got := effectiveBranchSha(&Worktree{}); got != "" {
		t.Fatalf("empty worktree sha = %q, want empty", got)
	}
}

// TestMergeToMainDirtyRootUnrelatedFileStillMerges pins the narrowed precondition: one stray
// uncommitted file in the machine's shared checkout used to fail EVERY session's merge with
// "main has uncommitted changes". Git only refuses a fast-forward over the files it would
// overwrite, so an unrelated edit must merge — and survive.
func TestMergeToMainDirtyRootUnrelatedFileStillMerges(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	commitFile(t, repo, "unrelated.txt", "committed\n", "add unrelated")

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")

	// Somebody left an edit in the shared checkout, on a file this merge doesn't touch.
	if err := os.WriteFile(filepath.Join(repo, "unrelated.txt"), []byte("local edit\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s-dirty-ok"})
	if out.Status != "merged" {
		t.Fatalf("expected merged despite an unrelated dirty file, got %q (%s)", out.Status, out.Message)
	}
	if _, err := git(repo, "cat-file", "-e", "main:feat.txt"); err != nil {
		t.Errorf("main should carry the merged work: %v", err)
	}
	got, err := os.ReadFile(filepath.Join(repo, "unrelated.txt"))
	if err != nil || string(got) != "local edit\n" {
		t.Errorf("the bystander's edit must survive the merge, got %q (%v)", string(got), err)
	}
}

// TestMergeToMainDirtyRootOverlappingFileErrors: when the dirty file IS one the fast-forward would
// overwrite, git refuses and we surface it — naming the checkout, not the branch. Nothing moves.
func TestMergeToMainDirtyRootOverlappingFileErrors(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "base.txt", "feature edit\n", "feat edits base")
	mustGit(t, repo, "checkout", "main")
	mainBefore := mustGit(t, repo, "rev-parse", "main")

	if err := os.WriteFile(filepath.Join(repo, "base.txt"), []byte("uncommitted local\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s-dirty-clash"})
	if out.Status != "error" {
		t.Fatalf("expected error when the ff would clobber a local edit, got %q (%s)", out.Status, out.Message)
	}
	// The message has to name the file both sides touched: "main has uncommitted changes" sent
	// people looking at their own branch for a problem that was somebody else's edit.
	for _, want := range []string{"checkout", "base.txt"} {
		if !strings.Contains(out.Message, want) {
			t.Errorf("error should mention %q, got: %s", want, out.Message)
		}
	}
	if mainAfter, _ := git(repo, "rev-parse", "main"); mainAfter != mainBefore {
		t.Errorf("main must not move when the ff is refused: %s → %s", mainBefore, mainAfter)
	}
	got, _ := os.ReadFile(filepath.Join(repo, "base.txt"))
	if string(got) != "uncommitted local\n" {
		t.Errorf("the local edit must be left alone, got %q", string(got))
	}
}

// TestMergeToMainWedgedRootNamesTheCheckout reproduces the outage this came from: a `git stash pop`
// that conflicted in the shared checkout leaves conflict stages with NO MERGE_HEAD, so every later
// merge fails. The message must blame the machine's checkout (and say it blocks every merge), and
// we must fail before staging a rebase worktree.
func TestMergeToMainWedgedRootNamesTheCheckout(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	commitFile(t, repo, "shared.txt", "v1\n", "add shared")

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")

	// A stash taken against the old content, then applied after main deleted the file: DU conflict.
	if err := os.WriteFile(filepath.Join(repo, "shared.txt"), []byte("stashed wip\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, repo, "stash", "push", "-m", "someone else's wip")
	mustGit(t, repo, "rm", "-q", "shared.txt")
	mustGit(t, repo, "commit", "-m", "refactor: drop shared.txt")
	_, _ = git(repo, "stash", "pop") // conflicts on purpose
	if st := inspectRepoRoot(repo); st.State != repoStateUnmerged {
		t.Fatalf("setup: expected an unmerged checkout, got %q (%v)", st.State, st.Paths)
	}
	mainBefore := mustGit(t, repo, "rev-parse", "main")

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s-wedged"})
	if out.Status != "error" {
		t.Fatalf("expected error on a wedged checkout, got %q (%s)", out.Status, out.Message)
	}
	for _, want := range []string{"unresolved merge", "every merge on this runner", "shared.txt"} {
		if !strings.Contains(out.Message, want) {
			t.Errorf("message should contain %q, got: %s", want, out.Message)
		}
	}
	if mainAfter, _ := git(repo, "rev-parse", "main"); mainAfter != mainBefore {
		t.Errorf("main must not move: %s → %s", mainBefore, mainAfter)
	}
	if _, err := os.Stat(rebaseScratchDir(repo)); !os.IsNotExist(err) {
		t.Error("must fail before staging the rebase worktree (even the kept one)")
	}
}

// TestInspectRepoRootClassifies covers the ordinary states plus the precedence rule: an operation
// in flight outranks the conflict stages it produced.
func TestInspectRepoRootClassifies(t *testing.T) {
	repo := initRepo(t)
	if st := inspectRepoRoot(repo); st.State != repoStateClean || st.Branch != "main" {
		t.Errorf("fresh repo = %+v, want clean on main", st)
	}
	if err := os.WriteFile(filepath.Join(repo, "base.txt"), []byte("edited\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	st := inspectRepoRoot(repo)
	if st.State != repoStateDirty || len(st.Paths) != 1 || st.Paths[0] != "base.txt" {
		t.Errorf("edited tree = %+v, want dirty on base.txt", st)
	}
	if st.Blocked() {
		t.Error("a merely dirty checkout must not read as blocked — merges still fast-forward into it")
	}

	// A conflicted real merge: MERGE_HEAD exists, so it classifies as an unfinished merge rather
	// than bare unmerged stages.
	mustGit(t, repo, "checkout", "--", "base.txt")
	mustGit(t, repo, "checkout", "-b", "side")
	commitFile(t, repo, "base.txt", "side\n", "side edit")
	mustGit(t, repo, "checkout", "main")
	commitFile(t, repo, "base.txt", "mainline\n", "main edit")
	_, _ = git(repo, "merge", "side") // conflicts on purpose
	st = inspectRepoRoot(repo)
	if st.State != repoStateMerge {
		t.Fatalf("mid-merge = %+v, want %q", st, repoStateMerge)
	}
	if !st.Blocked() || !strings.Contains(st.BlockedMessage("main"), "unfinished merge") {
		t.Errorf("mid-merge should be blocked and say so: %+v / %s", st, st.BlockedMessage("main"))
	}
}

// The overlap has to be caught BEFORE the push. Otherwise the branch lands on origin while the
// local fast-forward is refused, and the user is told the merge failed by a machine that has
// already published it. Reproduces the real case: someone left an edit in the shared checkout on
// a file this branch also changes.
func TestMergeToMainOverlappingDirtyRootFailsBeforePushing(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	bare := addOriginBare(t, repo)
	originBefore := mustGit(t, bare, "rev-parse", "main")

	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "base.txt", "branch edit\n", "branch edits base")
	mustGit(t, repo, "checkout", "main")
	// Somebody else's uncommitted edit, on the same file — believed committed on their own branch.
	if err := os.WriteFile(filepath.Join(repo, "base.txt"), []byte("someone else's wip\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s-clash-push"})
	if out.Status != "error" {
		t.Fatalf("expected error, got %q (%s)", out.Status, out.Message)
	}
	if originAfter, _ := git(bare, "rev-parse", "main"); originAfter != originBefore {
		t.Errorf("origin must not advance when the local ff can't follow: %s → %s", originBefore, originAfter)
	}
	if !strings.Contains(out.Message, "base.txt") {
		t.Errorf("message should name the contended file, got: %s", out.Message)
	}
	got, _ := os.ReadFile(filepath.Join(repo, "base.txt"))
	if string(got) != "someone else's wip\n" {
		t.Errorf("the bystander's edit must be untouched, got %q", string(got))
	}
}

// The fork base is the workDir's HEAD, and a merge target must NOT move it. defaultMergeTarget is
// written back implicitly by every explicit "Merge to…" pick (SessionsService.mergeToMain), so
// forking from it would turn one one-off merge into a permanent re-basing of that agent's later
// sessions. Sessions follow the shared checkout instead.
func TestSetupWorktreeForksFromWorkdirHead(t *testing.T) {
	for _, tc := range []struct{ name, target string }{
		{"no merge target", ""},
		{"merge target behind HEAD", "develop"},
		{"merge target not local", "release/2.0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("ORBIT_HOME", t.TempDir())
			repo := initRepo(t)
			mustGit(t, repo, "branch", "develop") // a local target, one commit behind main
			commitFile(t, repo, "main-only.txt", "main\n", "main advances past develop")
			head := mustGit(t, repo, "rev-parse", "HEAD")

			job := &ClaimedSession{SessionID: "s-base", Branch: "orbit/feat", MergeTarget: tc.target}
			execDir := setupWorktree(job, repo)

			if job.IsolationStatus != isoWorktree || job.WT == nil {
				t.Fatalf("expected worktree isolation, got %q (wt=%v)", job.IsolationStatus, job.WT)
			}
			if job.WT.BaseSha != head {
				t.Errorf("BaseSha = %s, want workDir HEAD %s", job.WT.BaseSha, head)
			}
			if ref := mustGit(t, repo, "rev-parse", baseRefName("s-base")); ref != head {
				t.Errorf("persisted base ref = %s, want workDir HEAD %s", ref, head)
			}
			// The checkout starts from what the shared repo currently has, target or no target.
			if _, err := os.Stat(filepath.Join(execDir, "main-only.txt")); err != nil {
				t.Errorf("checkout must carry the workDir's current work: %v", err)
			}
		})
	}
}

// A session forked from main and merged into a DIFFERENT target must carry only its own commits
// there. Before the fork point anchored the replay, `git rebase develop` replayed everything in
// develop..orbit/feat — main's unrelated commits included — and reported a clean "merged".
func TestMergeToMainReplaysOnlySessionCommits(t *testing.T) {
	// Two ways the runner learns the fork point: its own ref while the checkout is alive, and the
	// control plane's record once the checkout (and the ref with it) is gone.
	for _, tc := range []struct {
		name                 string
		localRef, fromServer bool
	}{
		{"local base ref", true, false},
		{"base sha from the control plane", false, true},
		{"both agree", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("ORBIT_HOME", t.TempDir())
			repo := initRepo(t)
			mustGit(t, repo, "branch", "develop") // the merge target, left behind by main
			commitFile(t, repo, "main-only.txt", "main\n", "someone else's main commit")
			fork := mustGit(t, repo, "rev-parse", "HEAD") // where setupWorktree forked the session
			mustGit(t, repo, "checkout", "-b", "orbit/feat")
			commitFile(t, repo, "feat.txt", "feature\n", "session work")
			mustGit(t, repo, "checkout", "main")
			if tc.localRef {
				mustGit(t, repo, "update-ref", baseRefName("s-anchor"), fork)
			}
			req := MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s-anchor", TargetBranch: "develop"}
			if tc.fromServer {
				req.BaseSha = fork
			}

			out := mergeToMain(req)
			if out.Status != "merged" {
				t.Fatalf("expected merged, got %q (%s)", out.Status, out.Message)
			}
			if _, err := git(repo, "cat-file", "-e", "develop:feat.txt"); err != nil {
				t.Errorf("develop must carry the session's work: %v", err)
			}
			if _, err := git(repo, "cat-file", "-e", "develop:main-only.txt"); err == nil {
				t.Error("develop must NOT carry main's unrelated commit")
			}
			// The status bar must agree the work landed, or the Merge button never clears.
			wt := &Worktree{Branch: "orbit/feat", BaseSha: fork, RepoDir: repo, Session: "s-anchor"}
			rememberMergeTarget(wt.Session, "develop")
			defer forgetMergeTarget(wt.Session)
			if !branchMergedInto(wt) {
				t.Error("branchMergedInto must see the session's work in develop")
			}
		})
	}
}

// An anchor that can't be proven to be this branch's fork point is ignored rather than trusted:
// replaying from the wrong commit would silently drop session commits from the merge. The merge
// then behaves exactly as it did before the anchor existed.
func TestMergeToMainIgnoresUntrustworthyAnchor(t *testing.T) {
	for _, tc := range []struct{ name, baseSha string }{
		{"unknown commit", "0000000000000000000000000000000000000000"},
		{"not this branch's history", "refs/heads/sidetrack"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("ORBIT_HOME", t.TempDir())
			repo := initRepo(t)
			mustGit(t, repo, "branch", "develop")
			commitFile(t, repo, "main-only.txt", "main\n", "someone else's main commit")
			mustGit(t, repo, "checkout", "-b", "sidetrack")
			commitFile(t, repo, "side.txt", "side\n", "unrelated branch")
			mustGit(t, repo, "checkout", "main")
			mustGit(t, repo, "checkout", "-b", "orbit/feat")
			commitFile(t, repo, "feat.txt", "feature\n", "session work")
			mustGit(t, repo, "checkout", "main")

			baseSha := tc.baseSha
			if strings.HasPrefix(baseSha, "refs/") {
				baseSha = mustGit(t, repo, "rev-parse", baseSha)
			}
			out := mergeToMain(MergeCommand{
				WorkDir: repo, Branch: "orbit/feat", SessionID: "s-bad", TargetBranch: "develop", BaseSha: baseSha,
			})
			if out.Status != "merged" {
				t.Fatalf("expected merged, got %q (%s)", out.Status, out.Message)
			}
			if _, err := git(repo, "cat-file", "-e", "develop:feat.txt"); err != nil {
				t.Errorf("the session's work must land whatever the anchor says: %v", err)
			}
			if _, err := git(repo, "cat-file", "-e", "develop:side.txt"); err == nil {
				t.Error("an unrelated branch's commit must never be replayed")
			}
		})
	}
}

// §1.5 L10 of docs/project-integration-line-contract.md: a code task's checkout forks from the tip
// of its project's integration line, as the SOURCE handshake froze it — not from the shared
// checkout's HEAD. Real git and the real handshake: the ref is a project branch that exists only on
// the authority, and the workDir sits on main, whose tip differs.
func TestWorktreeForksFromIntegrationRefTip(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	origin, clone, mainTip := originAndClone(t)
	mustGit(t, origin, "checkout", "-b", "project/p1")
	commitFile(t, origin, "landed.txt", "landed on the project line\n", "a prerequisite lands on the project branch")
	lineTip := mustGit(t, origin, "rev-parse", "HEAD")
	mustGit(t, origin, "checkout", "main")
	if lineTip == mainTip {
		t.Fatal("fixture: the project branch tip must differ from main's")
	}

	srv := newPinServer(t)
	job := selectedJob(clone)
	job.Source.Ref = "refs/heads/project/p1"
	if err := ensureSourcePinned(context.Background(), NewTransport(srv.URL, "tok"), job); err != nil {
		t.Fatalf("ensureSourcePinned: %v", err)
	}
	execDir := setupWorktree(job, clone)

	if job.WT == nil || job.IsolationStatus != isoWorktree {
		t.Fatalf("no worktree: isolation=%q", job.IsolationStatus)
	}
	if got := job.WT.baseSha(); got != lineTip {
		t.Errorf("worktree base = %s, want the integration line's tip %s (the workDir HEAD is %s)", got, lineTip, mainTip)
	}
	if got := mustGit(t, execDir, "rev-parse", "HEAD"); got != lineTip {
		t.Errorf("checkout HEAD = %s, want %s", got, lineTip)
	}
	if got := mustGit(t, clone, "rev-parse", baseRefName(job.SessionID)); got != lineTip {
		t.Errorf("persisted base ref = %s, want %s", got, lineTip)
	}
	// The shared checkout is an input to nothing here, and nothing here moves it.
	if got := mustGit(t, clone, "symbolic-ref", "--short", "HEAD"); got != "main" {
		t.Errorf("shared checkout switched to %q", got)
	}
	if got := mustGit(t, clone, "rev-parse", "HEAD"); got != mainTip {
		t.Errorf("shared checkout moved to %s", got)
	}

	// Control on the same fixture: a Legacy session still forks from the workDir's HEAD (PSC SR45),
	// which is also what shows the assertions above can tell the two baselines apart.
	legacy := &ClaimedSession{SessionID: "s-legacy-control", Branch: "orbit/legacy-control"}
	setupWorktree(legacy, clone)
	if legacy.WT == nil {
		t.Fatalf("Legacy control session was not isolated: %q", legacy.IsolationStatus)
	}
	if got := legacy.WT.baseSha(); got != mainTip {
		t.Errorf("Legacy session base = %s, want the workDir HEAD %s", got, mainTip)
	}
}

// pinnedJob is a code task's session as a claim delivers it once its SOURCE is frozen.
func pinnedJob(workDir, sessionID, baseSha string, requiredContains ...string) *ClaimedSession {
	job := selectedJob(workDir)
	job.SessionID = sessionID
	job.Branch = "orbit/" + sessionID
	job.Source.State = sourceStatePinned
	job.Source.BaseSha = baseSha
	job.Source.RequiredContains = requiredContains
	return job
}

// assertRefusedWithoutCheckout is PSC SR33 as setupWorktree's caller sees a refused run: one stable
// code, no dir to run in, and nothing isolated or shared.
func assertRefusedWithoutCheckout(t *testing.T, job *ClaimedSession, execDir, wantCode string) {
	t.Helper()
	if job.WT != nil {
		t.Fatalf("a checkout was created on %s for a run that must be refused", job.WT.baseSha())
	}
	if execDir != "" {
		t.Errorf("execDir = %q; a refused run has nowhere to run", execDir)
	}
	if job.IsolationStatus == isoShared || job.IsolationStatus == isoSharedNoGit {
		t.Errorf("isolation = %q: the run degraded to the shared workDir", job.IsolationStatus)
	}
	if job.SourceRefusal == nil || job.SourceRefusal.Code != wantCode {
		t.Errorf("refusal = %+v, want code %s", job.SourceRefusal, wantCode)
	}
}

// L10's containment check (PSC gate G5): a pinned base that does not contain every prerequisite
// commit the session was created to build on is refused before anything is checked out.
func TestWorktreeRefusesUnlandedRequiredContains(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	mustGit(t, repo, "checkout", "-b", "project/p1")
	commitFile(t, repo, "landed.txt", "landed\n", "prerequisite A lands on the project line")
	landed := mustGit(t, repo, "rev-parse", "HEAD")
	commitFile(t, repo, "line.txt", "line\n", "the project line moves on")
	lineTip := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "checkout", "-b", "task/b", "main")
	commitFile(t, repo, "unlanded.txt", "unlanded\n", "prerequisite B, never landed on the line")
	unlanded := mustGit(t, repo, "rev-parse", "HEAD")
	mustGit(t, repo, "checkout", "main")

	job := pinnedJob(repo, "s-unlanded", lineTip, landed, unlanded)
	execDir := setupWorktree(job, repo)
	assertRefusedWithoutCheckout(t, job, execDir, sourceRefusalDependencyNotLanded)
	if branchExists(repo, job.Branch) {
		t.Errorf("branch %s was created for a refused run", job.Branch)
	}

	// The same repository with only the landed prerequisite, so a check that refused everything
	// cannot pass.
	admitted := pinnedJob(repo, "s-landed", lineTip, landed)
	setupWorktree(admitted, repo)
	if admitted.WT == nil || admitted.SourceRefusal != nil {
		t.Fatalf("a base that contains its prerequisite was refused: %+v", admitted.SourceRefusal)
	}
	if got := admitted.WT.baseSha(); got != lineTip {
		t.Errorf("admitted base = %s, want %s", got, lineTip)
	}
}

// PSC SR33: when the pinned commit cannot become this run's checkout, the run is refused with a
// stable code. It never forks from the workDir's HEAD, never runs in the workDir, and never creates
// or `git init`s it — each of which the Legacy path does on the same input.
func TestWorktreeRefusesToFallBackWhenThePinCannotBeCheckedOut(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	head := mustGit(t, repo, "rev-parse", "HEAD")

	t.Run("the pinned commit is not in this repository or on its remote", func(t *testing.T) {
		repo := initRepo(t)
		addOriginBare(t, repo)
		job := pinnedJob(repo, "s-missing-object", strings.Repeat("ab", 20))
		assertRefusedWithoutCheckout(t, job, setupWorktree(job, repo), sourceRefusalShaUnavailable)
	})
	t.Run("git worktree add fails", func(t *testing.T) {
		job := pinnedJob(repo, "s-add-fails", head)
		// A ref D/F conflict keeps branchExists(job.Branch) false while making `git worktree add -b` fail.
		mustGit(t, repo, "branch", job.Branch+"/conflict")
		assertRefusedWithoutCheckout(t, job, setupWorktree(job, repo), sourceRefusalCheckoutFailed)
		if _, err := git(repo, "rev-parse", "--verify", "--quiet", baseRefName(job.SessionID)); err == nil {
			t.Error("a refused checkout left its base ref behind")
		}
	})
	t.Run("the session has no branch to isolate on", func(t *testing.T) {
		job := pinnedJob(repo, "s-no-branch", head)
		job.Branch = ""
		assertRefusedWithoutCheckout(t, job, setupWorktree(job, repo), sourceRefusalWorktreeRequired)
	})
	t.Run("the workDir is not a git checkout", func(t *testing.T) {
		missing := filepath.Join(t.TempDir(), "never-created")
		job := pinnedJob(missing, "s-not-a-repo", head)
		job.AutoInitGit = true
		assertRefusedWithoutCheckout(t, job, setupWorktree(job, missing), sourceRefusalWorktreeRequired)
		if _, err := os.Stat(missing); !os.IsNotExist(err) {
			t.Errorf("the workDir was created (stat err %v); a refused run writes nothing", err)
		}
	})
}

// A target this checkout lacks: refused unless the owner asked for it, else created from origin's
// main and published, with the merge landing on it and main left alone.
func TestMergeToMainCreatesMissingTarget(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	addOriginBare(t, repo)
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")
	mainBefore := mustGit(t, repo, "rev-parse", "main")
	req := MergeCommand{WorkDir: repo, Branch: "orbit/feat", TargetBranch: "develop", SessionID: "s-new"}

	if out := mergeToMain(req); out.Status != "error" || !strings.Contains(out.Message, "not found") {
		t.Fatalf("a missing target without CreateTarget = %q (%s), want not found", out.Status, out.Message)
	}
	if branchExists(repo, "develop") {
		t.Fatal("a refused merge must not create the target")
	}

	req.CreateTarget = true
	out := mergeToMain(req)
	if out.Status != "merged" || out.TargetBranch != "develop" {
		t.Fatalf("merge = %q into %q (%s)", out.Status, out.TargetBranch, out.Message)
	}
	mustGit(t, repo, "cat-file", "-e", "develop:feat.txt")
	if remote := strings.Fields(mustGit(t, repo, "ls-remote", "origin", "refs/heads/develop")); len(remote) == 0 || remote[0] != out.MergedSha {
		t.Errorf("origin's develop = %v, want %s", remote, out.MergedSha)
	}
	if after := mustGit(t, repo, "rev-parse", "main"); after != mainBefore {
		t.Errorf("main moved: %s → %s", mainBefore, after)
	}
}

// A target only origin has is used as origin has it, whoever asked.
func TestMergeToMainUsesTargetOnlyOnOrigin(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	addOriginBare(t, repo)
	mustGit(t, repo, "checkout", "-b", "develop")
	commitFile(t, repo, "dev.txt", "dev\n", "develop work")
	mustGit(t, repo, "push", "origin", "develop")
	mustGit(t, repo, "checkout", "main")
	mustGit(t, repo, "branch", "-D", "develop")
	mustGit(t, repo, "update-ref", "-d", "refs/remotes/origin/develop")
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")

	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/feat", TargetBranch: "develop", SessionID: "s-origin"})
	if out.Status != "merged" {
		t.Fatalf("merge = %q (%s)", out.Status, out.Message)
	}
	mustGit(t, repo, "cat-file", "-e", "origin/develop:dev.txt")
	mustGit(t, repo, "cat-file", "-e", "origin/develop:feat.txt")
}

// With no origin the new target is a local branch; a name git or Orbit refuses creates nothing.
func TestMergeToMainCreatesLocalTargetAndRefusesBadNames(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo := initRepo(t)
	mustGit(t, repo, "checkout", "-b", "orbit/feat")
	commitFile(t, repo, "feat.txt", "feature\n", "feat work")
	mustGit(t, repo, "checkout", "main")
	req := MergeCommand{WorkDir: repo, Branch: "orbit/feat", SessionID: "s-local", CreateTarget: true}
	for _, name := range []string{"bad name", "-x", "orbit/other"} {
		req.TargetBranch = name
		if out := mergeToMain(req); out.Status != "error" || !strings.Contains(out.Message, "can't be used") {
			t.Errorf("target %q = %q (%s), want refused", name, out.Status, out.Message)
		}
	}
	req.TargetBranch = "develop"
	if out := mergeToMain(req); out.Status != "merged" {
		t.Fatalf("merge = %q (%s)", out.Status, out.Message)
	}
	mustGit(t, repo, "cat-file", "-e", "develop:feat.txt")
}
