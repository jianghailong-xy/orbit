//go:build linux || darwin

package main

import (
	"bytes"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"
)

// runInTestTerminal runs one path's subtest again, in a process whose controlling terminal is a
// pseudo-terminal this test holds, and fails when anything was written to that terminal or when the
// process does not answer.
func runInTestTerminal(t *testing.T, name string) {
	t.Helper()
	master, terminal := openTestTerminal(t)
	cmd := exec.Command(os.Args[0], "-test.run=^TestRunnerNetworkGitLeavesSavedCredential$/^"+name+"$", "-test.count=1", "-test.v")
	cmd.Env = append(os.Environ(), networkGitTerminalEnv+"=1")
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	cmd.ExtraFiles = []*os.File{terminal} // fd 3 in the process
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true, Ctty: 3}
	cmd.WaitDelay = 5 * time.Second
	if err := cmd.Start(); err != nil {
		t.Fatalf("start the path's process: %v", err)
	}
	_ = terminal.Close()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	// Read as it is written, not only once the process is gone: a terminal's last close may flush what
	// nobody read yet (macOS), or wait for it to be read.
	var written strings.Builder
	poll := time.NewTicker(50 * time.Millisecond)
	defer poll.Stop()
	deadline := time.After(networkGitTerminalWait)
	var err error
wait:
	for {
		select {
		case err = <-done:
			break wait
		case <-poll.C:
			written.WriteString(readTestTerminal(master))
		case <-deadline:
			written.WriteString(readTestTerminal(master))
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			<-done
			t.Fatalf("the path was still running after %s, waiting for an answer; written to its terminal: %q\n%s",
				networkGitTerminalWait, written.String(), out.String())
		}
	}
	written.WriteString(readTestTerminal(master))
	if written.Len() > 0 {
		t.Errorf("written to the terminal: %q", written.String())
	}
	if err != nil || !strings.Contains(out.String(), "--- PASS: TestRunnerNetworkGitLeavesSavedCredential/"+name+" ") {
		t.Fatalf("the path, run with a terminal this test holds: %v\n%s", err, out.String())
	}
}

// readTestTerminal is what was written to the terminal whose master end is master and not read yet. The
// master is non-blocking, so a terminal nothing was written to answers at once.
func readTestTerminal(master int) string {
	var written []byte
	buf := make([]byte, 4096)
	for {
		n, err := syscall.Read(master, buf)
		if n > 0 {
			written = append(written, buf[:n]...)
		}
		if err != nil || n <= 0 {
			return string(written)
		}
	}
}
