package main

import (
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func enableWB(t *testing.T, r *mountRig) {
	t.Helper()
	r.send(t, &mountMessage{Type: msgTypeDrain, ID: 0, Body: &struct{}{}})
	r.until(t, func() bool { return r.d.writeBehind })
}

func TestMountW3FeatureAndPipelinedMutations(t *testing.T) {
	r, q := newTreeRig(t, testOpen())
	r.reply(t, q, &replyBody{Tree: []pathEntry{fixture("", 1, unix.S_IFDIR|0755, 0)}})
	said, _ := r.control(t, "mounted")["mounted"].(map[string]any)
	features, _ := said["features"].([]any)
	if !slices.Contains(features, any("write-behind")) {
		t.Fatalf("ctl's mounted message %v does not announce write-behind", said)
	}

	r = newRig(t, testOpen())
	enableWB(t, r)

	// MKDIR, CREATE, WRITE, READ (read-your-own-write), SETATTR, RENAME all complete locally
	// before the runner has replied to a single one of them.
	mkOut := r.call(t, fMkdir, 1, append(words32(0755, 0), []byte("dir\x00")...), 0)
	dirIno := native.Uint64(mkOut)
	crOut := r.call(t, fCreate, dirIno, append(words32(unix.O_CREAT|unix.O_RDWR|unix.O_TRUNC, 0644, 0, 0), []byte("a.txt\x00")...), 0)
	fileIno := native.Uint64(crOut)
	fileStatIno := native.Uint64(crOut[40:])
	fh := native.Uint64(crOut[128:])

	// Redundant truncate SETATTR after CREATE(O_TRUNC) is still elided locally.
	r.call(t, fSetattr, fileIno, setBody(8, 0, 0), 0)

	// WRITE answered immediately without waiting on runner.
	wrOut := r.call(t, fWrite, fileIno, rwBody(fh, 0, 11, []byte("hello world")), 0)
	if native.Uint32(wrOut) != 11 {
		t.Fatalf("write returned %d bytes", native.Uint32(wrOut))
	}

	// Read-your-own-write hits the local cache immediately while CREATE and WRITE are still in flight.
	rdOut := r.call(t, fRead, fileIno, rwBody(fh, 0, 11, nil), 0)
	if string(rdOut) != "hello world" {
		t.Fatalf("read-your-own-write = %q", rdOut)
	}

	// RENAME answered immediately.
	r.call(t, fRename, dirIno, append(words64(dirIno), []byte("a.txt\x00b.txt\x00")...), 0)

	// Now observe all 4 pipelined requests arrive on the runner in strict FIFO order.
	qMk := r.req(t, opMkdir)
	qCr := r.req(t, opCreate)
	qWr := r.req(t, opWrite)
	qRn := r.req(t, opRename)
	if qMk.ID >= qCr.ID || qCr.ID >= qWr.ID || qWr.ID >= qRn.ID {
		t.Fatalf("non-monotonic pipelined IDs: %d, %d, %d, %d", qMk.ID, qCr.ID, qWr.ID, qRn.ID)
	}

	// Runner starts a DRAIN while all 4 are still unacknowledged.
	r.send(t, &mountMessage{Type: msgTypeDrain, ID: 7, Body: &struct{}{}})

	dirPE := fixture("dir", 100, unix.S_IFDIR|0755, 4096)
	filePE := fixture("dir/a.txt", 200, unix.S_IFREG|0644, 0)
	filePEAfter := fixture("dir/a.txt", 200, unix.S_IFREG|0644, 11)
	r.reply(t, qMk, &replyBody{Attrs: &dirPE.Attrs, Gen: &dirPE.Gen})
	r.reply(t, qCr, &replyBody{Attrs: &filePE.Attrs, Gen: &filePE.Gen})
	r.reply(t, qWr, &replyBody{Count: 11, GenBefore: filePE.Gen, GenAfter: filePEAfter.Gen})
	r.reply(t, qRn, &replyBody{})

	// Once all 4 are acknowledged, the daemon answers DRAIN(7).
	dr := r.next(t, msgTypeDrain, 0)
	if dr.ID != 7 {
		t.Fatalf("drain reply id = %d, want 7", dr.ID)
	}

	// Provisional st_ino stays pinned to the daemon's original number (never jumps to runner's 200).
	ga := r.call(t, fGetattr, fileIno, words64(0), 0)
	if got := native.Uint64(ga[16:]); got != fileStatIno {
		t.Fatalf("st_ino changed from %d to %d after runner reply", fileStatIno, got)
	}
	r.call(t, fRelease, fileIno, words64(fh), 0)
}

func TestMountW3UpFrontRefusals(t *testing.T) {
	o := testOpen()
	o.Excludes = []string{"*.secret", "build/"}
	o.Locals = []mountPath{{"node_modules"}}
	dir := fixture("nonempty", 2, unix.S_IFDIR|0755, 4096)
	child := fixture("nonempty/inside", 3, unix.S_IFREG|0644, 5)
	existing := fixture("exist.txt", 4, unix.S_IFREG|0644, 5)
	r := newRig(t, o, dir, child, existing)
	enableWB(t, r)

	// Populate statfs with tight room (1 free file, 2 free blocks = 8 KiB).
	stID := r.issue(t, fStatfs, 1, nil)
	stReq := r.req(t, opStatfs)
	r.reply(t, stReq, &replyBody{Statfs: &statfsBody{Blocks: 100, Bfree: 2, Files: 100, Ffree: 1, Namelen: 255}})
	r.answer(t, stID, 0)

	// Name rules & hidden names refused up front without contacting runner.
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("CON.txt\x00")...), unix.EINVAL)
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("trail.\x00")...), unix.EINVAL)
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("foo~1\x00")...), unix.EINVAL)
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte(".git\x00")...), unix.EACCES) // no `.git` in TREE: the runner has no view and hides the name
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("git~1\x00")...), unix.EACCES)
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("a.secret\x00")...), unix.EACCES)
	r.call(t, fMkdir, 1, append(words32(0755, 0), []byte("build\x00")...), unix.EACCES)
	r.call(t, fMkdir, 1, append(words32(0755, 0), []byte("node_modules\x00")...), unix.EBUSY)

	// Tree-based refusals: existing name, dir unlink, non-empty rmdir, symlink escape.
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("exist.txt\x00")...), unix.EEXIST)
	r.call(t, fMkdir, 1, append(words32(0755, 0), []byte("exist.txt\x00")...), unix.EEXIST)
	r.call(t, fUnlink, 1, []byte("nonempty\x00"), unix.EISDIR)
	r.call(t, fRmdir, 1, []byte("nonempty\x00"), unix.ENOTEMPTY)
	r.call(t, fSymlink, 1, []byte("escape\x00../outside\x00"), unix.EPERM)

	// Statfs room refusal: writing 16 KiB > 8 KiB Bfree is refused up front with ENOSPC.
	exIno := r.lookup(t, 1, "exist.txt")
	exFH := r.openFile(t, exIno, unix.O_RDWR)
	r.call(t, fWrite, exIno, rwBody(exFH, 0, 16384, make([]byte, 16384)), unix.ENOSPC)

	// Mode gate refusal: MODE refused -> EROFS up front.
	r.send(t, &mountMessage{Type: msgTypeMode, Body: &modeBody{Refused: true}})
	r.until(t, func() bool { return r.d.refused })
	r.call(t, fWrite, exIno, rwBody(exFH, 0, 1, []byte("x")), unix.EROFS)
	r.send(t, &mountMessage{Type: msgTypeMode, Body: &modeBody{Refused: false}})
	r.until(t, func() bool { return !r.d.refused })

	// None of the up-front refusals crossed the wire.
	r.quiet(t)
	r.call(t, fRelease, exIno, words64(exFH), 0)
}

