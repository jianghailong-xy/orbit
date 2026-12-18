//go:build linux

package mountfs

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A settlement for the same generation can follow the contents mark
// before PONG. Check the mark itself, but never accept an older write.
func (d *fakeDaemon) contentMark(path string) ChangeItem {
	latest := changes(d.events)[path]
	for _, m := range d.events {
		b, ok := m.Body.(*ChangeBody)
		if !ok {
			continue
		}
		for _, c := range b.Changes {
			if c.MayChanged && keyOf(c.Path) == path && sameGen(c.Gen, latest.Gen) {
				return c
			}
		}
	}
	return latest
}

func TestMountChangeStream(t *testing.T) {
	root := t.TempDir()
	d := daemon(t, Config{Root: root, Excludes: []string{"excluded"}, Locals: []string{"local"}})
	d.ask(OpTree, RequestBody{}, OK)
	put(t, root, "a/b/c/f", "one")
	put(t, root, "excluded/file", "x")
	put(t, root, "local/file", "x")
	put(t, root, ".git/config", "x")
	d.ping()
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
	if it := d.contentMark("a/b/c/f"); !it.MayChanged || it.Gen.Settled {
		t.Fatalf("first contents mark %+v", it)
	}
	d.events = nil
	put(t, root, "a/b/c/f", "two")
	put(t, root, "a/b/c/f", "new")
	d.ping()
	if !d.contentMark("a/b/c/f").MayChanged {
		t.Fatal("missing second contents change")
	}
	if b := d.ask(OpRead, RequestBody{Path: Path{"a", "b", "c", "f"}, Size: 32}, OK); string(b.Data) != "new" {
		t.Fatal("old bytes remained")
	}
	deadline := time.Now().Add(3 * time.Second)
	for !changes(d.events)["a/b/c/f"].Gen.Settled {
		if time.Now().After(deadline) {
			t.Fatal("generation never settled")
		}
		d.ping()
	}
	d.events = nil
	mustOK(t, os.Chmod(filepath.Join(root, "a/b/c/f"), 0600))
	d.ping()
	if it := changes(d.events)["a/b/c/f"]; it.MayChanged || it.Attrs.Mode&0777 != 0600 {
		t.Fatal("attribute mark", it)
	}
	d.events = nil
	mustOK(t, os.Rename(filepath.Join(root, "a/b/c/f"), filepath.Join(root, "a/b/c/g")))
	d.ping()
	c := changes(d.events)
	if c["a/b/c/f"].Kind != changeGone || !d.contentMark("a/b/c/g").MayChanged {
		t.Fatal("rename not delivered", c)
	}
	d.events = nil
	mustOK(t, os.Remove(filepath.Join(root, "a/b/c/g")))
	d.ping()
	if changes(d.events)["a/b/c/g"].Kind != changeGone {
		t.Fatal("delete missing")
	}
	mkdir(t, root, "repo/objects")
	put(t, root, "repo/HEAD", "head")
	d.ping()
	d.events = nil
	mkdir(t, root, "repo/refs")
	d.ping()
	if changes(d.events)["repo"].Kind != changeGone {
		t.Fatal("new bare repo still visible")
	}
	mustOK(t, os.Remove(filepath.Join(root, "repo/refs")))
	d.events = nil
	d.ping()
	if changes(d.events)["repo/HEAD"].Kind != EntryServed {
		t.Fatal("former bare repo did not return")
	}
	d.events = nil
	d.s.applyEvents([]fsEvent{{flags: evOverflow}})
	d.s.kick()
	for {
		m := d.until(MsgTypeTrust)
		if b := m.Body.(*TrustBody); len(b.Path) == 0 {
			if b.On {
				t.Fatal("rescan trusted before walking")
			}
			break
		}
	}
	if b := d.until(MsgTypeTrust).Body.(*TrustBody); !b.On || len(b.Path) != 0 {
		t.Fatal("rescan did not restore trust")
	}
	seq := d.seq
	d.events = nil
	put(t, root, "last", "replayed")
	d.ping()
	lastSeq := d.seq
	d.cut()
	d.events = nil
	mustOK(t, d.attach(seq, true))
	if d.seq != lastSeq || changes(d.events)["last"].Kind != EntryServed {
		t.Fatal("change log did not resume")
	}
	// Deterministically prune the log, as if its byte cap had been reached.
	d.cut()
	d.s.mu.Lock()
	d.s.log = nil
	d.s.logBytes = 0
	d.s.logItems = 0
	d.s.mu.Unlock()
	d.events = nil
	mustOK(t, d.attach(0, true))
	until := time.Now().Add(3 * time.Second)
	for {
		d.ping()
		restored := false
		for _, m := range d.events {
			if b, ok := m.Body.(*TrustBody); ok && b.On && len(b.Path) == 0 {
				restored = true
			}
		}
		if restored {
			break
		}
		if time.Now().After(until) {
			t.Fatal("past log, trust never restored")
		}
	}
	if changes(d.events)["last"].Kind != EntryServed || changes(d.events)["repo/HEAD"].Kind != EntryServed {
		t.Fatal("past log, tree was not walked")
	}
}
