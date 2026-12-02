//go:build windows

package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// On Windows a restarted runner — after a self-update, or any start after a runner that went away — is a new
// process. A job an earlier runner started is not its child, and once that job has exited with no handle left
// open to it, its exit code is gone and its pid may name another process. So a job runs under a keeper: this
// binary again, started as `orbit bg-job-keeper`, which runs the job's shell, waits for it, ends whatever it left
// running, writes the code it exited with beside the job's record (bgJobExitPath), and exits with that same code.
// A runner that hosts the job throughout reads the code off the keeper as it would off the shell. One that adopts
// it after a restart (background_job_adopt_windows.go) waits on the keeper, or reads the file if the keeper ended
// while no runner was there.
//
// The keeper also puts the shell in a job object named for the job (bgJobObjectName), which lives while the keeper
// holds it. That is how a runner that adopted the job ends its whole tree, as the unnamed job object
// startProcessTree makes ends it for the runner that started it: a tree read by parent ids loses what MSYS starts
// from its stub processes.

// bgJobKeeperCommand is the keeper's subcommand: `orbit bg-job-keeper <job id> <exit file> -- <command…>`, with
// an empty exit file for a job that is not recorded. main runs it before anything else, so the environment the
// job was given reaches its shell unchanged.
const bgJobKeeperCommand = "bg-job-keeper"

// bgJobCommand is the process a job runs as: its keeper, running name with args (the agent's login shell on its
// command, or the sandbox CLI).
func bgJobCommand(ctx context.Context, name string, args []string, jobID, exitPath string) (*exec.Cmd, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, fmt.Errorf("finding the runner's executable to run the job under: %w", err)
	}
	return exec.CommandContext(ctx, exe, append([]string{bgJobKeeperCommand, jobID, exitPath, "--", name}, args...)...), nil
}

// bgJobObjectName names the job object a job's keeper holds its shell in. Local: the runner that adopts the job
// runs in the same logon session as the one that started it.
func bgJobObjectName(jobID string) string { return `Local\orbit-bg-job-` + jobID }

// runBgJobKeeper is the keeper: it returns the exit code of the command it ran, 1 for one it could not run.
func runBgJobKeeper(args []string) int {
	if len(args) < 4 || args[2] != "--" {
		fmt.Fprintln(os.Stderr, "usage: orbit "+bgJobKeeperCommand+" <job id> <exit file> -- <command…>")
		return 2
	}
	jobID, exitPath, argv := args[0], args[1], args[3:]
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	// Suspended until it is in the job object, so nothing it starts gets out first.
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_SUSPENDED}
	if err := cmd.Start(); err != nil {
		fmt.Fprintln(os.Stderr, "orbit: could not start the background job:", err)
		writeBgJobExit(exitPath, 1)
		return 1
	}
	job, err := holdInNamedJob(cmd.Process.Pid, bgJobObjectName(jobID))
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit: could not start the background job:", err)
		_ = cmd.Process.Kill()
	}
	_ = cmd.Wait()
	code := cmd.ProcessState.ExitCode()
	if job != 0 {
		// What it left running goes with it, as when the runner reaps a job it started (waitSessionProcessTree).
		_ = windows.TerminateJobObject(job, 1)
		awaitJobObjectEmpty(job, jobObjectEmptyWait)
		_ = windows.CloseHandle(job)
	}
	writeBgJobExit(exitPath, code)
	return code
}

// holdInNamedJob puts the suspended process pid in a new job object called name, then lets it run: the job, 0
// when none could be made (the process runs without one), or an error when the process cannot be resumed.
func holdInNamedJob(pid int, name string) (windows.Handle, error) {
	h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE|windows.PROCESS_SUSPEND_RESUME, false, uint32(pid))
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(h)
	var job windows.Handle
	if n, err := windows.UTF16PtrFromString(name); err == nil {
		if job, err = windows.CreateJobObject(nil, n); err == nil && windows.AssignProcessToJobObject(job, h) != nil {
			_ = windows.CloseHandle(job)
			job = 0
		}
	}
	if r, _, callErr := procNtResumeProcess.Call(uintptr(h)); r != 0 {
		if job != 0 {
			_ = windows.CloseHandle(job)
		}
		return 0, callErr
	}
	return job, nil
}

// writeBgJobExit writes code to path, atomically, so a runner reading it finds the whole code or none. Nothing
// for an empty path.
func writeBgJobExit(path string, code int) {
	if path == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return
	}
	tmp := path + ".tmp"
	if os.WriteFile(tmp, []byte(strconv.Itoa(code)), 0o600) == nil {
		_ = os.Rename(tmp, path)
	}
}

// readBgJobExit is the exit code a job's keeper wrote, and whether it wrote one.
func readBgJobExit(sessionID, jobID string) (int, bool) {
	data, err := os.ReadFile(bgJobExitPath(sessionID, jobID))
	if err != nil {
		return 0, false
	}
	code, err := strconv.Atoi(string(data))
	return code, err == nil
}

// processCreatedAt is when pid started (windowsProcessStart), 0 when that cannot be read.
func processCreatedAt(pid int) int64 {
	created, _ := windowsProcessStart(uint32(pid))
	return created
}

var procOpenJobObjectW = windows.NewLazySystemDLL("kernel32.dll").NewProc("OpenJobObjectW")

// keptJob is the keeper of a job a runner adopted from its record: a handle to it, held from the adoption until it
// is reaped, so that its pid names it throughout and its exit code can be read once it has gone.
type keptJob struct {
	jobID string
	pid   int
	mu    sync.Mutex
	h     windows.Handle // 0 once reaped
}

// kill ends the job's tree by the job object its keeper holds it in, then the keeper. A job object that cannot be
// opened — its keeper made none — leaves the tree to a walk by parent ids.
func (k *keptJob) kill() {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.h == 0 {
		return
	}
	const jobObjectTerminate = 0x0008 | 0x0004 // JOB_OBJECT_TERMINATE, and JOB_OBJECT_QUERY for awaitJobObjectEmpty
	var job uintptr
	if name, err := windows.UTF16PtrFromString(bgJobObjectName(k.jobID)); err == nil {
		job, _, _ = procOpenJobObjectW.Call(jobObjectTerminate, 0, uintptr(unsafe.Pointer(name)))
	}
	if job != 0 {
		_ = windows.TerminateJobObject(windows.Handle(job), 1)
		awaitJobObjectEmpty(windows.Handle(job), jobObjectEmptyWait)
		_ = windows.CloseHandle(windows.Handle(job))
		_ = windows.TerminateProcess(k.h, 1)
		return
	}
	tree := freezeWindowsDescendants(uint32(k.pid))
	_ = windows.TerminateProcess(k.h, 1)
	for _, pid := range tree {
		terminateWindowsProcess(pid)
	}
}

// reap waits for the keeper to exit and returns its exit code, the job's.
func (k *keptJob) reap() int {
	k.mu.Lock()
	h := k.h
	k.mu.Unlock()
	if h == 0 {
		return -1
	}
	_, _ = windows.WaitForSingleObject(h, windows.INFINITE)
	var code uint32
	err := windows.GetExitCodeProcess(h, &code)
	k.mu.Lock()
	k.h = 0
	k.mu.Unlock()
	_ = windows.CloseHandle(h)
	if err != nil {
		return -1
	}
	return int(code)
}
