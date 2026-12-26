package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

// A promotion streams only the source rootfs. Supervisor data and live mounts
// (proc, devices, worktrees) do not become part of the hosted service.
func serviceCopyMain(mode string) int {
	const target = "/target/rootfs"
	const staging = target + ".unpacking"
	var err error
	switch mode {
	case "service-export":
		root := filepath.Join(volRoot, "rootfs")
		var mounts []mountEntry
		mounts, err = readMounts("/proc/self/mountinfo")
		if err == nil {
			excluded := map[string]bool{}
			for _, mount := range mounts {
				if relative, ok := strings.CutPrefix(mount.point, root+"/"); ok {
					excluded["/"+relative] = true
				}
			}
			if err = enterCopyRoot(root); err == nil {
				err = tarOutTree(os.Stdout, "/", excluded)
			}
		}
	case "service-import":
		err = importServiceTree(target, staging)
	case "service-extract":
		if err = enterCopyRoot(staging); err == nil {
			err = tarInTree(os.Stdin, "/", true)
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: service filesystem copy failed:", err)
		return 1
	}
	return 0
}

func enterCopyRoot(root string) error {
	if err := unix.Chroot(root); err != nil {
		return err
	}
	return os.Chdir("/")
}

func importServiceTree(target, staging string) error {
	if err := os.RemoveAll(target); err != nil {
		return err
	}
	if err := os.RemoveAll(staging); err != nil {
		return err
	}
	if err := os.Mkdir(staging, 0o700); err != nil {
		return err
	}
	binary, err := os.Executable()
	if err != nil {
		return err
	}
	extract := exec.Command(binary, "service-extract")
	extract.Stdin = os.Stdin
	extract.Stderr = os.Stderr
	if err := extract.Run(); err != nil {
		return err
	}
	return os.Rename(staging, target)
}
