package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"golang.org/x/sys/unix"
)

func createFile(t *testing.T, r *mountRig, name string, flags uint32, pe pathEntry) (uint64, uint64) {
	t.Helper()
	in := append(words32(flags, 0644, 0, 0), append([]byte(name), 0)...)
	id := r.issue(t, fCreate, 1, in)
	q := r.req(t, opCreate)
	b := q.Body.(*requestBody)
	if b.Truncate != (flags&unix.O_TRUNC != 0) || b.Exclusive != (flags&unix.O_EXCL != 0) || b.Name != name {
		t.Fatalf("wrong CREATE: %+v", b)
	}
	r.held(t)
	r.reply(t, q, &replyBody{Attrs: &pe.Attrs, Gen: &pe.Gen})
	out := r.answer(t, id, 0)
	return native.Uint64(out), native.Uint64(out[128:])
}

func TestMountF6CreateTruncate(t *testing.T) {
	for _, tc := range []struct {
		name        string
		flags, mask uint32
		size        uint64
		change      string
		local       bool
	}{
		{"first size zero", unix.O_TRUNC, 8, 0, "", true},
		{"CREATE echo", unix.O_TRUNC, 8, 0, "echo", true},
		{"another size", unix.O_TRUNC, 8, 1, "", false},
		{"another field", unix.O_TRUNC, 9, 0, "", false},
		{"file handle", unix.O_TRUNC, 8 | 64, 0, "", false},
		{"changed generation", unix.O_TRUNC, 8, 0, "change", false},
		{"another CHANGE after echo", unix.O_TRUNC, 8, 0, "twice", false},
		{"unmarked CHANGE", unix.O_TRUNC, 8, 0, "unmarked", false},
		{"FSYNC reply", unix.O_TRUNC, 8, 0, "fsync", false},
		{"CREATE without truncate", unix.O_EXCL, 8, 0, "", false},
		{"node from LOOKUP", 0, 8, 0, "lookup", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pe := fixture("f", 7, unix.S_IFREG|0644, 0)
			r := newRig(t, testOpen(), pe)
			var ino, fh uint64
			if tc.change == "lookup" {
				ino = r.lookup(t, 1, "f")
				fh = r.openFile(t, ino, 0)
			} else {
				ino, fh = createFile(t, r, "f", tc.flags, pe)
			}
			if tc.change == "echo" || tc.change == "twice" {
				r.sendChange(t, changed(pe, true))
			}
			if tc.change == "change" {
				pe.Gen.Ctime++
				pe.Attrs.Ctime++
				r.sendChange(t, changed(pe, false))
			}
			if tc.change == "twice" {
				r.sendChange(t, changed(pe, false))
			}
			if tc.change == "unmarked" {
				r.sendChange(t, changed(pe, false))
			}
			if tc.change == "fsync" {
				id := r.issue(t, fFsync, ino, append(words64(fh), words32(0, 0)...))
				r.reply(t, r.req(t, opFsync), &replyBody{})
				r.answer(t, id, 0)
			}
			id := r.issue(t, fSetattr, ino, setBody(tc.mask, tc.size, fh))
			if !tc.local {
				q := r.req(t, opSetattr)
				r.held(t)
				r.reply(t, q, &replyBody{Attrs: &pe.Attrs, Gen: &pe.Gen})
			}
			r.answer(t, id, 0)
			id = r.issue(t, fSetattr, ino, setBody(8, 0, 0))
			q := r.req(t, opSetattr)
			r.held(t)
			r.reply(t, q, &replyBody{Attrs: &pe.Attrs, Gen: &pe.Gen})
			r.answer(t, id, 0)
		})
	}
}

