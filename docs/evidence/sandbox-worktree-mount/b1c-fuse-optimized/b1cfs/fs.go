package main

import (
	"container/list"
	"fmt"
	"sort"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"b1cspike/wire"

	"github.com/hanwen/go-fuse/v2/fuse"
)

const (
	opLookup = iota
	opForget
	opGetattr
	opSetattr
	opMknod
	opMkdir
	opUnlink
	opRmdir
	opRename
	opLink
	opSymlink
	opReadlink
	opAccess
	opXattr
	opCreate
	opOpen
	opRead
	opRelease
	opWrite
	opFlush
	opFsync
	opFallocate
	opOpendir
	opReaddir
	opReleasedir
	opFsyncdir
	opStatfs
	opOther
	opCount
)

var opNames = [opCount]string{"LOOKUP", "FORGET", "GETATTR", "SETATTR", "MKNOD", "MKDIR", "UNLINK", "RMDIR", "RENAME",
	"LINK", "SYMLINK", "READLINK", "ACCESS", "XATTR", "CREATE", "OPEN", "READ", "RELEASE", "WRITE", "FLUSH", "FSYNC",
	"FALLOCATE", "OPENDIR", "READDIR", "RELEASEDIR", "FSYNCDIR", "STATFS", "OTHER"}

const (
	wholeMax  = 256 << 10 // a file up to this size is cached whole and fetched by BULKREAD
	chunkSize = 1 << 20
	keepWhole = 8 << 20 // a file over this is not kept whole
	drainName = ".b1c-drain"
)

type config struct {
	variant          string // D (the design, F6), W1, W2
	tk               time.Duration
	maxWrite         int
	bulk             bool
	prefetchCap      int
	contentsBudget   int64
	maxAge           time.Duration
	pingEvery        time.Duration
	blksize          uint32
	keepCache        bool
	accessEnosys     bool
	openEnosys       bool
	elideCreateTrunc bool
	wbWindowOps      int
	wbWindowBytes    int
}

type handle struct {
	n      *node
	append bool
	dir    []dirSnap
}

type dirSnap struct {
	name string
	ino  uint64
	mode uint32
}

// FS is the daemon: a tree and a contents cache answered locally within the freshness rule, and every change sent to
// the runner and answered after its reply (F6), or queued behind in the W1 and W2 variants.
type FS struct {
	fuse.RawFileSystem
	cfg   config
	start time.Time

	mu           sync.Mutex
	wbCond       *sync.Cond
	nodes        []*node
	nextNode     uint64
	root         *node
	handles      map[uint64]*handle
	bulkInFlight int // BULKREAD requests not yet answered in full
	nextFh       uint64

	lru        *list.List
	cacheBytes int64

	c  *conn
	rd *wire.Reader

	seq       atomic.Uint64
	newestP   atomic.Int64
	freshMu   sync.Mutex
	freshCond *sync.Cond

	barrierUntil int64
	untrusted    bool
	trustOffAt   time.Time

	pendingMut   int
	pendingBytes int

	statfs   fuse.StatfsOut
	statfsAt time.Time

	st stats
}

func (f *FS) enter(op int) time.Time {
	atomic.AddInt64(&f.st.fuse[op], 1)
	if c := atomic.AddInt64(&f.st.inflight, 1); c > atomic.LoadInt64(&f.st.maxInflight) {
		atomic.StoreInt64(&f.st.maxInflight, c)
	}
	return time.Now()
}
func (f *FS) exit(op int, t0 time.Time) {
	atomic.AddInt64(&f.st.fuseNs[op], int64(time.Since(t0)))
	atomic.AddInt64(&f.st.inflight, -1)
}

func (f *FS) node(id uint64) *node {
	if id < uint64(len(f.nodes)) {
		return f.nodes[id]
	}
	return nil
}

func (f *FS) fillAttr(out *fuse.Attr, n *node) {
	a := &n.a
	out.Ino = a.Ino
	out.Size = a.Size
	out.Blocks = (a.Size + 511) / 512
	sec, nsec := uint64(a.Mtime/1e9), uint32(a.Mtime%1e9)
	out.Atime, out.Atimensec = sec, nsec
	out.Mtime, out.Mtimensec = sec, nsec
	out.Ctime, out.Ctimensec = uint64(a.Ctime/1e9), uint32(a.Ctime%1e9)
	out.Mode = a.Mode
	out.Nlink = a.Nlink
	if out.Nlink == 0 {
		out.Nlink = 1
	}
	out.Blksize = f.cfg.blksize
}

func (f *FS) fillEntry(out *fuse.EntryOut, n *node) {
	out.NodeId = n.id
	out.Generation = 1
	out.SetEntryTimeout(f.cfg.tk)
	out.SetAttrTimeout(f.cfg.tk)
	f.fillAttr(&out.Attr, n)
	n.kernelUntil = f.now() + int64(f.cfg.tk)
}

func (f *FS) String() string { return "b1cfs" }

func (f *FS) Lookup(cancel <-chan struct{}, h *fuse.InHeader, name string, out *fuse.EntryOut) fuse.Status {
	t0 := f.enter(opLookup)
	defer f.exit(opLookup, t0)
	if name == drainName { // spike only: returns once the write-behind queue is empty (the end of a command, W2)
		f.mu.Lock()
		for f.pendingMut > 0 {
			f.wbCond.Wait()
		}
		f.mu.Unlock()
		return fuse.ENOENT
	}
	f.fresh()
	f.mu.Lock()
	parent := f.node(h.NodeId)
	if parent == nil || parent.gone || !parent.isDir() {
		f.mu.Unlock()
		return fuse.ENOENT
	}
	if f.untrusted {
		p := append(parent.path(), name)
		f.mu.Unlock()
		return f.lookupRemote(cancel, parent, name, p, out)
	}
	child := parent.children[name]
	if child == nil {
		f.mu.Unlock()
		return fuse.ENOENT
	}
	f.fillEntry(out, child)
	f.mu.Unlock()
	return fuse.OK
}

