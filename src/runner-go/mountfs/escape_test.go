//go:build linux || windows || darwin

package mountfs

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

// TestMountEscapeTable is §3.5's table as one spec (§6.7.3), on every runner OS that serves a
// mount: each row by its number, with the setup it needs and the answer of the OS it runs on. The
// rows and their setup are per OS (escape_unix_test.go with escape_linux_test.go and
// escape_darwin_test.go, and escape_windows_test.go); this file holds
// what every OS asserts the same way, through every path that can show an object: TREE, LOOKUP,
// GETATTR, READ, LISTDIR, BULKREAD, a CHANGE, a rescan and the sweep.

func mkdir(t *testing.T, root, path string) {
	t.Helper()
	mustOK(t, os.MkdirAll(filepath.Join(root, path), 0755))
}
func symlink(t *testing.T, root, path, target string) {
	t.Helper()
	mustOK(t, os.Symlink(target, filepath.Join(root, path)))
}
func gitIn(t *testing.T, root string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git: %s: %v", out, err)
	}
}

type visibilityCase struct{ row, name, kind string }

func treeEntries(entries []PathEntry) map[string]PathEntry {
	out := map[string]PathEntry{}
	for _, e := range entries {
		out[keyOf(e.Path)] = e
	}
	return out
}
func changes(events []*Message) map[string]ChangeItem {
	out := map[string]ChangeItem{}
	for _, m := range events {
		if b, ok := m.Body.(*ChangeBody); ok {
			for _, v := range b.Changes {
				out[keyOf(v.Path)] = v
			}
		}
	}
	return out
}
func wantShown(c visibilityCase) bool {
	return c.kind == "file" || c.kind == "link" || c.kind == "outsideLink" || c.kind == "refused"
}
func checkEntry(t *testing.T, c visibilityCase, seen bool, kind int, errno uint32) {
	t.Helper()
	if seen != wantShown(c) {
		t.Fatalf("%s %s seen %v", c.row, c.name, seen)
	}
	if !seen {
		return
	}
	if c.kind == "refused" {
		if kind != EntryRefused || errno != uint32(EACCES) {
			t.Fatalf("refused entry: kind %d errno %d", kind, errno)
		}
	} else if kind != EntryServed {
		t.Fatalf("entry kind %d", kind)
	}
}
func TestMountEscapeTable(t *testing.T) {
	root := t.TempDir()
	visibleFixture(t, root)
	d := daemon(t, Config{Root: root, Excludes: []string{"omit"}, Locals: []string{"cache", "added/cache"}})
	tree := treeEntries(d.ask(OpTree, RequestBody{}, OK).Tree)
	// Install a whole subtree after TREE so the watcher has to discover children it did not watch.
	staged := t.TempDir()
	visibleFixture(t, staged)
	mustOK(t, os.Rename(staged, filepath.Join(root, "added")))
	d.pingUntil(func() bool { return changes(d.events)["added/é"].Kind == EntryServed })
	live := changes(d.events)
	for _, c := range visibilityCases {
		t.Run(c.row+"/"+c.name, func(t *testing.T) {
			pe, ok := tree[c.name]
			checkEntry(t, c, ok, pe.Kind, pe.Errno)
			ce, ok := live["added/"+c.name]
			checkEntry(t, c, ok, ce.Kind, ce.Errno)
			p := splitKey(c.name)
			par, name := p[:len(p)-1], p[len(p)-1]
			errno := ENOENT
			if c.kind == "throughLink" {
				errno = ELOOP
			}
			if !wantShown(c) {
				d.ask(OpLookup, RequestBody{Parent: par, Name: name}, errno)
				d.ask(OpGetattr, RequestBody{Path: p}, errno)
				d.ask(OpRead, RequestBody{Path: p, Size: 32}, errno)
				if c.kind == "below" || c.kind == "throughLink" {
					// The parent is now the object asked for, not a component on the way.
					if c.kind == "throughLink" {
						errno = linkAsObject
					}
					d.ask(OpBulkread, RequestBody{Path: par, Names: []BulkName{{Name: name}}}, errno)
					d.ask(OpListdir, RequestBody{Path: par}, errno)
					return
				}
			}
			entries := d.ask(OpListdir, RequestBody{Path: par}, OK).Entries
			i := slices.IndexFunc(entries, func(e Entry) bool { return e.Name == name })
			var ent Entry
			if i >= 0 {
				ent = entries[i]
			}
			checkEntry(t, c, i >= 0, ent.Kind, ent.Errno)
			var gen Generation
			if wantShown(c) {
				e := d.ask(OpLookup, RequestBody{Parent: par, Name: name}, OK).Entry
				checkEntry(t, c, true, e.Kind, e.Errno)
				gen = e.Gen
				switch c.kind {
				case "refused":
					d.ask(OpGetattr, RequestBody{Path: p}, EACCES)
					d.ask(OpRead, RequestBody{Path: p, Size: 32}, EACCES)
				case "link", "outsideLink":
					d.ask(OpGetattr, RequestBody{Path: p}, OK)
					d.ask(OpRead, RequestBody{Path: p, Size: 32}, ELOOP)
					if d.ask(OpReadlink, RequestBody{Path: p}, OK).Target != pe.Target {
						t.Fatal("readlink changed target")
					}
				default:
					d.ask(OpGetattr, RequestBody{Path: p}, OK)
					if string(d.ask(OpRead, RequestBody{Path: p, Size: 32}, OK).Data) != "fixture" {
						t.Fatal("read lost fixture")
					}
				}
			}
			bulk := d.ask(OpBulkread, RequestBody{Path: par, Names: []BulkName{{name, gen}}}, OK).Bulk
			if len(bulk) != 1 || (bulk[0].Outcome == BulkServed) != (c.kind == "file") || (len(bulk[0].Data) > 0) != (c.kind == "file") {
				t.Errorf("bulk: %+v", bulk)
			}
		})
	}
	for _, rescan := range []bool{true, false} {
		after := replayVisibleTree(t, d, rescan)
		for _, c := range visibilityCases {
			ce, ok := after[c.name]
			checkEntry(t, c, ok, ce.Kind, ce.Errno)
		}
	}
	testMutations(t, d)
}

// Retain the real directory handles, watches and metadata. Invalidate only
// the remembered digests so every entry goes through the selected walk.
func replayVisibleTree(t *testing.T, d *fakeDaemon, rescan bool) map[string]ChangeItem {
	t.Helper()
	d.s.viewMu.Lock()
	d.s.mu.Lock()
	for _, st := range d.s.dirs {
		for k := range st.children {
			st.children[k] = 0
		}
	}
	d.s.mu.Unlock()
	d.s.viewMu.Unlock()
	d.events = nil
	d.s.startScan(rescan)
	d.s.kick()
	deadline := time.Now().Add(4 * time.Second)
	for {
		d.ping()
		d.s.mu.Lock()
		done := d.s.scan == nil
		d.s.mu.Unlock()
		if done {
			d.ping()
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("scan did not finish")
		}
	}
	return changes(d.events)
}
