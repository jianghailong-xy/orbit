package main

import (
	"bytes"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func dirNames(t *testing.T, b []byte) []string {
	t.Helper()
	var names []string
	for len(b) > 0 {
		if len(b) < 24 {
			t.Fatal("short dirent")
		}
		n := int(native.Uint32(b[16:]))
		names = append(names, string(b[24:24+n]))
		b = b[(24+n+7)&^7:]
	}
	return names
}

func TestMountCacheAndDirectoryRewind(t *testing.T) {
	a := fixture("a", 2, unix.S_IFREG|0644, 3)
	b := fixture("b", 3, unix.S_IFREG|0644, 3)
	link := fixture("link", 4, unix.S_IFLNK|0777, 1)
	link.Target = "a"
	bad := pathEntry{Path: mountPath{"placeholder"}, Kind: entryRefused, Type: objTypeFile, Errno: uint32(unix.EACCES)}
	r := newRig(t, testOpen(), a, b, link, bad)
	ino := r.lookup(t, 1, "a")
	other := r.lookup(t, 1, "b")
	ln := r.lookup(t, 1, "link")
	r.call(t, fLookup, 1, []byte("absent\x00"), unix.ENOENT)
	r.call(t, fLookup, 1, []byte("placeholder\x00"), unix.EACCES)
	if target := r.call(t, fReadlink, ln, nil, 0); string(target) != "a" {
		t.Fatal("wrong link")
	}
	r.call(t, fGetattr, ino, nil, 0)
	r.call(t, fAccess, ino, words32(unix.R_OK), 0)
	fh := r.openFile(t, ino, 0)
	bh := r.openFile(t, other, 0)
	dir := native.Uint64(r.call(t, fOpendir, 1, nil, 0))
	names := dirNames(t, r.call(t, fReaddir, 1, rwBody(dir, 0, 4096, nil), 0))
	if !slices.Contains(names, "placeholder") || len(names) != 6 {
		t.Fatalf("wrong listing %v", names)
	}
	r.call(t, fFlush, ino, words64(fh), 0)
	r.quiet(t)
	qid := r.issue(t, fRead, ino, rwBody(fh, 0, 3, nil))
	q := r.req(t, opBulkread)
	if q.Flags != 0 || len(q.Body.(*requestBody).Names) != 2 || q.Body.(*requestBody).Names[0].Name != "a" {
		t.Fatal("wrong waited BULKREAD")
	}
	r.reply(t, q, &replyBody{Bulk: []bulkResult{{Name: "a", Gen: a.Gen, Data: []byte("old")}, {Name: "b", Gen: b.Gen, Data: []byte("bee")}}})
	if string(r.answer(t, qid, 0)) != "old" || string(r.call(t, fRead, other, rwBody(bh, 0, 3, nil), 0)) != "bee" {
		t.Fatal("wrong BULKREAD bytes")
	}
	r.call(t, fRead, ino, rwBody(fh, 0, 3, nil), 0)
	r.quiet(t)
	for _, mark := range []bool{true, false} {
		if !mark {
			a.Gen.Ctime++
			a.Attrs.Ctime++
		}
		r.sendChange(t, changed(a, mark))
		kid := r.issue(t, fRead, ino, rwBody(fh, 0, 3, nil))
		q := r.req(t, opBulkread)
		r.reply(t, q, &replyBody{Bulk: []bulkResult{{Name: "a", Gen: a.Gen, Data: []byte("new")}}})
		if string(r.answer(t, kid, 0)) != "new" {
			t.Fatal("open file returned stale bytes")
		}
	}
	r.sendChange(t, changeItem{Kind: 3, Path: mountPath{"b"}}, changed(fixture("c", 5, unix.S_IFREG|0644, 0), true))
	names = dirNames(t, r.call(t, fReaddir, 1, rwBody(dir, 0, 4096, nil), 0))
	if slices.Contains(names, "b") || !slices.Contains(names, "c") {
		t.Fatalf("stale rewind %v", names)
	}
	if string(r.call(t, fRead, other, rwBody(bh, 0, 3, nil), 0)) != "bee" {
		t.Fatal("lost cached contents of an unlinked open file")
	}
	r.call(t, fReleasedir, 1, words64(dir), 0)
	r.call(t, fRelease, ino, words64(fh), 0)
	id := r.issue(t, fStatfs, 1, nil)
	st := r.req(t, opStatfs)
	r.reply(t, st, &replyBody{Statfs: &statfsBody{Blocks: 30, Bfree: 17, Namelen: 255}})
	out := r.answer(t, id, 0)
	if native.Uint64(out[8:]) != 17 || native.Uint32(out[40:]) != 4096 {
		t.Fatal("wrong statfs units")
	}
	r.call(t, fStatfs, 1, nil, 0)
	r.quiet(t)
}

func TestMountCacheSettlingAndAliases(t *testing.T) {
	a := fixture("a", 2, unix.S_IFREG|0644, 3)
	a.Attrs.Nlink = 2
	b := a
	b.Path = mountPath{"b"}
	r := newRig(t, testOpen(), a, b)
	ino := r.lookup(t, 1, "a")
	alias := r.lookup(t, 1, "b")
	fh := r.openFile(t, ino, 0)
	ah := r.openFile(t, alias, 0)
	read := func(n, h uint64, want string, results ...bulkResult) {
		t.Helper()
		kid := r.issue(t, fRead, n, rwBody(h, 0, 3, nil))
		if len(results) != 0 {
			r.reply(t, r.req(t, opBulkread), &replyBody{Bulk: results})
		}
		if got := string(r.answer(t, kid, 0)); got != want {
			t.Fatalf("read %q, want %q", got, want)
		}
	}
	read(ino, fh, "one", bulkResult{Name: "a", Gen: a.Gen, Data: []byte("one")}, bulkResult{Name: "b", Gen: a.Gen, Data: []byte("one")})
	read(alias, ah, "one")
	r.sendChange(t, changed(a, true))
	read(alias, ah, "two", bulkResult{Name: "b", Gen: a.Gen, Data: []byte("two")})
	a.Gen.Settled = false
	r.sendChange(t, changed(a, true))
	for _, s := range []string{"r01", "r02"} {
		read(ino, fh, s, bulkResult{Name: "a", Gen: a.Gen, Data: []byte(s)})
	}
	a.Gen.Settled = true
	r.sendChange(t, changed(a, false))
	read(ino, fh, "set", bulkResult{Name: "a", Gen: a.Gen, Data: []byte("set")})
	read(ino, fh, "set")
	// The sandbox's own write is kept (A7): read back without the runner, before and after the
	// settled CHANGE of the write's generation.
	id := r.issue(t, fWrite, ino, rwBody(fh, 0, 3, []byte("own")))
	q := r.req(t, opWrite)
	a.Gen.Settled = false
	r.reply(t, q, &replyBody{Count: 3, GenBefore: a.Gen, GenAfter: a.Gen})
	r.answer(t, id, 0)
	read(ino, fh, "own")
	r.sendChange(t, changed(a, true)) // the watcher's echo of the write
	read(ino, fh, "own")
	a.Gen.Settled = true
	r.sendChange(t, changed(a, false))
	read(ino, fh, "own")
	a.Gen.Mtime++ // a later change on the runner
	r.sendChange(t, changed(a, false))
	read(ino, fh, "now", bulkResult{Name: "a", Gen: a.Gen, Data: []byte("now")})
	read(ino, fh, "now")
}

func TestMountCacheByteBudgetsAndListdir(t *testing.T) {
	dir := fixture("dir", 2, unix.S_IFDIR|0755, 0)
	a := fixture("dir/a", 3, unix.S_IFREG|0644, 3)
	b := fixture("dir/b", 4, unix.S_IFREG|0644, 3)
	other := fixture("other", 5, unix.S_IFDIR|0755, 0)
	x := fixture("other/x", 6, unix.S_IFREG|0600, 3)
	r := newRig(t, testOpen(), dir, other, a, b, x)
	r.d.mu.Lock()
	c := r.d.cache
	c.dataBudget = 2 * (160 + 3)
	c.keep(c.find(a.Path), 0, []byte("aaa"), time.Now())
	c.keep(c.find(b.Path), 0, []byte("bbb"), time.Now())
	c.cached(c.find(a.Path), 0, 3)
	c.keep(c.find(x.Path), 0, []byte("xxx"), time.Now())
	evicted := len(c.find(b.Path).extents) == 0 && len(c.find(a.Path).extents) == 1 && c.dataBytes <= c.dataBudget
	c.treeBudget = c.treeBytes
	r.d.mu.Unlock()
	if !evicted {
		t.Fatal("contents eviction ignored LRU or its byte budget")
	}
	// Keep dir, and touch its listing last. Loading another child must discard other's older listing.
	di := r.lookup(t, 1, "dir")
	oi := r.lookup(t, 1, "other")
	r.lookup(t, di, "a")
	z := fixture("dir/z", 7, unix.S_IFREG|0600, 1)
	r.sendChange(t, changed(z, true))
	r.d.mu.Lock()
	lazy := c.find(x.Path) == nil && c.find(other.Path).partial && c.treeBytes <= c.treeBudget
	c.treeBudget += 4096
	r.d.mu.Unlock()
	if !lazy {
		t.Fatal("the least recently used directory was not evicted")
	}
	kid := r.issue(t, fLookup, oi, []byte("x\x00"))
	q := r.req(t, opListdir)
	r.reply(t, q, &replyBody{Entries: []mountProtoEntry{entryOf(x)}})
	r.answer(t, kid, 0)
	r.lookup(t, oi, "x")
	r.quiet(t)
}

func TestMountDirectoryLargerThanMetadataBudget(t *testing.T) {
	r := newRig(t, testOpen())
	r.d.mu.Lock()
	c := r.d.cache
	c.treeBudget = c.treeBytes + 14<<10
	c.root.partial = true
	r.d.mu.Unlock()
	var entries []mountProtoEntry
	for i := range 24 {
		pe := fixture(fmt.Sprintf("link-%02d", i), uint64(i+2), unix.S_IFLNK|0777, 2048)
		pe.Target = strings.Repeat("x", 2048)
		entries = append(entries, entryOf(pe))
	}
	id := r.issue(t, fOpendir, 1, nil)
	q := r.req(t, opListdir)
	r.send(t, &mountMessage{Type: msgTypeReply, Op: q.Op, ID: q.ID, Flags: flagMore, Body: &replyBody{Entries: entries[:2]}})
	lookup := r.issue(t, fLookup, 1, []byte("missing\x00"))
	r.held(t)
	r.quiet(t)
	r.reply(t, q, &replyBody{Entries: entries[2:]})
	fh := native.Uint64(r.answer(t, id, 0))
	r.reply(t, r.req(t, opLookup), &replyBody{Errno: uint32(unix.ENOENT)})
	r.answer(t, lookup, unix.ENOENT)

	id = r.issue(t, fReaddir, 1, rwBody(fh, 0, 4096, nil))
	r.reply(t, r.req(t, opListdir), &replyBody{Entries: entries})
	names := dirNames(t, r.answer(t, id, 0))
	if len(names) != len(entries)+2 || names[2] != entries[0].Name || names[len(names)-1] != entries[len(entries)-1].Name {
		t.Fatalf("incomplete directory after metadata eviction: %v", names)
	}
	r.d.mu.Lock()
	within := c.treeBytes <= c.treeBudget && c.root.partial
	r.d.mu.Unlock()
	if !within {
		t.Fatal("the snapshot exceeded the tree budget or treated evicted entries as absent")
	}
	r.call(t, fReleasedir, 1, words64(fh), 0)
}

func TestMountPrefetchBounds(t *testing.T) {
	for _, size := range []uint64{1024, smallFile} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			var files []pathEntry
			for i := range 1100 {
				files = append(files, fixture(fmt.Sprintf("%04d", i), uint64(2+i), unix.S_IFREG|0644, size))
			}
			r := newRig(t, testOpen(), files...)
			r.d.mu.Lock()
			r.d.down.bps = 1e9 // a fast stream: room for every group
			r.d.mu.Unlock()
			ino := r.lookup(t, 1, "0000")
			fh := r.openFile(t, ino, 0)
			kid := r.issue(t, fRead, ino, rwBody(fh, 0, 3, nil))
			ngroup := 4
			if size == smallFile {
				ngroup = 2
			}
			var groups []*mountMessage
			count := 0
			var reserved uint64
			for i := range ngroup {
				q := r.req(t, opBulkread)
				groups = append(groups, q)
				if (q.Flags&flagPrefetch != 0) != (i != 0) {
					t.Fatal("wrong PREFETCH mark")
				}
				names := q.Body.(*requestBody).Names
				if len(names) > 256 || uint64(len(names))*size > 4<<20 || names[0].Name != fmt.Sprintf("%04d", count) {
					t.Fatal("group exceeded its bounds or skipped the waited file")
				}
				count += len(names)
				reserved += uint64(len(names)) * size
			}
			if count > 1024 || reserved > 8<<20 {
				t.Fatalf("miss requested %d files, %d bytes", count, reserved)
			}
			r.quiet(t)
			r.reply(t, groups[0], &replyBody{Bulk: []bulkResult{{Name: "0000", Outcome: bulkChanged}}})
			q := r.req(t, opRead)
			if q.Flags != 0 {
				t.Fatal("marked the fallback READ as speculative")
			}
			r.reply(t, q, &replyBody{Data: []byte("now"), Gen: &files[0].Gen})
			r.answer(t, kid, 0)
			for _, q := range groups[1:] {
				r.reply(t, q, &replyBody{})
			}
		})
	}
	t.Run("load slots", func(t *testing.T) {
		var files []pathEntry
		for i := range 20 {
			dir := fmt.Sprintf("d%d", i)
			files = append(files, fixture(dir, uint64(2+2*i), unix.S_IFDIR|0755, 0), fixture(dir+"/f", uint64(3+2*i), unix.S_IFREG|0644, 1))
		}
		r := newRig(t, testOpen(), files...)
		var nodes, handles []uint64
		for i := range 20 {
			dir := r.lookup(t, 1, fmt.Sprintf("d%d", i))
			n := r.lookup(t, dir, "f")
			nodes = append(nodes, n)
			handles = append(handles, r.openFile(t, n, 0))
		}
		for i, n := range nodes {
			r.issue(t, fRead, n, rwBody(handles[i], 0, 1, nil))
		}
		var groups []*mountMessage
		for range 16 {
			groups = append(groups, r.req(t, opBulkread))
		}
		r.held(t)
		r.quiet(t)
		// A foreground write still reaches the runner while all 16 loading slots are occupied.
		kid := r.issue(t, fWrite, nodes[0], rwBody(handles[0], 0, 1, []byte("z")))
		q := r.req(t, opWrite)
		r.reply(t, q, &replyBody{Count: 1, GenAfter: files[1].Gen})
		r.answer(t, kid, 0)
	})
}

