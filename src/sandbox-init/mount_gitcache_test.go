package main

import (
	"bytes"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// The `.git` view is untrusted (the runner does not watch it), so its files are read close to
// open: every OPEN asks the runner for the file's generation, and what the cache holds under that
// generation answers reads with no freshness bound (closeToOpen).

func gitRig(t *testing.T, files ...pathEntry) *mountRig {
	t.Helper()
	all := append([]pathEntry{
		fixture(".git", 2, unix.S_IFDIR|0555, 0),
		fixture(".git/objects", 3, unix.S_IFDIR|0555, 0),
		fixture(".git/objects/pack", 4, unix.S_IFDIR|0555, 0),
	}, files...)
	r := newRig(t, testOpen(), all...)
	r.trust(t, mountPath{".git"}, false)
	return r
}

// remoteLookup looks name up under parent where the cache is not trusted, answering the runner's
// LOOKUP with pe.
func (r *mountRig) remoteLookup(t *testing.T, parent uint64, name string, pe pathEntry) uint64 {
	t.Helper()
	id := r.issue(t, fLookup, parent, append([]byte(name), 0))
	e := entryOf(pe)
	r.reply(t, r.req(t, opLookup), &replyBody{Entry: &e})
	return native.Uint64(r.answer(t, id, 0))
}

// openAt opens an untrusted file, answering the runner's OPEN with pe's attributes and generation.
func (r *mountRig) openAt(t *testing.T, ino uint64, pe pathEntry) uint64 {
	t.Helper()
	id := r.issue(t, fOpen, ino, words32(0, 0))
	r.reply(t, r.req(t, opOpen), &replyBody{Attrs: &pe.Attrs, Gen: &pe.Gen})
	return native.Uint64(r.answer(t, id, 0))
}

// fromRunner reads [off, off+size) through fh and answers the runner's READ with src from off.
func (r *mountRig) fromRunner(t *testing.T, ino, fh, off uint64, size uint32, src []byte, g mountGeneration) []byte {
	t.Helper()
	id := r.issue(t, fRead, ino, rwBody(fh, off, size, nil))
	q := r.req(t, opRead)
	b := q.Body.(*requestBody)
	if b.Offset != off {
		t.Fatalf("asked the runner for offset %d, want %d", b.Offset, off)
	}
	end := min(b.Offset+uint64(b.Size), uint64(len(src)))
	r.reply(t, q, &replyBody{Gen: &g, Data: src[b.Offset:end]})
	return r.answer(t, id, 0)
}

// fromCache reads through fh and fails if the runner is asked.
func (r *mountRig) fromCache(t *testing.T, ino, fh, off uint64, size uint32) []byte {
	t.Helper()
	data := r.call(t, fRead, ino, rwBody(fh, off, size, nil), 0)
	r.quiet(t)
	return data
}

// age makes everything the daemon holds older than the freshness bound, and its view stale.
func (r *mountRig) age(t *testing.T) {
	t.Helper()
	r.d.mu.Lock()
	defer r.d.mu.Unlock()
	old := time.Now().Add(-time.Minute)
	for el := r.d.cache.contents.Front(); el != nil; el = el.Next() {
		el.Value.(*extent).at = old
	}
	var walk func(n *mountNode)
	walk = func(n *mountNode) {
		n.seenAt, n.listedAt = old, old
		for _, c := range n.children {
			walk(c)
		}
	}
	walk(r.d.cache.root)
	r.d.confirmed = old
}

func indexBytes(tag byte, n int) []byte {
	b := bytes.Repeat([]byte{tag}, n)
	copy(b, "DIRC")
	return b
}

// A `.git` file read once is answered from the cache through the same open and through the next
// one whose OPEN confirms the same generation, however old the bytes and the view are.
func TestMountGitViewReadsCloseToOpen(t *testing.T) {
	idx := fixture(".git/index", 10, unix.S_IFREG|0444, 6000)
	r := gitRig(t, idx)
	gi := r.remoteLookup(t, 1, ".git", fixture(".git", 2, unix.S_IFDIR|0555, 0))
	ii := r.remoteLookup(t, gi, "index", idx)
	data := indexBytes('a', 6000)

	fh := r.openAt(t, ii, idx)
	if got := r.fromRunner(t, ii, fh, 0, 4096, data, idx.Gen); !bytes.Equal(got, data[:4096]) {
		t.Fatal("wrong first bytes of the index")
	}
	if got := r.fromCache(t, ii, fh, 4096, 4096); !bytes.Equal(got, data[4096:]) {
		t.Fatal("the rest of the index was not the cached bytes")
	}
	r.call(t, fRelease, ii, words64(fh), 0)

	r.age(t)
	fh = r.openAt(t, ii, idx) // the same generation: the cache stays
	if got := r.fromCache(t, ii, fh, 0, 4096); !bytes.Equal(got, data[:4096]) {
		t.Fatal("a reopened index with the same generation was not read from the cache")
	}
	r.call(t, fRelease, ii, words64(fh), 0)
}

// The index replaced by rename (git's lock file renamed over it) has a new file id: the next OPEN
// learns it, the next lookup names the new file (from that OPEN's reply, or past the freshness
// bound from the runner), and the new contents are read from the runner, never the old ones.
func TestMountGitViewRenameReplacedFileIsReread(t *testing.T) {
	idx := fixture(".git/index", 10, unix.S_IFREG|0444, 6000)
	r := gitRig(t, idx)
	gi := r.remoteLookup(t, 1, ".git", fixture(".git", 2, unix.S_IFDIR|0555, 0))
	ii := r.remoteLookup(t, gi, "index", idx)
	old := indexBytes('a', 6000)
	fh := r.openAt(t, ii, idx)
	r.fromRunner(t, ii, fh, 0, 8192, old, idx.Gen)
	r.call(t, fRelease, ii, words64(fh), 0)

	renamed := fixture(".git/index", 11, unix.S_IFREG|0444, 6100)
	renamed.Gen.Mtime, renamed.Gen.Ctime = 200, 200
	renamed.Attrs.Mtime, renamed.Attrs.Ctime = 200, 200
	fresh := indexBytes('b', 6100)
	// The kernel's inode for the old file is gone once the runner names another file there.
	id := r.issue(t, fOpen, ii, words32(0, 0))
	r.reply(t, r.req(t, opOpen), &replyBody{Attrs: &renamed.Attrs, Gen: &renamed.Gen})
	r.answer(t, id, unix.ESTALE)
	ni := r.lookup(t, gi, "index")
	r.quiet(t)
	if ni == ii {
		t.Fatal("the renamed-over index kept the old inode")
	}
	r.age(t)
	if again := r.remoteLookup(t, gi, "index", renamed); again != ni {
		t.Fatalf("the runner's lookup gave inode %d, the OPEN's %d", again, ni)
	}
	fh = r.openAt(t, ni, renamed)
	if got := r.fromRunner(t, ni, fh, 0, 8192, fresh, renamed.Gen); !bytes.Equal(got, fresh) {
		t.Fatal("the renamed-over index was not read from the runner")
	}
	r.call(t, fRelease, ni, words64(fh), 0)
}

// A `.git` file changed in place keeps its file id but not its size, mtime or ctime: the next
// OPEN discards the cached bytes, and the file is read from the runner again.
func TestMountGitViewChangedInPlaceIsReread(t *testing.T) {
	head := fixture(".git/HEAD", 12, unix.S_IFREG|0444, 21)
	r := gitRig(t, head)
	gi := r.remoteLookup(t, 1, ".git", fixture(".git", 2, unix.S_IFDIR|0555, 0))
	hi := r.remoteLookup(t, gi, "HEAD", head)
	old := []byte("ref: refs/heads/main\n")
	fh := r.openAt(t, hi, head)
	r.fromRunner(t, hi, fh, 0, 4096, old, head.Gen)
	r.call(t, fRelease, hi, words64(fh), 0)

	for _, c := range []struct {
		name string
		edit func(*pathEntry)
		data []byte
	}{
		{"size", func(p *pathEntry) { p.Gen.Size, p.Attrs.Size = 22, 22 }, []byte("ref: refs/heads/other\n")},
		{"mtime", func(p *pathEntry) { p.Gen.Mtime, p.Attrs.Mtime, p.Gen.Ctime, p.Attrs.Ctime = 300, 300, 300, 300 }, []byte("ref: refs/heads/later\n")},
		{"ctime", func(p *pathEntry) { p.Gen.Ctime, p.Attrs.Ctime = 400, 400 }, []byte("ref: refs/heads/touch\n")},
	} {
		c.edit(&head)
		fh = r.openAt(t, hi, head)
		if got := r.fromRunner(t, hi, fh, 0, 4096, c.data, head.Gen); !bytes.Equal(got, c.data) {
			t.Fatalf("HEAD changed in place (%s) was not read from the runner", c.name)
		}
		r.call(t, fRelease, hi, words64(fh), 0)
		r.age(t)
		fh = r.openAt(t, hi, head)
		if got := r.fromCache(t, hi, fh, 0, 4096); !bytes.Equal(got, c.data) {
			t.Fatalf("HEAD after the %s change was not cached under its new generation", c.name)
		}
		r.call(t, fRelease, hi, words64(fh), 0)
	}
}

// A pack read at random offsets asks the runner for whole chunks and is served from the cache
// after that, through this open and the next.
func TestMountGitViewPackServedFromCache(t *testing.T) {
	const size = 3 << 20
	pack := fixture(".git/objects/pack/pack-1.pack", 13, unix.S_IFREG|0444, size)
	r := gitRig(t, pack)
	gi := r.remoteLookup(t, 1, ".git", fixture(".git", 2, unix.S_IFDIR|0555, 0))
	oi := r.remoteLookup(t, gi, "objects", fixture(".git/objects", 3, unix.S_IFDIR|0555, 0))
	pi := r.remoteLookup(t, oi, "pack", fixture(".git/objects/pack", 4, unix.S_IFDIR|0555, 0))
	ki := r.remoteLookup(t, pi, "pack-1.pack", pack)
	data := make([]byte, size)
	for i := range data {
		data[i] = byte(i / 4096)
	}
	fh := r.openAt(t, ki, pack)
	const at = 1<<20 + 12345 // not where the handle would read next: a random read
	id := r.issue(t, fRead, ki, rwBody(fh, at, 4096, nil))
	q := r.req(t, opRead)
	if b := q.Body.(*requestBody); b.Offset != at || b.Size != maxReadSize {
		t.Fatalf("a random pack read asked for %d bytes at %d, want a whole chunk at %d", b.Size, b.Offset, at)
	}
	r.reply(t, q, &replyBody{Gen: &pack.Gen, Data: data[at : at+maxReadSize]})
	if !bytes.Equal(r.answer(t, id, 0), data[at:at+4096]) {
		t.Fatal("wrong pack bytes")
	}
	if got := r.fromCache(t, ki, fh, at+300000, 4096); !bytes.Equal(got, data[at+300000:at+304096]) {
		t.Fatal("a second read inside the chunk was not served from the cache")
	}
	r.call(t, fRelease, ki, words64(fh), 0)
	r.age(t)
	fh = r.openAt(t, ki, pack)
	if got := r.fromCache(t, ki, fh, at+8192, 4096); !bytes.Equal(got, data[at+8192:at+12288]) {
		t.Fatal("the pack was not served from the cache after a reopen")
	}
	r.call(t, fRelease, ki, words64(fh), 0)
}

// Outside `.git`, an untrusted file is still read from the runner every time.
func TestMountUntrustedOutsideGitStillAsksRunner(t *testing.T) {
	f := fixture("d/f", 3, unix.S_IFREG|0644, 3)
	dir := fixture("d", 2, unix.S_IFDIR|0755, 0)
	r := newRig(t, testOpen(), dir, f)
	r.trust(t, dir.Path, false)
	di := r.remoteLookup(t, 1, "d", dir)
	fi := r.remoteLookup(t, di, "f", f)
	fh := r.openAt(t, fi, f)
	r.fromRunner(t, fi, fh, 0, 3, []byte("one"), f.Gen)
	if got := r.fromRunner(t, fi, fh, 0, 3, []byte("two"), f.Gen); string(got) != "two" {
		t.Fatalf("an untrusted file outside .git was answered from the cache: %q", got)
	}
}

// A chunk held for a reader is fresh from when it arrives, not from when it was asked for: on a
// link slower than the freshness bound, the next read still comes from the handle.
func TestMountHeldChunkFreshFromArrival(t *testing.T) {
	f := fixture("u", 2, unix.S_IFREG|0644, 2<<20)
	f.Gen.Settled = false
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "u")
	fh := r.openFile(t, ino, 0)
	r.d.mu.Lock()
	r.d.down.bps = 1
	r.d.mu.Unlock()
	data := make([]byte, 2<<20)
	for i := range data {
		data[i] = byte(i / 4096)
	}
	const kr = 128 << 10
	id := r.issue(t, fRead, ino, rwBody(fh, 0, kr, nil))
	q, ahead := r.req(t, opRead), r.req(t, opRead)
	time.Sleep(mountFreshness + 100*time.Millisecond) // the link took longer than the bound
	r.reply(t, q, &replyBody{Gen: &f.Gen, Data: data[:1<<20]})
	r.reply(t, ahead, &replyBody{Gen: &f.Gen, Data: data[1<<20:]})
	if !bytes.Equal(r.answer(t, id, 0), data[:kr]) {
		t.Fatal("wrong first bytes")
	}
	// Reading on in order: the rest of the first chunk, then the read-ahead one, all from the handle.
	for off := uint64(kr); off < 2<<20; off += kr {
		if got := r.fromCache(t, ino, fh, off, kr); !bytes.Equal(got, data[off:off+kr]) {
			t.Fatalf("the chunk held at %d was not used after a slow arrival", off)
		}
	}
	r.call(t, fRelease, ino, words64(fh, 0), 0)
}

