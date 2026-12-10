package main

import (
	"slices"
	"testing"

	"golang.org/x/sys/unix"
)

// A3 of the fuse-optimization plan: a runner that sends the new object's generation in its MKDIR or
// SYMLINK reply costs one round trip; the daemon asks no LOOKUP. A reply with attributes only (an
// older runner) still gets the LOOKUP it always did.
func TestMountMakeOneRoundTrip(t *testing.T) {
	r, q := newTreeRig(t, testOpen())
	r.reply(t, q, &replyBody{Tree: []pathEntry{fixture("", 1, unix.S_IFDIR|0755, 0)}})
	said, _ := r.control(t, "mounted")["mounted"].(map[string]any)
	features, _ := said["features"].([]any)
	if !slices.Contains(features, any("mkdir-generation")) {
		t.Fatalf("ctl's mounted message %v does not announce mkdir-generation", said)
	}
	for _, tc := range []struct {
		name   string
		f      uint32
		op     uint16
		body   []byte
		pe     pathEntry
		target string
	}{
		{"mkdir", fMkdir, opMkdir, append(words32(0755, 0), 'g', 0), fixture("g", 7, unix.S_IFDIR|0755, 4096), ""},
		{"symlink", fSymlink, opSymlink, []byte("g\x00f\x00"), fixture("g", 7, unix.S_IFLNK|0777, 1), "f"},
	} {
		for _, withGen := range []bool{true, false} {
			name := tc.name + "/generation in the reply"
			if !withGen {
				name = tc.name + "/attributes only"
			}
			t.Run(name, func(t *testing.T) {
				r := newRig(t, testOpen(), fixture("f", 2, unix.S_IFREG|0644, 1))
				id := r.issue(t, tc.f, 1, tc.body)
				q := r.req(t, tc.op)
				pe := tc.pe
				pe.Target = tc.target
				reply := &replyBody{Attrs: &pe.Attrs}
				if withGen {
					reply.Gen = &pe.Gen
				}
				r.reply(t, q, reply)
				if !withGen {
					l := r.req(t, opLookup)
					if b := l.Body.(*requestBody); b.Name != "g" || len(b.Parent) != 0 {
						t.Fatalf("LOOKUP of %v/%q, want the new name", b.Parent, b.Name)
					}
					e := entryOf(pe)
					r.reply(t, l, &replyBody{Entry: &e})
				}
				out := r.answer(t, id, 0)
				r.quiet(t) // nothing more went to the runner
				r.d.mu.Lock()
				n := r.d.cache.find(mountPath{"g"})
				r.d.mu.Unlock()
				if n == nil || n.Gen != pe.Gen || n.Type != pe.Type || n.Target != tc.target {
					t.Fatalf("cached %+v, want the reply's entry", n)
				}
				if ino := native.Uint64(out); ino != n.ino {
					t.Fatalf("the kernel got node %d, the cache holds %d", ino, n.ino)
				}
			})
		}
	}
}