// lookupRemote is LOOKUP under a subtree the runner cannot vouch for: one round trip, as a per-request design would.
func (f *FS) lookupRemote(cancel <-chan struct{}, parent *node, name string, p []string, out *fuse.EntryOut) fuse.Status {
	e := wire.Enc{}
	e.Path(p)
	var a wire.Attr
	var target string
	errno := f.roundTrip(cancel, wire.OpLookup, 0, e.B, nil, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
		if errno == 0 {
			a = d.Attr()
			target = d.Str()
		}
	})
	if errno != 0 {
		return fuse.Status(errno)
	}
	f.mu.Lock()
	child := parent.children[name]
	if child == nil {
		child = f.addNode(parent, name, a, target)
	}
	keep := child.a
	child.a = a // answer with what the runner just said, without letting an unordered reply into the tree
	f.fillEntry(out, child)
	child.a = keep
	f.mu.Unlock()
	return fuse.OK
}

func (f *FS) Forget(nodeid, nlookup uint64) { atomic.AddInt64(&f.st.fuse[opForget], 1) }

func (f *FS) GetAttr(cancel <-chan struct{}, in *fuse.GetAttrIn, out *fuse.AttrOut) fuse.Status {
	t0 := f.enter(opGetattr)
	defer f.exit(opGetattr, t0)
	f.fresh()
	f.mu.Lock()
	n := f.node(in.NodeId)
	if n == nil || n.gone {
		f.mu.Unlock()
		return fuse.Status(syscall.ESTALE)
	}
	if f.untrusted && n.parent != nil {
		e := wire.Enc{}
		e.Path(n.path())
		f.mu.Unlock()
		var a wire.Attr
		errno := f.roundTrip(cancel, wire.OpGetattr, 0, e.B, nil, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
			if errno == 0 {
				a = d.Attr()
			}
		})
		if errno != 0 {
			return fuse.Status(errno)
		}
		f.mu.Lock()
		keep := n.a
		n.a = a
		f.fillAttr(&out.Attr, n)
		n.a = keep
		out.SetTimeout(f.cfg.tk)
		f.mu.Unlock()
		return fuse.OK
	}
	f.fillAttr(&out.Attr, n)
	out.SetTimeout(f.cfg.tk)
	n.kernelUntil = f.now() + int64(f.cfg.tk)
	f.mu.Unlock()
	return fuse.OK
}

func (f *FS) Access(cancel <-chan struct{}, in *fuse.AccessIn) fuse.Status {
	t0 := f.enter(opAccess)
	defer f.exit(opAccess, t0)
	if f.cfg.accessEnosys {
		return fuse.ENOSYS
	}
	f.fresh()
	f.mu.Lock()
	n := f.node(in.NodeId)
	f.mu.Unlock()
	if n == nil || n.gone {
		return fuse.ENOENT
	}
	if in.Mask&1 != 0 && !n.isDir() && n.a.Mode&0o111 == 0 {
		return fuse.EACCES
	}
	return fuse.OK
}

func (f *FS) Readlink(cancel <-chan struct{}, h *fuse.InHeader) ([]byte, fuse.Status) {
	t0 := f.enter(opReadlink)
	defer f.exit(opReadlink, t0)
	f.fresh()
	f.mu.Lock()
	n := f.node(h.NodeId)
	f.mu.Unlock()
	if n == nil || n.gone {
		return nil, fuse.ENOENT
	}
	return []byte(n.target), fuse.OK
}

// queue is write-behind (W1 for WRITE, W2 for everything): the request is sent in order and answered at once; its
// reply updates the node later. The caller holds f.mu and has applied the change to the tree already.
func (f *FS) queue(n *node, op uint16, flags uint32, body, data []byte, onOK func(d *wire.Dec)) {
	for f.pendingMut >= f.cfg.wbWindowOps || (f.pendingBytes > 0 && f.pendingBytes+len(data) > f.cfg.wbWindowBytes) {
		f.wbCond.Wait()
	}
	n.pending++
	f.pendingMut++
	f.pendingBytes += len(data)
	f.st.answeredMut++
	size := len(data)
	f.send(op, flags, body, data, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
		n.pending--
		f.pendingMut--
		f.pendingBytes -= size
		f.st.ackedMut++
		if errno != 0 {
			f.st.wbErrors++
			if n.werr == 0 {
				n.werr = errno
			}
		} else if onOK != nil {
			onOK(d)
		}
		f.wbCond.Broadcast()
	})
}

// mutate is F6: one round trip, the tree updated from the reply in stream order, and only then the kernel's answer.
func (f *FS) mutate(cancel <-chan struct{}, op uint16, flags uint32, body, data []byte, onOK func(d *wire.Dec)) fuse.Status {
	errno := f.roundTrip(cancel, op, flags, body, data, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
		f.st.ackedMut++
		if errno == 0 {
			f.st.answeredMut++
			if onOK != nil {
				onOK(d)
			}
		}
	})
	return fuse.Status(errno)
}

// adopt takes the runner's attributes for a node once nothing of its own is queued behind them.
func (f *FS) adopt(n *node, a wire.Attr) {
	if n.pending > 0 {
		n.a.Ino, n.a.Dev = a.Ino, a.Dev
		return
	}
	if n.hasData && n.dataGen.SameGen(n.a) {
		n.dataGen = a
	}
	n.a = a
}

func (f *FS) provisional(mode uint32) wire.Attr {
	now := time.Now().UnixNano()
	return wire.Attr{Mode: mode, Nlink: 1, Mtime: now, Ctime: now}
}

func (f *FS) upsert(parent *node, name string, a wire.Attr, target string) *node {
	child := parent.children[name]
	if child != nil && (child.a.Ino != a.Ino || child.a.Mode&syscall.S_IFMT != a.Mode&syscall.S_IFMT) && child.a.Ino != 0 {
		f.markGone(child)
		child = nil
	}
	if child == nil {
		return f.addNode(parent, name, a, target)
	}
	child.a, child.target = a, target
	return child
}

