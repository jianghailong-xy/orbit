//go:build linux

package mountfs

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

// The walk on Linux (plan §3.1, §3.2, §6.7.3). The file server holds one handle to the worktree's
// root and never hands the OS an absolute path: every directory on a request's path is opened
// relative to the handle before it, without following a link and without crossing a mount, and
// every object is used through its parent's handle.
//
// The plan resolves the parent in one openat2 call. This walk makes one openat2 call per component
// instead, each with the same RESOLVE flags: "any path through an embedded repository is ENOENT"
// (§3.4) and "a case-folding directory is refused like a mount crossing" (§3.1) are properties of
// each directory on the way, and they have to be tested on the handle the walk goes on from, not
// on a path looked up a second time.

const (
	maxFullPathBytes = 4095 // §4: Linux PATH_MAX, less the NUL

	resolveFlags = unix.RESOLVE_BENEATH | unix.RESOLVE_NO_SYMLINKS | unix.RESOLVE_NO_MAGICLINKS | unix.RESOLVE_NO_XDEV

	statxMask = unix.STATX_BASIC_STATS | unix.STATX_BTIME | unix.STATX_MNT_ID

	fsCasefoldFlag = 0x40000000 // FS_CASEFOLD_FL

	verdictCacheSize = 8192
	// A directory's verdict is cached only once its change time is this far in the past, so a
	// change inside the file system's timestamp tick cannot hide behind an equal timestamp.
	verdictSettle = 2 * time.Second
)

// The file systems §5.1 allows under a worktree's root on Linux, by statfs magic.
var allowedFileSystems = map[int64]string{
	unix.EXT4_SUPER_MAGIC:      "ext4",
	unix.XFS_SUPER_MAGIC:       "XFS",
	unix.BTRFS_SUPER_MAGIC:     "Btrfs",
	unix.TMPFS_MAGIC:           "tmpfs",
	unix.OVERLAYFS_SUPER_MAGIC: "overlayfs",
	0x2fc12fc1:                 "ZFS",
}

// An objStat is what one statx without following says of an object.
type objStat struct {
	id                  FileID
	typ                 int // ObjType*
	mode                uint32
	nlink               uint32
	size                uint64
	mtime, atime, ctime int64
	foreign             bool // on another mount or device than the root: a mount point (E27, E28)
	reparse             bool // a Windows reparse point: never on Linux
}

// A root is the worktree's root handle with what §3.1 records of it.
type root struct {
	fd      int
	final   string // the handle's final path
	dev     uint64
	mnt     uint64
	hasMnt  bool
	openat2 bool // false where a seccomp profile refuses it: the walk then opens with openat
	foldFS  bool // the file system can hold case-folding directories
	now     func() time.Time

	vmu      sync.Mutex
	verdicts map[uint64]dirVerdict
}

type dirVerdict struct {
	mtime, ctime int64
	repo, fold   bool
}

