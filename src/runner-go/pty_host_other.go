//go:build !windows

package main

import "os/exec"

// ptyHostCommand is the subcommand a sign-in's terminal is hosted by on Windows (pty_host_windows.go). Here the
// operating system lends the terminal (ptyCommand, startAntigravityGooglePTY).
const ptyHostCommand = "pty-host"

func runPTYHost([]string) int { return 2 }

// underPTYHost is called on Windows only (loginRelay.start); see pty_host_windows.go.
func underPTYHost(*exec.Cmd, int, int) {}
