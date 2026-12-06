//go:build windows

package mountfs

import (
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

// The walk on Windows (plan §3.1, §3.2, §6.7.3). The file server holds one handle to the
// worktree's root and walks with NT calls, never Win32 paths: each component is opened by
// NtCreateFile relative to the handle before it, with the component alone as the object name and
// FILE_OPEN_REPARSE_POINT, so the Win32 layer never rewrites a name (drive letters, device names,
// `\\?\`, trailing dots and spaces) and no reparse point is followed. After each open the handle
// is checked: a reparse point of any tag is refused, the volume serial number is the root's, and
// the handle's normalized final path is the root's joined with the requested components, which
// catches case folding and 8.3 names (the stored name differs from the one asked for).
//
// A Windows runner refuses every mount until the Windows runner is released (Supported, §6.2.3);
// the walk below is what runner-go's Windows CI proves meanwhile (project criterion 4).

const (
	maxPathUnits     = 259  // §4: MAX_PATH less the NUL, in UTF-16 units
	maxLongPathUnits = 4095 // §4: when the repository sets core.longpaths

	shareAll = windows.FILE_SHARE_READ | windows.FILE_SHARE_WRITE | windows.FILE_SHARE_DELETE

	// §5.5: a file a runner-side program holds without sharing is tried 3 more times, 50 ms apart
	// (antivirus scanners hold files briefly), then EBUSY.
	sharingRetries = 3
	sharingPause   = 50 * time.Millisecond

	dirAccess  = windows.FILE_LIST_DIRECTORY | windows.FILE_TRAVERSE | windows.FILE_READ_ATTRIBUTES | windows.SYNCHRONIZE
	statAccess = windows.FILE_READ_ATTRIBUTES | windows.SYNCHRONIZE

	syncOpen = windows.FILE_SYNCHRONOUS_IO_NONALERT | windows.FILE_OPEN_REPARSE_POINT

	fileRenameInformationEx = 65

	verdictCacheSize = 8192
	verdictSettle    = 2 * time.Second

	// The mode bits a Windows object shows (§5.2): Windows has no mode and no exec bit.
	modeDir  = 0o040000 | 0o755
	modeFile = 0o100000

	// Seconds from 1601-01-01 (FILETIME's epoch) to 1970-01-01.
	filetimeEpochSeconds = 11644473600
)

// listingBuffer is the size of one directory read; a variable, so the buffer is never on a stack.
var listingBuffer = 64 << 10

// Supported reports whether this machine can serve a mount. A Windows runner refuses every mount
// with this reason until the Windows runner is released (plan §6.2.3, project criterion 4).
func Supported() error {
	return errors.New("Mounts from a Windows machine wait for the Windows runner's release.")
}

// canServe reports whether the file server itself works here. On Windows it does, so that the
// Windows CI can prove the escape table while Supported still refuses every mount.
func canServe() error { return nil }

// pathLen is a full path's length in the unit of the OS's cap (§4): UTF-16 units on Windows.
func pathLen(s string) int {
	n := 0
	for _, r := range s {
		n += len(utf16.Encode([]rune{r}))
	}
	return n
}

// On a Windows runner the files that make Explorer fetch icons from a UNC path are not made or
// written by the mount (E34), and symlinks are never made (E18).
const (
	explorerRules  = true
	symlinksServed = false
)

// An objStat is what the handle of one object says of it, opened without following.
type objStat struct {
	id                  FileID
	typ                 int // ObjType*
	mode                uint32
	nlink               uint32
	size                uint64
	mtime, atime, ctime int64 // ctime is NTFS's ChangeTime (§6.3.3)
	foreign             bool  // on another volume than the root's (E27)
	reparse             bool  // a reparse point of any tag: E17, E23, E24, E29
	attrs               uint32
}

type fileBasicInfo struct {
	CreationTime, LastAccessTime, LastWriteTime, ChangeTime int64
	FileAttributes                                          uint32
	_                                                       uint32
}

type fileStandardInfo struct {
	AllocationSize, EndOfFile int64
	NumberOfLinks             uint32
	DeletePending, Directory  bool
	_                         [2]byte
}

type fileIDInfo struct {
	VolumeSerialNumber uint64
	FileID             [16]byte
}

type fileAttributeTagInfo struct {
	FileAttributes, ReparseTag uint32
}

// A root is the worktree's root handle with what §3.1 records of it.
type root struct {
	h       windows.Handle
	final   string // the handle's normalized final path, without `\\?\`
	dev     uint64 // the volume's serial number
	maxPath int
	now     func() time.Time
	execs   *execIndex

	vmu      sync.Mutex
	verdicts map[uint64]dirVerdict
}

type dirVerdict struct {
	mtime, ctime int64
	repo         bool
}

// openRoot makes §6.7.6's checks of the worktree and opens its handle.
func openRoot(path string, now func() time.Time) (*root, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, fmt.Errorf("The worktree %s could not be opened: %v.", path, err)
	}
	h, err := windows.CreateFile(p, dirAccess, shareAll, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, fmt.Errorf("The worktree %s could not be opened: %v.", path, err)
	}
	r := &root{h: h, now: now, verdicts: map[uint64]dirVerdict{}}
	fail := func(format string, args ...any) (*root, error) {
		windows.CloseHandle(h)
		return nil, fmt.Errorf(format, args...)
	}
	var tag fileAttributeTagInfo
	if err := handleInfo(h, windows.FileAttributeTagInfo, &tag); err != nil {
		return fail("The worktree's root could not be read: %v.", err)
	}
	if tag.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return fail("The worktree's root is a link or a junction, which a mount cannot serve.")
	}
	if tag.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
		return fail("The worktree %s is not a directory.", path)
	}
	var fsName [windows.MAX_PATH + 1]uint16
	if err := windows.GetVolumeInformationByHandle(h, nil, 0, nil, nil, nil, &fsName[0], uint32(len(fsName))); err != nil {
		return fail("The worktree's file system could not be read: %v.", err)
	}
	if name := windows.UTF16ToString(fsName[:]); name != "NTFS" {
		return fail("The worktree is on a file system a mount cannot serve (%s). A mount serves NTFS.", name)
	}
	final, err := finalPath(h)
	if err != nil {
		return fail("The worktree's final path could not be read: %v.", err)
	}
	if strings.HasPrefix(final, `\\`) {
		return fail("The worktree is on a network share, which a mount cannot serve.")
	}
	if len(final) <= 3 {
		return fail("The worktree's root is a volume's root, which a mount cannot serve.")
	}
	r.final = strings.TrimRight(final, `\`)
	var id fileIDInfo
	if err := handleInfo(h, windows.FileIdInfo, &id); err != nil {
		return fail("The worktree's root could not be read: %v.", err)
	}
	r.dev = id.VolumeSerialNumber
	r.maxPath = maxPathUnits
	if repoLongPaths(r.final) {
		r.maxPath = maxLongPathUnits
	}
	r.execs = newExecIndex(r.final, now)
	return r, nil
}

// repoLongPaths reports whether the repository's own configuration — the local, global and system
// files — sets core.longpaths (§3.5 E39). The runner hands every git it runs a core.longpaths=true
// through GIT_CONFIG_COUNT/KEY/VALUE (enableGitLongPaths), for its own checkouts; that injection is
// taken out of this one git's environment, or the cap would always be the long one.
func repoLongPaths(root string) bool {
	cmd := exec.Command("git", "-C", root, "config", "--bool", "core.longpaths")
	for _, e := range os.Environ() {
		name, _, _ := strings.Cut(e, "=")
		if name == "GIT_CONFIG_COUNT" || strings.HasPrefix(name, "GIT_CONFIG_KEY_") || strings.HasPrefix(name, "GIT_CONFIG_VALUE_") {
			continue
		}
		cmd.Env = append(cmd.Env, e)
	}
	out, err := cmd.Output()
	return err == nil && strings.TrimSpace(string(out)) == "true"
}

func (r *root) close() { windows.CloseHandle(r.h) }

func (r *root) maxFullPath() int { return r.maxPath }

func handleInfo[T any](h windows.Handle, class uint32, out *T) error {
	return windows.GetFileInformationByHandleEx(h, class, (*byte)(unsafe.Pointer(out)), uint32(unsafe.Sizeof(*out)))
}

// finalPath is GetFinalPathNameByHandleW(FILE_NAME_NORMALIZED): long names in their stored case.
func finalPath(h windows.Handle) (string, error) {
	buf := make([]uint16, 512)
	for {
		n, err := windows.GetFinalPathNameByHandle(h, &buf[0], uint32(len(buf)), 0)
		if err != nil {
			return "", err
		}
		if int(n) < len(buf) {
			s := windows.UTF16ToString(buf[:n])
			if strings.HasPrefix(s, `\\?\UNC\`) {
				return `\\` + s[len(`\\?\UNC\`):], nil
			}
			return strings.TrimPrefix(s, `\\?\`), nil
		}
		buf = make([]uint16, n+1)
	}
}

// ntNameOK is what a component must be before it is handed to NtCreateFile as an object name: no
// separator or stream (a `\` would walk, a `:` would name a stream, E11), no wildcard or control
// character, and not a DOS device name (E12), which is never opened.
func ntNameOK(name string) bool {
	for _, r := range name {
		if r < 0x20 || strings.ContainsRune(`\:*?"<>|`, r) {
			return false
		}
	}
	base := name
	if i := strings.IndexByte(base, '.'); i >= 0 {
		base = base[:i]
	}
	return !dosDevice.MatchString(strings.ToUpper(strings.TrimRight(base, " ")))
}

