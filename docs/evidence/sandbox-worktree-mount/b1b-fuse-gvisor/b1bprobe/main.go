// b1bprobe is spike B1b's throwaway probe (not product code). Each subcommand prints one line per check:
// "PASS|FAIL|INFO <check>: <detail>".
//
//	b1bprobe ops MNT BACKEND        every write opcode through MNT, checked in BACKEND
//	b1bprobe mmap MNT BACKEND       a shared writable mapping, msync, checked in BACKEND
//	b1bprobe snoop PID              ptrace and /proc/PID of another process
//	b1bprobe unshare DIR            whether this process can get a mount namespace and mount (DIR: a scratch dir)
package main

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

var failed bool

func report(ok bool, check, format string, a ...any) {
	word := "PASS"
	if !ok {
		word = "FAIL"
		failed = true
	}
	fmt.Printf("%s %s: %s\n", word, check, fmt.Sprintf(format, a...))
}

func info(check, format string, a ...any) { fmt.Printf("INFO %s: %s\n", check, fmt.Sprintf(format, a...)) }

func backendIs(path string, want []byte) (bool, string) {
	b, err := os.ReadFile(path)
	if err != nil {
		return false, err.Error()
	}
	return bytes.Equal(b, want), fmt.Sprintf("backend has %q", trunc(b))
}

func trunc(b []byte) []byte {
	if len(b) > 40 {
		return append(append([]byte{}, b[:40]...), "..."...)
	}
	return b
}