func TestMountW3BoundedJournalBackpressure(t *testing.T) {
	pe := fixture("f", 2, unix.S_IFREG|0644, 0)
	r := newRig(t, testOpen(), pe)
	enableWB(t, r)
	r.d.mu.Lock()
	r.d.journalMaxOps = 3
	r.d.mu.Unlock()

	ino := r.lookup(t, 1, "f")
	fh := r.openFile(t, ino, unix.O_RDWR)

	// First 3 writes succeed immediately into the journal.
	for i := 0; i < 3; i++ {
		r.call(t, fWrite, ino, rwBody(fh, uint64(i), 1, []byte("a")), 0)
	}
	// 4th write blocks waiting for journal room.
	blocked := r.issue(t, fWrite, ino, rwBody(fh, 3, 1, []byte("b")))
	r.held(t)
	journal := func() (int, int64) {
		r.d.mu.Lock()
		defer r.d.mu.Unlock()
		st := r.d.statsJSON()
		return st.JournalOps, st.JournalBytes
	}
	if ops, bytes := journal(); ops != 3 || bytes <= 0 {
		t.Fatalf("stats journal = %d ops, %d bytes; want 3 ops and their bytes", ops, bytes)
	}

	// Acknowledge the first write on the runner -> 4th unblocks and completes.
	q1 := r.req(t, opWrite)
	q2 := r.req(t, opWrite)
	q3 := r.req(t, opWrite)
	pe.Gen.Size = 1
	r.reply(t, q1, &replyBody{Count: 1, GenAfter: pe.Gen})
	r.answer(t, blocked, 0)

	q4 := r.req(t, opWrite)
	for _, q := range []*mountMessage{q2, q3, q4} {
		pe.Gen.Size++
		r.reply(t, q, &replyBody{Count: 1, GenAfter: pe.Gen})
	}
	r.call(t, fRelease, ino, words64(fh), 0)
	// The daemon applies a reply after reading it; wait for the last one before reading stats.
	r.until(t, func() bool { return r.d.statsJSON().JournalOps == 0 })
	if ops, bytes := journal(); ops != 0 || bytes != 0 {
		t.Fatalf("stats journal = %d ops, %d bytes after every reply; want empty", ops, bytes)
	}
}