func TestMountF6EveryMutationWaits(t *testing.T) {
	for _, tc := range []struct {
		name string
		f    uint32
		op   uint16
	}{
		{"truncating open", fOpen, opOpen}, {"write", fWrite, opWrite}, {"regular mknod", fMknod, opCreate},
		{"mkdir", fMkdir, opMkdir}, {"symlink", fSymlink, opSymlink}, {"unlink", fUnlink, opUnlink},
		{"rmdir", fRmdir, opRmdir}, {"rename", fRename, opRename}, {"rename2", fRename2, opRename}, {"setattr", fSetattr, opSetattr},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pe := fixture("f", 2, unix.S_IFREG|0644, 1)
			r := newRig(t, testOpen(), pe)
			ino := r.lookup(t, 1, "f")
			fh := r.openFile(t, ino, unix.O_APPEND)
			node := ino
			var b []byte
			switch tc.f {
			case fOpen:
				b = words32(unix.O_TRUNC, 0)
			case fWrite:
				b = rwBody(fh, 0, 1, []byte("x"))
			case fMknod:
				node = 1
				b = append(words32(unix.S_IFREG|0644, 0, 0, 0), 'g', 0)
			case fMkdir:
				node = 1
				b = append(words32(0755, 0), 'g', 0)
			case fSymlink:
				node = 1
				b = []byte("g\x00f\x00")
			case fUnlink, fRmdir:
				node = 1
				b = []byte("f\x00")
			case fRename, fRename2:
				node = 1
				b = words64(1)
				if tc.f == fRename2 {
					b = append(b, words64(0)...)
				}
				b = append(b, []byte("f\x00g\x00")...)
			case fSetattr:
				b = setBody(8, 0, 0)
			}
			id := r.issue(t, tc.f, node, b)
			q := r.req(t, tc.op)
			if tc.f == fWrite && !q.Body.(*requestBody).Append {
				t.Fatal("lost O_APPEND")
			}
			r.held(t)
			r.reply(t, q, &replyBody{Errno: uint32(unix.ENOSPC)})
			r.answer(t, id, unix.ENOSPC)
		})
	}
}

func TestMountF6ReattachLostAcknowledgements(t *testing.T) {
	pe := fixture("log", 3, unix.S_IFREG|0644, 0)
	r := newRig(t, testOpen(), pe)
	ino := r.lookup(t, 1, "log")
	fh := r.openFile(t, ino, unix.O_APPEND)
	// Apply two appends and deliberately lose both acknowledgements.
	type applied struct {
		data  string
		reply *replyBody
		kid   uint64
	}
	table := map[uint64]applied{}
	var ids []uint64
	var file string
	for _, data := range []string{"one\n", "two\n"} {
		kid := r.issue(t, fWrite, ino, rwBody(fh, 0, uint32(len(data)), []byte(data)))
		q := r.req(t, opWrite)
		if !q.Body.(*requestBody).Append {
			t.Fatal("missing append flag")
		}
		file += string(q.Body.(*requestBody).Data)
		pe.Gen.Size = uint64(len(file))
		table[q.ID] = applied{data, &replyBody{Count: uint32(len(data)), GenAfter: pe.Gen}, kid}
		ids = append(ids, q.ID)
	}
	r.held(t)
	r.Close()
	r.until(t, func() bool { return r.d.stream == nil })
	prove := r.reattach(t, 2)
	if prove.Floor != ids[0] || prove.Body.(*proveBody).NextID != ids[1]+1 {
		t.Fatalf("wrong reattach floor/next id: %+v", prove)
	}
	for _, want := range ids {
		q := r.req(t, opWrite)
		if q.ID != want || q.Floor != ids[0] || string(q.Body.(*requestBody).Data) != table[want].data {
			t.Fatalf("wrong resend %+v", q)
		}
	}
	for i := len(ids) - 1; i >= 0; i-- {
		id := ids[i]
		v := table[id]
		r.reply(t, &mountMessage{Op: opWrite, ID: id}, v.reply)
		r.answer(t, v.kid, 0)
	}
	if file != "one\ntwo\n" {
		t.Fatalf("runner applied %q", file)
	}
	r.until(t, func() bool { return r.d.floor() == ids[1]+1 })
}

