package main

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

// Every command starts as this binary re-executed with execHelperArg, which gives up what the command must not
// have and then execs it (§4.3 step 3, S16):
//   - CAP_SYS_ADMIN out of the bounding and inheritable sets, and the ambient set cleared, so that neither this
//     exec nor any later one can give it back;
//   - no_new_privs, so that no set-user-ID binary or file capability adds anything;
//   - a seccomp filter that refuses new namespaces and every form of mount (seccomp.go), which a new user namespace
//     would otherwise allow whatever the bounding set says;
//   - chroot into the sandbox's root and chdir to the command's working directory.
//
// These are thread attributes; main is locked to its thread (main.go), and the execve comes from the same thread.

const (
	execHelperArg = "__exec"
	tarInArg      = "__tar-in"
	tarOutArg     = "__tar-out"
)

func execHelperMain(args []string) int {
	// ROOT CWD [UID:GID] -- ARGV: a hosted service's component names its user, a sandbox's command runs as root.
	user := "0:0"
	if len(args) > 4 && args[3] == "--" {
		user, args = args[2], append(args[:2:2], args[3:]...)
	}
	if len(args) < 4 || args[2] != "--" {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: internal: bad command helper arguments")
		return 126
	}
	root, cwd, argv := args[0], args[1], args[3:]
	err := enterSandbox(root, cwd)
	if err == nil {
		err = becomeUser(user)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+err.Error())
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

// tarHelperMain is ctl tar-in and tar-out inside the sandbox: the same privileges given up and the same root as a
// command, with the archive on stdin or stdout.
func tarHelperMain(mode string, args []string) int {
	if len(args) != 2 || !filepath.IsAbs(args[1]) {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: the path must be absolute")
		return 2
	}
	if err := enterSandbox(args[0], "/"); err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+err.Error())
		return 126
	}
	var err error
	if mode == tarInArg {
		err = tarIn(bufio.NewReaderSize(os.Stdin, 1<<16), args[1])
	} else {
		w := bufio.NewWriterSize(os.Stdout, 1<<16)
		if err = tarOut(w, args[1]); err == nil {
			err = w.Flush()
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+err.Error())
		return 1
	}
	return 0
}

// enterSandbox gives up what a command must not have, then enters the sandbox's root and the working directory.
func enterSandbox(root, cwd string) error {
	if err := dropPrivileges(); err != nil {
		return err
	}
	if err := installCommandFilter(); err != nil {
		return err
	}
	if err := unix.Chroot(root); err != nil {
		return fmt.Errorf("chroot: %w", err)
	}
	if err := unix.Chdir(cwd); err != nil {
		return fmt.Errorf("working directory %s: %w", cwd, err)
	}
	return nil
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

const defaultPath = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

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
		out = append(out, "PATH="+defaultPath)
	}
	return append(out, "HOME=/root")
}