// Git lists objects/pack, then looks up each pack's .idx, .pack, .keep, .promisor and .mtimes and
// stats two of them. Within the freshness bound of the listing those are answered from it, misses
// included; past it each asks the runner again.
func TestMountGitViewLookupsWithinFreshness(t *testing.T) {
	idx := fixture(".git/objects/pack/pack-1.idx", 20, unix.S_IFREG|0444, 4096)
	pack := fixture(".git/objects/pack/pack-1.pack", 21, unix.S_IFREG|0444, 1<<20)
	r := gitRig(t, idx, pack)
	gi := r.remoteLookup(t, 1, ".git", fixture(".git", 2, unix.S_IFDIR|0555, 0))
	oi := r.remoteLookup(t, gi, "objects", fixture(".git/objects", 3, unix.S_IFDIR|0555, 0))
	pi := r.remoteLookup(t, oi, "pack", fixture(".git/objects/pack", 4, unix.S_IFDIR|0555, 0))
	id := r.issue(t, fOpendir, pi, nil)
	r.reply(t, r.req(t, opListdir), &replyBody{Entries: []mountProtoEntry{entryOf(idx), entryOf(pack)}})
	r.answer(t, id, 0)

	ii := r.lookup(t, pi, "pack-1.idx")
	r.lookup(t, pi, "pack-1.pack")
	r.call(t, fLookup, pi, []byte("pack-1.keep\x00"), unix.ENOENT)
	r.call(t, fGetattr, ii, nil, 0)
	r.quiet(t)

	r.age(t)
	id = r.issue(t, fLookup, pi, []byte("pack-1.keep\x00"))
	r.reply(t, r.req(t, opLookup), &replyBody{Errno: uint32(unix.ENOENT)})
	r.answer(t, id, unix.ENOENT)
	id = r.issue(t, fGetattr, ii, nil)
	r.reply(t, r.req(t, opGetattr), &replyBody{Attrs: &idx.Attrs, Gen: &idx.Gen})
	r.answer(t, id, 0)
	// The runner's GETATTR reply is itself fresh for the next one.
	r.call(t, fGetattr, ii, nil, 0)
	r.quiet(t)
}

