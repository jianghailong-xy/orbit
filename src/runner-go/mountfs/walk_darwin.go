//go:build darwin

package mountfs

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"
)

// The walk on macOS (plan §3.1, §3.2, §6.7.3). macOS has no openat2, so the runner walks itself:
// each component is opened relative to the handle before it with O_NOFOLLOW_ANY, which refuses a
// symlink anywhere in what it resolves, and O_DIRECTORY, which refuses a file used as a directory
// (and so `file/..namedfork/rsrc`). Before the open the component is looked at with fstatat
// without following, so a dataless file or directory is refused without being opened (E24); after
// it, the handle is checked: its device is the root's (E27), its final path (F_GETPATH) is the
// root's joined with the requested components, and its stored name (ATTR_CMN_NAME) equals the
// requested component byte for byte. APFS matches names without regard to case on most volumes,
// and to Unicode normalization on every volume; the stored-name check is what makes `README.TXT`
// and an NFD `é` absent when `README.txt` and an NFC `é` are stored (E8, E14).
//
// libSystem is reached through golang.org/x/sys/unix, and for the two calls it lacks
// (getattrlistat, fgetattrlist) through the syscall numbers, as it has to be without cgo
// (docs/dependency-security.md).

const (
	maxFullPathBytes = 1023 // §4: macOS PATH_MAX (1,024), less the NUL

	// O_NOFOLLOW_ANY refuses a link at any component, the last included; macOS refuses it beside
	// O_NOFOLLOW with EINVAL.
	walkOpen = unix.O_NOFOLLOW_ANY | unix.O_CLOEXEC

	verdictCacheSize = 8192
	verdictSettle    = 2 * time.Second

	// <sys/attr.h>
	attrBitMapCount = 5
	attrCmnName     = 0x00000001
	attrCmnModtime  = 0x00000400
	attrCmnAcctime  = 0x00001000
	fsoptNofollow   = 0x00000001

	// <sys/stat.h>: UTIME_NOW and UTIME_OMIT are not in x/sys/unix for darwin.
	utimeNow  = -1
	utimeOmit = -2
)

// darwinErrnos maps the macOS errnos the walk can meet that differ from Linux's. Below 35 the two
// agree, except 11 (EDEADLK on macOS, EAGAIN on Linux).
var darwinErrnos = map[unix.Errno]Errno{
	unix.EDEADLK:      35,
	unix.EAGAIN:       11,
	unix.ENAMETOOLONG: ENAMETOOLONG,
	unix.ENOSYS:       ENOSYS,
	unix.ENOTEMPTY:    ENOTEMPTY,
	unix.ELOOP:        ELOOP,
	unix.EOPNOTSUPP:   EOPNOTSUPP,
	unix.ENOTSUP:      EOPNOTSUPP,
	unix.ESTALE:       ESTALE,
	unix.EDQUOT:       EDQUOT,
	unix.ENOATTR:      EOPNOTSUPP,
}

// An objStat is what one fstatat without following says of an object.
type objStat struct {
	id                  FileID
	typ                 int // ObjType*
	mode                uint32
	nlink               uint32
	size                uint64
	mtime, atime, ctime int64
	foreign             bool // on another device than the root: a mount point (E27, E28)
	// reparse is "refused with EACCES whatever it is": on macOS, a dataless file or directory
	// (SF_DATALESS), whose contents are not on the disk and would be downloaded by an open (E24).
	reparse bool
}

// A root is the worktree's root handle with what §3.1 records of it.
type root struct {
	fd    int
	final string // the handle's final path (F_GETPATH)
	dev   uint64
	now   func() time.Time

	vmu      sync.Mutex
	verdicts map[uint64]dirVerdict
}

type dirVerdict struct {
	mtime, ctime int64
	repo         bool
}

// Test seams. datalessForTest marks an object as dataless, as SF_DATALESS would, for a spec on a
// machine where no file can be made dataless (only a File Provider can, under an entitlement the
// runner does not have); openedForTest is told of every object the walk opens.
var (
	datalessForTest func(FileID) bool
	openedForTest   func(FileID)
)