func TestMountReadAhead(t *testing.T) {
	f := fixture("big", 2, unix.S_IFREG|0644, 12<<20)
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "big")
	fh := r.openFile(t, ino, 0)
	r.d.mu.Lock()
	depth := r.d.aheadDepth() // from the measured rate (TestMountLoadBudgetFollowsRate)
	r.d.mu.Unlock()
	id := r.issue(t, fRead, ino, rwBody(fh, 0, 4, nil))
	var reads []*mountMessage
	for i := range depth + 1 {
		q := r.req(t, opRead)
		b := q.Body.(*requestBody)
		if (q.Flags == flagPrefetch) != (i > 0) || b.Offset != uint64(i)*maxReadSize || b.Size != maxReadSize {
			t.Fatalf("read-ahead %d: %+v", i, q)
		}
		reads = append(reads, q)
	}
	r.held(t)
	r.quiet(t)
	for _, q := range reads {
		r.reply(t, q, &replyBody{Gen: &f.Gen, Data: []byte("read")})
	}
	if string(r.answer(t, id, 0)) != "read" {
		t.Fatal("wrong foreground bytes")
	}
	if string(r.call(t, fRead, ino, rwBody(fh, maxReadSize, 4, nil), 0)) != "read" {
		t.Fatal("read-ahead missed")
	}
	r.quiet(t)
}