// openRoot makes §6.7.6's checks of the worktree and opens its handle.
func openRoot(path string, now func() time.Time) (*root, error) {
	var uts unix.Utsname
	if err := unix.Uname(&uts); err == nil {
		release := unix.ByteSliceToString(uts.Release[:])
		if !kernelAtLeast(release, 5, 6) {
			return nil, fmt.Errorf("A mount needs Linux 5.6 or later on the session's machine; this one runs %s.", release)
		}
	}
	fd, err := unix.Open(path, unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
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
	if _, ok := allowedFileSystems[int64(fs.Type)]; !ok {
		return fail("The worktree is on a file system a mount cannot serve (type %#x). A mount serves ext4, XFS, Btrfs, tmpfs, overlayfs and ZFS.", int64(fs.Type))
	}
	r.foldFS = int64(fs.Type) == unix.EXT4_SUPER_MAGIC || int64(fs.Type) == unix.TMPFS_MAGIC
	var stx unix.Statx_t
	if err := unix.Statx(fd, "", unix.AT_EMPTY_PATH, statxMask, &stx); err != nil {
		return fail("The worktree's root could not be read: %v.", err)
	}
	r.dev = unix.Mkdev(stx.Dev_major, stx.Dev_minor)
	r.hasMnt = stx.Mask&unix.STATX_MNT_ID != 0
	r.mnt = stx.Mnt_id
	if r.foldFS && casefold(fd) {
		return fail("The worktree's root is a case-folding directory, which a mount cannot serve.")
	}
	final, err := os.Readlink("/proc/self/fd/" + strconv.Itoa(fd))
	if err != nil {
		return fail("The worktree's final path could not be read: %v.", err)
	}
	r.final = final
	// §6.7.3: try openat2 once. A Cloud runner's seccomp profile may refuse it.
	probe, err := unix.Openat2(fd, ".", &unix.OpenHow{Flags: unix.O_PATH | unix.O_DIRECTORY | unix.O_CLOEXEC, Resolve: resolveFlags})
	if err == nil {
		unix.Close(probe)
		r.openat2 = true
	} else if !r.hasMnt {
		return fail("The worktree needs openat2 or statx mount IDs to refuse mount crossings.")
	} else if !errors.Is(err, unix.ENOSYS) && !errors.Is(err, unix.EPERM) {
		return fail("The worktree's root could not be walked: %v.", err)
	}
	return r, nil
}

func kernelAtLeast(release string, major, minor int) bool {
	parts := strings.SplitN(release, ".", 3)
	if len(parts) < 2 {
		return true
	}
	maj, err1 := strconv.Atoi(parts[0])
	min, err2 := strconv.Atoi(strings.TrimRightFunc(parts[1], func(r rune) bool { return r < '0' || r > '9' }))
	if err1 != nil || err2 != nil {
		return true
	}
	return maj > major || (maj == major && min >= minor)
}

func (r *root) close() { unix.Close(r.fd) }

func (r *root) maxFullPath() int { return maxFullPathBytes }

// casefold reports FS_CASEFOLD_FL on a directory handle. A directory it cannot open to ask is
// taken as not folding: nothing in it can be listed either.
func casefold(pathFd int) bool {
	fd, err := unix.Openat(pathFd, ".", unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return false
	}
	defer unix.Close(fd)
	flags, err := unix.IoctlGetInt(fd, unix.FS_IOC_GETFLAGS)
	return err == nil && flags&fsCasefoldFlag != 0
}

func errnoOf(err error) Errno {
	var e unix.Errno
	if errors.As(err, &e) {
		if e == 0 {
			return OK
		}
		return Errno(e)
	}
	if err == nil {
		return OK
	}
	return EIO
}

func (r *root) fill(stx *unix.Statx_t) objStat {
	st := objStat{
		id:    FileID{Dev: unix.Mkdev(stx.Dev_major, stx.Dev_minor), Ino: stx.Ino},
		mode:  uint32(stx.Mode),
		nlink: stx.Nlink,
		size:  stx.Size,
		mtime: stx.Mtime.Sec*1e9 + int64(stx.Mtime.Nsec),
		atime: stx.Atime.Sec*1e9 + int64(stx.Atime.Nsec),
		ctime: stx.Ctime.Sec*1e9 + int64(stx.Ctime.Nsec),
	}
	if stx.Mask&unix.STATX_BTIME != 0 {
		st.id.Btime = stx.Btime.Sec*1e9 + int64(stx.Btime.Nsec)
	}
	switch stx.Mode & unix.S_IFMT {
	case unix.S_IFREG:
		st.typ = ObjTypeFile
	case unix.S_IFDIR:
		st.typ = ObjTypeDir
	case unix.S_IFLNK:
		st.typ = ObjTypeLink
	case unix.S_IFIFO:
		st.typ = ObjTypeFIFO
	case unix.S_IFSOCK:
		st.typ = ObjTypeSock
	case unix.S_IFCHR:
		st.typ = ObjTypeChar
	case unix.S_IFBLK:
		st.typ = ObjTypeBlock
	}
	st.foreign = st.id.Dev != r.dev || (r.hasMnt && stx.Mask&unix.STATX_MNT_ID != 0 && stx.Mnt_id != r.mnt)
	return st
}

// statAt is fstatat without following (§3.1); name "" stats the handle itself.
func (r *root) statAt(fd int, name string) (objStat, Errno) {
	flags := unix.AT_SYMLINK_NOFOLLOW | unix.AT_NO_AUTOMOUNT
	if name == "" {
		flags |= unix.AT_EMPTY_PATH
	}
	var stx unix.Statx_t
	if err := unix.Statx(fd, name, flags, statxMask, &stx); err != nil {
		return objStat{}, errnoOf(err)
	}
	return r.fill(&stx), OK
}

// A dir is a directory the walk reached: the root, or a directory under it, by an O_PATH handle.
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

// openDirAt opens one component as a directory, without following a link (ELOOP) and without
// crossing a mount (EXDEV).
func (r *root) openDirAt(parent int, name string) (int, objStat, Errno) {
	if r.openat2 {
		how := &unix.OpenHow{Flags: unix.O_PATH | unix.O_DIRECTORY | unix.O_CLOEXEC, Resolve: resolveFlags}
		for try := 0; ; try++ {
			fd, err := unix.Openat2(parent, name, how)
			if err == nil {
				st, e := r.statAt(fd, "")
				if e != OK {
					unix.Close(fd)
					return -1, st, e
				}
				return fd, st, OK
			}
			if errors.Is(err, unix.EAGAIN) && try < 3 {
				continue
			}
			return -1, objStat{}, errnoOf(err)
		}
	}
	fd, err := unix.Openat(parent, name, unix.O_PATH|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return -1, objStat{}, errnoOf(err)
	}
	st, e := r.statAt(fd, "")
	switch {
	case e != OK:
	case st.typ == ObjTypeLink:
		e = ELOOP
	case st.foreign:
		e = EXDEV
	case st.typ != ObjTypeDir:
		e = ENOTDIR
	}
	if e != OK {
		unix.Close(fd)
		return -1, st, e
	}
	return fd, st, OK
}

// walk opens the directory at comps. An embedded repository on the way is ENOENT (E5), a
// case-folding directory EXDEV; the handle it returns has passed §3.2's final-path check.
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
		if repo, fold := r.verdict(fd, s); repo || fold {
			unix.Close(fd)
			if repo {
				return nil, ENOENT
			}
			return nil, EXDEV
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
// request's components, byte for byte.
func (r *root) finalPathIs(fd int, comps Path, name string) bool {
	got, err := os.Readlink("/proc/self/fd/" + strconv.Itoa(fd))
	if err != nil {
		return false
	}
	var b strings.Builder
	b.WriteString(r.final)
	for _, c := range comps {
		b.WriteByte('/')
		b.WriteString(c)
	}
	if name != "" {
		b.WriteByte('/')
		b.WriteString(name)
	}
	return got == b.String()
}

// verdict says whether a directory, by its own handle, is an embedded repository (git's test: a
// HEAD file, an objects directory and a refs directory in it) or case-folding.
func (r *root) verdict(fd int, st objStat) (repo, fold bool) {
	r.vmu.Lock()
	v, ok := r.verdicts[st.id.Ino]
	r.vmu.Unlock()
	if ok && v.mtime == st.mtime && v.ctime == st.ctime {
		return v.repo, v.fold
	}
	head, e1 := r.statAt(fd, "HEAD")
	objects, e2 := r.statAt(fd, "objects")
	refs, e3 := r.statAt(fd, "refs")
	repo = e1 == OK && e2 == OK && e3 == OK && (head.typ == ObjTypeFile || head.typ == ObjTypeLink) &&
		objects.typ == ObjTypeDir && refs.typ == ObjTypeDir
	fold = r.foldFS && casefold(fd)
	if r.now().UnixNano()-st.ctime >= int64(verdictSettle) {
		r.vmu.Lock()
		if len(r.verdicts) >= verdictCacheSize {
			r.verdicts = map[uint64]dirVerdict{}
		}
		r.verdicts[st.id.Ino] = dirVerdict{mtime: st.mtime, ctime: st.ctime, repo: repo, fold: fold}
		r.vmu.Unlock()
	}
	return repo, fold
}

// childVerdict is verdict for a directory seen only by its parent's listing.
func (d *dir) childVerdict(name string, st objStat) (repo, fold bool) {
	r := d.r
	r.vmu.Lock()
	v, ok := r.verdicts[st.id.Ino]
	r.vmu.Unlock()
	if ok && v.mtime == st.mtime && v.ctime == st.ctime {
		return v.repo, v.fold
	}
	fd, s, e := r.openDirAt(d.fd, name)
	if e != OK {
		return false, false
	}
	defer unix.Close(fd)
	return r.verdict(fd, s)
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

// names lists the directory, giving up past limit entries (EFBIG, §4).
func (d *dir) names(limit int) ([]string, Errno) {
	fd, err := unix.Openat(d.fd, ".", unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil, errnoOf(err)
	}
	f := os.NewFile(uintptr(fd), "")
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
// root's mount, at the path asked for.
func (d *dir) openChild(name string, before objStat, flags int) (int, Errno) {
	flags |= unix.O_NOFOLLOW | unix.O_CLOEXEC
	if flags&unix.O_PATH == 0 {
		flags |= unix.O_NONBLOCK
	}
	var fd int
	var err error
	if d.r.openat2 {
		fd, err = unix.Openat2(d.fd, name, &unix.OpenHow{Flags: uint64(flags), Resolve: resolveFlags})
	} else {
		fd, err = unix.Openat(d.fd, name, flags, 0)
	}
	if err != nil {
		return -1, errnoOf(err)
	}
	after, e := d.r.statAt(fd, "")
	if e != OK || after.foreign || after.id != before.id || after.typ != before.typ || !d.r.finalPathIs(fd, d.comps, name) {
		unix.Close(fd)
		return -1, ENOENT // E44
	}
	return fd, OK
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
	fd, e := d.openChild(name, before, unix.O_PATH|unix.O_DIRECTORY)
	if e != OK {
		return nil, e
	}
	comps := append(append(Path{}, d.comps...), name)
	return &dir{r: d.r, fd: fd, comps: comps, st: before}, OK
}

func (d *dir) fstat(f *os.File) (objStat, Errno) { return d.r.statAt(int(f.Fd()), "") }

// create makes a regular file that must not exist, with exactly the mode asked for, and checks it
// after the open; a failed check removes what it made (§3.2).
func (d *dir) create(name string, mode uint32) (objStat, Errno) {
	flags := unix.O_WRONLY | unix.O_CREAT | unix.O_EXCL | unix.O_NOFOLLOW | unix.O_NONBLOCK | unix.O_CLOEXEC
	var fd int
	var err error
	if d.r.openat2 {
		fd, err = unix.Openat2(d.fd, name, &unix.OpenHow{Flags: uint64(flags), Mode: uint64(mode), Resolve: resolveFlags})
	} else {
		fd, err = unix.Openat(d.fd, name, flags, mode)
	}
	if err != nil {
		return objStat{}, errnoOf(err)
	}
	defer unix.Close(fd)
	_ = unix.Fchmod(fd, mode) // the sandbox's umask already applied; the runner's must not apply again
	st, e := d.r.statAt(fd, "")
	if e != OK || st.foreign || st.typ != ObjTypeFile || !d.r.finalPathIs(fd, d.comps, name) {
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
	fd, e := d.openChild(name, made, unix.O_PATH|unix.O_DIRECTORY)
	if e != OK {
		d.undo(name, made, unix.AT_REMOVEDIR)
		return objStat{}, ENOENT
	}
	defer unix.Close(fd)
	_ = unix.Chmod("/proc/self/fd/"+strconv.Itoa(fd), mode)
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

// Rename flags as the protocol carries them (§5.5): Linux's own values.
const (
	renameNoReplace = 1
	renameExchange  = 2
)

func (d *dir) rename(name string, to *dir, toName string, flags uint32) Errno {
	return errnoOf(unix.Renameat2(d.fd, name, to.fd, toName, uint(flags)))
}

// setMode and setTimes act on the object itself, by a handle that passed §3.2's checks, so a name
// swapped after the stat cannot redirect them. A symlink has no mode to set; its times are set by
// name, without following.
func (d *dir) setMode(name string, before objStat, mode uint32) Errno {
	fd, e := d.attributeHandle(name, before)
	if e != OK {
		return e
	}
	defer unix.Close(fd)
	return errnoOf(unix.Chmod("/proc/self/fd/"+strconv.Itoa(fd), mode))
}

// Keep metadata mutations on the verified object and recheck a regular
// file's link count after opening it, just as a write of its contents does.
func (d *dir) attributeHandle(name string, before objStat) (int, Errno) {
	fd, e := d.openChild(name, before, unix.O_PATH)
	if e == OK && before.typ == ObjTypeFile {
		if st, e := d.r.statAt(fd, ""); e != OK || st.nlink != 1 {
			unix.Close(fd)
			return -1, ENOENT
		}
	}
	return fd, e
}

// A time of kind TimeNone is left alone, TimeNow is the runner's now.
func timespecOf(kind uint8, ns int64) unix.Timespec {
	switch kind {
	case TimeValue:
		return unix.NsecToTimespec(ns)
	case TimeNow:
		return unix.Timespec{Nsec: unix.UTIME_NOW}
	}
	return unix.Timespec{Nsec: unix.UTIME_OMIT}
}

func (d *dir) setTimes(name string, before objStat, atimeKind uint8, atime int64, mtimeKind uint8, mtime int64) Errno {
	ts := []unix.Timespec{timespecOf(atimeKind, atime), timespecOf(mtimeKind, mtime)}
	fd, e := d.attributeHandle(name, before)
	if e != OK {
		return e
	}
	defer unix.Close(fd)
	if before.typ == ObjTypeLink {
		// AT_EMPTY_PATH addresses the verified link itself, including across a rename.
		// Kernels before 5.8 only support the relative, no-follow form.
		err := unix.UtimesNanoAt(fd, "", ts, unix.AT_EMPTY_PATH|unix.AT_SYMLINK_NOFOLLOW)
		if errors.Is(err, unix.EINVAL) {
			return errnoOf(unix.UtimesNanoAt(d.fd, name, ts, unix.AT_SYMLINK_NOFOLLOW))
		}
		return errnoOf(err)
	}
	return errnoOf(unix.UtimesNanoAt(unix.AT_FDCWD, "/proc/self/fd/"+strconv.Itoa(fd), ts, 0))
}

// syncFile is FSYNC: fsync, or fdatasync when the daemon asked for data only.
func syncFile(f *os.File, dataOnly bool) Errno {
	if dataOnly {
		return errnoOf(unix.Fdatasync(int(f.Fd())))
	}
	return errnoOf(unix.Fsync(int(f.Fd())))
}

// syncDir is FSYNCDIR on a directory the walk reached.
func (d *dir) sync() Errno {
	fd, err := unix.Openat(d.fd, ".", unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return errnoOf(err)
	}
	defer unix.Close(fd)
	return errnoOf(unix.Fsync(fd))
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
		if repo, _ := r.verdict(fd, st); repo {
			return true
		}
	}
	return false
}

// subdirs names the directories in a directory by their directory-entry type alone, for the count
// of directories a mount cannot watch; it reads at most limit entries.
func (d *dir) subdirs(limit int) []string {
	fd, err := unix.Openat(d.fd, ".", unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil
	}
	f := os.NewFile(uintptr(fd), "")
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

// pathLen is a full path's length in the unit of the OS's cap (§4): bytes on Linux.
func pathLen(s string) int { return len(s) }

// The rules only a Windows runner has (E18, E34).
const (
	explorerRules  = false
	symlinksServed = true
)