func (f *FS) create(cancel <-chan struct{}, parentID uint64, name string, mode uint32, oflags uint32, out *fuse.EntryOut) (*node, fuse.Status) {
	f.mu.Lock()
	parent := f.node(parentID)
	if parent == nil || parent.gone || !parent.isDir() {
		f.mu.Unlock()
		return nil, fuse.ENOENT
	}
	e := wire.Enc{}
	e.Path(append(parent.path(), name))
	e.U32(mode)
	var fl uint32
	if oflags&syscall.O_EXCL != 0 {
		fl |= wire.FExcl
	}
	if oflags&syscall.O_TRUNC != 0 {
		fl |= wire.FTrunc
	}
	var child *node
	if f.cfg.variant == "W2" {
		child = parent.children[name]
		if child != nil && oflags&syscall.O_EXCL != 0 {
			f.mu.Unlock()
			return nil, fuse.Status(syscall.EEXIST)
		}
		if child == nil {
			child = f.addNode(parent, name, f.provisional(syscall.S_IFREG|mode&0o7777), "")
			f.setData(child, nil, child.a)
		} else if oflags&syscall.O_TRUNC != 0 {
			child.a.Size = 0
			f.setData(child, nil, child.a)
		}
		c := child
		f.queue(c, wire.OpCreate, fl, e.B, nil, func(d *wire.Dec) { f.adopt(c, d.Attr()) })
		f.fillEntry(out, child)
		f.mu.Unlock()
		return child, fuse.OK
	}
	f.mu.Unlock()
	st := f.mutate(cancel, wire.OpCreate, fl, e.B, nil, func(d *wire.Dec) {
		a := d.Attr()
		child = f.upsert(parent, name, a, "")
		if a.Size == 0 {
			f.setData(child, nil, a)
		} else {
			f.dropData(child)
		}
	})
	if st != fuse.OK {
		return nil, st
	}
	f.mu.Lock()
	f.fillEntry(out, child)
	f.mu.Unlock()
	return child, fuse.OK
}

func (f *FS) newHandle(n *node, flags uint32) uint64 {
	f.nextFh++
	f.handles[f.nextFh] = &handle{n: n, append: flags&syscall.O_APPEND != 0}
	return f.nextFh
}

func (f *FS) Create(cancel <-chan struct{}, in *fuse.CreateIn, name string, out *fuse.CreateOut) fuse.Status {
	t0 := f.enter(opCreate)
	defer f.exit(opCreate, t0)
	child, st := f.create(cancel, in.NodeId, name, in.Mode, in.Flags, &out.EntryOut)
	if st != fuse.OK {
		return st
	}
	f.mu.Lock()
	out.Fh = f.newHandle(child, in.Flags)
	// The runner applied this open whole, O_TRUNC included; remember what it left (see SetAttr).
	child.truncByCreate = in.Flags&syscall.O_TRUNC != 0 && child.a.Size == 0
	child.createGen = child.a
	f.mu.Unlock()
	if f.cfg.keepCache {
		out.OpenFlags |= fuse.FOPEN_KEEP_CACHE
	}
	return fuse.OK
}

func (f *FS) Mknod(cancel <-chan struct{}, in *fuse.MknodIn, name string, out *fuse.EntryOut) fuse.Status {
	t0 := f.enter(opMknod)
	defer f.exit(opMknod, t0)
	if in.Mode&syscall.S_IFMT != syscall.S_IFREG {
		return fuse.EPERM // E30: FIFOs, sockets and devices
	}
	_, st := f.create(cancel, in.NodeId, name, in.Mode, syscall.O_EXCL, out)
	return st
}

func (f *FS) Open(cancel <-chan struct{}, in *fuse.OpenIn, out *fuse.OpenOut) fuse.Status {
	t0 := f.enter(opOpen)
	defer f.exit(opOpen, t0)
	if f.cfg.openEnosys {
		return fuse.ENOSYS
	}
	f.fresh()
	f.mu.Lock()
	n := f.node(in.NodeId)
	if n == nil || n.gone {
		f.mu.Unlock()
		return fuse.Status(syscall.ESTALE)
	}
	if in.Flags&syscall.O_TRUNC != 0 {
		e := wire.Enc{}
		e.Path(n.path())
		e.Uv(n.a.Ino)
		if f.cfg.variant == "W2" {
			n.a.Size = 0
			f.setData(n, nil, n.a)
			f.queue(n, wire.OpOpenTrunc, 0, e.B, nil, func(d *wire.Dec) { f.adopt(n, d.Attr()) })
		} else {
			f.mu.Unlock()
			st := f.mutate(cancel, wire.OpOpenTrunc, 0, e.B, nil, func(d *wire.Dec) {
				n.a = d.Attr()
				f.setData(n, nil, n.a)
			})
			if st != fuse.OK {
				return st
			}
			f.mu.Lock()
		}
	}
	out.Fh = f.newHandle(n, in.Flags)
	f.mu.Unlock()
	if f.cfg.keepCache {
		out.OpenFlags |= fuse.FOPEN_KEEP_CACHE
	}
	return fuse.OK
}

func (f *FS) Release(cancel <-chan struct{}, in *fuse.ReleaseIn) {
	t0 := f.enter(opRelease)
	f.mu.Lock()
	delete(f.handles, in.Fh)
	f.mu.Unlock()
	f.exit(opRelease, t0)
}

func (f *FS) Flush(cancel <-chan struct{}, in *fuse.FlushIn) fuse.Status {
	t0 := f.enter(opFlush)
	defer f.exit(opFlush, t0)
	if f.cfg.variant != "W1" {
		return fuse.OK // D: nothing is ever held back. W2: the queue drains at fsync and at the command's end.
	}
	// W1: close waits until this file's writes are applied, and returns their error.
	f.mu.Lock()
	n := f.node(in.NodeId)
	if n == nil {
		f.mu.Unlock()
		return fuse.OK
	}
	for n.pending > 0 {
		f.wbCond.Wait()
	}
	errno := n.werr
	n.werr = 0
	f.mu.Unlock()
	return fuse.Status(errno)
}