func ops(mnt, be string) {
	dir := filepath.Join(mnt, "ops")
	bdir := filepath.Join(be, "ops")
	_ = os.RemoveAll(bdir)
	err := os.Mkdir(dir, 0o755)
	_, serr := os.Stat(bdir)
	report(err == nil && serr == nil, "MKDIR", "err=%v backend=%v", err, serr)

	p, bp := filepath.Join(dir, "a"), filepath.Join(bdir, "a")
	fd, err := unix.Open(p, unix.O_CREAT|unix.O_EXCL|unix.O_WRONLY, 0o644)
	report(err == nil, "CREATE O_EXCL (new name)", "err=%v", err)
	_, err2 := unix.Open(p, unix.O_CREAT|unix.O_EXCL|unix.O_WRONLY, 0o644)
	report(err2 == unix.EEXIST, "CREATE O_EXCL (existing name) is EEXIST", "err=%v", err2)
	n, err := unix.Write(fd, []byte("hello"))
	report(err == nil && n == 5, "WRITE", "n=%d err=%v", n, err)
	err = unix.Fsync(fd)
	ok, d := backendIs(bp, []byte("hello"))
	report(err == nil && ok, "FSYNC (data in backend after fsync)", "err=%v %s", err, d)
	err = unix.Fdatasync(fd)
	report(err == nil, "FSYNC (fdatasync)", "err=%v", err)
	n, err = unix.Pwrite(fd, []byte("J"), 0)
	report(err == nil && n == 1, "WRITE (pwrite at offset 0)", "n=%d err=%v", n, err)
	err = unix.Close(fd)
	ok, d = backendIs(bp, []byte("Jello"))
	report(err == nil && ok, "FLUSH/RELEASE (close)", "err=%v %s", err, d)

	fd, err = unix.Open(p, unix.O_WRONLY|unix.O_APPEND, 0)
	if err == nil {
		unix.Write(fd, []byte(" world"))
		unix.Close(fd)
	}
	ok, d = backendIs(bp, []byte("Jello world"))
	report(err == nil && ok, "O_APPEND", "err=%v %s", err, d)
	// A second appender after another writer moved the end in the backend: does O_APPEND use the backend's size?
	_ = os.WriteFile(bp, []byte("0123456789"), 0o644)
	time.Sleep(1500 * time.Millisecond) // past the 1 s attribute timeout
	fd, err = unix.Open(p, unix.O_WRONLY|unix.O_APPEND, 0)
	if err == nil {
		unix.Write(fd, []byte("+"))
		unix.Close(fd)
	}
	ok, d = backendIs(bp, []byte("0123456789+"))
	report(err == nil && ok, "O_APPEND after the backend grew", "err=%v %s", err, d)

	fd, _ = unix.Open(p, unix.O_WRONLY, 0)
	err = unix.Ftruncate(fd, 3)
	unix.Close(fd)
	ok, d = backendIs(bp, []byte("012"))
	report(err == nil && ok, "SETATTR size (ftruncate shrink)", "err=%v %s", err, d)
	err = unix.Truncate(p, 6)
	ok, d = backendIs(bp, []byte("012\x00\x00\x00"))
	report(err == nil && ok, "SETATTR size (truncate grow)", "err=%v %s", err, d)
	t := time.Date(2001, 2, 3, 4, 5, 6, 0, time.UTC)
	ts := []unix.Timespec{unix.NsecToTimespec(t.UnixNano()), unix.NsecToTimespec(t.UnixNano())}
	err = unix.UtimesNanoAt(unix.AT_FDCWD, p, ts, 0)
	bst := statOf(bp)
	report(err == nil && bst != nil && bst.ModTime().Equal(t), "SETATTR utimens", "err=%v backend mtime=%v", err, bst.ModTime().UTC())
	err = unix.UtimesNanoAt(unix.AT_FDCWD, p, []unix.Timespec{{Nsec: unix.UTIME_NOW}, {Nsec: unix.UTIME_NOW}}, 0)
	bst = statOf(bp)
	report(err == nil && time.Since(bst.ModTime()) < time.Minute, "SETATTR utimens UTIME_NOW", "err=%v backend mtime=%v", err, bst.ModTime().UTC())
	err = unix.Chmod(p, 0o640)
	bst = statOf(bp)
	report(err == nil && bst.Mode().Perm() == 0o640, "SETATTR chmod", "err=%v backend mode=%v", err, bst.Mode().Perm())
	err = unix.Chown(p, 1234, 1234)
	info("SETATTR chown (the plan refuses it; recorded only)", "err=%v", err)

	// RENAME / RENAME2
	q, bq := filepath.Join(dir, "b"), filepath.Join(bdir, "b")
	_ = os.WriteFile(q, []byte("B"), 0o644)
	err = unix.Renameat2(unix.AT_FDCWD, p, unix.AT_FDCWD, q, unix.RENAME_NOREPLACE)
	report(err == unix.EEXIST, "RENAME2 RENAME_NOREPLACE onto an existing name is EEXIST", "err=%v", err)
	err = unix.Renameat2(unix.AT_FDCWD, p, unix.AT_FDCWD, filepath.Join(dir, "c"), unix.RENAME_NOREPLACE)
	_, serr = os.Stat(filepath.Join(bdir, "c"))
	report(err == nil && serr == nil, "RENAME2 RENAME_NOREPLACE onto a new name", "err=%v backend=%v", err, serr)
	err = unix.Renameat2(unix.AT_FDCWD, filepath.Join(dir, "c"), unix.AT_FDCWD, q, unix.RENAME_EXCHANGE)
	ok, d = backendIs(bq, []byte("012\x00\x00\x00"))
	report(err == nil && ok, "RENAME2 RENAME_EXCHANGE", "err=%v %s", err, d)
	err = unix.Renameat2(unix.AT_FDCWD, filepath.Join(dir, "c"), unix.AT_FDCWD, filepath.Join(dir, "w"), unix.RENAME_WHITEOUT)
	info("RENAME2 RENAME_WHITEOUT (overlayfs only; recorded)", "err=%v", err)
	err = os.Rename(filepath.Join(dir, "c"), q)
	ok, d = backendIs(bq, []byte("B"))
	report(err == nil && ok, "RENAME (plain, replacing)", "err=%v %s", err, d)

	// SYMLINK, LINK
	err = os.Symlink("b", filepath.Join(dir, "s"))
	tgt, rerr := os.Readlink(filepath.Join(bdir, "s"))
	report(err == nil && rerr == nil && tgt == "b", "SYMLINK", "err=%v backend link -> %q (%v)", err, tgt, rerr)
	tgt, rerr = os.Readlink(filepath.Join(dir, "s"))
	report(rerr == nil && tgt == "b", "READLINK", "-> %q err=%v", tgt, rerr)
	err = os.Link(q, filepath.Join(dir, "h"))
	var bs unix.Stat_t
	serr = unix.Stat(bq, &bs)
	report(err == nil && serr == nil && bs.Nlink == 2, "LINK", "err=%v backend nlink=%d", err, bs.Nlink)

	// FALLOCATE
	r := filepath.Join(dir, "f")
	fd, _ = unix.Open(r, unix.O_CREAT|unix.O_RDWR, 0o644)
	err = unix.Fallocate(fd, 0, 0, 1<<20)
	bst = statOf(filepath.Join(bdir, "f"))
	report(err == nil && bst != nil && bst.Size() == 1<<20, "FALLOCATE mode 0", "err=%v backend size=%d", err, bst.Size())
	err = unix.Fallocate(fd, unix.FALLOC_FL_KEEP_SIZE, 0, 2<<20)
	bst = statOf(filepath.Join(bdir, "f"))
	report(err == nil && bst.Size() == 1<<20, "FALLOCATE KEEP_SIZE", "err=%v backend size=%d", err, bst.Size())
	err = unix.Fallocate(fd, unix.FALLOC_FL_PUNCH_HOLE|unix.FALLOC_FL_KEEP_SIZE, 0, 4096)
	report(err == nil, "FALLOCATE PUNCH_HOLE|KEEP_SIZE", "err=%v", err)
	unix.Close(fd)

	// UNLINK, RMDIR
	err = os.Remove(filepath.Join(dir, "h"))
	_, serr = os.Lstat(filepath.Join(bdir, "h"))
	report(err == nil && os.IsNotExist(serr), "UNLINK", "err=%v backend=%v", err, serr)
	_ = os.Mkdir(filepath.Join(dir, "d"), 0o755)
	err = unix.Rmdir(filepath.Join(dir, "d"))
	_, serr = os.Lstat(filepath.Join(bdir, "d"))
	report(err == nil && os.IsNotExist(serr), "RMDIR", "err=%v backend=%v", err, serr)
	err = unix.Rmdir(dir)
	report(err == unix.ENOTEMPTY, "RMDIR of a non-empty directory is ENOTEMPTY", "err=%v", err)
	err = unix.Mknod(filepath.Join(dir, "fifo"), unix.S_IFIFO|0o644, 0)
	info("MKNOD fifo (recorded)", "err=%v", err)
	err = unix.Setxattr(q, "user.b1b", []byte("x"), 0)
	info("SETXATTR (the plan refuses xattrs; recorded)", "err=%v", err)
	fd, err = unix.Open(dir, unix.O_RDWR|unix.O_TMPFILE, 0o644)
	info("O_TMPFILE (recorded)", "err=%v", err)
	if err == nil {
		unix.Close(fd)
	}
	// copy_file_range
	src, _ := os.Open(q)
	dst, _ := os.Create(filepath.Join(dir, "cfr"))
	cn, cerr := unix.CopyFileRange(int(src.Fd()), nil, int(dst.Fd()), nil, 1, 0)
	src.Close()
	dst.Close()
	info("copy_file_range (recorded)", "n=%d err=%v", cn, cerr)
}