func TestMountESTALERetry(t *testing.T) {
	for _, f := range []uint32{fUnlink, fRmdir, fRename, fSetattr, fWrite} {
		for _, handle := range []bool{false, true} {
			if f != fSetattr && handle != (f == fWrite) {
				continue
			}
			name := map[uint32]string{fUnlink: "UNLINK", fRmdir: "RMDIR", fRename: "RENAME", fSetattr: "SETATTR", fWrite: "WRITE"}[f]
			if handle {
				name += " handle"
			}
			t.Run(name, func(t *testing.T) {
				old := fixture("f", 2, unix.S_IFREG|0644, 0)
				other := fixture("f", 3, unix.S_IFREG|0644, 0)
				r := newRig(t, testOpen(), old)
				ino := r.lookup(t, 1, "f")
				fh := r.openFile(t, ino, 0)
				node := ino
				op := uint16(opSetattr)
				var in []byte
				switch f {
				case fUnlink, fRmdir:
					node = 1
					op = opUnlink
					if f == fRmdir {
						op = opRmdir
					}
					in = []byte("f\x00")
				case fRename:
					node = 1
					op = opRename
					in = append(words64(1), []byte("f\x00g\x00")...)
				case fWrite:
					op = opWrite
					in = rwBody(fh, 0, 1, []byte("x"))
				case fSetattr:
					mask := uint32(8)
					if handle {
						mask |= 64
					}
					in = setBody(mask, 0, fh)
				}
				kid := r.issue(t, f, node, in)
				q := r.req(t, op)
				replacement := entryOf(other)
				replacement.Name = ""
				stale := &replyBody{Errno: errnoStale}
				if f == fSetattr {
					stale.Entry = &replacement
				}
				r.reply(t, q, stale)
				if !handle {
					if f != fSetattr {
						look := r.req(t, opLookup)
						e := entryOf(other)
						r.reply(t, look, &replyBody{Entry: &e})
					}
					retry := r.req(t, op)
					if retry.ID <= q.ID || retry.Body.(*requestBody).ID != other.Gen.ID {
						t.Fatalf("wrong retry %+v", retry)
					}
					r.reply(t, retry, stale)
				}
				r.answer(t, kid, unix.ESTALE)
				r.quiet(t)
			})
		}
	}
}

func TestMountInterruptAndMutationWindow(t *testing.T) {
	pe := fixture("f", 2, unix.S_IFREG|0644, 0)
	r := newRig(t, testOpen(), pe)
	ino := r.lookup(t, 1, "f")
	fh := r.openFile(t, ino, unix.O_APPEND)
	write := func() uint64 { return r.issue(t, fWrite, ino, rwBody(fh, 0, 1, []byte("x"))) }
	first := write()
	q := r.req(t, opWrite)
	r.issue(t, fInterrupt, 0, words64(first))
	cancel := r.next(t, msgTypeCancel, 0)
	if cancel.ID != q.ID {
		t.Fatal("canceled another request")
	}
	r.held(t)
	ack := &replyBody{Count: 1, GenAfter: pe.Gen}
	for range idTableWindow - 1 {
		kid := write()
		later := r.req(t, opWrite)
		if later.Floor != q.ID {
			t.Fatal("floor passed the interrupted but unacknowledged write")
		}
		r.reply(t, later, ack)
		r.answer(t, kid, 0)
	}
	held := write()
	r.held(t)
	r.quiet(t)
	r.reply(t, q, ack)
	r.answer(t, first, 0)
	last := r.req(t, opWrite)
	r.reply(t, last, &replyBody{Errno: uint32(unix.EINTR)})
	r.answer(t, held, unix.EINTR)

	kid := r.issue(t, fFsync, ino, append(words64(fh), words32(1, 0)...))
	fs := r.req(t, opFsync)
	r.issue(t, fInterrupt, 0, words64(kid))
	r.answer(t, kid, unix.EINTR)
	r.next(t, msgTypeCancel, 0)
	r.reply(t, fs, &replyBody{})

	r.Close()
	r.until(t, func() bool { return r.d.stream == nil })
	kid = write()
	r.issue(t, fInterrupt, 0, words64(kid))
	r.answer(t, kid, unix.EINTR)
	r.reattach(t, 2)
	r.quiet(t)
}