func (f *FS) Fsync(cancel <-chan struct{}, in *fuse.FsyncIn) fuse.Status {
	t0 := f.enter(opFsync)
	defer f.exit(opFsync, t0)
	f.mu.Lock()
	n := f.node(in.NodeId)
	if n == nil || n.gone {
		f.mu.Unlock()
		return fuse.Status(syscall.ESTALE)
	}
	switch f.cfg.variant {
	case "W1":
		for n.pending > 0 {
			f.wbCond.Wait()
		}
	case "W2":
		for f.pendingMut > 0 {
			f.wbCond.Wait()
		}
	}
	errno := n.werr
	n.werr = 0
	e := wire.Enc{}
	e.Path(n.path())
	f.mu.Unlock()
	if errno != 0 {
		return fuse.Status(errno)
	}
	var fl uint32
	if in.FsyncFlags&1 != 0 {
		fl = wire.FDatasync
	}
	op := wire.OpFsync
	if n.isDir() {
		op = wire.OpFsyncDir
	}
	return fuse.Status(f.roundTrip(cancel, op, fl, e.B, nil, nil))
}

func (f *FS) FsyncDir(cancel <-chan struct{}, in *fuse.FsyncIn) fuse.Status {
	atomic.AddInt64(&f.st.fuse[opFsyncdir], 1)
	return f.Fsync(cancel, in)
}

func (f *FS) Write(cancel <-chan struct{}, in *fuse.WriteIn, data []byte) (uint32, fuse.Status) {
	t0 := f.enter(opWrite)
	defer f.exit(opWrite, t0)
	f.mu.Lock()
	h := f.handles[in.Fh]
	n := f.node(in.NodeId)
	if n == nil || n.gone {
		f.mu.Unlock()
		return 0, fuse.Status(syscall.ESTALE)
	}
	f.st.writeSizes[len(data)]++
	var fl uint32
	if h != nil && h.append {
		fl = wire.FAppend // the runner writes at its own end of file, whatever gVisor's offset says (section 6.3.5)
	}
	e := wire.Enc{B: make([]byte, 0, 64)}
	e.Path(n.path())
	e.Uv(n.a.Ino)
	e.U64(in.Offset)
	if f.cfg.variant != "D" {
		buf := append([]byte(nil), data...)
		off := in.Offset
		if fl&wire.FAppend != 0 {
			off = n.a.Size
		}
		f.writeThrough(n, off, buf, n.a, func() wire.Attr {
			a := n.a
			if end := off + uint64(len(buf)); end > a.Size {
				a.Size = end
			}
			a.Mtime = time.Now().UnixNano()
			return a
		}())
		f.queue(n, wire.OpWrite, fl, e.B, buf, func(d *wire.Dec) {
			d.U32()
			d.Attr()
			f.adopt(n, d.Attr())
		})
		f.mu.Unlock()
		return uint32(len(data)), fuse.OK
	}
	f.mu.Unlock()
	var written uint32
	st := f.mutate(cancel, wire.OpWrite, fl, e.B, data, func(d *wire.Dec) {
		written = d.U32()
		before, after := d.Attr(), d.Attr()
		off := in.Offset
		if fl&wire.FAppend != 0 {
			off = before.Size
		}
		if n.hasData && !n.dataGen.SameGen(before) {
			f.dropData(n) // the runner's file was not the one cached: what was written through would be wrong
		}
		f.writeThrough(n, off, data[:written], before, after)
	})
	return written, st
}

// writeThrough updates a small file's cached contents with what was just written, and the node's attributes.
// Called with f.mu held; in D it runs from the reply, where `before` is the runner's generation before the write.
func (f *FS) writeThrough(n *node, off uint64, data []byte, before, after wire.Attr) {
	had := n.hasData && n.dataGen.SameGen(before)
	n.a = after
	if !had || after.Size > wholeMax || off+uint64(len(data)) > after.Size {
		f.dropData(n)
		return
	}
	nd := make([]byte, after.Size)
	copy(nd, n.data)
	copy(nd[off:], data)
	f.setData(n, nd, after)
}

func (f *FS) Mkdir(cancel <-chan struct{}, in *fuse.MkdirIn, name string, out *fuse.EntryOut) fuse.Status {
	t0 := f.enter(opMkdir)
	defer f.exit(opMkdir, t0)
	f.mu.Lock()
	parent := f.node(in.NodeId)
	if parent == nil || parent.gone || !parent.isDir() {
		f.mu.Unlock()
		return fuse.ENOENT
	}
	e := wire.Enc{}
	e.Path(append(parent.path(), name))
	e.U32(in.Mode)
	var child *node
	if f.cfg.variant == "W2" {
		if parent.children[name] != nil {
			f.mu.Unlock()
			return fuse.Status(syscall.EEXIST)
		}
		child = f.addNode(parent, name, f.provisional(syscall.S_IFDIR|in.Mode&0o7777), "")
		c := child
		f.queue(c, wire.OpMkdir, 0, e.B, nil, func(d *wire.Dec) { f.adopt(c, d.Attr()) })
		f.fillEntry(out, child)
		f.mu.Unlock()
		return fuse.OK
	}
	f.mu.Unlock()
	st := f.mutate(cancel, wire.OpMkdir, 0, e.B, nil, func(d *wire.Dec) { child = f.upsert(parent, name, d.Attr(), "") })
	if st != fuse.OK {
		return st
	}
	f.mu.Lock()
	f.fillEntry(out, child)
	f.mu.Unlock()
	return fuse.OK
}

func (f *FS) Symlink(cancel <-chan struct{}, h *fuse.InHeader, pointedTo string, linkName string, out *fuse.EntryOut) fuse.Status {
	t0 := f.enter(opSymlink)
	defer f.exit(opSymlink, t0)
	f.mu.Lock()
	parent := f.node(h.NodeId)
	if parent == nil || parent.gone || !parent.isDir() {
		f.mu.Unlock()
		return fuse.ENOENT
	}
	e := wire.Enc{}
	e.Path(append(parent.path(), linkName))
	e.Str(pointedTo)
	f.mu.Unlock()
	var child *node
	st := f.mutate(cancel, wire.OpSymlink, 0, e.B, nil, func(d *wire.Dec) { child = f.upsert(parent, linkName, d.Attr(), pointedTo) })
	if st != fuse.OK {
		return st
	}
	f.mu.Lock()
	f.fillEntry(out, child)
	f.mu.Unlock()
	return fuse.OK
}

