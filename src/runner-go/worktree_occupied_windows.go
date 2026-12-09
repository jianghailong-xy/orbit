//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// occupiedLookTimeout bounds one look. Reading the name of a handle can wait on the file it names: Windows serializes
// every call on a handle opened for synchronous I/O, so a process blocked in a read holds the look until the read ends.
// A look that has not finished by then is no answer, and the checkouts are kept.
const occupiedLookTimeout = 30 * time.Second

// occupiedLookStuck is set while a look that ran out of time is still waiting on a handle. The next look does not
// start another beside it: it would wait on the same handle.
var occupiedLookStuck atomic.Bool

// occupiedCheckouts names the directories under root that something else is in: a process, by its working
// directory, its executable or a file or directory it holds open, or a volume mounted in one. Windows has no /proc:
// the processes come from a Toolhelp snapshot, their open handles from the system's handle table, and each file
// handle of a process this account may open is duplicated and named. A working directory is such a handle too,
// so a 32-bit process, whose working directory processCwd does not read, is still seen.
//
// An error means this machine cannot say, and the caller keeps every checkout: the handle table or the process list
// could not be read, the look did not finish in time, or a process of this account could not be looked into (an
// elevated one, seen from a runner that is not). Another account's process cannot be opened at all and is not looked
// for, as on Linux: its processes have no business in a checkout this runner owns. Nor is a protected process, which
// no account may look into, its own included: Windows starts those (Defender's DefenderSessionHelper runs as the
// signed-in account), only its image is read, and a file one holds open still stops the sweep's move-aside
// (moveCheckoutAside), which keeps the checkout.
func occupiedCheckouts(root string) (map[string]bool, error) {
	if occupiedLookStuck.Load() {
		return nil, errors.New("an earlier look into what is open in the checkouts is still waiting on a handle")
	}
	type answer struct {
		occupied map[string]bool
		err      error
	}
	done := make(chan answer, 1)
	occupiedLookStuck.Store(true)
	go func() {
		occupied, err := lookIntoCheckouts(root)
		occupiedLookStuck.Store(false)
		done <- answer{occupied, err}
	}()
	select {
	case a := <-done:
		return a.occupied, a.err
	case <-time.After(occupiedLookTimeout):
		return nil, fmt.Errorf("the look into what is open in the checkouts did not finish in %s", occupiedLookTimeout)
	}
}

// systemHandles reads the system's handle table. A variable only so a test can stand on a machine that cannot read it.
var systemHandles = readSystemHandles

// volumeMountPoints lists every folder a volume is mounted at. A variable only so a test can mount one without
// administrator rights.
var volumeMountPoints = readVolumeMountPoints

