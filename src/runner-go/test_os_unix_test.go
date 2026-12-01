//go:build linux || darwin

package main

import (
	"syscall"
	"testing"
)

// The Unix calls tests make of processes and files, named so a Windows build of the tests has a stand-in
// for each (test_os_windows_test.go). Here each is the call itself.

func testKill(pid int, sig syscall.Signal) error { return syscall.Kill(pid, sig) }

const testSIGUSR1 = syscall.SIGUSR1

// testNewSessionAttr starts a process in a session of its own.
func testNewSessionAttr() *syscall.SysProcAttr { return &syscall.SysProcAttr{Setsid: true} }

func testMkfifo(path string, mode uint32) error { return syscall.Mkfifo(path, mode) }

func testDup(fd int) (int, error) { return syscall.Dup(fd) }

// testShellScriptLauncher is what runs the shell script at path: the script itself, executable as it is.
func testShellScriptLauncher(_ *testing.T, path string) string { return path }

// testOrbitExe is an absolute path for the Orbit CLI in tests that render it into instructions.
const testOrbitExe = "/usr/local/bin/orbit"