func (f *FS) remove(cancel <-chan struct{}, op uint16, parentID uint64, name string) fuse.Status {
	f.mu.Lock()
	parent := f.node(parentID)
	if parent == nil || parent.gone || !parent.isDir() {
		f.mu.Unlock()
		return fuse.ENOENT
	}
	e := wire.Enc{}
	e.Path(append(parent.path(), name))
	if f.cfg.variant == "W2" {
		child := parent.children[name]
		if child == nil {
			f.mu.Unlock()
			return fuse.ENOENT
		}
		if op == wire.OpRmdir && len(child.children) > 0 {
			f.mu.Unlock()
			return fuse.Status(syscall.ENOTEMPTY)
		}
		f.markGone(child)
		f.queue(parent, op, 0, e.B, nil, nil)
		f.mu.Unlock()
		return fuse.OK
	}
	f.mu.Unlock()
	return f.mutate(cancel, op, 0, e.B, nil, func(d *wire.Dec) {
		if child := parent.children[name]; child != nil {
			f.markGone(child)
		}
	})
}

func (f *FS) Unlink(cancel <-chan struct{}, h *fuse.InHeader, name string) fuse.Status {
	t0 := f.enter(opUnlink)
	defer f.exit(opUnlink, t0)
	return f.remove(cancel, wire.OpUnlink, h.NodeId, name)
}

func (f *FS) Rmdir(cancel <-chan struct{}, h *fuse.InHeader, name string) fuse.Status {
	t0 := f.enter(opRmdir)
	defer f.exit(opRmdir, t0)
	return f.remove(cancel, wire.OpRmdir, h.NodeId, name)
}

func (f *FS) Rename(cancel <-chan struct{}, in *fuse.RenameIn, oldName string, newName string) fuse.Status {
	t0 := f.enter(opRename)
	defer f.exit(opRename, t0)
	f.mu.Lock()
	from, to := f.node(in.NodeId), f.node(in.Newdir)
	if from == nil || to == nil || from.gone || to.gone {
		f.mu.Unlock()
		return fuse.ENOENT
	}
	e := wire.Enc{}
	e.Path(append(from.path(), oldName))
	e.Path(append(to.path(), newName))
	e.U32(0) // gVisor passes neither NOREPLACE nor EXCHANGE on (B1b), so the daemon sends 0
	move := func(a *wire.Attr) {
		child := from.children[oldName]
		if child == nil {
			return
		}
		if old := to.children[newName]; old != nil && old != child {
			f.markGone(old)
		}
		delete(from.children, oldName)
		from.sorted, to.sorted = nil, nil
		child.parent, child.name = to, newName
		to.children[newName] = child
		if a != nil {
			f.adopt(child, *a)
		}
	}
	if f.cfg.variant == "W2" {
		child := from.children[oldName]
		if child == nil {
			f.mu.Unlock()
			return fuse.ENOENT
		}
		move(nil)
		f.queue(child, wire.OpRename, 0, e.B, nil, func(d *wire.Dec) { f.adopt(child, d.Attr()) })
		f.mu.Unlock()
		return fuse.OK
	}
	f.mu.Unlock()
	return f.mutate(cancel, wire.OpRename, 0, e.B, nil, func(d *wire.Dec) {
		a := d.Attr()
		move(&a)
	})
}

func (f *FS) Link(cancel <-chan struct{}, in *fuse.LinkIn, name string, out *fuse.EntryOut) fuse.Status {
	atomic.AddInt64(&f.st.fuse[opLink], 1)
	return fuse.EPERM // E26: the runner has no LINK operation
}

func (f *FS) SetAttr(cancel <-chan struct{}, in *fuse.SetAttrIn, out *fuse.AttrOut) fuse.Status {
	t0 := f.enter(opSetattr)
	defer f.exit(opSetattr, t0)
	if in.Valid&(fuse.FATTR_UID|fuse.FATTR_GID) != 0 {
		return fuse.EPERM // E41
	}
	f.mu.Lock()
	n := f.node(in.NodeId)
	if n == nil || n.gone {
		f.mu.Unlock()
		return fuse.Status(syscall.ESTALE)
	}
	var valid uint32
	if in.Valid&fuse.FATTR_SIZE != 0 {
		valid |= 1
	}
	if in.Valid&fuse.FATTR_MODE != 0 {
		valid |= 2
	}
	// gVisor passes UTIME_NOW as a literal nanosecond value (B1b): 0x3fffffff is "now", 0x3ffffffe is "leave".
	if in.Valid&fuse.FATTR_ATIME != 0 && in.Atimensec != 0x3ffffffe {
		if in.Valid&fuse.FATTR_ATIME_NOW != 0 || in.Atimensec == 0x3fffffff {
			valid |= 16
		} else {
			valid |= 4
		}
	}
	if in.Valid&fuse.FATTR_MTIME != 0 && in.Mtimensec != 0x3ffffffe {
		if in.Valid&fuse.FATTR_MTIME_NOW != 0 || in.Mtimensec == 0x3fffffff {
			valid |= 32
		} else {
			valid |= 8
		}
	}
	// gVisor sends open(O_CREAT|O_TRUNC) as CREATE with O_TRUNC, then SETATTR size=0 (valid=FATTR_SIZE, no handle).
	// The runner applied that open whole in the CREATE, truncation included. If this is the first SETATTR on the
	// node since, it asks for size 0 only, and nothing has changed the file since the CREATE's reply (no write of
	// the sandbox's, no CHANGE from the runner), it asks for what the runner already did.
	afterCreate := n.truncByCreate && valid == 1 && in.Size == 0 && n.a.Size == 0 && n.a.SameGen(n.createGen)
	n.truncByCreate = false
	kind := fmt.Sprintf("valid=%#x", in.Valid)
	if in.Valid&fuse.FATTR_SIZE != 0 {
		if in.Size > 0 {
			kind += " size>0"
		} else {
			kind += " size=0"
		}
	}
	if afterCreate {
		kind += ", first after this daemon's CREATE with O_TRUNC, file unchanged"
	}
	f.st.setattrKinds[kind]++
	if f.cfg.elideCreateTrunc && f.cfg.variant == "D" && afterCreate {
		f.st.elided++
		f.fillAttr(&out.Attr, n)
		out.SetTimeout(f.cfg.tk)
		n.kernelUntil = f.now() + int64(f.cfg.tk)
		f.mu.Unlock()
		return fuse.OK
	}
	e := wire.Enc{}
	e.Path(n.path())
	e.Uv(n.a.Ino)
	e.U32(valid)
	e.U64(in.Size)
	e.U32(in.Mode)
	e.U64(in.Atime*1e9 + uint64(in.Atimensec))
	e.U64(in.Mtime*1e9 + uint64(in.Mtimensec))
	if f.cfg.variant == "W2" {
		if valid&1 != 0 {
			n.a.Size = in.Size
			f.dropData(n)
		}
		if valid&2 != 0 {
			n.a.Mode = n.a.Mode&syscall.S_IFMT | in.Mode&0o7777
		}
		f.queue(n, wire.OpSetattr, 0, e.B, nil, func(d *wire.Dec) { f.adopt(n, d.Attr()) })
	} else {
		if f.cfg.variant == "W1" {
			for n.pending > 0 {
				f.wbCond.Wait()
			}
		}
		f.mu.Unlock()
		st := f.mutate(cancel, wire.OpSetattr, 0, e.B, nil, func(d *wire.Dec) {
			a := d.Attr()
			if valid&1 != 0 {
				f.dropData(n)
			} else if n.hasData && n.dataGen.SameGen(n.a) {
				n.dataGen = a
			}
			n.a = a
		})
		if st != fuse.OK {
			return st
		}
		f.mu.Lock()
	}
	f.fillAttr(&out.Attr, n)
	out.SetTimeout(f.cfg.tk)
	n.kernelUntil = f.now() + int64(f.cfg.tk)
	f.mu.Unlock()
	return fuse.OK
}

