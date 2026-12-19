//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func configureSessionProcessTree(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	const createNewProcessGroup = 0x00000200
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNewProcessGroup}
	cmd.Cancel = func() error {
		return terminateSessionProcessTree(cmd)
	}
	cmd.WaitDelay = 5 * time.Second
}

// detachControllingTerminal keeps cmd off the runner's console (CONIN$) so headless CLIs
// (such as agy 1.5.20+ in --print mode) fail fast instead of waiting for interactive sign-in
// when the runner itself runs inside a console.
func detachControllingTerminal(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_NO_WINDOW
}

// terminateSessionProcessTree ends cmd's process and every process it started, read from snapshots of the
// machine's processes, since Windows has no process group to kill at once. Killing the process alone is not
// enough: Git for Windows' bin\bash.exe is a launcher whose child bash runs the command and holds its output.
// taskkill /T did this before, and is refused ("Access denied") to a user signed in over SSH; ending our own
// descendants is not. The tree is frozen before anything in it is killed: each process found is suspended and
// the tree read again, until a read finds nothing new, because a process killed first can leave a child the
// next read cannot place (MSYS runs a command under a stub process that exits with its parent).
func terminateSessionProcessTree(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return os.ErrProcessDone
	}
	if job, ok := sessionProcessJobs.LoadAndDelete(cmd); ok {
		_ = windows.TerminateJobObject(job.(windows.Handle), 1)
		awaitJobObjectEmpty(job.(windows.Handle), jobObjectEmptyWait)
		_ = windows.CloseHandle(job.(windows.Handle))
	}
	// A process already waited for has no handle keeping its pid, which Windows hands to the next process it
	// starts: a walk from it suspended whatever had it (in the tests, another test binary, frozen for good). What
	// the process left running went with its job object above. The handle is held for the whole walk, since a Wait
	// in another goroutine lets go of it the moment the process ends, which ending the job has just made it do.
	var tree []uint32
	if cmd.Process.WithHandle(func(uintptr) { tree = freezeWindowsDescendants(uint32(cmd.Process.Pid)) }) != nil {
		return nil
	}
	err := cmd.Process.Kill()
	for _, pid := range tree {
		terminateWindowsProcess(pid)
	}
	// Done, or already waited for (Go then answers EINVAL): nothing is left to end.
	if err == nil || errors.Is(err, os.ErrProcessDone) || errors.Is(err, syscall.EINVAL) {
		return nil
	}
	return err
}

// jobObjectBasicAccounting is JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, which golang.org/x/sys does not declare.
type jobObjectBasicAccounting struct {
	TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime int64
	TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses     uint32
}

// jobObjectEmptyWait bounds how long ending a job object waits for the last of its processes to go.
const jobObjectEmptyWait = 5 * time.Second

// awaitJobObjectEmpty waits, for at most limit, until no process is left in job. TerminateJobObject only begins
// the end of each: until a process has gone it still holds its files and its working directory, which Windows then
// refuses to delete — a job's output, its checkout.
func awaitJobObjectEmpty(job windows.Handle, limit time.Duration) {
	deadline := time.Now().Add(limit)
	for {
		var info jobObjectBasicAccounting
		if windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation,
			uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), nil) != nil ||
			info.ActiveProcesses == 0 || time.Now().After(deadline) {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// freezeWindowsDescendants suspends root and every process below it, reading the tree again until a read
// finds nothing new, and returns the processes below root.
func freezeWindowsDescendants(root uint32) []uint32 {
	suspendWindowsProcess(root)
	var tree []uint32
	for round := 0; round < 50; round++ {
		found := windowsDescendants(root, tree)
		if len(found) == 0 {
			break
		}
		for _, pid := range found {
			suspendWindowsProcess(pid)
		}
		tree = append(tree, found...)
	}
	return tree
}

// sessionProcessJobs holds the job object of each command startProcessTree started, until its tree is ended.
var sessionProcessJobs sync.Map // *exec.Cmd -> windows.Handle

// startProcessTree starts cmd in a job object of its own, which everything it starts joins, so that ending
// the job ends the tree. It is the one container that holds what a parent-id walk loses: MSYS runs `sleep` in
// `bash -lc 'sleep 3; …'` from a stub process that exits at once, leaving sleep.exe holding the output with a
// parent that no longer exists. The process starts suspended and runs only once it is in the job, so nothing
// it starts can get out first. A job that cannot be made leaves the process to the walk.
func startProcessTree(cmd *exec.Cmd) error {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_SUSPENDED
	if err := cmd.Start(); err != nil {
		return err
	}
	pid := uint32(cmd.Process.Pid)
	h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE|windows.PROCESS_SUSPEND_RESUME, false, pid)
	if err == nil {
		if job, jerr := windows.CreateJobObject(nil, nil); jerr == nil {
			if windows.AssignProcessToJobObject(job, h) == nil {
				sessionProcessJobs.Store(cmd, job)
			} else {
				_ = windows.CloseHandle(job)
			}
		}
		r, _, callErr := procNtResumeProcess.Call(uintptr(h))
		windows.CloseHandle(h)
		if r == 0 {
			return nil
		}
		err = callErr
	}
	// A process that cannot be resumed would wait forever: end it, and say why.
	_ = terminateSessionProcessTree(cmd)
	_ = cmd.Wait()
	return fmt.Errorf("could not start %s: %v", cmd.Path, err)
}

