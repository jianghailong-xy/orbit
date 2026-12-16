package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/sys/unix"
)

// linux/fuse.h, ABI 7.31. The kernel supplies one full request per read and expects one write per
// reply. Using the handed-in descriptor here also lets the race specs drive exactly this interface.
const (
	fLookup      = 1
	fForget      = 2
	fGetattr     = 3
	fSetattr     = 4
	fReadlink    = 5
	fSymlink     = 6
	fMknod       = 8
	fMkdir       = 9
	fUnlink      = 10
	fRmdir       = 11
	fRename      = 12
	fLink        = 13
	fOpen        = 14
	fRead        = 15
	fWrite       = 16
	fStatfs      = 17
	fRelease     = 18
	fFsync       = 20
	fSetxattr    = 21
	fGetxattr    = 22
	fListxattr   = 23
	fRemovexattr = 24
	fFlush       = 25
	fInit        = 26
	fOpendir     = 27
	fReaddir     = 28
	fReleasedir  = 29
	fFsyncdir    = 30
	fAccess      = 34
	fCreate      = 35
	fInterrupt   = 36
	fDestroy     = 38
	fIoctl       = 39
	fNotifyReply = 41
	fBatchForget = 42
	fFallocate   = 43
	fRename2     = 45
)

const disableFuseOpcode unix.Errno = 1 << 16

var native = binary.NativeEndian

func fuseNames(b []byte, count int) ([]string, unix.Errno) {
	var names []string
	for range count {
		name, rest, found := bytes.Cut(b, []byte{0})
		if !found || len(name) == 0 {
			return nil, unix.EINVAL
		}
		names = append(names, string(name))
		b = rest
	}
	if len(b) != 0 {
		return nil, unix.EINVAL
	}
	return names, 0
}

func childPath(parent mountPath, name string) (mountPath, unix.Errno) {
	if len(parent) >= maxPathParts || len(name) > 255 {
		return nil, unix.ENAMETOOLONG
	}
	if !utf8.ValidString(name) || checkComponent(name) != nil {
		return nil, unix.EINVAL
	}
	return append(slices.Clone(parent), name), 0
}

type mountHandle struct {
	n          *mountNode
	append     bool
	released   bool
	dir        []dirName
	nextRead   uint64
	aheadNext  uint64               // where this reader's read-ahead goes on from
	ahead      map[uint64]*mountRPC // read-ahead in flight, by aheadSlot
	held       []heldChunk          // replies only this handle may use (mount_read.go)
	dirBytes   int64
	pendingErr unix.Errno // runner refusal errno to surface on close (FLUSH) or fsync
}

type dirName struct {
	name string
	ino  uint64
	typ  uint32
}

func (d *mountDaemon) newHandle(n *mountNode, flags uint32) (uint64, []byte) {
	d.nextHandle++
	n.open++
	d.cache.nodes[n.ino] = n
	d.handles[d.nextHandle] = &mountHandle{n: n, append: flags&unix.O_APPEND != 0}
	b := make([]byte, 16)
	native.PutUint64(b, d.nextHandle)
	return d.nextHandle, b
}

func (d *mountDaemon) release(fh uint64) {
	h := d.handles[fh]
	if h == nil {
		return
	}
	h.n.open--
	h.released = true
	if h.n.open == 0 && h.n.put != nil {
		defer d.pumpJournal() // a put held while its file was open may go now (W4)
	}
	d.dropHeld(h)
	d.cache.treeBytes -= h.dirBytes
	delete(d.handles, fh)
	d.cache.collect(h.n)
}

func (n *mountNode) statIno() uint64 {
	if !n.pinIno && n.Gen.ID.Ino != 0 {
		return n.Gen.ID.Ino
	}
	return n.ino
}

func fuseAttr(n *mountNode) []byte {
	a := n.Attrs
	b := make([]byte, 88)
	for i, v := range []uint64{n.statIno(), a.Size, (a.Size + 511) / 512} {
		native.PutUint64(b[8*i:], v)
	}
	for i, ns := range []int64{a.Atime, a.Mtime, a.Ctime} {
		t := time.Unix(0, ns)
		native.PutUint64(b[24+8*i:], uint64(t.Unix()))
		native.PutUint32(b[48+4*i:], uint32(t.Nanosecond()))
	}
	native.PutUint32(b[60:], a.Mode)
	native.PutUint32(b[64:], a.Nlink)
	native.PutUint32(b[80:], 4096)
	return b
}