// ntOpen opens name relative to parent with NtCreateFile ("" reopens parent itself). A sharing
// violation is tried again (§5.5).
func ntOpen(parent windows.Handle, name string, access, disposition, options, attrs uint32) (windows.Handle, error) {
	us := &windows.NTUnicodeString{}
	if name != "" {
		var err error
		if us, err = windows.NewNTUnicodeString(name); err != nil {
			return 0, windows.STATUS_OBJECT_NAME_INVALID
		}
	}
	oa := &windows.OBJECT_ATTRIBUTES{RootDirectory: parent, ObjectName: us}
	oa.Length = uint32(unsafe.Sizeof(*oa))
	for try := 0; ; try++ {
		var h windows.Handle
		var iosb windows.IO_STATUS_BLOCK
		err := windows.NtCreateFile(&h, access, oa, &iosb, nil, attrs, shareAll, disposition, options, 0, 0)
		if err == nil {
			return h, nil
		}
		if err == windows.STATUS_SHARING_VIOLATION && try < sharingRetries {
			time.Sleep(sharingPause)
			continue
		}
		return 0, err
	}
}

// errnoOf maps an NT status or a Win32 error to the Linux errno the sandbox sees.
func errnoOf(err error) Errno {
	if err == nil {
		return OK
	}
	var st windows.NTStatus
	if errors.As(err, &st) {
		switch st {
		case windows.STATUS_OBJECT_NAME_NOT_FOUND, windows.STATUS_OBJECT_PATH_NOT_FOUND, windows.STATUS_NO_SUCH_FILE,
			windows.STATUS_OBJECT_NAME_INVALID, windows.STATUS_DELETE_PENDING, windows.STATUS_OBJECT_PATH_SYNTAX_BAD:
			return ENOENT
		case windows.STATUS_OBJECT_NAME_COLLISION:
			return EEXIST
		case windows.STATUS_NOT_A_DIRECTORY:
			return ENOTDIR
		case windows.STATUS_FILE_IS_A_DIRECTORY:
			return EISDIR
		case windows.STATUS_SHARING_VIOLATION:
			return EBUSY
		case windows.STATUS_ACCESS_DENIED, windows.STATUS_CANNOT_DELETE:
			return EACCES
		case windows.STATUS_DIRECTORY_NOT_EMPTY:
			return ENOTEMPTY
		case windows.STATUS_DISK_FULL:
			return ENOSPC
		case windows.STATUS_NOT_SAME_DEVICE:
			return EXDEV
		case windows.STATUS_REPARSE_POINT_ENCOUNTERED, windows.STATUS_STOPPED_ON_SYMLINK:
			return ELOOP
		case windows.STATUS_NAME_TOO_LONG:
			return ENAMETOOLONG
		case windows.STATUS_INVALID_PARAMETER:
			return EINVAL
		case windows.STATUS_NOT_SUPPORTED:
			return EOPNOTSUPP
		}
		return EIO
	}
	var en syscall.Errno
	if errors.As(err, &en) {
		switch en {
		case windows.ERROR_FILE_NOT_FOUND, windows.ERROR_PATH_NOT_FOUND, windows.ERROR_INVALID_NAME:
			return ENOENT
		case windows.ERROR_ACCESS_DENIED, windows.ERROR_CANT_ACCESS_FILE:
			return EACCES
		case windows.ERROR_SHARING_VIOLATION, windows.ERROR_LOCK_VIOLATION:
			return EBUSY
		case windows.ERROR_FILE_EXISTS, windows.ERROR_ALREADY_EXISTS:
			return EEXIST
		case windows.ERROR_DIR_NOT_EMPTY:
			return ENOTEMPTY
		case windows.ERROR_DIRECTORY:
			return ENOTDIR
		case windows.ERROR_DISK_FULL, windows.ERROR_HANDLE_DISK_FULL:
			return ENOSPC
		case windows.ERROR_FILENAME_EXCED_RANGE:
			return ENAMETOOLONG
		case windows.ERROR_NOT_SAME_DEVICE:
			return EXDEV
		case windows.ERROR_INVALID_PARAMETER, windows.ERROR_NEGATIVE_SEEK:
			return EINVAL
		case windows.ERROR_NOT_SUPPORTED:
			return EOPNOTSUPP
		}
	}
	return EIO
}

