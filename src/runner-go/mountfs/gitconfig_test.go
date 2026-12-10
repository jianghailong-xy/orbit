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