// localEntryValid is how long the kernel may keep the name of a local directory, or of a directory above one, before
// it asks again. A local directory is the mountpoint of its bind, and gVisor unmounts whatever is mounted on or below a
// FUSE name whose revalidation fails, including a LOOKUP abandoned because the walking thread was killed; the
// directory then shows the daemon's empty placeholder, which refuses writes with EBUSY. These nodes keep their
// identity for the whole mount (mountCache.vacate), so the kernel never needs to ask, and a name it never revalidates
// cannot fail.
const localEntryValid = 365 * 24 * time.Hour

func (d *mountDaemon) attributes(n *mountNode, entry bool) []byte {
	tk := time.Duration(d.open.Tk) * time.Millisecond
	n.kernelUntil = d.now().Add(tk)
	sec, ns := uint64(tk/time.Second), uint32(tk%time.Second)
	if !entry {
		b := make([]byte, 16, 104)
		native.PutUint64(b, sec)
		native.PutUint32(b[8:], ns)
		return append(b, fuseAttr(n)...)
	}
	n.refs++
	d.cache.nodes[n.ino] = n
	entrySec, entryNs := sec, ns
	if n.local || n.localParent {
		entrySec, entryNs = uint64(localEntryValid/time.Second), 0
	}
	b := make([]byte, 40, 128)
	native.PutUint64(b, n.ino)
	native.PutUint64(b[8:], 1)
	native.PutUint64(b[16:], entrySec)
	native.PutUint64(b[24:], sec)
	native.PutUint32(b[32:], entryNs)
	native.PutUint32(b[36:], ns)
	return append(b, fuseAttr(n)...)
}

func (d *mountDaemon) forget(ino, count uint64) {
	if n := d.cache.nodes[ino]; n != nil {
		n.refs -= min(count, n.refs)
		if n.refs == 0 {
			n.kernelUntil = time.Time{}
			delete(d.cache.invalidated, n)
		}
		d.cache.collect(n)
	}
}

func kernelReply(w io.Writer, id uint64, b []byte, e unix.Errno) error {
	switch e {
	case disableFuseOpcode:
		e = unix.ENOSYS
	case unix.ENOSYS:
		e = unix.EIO
	}
	if e != 0 {
		b = nil
	}
	out := make([]byte, 16+len(b))
	native.PutUint32(out, uint32(len(out)))
	native.PutUint32(out[4:], uint32(-int32(e)))
	native.PutUint64(out[8:], id)
	copy(out[16:], b)
	_, err := w.Write(out)
	return err
}

func (d *mountDaemon) canReadFuse() bool {
	if len(d.active) >= 64 {
		return false
	}
	writes, waiting, waitingWrites := 0, 0, 0
	for _, k := range d.active {
		if k.op == fWrite {
			writes++
		}
		if k.rpc == nil || k.rpc.done {
			waiting++
			if k.op == fWrite {
				waitingWrites++
			}
		}
	}
	return waiting < 32 && waitingWrites < 8 && writes < 16
}

func (d *mountDaemon) serveFuse(dev *os.File) {
	buf := make([]byte, maxReadSize+4096)
	for {
		d.mu.Lock()
		for !d.ended && !d.canReadFuse() {
			d.cond.Wait()
		}
		ended := d.ended
		d.mu.Unlock()
		if ended {
			return
		}
		n, err := dev.Read(buf)
		if errors.Is(err, unix.EINTR) || errors.Is(err, unix.ENOENT) {
			continue
		}
		d.mu.Lock()
		if err != nil || n < 40 || int(native.Uint32(buf)) != n {
			d.endLocked(2, "The kernel closed the worktree mount.")
			d.mu.Unlock()
			return
		}
		k := &fuseCall{op: native.Uint32(buf[4:]), unique: native.Uint64(buf[8:]), start: time.Now()}
		ino := native.Uint64(buf[16:])
		p := buf[40:n]
		switch k.op {
		case fForget:
			if len(p) >= 8 {
				d.forget(ino, native.Uint64(p))
			}
		case fBatchForget:
			if len(p) >= 8 && uint64(native.Uint32(p))*16 == uint64(len(p)-8) {
				for i := 8; i < len(p); i += 16 {
					d.forget(native.Uint64(p[i:]), native.Uint64(p[i+8:]))
				}
			}
		case fInterrupt:
			if len(p) >= 8 {
				if call := d.active[native.Uint64(p)]; call != nil {
					d.interrupt(call)
				} else {
					_ = kernelReply(dev, k.unique, nil, unix.EAGAIN)
				}
			}
		case fNotifyReply:
		case fDestroy:
			_ = kernelReply(dev, k.unique, nil, 0)
			d.endLocked(1, "The kernel detached the worktree.")
		default:
			if d.ended {
				_ = kernelReply(dev, k.unique, nil, unix.EIO)
				d.mu.Unlock()
				return
			}
			d.active[k.unique] = k
			go d.kernelCall(dev, k, ino, slices.Clone(p), d.dispatch)
		}
		d.mu.Unlock()
	}
}