func (f *FS) Read(cancel <-chan struct{}, in *fuse.ReadIn, buf []byte) (fuse.ReadResult, fuse.Status) {
	t0 := f.enter(opRead)
	defer f.exit(opRead, t0)
	f.fresh()
	f.mu.Lock()
	n := f.node(in.NodeId)
	if n == nil {
		f.mu.Unlock()
		return nil, fuse.Status(syscall.ESTALE)
	}
	for f.cfg.variant != "D" && n.pending > 0 && !(n.hasData && n.dataGen.SameGen(n.a)) {
		f.wbCond.Wait() // write-behind: a read of bytes still queued waits for them
	}
	if f.untrusted {
		p, ino := n.path(), n.a.Ino
		f.mu.Unlock()
		return f.readRemote(cancel, p, ino, in.Offset, in.Size)
	}
	size := n.a.Size
	if in.Offset >= size {
		f.mu.Unlock()
		return fuse.ReadResultData(nil), fuse.OK
	}
	want := uint64(in.Size)
	if in.Offset+want > size {
		want = size - in.Offset
	}
	if size <= wholeMax {
		for try := 0; ; try++ {
			if n.hasData && n.dataGen.SameGen(n.a) {
				if try == 0 {
					f.st.hits++
				}
				f.touch(n.lru)
				end := in.Offset + want
				if end > uint64(len(n.data)) {
					end = uint64(len(n.data))
				}
				out := n.data[in.Offset:end]
				f.mu.Unlock()
				return fuse.ReadResultData(out), fuse.OK
			}
			if try == 0 {
				f.st.misses++
			}
			if try >= 2 || n.gone {
				p, ino := n.path(), n.a.Ino
				f.mu.Unlock()
				return f.readRemote(cancel, p, ino, in.Offset, in.Size)
			}
			f.fetchSmall(cancel, n, try == 0 && f.cfg.bulk) // releases and retakes f.mu
		}
	}
	return f.readLarge(cancel, n, in.Offset, want) // releases f.mu
}

func (f *FS) readRemote(cancel <-chan struct{}, p []string, ino, off uint64, size uint32) (fuse.ReadResult, fuse.Status) {
	e := wire.Enc{}
	e.Path(p)
	e.Uv(ino)
	e.U64(off)
	e.U32(size)
	var data []byte
	errno := f.roundTrip(cancel, wire.OpRead, 0, e.B, nil, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
		if errno == 0 {
			d.Attr()
			data = d.Rest()
		}
	})
	if errno != 0 {
		return nil, fuse.Status(errno)
	}
	return fuse.ReadResultData(data), fuse.OK
}

// fetchSmall brings a small file's contents: with bulk, BULKREAD of every uncached small file in its directory
// (section 6.3.7), in requests of at most 256 files and 4 MiB, at most prefetchCap of replies still to come;
// without, one READ. Called with f.mu held; returns with it held.
func (f *FS) fetchSmall(cancel <-chan struct{}, n *node, bulk bool) {
	if ch := n.fetch; ch != nil {
		f.mu.Unlock()
		select {
		case <-ch:
		case <-cancel:
		}
		f.mu.Lock()
		return
	}
	parent := n.parent
	if !bulk || parent == nil {
		ch := make(chan struct{})
		n.fetch = ch
		e := wire.Enc{}
		e.Path(n.path())
		e.Uv(n.a.Ino)
		e.U64(0)
		e.U32(wholeMax)
		f.send(wire.OpRead, 0, e.B, nil, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
			if errno == 0 {
				a := d.Attr()
				f.setData(n, append([]byte(nil), d.Rest()...), a)
			}
			n.fetch = nil
			close(ch)
		})
		f.mu.Unlock()
		select {
		case <-ch:
		case <-cancel:
		}
		f.mu.Lock()
		return
	}
	names := f.sortedNames(parent)
	start := sort.SearchStrings(names, n.name)
	var mine chan struct{}
	var batch []*node
	batchBytes, total := 0, 0
	dirPath := parent.path()
	flush := func() {
		if len(batch) == 0 {
			return
		}
		ch := make(chan struct{})
		nodes := batch
		f.bulkInFlight++
		e := wire.Enc{B: make([]byte, 0, 64*len(nodes))}
		e.Path(dirPath)
		e.Uv(uint64(len(nodes)))
		for _, x := range nodes {
			x.fetch = ch
			if x == n {
				mine = ch
			}
			e.Str(x.name)
			e.Uv(x.a.Ino)
			e.Uv(x.a.Size)
			e.U64(uint64(x.a.Mtime))
			e.U64(uint64(x.a.Ctime))
		}
		f.send(wire.OpBulkRead, 0, e.B, nil, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
			for errno == 0 && len(d.B) > 0 && d.Err == nil {
				i := int(d.Uv())
				if d.U8() != 0 || i >= len(nodes) {
					continue
				}
				a := d.Attr()
				data := d.Bytes()
				f.setData(nodes[i], append([]byte(nil), data...), a)
			}
			if m.Flags&wire.FMore == 0 {
				for _, x := range nodes {
					if x.fetch == ch {
						x.fetch = nil
					}
				}
				f.bulkInFlight--
				close(ch)
			}
		})
		batch, batchBytes = nil, 0
	}
	for i := 0; i < len(names) && total < f.cfg.prefetchCap; i++ {
		x := parent.children[names[(start+i)%len(names)]]
		if x == nil || x.isDir() || x.a.Mode&syscall.S_IFMT != syscall.S_IFREG || x.a.Size > wholeMax || x.fetch != nil ||
			(x.hasData && x.dataGen.SameGen(x.a)) {
			continue
		}
		sz := int(x.a.Size)
		if len(batch) > 0 && (len(batch) >= 256 || batchBytes+sz > 4<<20) {
			flush()
		}
		// Prefetch holds at most 16 requests in the runner's hands (section 6.3.7); the batch with the file asked
		// for always goes.
		if len(batch) == 0 && mine != nil && f.bulkInFlight >= 16 {
			break
		}
		if total+sz > f.cfg.prefetchCap && total > 0 {
			break
		}
		batch = append(batch, x)
		batchBytes += sz
		total += sz
	}
	flush()
	f.mu.Unlock()
	if mine != nil {
		select {
		case <-mine:
		case <-cancel:
		}
	}
	f.mu.Lock()
}

