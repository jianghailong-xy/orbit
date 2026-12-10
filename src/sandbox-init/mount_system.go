package main

import (
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"

	"golang.org/x/sys/unix"
)

type systemMountCtl struct{}

func (systemMountCtl) attach(id string) (net.Conn, error) {
	return dialMountDaemon(volRoot, id)
}

func (systemMountCtl) direct(id string) (int, error) {
	return askDirect(volRoot, id)
}

func (systemMountCtl) lost(id string) ([]unappliedEntry, bool) {
	dir, err := recordsDir(volRoot, false)
	if err != nil {
		return nil, false
	}
	defer dir.Close()
	return readLostRecord(dir, id)
}

func dialMountDaemon(vol, id string) (net.Conn, error) {
	return dialRecordedDaemon(vol, "@orbit-mount/"+id, id)
}

// dialRecordedDaemon connects to one of the daemon's abstract sockets, and keeps the connection only
// when the process at the other end is the daemon the mount's record names.
func dialRecordedDaemon(vol, name, id string) (net.Conn, error) {
	c, err := net.DialUnix("unix", nil, &net.UnixAddr{Net: "unix", Name: name})
	if errors.Is(err, unix.ECONNREFUSED) || errors.Is(err, unix.ENOENT) {
		return nil, errMountGone
	}
	if err != nil {
		return nil, err
	}
	// Kind 3 belongs to ctl. Only the recorded daemon can provide the END that ctl translates
	// on this public socket, even if another process has claimed the abstract name.
	dir, err := recordsDir(vol, false)
	if err != nil {
		c.Close()
		if os.IsNotExist(err) {
			return nil, errMountGone
		}
		return nil, err
	}
	defer dir.Close()
	f, err := recordFile(dir, id, unix.O_RDONLY)
	if err != nil {
		c.Close()
		return nil, errMountGone
	}
	defer f.Close()
	r, err := readRecord(f)
	if err != nil {
		c.Close()
		return nil, err
	}
	raw, err := c.SyscallConn()
	if err != nil {
		c.Close()
		return nil, err
	}
	var cred *unix.Ucred
	var socketErr error
	err = raw.Control(func(fd uintptr) { cred, socketErr = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED) })
	if err != nil || socketErr != nil || cred == nil || int(cred.Pid) != r.PID || !daemonAlive(r.PID, id) {
		c.Close()
		return nil, errMountGone
	}
	return c, nil
}