// openRoot makes §6.7.6's checks of the worktree and opens its handle.
func openRoot(path string, now func() time.Time) (*root, error) {
	var uts unix.Utsname
	if err := unix.Uname(&uts); err == nil {
		release := unix.ByteSliceToString(uts.Release[:])
		if !darwinAtLeast(release, 20) { // Darwin 20 is macOS 11
			return nil, fmt.Errorf("A mount needs macOS 11 or later on the session's machine; this one runs Darwin %s.", release)
		}
	}
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, fmt.Errorf("The worktree %s could not be opened: %v.", path, err)
	}
	r := &root{fd: fd, now: now, verdicts: map[uint64]dirVerdict{}}
	fail := func(format string, args ...any) (*root, error) {
		unix.Close(fd)
		return nil, fmt.Errorf(format, args...)
	}
	var fs unix.Statfs_t
	if err := unix.Fstatfs(fd, &fs); err != nil {
		return fail("The worktree's file system could not be read: %v.", err)
	}
	if name := unix.ByteSliceToString(fs.Fstypename[:]); name != "apfs" {
		return fail("The worktree is on a file system a mount cannot serve (%s). A mount on a Mac serves APFS only.", name)
	}
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		return fail("The worktree's root could not be read: %v.", err)
	}
	r.dev = uint64(uint32(st.Dev))
	final, err := fdPath(fd)
	if err != nil {
		return fail("The worktree's final path could not be read: %v.", err)
	}
	r.final = final
	return r, nil
}

func darwinAtLeast(release string, major int) bool {
	maj, err := strconv.Atoi(strings.SplitN(release, ".", 2)[0])
	return err != nil || maj >= major
}

func (r *root) close() { unix.Close(r.fd) }

func (r *root) maxFullPath() int { return maxFullPathBytes }

func errnoOf(err error) Errno {
	var e unix.Errno
	if errors.As(err, &e) {
		if e == 0 {
			return OK
		}
		if m, ok := darwinErrnos[e]; ok {
			return m
		}
		if e < 35 {
			return Errno(e)
		}
		return EIO
	}
	if err == nil {
		return OK
	}
	return EIO
}

// fdPath is fcntl(F_GETPATH): the path the system has for a handle.
func fdPath(fd int) (string, error) {
	buf := make([]byte, unix.PathMax)
	if _, _, e := syscall.Syscall(syscall.SYS_FCNTL, uintptr(fd), uintptr(unix.F_GETPATH), uintptr(unsafe.Pointer(&buf[0]))); e != 0 {
		return "", e
	}
	return unix.ByteSliceToString(buf), nil
}

// The buffer of an ATTR_CMN_NAME request: the length, then an attrreference to the name.
type nameAttrs struct {
	length uint32
	offset int32
	size   uint32
	name   [1024]byte // 255 UTF-16 units of a name are at most 765 bytes of UTF-8
}

func nameRequest() unix.Attrlist {
	return unix.Attrlist{Bitmapcount: attrBitMapCount, Commonattr: attrCmnName}
}

func (b *nameAttrs) value() (string, bool) {
	start := int(unsafe.Offsetof(b.offset)) + int(b.offset)
	end := start + int(b.size)
	whole := unsafe.Slice((*byte)(unsafe.Pointer(b)), unsafe.Sizeof(*b))
	if b.size == 0 || start < int(unsafe.Offsetof(b.name)) || end > len(whole) || end > int(b.length) {
		return "", false
	}
	return unix.ByteSliceToString(whole[start:end]), true
}

// storedName is the name the file system stores for name in the directory dirfd, without
// following a link (getattrlistat ATTR_CMN_NAME), or for the handle itself when name is "".
func storedName(fd int, name string) (string, Errno) {
	al := nameRequest()
	var buf nameAttrs
	var e syscall.Errno
	if name == "" {
		_, _, e = syscall.Syscall6(unix.SYS_FGETATTRLIST, uintptr(fd), uintptr(unsafe.Pointer(&al)),
			uintptr(unsafe.Pointer(&buf)), unsafe.Sizeof(buf), 0, 0)
	} else {
		p, err := unix.BytePtrFromString(name)
		if err != nil {
			return "", EINVAL
		}
		_, _, e = syscall.Syscall6(unix.SYS_GETATTRLISTAT, uintptr(fd), uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(&al)),
			uintptr(unsafe.Pointer(&buf)), unsafe.Sizeof(buf), fsoptNofollow)
	}
	if e != 0 {
		return "", errnoOf(e)
	}
	got, ok := buf.value()
	if !ok {
		return "", EIO
	}
	return got, OK
}

