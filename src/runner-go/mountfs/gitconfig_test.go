package mountfs

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A4c: the configuration files are looked at again at most once per gitCheckEvery, and a change is
// read at the first look after it.
func TestGitConfigCheckedAtMostEveryWindow(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "config")
	mustOK(t, os.WriteFile(file, []byte("a"), 0o644))
	now := time.Unix(1000, 0)
	reads := 0
	g := &gitConfig{root: dir, configFiles: []string{file}, now: func() time.Time { return now },
		list: func() ([]byte, error) { reads++; return nil, nil }}
	step := func(d time.Duration, want int) {
		t.Helper()
		now = now.Add(d)
		if _, err := g.current(); err != nil {
			t.Fatal(err)
		}
		if reads != want {
			t.Fatalf("after %v: %d reads, want %d", d, reads, want)
		}
	}
	step(0, 1)
	mustOK(t, os.WriteFile(file, []byte("changed"), 0o644))
	step(10*time.Millisecond, 1)               // inside the window: the old answer stands
	step(gitCheckEvery-10*time.Millisecond, 2) // the window has passed: the change is read
	step(gitCheckEvery, 2)                     // looked again, nothing changed
	mustOK(t, os.WriteFile(file, []byte("changed again"), 0o644))
	step(gitCheckEvery-time.Millisecond, 2)
	step(time.Millisecond, 3)
	now = now.Add(-time.Hour) // a clock stepped back never holds a stale answer
	mustOK(t, os.WriteFile(file, []byte("x"), 0o644))
	step(0, 4)
}

func TestGitConfigBareProgramAndDirMtime(t *testing.T) {
	dir := t.TempDir()
	now := time.Unix(1000, 0)
	reads := 0
	// Bare program names like core.editor=vim are PATH lookups, not worktree paths;
	// relative paths like core.hooksPath=hooks still protect hooks without re-reading
	// git config on unrelated creates in the worktree root.
	cfgOut := []byte("file:/etc/gitconfig\x00core.editor\nvim\x00file:/etc/gitconfig\x00core.hooksPath\nhooks\x00file:/etc/gitconfig\x00core.pager\n./scripts/pager\x00")
	g := &gitConfig{root: dir, now: func() time.Time { return now },
		list: func() ([]byte, error) { reads++; return cfgOut, nil }}

	computed, err := g.current()
	if err != nil {
		t.Fatal(err)
	}
	if reads != 1 {
		t.Fatalf("reads = %d, want 1", reads)
	}
	if denied([]string{"vim"}, computed) {
		t.Fatalf("bare core.editor=vim should not deny worktree path vim: %v", computed)
	}
	if !denied([]string{"hooks"}, computed) || !denied([]string{"scripts", "pager"}, computed) {
		t.Fatalf("expected hooks and scripts/pager to be denied: %v", computed)
	}

	// Creating an unrelated directory in the worktree root bumps dir's mtime but must
	// not trigger a git config re-read after gitCheckEvery.
	mustOK(t, os.Mkdir(filepath.Join(dir, "out"), 0o755))
	now = now.Add(time.Second)
	if _, err := g.current(); err != nil {
		t.Fatal(err)
	}
	if reads != 1 {
		t.Fatalf("unrelated root mkdir triggered git config re-read: reads = %d, want 1", reads)
	}

	// Creating the absent watched path itself must still trigger a re-read.
	mustOK(t, os.Mkdir(filepath.Join(dir, "hooks"), 0o755))
	now = now.Add(time.Second)
	if _, err := g.current(); err != nil {
		t.Fatal(err)
	}
	if reads != 2 {
		t.Fatalf("creating watched path did not trigger re-read: reads = %d, want 2", reads)
	}
}
