//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Exit codes of the launcher's own, out of the way of the runner's.
const (
	exitUsage   = 120 // the command line is not one the launcher reads
	exitNoLog   = 121 // the log cannot be opened
	exitNoStart = 122 // the runner could not be started
)

// exitRestart is the exit code the runner ends with to be started again: after a self-update has put a
// new release in its place (src/runner-go/selfupdate_restart_windows.go). The launcher tells the runner
// it in restartEnv. The launcher is the logon task's running instance, so it is the one to start the
// runner again: a runner that started itself would run beside the one the task starts when the
// launcher ends.
const (
	exitRestart = 123
	restartEnv  = "ORBIT_LAUNCHER_RESTART_CODE"
)

func main() {
	l, err := parseArgs(os.Args[1:])
	if err != nil {
		// A GUI program has nowhere to print; the task's last result says it.
		os.Exit(exitUsage)
	}
	log, err := os.OpenFile(l.log, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		os.Exit(exitNoLog)
	}
	note := func(format string, a ...any) {
		fmt.Fprintf(log, "[orbit-launcher %s] %s\n", time.Now().UTC().Format("2006-01-02T15:04:05.000Z07:00"), fmt.Sprintf(format, a...))
	}
	code, err := supervise(l, log, killOnCloseJob(), note)
	if err != nil {
		note("could not start %s: %v", l.argv[0], err)
		os.Exit(exitNoStart)
	}
	os.Exit(code)
}

// supervise runs the runner, and again each time it exits with exitRestart: the exit code it last ended
// with, or why it did not start.
func supervise(l launch, log *os.File, job windows.Handle, note func(string, ...any)) (int, error) {
	for {
		code, err := run(l, log, job, note)
		if err != nil || code != exitRestart {
			return code, err
		}
		note("the runner asked to be started again; starting %s", l.argv[0])
	}
}

// run starts the runner once, in job, and waits for it to end: its exit code, or why it did not start.
func run(l launch, log *os.File, job windows.Handle, note func(string, ...any)) (int, error) {
	cmd := exec.Command(l.argv[0], l.argv[1:]...)
	cmd.Env = append(append(os.Environ(), l.env...), fmt.Sprintf("%s=%d", restartEnv, exitRestart))
	cmd.Stdout, cmd.Stderr = log, log
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	if job != 0 {
		if h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid)); err == nil {
			if err := windows.AssignProcessToJobObject(job, h); err != nil {
				note("the runner (pid %d) is not tied to the launcher: %v", cmd.Process.Pid, err)
			}
			windows.CloseHandle(h)
		}
	}
	_ = cmd.Wait()
	code := cmd.ProcessState.ExitCode()
	note("the runner (pid %d) exited with code %d", cmd.Process.Pid, code)
	return code, nil
}

// killOnCloseJob is a job that ends the process in it when the launcher's handle to it closes, which is when the
// launcher ends, however it ends: ending the task ends the launcher only, and the runner must not outlive it as
// a second runner beside the one the task starts next. SILENT_BREAKAWAY_OK keeps the runner's own children out
// of it; the runner ends those itself. 0 when there is none.
func killOnCloseJob() windows.Handle {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0
	}
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | windows.JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		windows.CloseHandle(job)
		return 0
	}
	return job
}