func (r *root) fill(st *unix.Stat_t) objStat {
	o := objStat{
		id:    FileID{Dev: uint64(uint32(st.Dev)), Ino: st.Ino, Btime: st.Btim.Nano()},
		mode:  uint32(st.Mode),
		nlink: uint32(st.Nlink),
		size:  uint64(st.Size),
		mtime: st.Mtim.Nano(),
		atime: st.Atim.Nano(),
		ctime: st.Ctim.Nano(),
	}
	switch uint32(st.Mode) & unix.S_IFMT {
	case unix.S_IFREG:
		o.typ = ObjTypeFile
	case unix.S_IFDIR:
		o.typ = ObjTypeDir
	case unix.S_IFLNK:
		o.typ = ObjTypeLink
	case unix.S_IFIFO:
		o.typ = ObjTypeFIFO
	case unix.S_IFSOCK:
		o.typ = ObjTypeSock
	case unix.S_IFCHR:
		o.typ = ObjTypeChar
	case unix.S_IFBLK:
		o.typ = ObjTypeBlock
	}
	o.foreign = o.id.Dev != r.dev
	o.reparse = st.Flags&unix.SF_DATALESS != 0 || (datalessForTest != nil && datalessForTest(o.id))
	return o
}

// statAt is fstatat without following (§3.1), with the stored-name check: a name the file system
// matched to an object stored under another spelling (case, normalization) is ENOENT. Name ""
// stats the handle itself.
func (r *root) statAt(fd int, name string) (objStat, Errno) {
	var st unix.Stat_t
	var err error
	if name == "" {
		err = unix.Fstat(fd, &st)
	} else {
		err = unix.Fstatat(fd, name, &st, unix.AT_SYMLINK_NOFOLLOW)
	}
	if err != nil {
		return objStat{}, errnoOf(err)
	}
	if name != "" {
		stored, e := storedName(fd, name)
		if e != OK {
			return objStat{}, e
		}
		if stored != name {
			return objStat{}, ENOENT
		}
	}
	return r.fill(&st), OK
}

// A dir is a directory the walk reached: the root, or a directory under it, by its handle.
type dir struct {
	r     *root
	fd    int
	comps Path
	st    objStat
}

func (d *dir) close() {
	if d.fd != d.r.fd {
		unix.Close(d.fd)
	}
}

func opened(st objStat) {
	if openedForTest != nil {
		openedForTest(st.id)
	}
}

// openDirAt opens one component as a directory: looked at first without following (a link is
// ELOOP, a mount point EXDEV, a dataless directory EACCES and never opened), then opened with
// O_NOFOLLOW_ANY and checked to be the object looked at.
func (r *root) openDirAt(parent int, name string) (int, objStat, Errno) {
	st, e := r.statAt(parent, name)
	switch {
	case e != OK:
	case st.typ == ObjTypeLink:
		e = ELOOP
	case st.foreign:
		e = EXDEV
	case st.typ != ObjTypeDir:
		e = ENOTDIR
	case st.reparse:
		e = EACCES
	}
	if e != OK {
		return -1, st, e
	}
	fd, err := unix.Openat(parent, name, unix.O_RDONLY|unix.O_DIRECTORY|walkOpen, 0)
	if err != nil {
		return -1, objStat{}, errnoOf(err)
	}
	opened(st)
	after, e := r.statAt(fd, "")
	if e != OK || after.id != st.id || after.foreign || after.typ != ObjTypeDir {
		unix.Close(fd)
		return -1, st, ENOENT // E44
	}
	return fd, after, OK
}

// walk opens the directory at comps. An embedded repository on the way is ENOENT (E5); the handle
// it returns has passed §3.2's final-path check.
func (r *root) walk(comps Path) (*dir, Errno) {
	cur := r.fd
	var st objStat
	if len(comps) == 0 {
		var e Errno
		if st, e = r.statAt(r.fd, ""); e != OK {
			return nil, e
		}
		return &dir{r: r, fd: r.fd, st: st}, OK
	}
	for _, name := range comps {
		fd, s, e := r.openDirAt(cur, name)
		if cur != r.fd {
			unix.Close(cur)
		}
		if e != OK {
			return nil, e
		}
		if r.verdict(fd, s) {
			unix.Close(fd)
			return nil, ENOENT
		}
		cur, st = fd, s
	}
	if !r.finalPathIs(cur, comps, "") {
		unix.Close(cur)
		return nil, ENOENT
	}
	return &dir{r: r, fd: cur, comps: comps, st: st}, OK
}