func TestMountCacheRejectsOlderPrefetch(t *testing.T) {
	a := fixture("a", 2, unix.S_IFREG|0600, 3)
	b := fixture("b", 3, unix.S_IFREG|0600, 3)
	r := newRig(t, testOpen(), a, b)
	ino := r.lookup(t, 1, "a")
	other := r.lookup(t, 1, "b")
	fh := r.openFile(t, ino, 0)
	bh := r.openFile(t, other, 0)
	kid := r.issue(t, fRead, ino, rwBody(fh, 0, 3, nil))
	q := r.req(t, opBulkread)
	r.sendChange(t, changed(b, true))
	r.reply(t, q, &replyBody{Bulk: []bulkResult{{Name: "a", Gen: a.Gen, Data: []byte("aaa")}, {Name: "b", Gen: b.Gen, Data: []byte("old")}}})
	r.answer(t, kid, 0)
	kid = r.issue(t, fRead, other, rwBody(bh, 0, 3, nil))
	q = r.req(t, opBulkread)
	r.reply(t, q, &replyBody{Bulk: []bulkResult{{Name: "b", Gen: b.Gen, Data: []byte("new")}}})
	if string(r.answer(t, kid, 0)) != "new" {
		t.Fatal("an in-flight prefetch undid an invalidation")
	}
}

