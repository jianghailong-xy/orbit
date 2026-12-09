package main

import (
	"syscall"

	"golang.org/x/sys/unix"
)

// directSocketOptions gives up a direct connection whose data stays unacknowledged for 5 s
// (TCP_USER_TIMEOUT): with the keepalive probes, a path that drops everything is lost within
// about 5 s (plan §6.13.5).
func directSocketOptions(_, _ string, c syscall.RawConn) error {
	var err error
	if e := c.Control(func(fd uintptr) {
		err = unix.SetsockoptInt(int(fd), unix.IPPROTO_TCP, unix.TCP_USER_TIMEOUT, 5000)
	}); e != nil {
		return e
	}
	return err
}