func (f *FS) sortedNames(dir *node) []string {
	if dir.sorted == nil {
		names := make([]string, 0, len(dir.children))
		for name := range dir.children {
			names = append(names, name)
		}
		sort.Strings(names)
		dir.sorted = names
	}
	return dir.sorted
}

// readLarge serves a file over 256 KiB from 1 MiB chunks: on a miss, READ at the offset and, while reads stay
// sequential, up to 8 MiB ahead with at most 4 requests in flight. Called with f.mu held; releases it.
func (f *FS) readLarge(cancel <-chan struct{}, n *node, off, want uint64) (fuse.ReadResult, fuse.Status) {
	out := make([]byte, 0, want)
	p, ino := n.path(), n.a.Ino
	for want > 0 {
		ci := uint32(off / chunkSize)
		c := n.chunks[ci]
		if c != nil && c.wait == nil && c.b != nil && c.gen.SameGen(n.a) {
			f.touch(c.lru)
			f.st.hits++
			co := off - uint64(ci)*chunkSize
			if co >= uint64(len(c.b)) {
				break
			}
			take := uint64(len(c.b)) - co
			if take > want {
				take = want
			}
			out = append(out, c.b[co:co+take]...)
			off += take
			want -= take
			if n.a.Size > keepWhole { // not kept whole: what lies behind the reader goes
				for i, old := range n.chunks {
					if i+2 <= ci && old.wait == nil {
						if old.lru != nil {
							f.cacheBytes -= int64(old.lru.Value.(*lruEnt).size)
							f.lru.Remove(old.lru)
						}
						delete(n.chunks, i)
					}
				}
			}
			continue
		}
		if c == nil || c.wait == nil {
			f.st.misses++
			ahead := uint32(0)
			if int64(ci) == n.lastChk+1 || ci == 0 {
				ahead = 8
			}
			last := uint32((n.a.Size - 1) / chunkSize)
			inflight := 0
			for _, x := range n.chunks {
				if x.wait != nil {
					inflight++
				}
			}
			for i := ci; i <= ci+ahead && i <= last && (i == ci || inflight < 4); i++ {
				if x := n.chunks[i]; x != nil && (x.wait != nil || (x.b != nil && x.gen.SameGen(n.a))) {
					continue
				}
				if n.chunks == nil {
					n.chunks = map[uint32]*chunk{}
				}
				if x := n.chunks[i]; x != nil && x.lru != nil {
					f.cacheBytes -= int64(x.lru.Value.(*lruEnt).size)
					f.lru.Remove(x.lru)
				}
				nc := &chunk{wait: make(chan struct{})}
				n.chunks[i] = nc
				inflight++
				e := wire.Enc{}
				e.Path(p)
				e.Uv(ino)
				e.U64(uint64(i) * chunkSize)
				e.U32(chunkSize)
				idx := i
				f.send(wire.OpRead, 0, e.B, nil, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
					if errno == 0 {
						nc.gen = d.Attr()
						nc.b = append([]byte(nil), d.Rest()...)
						if n.chunks[idx] == nc {
							nc.lru = f.cacheAdd(n, int64(idx), len(nc.b)+64)
						}
					} else if n.chunks[idx] == nc {
						delete(n.chunks, idx)
					}
					close(nc.wait)
					nc.wait = nil
				})
			}
			c = n.chunks[ci]
		}
		n.lastChk = int64(ci)
		w := c.wait
		f.mu.Unlock()
		if w != nil {
			select {
			case <-w:
			case <-cancel:
				return nil, fuse.EINTR
			}
		}
		f.mu.Lock()
		if c.b == nil {
			f.mu.Unlock()
			return nil, fuse.EIO
		}
		if !c.gen.SameGen(n.a) { // the file changed under the read: serve what the runner returned, cache nothing
			co := off - uint64(ci)*chunkSize
			if co < uint64(len(c.b)) {
				take := uint64(len(c.b)) - co
				if take > want {
					take = want
				}
				out = append(out, c.b[co:co+take]...)
			}
			break
		}
	}
	f.mu.Unlock()
	return fuse.ReadResultData(out), fuse.OK
}

