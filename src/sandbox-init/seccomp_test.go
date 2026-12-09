package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"syscall"
	"testing"

	"golang.org/x/sys/unix"
)

// The filter is tested twice: its program, run by a small classic-BPF interpreter here against seccomp_data the
// test writes, and the filter itself, installed in a child of this test binary (no_new_privs lets any user install
// one) that tries every door and says what each answered.

// seccompProbeMain is that child: `__seccomp-probe DIR` tries each door, `__seccomp-probe-x32` makes one x32 syscall,
// `__seccomp-probe-work` runs ordinary work. `__seccomp-doors DIR` tries each door without installing a filter of its
// own, for the lab spec (lab/seccomp-spec.sh), where it runs as a command and through pods/exec.
func seccompProbeMain(mode string, args []string) int {
	if mode == "__seccomp-doors" {
		return seccompDoors(args[0])
	}
	if err := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); err != nil {
		fmt.Println("no_new_privs:", err)
		return 2
	}
	if err := installCommandFilter(); err != nil {
		fmt.Println(err)
		return 2
	}
	switch mode {
	case "__seccomp-probe-x32":
		unix.RawSyscall(unix.SYS_GETPID|x32SyscallBit, 0, 0, 0)
		fmt.Println("an x32 syscall was let through")
		return 1
	case "__seccomp-probe-work":
		// Threads (clone without CLONE_NEW*), fork and exec, a pipeline.
		done := make(chan struct{})
		go func() { runtime.LockOSThread(); close(done) }()
		<-done
		out, err := exec.Command("sh", "-c", `printf 'b\na\nc\n' | sort | head -n 2 | tr '\n' ' '`).CombinedOutput()
		fmt.Printf("%s(%v)\n", out, err)
		return 0
	}
	return seccompDoors(args[0])
}

// seccompDoors tries each door the filter closes and prints one line for each: its name and the errno, or ok.
func seccompDoors(dir string) int {
	say := func(name string, err error) {
		var errno syscall.Errno
		switch {
		case err == nil:
			fmt.Printf("%s: ok\n", name)
		case errors.As(err, &errno):
			fmt.Printf("%s: %s\n", name, unix.ErrnoName(errno))
		default:
			fmt.Printf("%s: %v\n", name, err)
		}
	}
	raw := func(nr uintptr, args ...uintptr) error {
		a := make([]uintptr, 6)
		copy(a, args)
		if _, _, errno := unix.Syscall6(nr, a[0], a[1], a[2], a[3], a[4], a[5]); errno != 0 {
			return errno
		}
		return nil
	}
	// The real thing first, then each door with arguments that, unfiltered, the kernel refuses for another reason
	// (EFAULT, EBADF, EINVAL), so that EPERM can only have come from the filter, even as root.
	say("unshare(CLONE_NEWUSER)", unix.Unshare(unix.CLONE_NEWUSER))
	say("unshare(CLONE_NEWNS)", unix.Unshare(unix.CLONE_NEWNS))
	say("unshare(CLONE_FS)", unix.Unshare(unix.CLONE_FS))
	say("mount tmpfs", unix.Mount("tmpfs", dir, "tmpfs", 0, ""))
	if fd, err := unix.Open("/proc/self/ns/user", unix.O_RDONLY, 0); err == nil {
		say("setns(own user namespace)", unix.Setns(fd, unix.CLONE_NEWUSER)) // unfiltered: EINVAL
		unix.Close(fd)
	}
	for _, f := range []struct {
		name string
		flag uintptr
	}{
		{"NEWUSER", unix.CLONE_NEWUSER}, {"NEWNS", unix.CLONE_NEWNS}, {"NEWPID", unix.CLONE_NEWPID},
		{"NEWNET", unix.CLONE_NEWNET}, {"NEWUTS", unix.CLONE_NEWUTS}, {"NEWIPC", unix.CLONE_NEWIPC},
		{"NEWCGROUP", unix.CLONE_NEWCGROUP},
	} {
		cmd := exec.Command("/bin/true")
		cmd.SysProcAttr = &syscall.SysProcAttr{Cloneflags: f.flag}
		say("clone(CLONE_"+f.name+")", cmd.Run())
	}
	// CLONE_NEWUSER|CLONE_FS is always EINVAL to the kernel: no child can come of it.
	say("raw clone(CLONE_NEWUSER|CLONE_FS)", raw(unix.SYS_CLONE, unix.CLONE_NEWUSER|unix.CLONE_FS))
	say("clone3", raw(unix.SYS_CLONE3)) // unfiltered: EINVAL (no struct)
	say("setns", raw(unix.SYS_SETNS, ^uintptr(0)))
	say("mount", raw(unix.SYS_MOUNT))
	say("umount2", raw(unix.SYS_UMOUNT2))
	say("pivot_root", raw(unix.SYS_PIVOT_ROOT))
	say("open_tree", raw(unix.SYS_OPEN_TREE, ^uintptr(0)))
	say("open_tree_attr", raw(unix.SYS_OPEN_TREE_ATTR, ^uintptr(0)))
	say("move_mount", raw(unix.SYS_MOVE_MOUNT, ^uintptr(0), 0, ^uintptr(0)))
	say("fsopen", raw(unix.SYS_FSOPEN))
	say("fsconfig", raw(unix.SYS_FSCONFIG, ^uintptr(0)))
	say("fsmount", raw(unix.SYS_FSMOUNT, ^uintptr(0)))
	say("fspick", raw(unix.SYS_FSPICK, ^uintptr(0)))
	say("mount_setattr", raw(unix.SYS_MOUNT_SETATTR, ^uintptr(0)))
	return 0
}