// finalPathIs is §3.2's first check: the handle's final path is the root's joined with the
// request's components, byte for byte, and the handle's stored name is the last of them.
func (r *root) finalPathIs(fd int, comps Path, name string) bool {
	got, err := fdPath(fd)
	if err != nil {
		return false
	}
	var b strings.Builder
	b.WriteString(r.final)
	for _, c := range comps {
		b.WriteByte('/')
		b.WriteString(c)
	}
	last := name
	if name != "" {
		b.WriteByte('/')
		b.WriteString(name)
	} else if len(comps) > 0 {
		last = comps[len(comps)-1]
	}
	if got != b.String() {
		return false
	}
	if last == "" {
		return true
	}
	stored, e := storedName(fd, "")
	return e == OK && stored == last
}

// verdict says whether a directory, by its own handle, is an embedded repository (git's test: a
// HEAD file, an objects directory and a refs directory in it). APFS has no case-folding attribute
// per directory, so there is no fold verdict on macOS.
func (r *root) verdict(fd int, st objStat) (repo bool) {
	r.vmu.Lock()
	v, ok := r.verdicts[st.id.Ino]
	r.vmu.Unlock()
	if ok && v.mtime == st.mtime && v.ctime == st.ctime {
		return v.repo
	}
	head, e1 := r.statAt(fd, "HEAD")
	objects, e2 := r.statAt(fd, "objects")
	refs, e3 := r.statAt(fd, "refs")
	repo = e1 == OK && e2 == OK && e3 == OK && (head.typ == ObjTypeFile || head.typ == ObjTypeLink) &&
		objects.typ == ObjTypeDir && refs.typ == ObjTypeDir
	if r.now().UnixNano()-st.ctime >= int64(verdictSettle) {
		r.vmu.Lock()
		if len(r.verdicts) >= verdictCacheSize {
			r.verdicts = map[uint64]dirVerdict{}
		}
		r.verdicts[st.id.Ino] = dirVerdict{mtime: st.mtime, ctime: st.ctime, repo: repo}
		r.vmu.Unlock()
	}
	return repo
}

// childVerdict is verdict for a directory seen only by its parent's listing.
func (d *dir) childVerdict(name string, st objStat) (repo, fold bool) {
	r := d.r
	r.vmu.Lock()
	v, ok := r.verdicts[st.id.Ino]
	r.vmu.Unlock()
	if ok && v.mtime == st.mtime && v.ctime == st.ctime {
		return v.repo, false
	}
	fd, s, e := r.openDirAt(d.fd, name)
	if e != OK {
		return false, false
	}
	defer unix.Close(fd)
	return r.verdict(fd, s), false
}

func (d *dir) stat(name string) (objStat, Errno) { return d.r.statAt(d.fd, name) }

func (d *dir) readlink(name string) (string, Errno) {
	buf := make([]byte, maxFullPathBytes+1)
	n, err := unix.Readlinkat(d.fd, name, buf)
	if err != nil {
		return "", errnoOf(err)
	}
	if n > maxFullPathBytes {
		return "", ENAMETOOLONG
	}
	return string(buf[:n]), OK
}

// listing opens the directory again for reading its entries, from the start.
func (d *dir) listing() (*os.File, Errno) {
	fd, err := unix.Openat(d.fd, ".", unix.O_RDONLY|unix.O_DIRECTORY|walkOpen, 0)
	if err != nil {
		return nil, errnoOf(err)
	}
	return os.NewFile(uintptr(fd), ""), OK
}

// names lists the directory, giving up past limit entries (EFBIG, §4).
func (d *dir) names(limit int) ([]string, Errno) {
	f, e := d.listing()
	if e != OK {
		return nil, e
	}
	defer f.Close()
	var out []string
	for {
		batch, err := f.Readdirnames(4096)
		out = append(out, batch...)
		if len(out) > limit {
			return nil, EFBIG
		}
		if err != nil && !errors.Is(err, io.EOF) {
			return nil, errnoOf(err)
		}
		if err != nil || len(batch) == 0 {
			return out, OK
		}
	}
}