func (f *FS) OpenDir(cancel <-chan struct{}, in *fuse.OpenIn, out *fuse.OpenOut) fuse.Status {
	t0 := f.enter(opOpendir)
	defer f.exit(opOpendir, t0)
	f.fresh()
	f.mu.Lock()
	n := f.node(in.NodeId)
	if n == nil || n.gone || !n.isDir() {
		f.mu.Unlock()
		return fuse.ENOENT
	}
	h := &handle{n: n}
	if f.untrusted {
		e := wire.Enc{}
		e.Path(n.path())
		f.mu.Unlock()
		errno := f.roundTrip(cancel, wire.OpListdir, 0, e.B, nil, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
			for errno == 0 && len(d.B) > 0 && d.Err == nil {
				name := d.Str()
				a := d.Attr()
				d.Str()
				h.dir = append(h.dir, dirSnap{name, a.Ino, a.Mode})
			}
		})
		if errno != 0 {
			return fuse.Status(errno)
		}
		f.mu.Lock()
	} else {
		names := f.sortedNames(n)
		h.dir = make([]dirSnap, 0, len(names))
		for _, name := range names {
			c := n.children[name]
			h.dir = append(h.dir, dirSnap{name, c.a.Ino, c.a.Mode})
		}
	}
	f.nextFh++
	f.handles[f.nextFh] = h
	out.Fh = f.nextFh
	f.mu.Unlock()
	return fuse.OK
}

func (f *FS) ReadDir(cancel <-chan struct{}, in *fuse.ReadIn, out *fuse.DirEntryList) fuse.Status {
	t0 := f.enter(opReaddir)
	defer f.exit(opReaddir, t0)
	f.mu.Lock()
	h := f.handles[in.Fh]
	f.mu.Unlock()
	if h == nil {
		return fuse.EBADF
	}
	// Offsets 0 and 1 are "." and ".."; entry i of the snapshot is at offset i+2.
	for off := in.Offset; ; off++ {
		var e fuse.DirEntry
		switch {
		case off == 0:
			e = fuse.DirEntry{Mode: syscall.S_IFDIR, Name: ".", Ino: h.n.a.Ino}
		case off == 1:
			e = fuse.DirEntry{Mode: syscall.S_IFDIR, Name: "..", Ino: h.n.a.Ino}
		case off-2 < uint64(len(h.dir)):
			d := h.dir[off-2]
			e = fuse.DirEntry{Mode: d.mode, Name: d.name, Ino: d.ino}
		default:
			return fuse.OK
		}
		e.Off = off + 1
		if !out.AddDirEntry(e) {
			return fuse.OK
		}
	}
}

func (f *FS) ReleaseDir(in *fuse.ReleaseIn) {
	atomic.AddInt64(&f.st.fuse[opReleasedir], 1)
	f.mu.Lock()
	delete(f.handles, in.Fh)
	f.mu.Unlock()
}

func (f *FS) StatFs(cancel <-chan struct{}, h *fuse.InHeader, out *fuse.StatfsOut) fuse.Status {
	t0 := f.enter(opStatfs)
	defer f.exit(opStatfs, t0)
	f.mu.Lock()
	stale := time.Since(f.statfsAt) > 5*time.Second
	f.mu.Unlock()
	if stale {
		var s fuse.StatfsOut
		errno := f.roundTrip(cancel, wire.OpStatfs, 0, nil, nil, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
			if errno == 0 {
				s.Blocks, s.Bfree, s.Bavail, s.Files, s.Ffree = d.U64(), d.U64(), d.U64(), d.U64(), d.U64()
				s.Bsize, s.NameLen = d.U32(), d.U32()
				s.Frsize = s.Bsize
			}
		})
		if errno != 0 {
			return fuse.Status(errno)
		}
		f.mu.Lock()
		f.statfs, f.statfsAt = s, time.Now()
		f.mu.Unlock()
	}
	f.mu.Lock()
	*out = f.statfs
	f.mu.Unlock()
	return fuse.OK
}

func (f *FS) GetXAttr(cancel <-chan struct{}, h *fuse.InHeader, attr string, dest []byte) (uint32, fuse.Status) {
	atomic.AddInt64(&f.st.fuse[opXattr], 1)
	return 0, fuse.ENOTSUP // E42
}
func (f *FS) ListXAttr(cancel <-chan struct{}, h *fuse.InHeader, dest []byte) (uint32, fuse.Status) {
	atomic.AddInt64(&f.st.fuse[opXattr], 1)
	return 0, fuse.ENOTSUP
}
func (f *FS) SetXAttr(cancel <-chan struct{}, in *fuse.SetXAttrIn, attr string, data []byte) fuse.Status {
	atomic.AddInt64(&f.st.fuse[opXattr], 1)
	return fuse.ENOTSUP
}
func (f *FS) RemoveXAttr(cancel <-chan struct{}, h *fuse.InHeader, attr string) fuse.Status {
	atomic.AddInt64(&f.st.fuse[opXattr], 1)
	return fuse.ENOTSUP
}
func (f *FS) Fallocate(cancel <-chan struct{}, in *fuse.FallocateIn) fuse.Status {
	atomic.AddInt64(&f.st.fuse[opFallocate], 1)
	return fuse.ENOTSUP // E45
}

// loadTree is TREE at mount (section 6.3.7): every entry the mount shows, streamed in chunks.
func (f *FS) loadTree() error {
	t0 := time.Now()
	e := wire.Enc{}
	e.Path(nil)
	dirs := []*node{f.root}
	var bytes int64
	c := f.send(wire.OpTree, 0, e.B, nil, func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) {
		bytes += int64(len(m.Body))
		for errno == 0 && len(d.B) > 0 && d.Err == nil {
			di := int(d.Uv())
			name := d.Str()
			a := d.Attr()
			target := ""
			if a.Mode&syscall.S_IFMT == syscall.S_IFLNK {
				target = d.Str()
			}
			if d.Err != nil || di >= len(dirs) {
				break
			}
			n := f.addNode(dirs[di], name, a, target)
			if n.isDir() {
				dirs = append(dirs, n)
			}
		}
	})
	<-c.done
	if c.errno != 0 {
		return fmt.Errorf("TREE: %v", c.errno)
	}
	f.mu.Lock()
	f.st.treeLoadMs = float64(time.Since(t0)) / 1e6
	f.st.treeBytes = bytes
	f.mu.Unlock()
	return nil
}
