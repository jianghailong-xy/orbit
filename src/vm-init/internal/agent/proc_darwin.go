package agent

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"
)

const (
	stateZombie   = 5   // SZOMB of <sys/proc.h>
	ptyNameLength = 128 // what TIOCPTYGNAME writes, <sys/ttycom.h>
)

func liveProcesses() []procInfo {
	all, _ := unix.SysctlKinfoProcSlice("kern.proc.all")
	procs := make([]procInfo, 0, len(all))
	for _, p := range all {
		if p.Proc.P_stat != stateZombie {
			procs = append(procs, procInfo{int(p.Proc.P_pid), int(p.Eproc.Ppid), int(p.Eproc.Pgid)})
		}
	}
	return procs
}

func openPty() (master, slave *os.File, err error) {
	fd, err := unix.Open("/dev/ptmx", unix.O_RDWR|unix.O_NOCTTY|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, nil, err
	}
	m := os.NewFile(uintptr(fd), "/dev/ptmx")
	var name [ptyNameLength]byte
	for _, req := range []uint{unix.TIOCPTYGRANT, unix.TIOCPTYUNLK, unix.TIOCPTYGNAME} {
		if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, uintptr(fd), uintptr(req), uintptr(unsafe.Pointer(&name))); errno != 0 {
			m.Close()
			return nil, nil, fmt.Errorf("opening a terminal: %w", errno)
		}
	}
	path, _, _ := bytes.Cut(name[:], []byte{0})
	sl, err := os.OpenFile(string(path), os.O_RDWR|unix.O_NOCTTY|unix.O_CLOEXEC, 0)
	if err != nil {
		m.Close()
		return nil, nil, err
	}
	return m, sl, nil
}

// SetClockArg is the hidden verb that sets the clock as root. The agent runs as the guest's autologin user, so it runs
// itself again through sudo, which the image must allow without a password.
const SetClockArg = "__set-clock"

func setSystemTime(t time.Time) error {
	err := SetClock(t)
	if err != unix.EPERM {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/usr/bin/sudo", "-n", self, SetClockArg, t.UTC().Format(time.RFC3339Nano)).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func SetClock(t time.Time) error {
	tv := unix.NsecToTimeval(t.UnixNano())
	return unix.Settimeofday(&tv)
}