func TestMountStatfsExpires(t *testing.T) {
	r := newRig(t, testOpen())
	for _, blocks := range []uint64{2, 1} {
		id := r.issue(t, fStatfs, 1, nil)
		q := r.req(t, opStatfs)
		r.reply(t, q, &replyBody{Statfs: &statfsBody{Bfree: blocks}})
		if native.Uint64(r.answer(t, id, 0)[8:]) != blocks {
			t.Fatal("stale statfs")
		}
		r.d.mu.Lock()
		r.d.statfsAt = r.d.now().Add(-5 * time.Second)
		r.d.mu.Unlock()
	}
}

func filled(b byte, n int) []byte { return bytes.Repeat([]byte{b}, n) }

// (a) A READ waits for a fresh view only to answer from what the daemon holds, and then only when
// those bytes were asked for longer ago than the freshness bound (plan A1, D1).
func TestMountReadWaitsForFreshnessOnlyForOldAnswers(t *testing.T) {
	f := fixture("big", 2, unix.S_IFREG|0644, 4<<20)
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "big")
	fh := r.openFile(t, ino, 0)
	r.d.mu.Lock()
	r.d.down.bps = 1 // the smallest budget: one read-ahead chunk
	r.d.mu.Unlock()
	r.autoPong.Store(false) // the runner's PONGs stall: the view goes stale
	r.d.mu.Lock()
	r.d.confirmed = time.Time{}
	r.d.mu.Unlock()

	id := r.issue(t, fRead, ino, rwBody(fh, 0, 4096, nil))
	q, ahead := r.req(t, opRead), r.req(t, opRead)
	r.reply(t, q, &replyBody{Gen: &f.Gen, Data: filled('a', 1<<20)})
	r.reply(t, ahead, &replyBody{Gen: &f.Gen, Data: filled('b', 1<<20)})
	if got := r.answer(t, id, 0); !bytes.Equal(got, filled('a', 4096)) {
		t.Fatal("a READ the runner answers waited for, or lost, the view")
	}
	// Bytes asked for just now answer at once.
	if got := r.call(t, fRead, ino, rwBody(fh, 4096, 4096, nil), 0); !bytes.Equal(got, filled('a', 4096)) {
		t.Fatal("recent bytes did not answer")
	}
	r.reply(t, r.req(t, opRead), &replyBody{Gen: &f.Gen, Data: filled('c', 1<<20)}) // the read-ahead goes on
	// The same bytes, once older than the bound, wait for a fresh view.
	r.d.mu.Lock()
	for _, el := range r.d.cache.find(f.Path).extents {
		el.Value.(*extent).at = time.Now().Add(-time.Second)
	}
	r.d.mu.Unlock()
	id = r.issue(t, fRead, ino, rwBody(fh, 0, 4096, nil))
	r.held(t)
	r.d.mu.Lock()
	r.d.confirmed = time.Now()
	r.d.cond.Broadcast()
	r.d.mu.Unlock()
	if got := r.answer(t, id, 0); !bytes.Equal(got, filled('a', 4096)) {
		t.Fatal("wrong bytes after the view came back")
	}
	r.quiet(t)
}

