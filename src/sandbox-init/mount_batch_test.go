package main

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

// enableBatches turns write-behind on as a W4 runner does: DRAIN(0) with seq 2.
func enableBatches(t *testing.T, r *mountRig) {
	t.Helper()
	r.send(t, &mountMessage{Type: msgTypeDrain, ID: 0, Seq: 2, Body: &struct{}{}})
	r.until(t, func() bool { return r.d.writeBehind && r.d.batchOps })
}

// createPut is open(O_CREAT|O_TRUNC) as gVisor sends it, the elided truncate SETATTR included; it
// returns the node and the handle.
func createPut(t *testing.T, r *mountRig, dir uint64, name string) (uint64, uint64) {
	t.Helper()
	out := r.call(t, fCreate, dir, append(words32(unix.O_CREAT|unix.O_WRONLY|unix.O_TRUNC, 0o644, 0, 0), []byte(name+"\x00")...), 0)
	ino, fh := native.Uint64(out), native.Uint64(out[128:])
	r.call(t, fSetattr, ino, setBody(8, 0, 0), 0)
	return ino, fh
}

// writeSmall is `echo data > name`: create, write, close.
func writeSmall(t *testing.T, r *mountRig, dir uint64, name, data string) uint64 {
	t.Helper()
	ino, fh := createPut(t, r, dir, name)
	r.call(t, fWrite, ino, rwBody(fh, 0, uint32(len(data)), []byte(data)), 0)
	r.call(t, fFlush, ino, words64(fh), 0)
	r.call(t, fRelease, ino, words64(fh), 0)
	return ino
}

func putResults(n int, gen func(i int) (uint32, *pathEntry)) *replyBody {
	b := &replyBody{}
	for i := 0; i < n; i++ {
		errno, pe := gen(i)
		res := bulkEntryResult{Errno: errno}
		if errno == 0 {
			res.Attrs, res.Gen = &pe.Attrs, &pe.Gen
		}
		b.Results = append(b.Results, res)
	}
	return b
}

// A new file's CREATE, its WRITEs and a SETATTR fold into one BULKWRITE entry: nothing else crosses,
// and the runner's result for the entry settles the node.
func TestMountW4FoldsNewFileIntoOnePut(t *testing.T) {
	r := newRig(t, testOpen())
	enableBatches(t, r)
	ino, fh := createPut(t, r, 1, "a.sh")
	r.call(t, fWrite, ino, rwBody(fh, 0, 5, []byte("hello")), 0)
	r.call(t, fWrite, ino, rwBody(fh, 5, 6, []byte(" world")), 0)
	set := setBody(1|32, 0, 0) // mode and a literal mtime
	native.PutUint32(set[68:], 0o755)
	native.PutUint64(set[40:], 4_000_000)
	r.call(t, fSetattr, ino, set, 0)
	r.call(t, fRelease, ino, words64(fh), 0)

	q := r.req(t, opBulkwrite)
	b := q.Body.(*requestBody)
	if len(b.Path) != 0 || len(b.Puts) != 1 {
		t.Fatalf("BULKWRITE %v with %d files", b.Path, len(b.Puts))
	}
	p := b.Puts[0]
	if p.Name != "a.sh" || string(p.Data) != "hello world" || p.Valid != setattrMode|setattrMtime ||
		p.SetMode != 0o755 || p.MtimeKind != timeValue || p.Mtime != 4_000_000*1e9 || !p.Truncate {
		t.Fatalf("put %+v", p)
	}
	r.quiet(t)
	pe := fixture("a.sh", 300, unix.S_IFREG|0o755, 11)
	r.reply(t, q, putResults(1, func(int) (uint32, *pathEntry) { return 0, &pe }))
	r.until(t, func() bool {
		n := r.d.cache.nodes[ino]
		return len(r.d.journal) == 0 && n.Gen.ID == pe.Gen.ID && n.Attrs.Size == 11
	})
	r.d.mu.Lock()
	s := r.d.statsJSON()
	r.d.mu.Unlock()
	if s.Folds != 3 || s.Batches != 1 {
		t.Fatalf("folds %d, batches %d", s.Folds, s.Batches)
	}
}