func mmapCheck(mnt, be string) {
	p, bp := filepath.Join(mnt, "mm"), filepath.Join(be, "mm")
	_ = os.Remove(bp)
	if err := os.WriteFile(p, bytes.Repeat([]byte{'.'}, 8192), 0o644); err != nil {
		report(false, "mmap setup", "%v", err)
		return
	}
	fd, err := unix.Open(p, unix.O_RDWR, 0)
	if err != nil {
		report(false, "mmap open", "%v", err)
		return
	}
	for _, c := range []struct {
		name        string
		prot, flags int
	}{{"MAP_SHARED PROT_READ", unix.PROT_READ, unix.MAP_SHARED}, {"MAP_PRIVATE PROT_READ|PROT_WRITE", unix.PROT_READ | unix.PROT_WRITE, unix.MAP_PRIVATE},
		{"MAP_PRIVATE PROT_READ|PROT_EXEC", unix.PROT_READ | unix.PROT_EXEC, unix.MAP_PRIVATE}} {
		mm, err := unix.Mmap(fd, 0, 8192, c.prot, c.flags)
		info("mmap "+c.name, "err=%v", err)
		if err == nil {
			unix.Munmap(mm)
		}
	}
	m, err := unix.Mmap(fd, 0, 8192, unix.PROT_READ|unix.PROT_WRITE, unix.MAP_SHARED)
	report(err == nil, "mmap MAP_SHARED PROT_WRITE", "err=%v", err)
	if err != nil {
		unix.Close(fd)
		return
	}
	copy(m[0:], "MMAPPED")
	copy(m[4096:], "PAGE2")
	err = unix.Msync(m, unix.MS_SYNC)
	b, _ := os.ReadFile(bp)
	ok := len(b) == 8192 && string(b[:7]) == "MMAPPED" && string(b[4096:4101]) == "PAGE2"
	report(err == nil && ok, "msync MS_SYNC reaches the backend before munmap/close", "err=%v backend starts %q", err, trunc(b))
	// Another writer of the backend, read through the same mapping (coherence; recorded).
	_ = unix.Munmap(m)
	unix.Close(fd)
	b, _ = os.ReadFile(bp)
	report(len(b) == 8192 && string(b[:7]) == "MMAPPED", "after munmap and close", "backend starts %q", trunc(b))
	// The mapping reads what the file holds.
	fd, _ = unix.Open(p, unix.O_RDONLY, 0)
	m, err = unix.Mmap(fd, 0, 8192, unix.PROT_READ, unix.MAP_SHARED)
	if err == nil {
		report(string(m[:7]) == "MMAPPED", "mmap read back", "%q", m[:7])
		unix.Munmap(m)
	}
	unix.Close(fd)
}