func unixNano(ft int64) int64 { return (ft - filetimeEpochSeconds*1e7) * 100 }

// statHandle reads an open handle's attributes. comps is the object's path, for its exec bit.
func (r *root) statHandle(h windows.Handle, comps Path) (objStat, Errno) {
	var basic fileBasicInfo
	var std fileStandardInfo
	var id fileIDInfo
	if err := handleInfo(h, windows.FileBasicInfo, &basic); err != nil {
		return objStat{}, errnoOf(err)
	}
	if err := handleInfo(h, windows.FileStandardInfo, &std); err != nil {
		return objStat{}, errnoOf(err)
	}
	if err := handleInfo(h, windows.FileIdInfo, &id); err != nil {
		return objStat{}, errnoOf(err)
	}
	// NTFS's 128-bit id is its 64-bit file reference, sequence number included, so it is not
	// reused (§6.3.3); the high half is zero there, and folded in for completeness.
	ino := binary.LittleEndian.Uint64(id.FileID[:8]) ^ binary.LittleEndian.Uint64(id.FileID[8:])
	st := objStat{
		id:      FileID{Dev: id.VolumeSerialNumber, Ino: ino, Btime: unixNano(basic.CreationTime)},
		nlink:   std.NumberOfLinks,
		size:    uint64(std.EndOfFile),
		mtime:   unixNano(basic.LastWriteTime),
		atime:   unixNano(basic.LastAccessTime),
		ctime:   unixNano(basic.ChangeTime),
		foreign: id.VolumeSerialNumber != r.dev,
		reparse: basic.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0,
		attrs:   basic.FileAttributes,
	}
	if basic.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0 {
		st.typ, st.mode = ObjTypeDir, modeDir
	} else {
		// §5.2: 0644, 0444 with the read-only attribute, 0755 when git's index says 100755.
		st.typ, st.mode = ObjTypeFile, modeFile|0o644
		if basic.FileAttributes&windows.FILE_ATTRIBUTE_READONLY != 0 {
			st.mode = modeFile | 0o444
		} else if len(comps) > 0 && r.execs.executable(comps) {
			st.mode = modeFile | 0o755
		}
	}
	return st, OK
}