func runSeccompProbe(t *testing.T, args ...string) (string, error) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command(exe, args...).CombinedOutput()
	return string(out), err
}

func TestCommandFilterRefusesNamespacesAndMounts(t *testing.T) {
	out, err := runSeccompProbe(t, "__seccomp-probe", t.TempDir())
	t.Logf("the filtered process says:\n%s", out)
	if err != nil {
		t.Fatalf("probe: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 26 {
		t.Errorf("%d answers, want 26", len(lines))
	}
	for _, line := range lines {
		name, got, _ := strings.Cut(line, ": ")
		want := "EPERM"
		if name == "clone3" {
			want = "ENOSYS"
		}
		if got != want {
			t.Errorf("%s: %s, want %s", name, got, want)
		}
	}
}

func TestCommandFilterLetsOrdinaryWorkRun(t *testing.T) {
	out, err := runSeccompProbe(t, "__seccomp-probe-work")
	if err != nil || strings.TrimSpace(out) != "a b (<nil>)" {
		t.Errorf("ordinary work under the filter: %q, %v", out, err)
	}
}

func TestCommandFilterKillsOtherABIs(t *testing.T) {
	if runtime.GOARCH != "amd64" {
		t.Skip("x32 is amd64's")
	}
	out, err := runSeccompProbe(t, "__seccomp-probe-x32")
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.Sys().(syscall.WaitStatus).Signal() != syscall.SIGSYS {
		t.Errorf("an x32 syscall: %v, %q; want killed by SIGSYS", err, out)
	}
}

// runBPF runs a classic-BPF seccomp program over one struct seccomp_data, with only the instructions the filter
// uses.
func runBPF(t *testing.T, prog []unix.SockFilter, data []byte) uint32 {
	t.Helper()
	var a uint32
	for pc := 0; pc < len(prog); pc++ {
		in := prog[pc]
		switch in.Code {
		case unix.BPF_LD | unix.BPF_W | unix.BPF_ABS:
			a = binary.LittleEndian.Uint32(data[in.K:])
		case unix.BPF_RET | unix.BPF_K:
			return in.K
		case unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K, unix.BPF_JMP | unix.BPF_JGE | unix.BPF_K,
			unix.BPF_JMP | unix.BPF_JSET | unix.BPF_K:
			var hit bool
			switch in.Code & 0xf0 {
			case unix.BPF_JEQ:
				hit = a == in.K
			case unix.BPF_JGE:
				hit = a >= in.K
			default:
				hit = a&in.K != 0
			}
			if hit {
				pc += int(in.Jt)
			} else {
				pc += int(in.Jf)
			}
		default:
			t.Fatalf("instruction %d: code %#x", pc, in.Code)
		}
	}
	t.Fatal("the program ran off its end")
	return 0
}

func TestCommandFilterProgram(t *testing.T) {
	prog, err := commandFilter()
	if err != nil {
		t.Fatal(err)
	}
	arch := uint32(unix.AUDIT_ARCH_X86_64)
	if runtime.GOARCH == "arm64" {
		arch = unix.AUDIT_ARCH_AARCH64
	}
	data := func(arch, nr uint32, arg0 uint64) []byte {
		b := make([]byte, 64)
		binary.LittleEndian.PutUint32(b[0:], nr)
		binary.LittleEndian.PutUint32(b[4:], arch)
		binary.LittleEndian.PutUint64(b[16:], arg0)
		return b
	}
	const (
		allow = unix.SECCOMP_RET_ALLOW
		kill  = unix.SECCOMP_RET_KILL_PROCESS
		eperm = unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)
	)
	threadFlags := uint64(unix.CLONE_VM | unix.CLONE_FS | unix.CLONE_FILES | unix.CLONE_SIGHAND | unix.CLONE_THREAD |
		unix.CLONE_SYSVSEM | unix.CLONE_SETTLS | unix.CLONE_PARENT_SETTID | unix.CLONE_CHILD_CLEARTID)
	cases := []struct {
		name string
		data []byte
		want uint32
	}{
		{"getpid", data(arch, unix.SYS_GETPID, 0), allow},
		{"execve", data(arch, unix.SYS_EXECVE, 0), allow},
		{"clone for a thread", data(arch, unix.SYS_CLONE, threadFlags), allow},
		{"clone for vfork", data(arch, unix.SYS_CLONE, unix.CLONE_VM|unix.CLONE_VFORK|uint64(unix.SIGCHLD)), allow},
		{"clone with exit signal 0x80+", data(arch, unix.SYS_CLONE, 0xff), allow},
		{"clone3", data(arch, unix.SYS_CLONE3, 0), unix.SECCOMP_RET_ERRNO | uint32(unix.ENOSYS)},
		{"another arch", data(unix.AUDIT_ARCH_I386, unix.SYS_GETPID, 0), kill},
	}
	for _, f := range []uint64{unix.CLONE_NEWNS, unix.CLONE_NEWCGROUP, unix.CLONE_NEWUTS, unix.CLONE_NEWIPC,
		unix.CLONE_NEWUSER, unix.CLONE_NEWPID, unix.CLONE_NEWNET} {
		cases = append(cases, struct {
			name string
			data []byte
			want uint32
		}{fmt.Sprintf("clone %#x", f), data(arch, unix.SYS_CLONE, f|threadFlags|1<<40), eperm})
	}
	for _, nr := range commandFilterDenied {
		cases = append(cases, struct {
			name string
			data []byte
			want uint32
		}{fmt.Sprintf("syscall %d", nr), data(arch, nr, 0), eperm})
	}
	if runtime.GOARCH == "amd64" {
		cases = append(cases, struct {
			name string
			data []byte
			want uint32
		}{"x32 getpid", data(arch, unix.SYS_GETPID|x32SyscallBit, 0), kill})
	}
	for _, c := range cases {
		if got := runBPF(t, prog, c.data); got != c.want {
			t.Errorf("%s: %#x, want %#x", c.name, got, c.want)
		}
	}
}