func TestMountW3RunnerRefusalSurfacedAtFsyncAndClose(t *testing.T) {
	r := newRig(t, testOpen())
	enableWB(t, r)

	// Case 1: runner refuses CREATE -> surfaced at fFsync (which drains first) and rolls back node.
	cr1 := r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_RDWR, 0644, 0, 0), []byte("denied1\x00")...), 0)
	ino1, fh1 := native.Uint64(cr1), native.Uint64(cr1[128:])
	fsyncID := r.issue(t, fFsync, ino1, append(words64(fh1), words32(0, 0)...))
	r.held(t) // fsync waits for journal drain
	q1 := r.req(t, opCreate)
	r.reply(t, q1, &replyBody{Errno: uint32(unix.EACCES)})
	r.answer(t, fsyncID, unix.EACCES)
	r.call(t, fFlush, ino1, words64(fh1), 0) // already consumed by fsync
	r.call(t, fRelease, ino1, words64(fh1), 0)
	r.call(t, fLookup, 1, []byte("denied1\x00"), unix.ENOENT)

	// Case 2: runner refuses CREATE before close -> surfaced at fFlush (close(2)).
	cr2 := r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_RDWR, 0644, 0, 0), []byte("denied2\x00")...), 0)
	ino2, fh2 := native.Uint64(cr2), native.Uint64(cr2[128:])
	q2 := r.req(t, opCreate)
	r.reply(t, q2, &replyBody{Errno: uint32(unix.EDQUOT)})
	r.until(t, func() bool { return len(r.d.journal) == 0 })
	r.call(t, fFlush, ino2, words64(fh2), unix.EDQUOT)
	r.call(t, fRelease, ino2, words64(fh2), 0)
}

func TestMountW3LinkCutReattachAndUnappliedPersistence(t *testing.T) {
	r := newRig(t, testOpen())
	r.autoStatfs.Store(true)
	enableWB(t, r)

	// Create 2 files; cut the link before runner acknowledges them; reattach and verify exact ID resend.
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("f1\x00")...), 0)
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("f2\x00")...), 0)
	q1 := r.req(t, opCreate)
	q2 := r.req(t, opCreate)

	r.Close()
	r.until(t, func() bool { return r.d.stream == nil })

	// Create a 3rd file while disconnected (stays queued in journal without an ID until reattach).
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("f3\x00")...), 0)

	// Reattach: f1 and f2 resend with their original IDs, then f3 is dispatched with a fresh ID.
	prove := r.reattach(t, 2)
	if prove.Floor != q1.ID {
		t.Fatalf("reattach floor = %d, want %d", prove.Floor, q1.ID)
	}
	rq1 := r.req(t, opCreate)
	rq2 := r.req(t, opCreate)
	rq3 := r.req(t, opCreate)
	if rq1.ID != q1.ID || rq2.ID != q2.ID || rq3.ID <= q2.ID {
		t.Fatalf("wrong reattach IDs: %d, %d, %d (orig %d, %d)", rq1.ID, rq2.ID, rq3.ID, q1.ID, q2.ID)
	}

	// Acknowledge f1, leave f2 and f3 unacknowledged, and end the mount with lostFile attached.
	f1PE := fixture("f1", 10, unix.S_IFREG|0644, 0)
	r.reply(t, rq1, &replyBody{Attrs: &f1PE.Attrs, Gen: &f1PE.Gen})
	r.until(t, func() bool { return len(r.d.journal) == 2 })

	lostPath := t.TempDir() + "/lost.json"
	lf, err := os.OpenFile(lostPath, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer lf.Close()
	r.d.mu.Lock()
	r.d.lostFile = lf
	r.d.endLocked(2, "The link was lost.")
	r.d.mu.Unlock()

	endMsg := r.next(t, msgTypeEnd, 0)
	endText := endMsg.Body.(*endBody).Text
	if !strings.Contains(endText, "f2") || !strings.Contains(endText, "f3") || strings.Contains(endText, "f1") {
		t.Fatalf("unexpected END text: %q", endText)
	}

	unapplied, known := r.d.Unapplied()
	if !known || len(unapplied) != 2 || unapplied[0].Path != "f2" || unapplied[0].ID != rq2.ID || unapplied[1].Path != "f3" || unapplied[1].ID != rq3.ID {
		t.Fatalf("unexpected Unapplied: %+v (known %v)", unapplied, known)
	}

	raw, err := os.ReadFile(lostPath)
	if err != nil {
		t.Fatal(err)
	}
	var persisted lostRecord
	if err := json.Unmarshal(raw, &persisted); err != nil {
		t.Fatalf("unmarshal lostFile: %v (%q)", err, raw)
	}
	if !persisted.Final || len(persisted.Unapplied) != 2 || persisted.Unapplied[0].Path != "f2" || persisted.Unapplied[1].Path != "f3" {
		t.Fatalf("unexpected persisted lost entries: %+v", persisted)
	}
	_ = time.Second
}

