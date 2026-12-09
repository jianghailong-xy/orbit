//go:build linux

package mountfs

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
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
