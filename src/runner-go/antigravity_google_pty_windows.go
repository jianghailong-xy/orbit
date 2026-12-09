//go:build windows

package main

import (
	"io"
	"os"
	"os/exec"
)

// startAntigravityGooglePTY starts agy in a pseudoconsole this runner hosts (pty_host_windows.go), as wide as
// the Unix one so the authorization link never wraps. The host is cmd's process: cancelling the sign-in ends
// it, and agy with it. The channel returned is closed once the copy to out stops, which is when the host has
// handed over the last of what agy drew and exited.
func startAntigravityGooglePTY(cmd *exec.Cmd, out io.Writer) (io.WriteCloser, <-chan struct{}, error) {
	underPTYHost(cmd, loginTerminalColumns, loginTerminalRows)
	screen, hostScreen, err := os.Pipe()
	if err != nil {
		return nil, nil, err
	}
	cmd.Stdout = hostScreen
	keys, err := cmd.StdinPipe()
	if err == nil {
		err = cmd.Start()
	}
	_ = hostScreen.Close()
	if err != nil {
		_ = screen.Close()
		if keys != nil {
			_ = keys.Close()
		}
		return nil, nil, err
	}
	copied := make(chan struct{})
	go func() {
		_, _ = io.Copy(out, screen)
		_ = screen.Close()
		close(copied)
	}()
	return keys, copied, nil
}
