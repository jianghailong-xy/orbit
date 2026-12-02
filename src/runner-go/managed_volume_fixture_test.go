package main

import (
	"os"
	"path/filepath"
	"testing"
)

// managedVolume is a managed runner's volume in miniature: HOME, ORBIT_HOME below it, the workspace's
// repository under reposRoot with two commits, and a session's worktree on its own branch.
type managedVolume struct {
	repo, worktree, gitDir string
}

func newManagedVolume(t *testing.T) managedVolume {
	t.Helper()
	home := t.TempDir()
	setTestUserHome(t, home)
	t.Setenv("ORBIT_HOME", filepath.Join(home, ".orbit"))
	repo := filepath.Join(reposRoot(), "default")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	mustGit(t, repo, "init", "-b", "main")
	mustGit(t, repo, "config", "user.email", "test@orbit")
	mustGit(t, repo, "config", "user.name", "Test")
	commitFile(t, repo, "base.txt", "base\n", "base")
	commitFile(t, repo, "second.txt", "second\n", "second")
	worktree := filepath.Join(worktreesDir(), "sess-1")
	mustGit(t, repo, "worktree", "add", "-b", "orbit/sess-1", worktree)
	commitFile(t, worktree, "session.txt", "session\n", "session work")
	return managedVolume{repo: repo, worktree: worktree, gitDir: filepath.Join(repo, ".git")}
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}