func (d *mountDaemon) kernelCall(dev io.Writer, k *fuseCall, ino uint64, p []byte, handle func(*fuseCall, uint64, []byte) ([]byte, unix.Errno)) {
	d.mu.Lock()
	defer d.mu.Unlock()
	b, e := handle(k, ino, p)
	err := kernelReply(dev, k.unique, b, e)
	d.stats.called(k)
	for _, id := range k.mutations {
		d.retire(id)
	}
	delete(d.active, k.unique)
	if err != nil && !errors.Is(err, unix.ENOENT) {
		d.endLocked(2, "The kernel stopped accepting mount replies.")
	}
	d.cond.Broadcast()
}

func (d *mountDaemon) dispatch(k *fuseCall, ino uint64, p []byte) ([]byte, unix.Errno) {
	if d.ended || !d.drainUntil.IsZero() {
		return nil, unix.EIO
	}
	rootViewFresh := !d.confirmed.IsZero() && d.now().Sub(d.confirmed) < mountFreshness
	rootGetattrCached := k.op == fGetattr && ino == d.cache.root.ino && !rootViewFresh
	switch k.op {
	case fInit:
		if len(p) < 16 || native.Uint32(p) != 7 || native.Uint32(p[4:]) < 23 {
			return nil, unix.EPROTO
		}
		b := make([]byte, 64)
		native.PutUint32(b, 7)
		native.PutUint32(b[4:], min(native.Uint32(p[4:]), 31))
		native.PutUint32(b[8:], min(native.Uint32(p[8:]), maxReadSize))
		const caps = 1<<3 | 1<<5 | 1<<22 // ATOMIC_O_TRUNC, BIG_WRITES, MAX_PAGES
		native.PutUint32(b[12:], native.Uint32(p[12:])&caps)
		native.PutUint16(b[16:], 32)
		native.PutUint16(b[18:], 24)
		native.PutUint32(b[20:], d.open.MaxWrite)
		native.PutUint32(b[24:], 1)
		native.PutUint16(b[28:], uint16((int(d.open.MaxWrite)+os.Getpagesize()-1)/os.Getpagesize()))
		return b, 0
	case fSetxattr, fGetxattr, fListxattr, fRemovexattr, fFallocate:
		return nil, unix.EOPNOTSUPP
	case fIoctl:
		return nil, unix.ENOTTY
	case fLink:
		return nil, unix.EPERM
	case fFlush:
		if len(p) >= 8 {
			if e := d.takeHandleError(native.Uint64(p)); e != 0 {
				return nil, e
			}
		}
		return nil, 0
	case fRelease, fReleasedir:
		if len(p) < 8 {
			return nil, unix.EIO
		}
		d.release(native.Uint64(p))
		return nil, 0
	case fRead: // waits for freshness only to answer from what the daemon holds (mount_read.go)
	case fLookup, fGetattr, fReadlink, fAccess, fOpendir, fReaddir, fOpen, fStatfs:
		if !rootGetattrCached {
			if e := d.fresh(k); e != 0 {
				return nil, e
			}
		}
	case fSetattr:
		if !d.writeBehind {
			if e := d.fresh(k); e != 0 {
				return nil, e
			}
		}
	case fWrite, fFsync, fFsyncdir, fCreate, fMknod, fMkdir, fSymlink, fUnlink, fRmdir, fRename, fRename2:
	default:
		return nil, disableFuseOpcode // only the deliberately unsupported opcodes switch off
	}
	n := d.cache.nodes[ino]
	if n == nil {
		return nil, unix.ESTALE
	}
	if n.gone && k.op != fRead && k.op != fFsync && k.op != fFsyncdir {
		return nil, unix.ESTALE
	}
	path := n.path()
	trusted := d.cache.trusted(path) && !d.cache.unseen[n] || n.local
	if n.Kind == entryRefused && trusted {
		return nil, runnerErrno(n.Errno)
	}
	b := &requestBody{Path: path, ID: n.Gen.ID}
	switch k.op {
	case fLookup:
		names, e := fuseNames(p, 1)
		if e != 0 {
			return nil, e
		}
		cp, e := childPath(path, names[0])
		if e != 0 {
			return nil, e
		}
		child, e := d.lookup(k, n, cp)
		if e != 0 {
			return nil, e
		}
		return d.attributes(child, true), 0
	case fGetattr, fAccess:
		if k.op == fAccess && d.accessEnosys {
			return nil, disableFuseOpcode
		}
		if !trusted && !rootGetattrCached && !(closeToOpen(n, trusted) && d.recent(n.seenAt)) {
			_, e := d.attrsRequest(k, opGetattr, b, n)
			if e != 0 {
				return nil, e
			}
		}
		if n.gone {
			return nil, unix.ESTALE
		}
		if k.op == fGetattr {
			return d.attributes(n, false), 0
		}
		if len(p) < 4 {
			return nil, unix.EIO
		}
		mask := native.Uint32(p)
		if mask&unix.W_OK != 0 && (d.open.Mode == 2 || d.refused) {
			return nil, unix.EROFS
		}
		if mask&unix.X_OK != 0 && n.Type != objTypeDir && n.Attrs.Mode&0111 == 0 {
			return nil, unix.EACCES
		}
		return nil, 0
	case fReadlink:
		if !trusted {
			if target := d.pendingJournalSeqFor(path, false); target > 0 {
				if e := d.drainJournal(k, target); e != 0 {
					return nil, e
				}
				if n.gone {
					return nil, unix.ESTALE
				}
				b.Path, b.ID = n.path(), n.Gen.ID
			}
			r, e := d.request(k, opReadlink, b, rpcOptions{})
			if e != 0 {
				return nil, e
			}
			return []byte(r.Target), 0
		}
		return []byte(n.Target), 0
	case fOpen:
		if len(p) < 8 {
			return nil, unix.EIO
		}
		flags := native.Uint32(p)
		if (flags&(unix.O_ACCMODE|unix.O_TRUNC)) != 0 && (d.open.Mode == 2 || d.refused) {
			return nil, unix.EROFS
		}
		b.OpenTruncate = flags&unix.O_TRUNC != 0
		if b.OpenTruncate && d.writeBehind && trusted {
			return d.writeBehindOpenTruncate(k, n, b, flags)
		}
		if b.OpenTruncate || !trusted {
			if _, e := d.attrsRequest(k, opOpen, b, n); e != 0 {
				return nil, e
			}
		}
		if n.gone {
			return nil, unix.ESTALE
		}
		_, out := d.newHandle(n, flags)
		return out, 0
	case fOpendir, fReaddir:
		return d.directory(k, n, p)
	case fRead, fWrite, fFsync, fFsyncdir:
		if len(p) < 8 {
			return nil, unix.EIO
		}
		h := d.handles[native.Uint64(p)]
		if h == nil || h.n != n {
			return nil, unix.EBADF
		}
		if k.op == fFsync || k.op == fFsyncdir {
			if len(p) < 12 {
				return nil, unix.EIO
			}
			b.Datasync = native.Uint32(p[8:])&1 != 0
			op := uint16(opFsync)
			if k.op == fFsyncdir {
				op = opFsyncdir
			}
			if n.local {
				return nil, 0
			}
			if d.writeBehind {
				if e := d.drainJournal(k, d.journalSeq); e != 0 {
					return nil, e
				}
				if e := d.takeHandleError(native.Uint64(p)); e != 0 {
					return nil, e
				}
				if n.gone {
					return nil, unix.ESTALE
				}
				b.Path, b.ID = n.path(), n.Gen.ID
			} else if n.gone {
				return nil, unix.ESTALE
			}
			_, e := d.request(k, op, b, rpcOptions{})
			return nil, e
		}
		if len(p) < 40 {
			return nil, unix.EIO
		}
		b.Offset, b.Size = native.Uint64(p[8:]), native.Uint32(p[16:])
		if b.Size > maxReadSize {
			return nil, unix.EIO
		}
		if k.op == fRead {
			return d.read(k, h, b, trusted)
		}
		if len(p)-40 != int(b.Size) || b.Size > d.open.MaxWrite {
			return nil, unix.EIO
		}
		b.Data, b.Append = p[40:], h.append
		if d.writeBehind {
			return d.writeBehindWrite(k, h, b)
		}
		at := d.now()
		r, e := d.request(k, opWrite, b, rpcOptions{chunk: func(r *replyBody) { d.wrote(n, b, r, at) }})
		if e != 0 {
			return nil, e
		}
		if r.Count > b.Size {
			return nil, unix.EIO
		}
		out := make([]byte, 8)
		native.PutUint32(out, r.Count)
		return out, 0
	case fStatfs:
		if d.statfs == nil || d.now().Sub(d.statfsAt) >= 5*time.Second {
			_, e := d.request(k, opStatfs, &requestBody{}, rpcOptions{chunk: func(r *replyBody) { d.statfs, d.statfsAt = r.Statfs, d.now() }})
			if e != 0 {
				return nil, e
			}
		}
		s := *d.statfs
		if d.writeBehind {
			usedBlocks := uint64(max(d.journalGrowBytes+d.journalNewEntries*4096, 0)+4095) / 4096
			if usedBlocks >= s.Bfree {
				s.Bfree = 0
			} else {
				s.Bfree -= usedBlocks
			}
			if usedFiles := uint64(max(d.journalNewEntries, 0)); usedFiles >= s.Ffree {
				s.Ffree = 0
			} else {
				s.Ffree -= usedFiles
			}
		}
		out := make([]byte, 80)
		for i, v := range []uint64{s.Blocks, s.Bfree, s.Bfree, s.Files, s.Ffree} {
			native.PutUint64(out[8*i:], v)
		}
		native.PutUint32(out[40:], 4096)
		native.PutUint32(out[44:], s.Namelen)
		native.PutUint32(out[48:], 4096)
		return out, 0
	case fSetattr:
		return d.setattr(k, n, p)
	default:
		return d.namedMutation(k, n, p)
	}
}