// interruptSessionProcessGroup has no group signal to send on Windows, so it ends the tree: the
// engine's conversation is on disk, and the next turn resumes it.
func interruptSessionProcessGroup(cmd *exec.Cmd) error {
	return terminateSessionProcessTree(cmd)
}

// windowsDescendants lists the processes below root, and below each of known, that are running now and are not
// among known. A process's parent id outlives its parent and is reused, so a process counts only if it started
// no earlier than root and than its parent: without that, whatever was started long ago by an earlier holder of
// one of these ids is suspended and killed, a system process included. A root whose start cannot be read has
// nothing below it that can be told apart from such a process, so nothing is listed.
func windowsDescendants(root uint32, known []uint32) []uint32 {
	rootStart, ok := windowsProcessStart(root)
	if !ok {
		return nil
	}
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(snapshot)
	children := map[uint32][]uint32{}
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		if entry.ProcessID != entry.ParentProcessID {
			children[entry.ParentProcessID] = append(children[entry.ParentProcessID], entry.ProcessID)
		}
	}
	seen := map[uint32]bool{root: true}
	queue := append([]uint32{root}, known...)
	for _, pid := range known {
		seen[pid] = true
	}
	var out []uint32
	for len(queue) > 0 {
		parent := queue[0]
		queue = queue[1:]
		parentStart, _ := windowsProcessStart(parent)
		for _, child := range children[parent] {
			if seen[child] {
				continue
			}
			childStart, running := windowsProcessStart(child)
			if running && childStart < max(rootStart, parentStart) {
				continue
			}
			seen[child] = true
			queue = append(queue, child)
			// One that ended since the snapshot leads to what it started, and its id may be another's by now.
			if running {
				out = append(out, child)
			}
		}
	}
	return out
}

// windowsProcessStart is when pid started, as a FILETIME count; false when it cannot be read (it has exited).
func windowsProcessStart(pid uint32) (int64, bool) {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return 0, false
	}
	defer windows.CloseHandle(h)
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &created, &exited, &kernel, &user); err != nil {
		return 0, false
	}
	return created.Nanoseconds(), true
}

var (
	procNtSuspendProcess = windows.NewLazySystemDLL("ntdll.dll").NewProc("NtSuspendProcess")
	procNtResumeProcess  = windows.NewLazySystemDLL("ntdll.dll").NewProc("NtResumeProcess")
)

// suspendWindowsProcess stops every thread of pid, so it starts nothing more before it is killed.
func suspendWindowsProcess(pid uint32) {
	h, err := windows.OpenProcess(windows.PROCESS_SUSPEND_RESUME, false, pid)
	if err != nil {
		return
	}
	_, _, _ = procNtSuspendProcess.Call(uintptr(h))
	windows.CloseHandle(h)
}

func terminateWindowsProcess(pid uint32) {
	h, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, pid)
	if err != nil {
		return
	}
	_ = windows.TerminateProcess(h, 1)
	windows.CloseHandle(h)
}

// askProcessToStop ends cmd's tree: Windows delivers no SIGTERM (Process.Signal answers an error and the
// process runs on), and a console control event reaches only a process that shares the runner's console, which a
// runner started at logon has none of. What the process would have tidied on SIGTERM is left for the next start.
func askProcessToStop(cmd *exec.Cmd) error {
	return terminateSessionProcessTree(cmd)
}
