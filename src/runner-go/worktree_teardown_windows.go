//go:build windows

package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// worktreeTeardownGrace is how long a terminated process gets to be gone, its handles closed, before the removal goes
// ahead regardless.
const worktreeTeardownGrace = 2 * time.Second

// teardownWorktreeProcesses ends whatever still runs from inside a worktree about to be deleted: a process whose
// working directory or executable is the worktree or below it. On Windows such a process does not merely linger as
// it does on Linux: its open directory and image handles make the deletion fail, and the checkout stays on disk. As
// on Linux, the working directory (and here the image) is the only match, never a command line, and the runner and
// its parent are never targets. Windows has no SIGTERM for a console process, so it is terminated; the session it
// belonged to has already ended. Failures are logged and never block the removal that follows.
func teardownWorktreeProcesses(path string) {
	roots := worktreeTeardownRoots(path)
	if len(roots) == 0 {
		return
	}
	pids := worktreeProcesses(roots)
	if len(pids) == 0 {
		return
	}
	logln("worktree teardown: terminating", len(pids), "leftover process(es) running in", path)
	for _, pid := range pids {
		h, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, pid)
		if err != nil {
			logln("worktree teardown: cannot open process", pid, "in", path+":", err)
			continue
		}
		if err := windows.TerminateProcess(h, 1); err != nil {
			logln("worktree teardown: cannot terminate process", pid, "in", path+":", err)
		} else {
			_, _ = windows.WaitForSingleObject(h, uint32(worktreeTeardownGrace/time.Millisecond))
		}
		windows.CloseHandle(h)
	}
}

// worktreeTeardownRoots is the worktree as written and as resolved, cleaned and lower-cased for comparison: NTFS
// names are case-insensitive. A drive or share root is refused outright.
func worktreeTeardownRoots(path string) []string {
	var roots []string
	for _, p := range []string{path, realPath(path)} {
		abs, err := filepath.Abs(p)
		if err != nil {
			continue
		}
		abs = filepath.Clean(abs)
		if filepath.Dir(abs) == abs {
			continue
		}
		abs = strings.ToLower(abs)
		if !slices.Contains(roots, abs) {
			roots = append(roots, abs)
		}
	}
	return roots
}

// winPathIsUnder compares whole path components, case-insensitively: "<root>-2" is a different directory.
func winPathIsUnder(p string, roots []string) bool {
	if p == "" {
		return false
	}
	p = strings.ToLower(filepath.Clean(strings.TrimPrefix(p, `\\?\`)))
	for _, root := range roots {
		if p == root || strings.HasPrefix(p, root+`\`) {
			return true
		}
	}
	return false
}

// worktreeProcesses lists the processes, other than this one and its parent, whose working directory or executable is
// under one of roots. A process this account may not open is not this account's and is left alone.
func worktreeProcesses(roots []string) []uint32 {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		logln("worktree teardown: cannot list processes:", err)
		return nil
	}
	defer windows.CloseHandle(snap)
	self := uint32(os.Getpid())
	parent := uint32(os.Getppid())
	var pids []uint32
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err := windows.Process32First(snap, &entry); err == nil; err = windows.Process32Next(snap, &entry) {
		pid := entry.ProcessID
		if pid == 0 || pid == 4 || pid == self || pid == parent {
			continue
		}
		cwd, image := processCwdAndImage(pid)
		if winPathIsUnder(cwd, roots) || winPathIsUnder(image, roots) {
			pids = append(pids, pid)
		}
	}
	return pids
}

// processCwdAndImage reads a process's working directory from its PEB and its executable's path. Either is "" when
// it cannot be read: another account's process, a protected one, or a 32-bit one whose PEB this does not read.
func processCwdAndImage(pid uint32) (cwd, image string) {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.PROCESS_QUERY_INFORMATION|windows.PROCESS_VM_READ, false, pid)
	if err != nil {
		h, err = windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
		if err != nil {
			return "", ""
		}
		defer windows.CloseHandle(h)
		return "", processImage(h)
	}
	defer windows.CloseHandle(h)
	return processCwd(h), processImage(h)
}

func processImage(h windows.Handle) string {
	buf := make([]uint16, windows.MAX_LONG_PATH)
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &size); err != nil {
		return ""
	}
	return windows.UTF16ToString(buf[:size])
}

func processCwd(h windows.Handle) string {
	var wow64 bool
	if err := windows.IsWow64Process(h, &wow64); err != nil || wow64 {
		return ""
	}
	var pbi windows.PROCESS_BASIC_INFORMATION
	if err := windows.NtQueryInformationProcess(h, windows.ProcessBasicInformation, unsafe.Pointer(&pbi), uint32(unsafe.Sizeof(pbi)), nil); err != nil || pbi.PebBaseAddress == nil {
		return ""
	}
	var params uintptr
	if !readProcess(h, uintptr(unsafe.Pointer(pbi.PebBaseAddress))+unsafe.Offsetof(pbi.PebBaseAddress.ProcessParameters), unsafe.Pointer(&params), unsafe.Sizeof(params)) || params == 0 {
		return ""
	}
	var dosPath windows.NTUnicodeString
	var p windows.RTL_USER_PROCESS_PARAMETERS
	offset := unsafe.Offsetof(p.CurrentDirectory) + unsafe.Offsetof(p.CurrentDirectory.DosPath)
	if !readProcess(h, params+offset, unsafe.Pointer(&dosPath), unsafe.Sizeof(dosPath)) || dosPath.Length == 0 || dosPath.Buffer == nil {
		return ""
	}
	buf := make([]uint16, dosPath.Length/2)
	if !readProcess(h, uintptr(unsafe.Pointer(dosPath.Buffer)), unsafe.Pointer(&buf[0]), uintptr(dosPath.Length)) {
		return ""
	}
	return windows.UTF16ToString(buf)
}

func readProcess(h windows.Handle, addr uintptr, into unsafe.Pointer, size uintptr) bool {
	var read uintptr
	err := windows.ReadProcessMemory(h, addr, (*byte)(into), size, &read)
	return err == nil && read == size
}
