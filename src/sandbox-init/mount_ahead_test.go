package main

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

// A READ that misses is answered on the chunk that brings its file, before the rest of the
// BULKREAD; a read of a file still on its way in that BULKREAD waits for it and asks nothing; a
// file that came back changed is asked for again.
func TestMountBulkreadAnswersOnTheWaitedFile(t *testing.T) {
	a := fixture("a", 2, unix.S_IFREG|0644, 3)
	b := fixture("b", 3, unix.S_IFREG|0644, 3)
	c := fixture("c", 4, unix.S_IFREG|0644, 3)
	r := newRig(t, testOpen(), a, b, c)
	var inos, handles []uint64
	for _, name := range []string{"a", "b", "c"} {
		ino := r.lookup(t, 1, name)
		inos, handles = append(inos, ino), append(handles, r.openFile(t, ino, 0))
	}

	kid := r.issue(t, fRead, inos[0], rwBody(handles[0], 0, 3, nil))
	q := r.req(t, opBulkread)
	if names := q.Body.(*requestBody).Names; len(names) != 3 || names[0].Name != "a" {
		t.Fatalf("wrong waited BULKREAD %+v", names)
	}
	r.send(t, &mountMessage{Type: msgTypeReply, Op: q.Op, ID: q.ID, Flags: flagMore,
		Body: &replyBody{Bulk: []bulkResult{{Name: "a", Gen: a.Gen, Data: []byte("aaa")}}}})
	if got := r.answer(t, kid, 0); string(got) != "aaa" {
		t.Fatalf("the waited file was not answered on its own chunk: %q", got)
	}

	kid = r.issue(t, fRead, inos[1], rwBody(handles[1], 0, 3, nil))
	r.held(t)
	r.quiet(t)
	r.reply(t, q, &replyBody{Bulk: []bulkResult{{Name: "b", Gen: b.Gen, Data: []byte("bbb")}, {Name: "c", Gen: c.Gen, Outcome: bulkChanged}}})
	if got := r.answer(t, kid, 0); string(got) != "bbb" {
		t.Fatalf("a file on its way was not answered from its BULKREAD: %q", got)
	}

	kid = r.issue(t, fRead, inos[2], rwBody(handles[2], 0, 3, nil))
	q = r.req(t, opBulkread)
	if names := q.Body.(*requestBody).Names; len(names) != 1 || names[0].Name != "c" {
		t.Fatalf("a file that came back changed was not asked again: %+v", names)
	}
	r.reply(t, q, &replyBody{Bulk: []bulkResult{{Name: "c", Gen: c.Gen, Data: []byte("ccc")}}})
	if got := r.answer(t, kid, 0); string(got) != "ccc" {
		t.Fatalf("wrong bytes %q", got)
	}
	r.d.mu.Lock()
	early, joins := r.d.stats.bulkEarly, r.d.stats.bulkJoins
	r.d.mu.Unlock()
	if early != 1 || joins != 1 {
		t.Fatalf("%d early answers and %d joins, want 1 and 1", early, joins)
	}
}

// aheadTree is d0 to d7, each with a small file f; d3 also has six files of 256 KiB, and d4 one
// too large for a BULKREAD.
func aheadTree() []pathEntry {
	var files []pathEntry
	ino := uint64(2)
	add := func(p string, mode uint32, size uint64) {
		files = append(files, fixture(p, ino, mode, size))
		ino++
	}
	for i := range 8 {
		dir := fmt.Sprintf("d%d", i)
		add(dir, unix.S_IFDIR|0755, 0)
		add(dir+"/f", unix.S_IFREG|0644, 3)
	}
	for i := range 6 {
		add(fmt.Sprintf("d3/g%d", i), unix.S_IFREG|0644, smallFile)
	}
	add("d4/big", unix.S_IFREG|0644, smallFile+1)
	return files
}

type aheadRig struct {
	*mountRig
	t *testing.T
}

// read issues a READ of dir/f.
func (r aheadRig) read(dir string) uint64 {
	d := r.lookup(r.t, 1, dir)
	f := r.lookup(r.t, d, "f")
	return r.issue(r.t, fRead, f, rwBody(r.openFile(r.t, f, 0), 0, 3, nil))
}

