package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

// A promotion streams only the source rootfs. Supervisor data and live mounts
// (proc, devices, worktrees) do not become part of the hosted service.
func serviceCopyMain(mode string, args []string) int {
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
	case "import-release":
		v, rest, perr := parseServiceVolume("/target", args)
		if perr != nil || len(rest) > 0 || v.root == "" {
			fmt.Fprintln(os.Stderr, "usage: init import-release "+serviceVolumeUsage)
			return 2
		}
		code := releaseExit(v.populate(importServiceTree))
		if code == 0 {
			v.reportSkipped()
			// A copy already made reads nothing. Its sender still ends normally.
			_, _ = io.Copy(io.Discard, os.Stdin)
		}
		return code
	case "service-extract":
		if len(args) != 1 {
			return 2
		}
		if err = enterCopyRoot(args[0]); err == nil {
			err = tarInTree(os.Stdin, "/", true)
		}
		if errors.Is(err, unix.ENOSPC) || errors.Is(err, unix.EDQUOT) {
			return 3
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

func importServiceTree(target string) error {
	staging := target + ".unpacking"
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
	extract := exec.Command(binary, "service-extract", staging)
	extract.Stdin = os.Stdin
	extract.Stderr = os.Stderr
	if err := extract.Run(); err != nil {
		if extract.ProcessState != nil && extract.ProcessState.ExitCode() == 3 {
			return errImageTooLarge
		}
		return err
	}
	return os.Rename(staging, target)
}
