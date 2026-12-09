//go:build !linux

package main

import "syscall"

// directSocketOptions sets nothing: the direct path is a Cloud runner's, and Cloud runners run
// Linux. The keepalive probes still apply.
func directSocketOptions(_, _ string, _ syscall.RawConn) error { return nil }