func (d *mountDaemon) attrsRequest(k *fuseCall, op uint16, b *requestBody, n *mountNode) (*replyBody, unix.Errno) {
	if target := d.pendingJournalSeqFor(b.Path, false); target > 0 {
		if e := d.drainJournal(k, target); e != 0 {
			return nil, e
		}
		if n.gone {
			return nil, unix.ESTALE
		}
		b.Path, b.ID = n.path(), n.Gen.ID
	}
	n.createTrunc = false
	r, e := d.request(k, op, b, rpcOptions{chunk: func(r *replyBody) {
		if !n.gone {
			entry := n.mountProtoEntry
			entry.Attrs, entry.Gen = *r.Attrs, *r.Gen
			if c := d.cache.put(b.Path, entry, op == opOpen && b.OpenTruncate, false); c != nil {
				c.seenAt = d.now()
			}
		}
	}})
	if e != 0 {
		// The runner no longer knows the file as the cache does: neither the node nor a listing of
		// its parent may answer the next lookup (gitSeen).
		n.seenAt = time.Time{}
		if n.parent != nil {
			n.parent.listedAt = time.Time{}
		}
	}
	return r, e
}

func (d *mountDaemon) remoteLookup(k *fuseCall, p mountPath) (*mountNode, unix.Errno) {
	if target := d.pendingJournalSeqFor(p, false); target > 0 {
		if e := d.drainJournal(k, target); e != 0 {
			return nil, e
		}
	}
	var n *mountNode
	_, e := d.request(k, opLookup, &requestBody{Parent: p[:len(p)-1], Name: p[len(p)-1]}, rpcOptions{chunk: func(r *replyBody) {
		if n = d.cache.put(p, *r.Entry, false, false); n != nil {
			n.seenAt = d.now()
		}
	}, finish: func(r *replyBody) {
		if n := d.cache.find(p); r.Errno == uint32(unix.ENOENT) && n != nil && !n.local && !n.localParent {
			d.cache.remove(n)
		}
	}})
	if e != 0 {
		return nil, e
	}
	if n == nil {
		return nil, unix.ENOMEM
	}
	if n.gone {
		return nil, unix.ESTALE
	}
	if n.Kind == entryRefused {
		return nil, runnerErrno(n.Errno)
	}
	return n, 0
}

