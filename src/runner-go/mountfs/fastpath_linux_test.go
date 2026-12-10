//go:build linux

package mountfs

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A3 of the fuse-optimization plan: once the daemon has named FeatureMkdirGeneration, a MKDIR or
// SYMLINK reply carries the new object's generation, so the daemon needs no LOOKUP. Before that (an
// older daemon, whose decoder refuses trailing bytes) it carries attributes only.
func TestMountMakeReplyGeneration(t *testing.T) {
	d := daemon(t, Config{})
	root := d.s.root.final
	ino := func(name string) uint64 {
		t.Helper()
		st, err := os.Lstat(filepath.Join(root, name))
		mustOK(t, err)
		return st.Sys().(*syscall.Stat_t).Ino
	}
	if r := d.ask(OpMkdir, RequestBody{Name: "old-dir", Mode: 0755}, OK); r.Gen != nil {
		t.Fatalf("MKDIR to a daemon that announced nothing carries a generation: %+v", r.Gen)
	}
	if r := d.ask(OpSymlink, RequestBody{Name: "old-link", Target: "old-dir"}, OK); r.Gen != nil {
		t.Fatalf("SYMLINK to a daemon that announced nothing carries a generation: %+v", r.Gen)
	}
	d.s.PeerFeatures([]string{"something-else", FeatureMkdirGeneration})
	mk := d.ask(OpMkdir, RequestBody{Name: "dir", Mode: 0755}, OK)
	if mk.Gen == nil || mk.Gen.ID.Ino != ino("dir") || mk.Attrs == nil || mk.Attrs.Mode&0o170000 != 0o040000 {
		t.Fatalf("MKDIR reply %+v / %+v, want the new directory's generation", mk.Attrs, mk.Gen)
	}
	r := d.ask(OpSymlink, RequestBody{Name: "link", Target: "dir"}, OK)
	if r.Gen == nil || r.Gen.ID.Ino != ino("link") || r.Gen.Size != 3 {
		t.Fatalf("SYMLINK reply %+v, want the new link's generation", r.Gen)
	}
	// What LOOKUP would have said is what the reply said.
	l := d.ask(OpLookup, RequestBody{Name: "dir"}, OK)
	if l.Entry == nil || l.Entry.Gen.ID != mk.Gen.ID {
		t.Fatalf("LOOKUP %+v disagrees", l.Entry)
	}
}

// A4e: a request waiting for the view gets in between two paths of the change loop's exclusive
// hold, and only after what the loop looked at so far is queued.
func TestMountChangeLoopLetsWaitingRequestsIn(t *testing.T) {
	d := daemon(t, Config{})
	s := d.s
	s.viewMu.Lock()
	b := &batch{s: s}
	b.add(ChangeItem{Path: Path{"looked-at"}, Kind: changeGone})
	got := make(chan bool, 1)
	go func() {
		s.viewRLock()
		got <- len(b.items) == 0 // the batch was queued before the request was let in
		s.viewMu.RUnlock()
	}()
	deadline := time.Now().Add(5 * time.Second)
	var flushed bool
wait:
	for {
		s.yieldView(b)
		select {
		case flushed = <-got:
			break wait
		default:
		}
		if time.Now().After(deadline) {
			s.viewMu.Unlock()
			t.Fatal("the waiting request was never let in")
		}
		time.Sleep(time.Millisecond)
	}
	s.viewMu.Unlock()
	if !flushed {
		t.Fatal("the request got the view before the loop's CHANGE was queued")
	}
	if c := d.until(MsgTypeChange).Body.(*ChangeBody); len(c.Changes) != 1 || c.Changes[0].Path[0] != "looked-at" {
		t.Fatalf("CHANGE %+v", c.Changes)
	}
	// With nobody waiting, a yield is nothing: the hold goes on.
	s.viewMu.Lock()
	b.add(ChangeItem{Path: Path{"still-held"}, Kind: changeGone})
	s.yieldView(b)
	if len(b.items) != 1 {
		t.Fatal("a yield with no request waiting flushed the batch")
	}
	b.flush()
	s.viewMu.Unlock()
}

// A4d: READ's buffers are reused; a short read after a long one returns its own bytes only.
func TestMountReadBuffersReused(t *testing.T) {
	d := daemon(t, Config{})
	root := d.s.root.final
	big := strings.Repeat("a", MaxReadSize)
	put(t, root, "big", big)
	put(t, root, "small", "hello")
	for i := 0; i < 3; i++ {
		if r := d.ask(OpRead, RequestBody{Path: Path{"big"}, Size: MaxReadSize}, OK); string(r.Data) != big {
			t.Fatalf("big read %d: %d bytes", i, len(r.Data))
		}
		if r := d.ask(OpRead, RequestBody{Path: Path{"small"}, Size: MaxReadSize}, OK); string(r.Data) != "hello" {
			t.Fatalf("small read %d: %q", i, r.Data[:min(len(r.Data), 16)])
		}
		if r := d.ask(OpRead, RequestBody{Path: Path{"big"}, Offset: MaxReadSize - 2, Size: 8}, OK); string(r.Data) != "aa" {
			t.Fatalf("tail read %d: %q", i, r.Data)
		}
	}
}