// A miss is answered from a listing only while the listing is whole: a child the cache dropped for
// any other reason, or a node the runner refused (here an OPEN of a file deleted meanwhile), sends
// the next lookup to the runner.
func TestMountGitViewRefusedNodeAsksRunner(t *testing.T) {
	head := fixture(".git/HEAD", 20, unix.S_IFREG|0444, 41)
	r := gitRig(t, head)
	gi := r.remoteLookup(t, 1, ".git", fixture(".git", 2, unix.S_IFDIR|0555, 0))
	id := r.issue(t, fOpendir, gi, nil)
	r.reply(t, r.req(t, opListdir), &replyBody{Entries: []mountProtoEntry{entryOf(head)}})
	r.answer(t, id, 0)
	hi := r.lookup(t, gi, "HEAD")
	r.quiet(t)

	id = r.issue(t, fOpen, hi, words32(0, 0))
	r.reply(t, r.req(t, opOpen), &replyBody{Errno: uint32(unix.ENOENT)})
	r.answer(t, id, unix.ENOENT)
	moved := fixture(".git/HEAD", 30, unix.S_IFREG|0444, 41)
	if again := r.remoteLookup(t, gi, "HEAD", moved); again == hi {
		t.Fatal("the lookup after the runner's miss kept the old inode")
	}
}