func (d *mountDaemon) lookup(k *fuseCall, parent *mountNode, cp mountPath) (*mountNode, unix.Errno) {
	name := cp[len(cp)-1]
	child := parent.children[name]
	switch {
	case parent.local:
		return nil, unix.ENOENT
	case child != nil && (child.local || child.localParent):
	case d.gitSeen(parent, child, cp):
	case !d.cache.trusted(cp) || d.cache.unseen[child]:
		var e unix.Errno
		child, e = d.remoteLookup(k, cp)
		if e != 0 {
			return nil, e
		}
	case parent.loading > 0 || parent.partial || (!d.cache.complete && !parent.listed):
		if e := d.loadDir(k, parent, nil); e != 0 {
			return nil, e
		}
		child = parent.children[name]
		if child == nil && parent.partial {
			return d.remoteLookup(k, cp)
		}
	}
	d.cache.touch(parent)
	if child == nil || child.gone {
		return nil, unix.ENOENT
	}
	if child.Kind == entryRefused {
		return nil, runnerErrno(child.Errno)
	}
	return child, 0
}

func (d *mountDaemon) loadDir(k *fuseCall, n *mountNode, listing *mountHandle) unix.Errno {
	if n.local {
		return 0
	}
	if target := d.pendingJournalSeqFor(n.path(), true); target > 0 {
		if e := d.drainJournal(k, target); e != 0 {
			return e
		}
		if n.gone {
			return unix.ESTALE
		}
	}
	// Concurrent name lookups can use the same LISTDIR, including its final chunk.
	if listing == nil && n.loading > 0 {
		for n.loading > 0 && !d.ended && !k.interrupted {
			d.cond.Wait()
		}
		if d.ended {
			return unix.EIO
		}
		if k.interrupted {
			return unix.EINTR
		}
		return 0
	}
	n.loading++
	defer func() { n.loading--; d.cond.Broadcast() }()
	path := n.path()
	var missing map[*mountNode]uint64
	var evictions uint64
	var snapshotErr unix.Errno
	var seenLocal map[string]bool
	// A directory may have more attributes than fit in the tree. Its open handle only
	// needs names, inode numbers and types. Charge these as the chunks arrive.
	add := func(entry dirName) {
		if listing == nil || snapshotErr != 0 {
			return
		}
		charge := int64(80 + ((len(entry.name) + 15) &^ 15))
		if !d.cache.room(charge, n) {
			snapshotErr = unix.ENOMEM
			return
		}
		d.cache.treeBytes += charge
		listing.dirBytes += charge
		listing.dir = append(listing.dir, entry)
	}
	reset := func() {
		evictions = n.evictions
		n.partial = true
		missing = make(map[*mountNode]uint64, len(n.children))
		for _, child := range n.children {
			if !child.local && !child.localParent {
				missing[child] = child.revision
			}
		}
		if listing != nil {
			d.cache.treeBytes -= listing.dirBytes
			listing.dir, listing.dirBytes = nil, 0
			seenLocal = make(map[string]bool)
			snapshotErr = 0
			parent := n.parent
			if parent == nil {
				parent = n
			}
			add(dirName{".", n.statIno(), unix.DT_DIR})
			add(dirName{"..", parent.statIno(), unix.DT_DIR})
		}
	}
	reset()
	_, e := d.request(k, opListdir, &requestBody{Path: path, ID: n.Gen.ID}, rpcOptions{restart: reset, chunk: func(r *replyBody) {
		for _, entry := range r.Entries {
			cp, err := childPath(path, entry.Name)
			if err != 0 {
				d.endLocked(3, "Invalid directory entry in LISTDIR.")
				return
			}
			delete(missing, n.children[entry.Name])
			child := d.cache.put(cp, entry, false, false)
			if child != nil {
				child.seenAt = d.now()
			}
			if listing != nil {
				ino := entry.Gen.ID.Ino
				if child != nil {
					ino = child.statIno()
					if child.local || child.localParent {
						seenLocal[entry.Name] = true
					}
				}
				add(dirName{entry.Name, ino, dirType(entry.Type)})
			}
		}
	}, finish: func(r *replyBody) {
		if r.Errno != 0 {
			n.partial = true
			return
		}
		for old, rev := range missing {
			if !old.gone && old.parent == n && old.revision == rev {
				d.cache.remove(old)
			}
		}
		if listing != nil {
			for name, child := range n.children {
				if (child.local || child.localParent) && !seenLocal[name] {
					add(dirName{name, child.statIno(), dirType(child.Type)})
				}
			}
		}
		n.partial = n.evictions != evictions
		n.listed = true
		if !n.partial {
			n.listedAt = d.now()
		}
	}})
	if e != 0 {
		return e
	}
	return snapshotErr
}