func openFuseDevice(path string) (*os.File, error) {
	fd, err := unix.Open(path, unix.O_RDWR|unix.O_NONBLOCK|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	var st unix.Stat_t
	if err = unix.Fstat(fd, &st); err != nil || !isFuseDevice(st) {
		unix.Close(fd)
		return nil, fmt.Errorf("%s is not the FUSE character device (10:229)", path)
	}
	return os.NewFile(uintptr(fd), "FUSE"), nil
}

func isFuseDevice(st unix.Stat_t) bool {
	return st.Mode&unix.S_IFMT == unix.S_IFCHR && unix.Major(st.Rdev) == 10 && unix.Minor(st.Rdev) == 229
}

func enterMountRoot() error {
	if err := unix.Chroot(filepath.Join(volRoot, "rootfs")); err != nil {
		return err
	}
	return unix.Chdir("/")
}

func detachWorktree() error {
	m, err := procMounts()
	if err != nil {
		return err
	}
	if !fuseHere(m, worktreeTarget) {
		return nil
	}
	return detachFuse(m, worktreeTarget, unix.Unmount)
}

func (systemMountCtl) start(id string, o *openBody, wire []byte) (_ *ctlMountStream, err error) {
	dir, err := openRecords(volRoot)
	if err != nil {
		return nil, err
	}
	// ctl processes run independently of PID 1. Keep the single target reserved until its
	// complete set of local binds is in place (or all of this attempt has been unwound).
	defer func() {
		if err != nil {
			dir.Close()
		}
	}()
	if err = unix.Flock(int(dir.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return nil, fmt.Errorf("another mount operation is in progress: %w", err)
	}
	old, err := records(dir)
	if err != nil {
		return nil, err
	}
	for _, r := range old {
		if daemonAlive(r.PID, r.ID) {
			return nil, fmt.Errorf("this sandbox already has a mount")
		}
	}
	limit, err := podMemoryLimit()
	if err != nil {
		return nil, err
	}
	pair, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_STREAM|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	parent := os.NewFile(uintptr(pair[0]), "ctl stream")
	child := os.NewFile(uintptr(pair[1]), "daemon stream")
	defer child.Close()
	conn, err := net.FileConn(parent)
	parent.Close()
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			conn.Close()
		}
	}()
	ready, notify, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer notify.Close()
	defer func() {
		if err != nil {
			ready.Close()
		}
	}()
	// Old records describe daemons already gone. The old kernel mount is detached after chroot.
	for _, r := range old {
		if err = unix.Unlinkat(int(dir.Fd()), r.ID+".json", 0); err != nil {
			return nil, err
		}
		removeLostRecords(dir, r.ID)
	}
	record, err := recordFile(dir, id, unix.O_RDWR|unix.O_EXCL|unix.O_CREAT)
	if err != nil {
		return nil, err
	}
	defer record.Close()
	defer func() {
		if err != nil {
			_ = unix.Unlinkat(int(dir.Fd()), id+".json", 0)
			removeLostRecords(dir, id)
		}
	}()
	lost, err := lostRecordFile(dir, id, unix.O_RDWR|unix.O_CREAT|unix.O_TRUNC)
	if err != nil {
		return nil, err
	}
	defer lost.Close()
	ledger, err := ledgerFile(dir, id, unix.O_RDWR|unix.O_CREAT|unix.O_TRUNC)
	if err != nil {
		return nil, err
	}
	defer ledger.Close()
	cmd := exec.Command("/.orbit/init", "__mount-launch", id)
	cmd.Env = []string{"ORBIT_MOUNT_MEMORY_LIMIT=" + strconv.FormatInt(limit, 10)}
	cmd.ExtraFiles = []*os.File{child, record, notify, lost, ledger}
	cmd.SysProcAttr = &unix.SysProcAttr{Setsid: true}
	kill, err := startMountDaemon(cmd, ready, notify, 30*time.Second)
	if err != nil {
		return nil, err
	}
	mounted := false
	defer func() {
		if err != nil {
			kill()
			if mounted {
				_ = detachWorktree()
			}
		}
	}()
	r := mountRecord{mountStatus: mountStatus{ID: id, Mode: mountMode(o.Mode), Since: time.Now().UTC()}, PID: cmd.Process.Pid}
	if err = r.write(record); err != nil {
		return nil, err
	}
	fuse, err := openFuseDevice("/dev/fuse")
	if err != nil {
		return nil, err
	}
	defer fuse.Close()
	if err = enterMountRoot(); err != nil {
		return nil, err
	}
	// A missing record is not permission to replace a working FUSE connection.
	mounts, err := procMounts()
	if err != nil {
		return nil, err
	}
	if fuseHere(mounts, worktreeTarget) {
		var st unix.Stat_t
		if e := unix.Lstat(worktreeTarget, &st); len(old) == 0 && e != unix.ENOTCONN {
			return nil, fmt.Errorf("the worktree target already has a connected FUSE mount")
		}
		if err = detachWorktree(); err != nil {
			return nil, err
		}
	}
	target, err := emptyMountTarget(worktreeTarget)
	if err != nil {
		return nil, err
	}
	defer target.Close()
	flags := uintptr(unix.MS_NOSUID | unix.MS_NODEV)
	if o.Mode == 2 {
		flags |= unix.MS_RDONLY
	}
	options := fmt.Sprintf("fd=%d,rootmode=40000,user_id=0,group_id=0,allow_other,default_permissions,max_read=1048576", fuse.Fd())
	if err = checkedMount(worktreeTarget, true, func() error { return unix.Mount("orbit-worktree", fdPath(target), "fuse", flags, options) }, procMounts, unix.Unmount); err != nil {
		return nil, err
	}
	mounted = true
	if _, _, err = conn.(*net.UnixConn).WriteMsgUnix([]byte{1}, unix.UnixRights(int(fuse.Fd())), nil); err != nil {
		return nil, err
	}
	if err = writeMountWire(conn, wire); err != nil {
		return nil, err
	}
	loaded := make(chan struct{})
	go func() {
		defer ready.Close()
		var b [1]byte
		if _, e := io.ReadFull(ready, b[:]); e == nil {
			close(loaded)
		}
	}()
	bound := make(chan error, 1)
	bindsDone := make(chan struct{})
	go func() { defer close(bindsDone); bound <- localDirs(o, bindLocal) }()
	finish := func(ok bool) {
		if !ok {
			kill()
			<-bindsDone
			_ = detachWorktree()
			_ = unix.Unlinkat(int(dir.Fd()), id+".json", 0)
		}
		dir.Close()
	}
	return &ctlMountStream{Conn: conn, loaded: loaded, bound: bound, finish: finish}, nil
}

