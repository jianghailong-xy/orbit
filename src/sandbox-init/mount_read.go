package main

import (
	"slices"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const smallFile = 256 << 10

func (d *mountDaemon) applyGeneration(n *mountNode, g mountGeneration) {
	if g.ID != n.Gen.ID || n.gone {
		return
	}
	if !n.keeps(g, false) {
		d.cache.discard(n)
	} else if g.Settled {
		n.own = false
	}
	if !sameContents(n.Gen, g) {
		n.revision++ // replies asked for under the old contents are dropped
	}
	if n.Gen != g {
		d.cache.changed(n)
	}
	n.createTrunc = false
	n.Gen = g
	n.Attrs.Size, n.Attrs.Mtime, n.Attrs.Ctime = g.Size, g.Mtime, g.Ctime
}

// wrote applies a WRITE's reply (plan A7). The bytes the runner acknowledged are the file's
// contents in that range under the reply's generation, settled or not, so they are kept. What
// was cached before stays only when the file was, right before this write, exactly what the
// cache held (GenBefore): no other change came between.
func (d *mountDaemon) wrote(n *mountNode, b *requestBody, r *replyBody, at time.Time) {
	n.createTrunc = false
	if n.gone || r.GenAfter.ID != n.Gen.ID {
		d.cache.discard(n)
		return
	}
	if !sameContents(n.Gen, r.GenBefore) {
		d.cache.discard(n)
	}
	g := r.GenAfter
	if n.Gen != g {
		d.cache.changed(n)
	}
	n.revision++ // replies asked for before the write describe the file before it
	n.Gen = g
	n.Attrs.Size, n.Attrs.Mtime, n.Attrs.Ctime = g.Size, g.Mtime, g.Ctime
	n.own = !g.Settled
	if !b.Append && r.Count > 0 && int(r.Count) <= len(b.Data) && d.cache.keep(n, b.Offset, b.Data[:r.Count], at) {
		d.stats.writesKept++
	}
}

// underDotGit reports whether n is in the read-only `.git` view at the worktree root.
func underDotGit(n *mountNode) bool {
	for ; n.parent != nil && n.parent.parent != nil; n = n.parent {
	}
	return n.parent != nil && n.Name == ".git"
}

// closeToOpen reports whether reads of n may be answered from the shared cache with no freshness
// bound: an untrusted file in the `.git` view. The runner does not watch it, so no CHANGE would
// tell the cache it moved on; instead every OPEN of it asks the runner for its generation, and a
// different generation discards what the cache held (applyGeneration, cache.update). Bytes kept
// under the generation an OPEN confirmed are then the file's contents for that open. The sandbox
// cannot write `.git`; git replaces the index, HEAD and refs by rename (a new file id), pack and
// object files never change once named, and a write in place moves ctime: each is a new generation.
func closeToOpen(n *mountNode, trusted bool) bool {
	return !trusted && !n.local && underDotGit(n)
}

// gitSeen reports whether a lookup of cp in the `.git` view may be answered from the cache with no
// request: the runner described the child, or listed the whole parent, within the freshness bound
// (§6.3.8), timed from the reply's arrival. A GETATTR of such a node is answered the same way. Git
// lists objects/pack and then looks up each pack five times (.idx, .pack, .keep, .promisor,
// .mtimes) and stats two, a round trip each without this. It is no looser than the kernel's own
// entry cache, which may keep any lookup for t_k, and an OPEN still asks the runner (closeToOpen).
func (d *mountDaemon) gitSeen(parent, child *mountNode, cp mountPath) bool {
	if cp[0] != ".git" || d.cache.trusted(cp) || d.cache.unseen[child] {
		return false
	}
	if child != nil {
		return !child.local && d.recent(child.seenAt)
	}
	return parent.loading == 0 && !parent.partial && d.recent(parent.listedAt)
}

// readChunk takes one READ reply in stream order. What the shared cache cannot keep (an unsettled
// or untrusted file) the handle keeps for its next reads, for at most the freshness bound (A2),
// counted from the reply's arrival: over a link slower than the bound, a chunk timed from its
// request would be stale before the reader got to it, and asked for again.
func (d *mountDaemon) readChunk(h *mountHandle, n *mountNode, revision, off uint64, asked uint32, r *replyBody, shared bool, at time.Time) {
	if n.gone || n.revision != revision || r.Gen.ID != n.Gen.ID {
		d.stats.dropped++
		return
	}
	d.applyGeneration(n, *r.Gen)
	if shared && d.cache.keep(n, off, r.Data, at) {
		return
	}
	if !n.Gen.Settled && !n.own {
		d.stats.notKept++
	}
	if h != nil {
		d.hold(h, off, r.Data, len(r.Data) < int(asked), d.now())
	}
}

type bulkGroup struct {
	names []bulkName
	bytes int
}

func (d *mountDaemon) bulkGroups(n *mountNode) []bulkGroup {
	candidates := []*mountNode{n}
	for name, ch := range n.parent.children {
		if name <= n.Name || ch.Kind != entryServed || ch.Type != objTypeFile || ch.Attrs.Size > smallFile || !ch.Gen.Settled || ch.journalPending > 0 || len(ch.extents) != 0 || !d.cache.trusted(ch.path()) {
			continue
		}
		candidates = append(candidates, ch)
	}
	slices.SortFunc(candidates[1:], func(a, b *mountNode) int { return strings.Compare(a.Name, b.Name) })
	var groups []bulkGroup
	var total int
	for _, ch := range candidates {
		size := int(ch.Attrs.Size)
		if total+size > prefetchBytes {
			break
		}
		if len(groups) == 0 || len(groups[len(groups)-1].names) == maxBulkNames || groups[len(groups)-1].bytes+size > 4<<20 {
			if len(groups) == 4 {
				break
			}
			groups = append(groups, bulkGroup{})
		}
		g := &groups[len(groups)-1]
		g.names = append(g.names, bulkName{Name: ch.Name, Gen: ch.Gen})
		g.bytes += size
		total += size
	}
	return groups
}

func (d *mountDaemon) bulk(k *fuseCall, n *mountNode, off uint64, size uint32) ([]byte, bool, unix.Errno) {
	parent := n.parent
	directory := parent.path()
	var waited *mountRPC
	var data []byte
	var got bool
	at := d.now()
	for i, g := range d.bulkGroups(n) {
		foreground := i == 0
		revisions := make(map[string]uint64, len(g.names))
		for _, bn := range g.names {
			if ch := parent.children[bn.Name]; ch != nil {
				revisions[bn.Name] = ch.revision
			}
		}

		opt := rpcOptions{prefetch: !foreground, reserve: g.bytes, chunk: func(r *replyBody) {
			for _, item := range r.Bulk {
				if item.Outcome != bulkServed {
					continue
				}
				ch := parent.children[item.Name]
				revision, asked := revisions[item.Name]
				if !asked || ch == nil || ch.revision != revision || ch.Gen.ID != item.Gen.ID {
					continue
				}
				d.applyGeneration(ch, item.Gen)
				d.cache.keep(ch, 0, item.Data, at)
				if foreground && ch == n {
					got = true
					start := min(off, uint64(len(item.Data)))
					data = item.Data[start:min(start+uint64(size), uint64(len(item.Data)))]
				}
			}
		}}
		if foreground {
			opt.restart = func() { got = false; data = nil }
		}
		var caller *fuseCall
		if foreground {
			caller = k
		}
		r, e := d.begin(caller, opBulkread, &requestBody{Path: directory, Names: g.names}, opt)
		if e == 0 {
			d.stats.bulkRequests++
			d.stats.bulkNames += uint64(len(g.names))
		}
		if e != 0 {
			if foreground {
				return nil, false, e
			}
			break
		}
		if foreground {
			waited = r
		}
	}
	d.await(k, waited)
	k.rpc = nil
	if !waited.done {
		return nil, false, unix.EIO
	}
	if e := runnerErrno(waited.reply.Errno); e != 0 {
		return nil, false, e
	}
	return data, got, 0
}

// read answers a kernel READ. Only an answer from what the daemon holds needs a fresh view: the
// runner's own answer is current by construction, and bytes asked for less than the freshness
// bound ago hold every runner change older than that bound, so neither waits for a PONG (A1).
// A file in the `.git` view is the exception: what the cache holds is current as of its OPEN
// (closeToOpen), and needs no fresh view.
func (d *mountDaemon) read(k *fuseCall, h *mountHandle, b *requestBody, trusted bool) ([]byte, unix.Errno) {
	n := h.n
	seq := b.Offset == h.nextRead
	h.nextRead = b.Offset + uint64(b.Size)
	c2o := closeToOpen(n, trusted)
	shared := trusted || n.gone || c2o // whether the shared cache may answer
	for {
		if shared && (n.Gen.Settled || n.own) {
			if data, ok, at := d.cache.cached(n, b.Offset, b.Size); ok {
				if c2o || d.recent(at) || d.viewFresh() {
					d.stats.cacheHits++
					if seq {
						d.readAhead(h, b.Offset)
					}
					return data, 0
				}
				if e := d.fresh(k); e != 0 {
					return nil, e
				}
				continue
			}
		}
		if !seq {
			break // the handle's buffer is for a reader that goes on in order
		}
		if data, ok := d.held(h, b.Offset, b.Size); ok {
			d.stats.handleHits++
			d.readAhead(h, b.Offset)
			return data, 0
		}
		r := h.ahead[aheadSlot(b.Offset)]
		if r == nil {
			break
		}
		// A read-ahead is bringing this range: wait for it rather than ask again.
		if e := d.awaitAhead(k, r); e != 0 {
			return nil, e
		}
	}
	if n.gone {
		return nil, unix.ESTALE
	}
	if target := d.pendingJournalSeqFor(n.path(), false); target > 0 {
		if e := d.drainJournal(k, target); e != 0 {
			return nil, e
		}
		if n.gone {
			return nil, unix.ESTALE
		}
		b.Path, b.ID = n.path(), n.Gen.ID
	}
	d.stats.cacheMisses++
	if shared && !c2o && n.Attrs.Size <= smallFile {
		data, ok, e := d.bulk(k, n, b.Offset, b.Size)
		if e != 0 || ok {
			return data, e
		}
	}
	want := b.Size
	// Ask for a whole chunk when what is not wanted now can be kept: in the shared cache, or in
	// the handle for a reader that goes on in order (A2). Otherwise only what the kernel asked.
	if seq || (trusted || c2o) && (n.Gen.Settled || n.own) {
		b.Size = maxReadSize
	}
	revision, off, asked, at := n.revision, b.Offset, b.Size, d.now()
	opt := rpcOptions{chunk: func(r *replyBody) { d.readChunk(h, n, revision, off, asked, r, shared, at) }}
	big := seq && n.Attrs.Size > smallFile
	if big {
		opt.reserve = int(b.Size)
	}
	r, e := d.begin(k, opRead, b, opt)
	if e != 0 {
		return nil, e
	}
	if big {
		h.aheadNext = off + uint64(asked)
		d.readAhead(h, off)
	}
	d.await(k, r)
	k.rpc = nil
	if !r.done {
		return nil, unix.EIO
	}
	reply := r.reply
	if e := runnerErrno(reply.Errno); e != 0 {
		return nil, e
	}
	return reply.Data[:min(len(reply.Data), int(want))], 0
}

// readAhead keeps a sequential reader's next chunks on their way (A9): 1 MiB each, as deep past
// the offset being read as the measured rate allows. They are speculative: never waited for room,
// and left out when there is none.
func (d *mountDaemon) readAhead(h *mountHandle, from uint64) {
	n := h.n
	if n.gone || n.journalPending > 0 || n.Attrs.Size <= smallFile || h.released {
		return
	}
	limit := min(from+uint64(d.aheadDepth()+1)*maxReadSize, n.Attrs.Size)
	if h.aheadNext <= from || h.aheadNext > limit+maxReadSize {
		h.aheadNext = from + maxReadSize // the reader went past it, or jumped
	}
	trusted := d.cache.trusted(n.path()) && !d.cache.unseen[n] || n.local
	shared := trusted || n.gone || closeToOpen(n, trusted)
	for ; h.aheadNext < limit; h.aheadNext += maxReadSize {
		off := h.aheadNext
		if h.ahead[aheadSlot(off)] != nil {
			continue
		}
		if shared && (n.Gen.Settled || n.own) {
			if _, ok, _ := d.cache.cached(n, off, maxReadSize); ok {
				continue
			}
		}
		if _, ok := d.held(h, off, maxReadSize); ok {
			continue
		}
		revision, at := n.revision, d.now()
		var rpc *mountRPC
		opt := rpcOptions{prefetch: true, reserve: maxReadSize,
			finish: func(*replyBody) {
				if h.ahead[aheadSlot(off)] == rpc {
					delete(h.ahead, aheadSlot(off))
				}
			},
			chunk: func(r *replyBody) { d.readChunk(h, n, revision, off, maxReadSize, r, shared, at) }}
		r, e := d.begin(nil, opRead, &requestBody{Path: n.path(), ID: n.Gen.ID, Offset: off, Size: maxReadSize}, opt)
		if e != 0 {
			return
		}
		rpc = r
		if h.ahead == nil {
			h.ahead = make(map[uint64]*mountRPC)
		}
		h.ahead[aheadSlot(off)] = r
	}
}

// aheadSlot names the 1 MiB stretch an offset is in; a reader's read-ahead chunks follow one
// another, so at most one starts in each.
func aheadSlot(off uint64) uint64 { return off / maxReadSize }

// awaitAhead waits for a read-ahead that brings the caller's range, as the caller's own wait.
func (d *mountDaemon) awaitAhead(k *fuseCall, r *mountRPC) unix.Errno {
	t := time.Now()
	for !r.done && !d.ended && !k.interrupted {
		d.cond.Wait()
	}
	k.runner += time.Since(t)
	switch {
	case k.interrupted:
		return unix.EINTR
	case d.ended:
		return unix.EIO
	}
	return 0
}

// heldChunk is a READ reply the shared cache could not keep, held by the handle that asked (A2)
// for its next reads: for at most the freshness bound, and only while the file has not changed
// since (its revision). A file changed on the runner meanwhile may be read up to that bound late,
// as any cached answer may.
type heldChunk struct {
	off      uint64
	data     []byte
	at       time.Time
	revision uint64
	eof      bool // the reply was short: the file ended there
}

const heldChunks = 16

func (d *mountDaemon) hold(h *mountHandle, off uint64, data []byte, eof bool, at time.Time) {
	if h.released {
		return
	}
	d.pruneHeld(h)
	if len(h.held) >= heldChunks || d.heldBytes+int64(len(data)) > d.cache.dataBudget/4 {
		return
	}
	h.held = append(h.held, heldChunk{off: off, data: slices.Clone(data), at: at, revision: h.n.revision, eof: eof})
	d.heldBytes += int64(len(data))
}

func (d *mountDaemon) pruneHeld(h *mountHandle) {
	h.held = slices.DeleteFunc(h.held, func(c heldChunk) bool {
		if c.revision == h.n.revision && d.recent(c.at) {
			return false
		}
		d.heldBytes -= int64(len(c.data))
		return true
	})
}

func (d *mountDaemon) dropHeld(h *mountHandle) {
	for _, c := range h.held {
		d.heldBytes -= int64(len(c.data))
	}
	h.held = nil
}

func (d *mountDaemon) held(h *mountHandle, off uint64, size uint32) ([]byte, bool) {
	if len(h.held) == 0 {
		return nil, false
	}
	d.pruneHeld(h)
	for _, c := range h.held {
		end := c.off + uint64(len(c.data))
		if off < c.off || off > end {
			continue
		}
		if off+uint64(size) <= end {
			return c.data[off-c.off : off-c.off+uint64(size)], true
		}
		if c.eof {
			return c.data[off-c.off:], true
		}
	}
	return nil, false
}

func (d *mountDaemon) recent(at time.Time) bool {
	return !at.IsZero() && d.now().Sub(at) < mountFreshness
}

func (d *mountDaemon) viewFresh() bool {
	return !d.confirmed.IsZero() && d.now().Sub(d.confirmed) < mountFreshness
}