// finalPathIs is §3.2's first check: the handle's final path is the root's joined with the
// request's components, compared unit for unit.
func (r *root) finalPathIs(h windows.Handle, comps Path, name string) bool {
	got, err := finalPath(h)
	if err != nil {
		return false
	}
	var b strings.Builder
	b.WriteString(r.final)
	for _, c := range comps {
		b.WriteByte('\\')
		b.WriteString(c)
	}
	if name != "" {
		b.WriteByte('\\')
		b.WriteString(name)
	}
	return got == b.String()
}

// A dir is a directory the walk reached: the root, or a directory under it, by its handle.
type dir struct {
	r     *root
	h     windows.Handle
	comps Path
	st    objStat
}

func (d *dir) close() {
	if d.h != d.r.h {
		windows.CloseHandle(d.h)
	}
}

func childPathOf(comps Path, name string) Path {
	return append(append(make(Path, 0, len(comps)+1), comps...), name)
}

// openDirAt opens one component as a directory: a reparse point on the way is ELOOP (E16, E22,
// E23), another volume EXDEV (E27).
func (r *root) openDirAt(parent windows.Handle, name string, comps Path) (windows.Handle, objStat, Errno) {
	if !ntNameOK(name) {
		return 0, objStat{}, ENOENT
	}
	h, err := ntOpen(parent, name, dirAccess, windows.FILE_OPEN, syncOpen|windows.FILE_DIRECTORY_FILE, 0)
	if err == windows.STATUS_NOT_A_DIRECTORY {
		// A file, or a file symlink: which one decides the answer.
		if st, e := r.rawStat(parent, name, comps); e == OK && st.reparse {
			return 0, st, ELOOP
		}
		return 0, objStat{}, ENOTDIR
	}
	if err != nil {
		return 0, objStat{}, errnoOf(err)
	}
	st, e := r.statHandle(h, comps)
	switch {
	case e != OK:
	case st.reparse:
		e = ELOOP
	case st.foreign:
		e = EXDEV
	case st.typ != ObjTypeDir:
		e = ENOTDIR
	}
	if e != OK {
		windows.CloseHandle(h)
		return 0, st, e
	}
	return h, st, OK
}

// rawStat opens a name for its attributes alone, without following and without the stored-name
// check: what git's own test of a repository sees, case-insensitively.
func (r *root) rawStat(parent windows.Handle, name string, comps Path) (objStat, Errno) {
	if !ntNameOK(name) {
		return objStat{}, ENOENT
	}
	h, err := ntOpen(parent, name, statAccess, windows.FILE_OPEN, syncOpen, 0)
	if err != nil {
		return objStat{}, errnoOf(err)
	}
	defer windows.CloseHandle(h)
	return r.statHandle(h, comps)
}

// walk opens the directory at comps. An embedded repository on the way is ENOENT (E5); the
// handle it returns has passed §3.2's final-path check.
func (r *root) walk(comps Path) (*dir, Errno) {
	if len(comps) == 0 {
		st, e := r.statHandle(r.h, nil)
		if e != OK {
			return nil, e
		}
		return &dir{r: r, h: r.h, st: st}, OK
	}
	cur := r.h
	var st objStat
	for i, name := range comps {
		h, s, e := r.openDirAt(cur, name, comps[:i+1])
		if cur != r.h {
			windows.CloseHandle(cur)
		}
		if e != OK {
			return nil, e
		}
		if r.verdict(h, s) {
			windows.CloseHandle(h)
			return nil, ENOENT
		}
		cur, st = h, s
	}
	if !r.finalPathIs(cur, comps, "") {
		windows.CloseHandle(cur)
		return nil, ENOENT
	}
	return &dir{r: r, h: cur, comps: comps, st: st}, OK
}