// startMountDaemon starts cmd, which is given notify, closes this process's notify, and waits up to wait for
// the daemon's first byte on ready. On an error after the start, the daemon has been killed and reaped.
func startMountDaemon(cmd *exec.Cmd, ready, notify *os.File, wait time.Duration) (kill func(), err error) {
	if err = cmd.Start(); err != nil {
		return nil, err
	}
	// The daemon now holds the pipe's only write end, so its exit ends the read below at once.
	_ = notify.Close()
	exited := make(chan struct{})
	go func() { _ = cmd.Wait(); close(exited) }()
	kill = func() { _ = cmd.Process.Kill(); <-exited }
	// Every Go runtime reads /proc/self/mountinfo as it starts, and under gVisor that read waits on any FUSE
	// request outstanding on the worktree root. Mount only once the daemon runs: a local bind's lookup of the
	// root would otherwise wait on a daemon that cannot start, and every new process in the sandbox with it.
	_ = ready.SetReadDeadline(time.Now().Add(wait))
	var running [1]byte
	if _, err = io.ReadFull(ready, running[:]); err != nil {
		kill()
		return nil, fmt.Errorf("the worktree daemon did not start: %w", err)
	}
	_ = ready.SetReadDeadline(time.Time{})
	return kill, nil
}

func (systemMountCtl) unmount(id string) ([]unappliedEntry, bool, error) {
	dir, err := openRecords(volRoot)
	if err != nil {
		return nil, false, err
	}
	defer dir.Close()
	if err = unix.Flock(int(dir.Fd()), unix.LOCK_EX); err != nil {
		return nil, false, err
	}
	rs, err := records(dir)
	if err != nil {
		return nil, false, err
	}
	for _, r := range rs {
		if id != "" && id != r.ID {
			continue
		}
		if daemonAlive(r.PID, r.ID) {
			if err = signalMountDaemon(r); err != nil {
				return nil, false, err
			}
		}
		// Read once the daemon is gone; the list stays for a retry until the unmount has worked.
		unapplied, known := readLostRecord(dir, r.ID)
		if err = enterMountRoot(); err != nil {
			return nil, false, err
		}
		if err = detachWorktree(); err != nil {
			return nil, false, err
		}
		if err = unix.Unlinkat(int(dir.Fd()), r.ID+".json", 0); err != nil {
			return nil, false, err
		}
		removeLostRecords(dir, r.ID)
		return unapplied, known, nil
	}
	if id != "" {
		// The mount is already gone; the list its daemon left may still be here.
		unapplied, known := readLostRecord(dir, id)
		removeLostRecords(dir, id)
		return unapplied, known, nil
	}
	return nil, false, nil // idempotent; a late unmount of an old id never touches the new mount
}

func signalMountDaemon(r mountRecord) error {
	// A pidfd, when supported, also closes the pid-reuse window between checking and signalling.
	fd, err := unix.PidfdOpen(r.PID, 0)
	if err == nil {
		defer unix.Close(fd)
	} else if err != unix.ENOSYS && err != unix.EINVAL && err != unix.ESRCH {
		return err
	}
	signal := func(sig unix.Signal) error {
		if !daemonAlive(r.PID, r.ID) {
			return nil
		}
		var err error
		if fd >= 0 {
			err = unix.PidfdSendSignal(fd, sig, nil, 0)
		} else {
			err = unix.Kill(r.PID, sig)
		}
		if err == unix.ESRCH {
			return nil
		}
		return err
	}
	if err = signal(unix.SIGTERM); err != nil {
		return err
	}
	deadline := time.Now().Add(7 * time.Second)
	for daemonAlive(r.PID, r.ID) {
		if !time.Now().Before(deadline) {
			return signal(unix.SIGKILL)
		}
		time.Sleep(50 * time.Millisecond)
	}
	return nil
}