// TestMountENOSPCAtCall: with write-behind, a create and a write that would not fit are refused at
// the call with ENOSPC, before the journal answers them, when the runner's STATFS says the disk is at
// its floor. The daemon reads STATFS by itself while the journal holds changes; and an ENOSPC from the
// runner leaves no room until the next reading.
func TestMountENOSPCAtCall(t *testing.T) {
	create := func(name string) []byte {
		return append(words32(unix.O_CREAT|unix.O_RDWR|unix.O_EXCL, 0644, 0, 0), []byte(name+"\x00")...)
	}

	// The runner's disk is at its floor: its STATFS, the room above the floor, reports no free blocks.
	r := newRig(t, testOpen(), fixture("f", 2, unix.S_IFREG|0644, 0))
	enableWB(t, r)
	out := r.call(t, fCreate, 1, create("a"), 0) // no reading yet: written behind
	aIno, aFH := native.Uint64(out), native.Uint64(out[128:])
	qCr := r.req(t, opCreate)
	// No process calls statfs: the daemon asks for it because the journal holds a change.
	qSt := r.req(t, opStatfs)
	r.reply(t, qSt, &replyBody{Statfs: &statfsBody{Blocks: 1 << 20, Bfree: 0, Files: 1 << 20, Ffree: 1 << 20, Namelen: 255}})
	r.until(t, func() bool { return r.d.statfs != nil && !r.d.statfsAsked })

	r.call(t, fCreate, 1, create("b"), unix.ENOSPC)
	fIno := r.lookup(t, 1, "f")
	fFH := r.openFile(t, fIno, unix.O_RDWR)
	r.call(t, fWrite, fIno, rwBody(fFH, 0, 10, []byte("0123456789")), unix.ENOSPC)
	r.call(t, fWrite, aIno, rwBody(aFH, 0, 10, []byte("0123456789")), unix.ENOSPC)
	r.quiet(t) // refused at the call: nothing reached the runner
	pe := fixture("a", 3, unix.S_IFREG|0644, 0)
	r.reply(t, qCr, &replyBody{Attrs: &pe.Attrs, Gen: &pe.Gen})
	r.call(t, fRelease, fIno, words64(fFH), 0)
	r.call(t, fRelease, aIno, words64(aFH), 0)

	// Room by the last reading, but the runner refuses a change with ENOSPC: until the next reading
	// the daemon takes it that there is none.
	r = newRig(t, testOpen())
	enableWB(t, r)
	stID := r.issue(t, fStatfs, 1, nil)
	r.reply(t, r.req(t, opStatfs), &replyBody{Statfs: &statfsBody{Blocks: 1 << 22, Bfree: 1 << 21, Files: 1 << 20, Ffree: 1 << 20, Namelen: 255}})
	r.answer(t, stID, 0)
	r.call(t, fCreate, 1, create("a"), 0)
	r.reply(t, r.req(t, opCreate), &replyBody{Errno: uint32(unix.ENOSPC)})
	r.until(t, func() bool { return r.d.noSpace })
	r.call(t, fCreate, 1, create("b"), unix.ENOSPC)

	// A fresh reading with enough room clears the refusal and allows the create.
	stID = r.issue(t, fStatfs, 1, nil)
	r.reply(t, r.req(t, opStatfs), &replyBody{Statfs: &statfsBody{Bfree: 1 << 21, Ffree: 1 << 20}})
	r.answer(t, stID, 0)
	out = r.call(t, fCreate, 1, create("b"), 0)
	pe = fixture("b", 2, unix.S_IFREG|0644, 0)
	r.reply(t, r.req(t, opCreate), &replyBody{Attrs: &pe.Attrs, Gen: &pe.Gen})
	r.call(t, fRelease, native.Uint64(out), words64(native.Uint64(out[128:])), 0)
}
