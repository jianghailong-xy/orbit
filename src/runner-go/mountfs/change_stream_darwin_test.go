//go:build darwin

package mountfs

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestMountChangeStream on macOS: one FSEvents stream on the root (§6.7.9). Each kind of change
// arrives with its entry and its mark; hidden, excluded and local paths never; a burst of nested
// creates arrives whole; a generation inside W is sent unsettled and again, settled, after W, by
// APFS's nanosecond change time (§6.3.3); a directory that becomes a repository leaves the view
// and comes back; FSEvents' "must scan subdirectories" sends TRUST off for the tree, then the
// differences and TRUST on; the log is resent after a reattach, and past the log the tree is
// walked. The sweep's cases are TestMountSweep's (change_stream_unix_test.go).
func TestMountChangeStream(t *testing.T) {
	root := t.TempDir()
	d := daemon(t, Config{Root: root, Excludes: []string{"excluded"}, Locals: []string{"local"}})
	d.ask(OpTree, RequestBody{}, OK)
	put(t, root, "a/b/c/f", "one")
	put(t, root, "excluded/file", "x")
	put(t, root, "local/file", "x")
	put(t, root, ".git/config", "x")
	d.pingUntil(func() bool { return changes(d.events)["a/b/c/f"].Kind == EntryServed })
	current := changes(d.events)
	for _, name := range []string{"a", "a/b", "a/b/c", "a/b/c/f"} {
		if current[name].Kind != EntryServed {
			t.Fatalf("missing nested create %s", name)
		}
	}
	for name := range current {
		if strings.HasPrefix(name, ".git") || strings.HasPrefix(name, "excluded") || strings.HasPrefix(name, "local") {
			t.Fatalf("hidden change %q", name)
		}
	}
	if it := current["a/b/c/f"]; !it.MayChanged {
		t.Fatalf("first contents mark %+v", it)
	}

	// Settling on APFS: a write is sent unsettled, then settled once W has passed.
	d.events = nil
	written := time.Now()
	put(t, root, "a/b/c/f", "two")
	put(t, root, "a/b/c/f", "new")
	d.pingUntil(func() bool { return changes(d.events)["a/b/c/f"].MayChanged })
	if it := changes(d.events)["a/b/c/f"]; it.Gen.Settled && time.Since(written) < settleW {
		t.Fatalf("a generation inside W was sent settled: %+v", it)
	}
	if b := d.ask(OpRead, RequestBody{Path: Path{"a", "b", "c", "f"}, Size: 32}, OK); string(b.Data) != "new" {
		t.Fatal("old bytes remained")
	}
	d.pingUntil(func() bool { return changes(d.events)["a/b/c/f"].Gen.Settled })
	st, err := os.Stat(filepath.Join(root, "a/b/c/f"))
	mustOK(t, err)
	if it := changes(d.events)["a/b/c/f"]; it.Gen.Size != 3 || it.Gen.Mtime != st.ModTime().UnixNano() {
		t.Fatalf("settled generation %+v", it.Gen)
	}

	// An attribute change arrives with the new attributes. FSEvents may still carry "created" for
	// a file made a moment before, so the contents mark is not asserted here (watch_darwin.go).
	d.events = nil
	mustOK(t, os.Chmod(filepath.Join(root, "a/b/c/f"), 0600))
	d.pingUntil(func() bool { return changes(d.events)["a/b/c/f"].Attrs.Mode&0o777 == 0o600 })

	d.events = nil
	mustOK(t, os.Rename(filepath.Join(root, "a/b/c/f"), filepath.Join(root, "a/b/c/g")))
	d.pingUntil(func() bool {
		c := changes(d.events)
		return c["a/b/c/f"].Kind == changeGone && c["a/b/c/g"].Kind == EntryServed
	})
	if !changes(d.events)["a/b/c/g"].MayChanged {
		t.Fatal("rename target without its mark")
	}
	d.events = nil
	mustOK(t, os.Remove(filepath.Join(root, "a/b/c/g")))
	d.pingUntil(func() bool { return changes(d.events)["a/b/c/g"].Kind == changeGone })

	// A directory that becomes a repository leaves the view, and comes back when it stops being one.
	mkdir(t, root, "repo/objects")
	put(t, root, "repo/HEAD", "head")
	d.pingUntil(func() bool { return changes(d.events)["repo/HEAD"].Kind == EntryServed })
	d.events = nil
	mkdir(t, root, "repo/refs")
	d.pingUntil(func() bool { return changes(d.events)["repo"].Kind == changeGone })
	mustOK(t, os.Remove(filepath.Join(root, "repo/refs")))
	d.events = nil
	d.pingUntil(func() bool { return changes(d.events)["repo/HEAD"].Kind == EntryServed })

	// FSEvents says it dropped events: the whole tree goes untrusted, is walked again, and is
	// trusted once the differences are sent. The flags go through the watcher as FSEvents gives
	// them.
	d.events = nil
	d.s.w.deliver(d.s.root.final, fseMustScanSubDirs|fseUserDropped)
	off := false
	for {
		b := d.until(MsgTypeTrust).Body.(*TrustBody)
		if len(b.Path) != 0 {
			continue
		}
		if !off {
			if b.On {
				t.Fatal("rescan trusted before walking")
			}
			off = true
			continue
		}
		if !b.On {
			t.Fatal("a second TRUST off for the tree")
		}
		break
	}
	// The stream goes on after the rescan.
	d.events = nil
	put(t, root, "after-rescan", "x")
	d.pingUntil(func() bool { return changes(d.events)["after-rescan"].Kind == EntryServed })

	// The log is resent after a reattach.
	seq := d.seq
	d.events = nil
	put(t, root, "last", "replayed")
	d.pingUntil(func() bool { return changes(d.events)["last"].Kind == EntryServed })
	lastSeq := d.seq
	d.cut()
	d.events = nil
	mustOK(t, d.attach(seq, true))
	if d.seq != lastSeq || changes(d.events)["last"].Kind != EntryServed {
		t.Fatal("change log did not resume")
	}
	// Past the log, the tree is walked again.
	d.cut()
	d.s.mu.Lock()
	d.s.log = nil
	d.s.logBytes = 0
	d.s.logItems = 0
	d.s.mu.Unlock()
	d.events = nil
	mustOK(t, d.attach(0, true))
	d.pingUntil(func() bool {
		for _, m := range d.events {
			if b, ok := m.Body.(*TrustBody); ok && b.On && len(b.Path) == 0 {
				return true
			}
		}
		return false
	})
	if changes(d.events)["last"].Kind != EntryServed || changes(d.events)["repo/HEAD"].Kind != EntryServed {
		t.Fatal("past the log, the tree was not walked")
	}
}

