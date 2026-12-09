//go:build windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

// Windows stand-ins for the Unix calls tests make (test_os_unix_test.go). A test that needs what Windows
// does not have gets an error from them and fails; it is then named in windows-test-skips.txt.

const stillActive = 259 // STILL_ACTIVE, what GetExitCodeProcess answers for a process that has not exited

// testKill answers kill(2) for signal 0 (does pid exist) and SIGKILL; a negative pid stands for the
// process alone, Windows having no process groups to signal. Any other signal is unsupported.
func testKill(pid int, sig syscall.Signal) error {
	if pid < 0 {
		pid = -pid
	}
	switch sig {
	case 0:
		h, err := syscall.OpenProcess(syscall.PROCESS_QUERY_INFORMATION, false, uint32(pid))
		if err != nil {
			return syscall.ESRCH
		}
		defer syscall.CloseHandle(h)
		var code uint32
		if err := syscall.GetExitCodeProcess(h, &code); err != nil || code != stillActive {
			return syscall.ESRCH
		}
		return nil
	case syscall.SIGKILL:
		p, err := os.FindProcess(pid)
		if err != nil {
			return syscall.ESRCH
		}
		return p.Kill()
	}
	return syscall.EWINDOWS
}

// testSIGUSR1 is a signal number Windows never delivers, so a test waiting for it waits in vain.
const testSIGUSR1 = syscall.Signal(0x1e)

func testNewSessionAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP}
}

func testMkfifo(string, uint32) error {
	return errors.New("Windows has no named pipes in the file system")
}

func testDup(int) (int, error) {
	return 0, errors.New("Windows passes no file descriptors to a process")
}

// testShellScriptLauncher is what runs the shell script at path on Windows, which runs no script by its
// #! line: path.cmd beside it, handing the script and its arguments to Git for Windows' bash. Looked up by
// name, path.cmd is what PATHEXT finds. A test fails here when Git for Windows is not installed.
func testShellScriptLauncher(t *testing.T, path string) string {
	t.Helper()
	git := gitForWindowsDir(userHome())
	if git == "" {
		t.Fatal("Git for Windows is not installed: its bash runs this test's shell-script fakes")
	}
	launcher := path + ".cmd"
	script := "@\"" + filepath.Join(git, "bin", "bash.exe") + "\" \"%~dpn0\" %*\r\n"
	if err := os.WriteFile(launcher, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return launcher
}

// testOrbitExe is an absolute path for the Orbit CLI in tests that render it into instructions: a Windows one,
// since a Unix path is not absolute there and gets no instructions at all.
const testOrbitExe = `C:\Orbit\bin\orbit.exe`