// Files made while a batch is in flight go together in the next one, at most 256 a batch; deletes
// likewise as BULKUNLINK. A refused entry is that file's alone: it is named on its node, and the
// rest of its batch is applied.
func TestMountW4BatchesFilesAndUnlinks(t *testing.T) {
	r := newRig(t, testOpen())
	r.autoStatfs.Store(true)
	enableBatches(t, r)
	const n = 300
	inos := make([]uint64, n)
	for i := range inos {
		inos[i] = writeSmall(t, r, 1, fmt.Sprintf("f%03d", i), "x")
	}
	first := r.req(t, opBulkwrite) // nothing was in flight: the first file went alone
	if len(first.Body.(*requestBody).Puts) != 1 {
		t.Fatalf("first batch of %d", len(first.Body.(*requestBody).Puts))
	}
	full := r.req(t, opBulkwrite) // a full batch does not wait
	if got := len(full.Body.(*requestBody).Puts); got != maxBulkNames {
		t.Fatalf("second batch of %d, want %d", got, maxBulkNames)
	}
	r.quiet(t) // the rest is a partial batch: it waits for what is in flight to come back
	ok := func(i int) (uint32, *pathEntry) {
		pe := fixture("", uint64(1000+i), unix.S_IFREG|0o644, 1)
		return 0, &pe
	}
	r.reply(t, first, putResults(1, ok))
	r.quiet(t)
	// The runner refuses one file of the full batch.
	r.reply(t, full, putResults(maxBulkNames, func(i int) (uint32, *pathEntry) {
		if i == 7 {
			return uint32(unix.EACCES), nil
		}
		return ok(i)
	}))
	rest := r.req(t, opBulkwrite)
	if got := len(rest.Body.(*requestBody).Puts); got != n-1-maxBulkNames {
		t.Fatalf("third batch of %d", got)
	}
	r.reply(t, rest, putResults(n-1-maxBulkNames, ok))
	r.until(t, func() bool { return len(r.d.journal) == 0 })
	refused := r.d.cache.nodes[inos[8]]
	if refused == nil || refused.pendingErr != unix.EACCES || !refused.gone {
		t.Fatalf("refused file's node %+v", refused)
	}
	if r.d.cache.root.children["f009"] == nil {
		t.Fatal("a file after the refused one is missing")
	}

	// rm -r: UNLINKs of one directory travel as BULKUNLINK.
	for i := 0; i < n; i++ {
		if i == 8 {
			continue
		}
		r.call(t, fUnlink, 1, []byte(fmt.Sprintf("f%03d\x00", i)), 0)
	}
	one := r.req(t, opUnlink) // alone: nothing was in flight
	batch := r.req(t, opBulkunlink)
	if got := len(batch.Body.(*requestBody).Unlinks); got != maxBulkNames {
		t.Fatalf("unlink batch of %d", got)
	}
	r.quiet(t)
	r.reply(t, one, &replyBody{})
	r.quiet(t)
	r.reply(t, batch, &replyBody{Results: make([]bulkEntryResult, maxBulkNames)})
	tail := r.req(t, opBulkunlink)
	if got := len(tail.Body.(*requestBody).Unlinks); got != n-2-maxBulkNames {
		t.Fatalf("last unlink batch of %d", got)
	}
	r.reply(t, tail, &replyBody{Results: make([]bulkEntryResult, len(tail.Body.(*requestBody).Unlinks))})
	r.until(t, func() bool { return len(r.d.journal) == 0 })
}