// TestMountMacWatcherPaths: FSEvents names a path by the root's final path (/private/var/…), and
// may name it by the path through /var; an event outside the worktree is dropped, one on the root
// itself is the root's own, one in a directory the server does not watch is dropped, and each of
// the flags that say FSEvents lost events makes the tree untrusted.
func TestMountMacWatcherPaths(t *testing.T) {
	w, err := newWatcher()
	mustOK(t, err)
	w.prefixes = []string{"/private/var/r/", "/var/r/"}
	w.keys[""], w.paths[1] = 1, ""
	w.deliver("/private/var/r/x", fseItemCreated|0x10000) // ItemIsFile
	w.deliver("/var/r/y", fseItemModified|0x10000)        // ItemIsFile
	w.deliver("/private/var/r", 0x400)                    // ItemInodeMetaMod on the root itself
	w.deliver("/private/var/r-sibling/z", fseItemCreated)
	w.deliver("/private/var/r/unwatched/z", fseItemCreated)
	w.deliver("/private/var/r/gone", fseItemRemoved)
	got := w.drain()
	want := map[string]int{"x": evContents | evEntries, "y": evContents, "": 0, "gone": evEntries}
	if len(got) != len(want) {
		t.Fatalf("events %+v", got)
	}
	for _, e := range got {
		if flags, ok := want[e.name]; !ok || e.flags != flags || e.wd != 1 {
			t.Fatalf("event %+v", e)
		}
	}
	for _, lost := range []uint32{fseMustScanSubDirs, fseUserDropped, fseKernelDropped, fseRootChanged} {
		w.deliver("/private/var/r/x", lost)
		if got := w.drain(); len(got) != 1 || got[0].flags != evOverflow {
			t.Fatalf("flag %#x: %+v", lost, got)
		}
	}
	w.close()
}
