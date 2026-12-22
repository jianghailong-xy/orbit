//go:build linux

package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

const (
	volumeDevice = "/dev/vda"
	volumeQueue  = "/sys/block/vda/queue/"
	home         = "/home/orbit"
	volumeTmp    = home + "/.orbit-tmp" // mounted at /tmp, as the runner Pod's subPath is
)

// openVolume formats (only as mayFormat allows), tunes, mounts, grows and prepares the runner's volume.
func openVolume(mayFormat bool) error {
	if err := waitFor(volumeDevice); err != nil {
		return failure("volume-missing", "%v", err)
	}
	tuneVolume()
	if err := formatVolume(volumeDevice, mayFormat); err != nil {
		return err
	}
	// runner-data-xfs's mount options.
	if err := syscall.Mount(volumeDevice, home, "xfs", syscall.MS_NOATIME, "discard"); err != nil {
		return failure("volume-mount", "%v", err)
	}
	// A volume grown since the last boot gets its new space here; on any other this does nothing.
	if err := runTool("volume-grow", "/usr/sbin/xfs_growfs", home); err != nil {
		return err
	}
	if err := os.Mkdir(volumeTmp, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return failure("volume-prepare", "%v", err)
	}
	// It checks what is there before it changes it, .orbit-tmp included, and nothing of the runner's runs yet.
	if err := runTool("volume-prepare", "/usr/local/bin/orbit", "container", "init-volume"); err != nil {
		return err
	}
	if err := syscall.Mount(volumeTmp, "/tmp", "", syscall.MS_BIND, ""); err != nil {
		return failure("volume-prepare", "/tmp: %v", err)
	}
	var st syscall.Statfs_t
	if err := syscall.Statfs(home, &st); err != nil {
		return failure("volume-mount", "%v", err)
	}
	logf("volume mounted at %s: %d MiB", home, st.Blocks*uint64(st.Bsize)>>20)
	return nil
}

// formatVolume is the contract's format table (§5). XFS is left as it is, flag or no flag.
func formatVolume(device string, mayFormat bool) error {
	state, err := probeVolume(device)
	if err != nil {
		return failure("volume-read", "%v", err)
	}
	switch {
	case state == volumeXFS:
		return nil
	case state == volumeEmpty && !mayFormat:
		return &verdict{exitVolume, "volume-empty", "the volume has no file system and orbit.format is not 1"}
	case state == volumeForeign && mayFormat:
		return &verdict{exitVolume, "volume-foreign", "the volume is not empty and not XFS; it is not formatted"}
	case state == volumeForeign:
		return nil // the mount fails, as any bad mount does
	}
	logf("formatting the empty volume")
	// No -f: mkfs.xfs then makes its own check for a file system or partition table first. nrext64=0 because a 6.1
	// host, where runc would mount this volume again, still calls large extent counts experimental (risk 11).
	return runTool("volume-format", "/usr/sbin/mkfs.xfs", "-q", "-m", "reflink=1", "-i", "nrext64=0", device)
}

type volumeState int

const (
	volumeEmpty volumeState = iota
	volumeXFS
	volumeForeign
)

// probeVolume calls a volume empty only when its first and last 4 MiB are all zero, as a new RBD image's are: every
// file system, partition table and RAID or LVM label writes there. Anything it does not know counts as data.
func probeVolume(device string) (volumeState, error) {
	f, err := os.Open(device)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	size, err := f.Seek(0, io.SeekEnd)
	if err != nil {
		return 0, err
	}
	const span = 4 << 20
	if size < 2*span {
		return 0, fmt.Errorf("%s has only %d bytes", device, size)
	}
	head, tail := make([]byte, span), make([]byte, span)
	if _, err := f.ReadAt(head, 0); err != nil {
		return 0, err
	}
	if _, err := f.ReadAt(tail, size-span); err != nil {
		return 0, err
	}
	zero := make([]byte, span)
	switch {
	case bytes.HasPrefix(head, []byte("XFSB")):
		return volumeXFS, nil
	case bytes.Equal(head, zero) && bytes.Equal(tail, zero):
		return volumeEmpty, nil
	}
	return volumeForeign, nil
}

// tuneVolume gives the guest's disk the settings runc's gets from its host (finding 16). Without them a build's own
// reads and log writes queue behind its background writes. A slow disk is no reason to keep a runner from booting.
func tuneVolume() {
	for _, s := range [][2]string{{"scheduler", "mq-deadline"}, {"rotational", "0"}, {"read_ahead_kb", "4096"},
		{"max_sectors_kb", "4096"}, {"wbt_lat_usec", "2000"}} {
		if err := os.WriteFile(volumeQueue+s[0], []byte(s[1]), 0); err != nil {
			logf("WARNING disk-tuning: %s=%s: %v", s[0], s[1], err)
		}
	}
}

// unmountVolume ends every write to the volume. It is a no-op before the volume is mounted.
func unmountVolume() error {
	syscall.Sync()
	for _, target := range []string{"/tmp", home} {
		err := syscall.Unmount(target, 0)
		for i := 0; err == syscall.EBUSY && i < 50; i++ {
			time.Sleep(100 * time.Millisecond)
			err = syscall.Unmount(target, 0)
		}
		if err != nil && err != syscall.EINVAL { // EINVAL: not a mount point
			return fmt.Errorf("%s: %w", target, err)
		}
	}
	return nil
}

func runTool(name, path string, args ...string) error {
	out, err := exec.Command(path, args...).CombinedOutput()
	if err != nil {
		return failure(name, "%v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