// openChild opens a name in the directory through its handle, never following a link and never
// blocking on a FIFO, and makes §3.2's checks against the stat taken before: same object, on the
// root's device, at the path asked for, under the stored name asked for.
func (d *dir) openChild(name string, before objStat, flags int) (int, Errno) {
	if before.reparse {
		return -1, EACCES // E24: never opened
	}
	fd, err := unix.Openat(d.fd, name, flags|walkOpen|unix.O_NONBLOCK, 0)
	if err != nil {
		return -1, errnoOf(err)
	}
	opened(before)
	after, e := d.r.statAt(fd, "")
	if e != OK || after.foreign || after.id != before.id || after.typ != before.typ || !d.r.atPath(fd, after, d.comps, name) {
		unix.Close(fd)
		return -1, ENOENT // E44
	}
	return fd, OK
}

// atPath is §3.2's final-path check for a handle opened under a directory the walk reached. A
// file with more than one link is one object with several names, and F_GETPATH and ATTR_CMN_NAME
// may report any of them; for it, the stored name was checked in the directory before the open
// (statAt) and the identity after, which together place it at the path asked for.
func (r *root) atPath(fd int, st objStat, comps Path, name string) bool {
	if st.typ != ObjTypeDir && st.nlink > 1 {
		return true
	}
	return r.finalPathIs(fd, comps, name)
}

// openFile opens a regular file for reading or writing (§3.2: for a write, with a link count of 1).
func (d *dir) openFile(name string, before objStat, write, appendTo bool) (*os.File, Errno) {
	flags := unix.O_RDONLY
	if write {
		flags = unix.O_WRONLY
		if appendTo {
			flags |= unix.O_APPEND
		}
	}
	fd, e := d.openChild(name, before, flags)
	if e != OK {
		return nil, e
	}
	if write {
		if st, e := d.r.statAt(fd, ""); e != OK || st.nlink != 1 {
			unix.Close(fd)
			return nil, ENOENT
		}
	}
	return os.NewFile(uintptr(fd), name), OK
}

// openDir opens a child directory as a dir of its own.
func (d *dir) openDir(name string, before objStat) (*dir, Errno) {
	fd, e := d.openChild(name, before, unix.O_RDONLY|unix.O_DIRECTORY)
	if e != OK {
		return nil, e
	}
	comps := append(append(Path{}, d.comps...), name)
	return &dir{r: d.r, fd: fd, comps: comps, st: before}, OK
}

func (d *dir) fstat(f *os.File) (objStat, Errno) { return d.r.statAt(int(f.Fd()), "") }

// create makes a regular file that must not exist, with exactly the mode asked for, and checks it
// after the open; a failed check removes what it made (§3.2). On a case-insensitive volume a name
// that differs from an existing one only by case is EEXIST, which O_EXCL answers (§5.6).
func (d *dir) create(name string, mode uint32) (objStat, Errno) {
	fd, err := unix.Openat(d.fd, name, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NONBLOCK|walkOpen, mode)
	if err != nil {
		return objStat{}, errnoOf(err)
	}
	defer unix.Close(fd)
	_ = unix.Fchmod(fd, mode) // the sandbox's umask already applied; the runner's must not apply again
	st, e := d.r.statAt(fd, "")
	if e != OK || st.foreign || st.typ != ObjTypeFile || !d.r.atPath(fd, st, d.comps, name) {
		d.undo(name, st, 0)
		return objStat{}, ENOENT
	}
	return st, OK
}

// undo removes a just-made object whose check failed, if the name still holds it.
func (d *dir) undo(name string, made objStat, flags int) {
	if now, e := d.stat(name); e == OK && now.id == made.id {
		_ = unix.Unlinkat(d.fd, name, flags)
	}
}

func (d *dir) mkdir(name string, mode uint32) (objStat, Errno) {
	if err := unix.Mkdirat(d.fd, name, mode); err != nil {
		return objStat{}, errnoOf(err)
	}
	made, e := d.stat(name)
	if e != OK {
		return objStat{}, ENOENT
	}
	fd, e := d.openChild(name, made, unix.O_RDONLY|unix.O_DIRECTORY)
	if e != OK {
		d.undo(name, made, unix.AT_REMOVEDIR)
		return objStat{}, ENOENT
	}
	defer unix.Close(fd)
	_ = unix.Fchmod(fd, mode)
	st, e := d.r.statAt(fd, "")
	if e != OK {
		return objStat{}, ENOENT
	}
	return st, OK
}