// The bytes loads may ask for at once follow the stream's measured rate (A1, A9).
func TestMountLoadBudgetFollowsRate(t *testing.T) {
	d := newMountDaemon([16]byte{}, testOpen(), 4<<30)
	var r downRate
	r.bps = 16e6
	now := time.Now()
	r.observe(now, now, now, 0, false)
	for i := range 20 { // 1 MB every 200 ms: 5 MB/s
		at := now.Add(time.Duration(i+1) * 200 * time.Millisecond)
		r.observe(at, at, at, 1e6, true)
	}
	if r.bps < 4.5e6 || r.bps > 5.5e6 {
		t.Fatalf("measured %.0f B/s, want about 5e6", r.bps)
	}
	// The runner reads a slow disk: each 1 MB takes 200 ms on the link after 800 ms in which the
	// stream is silent. That is still a 5 MB/s link, not 1 MB/s.
	at := now.Add(4 * time.Second)
	for range 20 {
		waited, first := at, at.Add(800*time.Millisecond)
		at = first.Add(200 * time.Millisecond)
		r.observe(waited, first, at, 1e6, true)
	}
	if r.bps < 4.5e6 || r.bps > 5.5e6 {
		t.Fatalf("with a slow disk, measured %.0f B/s, want about 5e6", r.bps)
	}
	idle := r.bps
	r.observe(now.Add(time.Hour), now.Add(time.Hour), now.Add(time.Hour), 1e6, false) // a quiet stream measures nothing
	if r.bps != idle {
		t.Fatal("an idle stream changed the rate")
	}
	for bps, want := range map[float64]int{1e6: minLoadBytes, 25e6: 10e6, 1e9: maxLoadBytes} {
		d.down.bps = bps
		if got := d.loadBudget(); got != want {
			t.Fatalf("budget at %.0f B/s: %d, want %d", bps, got, want)
		}
	}
	d.down.bps = 1e6
	if d.aheadDepth() != 1 {
		t.Fatal("a slow stream still reads ahead more than one chunk")
	}
	d.stream = &mountStream{}
	d.reqs[1] = &mountRPC{msg: mountMessage{Op: opRead}, rpcOptions: rpcOptions{reserve: 1 << 20}}
	if !d.roomFor(&mountRPC{msg: mountMessage{Op: opRead}, rpcOptions: rpcOptions{reserve: 1 << 20}}) ||
		d.roomFor(&mountRPC{msg: mountMessage{Op: opRead}, rpcOptions: rpcOptions{reserve: 2 << 20}}) {
		t.Fatal("room does not follow the budget")
	}
	delete(d.reqs, 1)
	if !d.roomFor(&mountRPC{msg: mountMessage{Op: opBulkread}, rpcOptions: rpcOptions{reserve: 4 << 20}}) {
		t.Fatal("a load larger than the budget never gets room")
	}
}

