package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

// The mounts of §4.3 step 1, made under the sandbox's root before any command runs.
//
// The root is the sandbox's own volume, which its commands may have rewritten in an earlier run, and mount(2)
// follows symbolic links in its target. A link such as rootfs/run -> / would put the tmpfs over the container's own
// read-only root, where a command that left the chroot could write a binary the next pods/exec runs with
// CAP_SYS_ADMIN. So every target is checked component by component with lstat first: a link or a wrong type at the
// last component is replaced, anywhere above it the start fails. Nothing else runs in the sandbox yet.

type sandboxMount struct {
	target string // below the root
	file   bool   // a file bound over a file, not a directory
	source string
	fstype string
	flags  uintptr
	data   string
}

var startMounts = []sandboxMount{
	{target: "proc", source: "proc", fstype: "proc", flags: unix.MS_NOSUID | unix.MS_NODEV | unix.MS_NOEXEC},
	{target: "sys", source: "sysfs", fstype: "sysfs", flags: unix.MS_RDONLY | unix.MS_NOSUID | unix.MS_NODEV | unix.MS_NOEXEC},
	{target: "dev", source: "/dev", flags: unix.MS_BIND | unix.MS_REC},
	{target: "run", source: "tmpfs", fstype: "tmpfs", flags: unix.MS_NOSUID | unix.MS_NODEV, data: "mode=755"},
	{target: "etc/resolv.conf", file: true, source: "/etc/resolv.conf", flags: unix.MS_BIND},
	{target: "etc/hosts", file: true, source: "/etc/hosts", flags: unix.MS_BIND},
}

// setupMounts makes them under rootfs, with hosts as its /etc/hosts.
func setupMounts(rootfs, hosts string) error {
	var st unix.Stat_t
	if err := unix.Lstat(rootfs, &st); err != nil || st.Mode&unix.S_IFMT != unix.S_IFDIR {
		return fmt.Errorf("ROOTFS_MISSING: %s is not a directory; the sandbox was never unpacked", rootfs)
	}
	for _, m := range startMounts {
		if m.target == "etc/hosts" {
			m.source = hosts
		}
		dst, err := prepareMountTarget(rootfs, m.target, m.file)
		if err != nil {
			return err
		}
		if err := unix.Mount(m.source, dst, m.fstype, m.flags, m.data); err != nil {
			return fmt.Errorf("mounting %s on %s: %w", m.source, dst, err)
		}
	}
	// The recursive /dev bind brings the kubelet's termination-log with it, where a command could write the reason
	// the manager reads when the supervisor exits. Only the supervisor writes it.
	if err := unix.Unmount(filepath.Join(rootfs, "dev/termination-log"), unix.MNT_DETACH); err != nil &&
		err != unix.EINVAL && err != unix.ENOENT {
		return fmt.Errorf("hiding the termination log from commands: %w", err)
	}
	return nil
}

// prepareMountTarget makes rel below root a real directory (or, with file, a regular file) reached through real
// directories only, and returns its path.
func prepareMountTarget(root, rel string, file bool) (string, error) {
	parts := strings.Split(rel, "/")
	cur := root
	for i, name := range parts {
		cur = filepath.Join(cur, name)
		last := i == len(parts)-1
		var st unix.Stat_t
		err := unix.Lstat(cur, &st)
		switch {
		case err == nil && !last:
			if st.Mode&unix.S_IFMT != unix.S_IFDIR {
				return "", fmt.Errorf("cannot mount on %s: %s is not a directory", rel, cur)
			}
			continue
		case err != nil && !os.IsNotExist(err):
			return "", fmt.Errorf("cannot mount on %s: %w", rel, err)
		case err != nil && !last:
			if err := os.Mkdir(cur, 0o755); err != nil {
				return "", err
			}
			continue
		}
		// The last component.
		want := uint32(unix.S_IFDIR)
		if file {
			want = unix.S_IFREG
		}
		if err == nil && st.Mode&unix.S_IFMT == want {
			return cur, nil
		}
		if err == nil {
			if st.Mode&unix.S_IFMT == unix.S_IFDIR {
				return "", fmt.Errorf("cannot mount on %s: it is a directory", rel)
			}
			// A link, or a file where a directory belongs: replaced.
			if err := os.Remove(cur); err != nil {
				return "", err
			}
		}
		if file {
			if err := os.WriteFile(cur, nil, 0o644); err != nil {
				return "", err
			}
		} else if err := os.Mkdir(cur, 0o755); err != nil {
			return "", err
		}
	}
	return cur, nil
}
