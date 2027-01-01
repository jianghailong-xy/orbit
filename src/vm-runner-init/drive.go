//go:build linux

package main

import (
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
)

// The Drive runs in the guest (the contract §8; §8.1 of the evaluation, option A): this init formats the scratch disk,
// then runs the Drive's privileged parent as root, which mounts /run/orbit-drive/drive for the runner with allow_other
// and replaces its daemon when it dies or freezes. A parent that dies is started again here.
const (
	scratchDevice = "/dev/vdc"
	scratchMount  = "/var/lib/orbit-drive"
	driveCgroup   = cgroupRoot + "drive/"
	driveCommand  = "/usr/local/bin/orbit-drive-mount"
	driveMount    = "/run/orbit-drive/drive"
	// The parent gives its daemon 20 s to commit what is open; this is the parent's own time beyond that.
	driveStopBudget = 25 * time.Second
	driveRestart    = 2 * time.Second
	driveMountWait  = 20 * time.Second
)

// drive is the running Drive, or nil where the config disk has no Drive credential.
type drive struct {
	args    []string
	cgroup  *os.File
	mu      sync.Mutex
	current *exec.Cmd
	ended   chan struct{} // closed when current ends
	stopped bool
	done    chan struct{} // closed when the supervisor has returned
}

// driveArgs are the parent's arguments: what the runner is told of its server and instance, never a credential.
func driveArgs(c *config) []string {
	server := ""
	for _, line := range c.env {
		if value, ok := strings.CutPrefix(line, "ORBIT_RUNNER_SERVER_URL="); ok {
			server = value
		}
	}
	return []string{"guest", "--server=" + server, "--generation=" + c.generation, "--pod-uid=" + c.podUID}
}

// startDrive prepares the scratch disk and starts the Drive, and waits a while for it to answer: the runner starts
// either way, and a drive that comes later appears below the same parent directory.
func startDrive(c *config) (*drive, error) {
	if c.driveToken == "" {
		return nil, nil
	}
	if err := openScratch(); err != nil {
		return nil, err
	}
	if err := os.Mkdir(driveCgroup, 0o755); err != nil {
		return nil, failure("drive-start", "%v", err)
	}
	cgroup, err := os.Open(driveCgroup)
	if err != nil {
		return nil, failure("drive-start", "%v", err)
	}
	d := &drive{args: driveArgs(c), cgroup: cgroup, done: make(chan struct{})}
	go d.supervise()
	deadline := time.Now().Add(driveMountWait)
	for !driveMounted() {
		if time.Now().After(deadline) {
			logf("WARNING drive: not mounted within %v; the runner starts without it for now", driveMountWait)
			return d, nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	logf("drive mounted at %s", driveMount)
	return d, nil
}

// openScratch formats the scratch disk afresh, as at every boot: what it held belongs to an earlier boot.
func openScratch() error {
	if err := waitFor(scratchDevice); err != nil {
		return failure("drive-scratch", "missing: %v", err)
	}
	if err := runTool("drive-scratch", "/usr/sbin/mkfs.xfs", "-q", "-f", scratchDevice); err != nil {
		return err
	}
	if err := syscall.Mount(scratchDevice, scratchMount, "xfs", syscall.MS_NOATIME|syscall.MS_NOSUID|syscall.MS_NODEV|syscall.MS_NOEXEC, ""); err != nil {
		return failure("drive-scratch", "mount: %v", err)
	}
	return nil
}

func (d *drive) supervise() {
	defer close(d.done)
	for {
		d.mu.Lock()
		if d.stopped {
			d.mu.Unlock()
			return
		}
		cmd := exec.Command(driveCommand, d.args...)
		cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin"}
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stdout
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, UseCgroupFD: true, CgroupFD: int(d.cgroup.Fd())}
		err := cmd.Start()
		ended := make(chan struct{})
		if err == nil {
			d.current, d.ended = cmd, ended
		}
		d.mu.Unlock()
		if err == nil {
			err = cmd.Wait()
			close(ended)
		}
		d.mu.Lock()
		stopped := d.stopped
		d.mu.Unlock()
		if stopped {
			return
		}
		logf("WARNING drive: the parent ended (%v); starting it again", err)
		time.Sleep(driveRestart)
	}
}

// stop asks the parent to let its daemon commit and unmount, then ends whatever of the Drive is left.
func (d *drive) stop() {
	if d == nil {
		return
	}
	d.mu.Lock()
	d.stopped = true
	cmd, ended := d.current, d.ended
	d.mu.Unlock()
	if cmd != nil {
		cmd.Process.Signal(syscall.SIGTERM)
		select {
		case <-ended:
		case <-time.After(driveStopBudget):
			logf("WARNING drive: the parent did not stop within %v", driveStopBudget)
		}
	}
	os.WriteFile(driveCgroup+"cgroup.kill", []byte("1"), 0)
	select {
	case <-d.done:
	case <-time.After(5 * time.Second):
	}
	d.cgroup.Close()
	logf("drive stopped")
}

// driveMounted is whether the drive is mounted, as the runner's own check sees it (driveFSTypes in
// src/runner-go/local_file.go): the last mount at the point is fuse.orbit-drive.
func driveMounted() bool {
	data, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return false
	}
	return lastMountType(string(data), driveMount) == "fuse.orbit-drive"
}

func lastMountType(mountinfo, point string) string {
	found := ""
	for _, line := range strings.Split(mountinfo, "\n") {
		mount, filesystem, ok := strings.Cut(line, " - ")
		fields := strings.Fields(mount)
		if ok && len(fields) >= 5 && fields[4] == point {
			found, _, _ = strings.Cut(filesystem, " ")
		}
	}
	return found
}
