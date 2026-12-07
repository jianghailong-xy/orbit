//go:build windows

package main

import (
	"errors"
	"fmt"
	"io"
	"os/exec"
	"time"
)

// The Windows counterparts of codex_probe_process_unix_test.go's probe cleanup. Windows has no process
// group to kill, so the probe alone is stopped: a descendant it left behind is not.

func configureCodexProbeProcess(*exec.Cmd) {}

func stopCodexProbeProcess(cmd *exec.Cmd, stdin io.Closer) error {
	var closeErr error
	if stdin != nil {
		closeErr = stdin.Close()
	}
	waited := make(chan error, 1)
	go func() { waited <- cmd.Wait() }()
	return errors.Join(closeErr, stopCodexProbeProcessWithWait(cmd, nil, waited))
}

func stopCodexProbeProcessWithWait(cmd *exec.Cmd, stdin io.Closer, waited <-chan error) error {
	var closeErr error
	if stdin != nil {
		closeErr = stdin.Close()
	}
	select {
	case err := <-waited:
		return errors.Join(closeErr, err)
	case <-time.After(500 * time.Millisecond):
	}
	_ = cmd.Process.Kill()
	select {
	case <-waited:
		return closeErr
	case <-time.After(5 * time.Second):
		return errors.Join(closeErr, fmt.Errorf("probe pid %d did not exit", cmd.Process.Pid))
	}
}