// serve answers a BULKREAD with every file it names, at the size its generation gives.
func (r aheadRig) serve(q *mountMessage) {
	var out []bulkResult
	for _, n := range q.Body.(*requestBody).Names {
		out = append(out, bulkResult{Name: n.Name, Gen: n.Gen, Data: filled('x', int(n.Gen.Size))})
	}
	r.reply(r.t, q, &replyBody{Bulk: out})
}

func (r aheadRig) bulkread(dir string, prefetch bool, names ...string) *mountMessage {
	r.t.Helper()
	q := r.req(r.t, opBulkread)
	b := q.Body.(*requestBody)
	var got []string
	for _, n := range b.Names {
		got = append(got, n.Name)
	}
	if p := strings.Join(b.Path, "/"); p != dir || (q.Flags&flagPrefetch != 0) != prefetch || !slices.Equal(got, names) {
		r.t.Fatalf("BULKREAD of %s %v (flags %d), want %s %v (PREFETCH %v)", p, got, q.Flags, dir, names, prefetch)
	}
	return q
}

func (r aheadRig) stat() (ahead uint64) {
	r.d.mu.Lock()
	defer r.d.mu.Unlock()
	return r.d.stats.bulkAhead
}

// A reader going through directories in walk order has the next directories' small files asked for
// ahead of it, with PREFETCH, in requests of about 1 MiB: never a file cached or already on its
// way, never a file too large for a BULKREAD, and only a few directories ahead.
func TestMountPrefetchesNextDirectories(t *testing.T) {
	r := aheadRig{newRig(t, testOpen(), aheadTree()...), t}
	r.d.mu.Lock()
	r.d.down.bps = 1e9 // a fast stream: room for every request
	r.d.mu.Unlock()

	// Two directories in order: nothing ahead yet. Any request ahead would come before the next
	// waited BULKREAD and fail its check.
	for _, dir := range []string{"d0", "d1"} {
		kid := r.read(dir)
		r.serve(r.bulkread(dir, false, "f"))
		r.answer(t, kid, 0)
	}
	// The third: the next four directories with small files come ahead, d3's in two requests.
	kid := r.read("d2")
	waited := r.bulkread("d2", false, "f")
	ahead := []*mountMessage{
		r.bulkread("d3", true, "f", "g0", "g1", "g2"),
		r.bulkread("d3", true, "g3", "g4", "g5"),
		r.bulkread("d4", true, "f"),
		r.bulkread("d5", true, "f"),
		r.bulkread("d6", true, "f"),
	}
	r.serve(waited)
	r.answer(t, kid, 0)
	for _, q := range ahead {
		r.serve(q)
	}
	if n := r.stat(); n != 5 {
		t.Fatalf("%d BULKREADs ahead, want 5", n)
	}
	// d3's file is answered from what came ahead; d7 comes into reach and is the only one asked for.
	if got := r.answer(t, r.read("d3"), 0); string(got) != "xxx" {
		t.Fatalf("a file asked for ahead was not cached: %q", got)
	}
	r.serve(r.bulkread("d7", true, "f"))
	if n := r.stat(); n != 6 {
		t.Fatalf("%d BULKREADs ahead, want 6", n)
	}
	// d4's file is on its way or cached; its read asks nothing, and nothing is left to ask ahead.
	r.answer(t, r.read("d4"), 0)
	r.quiet(t)
}

// A reader that goes through directories out of walk order gets no directories ahead.
func TestMountNoPrefetchOutOfOrder(t *testing.T) {
	r := aheadRig{newRig(t, testOpen(), aheadTree()...), t}
	for _, dir := range []string{"d6", "d4", "d1", "d5", "d0"} {
		kid := r.read(dir)
		r.serve(r.bulkread(dir, false, "f"))
		r.answer(t, kid, 0)
	}
	r.quiet(t)
	if n := r.stat(); n != 0 {
		t.Fatalf("%d BULKREADs ahead of a reader out of order", n)
	}
}