func TestMountENOSYSAndAccess(t *testing.T) {
	pe := fixture("f", 2, unix.S_IFREG|0644, 1)
	o := testOpen()
	o.Mode = 2
	r := newRig(t, o, pe)
	ino := r.lookup(t, 1, "f")
	r.call(t, fAccess, ino, words32(unix.X_OK, 0), unix.EACCES)
	r.call(t, fAccess, ino, words32(unix.W_OK, 0), unix.EROFS)
	r.call(t, fAccess, ino, words32(unix.R_OK, 0), 0)
	r.d.mu.Lock()
	r.d.accessEnosys = true
	r.d.mu.Unlock()
	r.call(t, fAccess, ino, words32(unix.R_OK, 0), unix.ENOSYS)
	r.call(t, 9999, ino, nil, unix.ENOSYS)
	// The xattr opcodes stay EOPNOTSUPP, answered here without the runner. ENOSYS is no switch for
	// them under gVisor: it hands ENOSYS to the caller and keeps sending (fuse-optimization plan A8,
	// scripts/mount-bench/lab/opcode-spec.sh, gVisor release-20261207.2).
	for _, op := range []uint32{fGetxattr, fListxattr, fSetxattr, fRemovexattr} {
		r.call(t, op, ino, words32(0, 0), unix.EOPNOTSUPP)
	}
	r.quiet(t)
	w := newRig(t, testOpen(), pe)
	ino = w.lookup(t, 1, "f")
	for range 1000 {
		fh := w.openFile(t, ino, 0)
		w.call(t, fRelease, ino, words64(fh), 0)
	}
	id := w.issue(t, fOpen, ino, words32(unix.O_TRUNC, 0))
	q := w.req(t, opOpen)
	w.reply(t, q, &replyBody{Errno: uint32(unix.ENOSYS)})
	w.answer(t, id, unix.EIO)
	// Inject the errno at the handler return boundary. The reply written to the fake
	// kernel must never permanently disable a supported opcode, even for local handlers.
	for _, op := range []uint32{fInit, fLookup, fGetattr, fSetattr, fReadlink, fSymlink, fMknod, fMkdir, fUnlink, fRmdir, fRename, fRename2, fLink, fOpen, fRead, fWrite, fStatfs, fRelease, fFsync, fFlush, fOpendir, fReaddir, fReleasedir, fFsyncdir, fAccess, fCreate, fIoctl, fFallocate, fSetxattr, fGetxattr, fListxattr, fRemovexattr} {
		w.id++
		k := &fuseCall{op: op, unique: w.id}
		w.d.kernelCall(w.s.dev, k, ino, nil, func(*fuseCall, uint64, []byte) ([]byte, unix.Errno) {
			return nil, unix.ENOSYS
		})
		w.answer(t, w.id, unix.EIO)
	}
}

