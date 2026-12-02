//go:build !windows

package main

import "time"

// Elsewhere a runner is stopped with SIGTERM, which its service manager sends (stop_channel_windows.go has
// the Windows stop channel).
func listenForStopRequests(string, func()) func() { return func() {} }

func requestRunnerStop(string, func(), time.Duration) (running, stopped bool) { return false, false }
