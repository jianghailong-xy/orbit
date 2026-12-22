package mountfs

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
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

func hasComputedPath(computed [][]string, want []string) bool {
	for _, c := range computed {
		if slices.Equal(c, want) {
			return true
		}
	}
	return false
}

// Absent relative program or hook paths cause gitConfig to watch existing ancestor directories
// (including root itself). Unrelated child mutations update a directory's mtime/size and must not
// force a git config reload, while creating the configured path, editing a config file, or
// replacing an ancestor with a symlink must still reload.
func TestGitConfigDoesNotReloadOnWatchedDirMutations(t *testing.T) {
	root := t.TempDir()
	cfgDir := t.TempDir()
	cfgFile := filepath.Join(cfgDir, "gitconfig")
	mustOK(t, os.WriteFile(cfgFile, []byte("initial"), 0o644))
	now := time.Unix(2000, 0)
	reads := 0
	raw := []byte("file:" + cfgFile + "\x00filter.lfs.clean\n./git-lfs clean -- %f\x00file:" + cfgFile + "\x00core.hooksPath\nhooks\x00")
	g := &gitConfig{
		root:        root,
		configFiles: []string{cfgFile},
		now:         func() time.Time { return now },
		list:        func() ([]byte, error) { reads++; return raw, nil },
	}
	computed, err := g.current()
	mustOK(t, err)
	if reads != 1 {
		t.Fatalf("initial reads = %d, want 1", reads)
	}
	if _, ok := g.watched[root]; !ok {
		t.Fatalf("expected root %q in watched map, got %v", root, g.watched)
	}
	if !hasComputedPath(computed, []string{"git-lfs"}) || !hasComputedPath(computed, []string{"hooks"}) {
		t.Fatalf("computed = %v, want git-lfs and hooks", computed)
	}

	// Mutate unrelated children in root to change root's mtime and size.
	for i := 0; i < 20; i++ {
		mustOK(t, os.WriteFile(filepath.Join(root, fmt.Sprintf("file_%02d.txt", i)), []byte("x"), 0o644))
	}
	mustOK(t, os.Remove(filepath.Join(root, "file_00.txt")))
	now = now.Add(gitCheckEvery)
	if _, err := g.current(); err != nil {
		t.Fatal(err)
	}
	if reads != 1 {
		t.Fatalf("reads after unrelated root mutations = %d, want 1", reads)
	}

	// Creating the absent configured path itself must trigger a reload.
	mustOK(t, os.WriteFile(filepath.Join(root, "hooks"), []byte("h"), 0o644))
	now = now.Add(gitCheckEvery)
	if _, err := g.current(); err != nil {
		t.Fatal(err)
	}
	if reads != 2 {
		t.Fatalf("reads after creating hooks = %d, want 2", reads)
	}

	// Editing the watched config file must still trigger a reload.
	mustOK(t, os.WriteFile(cfgFile, []byte("initial-modified-longer"), 0o644))
	now = now.Add(gitCheckEvery)
	if _, err := g.current(); err != nil {
		t.Fatal(err)
	}
	if reads != 3 {
		t.Fatalf("reads after editing cfgFile = %d, want 3", reads)
	}

	t.Run("symlink-ancestor-replacement", func(t *testing.T) {
		// The server hands gitConfig its root's final path (New). A temporary directory need not be one: a Windows
		// CI runner names it by a short name (RUNNER~1), and macOS through a link (/var).
		sroot, err := filepath.EvalSymlinks(t.TempDir())
		mustOK(t, err)
		realDir := filepath.Join(sroot, "real")
		mustOK(t, os.Mkdir(realDir, 0o755))
		subLink := filepath.Join(sroot, "sub")
		if err := os.Symlink(realDir, subLink); err != nil {
			t.Skipf("symlinks unavailable: %v", err)
		}
		mustOK(t, os.Remove(subLink))

		snow := time.Unix(3000, 0)
		sreads := 0
		scfg := filepath.Join(t.TempDir(), "gitconfig")
		mustOK(t, os.WriteFile(scfg, []byte("s"), 0o644))
		sraw := []byte("file:" + scfg + "\x00core.hooksPath\nsub/hooks\x00")
		sg := &gitConfig{
			root:        sroot,
			configFiles: []string{scfg},
			now:         func() time.Time { return snow },
			list:        func() ([]byte, error) { sreads++; return sraw, nil },
		}
		sc, err := sg.current()
		mustOK(t, err)
		if sreads != 1 || !hasComputedPath(sc, []string{"sub", "hooks"}) {
			t.Fatalf("initial reads=%d computed=%v", sreads, sc)
		}

		// Unrelated file creation in sroot does not reload.
		mustOK(t, os.WriteFile(filepath.Join(sroot, "unrelated.txt"), []byte("u"), 0o644))
		snow = snow.Add(gitCheckEvery)
		if _, err := sg.current(); err != nil {
			t.Fatal(err)
		}
		if sreads != 1 {
			t.Fatalf("reads after unrelated file = %d, want 1", sreads)
		}

		// Replacing absent sub with a symlink to real triggers reload and resolves real/hooks.
		mustOK(t, os.Symlink(realDir, subLink))
		snow = snow.Add(gitCheckEvery)
		sc, err = sg.current()
		mustOK(t, err)
		if sreads != 2 {
			t.Fatalf("reads after symlink creation = %d, want 2", sreads)
		}
		if !hasComputedPath(sc, []string{"real", "hooks"}) {
			t.Fatalf("computed after symlink = %v, want real/hooks", sc)
		}
	})

	t.Run("symlinked-root", func(t *testing.T) {
		base := t.TempDir()
		realRoot := filepath.Join(base, "private-var")
		mustOK(t, os.Mkdir(realRoot, 0o755))
		sroot := filepath.Join(base, "var-link")
		if err := os.Symlink(realRoot, sroot); err != nil {
			t.Skipf("symlinks unavailable: %v", err)
		}
		realDir := filepath.Join(sroot, "real")
		mustOK(t, os.Mkdir(realDir, 0o755))
		subLink := filepath.Join(sroot, "sub")
		mustOK(t, os.Symlink(realDir, subLink))

		scfg := filepath.Join(t.TempDir(), "gitconfig")
		mustOK(t, os.WriteFile(scfg, []byte("s"), 0o644))
		sraw := []byte("file:" + scfg + "\x00core.hooksPath\nsub/hooks\x00")
		sg := &gitConfig{
			root:        sroot,
			configFiles: []string{scfg},
			now:         func() time.Time { return time.Unix(4000, 0) },
			list:        func() ([]byte, error) { return sraw, nil },
		}
		sc, err := sg.current()
		mustOK(t, err)
		if !hasComputedPath(sc, []string{"sub", "hooks"}) || !hasComputedPath(sc, []string{"real", "hooks"}) {
			t.Fatalf("computed under symlinked root = %v, want sub/hooks and real/hooks", sc)
		}
	})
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