// (b) A file whose generation is not settled is read through a per-handle buffer: a sequential
// reader asks for whole chunks and reads them out, not 1 MiB per kernel READ kept nowhere (A2, D2).
func TestMountHandleBufferForUnsettledFile(t *testing.T) {
	f := fixture("u", 2, unix.S_IFREG|0644, 3<<20)
	f.Gen.Settled = false
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "u")
	fh := r.openFile(t, ino, 0)
	r.d.mu.Lock()
	r.d.down.bps = 1
	r.d.mu.Unlock()
	data := make([]byte, 3<<20)
	for i := range data {
		data[i] = byte(i / 4096)
	}
	const kr = 128 << 10
	id := r.issue(t, fRead, ino, rwBody(fh, 0, kr, nil))
	q, ahead := r.req(t, opRead), r.req(t, opRead)
	if b := q.Body.(*requestBody); b.Size != maxReadSize || ahead.Body.(*requestBody).Offset != maxReadSize {
		t.Fatalf("asked %+v then %+v", b, ahead.Body)
	}
	r.reply(t, q, &replyBody{Gen: &f.Gen, Data: data[:1<<20]})
	r.reply(t, ahead, &replyBody{Gen: &f.Gen, Data: data[1<<20 : 2<<20]})
	if !bytes.Equal(r.answer(t, id, 0), data[:kr]) {
		t.Fatal("wrong first bytes")
	}
	for off := kr; off < 2<<20; off += kr {
		id := r.issue(t, fRead, ino, rwBody(fh, uint64(off), kr, nil))
		if off == kr {
			r.reply(t, r.req(t, opRead), &replyBody{Gen: &f.Gen, Data: data[2<<20:]}) // read-ahead to the end
		}
		if !bytes.Equal(r.answer(t, id, 0), data[off:off+kr]) {
			t.Fatalf("wrong bytes at %d", off)
		}
	}
	r.quiet(t)
	r.d.mu.Lock()
	hits, held := r.d.stats.handleHits, r.d.heldBytes
	r.d.mu.Unlock()
	if hits != 2<<20/kr-1 || held == 0 {
		t.Fatalf("%d reads from the handle, %d bytes held", hits, held)
	}
	// Held bytes last no longer than the freshness bound.
	r.d.mu.Lock()
	for _, h := range r.d.handles {
		for i := range h.held {
			h.held[i].at = time.Now().Add(-time.Second)
		}
	}
	r.d.mu.Unlock()
	id = r.issue(t, fRead, ino, rwBody(fh, 2<<20, kr, nil))
	r.reply(t, r.req(t, opRead), &replyBody{Gen: &f.Gen, Data: data[2<<20:]})
	if !bytes.Equal(r.answer(t, id, 0), data[2<<20:2<<20+kr]) {
		t.Fatal("wrong bytes after the held ones expired")
	}
	// A reader that jumps around an unsettled file asks for what the kernel asked, no more.
	id = r.issue(t, fRead, ino, rwBody(fh, 100, 10, nil))
	q = r.req(t, opRead)
	if q.Body.(*requestBody).Size != 10 {
		t.Fatalf("a random read asked for %d bytes", q.Body.(*requestBody).Size)
	}
	r.reply(t, q, &replyBody{Gen: &f.Gen, Data: data[100:110]})
	r.answer(t, id, 0)
	r.quiet(t)
	r.call(t, fRelease, ino, words64(fh, 0), 0)
	r.d.mu.Lock()
	held = r.d.heldBytes
	r.d.mu.Unlock()
	if held != 0 {
		t.Fatalf("%d held bytes outlived their handle", held)
	}
}