func (d *dir) symlink(name, target string) (objStat, Errno) {
	if err := unix.Symlinkat(target, d.fd, name); err != nil {
		return objStat{}, errnoOf(err)
	}
	st, e := d.stat(name)
	if e != OK {
		return objStat{}, ENOENT
	}
	if got, e := d.readlink(name); e != OK || st.typ != ObjTypeLink || st.foreign || got != target {
		d.undo(name, st, 0)
		return objStat{}, ENOENT
	}
	return st, OK
}

func (d *dir) unlink(name string) Errno { return errnoOf(unix.Unlinkat(d.fd, name, 0)) }

func (d *dir) rmdir(name string) Errno { return errnoOf(unix.Unlinkat(d.fd, name, unix.AT_REMOVEDIR)) }

// Rename flags as the protocol carries them (§5.5): Linux's values, which renameatx_np takes as
// RENAME_EXCL and RENAME_SWAP.
const (
	renameNoReplace = 1
	renameExchange  = 2
)

// rename is renameatx_np. The mount has already decided what the target name holds, by its
// stored name. On a case-insensitive volume the system may still find another object under a
// spelling that differs only by case or normalization; replacing it would remove a file the
// sandbox was never shown at that name, so that is EEXIST, unless it is the object being renamed
// (a rename that changes only case or normalization, which APFS makes in place, §5.6).
func (d *dir) rename(name string, to *dir, toName string, flags uint32) Errno {
	var native uint32
	if flags&renameNoReplace != 0 {
		native |= unix.RENAME_EXCL
	}
	if flags&renameExchange != 0 {
		native |= unix.RENAME_SWAP
	}
	if native == 0 {
		var there, src unix.Stat_t
		if unix.Fstatat(to.fd, toName, &there, unix.AT_SYMLINK_NOFOLLOW) == nil {
			if stored, e := storedName(to.fd, toName); e == OK && stored != toName {
				if unix.Fstatat(d.fd, name, &src, unix.AT_SYMLINK_NOFOLLOW) != nil || src.Ino != there.Ino || src.Dev != there.Dev {
					return EEXIST
				}
			}
		}
	}
	return errnoOf(unix.RenameatxNp(d.fd, name, to.fd, toName, native))
}

// attributeHandle opens the verified object for a change of its attributes: a mode or times are
// set on the handle, so a name swapped after the stat cannot redirect them. macOS has no O_PATH,
// so a file is opened for reading, or for writing when its mode allows only that, or for events
// only; a regular file must have a link count of 1, as for a write of its contents.
func (d *dir) attributeHandle(name string, before objStat) (int, Errno) {
	var fd int
	e := EACCES
	if before.typ == ObjTypeDir {
		fd, e = d.openChild(name, before, unix.O_RDONLY|unix.O_DIRECTORY)
	} else {
		for _, flags := range []int{unix.O_RDONLY, unix.O_WRONLY, unix.O_EVTONLY} {
			if fd, e = d.openChild(name, before, flags); e != EACCES {
				break
			}
		}
	}
	if e == OK && before.typ == ObjTypeFile {
		if st, e := d.r.statAt(fd, ""); e != OK || st.nlink != 1 {
			unix.Close(fd)
			return -1, ENOENT
		}
	}
	return fd, e
}

// setMode sets a file's or a directory's mode on its handle. A symlink has no mode to set.
func (d *dir) setMode(name string, before objStat, mode uint32) Errno {
	if before.typ == ObjTypeLink {
		return EOPNOTSUPP
	}
	fd, e := d.attributeHandle(name, before)
	if e != OK {
		return e
	}
	defer unix.Close(fd)
	return errnoOf(unix.Fchmod(fd, mode))
}

// A time of kind TimeNone is left alone, TimeNow is the runner's now.
func timespecOf(kind uint8, ns int64) unix.Timespec {
	switch kind {
	case TimeValue:
		return unix.NsecToTimespec(ns)
	case TimeNow:
		return unix.Timespec{Nsec: utimeNow}
	}
	return unix.Timespec{Nsec: utimeOmit}
}

