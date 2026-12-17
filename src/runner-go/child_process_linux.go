package main

import (
	"errors"

	"golang.org/x/sys/unix"
)

// hasChildProcess says whether this process has a child, running or ended and not yet reaped. Asked without reaping
// one (WNOWAIT): a job the image before handed on is reaped by its adoption, which reports how it ended. A variable so
// tests can say which.
var hasChildProcess = func() bool {
	var info unix.Siginfo
	err := unix.Waitid(unix.P_ALL, 0, &info, unix.WEXITED|unix.WNOHANG|unix.WNOWAIT, nil)
	for errors.Is(err, unix.EINTR) {
		err = unix.Waitid(unix.P_ALL, 0, &info, unix.WEXITED|unix.WNOHANG|unix.WNOWAIT, nil)
	}
	return !errors.Is(err, unix.ECHILD)
}
