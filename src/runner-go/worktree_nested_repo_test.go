package main

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// nestedRepos adds two repositories inside the checkout that have no commit, as the 2026-12-06 walk's escape
// fixtures did (walk-esc/a/b/nested/), one holding a file, beside an ordinary untracked file. `git add -A` refuses
// such a repository ("does not have a commit checked out") and then stages nothing at all.
func nestedRepos(t *testing.T, wt *Worktree) {
	t.Helper()
	for _, dir := range []string{"esc/a/b/nested", "esc/empty"} {
		if err := os.MkdirAll(filepath.Join(wt.Path, dir), 0o755); err != nil {
			t.Fatal(err)
		}
		mustGit(t, filepath.Join(wt.Path, dir), "init", "-q")
	}
	for name, body := range map[string]string{"esc/a/b/nested/inner.txt": "inner\n", "esc/plain.txt": "plain\n"} {
		if err := os.WriteFile(filepath.Join(wt.Path, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func changedPaths(files []ChangedFile) []string {
	var paths []string
	for _, f := range files {
		paths = append(paths, f.Path)
	}
	return paths
}

// The end of a run commits everything git can hold, beside a repository with no commit, and reports it.
func TestFinalizeCommitsBesideANestedRepositoryWithoutACommit(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	wt := sessionWorktree(t, "sNestedEmpty")
	nestedRepos(t, wt)

	files, _, err := finalizeWorktree(wt, true)
	if err != nil {
		t.Fatalf("finalize failed: %v", err)
	}
	for _, name := range []string{"work.txt", "esc/plain.txt"} {
		if _, err := git(wt.RepoDir, "cat-file", "-e", wt.Branch+":"+name); err != nil {
			t.Errorf("%s is not on branch %s: %v", name, wt.Branch, err)
		}
		if !slices.Contains(changedPaths(files), name) {
			t.Errorf("changedFiles %v does not report %s", changedPaths(files), name)
		}
	}
	// What git cannot hold stays where it is, untracked, and the checkout says it is not clean.
	if _, err := os.Stat(filepath.Join(wt.Path, "esc/a/b/nested/inner.txt")); err != nil {
		t.Fatal(err)
	}
	if status := mustGit(t, wt.Path, "status", "--porcelain", "--untracked-files=all"); !strings.Contains(status, "?? esc/a/b/nested/") {
		t.Fatalf("the nested repository should stay untracked: %q", status)
	}
	if !worktreeIsDirty(wt) {
		t.Fatal("a checkout still holding the nested repository reads as clean")
	}
}

// The live diff a running session reports reads the same staging, and reported nothing at all.
func TestLiveDiffReportsFilesBesideANestedRepositoryWithoutACommit(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	wt := sessionWorktree(t, "sNestedLive")
	nestedRepos(t, wt)

	got := changedPaths(liveDiffStat(wt))
	for _, name := range []string{"work.txt", "esc/plain.txt"} {
		if !slices.Contains(got, name) {
			t.Errorf("live changedFiles %v does not report %s", got, name)
		}
	}
}

// §6.7.10 at a session's end, as the walk set it up: a post-commit hook in the common .git with core.hooksPath
// unset, a read-write mount that has ended, and a nested repository with no commit. The automatic commit is made,
// runs no hook, and consumes the mark.
func TestFinalizeAfterReadWriteMountRunsNoHookAndConsumesTheMark(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	wt := sessionWorktree(t, "sNestedHook")
	ran := filepath.Join(t.TempDir(), "ran")
	t.Setenv("ORBIT_TEST_HOOK_MARK", ran)
	hook := filepath.Join(wt.RepoDir, ".git", "hooks", "post-commit")
	if err := os.MkdirAll(filepath.Dir(hook), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(hook, []byte("#!/bin/sh\necho ran >> \"$ORBIT_TEST_HOOK_MARK\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Control: the hook runs on a commit made by hand, as faf1d2f6 ran it.
	mustGit(t, wt.Path, "add", "work.txt")
	mustGit(t, wt.Path, "commit", "-q", "-m", "control")
	if _, err := os.Stat(ran); err != nil {
		t.Fatal("the hook did not run on the control commit, so this test could not see it run:", err)
	}
	if err := os.Remove(ran); err != nil {
		t.Fatal(err)
	}
	head := mustGit(t, wt.Path, "rev-parse", "HEAD")

	done, err := beginWorktreeMount(wt.Session, wt.Path)
	if err != nil {
		t.Fatal(err)
	}
	nestedRepos(t, wt) // written while the mount was attached
	done()             // the mount ended before the session did (the sandbox stopped)

	if _, _, err := finalizeWorktree(wt, true); err != nil {
		t.Fatalf("finalize failed: %v", err)
	}
	if mustGit(t, wt.Path, "rev-parse", "HEAD") == head {
		t.Fatal("no automatic commit was made")
	}
	if _, err := git(wt.RepoDir, "cat-file", "-e", wt.Branch+":esc/plain.txt"); err != nil {
		t.Fatal("esc/plain.txt is not on the branch:", err)
	}
	if _, err := os.Stat(ran); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the post-commit hook ran on the commit after a read-write mount:", err)
	}
	_, mark := worktreeMountMark(wt.Session, wt.Path)
	if _, err := os.Stat(mark); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the mount mark was not consumed:", err)
	}
}