func lookIntoCheckouts(root string) (map[string]bool, error) {
	roots := worktreeTeardownRoots(root)
	if len(roots) == 0 {
		return nil, fmt.Errorf("%s is no directory to look in", root)
	}
	fileType, final, err := lookAtRoot(root)
	if err != nil {
		return nil, err
	}
	// What a handle names is the final path, through junctions, which filepath.EvalSymlinks no longer follows, and
	// through a subst drive or a short 8.3 name.
	if final = winComparablePath(final); final != "" && !slices.Contains(roots, final) {
		roots = append(roots, final)
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	// NTFS names are case-insensitive, and what a handle or a process says is compared lower-cased; this is the name
	// as it stands on disk, which is what the caller asks about.
	onDisk := make(map[string]string, len(entries))
	for _, e := range entries {
		onDisk[strings.ToLower(e.Name())] = e.Name()
	}
	occupied := map[string]bool{}
	mark := func(p string) {
		p = winComparablePath(p)
		for _, r := range roots {
			if rest, ok := strings.CutPrefix(p, r+`\`); ok {
				name, _, _ := strings.Cut(rest, `\`)
				if real, ok := onDisk[name]; ok {
					occupied[real] = true
				} else {
					occupied[name] = true
				}
			}
		}
	}

	mounts, err := volumeMountPoints()
	if err != nil {
		return nil, fmt.Errorf("the volumes mounted on this machine cannot be listed: %w", err)
	}
	for _, m := range mounts {
		mark(m)
	}

	handles, err := systemHandles()
	if err != nil {
		return nil, fmt.Errorf("the system's handle table cannot be read: %w", err)
	}
	byProcess := map[uint32][]uintptr{}
	for _, h := range handles {
		if h.ObjectTypeIndex == fileType {
			pid := uint32(h.UniqueProcessId)
			byProcess[pid] = append(byProcess[pid], h.HandleValue)
		}
	}

	me, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, fmt.Errorf("this runner's own account cannot be read: %w", err)
	}
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, fmt.Errorf("the processes cannot be listed: %w", err)
	}
	defer windows.CloseHandle(snap)
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err := windows.Process32First(snap, &entry); err == nil; err = windows.Process32Next(snap, &entry) {
		pid := entry.ProcessID
		if pid == 0 || pid == 4 {
			continue // the idle process and the kernel's
		}
		cwd, image := processCwdAndImage(pid)
		mark(cwd)
		mark(image)
		process, err := windows.OpenProcess(windows.PROCESS_DUP_HANDLE, false, pid)
		if err != nil {
			if processOfAccount(pid, me.User.Sid) && !processProtected(pid) {
				return nil, fmt.Errorf("process %d (%s) is this account's and what it has open cannot be read: %w",
					pid, windows.UTF16ToString(entry.ExeFile[:]), err)
			}
			continue // another account's, a protected one, or exited since the snapshot
		}
		for _, value := range byProcess[pid] {
			mark(openHandlePath(process, windows.Handle(value)))
		}
		windows.CloseHandle(process)
	}
	return occupied, nil
}

// winComparablePath is p as worktreeTeardownRoots writes a root: no \\?\ prefix, cleaned, lower-cased.
func winComparablePath(p string) string {
	if p == "" {
		return ""
	}
	if rest, ok := strings.CutPrefix(p, `\\?\UNC\`); ok {
		p = `\\` + rest
	}
	p = strings.TrimPrefix(p, `\\?\`)
	return strings.ToLower(filepath.Clean(p))
}

// processOfAccount reports whether pid runs as sid. A process whose account cannot be read is not counted as one of
// this account's: a process this runner may not open a token of belongs to somebody else, SYSTEM above all.
func processOfAccount(pid uint32, sid *windows.SID) bool {
	process, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(process)
	var token windows.Token
	if err := windows.OpenProcessToken(process, windows.TOKEN_QUERY, &token); err != nil {
		return false
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	return err == nil && windows.EqualSid(user.User.Sid, sid)
}

// processProtected reports whether pid is a protected process, whose handles no other process may read whatever its
// account. One whose protection cannot be read is not counted as protected.
func processProtected(pid uint32) bool {
	process, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(process)
	var protection byte // PS_PROTECTION: zero for an unprotected process
	err = windows.NtQueryInformationProcess(process, windows.ProcessProtectionInformation, unsafe.Pointer(&protection), 1, nil)
	return err == nil && protection != 0
}

// openHandlePath names the file or directory a handle of process is open on, or "" for one that is gone, not on a
// disk, or cannot be named.
func openHandlePath(process windows.Handle, value windows.Handle) string {
	var dup windows.Handle
	if err := windows.DuplicateHandle(process, value, windows.CurrentProcess(), &dup, 0, false, windows.DUPLICATE_SAME_ACCESS); err != nil {
		return ""
	}
	defer windows.CloseHandle(dup)
	if kind, err := windows.GetFileType(dup); err != nil || kind != windows.FILE_TYPE_DISK {
		return ""
	}
	return finalPath(dup)
}

// finalPath is the path a handle is open on, as a DOS path, or "" when it cannot be named.
func finalPath(h windows.Handle) string {
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetFinalPathNameByHandle(h, &buf[0], uint32(len(buf)), 0) // FILE_NAME_NORMALIZED | VOLUME_NAME_DOS
	if err != nil || n == 0 || int(n) > len(buf) {
		return ""
	}
	return windows.UTF16ToString(buf[:n])
}

// systemHandle is SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX, one entry of SystemExtendedHandleInformation.
type systemHandle struct {
	Object                uintptr
	UniqueProcessId       uintptr
	HandleValue           uintptr
	GrantedAccess         uint32
	CreatorBackTraceIndex uint16
	ObjectTypeIndex       uint16
	HandleAttributes      uint32
	Reserved              uint32
}

const systemExtendedHandleInformation = 64

func readSystemHandles() ([]systemHandle, error) {
	size := uint32(1 << 20)
	for range 8 {
		buf := make([]byte, size)
		var needed uint32
		err := windows.NtQuerySystemInformation(systemExtendedHandleInformation, unsafe.Pointer(&buf[0]), size, &needed)
		if errors.Is(err, windows.STATUS_INFO_LENGTH_MISMATCH) {
			// The table grows between two calls: ask for more than it said.
			size = max(size*2, needed+needed/4)
			continue
		}
		if err != nil {
			return nil, err
		}
		// SYSTEM_HANDLE_INFORMATION_EX: a count, a reserved word, then the entries.
		header := 2 * unsafe.Sizeof(uintptr(0))
		count := *(*uintptr)(unsafe.Pointer(&buf[0]))
		if uintptr(len(buf)) < header+count*unsafe.Sizeof(systemHandle{}) {
			return nil, fmt.Errorf("the handle table says it has %d entries, more than came back", count)
		}
		return append([]systemHandle(nil), unsafe.Slice((*systemHandle)(unsafe.Pointer(&buf[header])), count)...), nil
	}
	return nil, errors.New("the handle table kept growing faster than it could be read")
}

// lookAtRoot opens the worktrees root and reads two things from that handle: its final path, and the object type index
// the handle table gives a file or directory, which is not fixed across versions of Windows.
func lookAtRoot(dir string) (fileType uint16, final string, err error) {
	name, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return 0, "", err
	}
	h, err := windows.CreateFile(name, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil,
		windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return 0, "", fmt.Errorf("%s cannot be opened: %w", dir, err)
	}
	defer windows.CloseHandle(h)
	handles, err := systemHandles()
	if err != nil {
		return 0, "", fmt.Errorf("the system's handle table cannot be read: %w", err)
	}
	self := uintptr(os.Getpid())
	for _, e := range handles {
		if e.UniqueProcessId == self && e.HandleValue == uintptr(h) {
			return e.ObjectTypeIndex, finalPath(h), nil
		}
	}
	return 0, "", errors.New("the handle table does not hold this runner's own handle on " + dir)
}

// readVolumeMountPoints lists the folders every volume on this machine is mounted at, drive roots among them.
func readVolumeMountPoints() ([]string, error) {
	volume := make([]uint16, windows.MAX_PATH+1)
	find, err := windows.FindFirstVolume(&volume[0], uint32(len(volume)))
	if err != nil {
		return nil, err
	}
	defer windows.FindVolumeClose(find)
	var mounts []string
	for {
		names := make([]uint16, 1024)
		var needed uint32
		err := windows.GetVolumePathNamesForVolumeName(&volume[0], &names[0], uint32(len(names)), &needed)
		if errors.Is(err, windows.ERROR_MORE_DATA) {
			names = make([]uint16, needed)
			err = windows.GetVolumePathNamesForVolumeName(&volume[0], &names[0], uint32(len(names)), &needed)
		}
		if err != nil {
			return nil, err
		}
		// A list of strings, each ended by a NUL, the list by another.
		for start, i := 0, 0; i < len(names); i++ {
			if names[i] != 0 {
				continue
			}
			if i == start {
				break
			}
			mounts = append(mounts, windows.UTF16ToString(names[start:i]))
			start = i + 1
		}
		if err := windows.FindNextVolume(find, &volume[0], uint32(len(volume))); err != nil {
			if errors.Is(err, windows.ERROR_NO_MORE_FILES) {
				return mounts, nil
			}
			return nil, err
		}
	}
}

// moveCheckoutAside renames a checkout out of its path, before it is removed under the other name. Windows renames no
// directory while anything holds a file or directory under it open, however briefly: an antivirus scan or the search
// indexer opening a file it has just noticed is enough. Such a hold is tried again for a second; one that lasts is a
// holder the look did not see, and the checkout stays.
func moveCheckoutAside(path, aside string) error {
	var err error
	for range 10 {
		err = os.Rename(path, aside)
		if err == nil || !(errors.Is(err, windows.ERROR_ACCESS_DENIED) || errors.Is(err, windows.ERROR_SHARING_VIOLATION)) {
			return err
		}
		time.Sleep(100 * time.Millisecond)
	}
	return err
}