func TestMountWorktreeRoundTrip(t *testing.T) {
	root := t.TempDir()
	r := newRig(t, testOpen())
	pe := fixture("created", 2, unix.S_IFREG|0644, 0)
	id := r.issue(t, fCreate, 1, append(words32(unix.O_EXCL|unix.O_RDWR, 0644, 0, 0), []byte("created\x00")...))
	q := r.req(t, opCreate)
	req := q.Body.(*requestBody)
	if req.Name != "created" || !req.Exclusive || len(req.Parent) != 0 {
		t.Fatal("wrong CREATE", req)
	}
	src := filepath.Join(root, req.Name)
	if err := os.WriteFile(src, nil, os.FileMode(req.Mode)); err != nil {
		t.Fatal(err)
	}
	r.reply(t, q, &replyBody{Attrs: &pe.Attrs, Gen: &pe.Gen})
	out := r.answer(t, id, 0)
	ino, fh := native.Uint64(out), native.Uint64(out[128:])
	id = r.issue(t, fWrite, ino, rwBody(fh, 0, 3, []byte("one")))
	q = r.req(t, opWrite)
	req = q.Body.(*requestBody)
	if !slices.Equal(req.Path, pe.Path) || req.ID != pe.Gen.ID || req.Offset != 0 {
		t.Fatal("wrong WRITE", req)
	}
	if err := os.WriteFile(src, req.Data, 0644); err != nil {
		t.Fatal(err)
	}
	pe.Attrs.Size, pe.Gen.Size = 3, 3
	r.reply(t, q, &replyBody{Count: 3, GenAfter: pe.Gen})
	r.answer(t, id, 0)
	id = r.issue(t, fRename, 1, append(words64(1), []byte("created\x00renamed\x00")...))
	q = r.req(t, opRename)
	req = q.Body.(*requestBody)
	if req.ID != pe.Gen.ID || req.Name != "created" || req.ToName != "renamed" {
		t.Fatal("wrong RENAME", req)
	}
	dst := filepath.Join(root, req.ToName)
	if err := os.Rename(src, dst); err != nil {
		t.Fatal(err)
	}
	r.reply(t, q, &replyBody{})
	r.answer(t, id, 0)
	r.call(t, fLookup, 1, []byte("created\x00"), unix.ENOENT)
	if r.lookup(t, 1, "renamed") != ino {
		t.Fatal("rename changed the open identity")
	}
	if got, err := os.ReadFile(dst); err != nil || string(got) != "one" {
		t.Fatalf("runner read %q, %v", got, err)
	}
	if err := os.WriteFile(dst, []byte("two"), 0644); err != nil {
		t.Fatal(err)
	}
	pe.Path = mountPath{"renamed"}
	r.sendChange(t, changed(pe, true))
	id = r.issue(t, fRead, ino, rwBody(fh, 0, 3, nil))
	q = r.req(t, opBulkread)
	names := q.Body.(*requestBody).Names
	if len(names) != 1 || names[0].Name != "renamed" {
		t.Fatal("the open file read an old name", names)
	}
	data, err := os.ReadFile(filepath.Join(root, names[0].Name))
	if err != nil {
		t.Fatal(err)
	}
	r.reply(t, q, &replyBody{Bulk: []bulkResult{{Name: names[0].Name, Data: data, Gen: pe.Gen}}})
	if got := r.answer(t, id, 0); string(got) != "two" {
		t.Fatalf("sandbox read %q", got)
	}
	id = r.issue(t, fUnlink, 1, []byte("renamed\x00"))
	q = r.req(t, opUnlink)
	req = q.Body.(*requestBody)
	if req.ID != pe.Gen.ID || req.Name != "renamed" {
		t.Fatal("wrong UNLINK", req)
	}
	if err := os.Remove(filepath.Join(root, req.Name)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dst); !os.IsNotExist(err) {
		t.Fatal("runner still has the removed name", err)
	}
	// A newer occupant at the same name can arrive before the empty UNLINK acknowledgement.
	next := fixture("renamed", 3, unix.S_IFREG|0644, 0)
	r.sendChange(t, changeItem{Kind: 3, Path: pe.Path}, changed(next, true))
	r.reply(t, q, &replyBody{})
	r.answer(t, id, 0)
	if r.lookup(t, 1, "renamed") == ino {
		t.Fatal("the delayed acknowledgement lost the replacement")
	}
	r.call(t, fRelease, ino, words64(fh), 0)
}

func TestMountReadOnlyModeHint(t *testing.T) {
	r := newRig(t, testOpen(), fixture("f", 2, unix.S_IFREG|0755, 0))
	ino := r.lookup(t, 1, "f")
	r.send(t, &mountMessage{Type: msgTypeMode, Body: &modeBody{Refused: true}})
	r.until(t, func() bool { return r.d.refused })
	r.call(t, fOpen, ino, words32(unix.O_RDWR, 0), unix.EROFS)
	r.send(t, &mountMessage{Type: msgTypeMode, Body: &modeBody{}})
	r.until(t, func() bool { return !r.d.refused })
	r.openFile(t, ino, unix.O_RDWR)
	r.call(t, fAccess, ino, words32(unix.X_OK, 0), 0)
	r.quiet(t)
}
