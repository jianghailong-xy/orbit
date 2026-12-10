package main

import (
	"slices"
	"strings"

	"golang.org/x/sys/unix"
)

const smallFile = 256 << 10

func (d *mountDaemon) applyGeneration(n *mountNode, g mountGeneration) {
	if g.ID != n.Gen.ID || n.gone {
		return
	}
	if n.Gen != g || !g.Settled {
		d.cache.discard(n)
	}
	if n.Gen != g {
		n.revision++
		d.cache.changed(n)
	}
	n.createTrunc = false
	n.Gen = g
	n.Attrs.Size, n.Attrs.Mtime, n.Attrs.Ctime = g.Size, g.Mtime, g.Ctime
}

// Cache at most a window of a large file, even when the overall contents budget is larger.
func (d *mountDaemon) readChunk(n *mountNode, revision, off uint64, r *replyBody) {
	if n.gone || n.revision != revision || r.Gen.ID != n.Gen.ID {
		d.stats.dropped++
		return
	}
	d.applyGeneration(n, *r.Gen)
	if !n.Gen.Settled {
		d.stats.notKept++
	}
	for base, el := range n.extents {
		if n.Gen.Size > prefetchBytes && (base > off && base-off >= prefetchBytes || base < off && off-base >= prefetchBytes) {
			d.cache.dropExtent(el)
		}
	}
	d.cache.keep(n, off, r.Data)
}

type bulkGroup struct {
	names []bulkName
	bytes int
}

func (d *mountDaemon) bulkGroups(n *mountNode) []bulkGroup {
	candidates := []*mountNode{n}
	for name, ch := range n.parent.children {
		if name <= n.Name || ch.Kind != entryServed || ch.Type != objTypeFile || ch.Attrs.Size > smallFile || !ch.Gen.Settled || len(ch.extents) != 0 || !d.cache.trusted(ch.path()) {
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
				d.cache.keep(ch, 0, item.Data)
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

func (d *mountDaemon) read(k *fuseCall, h *mountHandle, b *requestBody, trusted bool) ([]byte, unix.Errno) {
	n := h.n
	seq := b.Offset == h.nextRead
	h.nextRead = b.Offset + uint64(b.Size)
	if !trusted && !n.gone {
		d.stats.cacheMisses++ // an untrusted file is always read from the runner
	}
	if trusted || n.gone {
		if n.Gen.Settled {
			if data, ok := d.cache.cached(n, b.Offset, b.Size); ok {
				d.stats.cacheHits++
				return data, 0
			}
		}
		if n.gone {
			return nil, unix.ESTALE
		}
		d.stats.cacheMisses++
		if n.Attrs.Size <= smallFile {
			data, ok, e := d.bulk(k, n, b.Offset, b.Size)
			if e != 0 || ok {
				return data, e
			}
		}
	}
	if n.gone {
		return nil, unix.ESTALE
	}
	want := b.Size
	if trusted {
		b.Size = maxReadSize
	}
	revision := n.revision
	opt := rpcOptions{chunk: func(r *replyBody) { d.readChunk(n, revision, b.Offset, r) }}
	if trusted && seq && n.Attrs.Size > smallFile {
		opt.reserve = int(b.Size)
	}
	r, e := d.begin(k, opRead, b, opt)
	if e != 0 {
		return nil, e
	}
	if opt.reserve != 0 {
		for i := 1; i <= 3 && h.ahead < 3; i++ {
			off := b.Offset + uint64(i)*maxReadSize
			if off <= b.Offset || off >= n.Attrs.Size {
				break
			}
			if n.extents[off] != nil {
				continue
			}
			ahead := *b
			ahead.Offset = off
			opt := rpcOptions{prefetch: true, reserve: maxReadSize, finish: func(*replyBody) { h.ahead-- }, chunk: func(r *replyBody) { d.readChunk(n, revision, off, r) }}
			_, e := d.begin(nil, opRead, &ahead, opt)
			if e != 0 {
				break
			}
			h.ahead++
		}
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