// A file made and unlinked while it is still in the journal never reaches the runner; one that a
// different change was journalled after must cross, in order.
func TestMountW4DropsCreateThenUnlink(t *testing.T) {
	r := newRig(t, testOpen())
	enableBatches(t, r)
	writeSmall(t, r, 1, "keep", "k")
	inFlight := r.req(t, opBulkwrite)
	writeSmall(t, r, 1, "tmp", "scratch")
	r.call(t, fUnlink, 1, []byte("tmp\x00"), 0)
	r.quiet(t)
	r.reply(t, inFlight, putResults(1, func(int) (uint32, *pathEntry) { pe := fixture("keep", 50, unix.S_IFREG|0o644, 1); return 0, &pe }))
	r.until(t, func() bool { return len(r.d.journal) == 0 })
	r.quiet(t)
	r.d.mu.Lock()
	s := r.d.statsJSON()
	r.d.mu.Unlock()
	if s.PutsDropped != 1 {
		t.Fatalf("%d puts dropped", s.PutsDropped)
	}
	r.call(t, fLookup, 1, []byte("tmp\x00"), unix.ENOENT)

	// A MKDIR journalled after the put closes it: the pair crosses, in journal order.
	writeSmall(t, r, 1, "s", "s")
	sent := r.req(t, opBulkwrite)
	writeSmall(t, r, 1, "t", "t")
	r.call(t, fMkdir, 1, append(words32(0o755, 0), []byte("m\x00")...), 0)
	r.call(t, fUnlink, 1, []byte("t\x00"), 0)
	r.reply(t, sent, putResults(1, func(int) (uint32, *pathEntry) { pe := fixture("s", 51, unix.S_IFREG|0o644, 1); return 0, &pe }))
	put := r.req(t, opBulkwrite)
	if put.Body.(*requestBody).Puts[0].Name != "t" {
		t.Fatal(put.Body)
	}
	mk := r.req(t, opMkdir)
	r.reply(t, put, putResults(1, func(int) (uint32, *pathEntry) { pe := fixture("t", 52, unix.S_IFREG|0o644, 1); return 0, &pe }))
	r.reply(t, mk, &replyBody{Attrs: &mountAttrs{Mode: unix.S_IFDIR | 0o755, Nlink: 2}})
	r.req(t, opUnlink)
}

// A put whose file is open is held for its writes, but never while something waits on the journal:
// fsync sends it at once and returns when it is applied.
func TestMountW4FsyncSendsAHeldPut(t *testing.T) {
	r := newRig(t, testOpen())
	enableBatches(t, r)
	ino, fh := createPut(t, r, 1, "log")
	r.call(t, fWrite, ino, rwBody(fh, 0, 4, []byte("line")), 0)
	id := r.issue(t, fFsync, ino, words64(fh, 0))
	q := r.req(t, opBulkwrite)
	if string(q.Body.(*requestBody).Puts[0].Data) != "line" {
		t.Fatal(q.Body)
	}
	pe := fixture("log", 70, unix.S_IFREG|0o644, 4)
	r.reply(t, q, putResults(1, func(int) (uint32, *pathEntry) { return 0, &pe }))
	fs := r.req(t, opFsync)
	r.reply(t, fs, &replyBody{})
	r.answer(t, id, 0)
	// Writes after the put left are journalled on their own.
	r.call(t, fWrite, ino, rwBody(fh, 4, 1, []byte("\n")), 0)
	r.req(t, opWrite)
	r.call(t, fRelease, ino, words64(fh), 0)
}

// A mount that ends with a batch unanswered names every file of it, under the batch's id.
func TestMountW4UnappliedBatchNamesEachFile(t *testing.T) {
	r := newRig(t, testOpen())
	enableBatches(t, r)
	writeSmall(t, r, 1, "a", "1")
	q1 := r.req(t, opBulkwrite)
	writeSmall(t, r, 1, "b", "2")
	writeSmall(t, r, 1, "c", "3")
	r.d.terminate() // a drain to the end: the partial batch goes without waiting
	q2 := r.req(t, opBulkwrite)
	r.d.mu.Lock()
	got := r.d.collectUnappliedLocked()
	r.d.mu.Unlock()
	var paths []string
	for _, e := range got {
		paths = append(paths, fmt.Sprintf("%s@%d", e.Path, e.ID))
	}
	if want := fmt.Sprintf("a@%d,b@%d,c@%d", q1.ID, q2.ID, q2.ID); strings.Join(paths, ",") != want {
		t.Fatalf("unapplied %v, want %s", paths, want)
	}
}

