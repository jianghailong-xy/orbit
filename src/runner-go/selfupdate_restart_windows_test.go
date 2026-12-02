//go:build windows

package main

import (
	"bytes"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// A runner binary that is running, as a child of the test: the test binary itself, copied to where an install
// keeps orbit.exe, waiting until its stdin closes.
func TestRunningExeHelperProcess(t *testing.T) {
	if os.Getenv("ORBIT_RUNNING_EXE_HELPER") == "" {
		return // run as a test of its own: nothing to do (cmd/windows-tests counts a skip as not passing)
	}
	_, _ = io.Copy(io.Discard, os.Stdin)
	os.Exit(0)
}

// copyFile copies src to dst.
func copyFile(t *testing.T, src, dst string) {
	t.Helper()
	data, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, data, 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestASelfUpdateMovesTheRunningExeAsideAndALaterStartRemovesIt(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "orbit.exe")
	copyFile(t, os.Args[0], exe)
	defer func(prev func() (string, error)) { osExecutable = prev }(osExecutable)
	osExecutable = func() (string, error) { return exe, nil }

	running := exec.Command(exe, "-test.run=^TestRunningExeHelperProcess$")
	running.Env = append(os.Environ(), "ORBIT_RUNNING_EXE_HELPER=1")
	stdin, err := running.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := running.Start(); err != nil {
		t.Fatal(err)
	}
	defer running.Process.Kill()

	// What a write over a running exe meets, and what the install is for.
	if err := os.WriteFile(exe, []byte("x"), 0o755); err == nil {
		t.Fatal("a running exe was overwritten in place; this test would not show the rename aside")
	}
	release := []byte("MZ the release")
	staged := stagedReleasePath(exe)
	if filepath.Dir(staged) != dir || !strings.HasSuffix(staged, ".exe") {
		t.Fatalf("stagedReleasePath = %s, want an .exe beside %s", staged, exe)
	}
	if err := os.WriteFile(staged, release, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := replaceExecutable(staged, exe); err != nil {
		t.Fatalf("replaceExecutable with orbit.exe running: %v", err)
	}
	if got, _ := os.ReadFile(exe); !bytes.Equal(got, release) {
		t.Fatalf("orbit.exe is %q after the swap, want the release", got)
	}
	if _, err := os.Stat(staged); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the staged release is still there: %v", err)
	}
	old, _ := filepath.Glob(filepath.Join(dir, "orbit.old-*.exe"))
	if len(old) != 1 {
		t.Fatalf("copies moved aside: %v, want one", old)
	}

	// A later start, while the old image still runs (an `orbit mcp` started before the update): it stays.
	removeReplacedExecutables()
	if _, err := os.Stat(old[0]); err != nil {
		t.Fatalf("the old exe, still running, was removed or lost: %v", err)
	}
	stdin.Close()
	if err := running.Wait(); err != nil {
		t.Fatalf("the running old exe did not keep running from where it was moved: %v", err)
	}
	// The next start, with nothing running it: it goes.
	removeReplacedExecutables()
	if _, err := os.Stat(old[0]); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the old exe was left after nothing ran it: %v", err)
	}
	if got, _ := os.ReadFile(exe); !bytes.Equal(got, release) {
		t.Fatal("removing the old copies touched orbit.exe")
	}
}

// holdWithoutDeleteSharing opens path the way a virus scanner does while it scans: with no delete sharing, so a
// rename of it fails until the handle closes.
func holdWithoutDeleteSharing(t *testing.T, path string) windows.Handle {
	t.Helper()
	name, _ := windows.UTF16PtrFromString(path)
	h, err := windows.CreateFile(name, windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func TestReplaceExecutableWaitsOutAScannerHoldingTheRelease(t *testing.T) {
	defer func(a int, w time.Duration) { fileBusyAttempts, fileBusyWait = a, w }(fileBusyAttempts, fileBusyWait)
	fileBusyAttempts, fileBusyWait = 40, 50*time.Millisecond
	dir := t.TempDir()
	exe := filepath.Join(dir, "orbit.exe")
	staged := filepath.Join(dir, "orbit.new-1.exe")
	if err := os.WriteFile(exe, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(staged, []byte("new"), 0o755); err != nil {
		t.Fatal(err)
	}
	h := holdWithoutDeleteSharing(t, staged)
	time.AfterFunc(500*time.Millisecond, func() { windows.CloseHandle(h) })
	if err := replaceExecutable(staged, exe); err != nil {
		t.Fatalf("replaceExecutable did not wait out the held release: %v", err)
	}
	if got, _ := os.ReadFile(exe); string(got) != "new" {
		t.Fatalf("orbit.exe = %q, want the release", got)
	}
}

func TestReplaceExecutablePutsTheOldExeBackWhenTheReleaseStaysHeld(t *testing.T) {
	defer func(a int, w time.Duration) { fileBusyAttempts, fileBusyWait = a, w }(fileBusyAttempts, fileBusyWait)
	fileBusyAttempts, fileBusyWait = 3, 10*time.Millisecond
	dir := t.TempDir()
	exe := filepath.Join(dir, "orbit.exe")
	staged := filepath.Join(dir, "orbit.new-1.exe")
	if err := os.WriteFile(exe, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(staged, []byte("new"), 0o755); err != nil {
		t.Fatal(err)
	}
	h := holdWithoutDeleteSharing(t, staged)
	defer windows.CloseHandle(h)
	err := replaceExecutable(staged, exe)
	if err == nil || !fileBusy(err) {
		t.Fatalf("replaceExecutable = %v, want the held release's error", err)
	}
	if got, _ := os.ReadFile(exe); string(got) != "old" {
		t.Fatalf("orbit.exe = %q after a failed swap, want the old one back", got)
	}
	if old, _ := filepath.Glob(filepath.Join(dir, "orbit.old-*.exe")); len(old) != 0 {
		t.Fatalf("a copy was left aside after the old exe was put back: %v", old)
	}
}

func TestRetryWhileFileBusyDoesNotRetryOtherErrors(t *testing.T) {
	calls := 0
	err := retryWhileFileBusy(func() error { calls++; return os.ErrNotExist })
	if !errors.Is(err, os.ErrNotExist) || calls != 1 {
		t.Fatalf("retryWhileFileBusy = %v after %d calls, want the error after one", err, calls)
	}
}