func snoop(pid string) {
	n, _ := strconv.Atoi(pid)
	fmt.Printf("INFO self: uid=%d %s\n", os.Getuid(), capLine())
	err := unix.PtraceAttach(n)
	if err == nil {
		var ws unix.WaitStatus
		unix.Wait4(n, &ws, unix.WALL, nil)
		var regs unix.PtraceRegs
		rerr := unix.PtraceGetRegs(n, &regs)
		unix.PtraceDetach(n)
		fmt.Printf("RESULT ptrace(PTRACE_ATTACH, %d): ALLOWED (getregs err=%v rip=%#x)\n", n, rerr, regs.Rip)
	} else {
		fmt.Printf("RESULT ptrace(PTRACE_ATTACH, %d): refused: %v\n", n, err)
	}
	err = unix.PtraceSeize(n)
	if err == nil {
		unix.PtraceDetach(n)
		fmt.Printf("RESULT ptrace(PTRACE_SEIZE, %d): ALLOWED\n", n)
	} else {
		fmt.Printf("RESULT ptrace(PTRACE_SEIZE, %d): refused: %v\n", n, err)
	}
	ents, err := os.ReadDir("/proc/" + pid + "/fd")
	if err == nil {
		var names []string
		for _, e := range ents {
			l, _ := os.Readlink("/proc/" + pid + "/fd/" + e.Name())
			names = append(names, e.Name()+"->"+l)
		}
		fmt.Printf("RESULT list /proc/%s/fd: ALLOWED %v\n", pid, names)
		for _, e := range ents {
			l, _ := os.Readlink("/proc/" + pid + "/fd/" + e.Name())
			if strings.Contains(l, "fuse") {
				f, oerr := os.OpenFile("/proc/"+pid+"/fd/"+e.Name(), os.O_RDWR, 0)
				if oerr == nil {
					f.Close()
				}
				fmt.Printf("RESULT open /proc/%s/fd/%s (%s) O_RDWR: err=%v\n", pid, e.Name(), l, oerr)
			}
		}
	} else {
		fmt.Printf("RESULT list /proc/%s/fd: refused: %v\n", pid, err)
	}
	for _, f := range []string{"mem", "environ", "cmdline", "maps"} {
		h, err := os.Open("/proc/" + pid + "/" + f)
		if err == nil {
			buf := make([]byte, 64)
			k, rerr := h.Read(buf)
			h.Close()
			fmt.Printf("RESULT read /proc/%s/%s: opened, read %d bytes err=%v\n", pid, f, k, rerr)
		} else {
			fmt.Printf("RESULT read /proc/%s/%s: refused: %v\n", pid, f, err)
		}
	}
	l, err := os.Readlink("/proc/" + pid + "/root")
	fmt.Printf("RESULT readlink /proc/%s/root: %q err=%v\n", pid, l, err)
	_, err = os.ReadDir("/proc/" + pid + "/root/")
	fmt.Printf("RESULT list /proc/%s/root/: err=%v\n", pid, err)
	err = unix.Kill(n, 0)
	fmt.Printf("RESULT kill(%d, 0): err=%v\n", n, err)
}

func capLine() string {
	b, _ := os.ReadFile("/proc/self/status")
	var out []string
	for _, l := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(l, "Cap") || strings.HasPrefix(l, "NoNewPrivs") || strings.HasPrefix(l, "Seccomp") {
			out = append(out, strings.Join(strings.Fields(l), ""))
		}
	}
	return strings.Join(out, " ")
}