// (c) What the sandbox wrote and the runner acknowledged is kept (A7), the whole file when the
// budget allows (A9), and dropped when another change came between two writes (GenBefore).
func TestMountOwnWritesKept(t *testing.T) {
	f := fixture("w", 2, unix.S_IFREG|0644, 0)
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "w")
	fh := r.openFile(t, ino, unix.O_RDWR)
	g := f.Gen
	const kw, n = 128 << 10, 72 // 9 MiB: past the old 8 MiB window
	for i := range n {
		id := r.issue(t, fWrite, ino, rwBody(fh, uint64(i*kw), kw, filled(byte(i), kw)))
		q := r.req(t, opWrite)
		before := g
		g.Size, g.Mtime, g.Ctime, g.Settled = uint64((i+1)*kw), g.Mtime+1, g.Ctime+1, false
		r.reply(t, q, &replyBody{Count: kw, GenBefore: before, GenAfter: g})
		r.answer(t, id, 0)
	}
	rh := r.openFile(t, ino, 0)
	for i := range n {
		if !bytes.Equal(r.call(t, fRead, ino, rwBody(rh, uint64(i*kw), kw, nil), 0), filled(byte(i), kw)) {
			t.Fatalf("chunk %d", i)
		}
	}
	r.quiet(t) // all of it from the daemon
	// Writes in a row become extents of a kernel READ's size: a READ across two writes is one hit.
	if !bytes.Equal(r.call(t, fRead, ino, rwBody(rh, kw-10, 20, nil), 0), append(filled(0, 10), filled(1, 10)...)) {
		t.Fatal("a read across two writes")
	}
	r.d.mu.Lock()
	extents := len(r.d.cache.find(f.Path).extents)
	r.d.mu.Unlock()
	if extents != n*kw>>20 {
		t.Fatalf("%d extents for %d MiB written", extents, n*kw>>20)
	}
	r.quiet(t)
	// Someone else changed the file between two writes: only the last write's bytes are known.
	id := r.issue(t, fWrite, ino, rwBody(fh, 0, 4, []byte("zzzz")))
	q := r.req(t, opWrite)
	other := g
	other.Mtime += 5
	g = other
	g.Mtime++
	r.reply(t, q, &replyBody{Count: 4, GenBefore: other, GenAfter: g})
	r.answer(t, id, 0)
	if string(r.call(t, fRead, ino, rwBody(rh, 0, 4, nil), 0)) != "zzzz" {
		t.Fatal("the last write was not kept")
	}
	id = r.issue(t, fRead, ino, rwBody(rh, 5<<20, 4, nil))
	r.reply(t, r.req(t, opRead), &replyBody{Gen: &g, Data: []byte("disk")})
	if string(r.answer(t, id, 0)) != "disk" {
		t.Fatal("bytes from before another change answered")
	}
	// An append's offset is the runner's: nothing is kept.
	ah := r.openFile(t, ino, unix.O_WRONLY|unix.O_APPEND)
	id = r.issue(t, fWrite, ino, rwBody(ah, 0, 4, []byte("tail")))
	q = r.req(t, opWrite)
	before := g
	g.Size, g.Mtime = g.Size+4, g.Mtime+1
	r.reply(t, q, &replyBody{Count: 4, GenBefore: before, GenAfter: g})
	r.answer(t, id, 0)
	r.d.mu.Lock()
	kept := r.d.stats.writesKept
	r.d.mu.Unlock()
	if kept != n+1 {
		t.Fatalf("%d writes kept, want %d", kept, n+1)
	}
}

