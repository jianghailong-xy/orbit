package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"

	"golang.org/x/sys/unix"
)

// Every command starts as this binary re-executed with execHelperArg, which gives up what the command must not
// have and then execs it (§4.3 step 3, S16):
//   - CAP_SYS_ADMIN out of the bounding and inheritable sets, and the ambient set cleared, so that neither this
//     exec nor any later one can give it back;
//   - no_new_privs, so that no set-user-ID binary or file capability adds anything;
//   - chroot into the sandbox's root and chdir to the command's working directory.
//
// These are thread attributes; main is locked to its thread (main.go), and the execve comes from the same thread.

const execHelperArg = "__exec"

func execHelperMain(args []string) int {
	if len(args) < 4 || args[2] != "--" {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: internal: bad command helper arguments")
		return 126
	}
	root, cwd, argv := args[0], args[1], args[3:]
	if err := dropPrivileges(); err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+err.Error())
		return 126
	}
	if err := unix.Chroot(root); err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: chroot: "+err.Error())
		return 126
	}
	if err := unix.Chdir(cwd); err != nil {
		fmt.Fprintf(os.Stderr, "orbit-sandbox-init: working directory %s: %v\n", cwd, err)
		return 126
	}
	// exec.LookPath reads PATH from this process's environment, which is the command's.
	path, err := exec.LookPath(argv[0])
	if err != nil {
		fmt.Fprintf(os.Stderr, "orbit-sandbox-init: %s: command not found\n", argv[0])
		return 127
	}
	err = unix.Exec(path, argv, os.Environ())
	fmt.Fprintf(os.Stderr, "orbit-sandbox-init: %s: %v\n", path, err)
	if errors.Is(err, unix.ENOENT) {
		return 127
	}
	return 126
}

func dropPrivileges() error {
	if err := unix.Prctl(unix.PR_CAPBSET_DROP, unix.CAP_SYS_ADMIN, 0, 0, 0); err != nil {
		return fmt.Errorf("dropping CAP_SYS_ADMIN from the bounding set: %w", err)
	}
	hdr := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	var data [2]unix.CapUserData
	if err := unix.Capget(&hdr, &data[0]); err != nil {
		return fmt.Errorf("capget: %w", err)
	}
	data[unix.CAP_SYS_ADMIN/32].Inheritable &^= 1 << (unix.CAP_SYS_ADMIN % 32)
	if err := unix.Capset(&hdr, &data[0]); err != nil {
		return fmt.Errorf("dropping CAP_SYS_ADMIN from the inheritable set: %w", err)
	}
	if err := unix.Prctl(unix.PR_CAP_AMBIENT, unix.PR_CAP_AMBIENT_CLEAR_ALL, 0, 0, 0); err != nil {
		return fmt.Errorf("clearing the ambient set: %w", err)
	}
	if err := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); err != nil {
		return fmt.Errorf("no_new_privs: %w", err)
	}
	return nil
}

// commandEnv is the environment a command starts with: the image's environment as the caller sent it, with
// HOME=/root, and a PATH if it has none.
func commandEnv(env []string) []string {
	out := make([]string, 0, len(env)+2)
	hasPath := false
	for _, kv := range env {
		if strings.HasPrefix(kv, "HOME=") {
			continue
		}
		if strings.HasPrefix(kv, "PATH=") {
			hasPath = true
		}
		out = append(out, kv)
	}
	if !hasPath {
		out = append(out, "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
	}
	return append(out, "HOME=/root")
}
