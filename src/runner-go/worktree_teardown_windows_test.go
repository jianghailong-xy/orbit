//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// A process left running in a session's checkout holds its directory and its open files, and Windows will not delete
// either: removeWorktree ends it first, and the checkout goes. A process in a neighbouring directory whose name
// merely starts the same is a bystander and is left running.
func TestRemoveWorktreeEndsWhatStillRunsInTheCheckout(t *testing.T) {
	wt := sessionWorktree(t, "sWinTeardown")
	finalizeWorktree(wt, false)
	if !checkoutWorkIsCaptured(wt) {
		t.Fatal("fixture: the session's work is not on its branch")
	}
	holdOpen := func(dir, file string) *exec.Cmd {
		t.Helper()
		ready := filepath.Join(t.TempDir(), "ready")
		script := "$f = [IO.File]::Open('" + file + "', 'OpenOrCreate', 'Read', 'Read'); " +
			"Set-Content -LiteralPath '" + ready + "' 'ok'; Start-Sleep 120"
		cmd := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-Command", script)
		cmd.Dir = dir
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
		for deadline := time.Now().Add(30 * time.Second); ; time.Sleep(50 * time.Millisecond) {
			if _, err := os.Stat(ready); err == nil {
				return cmd
			}
			if time.Now().After(deadline) {
				t.Fatalf("the process in %s never opened %s", dir, file)
			}
		}
	}
	bystanderDir := wt.Path + "-2"
	if err := os.Mkdir(bystanderDir, 0o755); err != nil {
		t.Fatal(err)
	}
	parked := holdOpen(wt.Path, "work.txt")
	bystander := holdOpen(bystanderDir, "mine.txt")

	removeWorktree(wt, nil)

	if _, err := os.Stat(wt.Path); !os.IsNotExist(err) {
		t.Fatalf("the checkout is still on disk after its removal: %v", err)
	}
	exited := make(chan error, 1)
	go func() { exited <- parked.Wait() }()
	select {
	case <-exited:
	case <-time.After(10 * time.Second):
		t.Fatal("the process parked in the checkout is still running")
	}
	if err := testKill(bystander.Process.Pid, 0); err != nil {
		t.Fatalf("the bystander in %s was ended too: %v", bystanderDir, err)
	}
	if out, err := git(wt.RepoDir, "worktree", "list", "--porcelain"); err != nil || filepath.Base(wt.Path) == "" || containsPath(out, wt.Path) {
		t.Fatalf("git still lists the checkout: %v\n%s", err, out)
	}
}

func containsPath(list, path string) bool {
	want := filepath.ToSlash(path)
	for _, line := range splitLines(list) {
		if line == "worktree "+want {
			return true
		}
	}
	return false
}
