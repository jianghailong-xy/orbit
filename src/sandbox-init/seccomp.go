package main

import (
	"fmt"
	"runtime"
	"unsafe"

	"golang.org/x/sys/unix"
)

// The seccomp filter every process the supervisor starts into the sandbox carries: a command, and the tar-in and
// tar-out helpers (enterSandbox). Dropping CAP_SYS_ADMIN from the bounding set does not keep a command from
// mounting: a new user namespace gives back every capability inside it, and only the chroot (from which mount(2)
// and pivot_root(2) refuse to work) stood in the way. The filter refuses the doors themselves, with EPERM:
//
//   - unshare and setns, whatever their flags;
//   - clone with any CLONE_NEW* flag (fork and vfork take none); clone3 answers ENOSYS instead, because its flags
//     sit in a struct a filter cannot read, and libc then falls back to clone, which the filter can read;
//   - mount, umount2, pivot_root, and the new mount API: open_tree, open_tree_attr, move_mount, fsopen, fsconfig,
//     fsmount, fspick and mount_setattr.
//
// Opening /dev/fuse is left alone: a filter cannot see the path, and a FUSE fd attaches to nothing until it is
// mounted, which the filter refuses, while fusermount is set-user-ID and no_new_privs keeps it unprivileged.
//
// A syscall of any other ABI (i386 or x32 on amd64, arm32 on arm64) kills the process: their numbers differ, and
// the filter is written for the native ones only. Ordinary work (shells, git, compilers, npm, go test) uses none of
// these.
//
// What stays unfiltered is what pods/exec starts: ctl, and what ctl starts, such as the v1.1 mount daemon. The two
// are told apart by ancestry. A filter is inherited by every child through fork, clone and execve and can never be
// removed or loosened, so everything descended from the supervisor's helpers carries it; a pods/exec process is
// started by the container runtime beside PID 1, not by any process in the sandbox, so it carries none. A command
// cannot reach that path: it cannot call pods/exec (the Pod has no API credentials), and whatever it asks of the
// supervisor over the ctl socket is started through these same helpers.

// commandFilterDenied are the syscalls the filter answers with EPERM whatever their arguments.
var commandFilterDenied = []uint32{
	unix.SYS_UNSHARE,
	unix.SYS_SETNS,
	unix.SYS_MOUNT,
	unix.SYS_UMOUNT2,
	unix.SYS_PIVOT_ROOT,
	unix.SYS_OPEN_TREE,
	unix.SYS_OPEN_TREE_ATTR,
	unix.SYS_MOVE_MOUNT,
	unix.SYS_FSOPEN,
	unix.SYS_FSCONFIG,
	unix.SYS_FSMOUNT,
	unix.SYS_FSPICK,
	unix.SYS_MOUNT_SETATTR,
}

// cloneNewFlags are the CLONE_NEW* flags clone(2) accepts. CLONE_NEWTIME (0x80) is not among them: in clone's flags
// that bit is the exit signal, and a time namespace is made with unshare or clone3, both refused anyway.
const cloneNewFlags = unix.CLONE_NEWNS | unix.CLONE_NEWCGROUP | unix.CLONE_NEWUTS | unix.CLONE_NEWIPC |
	unix.CLONE_NEWUSER | unix.CLONE_NEWPID | unix.CLONE_NEWNET

// x32SyscallBit marks a syscall of amd64's x32 ABI, which shares AUDIT_ARCH_X86_64.
const x32SyscallBit = 0x40000000

// Offsets into struct seccomp_data: nr, arch, instruction_pointer, then args[6]. The low 32 bits of args[0] are at
// 16 on a little-endian machine, which amd64 and arm64 both are; clone reads only the low 32 bits of its flags.
const (
	seccompDataNr      = 0
	seccompDataArch    = 4
	seccompDataArg0Low = 16
)

// commandFilter builds the filter for the arch this binary was built for: the syscall numbers are that arch's, as
// golang.org/x/sys/unix gives them.
func commandFilter() ([]unix.SockFilter, error) {
	var arch uint32
	switch runtime.GOARCH {
	case "amd64":
		arch = unix.AUDIT_ARCH_X86_64
	case "arm64":
		arch = unix.AUDIT_ARCH_AARCH64
	default:
		return nil, fmt.Errorf("no seccomp filter for %s", runtime.GOARCH)
	}
	stmt := func(code uint16, k uint32) unix.SockFilter { return unix.SockFilter{Code: code, K: k} }
	jump := func(code uint16, k uint32, jt, jf uint8) unix.SockFilter {
		return unix.SockFilter{Code: code, Jt: jt, Jf: jf, K: k}
	}
	const (
		load  = unix.BPF_LD | unix.BPF_W | unix.BPF_ABS
		ret   = unix.BPF_RET | unix.BPF_K
		jeq   = unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K
		jge   = unix.BPF_JMP | unix.BPF_JGE | unix.BPF_K
		jset  = unix.BPF_JMP | unix.BPF_JSET | unix.BPF_K
		allow = unix.SECCOMP_RET_ALLOW
		kill  = unix.SECCOMP_RET_KILL_PROCESS
		eperm = unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)
	)
	prog := []unix.SockFilter{
		stmt(load, seccompDataArch),
		jump(jeq, arch, 1, 0),
		stmt(ret, kill),
		stmt(load, seccompDataNr),
	}
	if runtime.GOARCH == "amd64" {
		prog = append(prog, jump(jge, x32SyscallBit, 0, 1), stmt(ret, kill))
	}
	for _, nr := range commandFilterDenied {
		prog = append(prog, jump(jeq, nr, 0, 1), stmt(ret, eperm))
	}
	return append(prog,
		jump(jeq, unix.SYS_CLONE3, 0, 1),
		stmt(ret, unix.SECCOMP_RET_ERRNO|uint32(unix.ENOSYS)),
		jump(jeq, unix.SYS_CLONE, 0, 3),
		stmt(load, seccompDataArg0Low),
		jump(jset, cloneNewFlags, 0, 1),
		stmt(ret, eperm),
		stmt(ret, allow),
	), nil
}

// installCommandFilter puts the filter on this process, every thread of it, for good. no_new_privs must already be
// set (dropPrivileges).
func installCommandFilter() error {
	prog, err := commandFilter()
	if err != nil {
		return err
	}
	fprog := unix.SockFprog{Len: uint16(len(prog)), Filter: &prog[0]}
	r, _, errno := unix.Syscall(unix.SYS_SECCOMP, unix.SECCOMP_SET_MODE_FILTER, unix.SECCOMP_FILTER_FLAG_TSYNC,
		uintptr(unsafe.Pointer(&fprog)))
	switch {
	case errno != 0:
		return fmt.Errorf("installing the seccomp filter: %w", errno)
	case r != 0: // with TSYNC, the id of a thread the filter could not be given to
		return fmt.Errorf("installing the seccomp filter: thread %d could not take it", r)
	}
	return nil
}