// setTimes sets a file's or a directory's times on its handle with fsetattrlist, to the
// nanosecond; a symlink's by name, without following, as on Linux before 5.8.
func (d *dir) setTimes(name string, before objStat, atimeKind uint8, atime int64, mtimeKind uint8, mtime int64) Errno {
	if before.typ == ObjTypeLink {
		ts := []unix.Timespec{timespecOf(atimeKind, atime), timespecOf(mtimeKind, mtime)}
		if after, e := d.stat(name); e != OK || after.id != before.id {
			return ENOENT
		}
		return errnoOf(unix.UtimesNanoAt(d.fd, name, ts, unix.AT_SYMLINK_NOFOLLOW))
	}
	fd, e := d.attributeHandle(name, before)
	if e != OK {
		return e
	}
	defer unix.Close(fd)
	now := time.Now().UnixNano()
	value := func(kind uint8, ns int64) unix.Timespec {
		if kind == TimeNow {
			ns = now
		}
		return unix.NsecToTimespec(ns)
	}
	// Attributes are packed in the order of their bits: the modification time before the access time.
	al := unix.Attrlist{Bitmapcount: attrBitMapCount}
	var buf [2]unix.Timespec
	n := 0
	if mtimeKind != TimeNone {
		al.Commonattr |= attrCmnModtime
		buf[n] = value(mtimeKind, mtime)
		n++
	}
	if atimeKind != TimeNone {
		al.Commonattr |= attrCmnAcctime
		buf[n] = value(atimeKind, atime)
		n++
	}
	if n == 0 {
		return OK
	}
	_, _, errno := syscall.Syscall6(unix.SYS_FSETATTRLIST, uintptr(fd), uintptr(unsafe.Pointer(&al)),
		uintptr(unsafe.Pointer(&buf[0])), uintptr(n)*unsafe.Sizeof(buf[0]), 0, 0)
	if errno != 0 {
		return errnoOf(errno)
	}
	return OK
}

// fullFsync is fcntl(F_FULLFSYNC): on a Mac, fsync leaves the bytes in the drive's cache, and only
// F_FULLFSYNC asks the drive to write them (§4, §5). A variable, so a spec can count the calls.
var fullFsync = func(fd int) error {
	_, err := unix.FcntlInt(uintptr(fd), unix.F_FULLFSYNC, 0)
	return err
}

// syncFile is FSYNC: F_FULLFSYNC, whether or not the daemon asked for data only, and fsync on a
// file system that refuses it.
func syncFile(f *os.File, _ bool) Errno {
	err := fullFsync(int(f.Fd()))
	if errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EINVAL) {
		err = unix.Fsync(int(f.Fd()))
	}
	return errnoOf(err)
}

// syncDir is FSYNCDIR on a directory the walk reached.
func (d *dir) sync() Errno {
	f, e := d.listing()
	if e != OK {
		return e
	}
	defer f.Close()
	return syncFile(f, false)
}

// fsSpace reads the worktree's file system for the floor (§4): its size and what is free to the
// runner's user, in bytes.
func (r *root) fsSpace() (total, free uint64, err error) {
	var fs unix.Statfs_t
	if err := unix.Fstatfs(r.fd, &fs); err != nil {
		return 0, 0, err
	}
	return fs.Blocks * uint64(fs.Bsize), fs.Bavail * uint64(fs.Bsize), nil
}

// throughRepo reports whether a path, as far as it exists, passes through or ends at an embedded
// repository: what a new symlink's target must not do (E19).
func (r *root) throughRepo(comps Path) bool {
	cur := r.fd
	defer func() {
		if cur != r.fd {
			unix.Close(cur)
		}
	}()
	for _, name := range comps {
		fd, st, e := r.openDirAt(cur, name)
		if e != OK {
			return false
		}
		if cur != r.fd {
			unix.Close(cur)
		}
		cur = fd
		if r.verdict(fd, st) {
			return true
		}
	}
	return false
}

// subdirs names the directories in a directory by their directory-entry type alone, for the count
// of directories a mount cannot watch; it reads at most limit entries.
func (d *dir) subdirs(limit int) []string {
	f, e := d.listing()
	if e != OK {
		return nil
	}
	defer f.Close()
	var out []string
	for seen := 0; seen < limit; {
		batch, err := f.ReadDir(4096)
		for _, e := range batch {
			if e.IsDir() {
				out = append(out, e.Name())
			}
		}
		seen += len(batch)
		if err != nil || len(batch) == 0 {
			break
		}
	}
	return out
}

// Supported reports whether this machine can serve a mount.
func Supported() error { return nil }

// canServe reports whether the file server itself works here.
func canServe() error { return nil }

// pathLen is a full path's length in the unit of the OS's cap (§4): bytes on macOS.
func pathLen(s string) int { return len(s) }

// The rules only a Windows runner has (E18, E34).
const (
	explorerRules  = false
	symlinksServed = true
)