func dirType(t int) uint32 {
	switch t {
	case objTypeDir:
		return unix.DT_DIR
	case objTypeLink:
		return unix.DT_LNK
	case objTypeFile:
		return unix.DT_REG
	case objTypeFIFO:
		return unix.DT_FIFO
	case objTypeSock:
		return unix.DT_SOCK
	case objTypeChar:
		return unix.DT_CHR
	case objTypeBlock:
		return unix.DT_BLK
	}
	return unix.DT_UNKNOWN
}

func (d *mountDaemon) directory(k *fuseCall, n *mountNode, p []byte) ([]byte, unix.Errno) {
	if n.Type != objTypeDir {
		return nil, unix.ENOTDIR
	}
	var h *mountHandle
	var off uint64
	var count uint32
	if k.op == fReaddir {
		if len(p) < 40 {
			return nil, unix.EIO
		}
		h = d.handles[native.Uint64(p)]
		if h == nil || h.n != n {
			return nil, unix.EBADF
		}
		off, count = native.Uint64(p[8:]), native.Uint32(p[16:])
	}
	if off == 0 {
		var listing mountHandle
		defer func() { d.cache.treeBytes -= listing.dirBytes }()
		if !n.local && (n.partial || (!d.cache.complete && !n.listed) || !d.cache.trusted(n.path())) {
			if e := d.loadDir(k, n, &listing); e != 0 {
				return nil, e
			}
		}
		d.cache.touch(n)
		var id uint64
		var opened []byte
		if k.op == fOpendir {
			id, opened = d.newHandle(n, 0)
			h = d.handles[id]
		}
		if listing.dir != nil {
			slices.SortFunc(listing.dir[2:], func(a, b dirName) int { return strings.Compare(a.name, b.name) })
			d.cache.treeBytes -= h.dirBytes
			h.dir, h.dirBytes = listing.dir, listing.dirBytes
			listing.dirBytes = 0
		} else if e := d.snapshot(h); e != 0 {
			if k.op == fOpendir {
				d.release(id)
			}
			return nil, e
		}
		if k.op == fOpendir {
			return opened, 0
		}
	}
	var out []byte
	for off < uint64(len(h.dir)) {
		ent := h.dir[off]
		size := (24 + len(ent.name) + 7) &^ 7
		if len(out)+size > int(count) {
			break
		}
		i := len(out)
		out = append(out, make([]byte, size)...)
		native.PutUint64(out[i:], ent.ino)
		native.PutUint64(out[i+8:], off+1)
		native.PutUint32(out[i+16:], uint32(len(ent.name)))
		native.PutUint32(out[i+20:], ent.typ)
		copy(out[i+24:], ent.name)
		off++
	}
	return out, 0
}

func (d *mountDaemon) snapshot(h *mountHandle) unix.Errno {
	n := h.n
	names := make([]dirName, 0, len(n.children)+2)
	parent := n.parent
	if parent == nil {
		parent = n
	}
	names = append(names, dirName{".", n.statIno(), unix.DT_DIR}, dirName{"..", parent.statIno(), unix.DT_DIR})
	for name, child := range n.children {
		names = append(names, dirName{name, child.statIno(), dirType(child.Type)})
	}
	slices.SortFunc(names[2:], func(a, b dirName) int { return strings.Compare(a.name, b.name) })
	charge := int64(cap(names) * 32)
	for _, entry := range names {
		charge += int64((len(entry.name) + 15) &^ 15)
	}
	if !d.cache.room(charge-h.dirBytes, n) {
		return unix.ENOMEM
	}
	d.cache.treeBytes += charge - h.dirBytes
	h.dirBytes, h.dir = charge, names
	return 0
}
