//go:build windows

package mountfs

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestMountChangeStream on Windows: ReadDirectoryChangesW on the root, with its subtree (§6.7.9).
// Each kind of change arrives with its entry and its mark; hidden, excluded and local paths never;
// a burst of nested creates arrives whole; a generation inside W is sent unsettled and again,
// settled by its ChangeTime, after W (§6.3.3); a real overflow of the system's buffer sends TRUST
// off for the tree, then the differences and TRUST on; the log is resent after a reattach.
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

	// Settling by ChangeTime: a write is sent unsettled, then settled once W has passed.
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

	// The read-only attribute is the mode's write bits (§5.2).
	d.events = nil
	mustOK(t, os.Chmod(filepath.Join(root, "a/b/c/f"), 0444))
	d.pingUntil(func() bool { return changes(d.events)["a/b/c/f"].Attrs.Mode&0o777 == 0o444 })
	mustOK(t, os.Chmod(filepath.Join(root, "a/b/c/f"), 0644))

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

	// A real overflow: the reader is held between two reads while a burst fills the system's
	// buffer, whose next read then returns nothing. The whole tree goes untrusted, is walked again,
	// and is trusted once the differences are sent.
	hold := d.s.w.pause()
	put(t, root, "trigger", "x")
	select {
	case <-hold.parked:
	case <-time.After(5 * time.Second):
		t.Fatal("the watcher's read never completed")
	}
	mkdir(t, root, "burst")
	for i := 0; i < 4000; i++ {
		put(t, root, fmt.Sprintf("burst/file-with-a-long-name-%04d", i), "x")
	}
	d.events = nil
	close(hold.release)
	off := false
	for {
		m := d.until(MsgTypeTrust)
		b := m.Body.(*TrustBody)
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
	got := changes(d.events)
	for _, name := range []string{"trigger", "burst", "burst/file-with-a-long-name-0000", "burst/file-with-a-long-name-3999"} {
		if got[name].Kind != EntryServed {
			t.Fatalf("the rescan missed %s", name)
		}
	}
	// The stream goes on after the overflow.
	d.events = nil
	put(t, root, "after-overflow", "x")
	d.pingUntil(func() bool { return changes(d.events)["after-overflow"].Kind == EntryServed })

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
}