// A W3 runner (DRAIN(0) without seq 2) gets no batches: CREATE and WRITE cross one by one.
func TestMountW4NotWithAW3Runner(t *testing.T) {
	r := newRig(t, testOpen())
	enableWB(t, r)
	writeSmall(t, r, 1, "a", "1")
	r.req(t, opCreate)
	r.req(t, opWrite)
}

// The ledger follows batches: each file of a batch is dispatched under the batch's id and leaves it
// with the batch's reply.
func TestMountW4LedgerFollowsBatches(t *testing.T) {
	r := newRig(t, testOpen())
	f, err := os.Create(filepath.Join(t.TempDir(), "x.lost.log"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	r.d.mu.Lock()
	r.d.ledger = newMountLedger(f)
	r.d.mu.Unlock()
	enableBatches(t, r)
	read := func() string {
		t.Helper()
		b, err := os.ReadFile(f.Name())
		if err != nil {
			t.Fatal(err)
		}
		got, known := parseLedger(strings.NewReader(string(b)))
		if !known {
			t.Fatalf("the ledger is not a list: %q", b)
		}
		var s []string
		for _, e := range got {
			s = append(s, fmt.Sprintf("%s@%d", e.Path, e.ID))
		}
		return strings.Join(s, ",")
	}

	writeSmall(t, r, 1, "a", "1")
	q1 := r.req(t, opBulkwrite)
	writeSmall(t, r, 1, "b", "2")
	writeSmall(t, r, 1, "c", "3") // held: a partial batch waits for the one in flight
	if got, want := read(), fmt.Sprintf("a@%d,b@0,c@0", q1.ID); got != want {
		t.Fatalf("ledger %s, want %s", got, want)
	}
	r.reply(t, q1, putResults(1, func(int) (uint32, *pathEntry) { pe := fixture("a", 59, unix.S_IFREG|0o644, 1); return 0, &pe }))
	q2 := r.req(t, opBulkwrite)
	if got, want := read(), fmt.Sprintf("b@%d,c@%d", q2.ID, q2.ID); got != want {
		t.Fatalf("after the first reply the ledger is %s, want %s", got, want)
	}
	r.reply(t, q2, putResults(2, func(i int) (uint32, *pathEntry) {
		pe := fixture([]string{"b", "c"}[i], uint64(60+i), unix.S_IFREG|0o644, 1)
		return 0, &pe
	}))
	r.until(t, func() bool { return len(r.d.journal) == 0 })
	if got := read(); got != "" {
		t.Fatalf("with the journal empty the ledger is %s", got)
	}
}

// A put dropped with its unlink leaves the ledger at once: only what may still reach the runner is named.
func TestMountW4LedgerForgetsADroppedPut(t *testing.T) {
	r := newRig(t, testOpen())
	f, err := os.Create(filepath.Join(t.TempDir(), "x.lost.log"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	r.d.mu.Lock()
	r.d.ledger = newMountLedger(f)
	r.d.mu.Unlock()
	enableBatches(t, r)
	writeSmall(t, r, 1, "keep", "k")
	inFlight := r.req(t, opBulkwrite)
	writeSmall(t, r, 1, "tmp", "scratch")
	r.call(t, fUnlink, 1, []byte("tmp\x00"), 0)
	b, err := os.ReadFile(f.Name())
	if err != nil {
		t.Fatal(err)
	}
	got, known := parseLedger(strings.NewReader(string(b)))
	if want := []unappliedEntry{{ID: inFlight.ID, Path: "keep"}}; !known || !reflect.DeepEqual(got, want) {
		t.Fatalf("ledger %+v (%v), want %+v", got, known, want)
	}
}