// verdict says whether a directory, by its own handle, is an embedded repository by git's test (a
// HEAD file, an objects directory and a refs directory in it), names matched as NTFS matches them.
func (r *root) verdict(h windows.Handle, st objStat) bool {
	r.vmu.Lock()
	v, ok := r.verdicts[st.id.Ino]
	r.vmu.Unlock()
	if ok && v.mtime == st.mtime && v.ctime == st.ctime {
		return v.repo
	}
	head, e1 := r.rawStat(h, "HEAD", nil)
	objects, e2 := r.rawStat(h, "objects", nil)
	refs, e3 := r.rawStat(h, "refs", nil)
	repo := e1 == OK && e2 == OK && e3 == OK && head.typ == ObjTypeFile && objects.typ == ObjTypeDir && refs.typ == ObjTypeDir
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

// childVerdict is verdict for a directory seen only by its parent's listing. Windows has no
// case-folding attribute to refuse (§3.1): every name check is already exact.
func (d *dir) childVerdict(name string, st objStat) (repo, fold bool) {
	r := d.r
	r.vmu.Lock()
	v, ok := r.verdicts[st.id.Ino]
	r.vmu.Unlock()
	if ok && v.mtime == st.mtime && v.ctime == st.ctime {
		return v.repo, false
	}
	h, s, e := r.openDirAt(d.h, name, childPathOf(d.comps, name))
	if e != OK {
		return false, false
	}
	defer windows.CloseHandle(h)
	return r.verdict(h, s), false
}

// stat is fstatat without following: the object a name holds, by its own handle, whose stored
// name must be the name asked for (E8, E10). A name NT would parse is never opened (E11, E12).
func (d *dir) stat(name string) (objStat, Errno) {
	if !ntNameOK(name) {
		return objStat{}, ENOENT
	}
	h, err := ntOpen(d.h, name, statAccess, windows.FILE_OPEN, syncOpen, 0)
	if err != nil {
		return objStat{}, errnoOf(err)
	}
	defer windows.CloseHandle(h)
	st, e := d.r.statHandle(h, childPathOf(d.comps, name))
	if e != OK {
		return objStat{}, e
	}
	if !d.r.finalPathIs(h, d.comps, name) {
		return objStat{}, ENOENT
	}
	return st, OK
}

// readlink: a Windows mount shows no symlinks (E17), so nothing reaches it.
func (d *dir) readlink(string) (string, Errno) { return "", EINVAL }

// listing reads the directory's entries by its own handle, giving up past limit entries.
func (d *dir) listing(limit int, each func(name string, attrs uint32) bool) Errno {
	h, err := ntOpen(d.h, "", windows.FILE_LIST_DIRECTORY|windows.SYNCHRONIZE, windows.FILE_OPEN,
		windows.FILE_SYNCHRONOUS_IO_NONALERT|windows.FILE_DIRECTORY_FILE, 0)
	if err != nil {
		return errnoOf(err)
	}
	defer windows.CloseHandle(h)
	// On the heap: a constant-size make of 64 KiB is put on the goroutine's stack, and the
	// directory read failed there with ERROR_NOACCESS.
	buf := make([]byte, listingBuffer)
	seen := 0
	for {
		err := windows.GetFileInformationByHandleEx(h, windows.FileFullDirectoryInfo, &buf[0], uint32(len(buf)))
		if errors.Is(err, windows.ERROR_NO_MORE_FILES) {
			return OK
		}
		if err != nil {
			return errnoOf(err)
		}
		for off := 0; ; {
			// FILE_FULL_DIR_INFO: NextEntryOffset, ..., FileAttributes at 56, FileNameLength at 60,
			// EaSize at 64, FileName at 68.
			next := binary.LittleEndian.Uint32(buf[off:])
			attrs := binary.LittleEndian.Uint32(buf[off+56:])
			n := int(binary.LittleEndian.Uint32(buf[off+60:])) / 2
			units := unsafe.Slice((*uint16)(unsafe.Pointer(&buf[off+68])), n)
			name := string(utf16.Decode(units))
			if name != "." && name != ".." {
				seen++
				if seen > limit {
					return EFBIG
				}
				if !each(name, attrs) {
					return OK
				}
			}
			if next == 0 {
				break
			}
			off += int(next)
		}
	}
}

// names lists the directory, giving up past limit entries (EFBIG, §4).
func (d *dir) names(limit int) ([]string, Errno) {
	var out []string
	e := d.listing(limit, func(name string, _ uint32) bool { out = append(out, name); return true })
	if e != OK {
		return nil, e
	}
	return out, OK
}

// subdirs names the directories in a directory by their entries alone; at most limit entries.
func (d *dir) subdirs(limit int) []string {
	var out []string
	seen := 0
	d.listing(limit+1, func(name string, attrs uint32) bool {
		seen++
		if attrs&windows.FILE_ATTRIBUTE_DIRECTORY != 0 && attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT == 0 {
			out = append(out, name)
		}
		return seen < limit
	})
	return out
}

// openChild opens a name in the directory through its handle, never following a reparse point,
// and makes §3.2's checks against the stat taken before: same object, on the root's volume, at the
// path asked for.
func (d *dir) openChild(name string, before objStat, access, options uint32) (windows.Handle, Errno) {
	if !ntNameOK(name) {
		return 0, ENOENT
	}
	h, err := ntOpen(d.h, name, access|windows.FILE_READ_ATTRIBUTES|windows.SYNCHRONIZE, windows.FILE_OPEN, syncOpen|options, 0)
	if err != nil {
		return 0, errnoOf(err)
	}
	after, e := d.r.statHandle(h, childPathOf(d.comps, name))
	if e != OK || after.reparse || after.foreign || after.id != before.id || after.typ != before.typ || !d.r.finalPathIs(h, d.comps, name) {
		windows.CloseHandle(h)
		return 0, ENOENT // E44
	}
	return h, OK
}

// openFile opens a regular file for reading or writing (§3.2: for a write, with a link count of
// 1). It shares read, write and delete, and the handle is closed before the answer (§5.5). An
// append is opened with append access alone, so that every write goes to the end.
func (d *dir) openFile(name string, before objStat, write, appendTo bool) (*os.File, Errno) {
	access := uint32(windows.FILE_READ_DATA)
	if write {
		access = windows.FILE_WRITE_DATA
		if appendTo {
			access = windows.FILE_APPEND_DATA
		}
	}
	h, e := d.openChild(name, before, access, windows.FILE_NON_DIRECTORY_FILE)
	if e != OK {
		return nil, e
	}
	if write {
		if st, e := d.r.statHandle(h, nil); e != OK || st.nlink != 1 {
			windows.CloseHandle(h)
			return nil, ENOENT
		}
	}
	// The file is named by its path, which fstat needs for the exec bit.
	return os.NewFile(uintptr(h), keyOf(childPathOf(d.comps, name))), OK
}

// openDir opens a child directory as a dir of its own.
func (d *dir) openDir(name string, before objStat) (*dir, Errno) {
	h, e := d.openChild(name, before, dirAccess, windows.FILE_DIRECTORY_FILE)
	if e != OK {
		return nil, e
	}
	return &dir{r: d.r, h: h, comps: childPathOf(d.comps, name), st: before}, OK
}

func (d *dir) fstat(f *os.File) (objStat, Errno) {
	return d.r.statHandle(windows.Handle(f.Fd()), splitKey(f.Name()))
}

// deleteHandle removes the object behind a handle opened with DELETE, with POSIX semantics (§5.5):
// the name goes at once, as on Linux, even while another program holds the file open.
func deleteHandle(h windows.Handle) error {
	flags := uint32(windows.FILE_DISPOSITION_DELETE | windows.FILE_DISPOSITION_POSIX_SEMANTICS | windows.FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE)
	return windows.SetFileInformationByHandle(h, windows.FileDispositionInfoEx, (*byte)(unsafe.Pointer(&flags)), 4)
}

// made checks a just-made object by its handle, and removes it if the check fails (§3.2).
func (d *dir) made(h windows.Handle, name string, typ int) (objStat, Errno) {
	st, e := d.r.statHandle(h, childPathOf(d.comps, name))
	if e != OK || st.foreign || st.reparse || st.typ != typ || !d.r.finalPathIs(h, d.comps, name) {
		deleteHandle(h)
		return objStat{}, ENOENT
	}
	return st, OK
}

// create makes a regular file that must not exist. Its exec bits are dropped, as a umask would
// (§5.2); a mode without the owner's write never reaches here (E41).
func (d *dir) create(name string, _ uint32) (objStat, Errno) {
	if !ntNameOK(name) {
		return objStat{}, EINVAL
	}
	h, err := ntOpen(d.h, name, windows.FILE_WRITE_DATA|windows.FILE_READ_ATTRIBUTES|windows.DELETE|windows.SYNCHRONIZE,
		windows.FILE_CREATE, syncOpen|windows.FILE_NON_DIRECTORY_FILE, windows.FILE_ATTRIBUTE_NORMAL)
	if err != nil {
		return objStat{}, errnoOf(err)
	}
	defer windows.CloseHandle(h)
	return d.made(h, name, ObjTypeFile)
}

func (d *dir) mkdir(name string, _ uint32) (objStat, Errno) {
	if !ntNameOK(name) {
		return objStat{}, EINVAL
	}
	h, err := ntOpen(d.h, name, windows.FILE_LIST_DIRECTORY|windows.FILE_READ_ATTRIBUTES|windows.DELETE|windows.SYNCHRONIZE,
		windows.FILE_CREATE, syncOpen|windows.FILE_DIRECTORY_FILE, windows.FILE_ATTRIBUTE_NORMAL)
	if err != nil {
		return objStat{}, errnoOf(err)
	}
	defer windows.CloseHandle(h)
	return d.made(h, name, ObjTypeDir)
}

// symlink: a Windows mount makes no symlinks (E18).
func (d *dir) symlink(string, string) (objStat, Errno) { return objStat{}, EPERM }

func (d *dir) remove(name string, options uint32) Errno {
	if !ntNameOK(name) {
		return ENOENT
	}
	h, err := ntOpen(d.h, name, windows.DELETE|windows.FILE_READ_ATTRIBUTES|windows.SYNCHRONIZE, windows.FILE_OPEN, syncOpen|options, 0)
	if err != nil {
		return errnoOf(err)
	}
	defer windows.CloseHandle(h)
	if !d.r.finalPathIs(h, d.comps, name) {
		return ENOENT
	}
	return errnoOf(deleteHandle(h))
}

func (d *dir) unlink(name string) Errno { return d.remove(name, windows.FILE_NON_DIRECTORY_FILE) }

func (d *dir) rmdir(name string) Errno { return d.remove(name, windows.FILE_DIRECTORY_FILE) }

// Rename flags as the protocol carries them (§5.5): Linux's own values.
const (
	renameNoReplace = 1
	renameExchange  = 2
)

// rename moves name to toName in to, by the handle of what it moves, with POSIX semantics (§5.5):
// over an open file it works when the holder shares delete, and is EBUSY otherwise.
// RENAME_NOREPLACE is ReplaceIfExists = false; RENAME_EXCHANGE has no Windows equivalent.
func (d *dir) rename(name string, to *dir, toName string, flags uint32) Errno {
	if flags&renameExchange != 0 {
		return EINVAL
	}
	if !ntNameOK(name) {
		return ENOENT
	}
	if !ntNameOK(toName) {
		return EINVAL
	}
	h, err := ntOpen(d.h, name, windows.DELETE|windows.FILE_READ_ATTRIBUTES|windows.SYNCHRONIZE, windows.FILE_OPEN, syncOpen, 0)
	if err != nil {
		return errnoOf(err)
	}
	defer windows.CloseHandle(h)
	if !d.r.finalPathIs(h, d.comps, name) {
		return ENOENT
	}
	units := utf16.Encode([]rune(toName))
	const nameAt = 20 // Flags, RootDirectory at 8, FileNameLength at 16
	buf := make([]byte, nameAt+2*len(units)+2)
	info := uint32(windows.FILE_RENAME_POSIX_SEMANTICS | windows.FILE_RENAME_IGNORE_READONLY_ATTRIBUTE)
	if flags&renameNoReplace == 0 {
		info |= windows.FILE_RENAME_REPLACE_IF_EXISTS
	}
	binary.LittleEndian.PutUint32(buf[0:], info)
	*(*windows.Handle)(unsafe.Pointer(&buf[8])) = to.h
	binary.LittleEndian.PutUint32(buf[16:], uint32(2*len(units)))
	for i, u := range units {
		binary.LittleEndian.PutUint16(buf[nameAt+2*i:], u)
	}
	for try := 0; ; try++ {
		var iosb windows.IO_STATUS_BLOCK
		err := windows.NtSetInformationFile(h, &iosb, &buf[0], uint32(len(buf)), fileRenameInformationEx)
		if err == nil {
			return OK
		}
		// A target held open without FILE_SHARE_DELETE answers a sharing violation or access
		// denied; held is what it is, after the same retries as an open (§5.5).
		if err != windows.STATUS_SHARING_VIOLATION && err != windows.STATUS_ACCESS_DENIED {
			return errnoOf(err)
		}
		if _, e := to.stat(toName); e != OK {
			return errnoOf(err)
		}
		if try >= sharingRetries {
			return EBUSY
		}
		time.Sleep(sharingPause)
	}
}

// attributeHandle opens the verified object for its attributes, rechecking a regular file's link
// count as a write of its contents does (E25).
func (d *dir) attributeHandle(name string, before objStat) (windows.Handle, Errno) {
	h, e := d.openChild(name, before, windows.FILE_WRITE_ATTRIBUTES, 0)
	if e == OK && before.typ == ObjTypeFile {
		if st, e := d.r.statHandle(h, nil); e != OK || st.nlink != 1 {
			windows.CloseHandle(h)
			return 0, ENOENT
		}
	}
	return h, e
}

func setBasic(h windows.Handle, b *fileBasicInfo) Errno {
	return errnoOf(windows.SetFileInformationByHandle(h, windows.FileBasicInfo, (*byte)(unsafe.Pointer(b)), uint32(unsafe.Sizeof(*b))))
}

// setMode maps a mode onto Windows (§5.2). A directory has no mode to set. A file's owner write
// bit is the read-only attribute (E41 has already refused a mode without it, so the attribute is
// cleared); its exec bit comes from git's index, so a chmod that would change it is EPERM, not a
// silent success.
func (d *dir) setMode(name string, before objStat, mode uint32) Errno {
	if before.typ != ObjTypeFile {
		return OK
	}
	if (mode&0o100 != 0) != (before.mode&0o100 != 0) {
		return EPERM
	}
	h, e := d.attributeHandle(name, before)
	if e != OK {
		return e
	}
	defer windows.CloseHandle(h)
	if before.attrs&windows.FILE_ATTRIBUTE_READONLY == 0 {
		return OK
	}
	attrs := before.attrs &^ windows.FILE_ATTRIBUTE_READONLY
	if attrs == 0 {
		attrs = windows.FILE_ATTRIBUTE_NORMAL
	}
	return setBasic(h, &fileBasicInfo{FileAttributes: attrs})
}

// filetime is a time for FILE_BASIC_INFO: 0 leaves it alone. §5.3 refuses a time before
// 1601-01-01, which NTFS cannot store; the protocol's nanoseconds since 1970 in an int64 reach
// back only to 1677, so the refusal is kept for a time that would not land after FILETIME's epoch.
func filetime(kind uint8, ns int64, now time.Time) (int64, Errno) {
	switch kind {
	case TimeNow:
		ns = now.UnixNano()
	case TimeValue:
	default:
		return 0, OK
	}
	ft := ns/100 + filetimeEpochSeconds*1e7
	if ft <= 0 {
		return 0, EINVAL
	}
	return ft, OK
}

func (d *dir) setTimes(name string, before objStat, atimeKind uint8, atime int64, mtimeKind uint8, mtime int64) Errno {
	now := d.r.now()
	at, e := filetime(atimeKind, atime, now)
	if e != OK {
		return e
	}
	mt, e := filetime(mtimeKind, mtime, now)
	if e != OK {
		return e
	}
	h, e := d.attributeHandle(name, before)
	if e != OK {
		return e
	}
	defer windows.CloseHandle(h)
	return setBasic(h, &fileBasicInfo{LastAccessTime: at, LastWriteTime: mt})
}

// syncFile is FSYNC: FlushFileBuffers, which needs write access, so on a handle of its own. A file
// the runner cannot open for writing holds nothing this mount could have left unflushed.
func syncFile(f *os.File, _ bool) Errno {
	h, err := ntOpen(windows.Handle(f.Fd()), "", windows.FILE_APPEND_DATA|windows.SYNCHRONIZE, windows.FILE_OPEN,
		windows.FILE_SYNCHRONOUS_IO_NONALERT|windows.FILE_NON_DIRECTORY_FILE, 0)
	if err != nil {
		if errnoOf(err) == EACCES {
			return OK
		}
		return errnoOf(err)
	}
	defer windows.CloseHandle(h)
	return errnoOf(windows.FlushFileBuffers(h))
}

// sync is FSYNCDIR, which is 0 on Windows (§6.3.4).
func (d *dir) sync() Errno { return OK }

// fsSpace reads the worktree's volume for the floor (§4): its size and what is free to the
// runner's user, in bytes.
func (r *root) fsSpace() (total, free uint64, err error) {
	p, err := windows.UTF16PtrFromString(r.final + `\`)
	if err != nil {
		return 0, 0, err
	}
	var all uint64
	err = windows.GetDiskFreeSpaceEx(p, &free, &total, &all)
	return total, free, err
}

// throughRepo reports whether a path, as far as it exists, passes through or ends at an embedded
// repository: what a new symlink's target must not do (E19).
func (r *root) throughRepo(comps Path) bool {
	cur := r.h
	defer func() {
		if cur != r.h {
			windows.CloseHandle(cur)
		}
	}()
	for i, name := range comps {
		h, st, e := r.openDirAt(cur, name, comps[:i+1])
		if e != OK {
			return false
		}
		if cur != r.h {
			windows.CloseHandle(cur)
		}
		cur = h
		if r.verdict(h, st) {
			return true
		}
	}
	return false
}

// An execIndex says which files git's index records as 100755 (§5.2), read again when the index
// changes, at most every quarter second.
type execIndex struct {
	root string
	now  func() time.Time

	mu      sync.Mutex
	index   string
	checked time.Time
	size    int64
	mtime   time.Time
	paths   map[string]bool
}

func newExecIndex(root string, now func() time.Time) *execIndex {
	x := &execIndex{root: root, now: now}
	if out, err := exec.Command("git", "-C", root, "rev-parse", "--absolute-git-dir").Output(); err == nil {
		x.index = strings.TrimSpace(string(out)) + "/index"
	}
	return x
}

func (x *execIndex) executable(comps Path) bool {
	if x.index == "" {
		return false
	}
	x.mu.Lock()
	defer x.mu.Unlock()
	if now := x.now(); x.paths == nil || now.Sub(x.checked) >= 250*time.Millisecond {
		x.checked = now
		fi, err := os.Stat(x.index)
		if err != nil {
			x.paths = map[string]bool{}
		} else if x.paths == nil || fi.Size() != x.size || !fi.ModTime().Equal(x.mtime) {
			x.size, x.mtime = fi.Size(), fi.ModTime()
			x.paths = map[string]bool{}
			if out, err := exec.Command("git", "-C", x.root, "ls-files", "--stage", "-z").Output(); err == nil {
				for _, rec := range strings.Split(string(out), "\x00") {
					meta, path, ok := strings.Cut(rec, "\t")
					if ok && strings.HasPrefix(meta, "100755 ") {
						x.paths[path] = true
					}
				}
			}
		}
	}
	return x.paths[keyOf(comps)]
}
