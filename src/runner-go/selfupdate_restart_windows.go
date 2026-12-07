//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/windows"
)

// The self-update on Windows (decided on the Windows runner project's self-update task, from what the
// logon-task spike observed). Windows has no exec that keeps the pid, and a running exe can be renamed
// aside but not overwritten. So the install moves orbit.exe aside to orbit.old-<n>.exe and puts the
// tested release in its place, and the restart is a new process: the runner exits with the code
// orbit-launcher — the logon task's own instance — said it starts the runner again on
// (ORBIT_LAUNCHER_RESTART_CODE), and the launcher starts orbit.exe, now the new release, in its place.
// A runner started by hand, with no launcher above it, starts the new release itself and exits. The
// copy moved aside is removed at a later start (removeReplacedExecutables); until then an `orbit mcp`
// a session started before the update may still be running it.

// selfUpdateHandsOnJobs: the restart is a new process, which cannot reap the jobs as an exec's image can.
// Each job runs under a keeper that leaves its exit code beside its record instead
// (background_job_keeper_windows.go), so the drain hands the jobs on as on Unix, and the runner that
// starts next adopts them (background_job_adopt_windows.go) and reports how they end.
const selfUpdateHandsOnJobs = true

// launcherRestartEnv is how orbit-launcher tells the runner it starts which exit code restarts it.
const launcherRestartEnv = "ORBIT_LAUNCHER_RESTART_CODE"

// launcherRestartCode is the exit code orbit-launcher starts this runner again on, 0 when no launcher
// said. Read once and taken out of the environment, so the sessions' processes do not inherit it.
var launcherRestartCode = func() int {
	v, ok := os.LookupEnv(launcherRestartEnv)
	if !ok {
		return 0
	}
	_ = os.Unsetenv(launcherRestartEnv)
	n, err := strconv.Atoi(v)
	if err != nil || n <= 0 || n > 255 {
		return 0
	}
	return n
}()

// execCurrentProcess ends this process for a clean start of the runner's binary — the release just
// installed, or the same one after an update that failed — and returns only if it cannot.
func execCurrentProcess() error {
	exe, err := resolvedExecutable()
	if err != nil {
		return err
	}
	if launcherRestartCode != 0 {
		logln(fmt.Sprintf("exiting with code %d for orbit-launcher to start %s again", launcherRestartCode, exe))
		os.Exit(launcherRestartCode)
	}
	cmd := exec.Command(exe, os.Args[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Start(); err != nil {
		return err
	}
	logln(fmt.Sprintf("started %s again as pid %d; this process exits", exe, cmd.Process.Pid))
	os.Exit(0)
	return nil
}

// exeStem is exe's file name without its .exe.
func exeStem(exe string) string {
	base := filepath.Base(exe)
	if ext := filepath.Ext(base); strings.EqualFold(ext, ".exe") {
		base = strings.TrimSuffix(base, ext)
	}
	return base
}

// stagedReleasePath is where a downloaded release is written and tested before it replaces exe. It
// keeps the .exe that Windows, and a virus scanner, read a program by.
func stagedReleasePath(exe string) string {
	return filepath.Join(filepath.Dir(exe), fmt.Sprintf("%s.new-%d.exe", exeStem(exe), os.Getpid()))
}

// replaceExecutable moves exe aside and the tested release at staged into its place. exe is running,
// which a rename does not stand in the way of but a write over it does. If the release cannot be put
// in place, exe is put back.
func replaceExecutable(staged, exe string) error {
	aside := filepath.Join(filepath.Dir(exe), fmt.Sprintf("%s.old-%d.exe", exeStem(exe), time.Now().UnixNano()))
	movedAside := true
	if err := retryWhileFileBusy(func() error { return os.Rename(exe, aside) }); err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("moving the running %s aside: %w", filepath.Base(exe), err)
		}
		movedAside = false
	}
	if err := retryWhileFileBusy(func() error { return os.Rename(staged, exe) }); err != nil {
		if movedAside {
			if back := os.Rename(aside, exe); back != nil {
				return fmt.Errorf("%w; putting the previous %s back failed too: %v", err, filepath.Base(exe), back)
			}
		}
		return err
	}
	return nil
}

// How long a file may stay busy before what needs it gives up: a virus scanner holds an exe just
// written while it scans it, for seconds on a large one.
var (
	fileBusyAttempts = 60
	fileBusyWait     = 500 * time.Millisecond
)

// retryWhileFileBusy runs op until it does not fail on a file another process holds, for as long as
// fileBusyAttempts and fileBusyWait allow.
func retryWhileFileBusy(op func() error) error {
	for i := 1; ; i++ {
		err := op()
		if err == nil || !fileBusy(err) || i >= fileBusyAttempts {
			return err
		}
		time.Sleep(fileBusyWait)
	}
}

// fileBusy reports whether err is a file another process holds open: a sharing or lock violation, or
// the access denied that a scanner's open of a file with no delete sharing gives a rename.
func fileBusy(err error) bool {
	return errors.Is(err, windows.ERROR_SHARING_VIOLATION) ||
		errors.Is(err, windows.ERROR_LOCK_VIOLATION) ||
		errors.Is(err, windows.ERROR_ACCESS_DENIED)
}

// removeReplacedExecutables removes the copies of the runner's binary earlier self-updates moved aside.
// One still running — an `orbit mcp` that a session started before the update — cannot be removed yet,
// and is left for a later start.
func removeReplacedExecutables() {
	exe, err := resolvedExecutable()
	if err != nil {
		return
	}
	old, _ := filepath.Glob(filepath.Join(filepath.Dir(exe), exeStem(exe)+".old-*.exe"))
	for _, path := range old {
		switch err := os.Remove(path); {
		case err == nil:
			logln("removed " + path + ", which a self-update replaced")
		case !errors.Is(err, os.ErrNotExist):
			logln(fmt.Sprintf("left %s, which a self-update replaced, for a later start: %v", path, err))
		}
	}
}
