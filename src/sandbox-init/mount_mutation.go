package main

import (
	"slices"

	"golang.org/x/sys/unix"
)

func (d *mountDaemon) reservedPath(p mountPath) bool {
	for _, local := range d.open.Locals {
		if len(p) < len(local) {
			continue
		}
		match := true
		for i := range local {
			if local[i] != p[i] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

// holdsLocal reports whether a local directory lies below p. Moving or removing p would carry the place of that
// local directory away; the runner refuses it too.
func (d *mountDaemon) holdsLocal(p mountPath) bool {
	for _, local := range d.open.Locals {
		if len(local) > len(p) && slices.Equal(local[:len(p)], p) {
			return true
		}
	}
	return false
}

// P sends an observed entry on SETATTR/ESTALE. UNLINK, RMDIR and RENAME have an empty error
// body, so resolve their name by LOOKUP before the single retry. Never retarget an open handle.
func (d *mountDaemon) pathMutation(k *fuseCall, op uint16, b *requestBody, p mountPath, handle bool, apply func(*replyBody, mountFileID)) (*replyBody, unix.Errno) {
	request := func(req *requestBody) (*replyBody, unix.Errno) {
		return d.request(k, op, req, rpcOptions{chunk: func(r *replyBody) { apply(r, req.ID) }})
	}
	r, e := request(b)
	if e != unix.ESTALE {
		return r, e
	}
	if handle {
		return r, e
	}
	retry := *b
	if r.Entry != nil {
		if r.Entry.Kind == entryRefused {
			return nil, runnerErrno(r.Entry.Errno)
		}
		retry.ID = r.Entry.Gen.ID
	} else {
		n, e := d.remoteLookup(k, p)
		if e != 0 {
			return nil, e
		}
		retry.ID = n.Gen.ID
	}
	return request(&retry)
}

func fuseTime(valid *uint32, bit uint32, now bool, sec uint64, nsec uint32) (uint8, int64) {
	if *valid&bit == 0 {
		return timeNone, 0
	}
	switch {
	case now || nsec == unix.UTIME_NOW:
		return timeNow, 0
	case nsec == unix.UTIME_OMIT:
		*valid &^= bit
		return timeNone, 0
	default:
		return timeValue, int64(sec)*1e9 + int64(nsec)
	}
}

func (d *mountDaemon) setattr(k *fuseCall, n *mountNode, p []byte) ([]byte, unix.Errno) {
	elide := n.createTrunc
	n.createTrunc = false // the first SETATTR consumes it even if this call fails
	if len(p) < 88 {
		return nil, unix.EIO
	}
	mask := native.Uint32(p)
	size := native.Uint64(p[16:])
	if elide && mask == 8 && size == 0 && n.Attrs.Size == 0 && d.cache.trusted(n.path()) && !d.refused && d.open.Mode == 1 {
		return d.attributes(n, false), 0
	}
	if mask&6 != 0 {
		return nil, unix.EPERM
	}
	if mask&^0x3ff != 0 {
		return nil, unix.EOPNOTSUPP
	}
	path := n.path()
	if d.reservedPath(path) {
		return nil, unix.EBUSY
	}
	handle := mask&64 != 0
	if handle {
		h := d.handles[native.Uint64(p[8:])]
		if h == nil || h.n != n {
			return nil, unix.EBADF
		}
	}
	b := &requestBody{Path: path, ID: n.Gen.ID}
	if mask&1 != 0 {
		b.Valid |= setattrMode
		b.SetMode = native.Uint32(p[68:])
	}
	if mask&8 != 0 {
		b.Valid |= setattrSize
		b.SetSize = size
	}
	if mask&(16|128) != 0 {
		b.Valid |= setattrAtime
	}
	if mask&(32|256) != 0 {
		b.Valid |= setattrMtime
	}
	b.AtimeKind, b.Atime = fuseTime(&b.Valid, setattrAtime, mask&128 != 0, native.Uint64(p[32:]), native.Uint32(p[56:]))
	b.MtimeKind, b.Mtime = fuseTime(&b.Valid, setattrMtime, mask&256 != 0, native.Uint64(p[40:]), native.Uint32(p[60:]))
	if d.writeBehind {
		return d.writeBehindSetattr(k, n, b, path)
	}
	var updated *mountNode
	_, e := d.pathMutation(k, opSetattr, b, path, handle, func(r *replyBody, _ mountFileID) {
		entry := n.mountProtoEntry
		entry.Attrs, entry.Gen = *r.Attrs, *r.Gen
		updated = d.cache.put(path, entry, b.Valid&setattrSize != 0, false)
	})
	if e != 0 {
		return nil, e
	}
	if updated == nil || updated.gone {
		return nil, unix.ESTALE
	}
	return d.attributes(updated, false), 0
}

func (d *mountDaemon) namedMutation(k *fuseCall, parent *mountNode, p []byte) ([]byte, unix.Errno) {
	b := &requestBody{Parent: parent.path()}
	var op uint16
	var flags uint32
	count := 1
	switch k.op {
	case fCreate:
		if len(p) < 16 {
			return nil, unix.EIO
		}
		flags, b.Mode = native.Uint32(p), native.Uint32(p[4:])&^native.Uint32(p[8:])
		b.Truncate, b.Exclusive = flags&unix.O_TRUNC != 0, flags&unix.O_EXCL != 0
		op, p = opCreate, p[16:]
	case fMknod:
		if len(p) < 16 {
			return nil, unix.EIO
		}
		b.Mode = native.Uint32(p) &^ native.Uint32(p[8:])
		if t := b.Mode & unix.S_IFMT; t != 0 && t != unix.S_IFREG {
			return nil, unix.EPERM
		}
		b.Exclusive = true
		op, p = opCreate, p[16:]
	case fMkdir:
		if len(p) < 8 {
			return nil, unix.EIO
		}
		b.Mode = native.Uint32(p) &^ native.Uint32(p[4:])
		op, p = opMkdir, p[8:]
	case fSymlink:
		op, count = opSymlink, 2
	case fUnlink:
		op = opUnlink
	case fRmdir:
		op = opRmdir
	case fRename, fRename2:
		if len(p) < 8 {
			return nil, unix.EIO
		}
		to := d.cache.nodes[native.Uint64(p)]
		if to == nil || to.gone {
			return nil, unix.ESTALE
		}
		b.ToParent = to.path()
		if k.op == fRename2 {
			if len(p) < 16 {
				return nil, unix.EIO
			}
			if native.Uint32(p[8:]) != 0 {
				return nil, unix.EINVAL
			}
			p = p[16:]
		} else {
			p = p[8:]
		}
		op, count = opRename, 2
	default:
		return nil, unix.EIO
	}
	names, e := fuseNames(p, count)
	if e != 0 {
		return nil, e
	}
	b.Name = names[0]
	path, e := childPath(b.Parent, b.Name)
	if e != 0 {
		return nil, e
	}
	if d.reservedPath(path) || (op == opRename || op == opUnlink || op == opRmdir) && d.holdsLocal(path) {
		return nil, unix.EBUSY
	}
	switch op {
	case opSymlink:
		b.Target = names[1]
		if len(b.Target) > 4095 {
			return nil, unix.ENAMETOOLONG
		}
	case opRename:
		b.ToName = names[1]
		dst, e := childPath(b.ToParent, b.ToName)
		if e != 0 {
			return nil, e
		}
		if d.reservedPath(dst) || d.holdsLocal(dst) {
			return nil, unix.EBUSY
		}
	}
	if d.writeBehind {
		return d.writeBehindNamed(k, parent, op, b, path, flags)
	}
	if op == opRename || op == opUnlink || op == opRmdir {
		return d.removeOrRenameNow(k, parent, op, b, path)
	}
	var child *mountNode
	made := false // the reply named the new object's id
	_, e = d.request(k, op, b, rpcOptions{chunk: func(r *replyBody) {
		switch {
		case op == opCreate:
			entry := mountProtoEntry{Kind: entryServed, Type: objTypeFile, Attrs: *r.Attrs, Gen: *r.Gen}
			child = d.cache.put(path, entry, true, false)
			if child != nil {
				child.createTrunc = k.op == fCreate && b.Truncate && child.Attrs.Size == 0
				child.createEcho = false
			}
		case r.Gen != nil: // MKDIR or SYMLINK from a runner that sends the generation: the entry LOOKUP would give
			entry := mountProtoEntry{Kind: entryServed, Type: objTypeDir, Attrs: *r.Attrs, Gen: *r.Gen}
			if op == opSymlink {
				entry.Type, entry.Target = objTypeLink, b.Target
			}
			child, made = d.cache.put(path, entry, false, false), true
		}
	}})
	if e != 0 {
		return nil, e
	}
	if op != opCreate && !made {
		// An older runner's MKDIR and SYMLINK return attrs only. Get the id before issuing a kernel reference.
		child, e = d.remoteLookup(k, path)
		if e != 0 {
			if e == unix.EINTR {
				e = unix.EIO
			}
			return nil, e
		}
	}
	if child == nil || child.gone {
		return nil, unix.ESTALE
	}
	out := d.attributes(child, true)
	if k.op == fCreate {
		_, opened := d.newHandle(child, flags)
		out = append(out, opened...)
	}
	return out, 0
}

// removeOrRenameNow sends an UNLINK, RMDIR or RENAME and answers it with the runner's reply.
func (d *mountDaemon) removeOrRenameNow(k *fuseCall, parent *mountNode, op uint16, b *requestBody, path mountPath) ([]byte, unix.Errno) {
	child, e := d.lookup(k, parent, path)
	if e != 0 {
		return nil, e
	}
	b.ID = child.Gen.ID
	_, e = d.pathMutation(k, op, b, path, false, func(_ *replyBody, id mountFileID) {
		n := d.cache.find(path)
		if n == nil || n.Gen.ID != id {
			return
		} // A watcher already reported the removal or a replacement at this name.
		if op == opRename {
			to := d.cache.find(b.ToParent)
			if to != nil && (n.parent != to || n.Name != b.ToName) {
				d.cache.remove(to.children[b.ToName])
				delete(n.parent.children, n.Name)
				d.cache.changed(n)
				d.cache.treeBytes -= nodeBytes(n.mountProtoEntry)
				n.parent, n.Name = to, b.ToName
				d.cache.treeBytes += nodeBytes(n.mountProtoEntry)
				if to.children == nil {
					to.children = make(map[string]*mountNode)
				}
				to.children[n.Name] = n
				if to.dirLRU == nil {
					to.dirLRU = d.cache.dirs.PushFront(to)
				}
			}
		} else {
			d.cache.remove(n)
			d.cache.forgetTrust(path)
		}
	})
	return nil, e
}