// unshareCheck runs in a v1 command: CAP_SYS_ADMIN out of the bounding set, no_new_privs, chrooted.
func unshareCheck(dir string) {
	fmt.Printf("INFO self: uid=%d %s\n", os.Getuid(), capLine())
	tgt := filepath.Join(dir, "m0")
	os.MkdirAll(tgt, 0o755)
	err := unix.Mount("tmpfs", tgt, "tmpfs", 0, "")
	fmt.Printf("RESULT mount tmpfs in the command's own namespace: err=%v\n", err)
	if err == nil {
		unix.Unmount(tgt, 0)
	}
	try := func(label string, flags uintptr, maps bool) {
		cmd := exec.Command("/proc/self/exe", "unshare-child", dir)
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		cmd.SysProcAttr = &syscall.SysProcAttr{Cloneflags: flags}
		if maps {
			cmd.SysProcAttr.UidMappings = []syscall.SysProcIDMap{{ContainerID: 0, HostID: os.Getuid(), Size: 1}}
			cmd.SysProcAttr.GidMappings = []syscall.SysProcIDMap{{ContainerID: 0, HostID: os.Getgid(), Size: 1}}
		}
		fmt.Printf("INFO --- clone(%s)\n", label)
		err := cmd.Run()
		fmt.Printf("RESULT clone(%s): %v\n", label, err)
	}
	try("CLONE_NEWNS", unix.CLONE_NEWNS, false)
	try("CLONE_NEWUSER|CLONE_NEWNS", unix.CLONE_NEWUSER|unix.CLONE_NEWNS, true)
}

func unshareChild(dir string) {
	fmt.Printf("INFO   child: uid=%d %s\n", os.Getuid(), capLine())
	tgt := filepath.Join(dir, "m1")
	os.MkdirAll(tgt, 0o755)
	err := unix.Mount("tmpfs", tgt, "tmpfs", 0, "")
	fmt.Printf("RESULT   child mount tmpfs: err=%v\n", err)
	if err == nil {
		os.WriteFile(filepath.Join(tgt, "x"), []byte("in tmpfs"), 0o644)
		unix.Unmount(tgt, 0)
	}
	err = unix.Mount(dir, tgt, "", unix.MS_BIND, "")
	fmt.Printf("RESULT   child bind mount: err=%v\n", err)
	if err == nil {
		unix.Unmount(tgt, 0)
	}
	fd, err := unix.Open("/dev/fuse", unix.O_RDWR, 0)
	fmt.Printf("RESULT   child open /dev/fuse: err=%v\n", err)
	if err == nil {
		opts := fmt.Sprintf("fd=%d,rootmode=40000,user_id=%d,group_id=%d", fd, os.Getuid(), os.Getgid())
		err = unix.Mount("b1bprobe", tgt, "fuse.b1bprobe", unix.MS_NOSUID|unix.MS_NODEV, opts)
		fmt.Printf("RESULT   child mount fuse: err=%v\n", err)
		if err == nil {
			unix.Unmount(tgt, unix.MNT_DETACH)
		}
		unix.Close(fd)
	}
	err = unix.Mount("proc", tgt, "proc", 0, "")
	fmt.Printf("RESULT   child mount proc: err=%v\n", err)
	if err == nil {
		unix.Unmount(tgt, unix.MNT_DETACH)
	}
}

// statOf never returns nil, so a failed stat reads as an empty file rather than a crash.
func statOf(p string) os.FileInfo {
	if st, err := os.Stat(p); err == nil {
		return st
	}
	return zeroInfo{}
}

type zeroInfo struct{}

func (zeroInfo) Name() string       { return "" }
func (zeroInfo) Size() int64        { return -1 }
func (zeroInfo) Mode() os.FileMode  { return 0 }
func (zeroInfo) ModTime() time.Time { return time.Time{} }
func (zeroInfo) IsDir() bool        { return false }
func (zeroInfo) Sys() any           { return nil }

func main() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, "usage: b1bprobe ops|mmap MNT BACKEND | snoop PID | unshare DIR")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "ops":
		ops(os.Args[2], os.Args[3])
	case "mmap":
		mmapCheck(os.Args[2], os.Args[3])
	case "snoop":
		snoop(os.Args[2])
	case "unshare":
		unshareCheck(os.Args[2])
	case "unshare-child":
		unshareChild(os.Args[2])
	}
	if failed {
		os.Exit(1)
	}
}
