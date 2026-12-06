package main

import (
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
	id := r.issue(t, fWrite, ino, rwBody(fh, 0, 3, []byte("own")))
	q := r.req(t, opWrite)
	a.Gen.Settled = false
	r.reply(t, q, &replyBody{Count: 3, GenAfter: a.Gen})
	r.answer(t, id, 0)
	read(ino, fh, "new", bulkResult{Name: "a", Gen: a.Gen, Data: []byte("new")})
	a.Gen.Settled = true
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
	c.keep(c.find(a.Path), 0, []byte("aaa"))
	c.keep(c.find(b.Path), 0, []byte("bbb"))
	c.cached(c.find(a.Path), 0, 3)
	c.keep(c.find(x.Path), 0, []byte("xxx"))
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
	id := r.issue(t, fRead, ino, rwBody(fh, 0, 4, nil))
	var reads []*mountMessage
	for i := range 4 {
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
