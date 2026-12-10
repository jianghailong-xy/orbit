package main

import (
	"slices"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

// W4 (fuse-optimization plan §3.4): coalesced and batched operations on top of the W3 journal, used only
// once the runner's enabling DRAIN(0) said it takes batches (contract amendment W4).
//
//   - A new file's CREATE opens a put: the WRITEs and SETATTRs that follow on that file fold into it while
//     it is still in the journal, and it is sent as one BULKWRITE entry (CREATE, data from offset 0, the
//     folded SETATTR), applied by the runner as those requests would be alone.
//   - An UNLINK of a file whose put is still open in the journal, in a directory the daemon knew in full
//     when the file was made, drops both: the runner never sees the temporary file.
//   - Consecutive puts of one directory, and consecutive UNLINKs of one directory, go as one BULKWRITE or
//     BULKUNLINK of up to 256 entries.
//
// A put stays foldable until it is sent, or until any change that is not a put is journalled after it
// (from then on the journal's order is the order the runner applies, as in W3). A put whose file is still
// open is held back for at most putHoldMax, so its writes and its close can fold into it; a partial batch
// waits while another journal request is in flight, so batches form while the link is busy. Neither waits
// while anything is draining the journal or waiting for room in it.

const (
	putHoldMax       = 20 * time.Millisecond
	maxBulkWriteData = 896 << 10 // a BULKWRITE's data, below one message with 256 names beside it
)

// bulkPutState is a put's fold: the BULKWRITE entry it becomes.
type bulkPutState struct {
	entry   bulkPut
	open    bool      // still foldable: not sent, and nothing but puts journalled after it
	times   bool      // a SETATTR folded atime or mtime: a later WRITE would change mtime, so it no longer folds
	absent  bool      // the name was known absent on the runner when made: dropping it with its UNLINK is exact
	created time.Time // when it was journalled, for putHoldMax
}

// newPut opens a put for a new file's journal entry.
func (d *mountDaemon) newPut(e *journalEntry, b *requestBody, absent bool) {
	e.put = &bulkPutState{entry: bulkPut{Name: b.Name, Mode: b.Mode, Exclusive: b.Exclusive, Truncate: b.Truncate},
		open: true, absent: absent, created: time.Now()}
	e.node.put = e
	d.openPuts = append(d.openPuts, e)
}

// foldable returns n's open put, if a change to n may fold into it.
func (d *mountDaemon) foldable(n *mountNode) *journalEntry {
	if !d.batchOps || n == nil || n.put == nil || !n.put.put.open || n.put.dispatched {
		return nil
	}
	return n.put
}

func (d *mountDaemon) closePut(e *journalEntry) {
	if e.put == nil || !e.put.open {
		return
	}
	e.put.open = false
	if e.node != nil && e.node.put == e {
		e.node.put = nil
	}
	if i := slices.Index(d.openPuts, e); i >= 0 {
		d.openPuts = slices.Delete(d.openPuts, i, i+1)
	}
}

// sealPuts closes every open put: a change that is not a put is being journalled after them.
func (d *mountDaemon) sealPuts() {
	for _, e := range d.openPuts {
		e.put.open = false
		if e.node != nil && e.node.put == e {
			e.node.put = nil
		}
	}
	d.openPuts = d.openPuts[:0]
}

// foldWrite puts a WRITE's bytes into n's open put; false when it cannot (the file would pass 256 KiB,
// or a time was set), and then the put is closed so the WRITE is journalled after it.
func (d *mountDaemon) foldWrite(n *mountNode, b *requestBody, charge, grow int64) bool {
	e := d.foldable(n)
	if e == nil {
		return false
	}
	p := e.put
	off := b.Offset
	if b.Append {
		off = uint64(len(p.entry.Data))
	}
	end := off + uint64(len(b.Data))
	if p.times || end > maxBulkWriteFile {
		d.closePut(e)
		return false
	}
	if end > uint64(len(p.entry.Data)) {
		p.entry.Data = append(p.entry.Data, make([]byte, end-uint64(len(p.entry.Data)))...)
	}
	copy(p.entry.Data[off:], b.Data)
	d.chargeFold(e, charge, grow)
	d.stats.folds++
	return true
}

// foldSetattr folds a SETATTR into n's open put: a size becomes the data's length, a mode and times
// travel with the entry. False when it cannot (a size over 256 KiB).
func (d *mountDaemon) foldSetattr(n *mountNode, b *requestBody, grow int64) bool {
	e := d.foldable(n)
	if e == nil {
		return false
	}
	p := e.put
	if b.Valid&setattrSize != 0 {
		if b.SetSize > maxBulkWriteFile {
			d.closePut(e)
			return false
		}
		if size := int(b.SetSize); size <= len(p.entry.Data) {
			p.entry.Data = p.entry.Data[:size]
		} else {
			p.entry.Data = append(p.entry.Data, make([]byte, size-len(p.entry.Data))...)
		}
	}
	if b.Valid&setattrMode != 0 {
		p.entry.Valid |= setattrMode
		p.entry.SetMode = b.SetMode
	}
	if b.Valid&setattrAtime != 0 {
		p.entry.Valid |= setattrAtime
		p.entry.AtimeKind, p.entry.Atime = b.AtimeKind, b.Atime
		p.times = true
	}
	if b.Valid&setattrMtime != 0 {
		p.entry.Valid |= setattrMtime
		p.entry.MtimeKind, p.entry.Mtime = b.MtimeKind, b.Mtime
		p.times = true
	}
	d.chargeFold(e, 0, grow)
	d.stats.folds++
	return true
}

func (d *mountDaemon) chargeFold(e *journalEntry, charge, grow int64) {
	e.bytes += charge
	e.growBytes += grow
	d.journalBytes += charge
	d.journalGrowBytes += grow
}

// dropPut takes a put out of the journal unsent, with everything folded into it: its file was unlinked
// before it left. False when the pair must cross (the put is closed, or the runner may hold the name).
func (d *mountDaemon) dropPut(n *mountNode) bool {
	e := d.foldable(n)
	if e == nil || !e.put.absent || n.journalPending != 1 {
		return false
	}
	d.closePut(e)
	i := slices.Index(d.journal, e)
	if i < d.journalNext {
		return false // cannot happen: an open put is never sent
	}
	d.journal = slices.Delete(d.journal, i, i+1)
	e.done = true
	d.ledger.applied(e.jseq) // nothing of it is left to apply
	if len(d.journal) == 0 {
		d.journal = nil
		d.ledger.empty()
	}
	d.ledger.flush()
	d.unaccount(e)
	d.stats.putsDropped++
	d.checkDrains()
	d.cond.Broadcast()
	return true
}

// putHeld says whether the pump leaves e where it is for now: an open put whose file is still open, for at
// most putHoldMax, while nothing waits on the journal.
func (d *mountDaemon) putHeld(e *journalEntry) bool {
	return e.put != nil && e.put.open && e.node != nil && e.node.open > 0 && !d.urgentJournal() &&
		time.Since(e.put.created) < putHoldMax
}

// urgentJournal says whether something waits on the journal: a drain (fsync, a command's end, unmount),
// a caller waiting for room in it, or a read waiting for a change to reach the runner.
func (d *mountDaemon) urgentJournal() bool {
	return d.journalWaiters > 0 || len(d.pendingDrains) > 0 || !d.drainUntil.IsZero()
}

// armHold makes sure the pump runs again when the put at the head of the journal stops being held.
func (d *mountDaemon) armHold(e *journalEntry) {
	if d.holdTimer != nil {
		return
	}
	wait := putHoldMax - time.Since(e.put.created)
	d.holdTimer = time.AfterFunc(max(wait, time.Millisecond), func() {
		d.mu.Lock()
		defer d.mu.Unlock()
		d.holdTimer = nil
		d.pumpJournal()
	})
}

type batchKind int

const (
	batchNone batchKind = iota
	batchPut
	batchUnlink
)

func (d *mountDaemon) batchKindOf(e *journalEntry) batchKind {
	switch {
	case !d.batchOps:
		return batchNone
	case e.put != nil:
		return batchPut
	case e.msg.Op == opUnlink:
		return batchUnlink
	}
	return batchNone
}

func batchDir(e *journalEntry) string {
	return strings.Join(e.msg.Body.(*requestBody).Parent, "/")
}

// collectRun gathers the batch that starts at the journal's next entry: the entries of its kind and
// directory that follow it, up to 256 and maxBulkWriteData. ended says the run cannot grow: it is full,
// or a different entry follows it.
func (d *mountDaemon) collectRun(kind batchKind) (run []*journalEntry, ended bool) {
	dir := batchDir(d.journal[d.journalNext])
	data := 0
	for i := d.journalNext; i < len(d.journal); i++ {
		e := d.journal[i]
		if d.batchKindOf(e) != kind || batchDir(e) != dir {
			return run, true
		}
		if len(run) == maxBulkNames {
			return run, true
		}
		if kind == batchPut {
			if d.putHeld(e) {
				d.armHold(e)
				return run, false
			}
			if len(run) > 0 && data+len(e.put.entry.Data) > maxBulkWriteData {
				return run, true
			}
			data += len(e.put.entry.Data)
		}
		run = append(run, e)
	}
	return run, len(run) == maxBulkNames
}

// pumpBatch sends the batch at the journal's next entry, or says why it waits.
func (d *mountDaemon) pumpBatch(kind batchKind) bool {
	run, ended := d.collectRun(kind)
	if len(run) == 0 {
		return false // the put at the head is held
	}
	if !ended && d.journalInFlight > 0 && !d.urgentJournal() {
		return false // a partial batch waits for the one in flight to come back, and grows meanwhile
	}
	if kind == batchUnlink && len(run) == 1 {
		if !d.canDispatchJournal(run[0]) {
			return false
		}
		d.dispatchJournalEntry(run[0])
		d.journalNext++
		return true
	}
	dir := slices.Clone(run[0].msg.Body.(*requestBody).Parent)
	body := &requestBody{Path: dir}
	op := uint16(opBulkunlink)
	if kind == batchPut {
		op = opBulkwrite
		for _, e := range run {
			body.Puts = append(body.Puts, e.put.entry)
		}
	} else {
		for _, e := range run {
			b := e.msg.Body.(*requestBody)
			body.Unlinks = append(body.Unlinks, bulkUnlink{Name: b.Name, ID: b.ID})
		}
	}
	msg := mountMessage{Type: msgTypeRequest, Op: op, Body: body}
	if !d.canDispatchJournal(&journalEntry{msg: msg}) {
		return false
	}
	id := d.nextID
	d.nextID++
	msg.ID = id
	r := &mountRPC{msg: msg, at: time.Now(), batch: run}
	for _, e := range run {
		d.closePut(e)
		e.dispatched, e.rpc = true, r
		d.ledger.dispatched(e.jseq, id)
	}
	d.reqs[id] = r
	d.window = append(d.window, id)
	d.unanswered[id] = true
	d.journalInFlight++
	d.stats.batches++
	d.send(r.msg)
	d.journalNext += len(run)
	return true
}

// finishJournalBatch runs under d.mu when a batch's REPLY arrives: each entry gets its own result, as a
// single request's reply. A top-level errno (the batch was not run) stands for every entry.
func (d *mountDaemon) finishJournalBatch(r *mountRPC, reply *replyBody) {
	d.retire(r.msg.ID)
	d.journalInFlight--
	for i, e := range r.batch {
		sub := &replyBody{Errno: reply.Errno}
		if reply.Errno == 0 {
			if i < len(reply.Results) {
				res := reply.Results[i]
				sub.Errno, sub.Attrs, sub.Gen = res.Errno, res.Attrs, res.Gen
			} else {
				sub.Errno = uint32(unix.EIO)
			}
		}
		d.finishEntryLocked(e, sub)
	}
	d.afterJournalReply()
}

// putReply is a put's onReply: what a CREATE's and its WRITEs' replies would have done together.
func (d *mountDaemon) putReply(child *mountNode) func(*replyBody) {
	return func(r *replyBody) {
		if r.Errno != 0 {
			d.recordNodeError(child, runnerErrno(r.Errno))
			if !child.gone {
				d.cache.remove(child)
			}
			return
		}
		if child.gone || r.Attrs == nil || r.Gen == nil {
			return
		}
		if child.Gen.ID == (mountFileID{}) {
			child.Gen.ID = r.Gen.ID
			d.cache.indexAlias(child)
		}
		if child.journalPending == 0 {
			if child.Attrs.Size != r.Attrs.Size {
				d.cache.discard(child)
			}
			child.Attrs, child.Gen = *r.Attrs, *r.Gen
			child.own = !r.Gen.Settled && len(child.extents) > 0
			d.cache.changed(child)
		}
	}
}