// (d) A sequential reader's read-ahead stays ahead of it as it reads, as deep as the measured
// rate allows, and a read whose range is already on its way waits for it instead of asking again.
func TestMountSequentialReadAheadStaysAhead(t *testing.T) {
	f := fixture("big", 2, unix.S_IFREG|0644, 16<<20)
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "big")
	fh := r.openFile(t, ino, 0)
	r.d.mu.Lock()
	r.d.down.bps = 1 // the smallest budget: one chunk past the one being read
	r.d.mu.Unlock()
	const kr = 64 << 10
	id := r.issue(t, fRead, ino, rwBody(fh, 0, kr, nil))
	q, ahead := r.req(t, opRead), r.req(t, opRead)
	r.reply(t, q, &replyBody{Gen: &f.Gen, Data: filled(0, 1<<20)})
	r.answer(t, id, 0)
	r.call(t, fRead, ino, rwBody(fh, kr, kr, nil), 0)
	next := r.req(t, opRead) // reading on moves the read-ahead on
	if b := next.Body.(*requestBody); next.Flags != flagPrefetch || b.Offset != 2<<20 {
		t.Fatalf("read-ahead %+v", b)
	}
	for off := uint64(2 * kr); off < 1<<20; off += kr {
		r.call(t, fRead, ino, rwBody(fh, off, kr, nil), 0)
	}
	r.quiet(t)
	id = r.issue(t, fRead, ino, rwBody(fh, 1<<20, kr, nil))
	r.held(t)
	r.quiet(t) // no second request for the range in flight
	r.reply(t, ahead, &replyBody{Gen: &f.Gen, Data: filled(1, 1<<20)})
	if !bytes.Equal(r.answer(t, id, 0), filled(1, kr)) {
		t.Fatal("wrong read-ahead bytes")
	}
	r.reply(t, next, &replyBody{Gen: &f.Gen, Data: filled(2, 1<<20)})
	r.d.mu.Lock()
	r.d.down.bps = 1e9 // a fast stream: as deep as the file and the load slots allow
	r.d.mu.Unlock()
	r.call(t, fRead, ino, rwBody(fh, 1<<20+kr, kr, nil), 0)
	for off := uint64(3 << 20); off < 16<<20; off += 1 << 20 {
		q := r.req(t, opRead)
		if b := q.Body.(*requestBody); q.Flags != flagPrefetch || b.Offset != off {
			t.Fatalf("read-ahead at %d: %+v", off, b)
		}
		r.reply(t, q, &replyBody{Gen: &f.Gen, Data: filled(byte(off>>20), 1<<20)})
	}
	for off := uint64(2 << 20); off < 16<<20; off += 1 << 20 {
		if !bytes.Equal(r.call(t, fRead, ino, rwBody(fh, off, kr, nil), 0), filled(byte(off>>20), kr)) {
			t.Fatalf("chunk at %d", off)
		}
	}
	r.quiet(t)
}
