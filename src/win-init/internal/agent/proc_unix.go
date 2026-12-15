//go:build !windows

package agent

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"orbit/win-init/internal/wire"
)

// The Linux build's commands: a process group, or a session on a pseudo-terminal, as in sandbox-init.

const killWait = 10 * time.Second

func defaultShell() []string { return []string{"/bin/sh", "-i"} }

func envNameEqual(a, b string) bool { return a == b }

type unixProc struct {
	proc  *os.Process
	pgid  int
	stdin *os.File // the stdin pipe's write end, or the terminal's master
	tty   bool
	outs  []output
	files []*os.File // what release closes

	mu sync.Mutex
}

func startProcess(argv []string, dir string, env []string, tty bool, rows, cols uint16) (process, error) {
	path := argv[0]
	if !strings.Contains(path, "/") {
		lp, err := lookPathIn(path, env)
		if err != nil {
			return nil, err
		}
		path = lp
	}
	attr := &os.ProcAttr{Dir: dir, Env: env}
	if tty {
		master, slave, err := openPty()
		if err != nil {
			return nil, fmt.Errorf("allocating a terminal: %w", err)
		}
		_ = setWinsize(master, rows, cols)
		attr.Files = []*os.File{slave, slave, slave}
		attr.Sys = &syscall.SysProcAttr{Setsid: true, Setctty: true, Ctty: 0}
		p, err := os.StartProcess(path, argv, attr)
		slave.Close()
		if err != nil {
			master.Close()
			return nil, err
		}
		return &unixProc{proc: p, pgid: p.Pid, stdin: master, tty: true,
			outs: []output{{master, wire.KindStdout}}, files: []*os.File{master}}, nil
	}
	inR, inW, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		inR.Close()
		inW.Close()
		return nil, err
	}
	errR, errW, err := os.Pipe()
	if err != nil {
		inR.Close()
		inW.Close()
		outR.Close()
		outW.Close()
		return nil, err
	}
	attr.Files = []*os.File{inR, outW, errW}
	attr.Sys = &syscall.SysProcAttr{Setpgid: true}
	p, err := os.StartProcess(path, argv, attr)
	inR.Close()
	outW.Close()
	errW.Close()
	if err != nil {
		inW.Close()
		outR.Close()
		errR.Close()
		return nil, err
	}
	return &unixProc{proc: p, pgid: p.Pid, stdin: inW,
		outs:  []output{{outR, wire.KindStdout}, {errR, wire.KindStderr}},
		files: []*os.File{outR, errR}}, nil
}

func lookPathIn(file string, env []string) (string, error) {
	pathEnv := ""
	for _, kv := range env {
		if v, ok := strings.CutPrefix(kv, "PATH="); ok {
			pathEnv = v
		}
	}
	for _, dir := range strings.Split(pathEnv, ":") {
		if dir == "" {
			continue
		}
		p := dir + "/" + file
		if fi, err := os.Stat(p); err == nil && fi.Mode().IsRegular() && fi.Mode()&0o111 != 0 {
			return p, nil
		}
	}
	return "", fmt.Errorf("%s: %w", file, exec.ErrNotFound)
}

func (p *unixProc) outputs() []output { return p.outs }

func (p *unixProc) writeStdin(b []byte) error {
	p.mu.Lock()
	in := p.stdin
	p.mu.Unlock()
	if in == nil {
		return os.ErrClosed
	}
	_, err := in.Write(b)
	return err
}

func (p *unixProc) closeStdin() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.stdin != nil && !p.tty {
		p.stdin.Close()
		p.stdin = nil
	}
}

func (p *unixProc) resize(rows, cols uint16) error {
	p.mu.Lock()
	in := p.stdin
	p.mu.Unlock()
	if !p.tty || in == nil {
		return nil
	}
	return setWinsize(in, rows, cols)
}

func (p *unixProc) wait() exitStatus {
	ps, err := p.proc.Wait()
	if err != nil {
		return exitStatus{code: 255}
	}
	ws := ps.Sys().(syscall.WaitStatus)
	if ws.Signaled() {
		return exitStatus{signal: int(ws.Signal())}
	}
	return exitStatus{code: ws.ExitStatus()}
}

func (p *unixProc) release() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, f := range p.files {
		f.Close()
	}
	if p.stdin != nil {
		p.stdin.Close()
		p.stdin = nil
	}
}

// kill kills the process group and every process descended from it, and waits until none is left.
func (p *unixProc) kill() wire.Killed {
	var k wire.Killed
	deadline := time.Now().Add(killWait)
	for {
		targets := groupAndDescendants(p.pgid)
		if k.Processes == 0 {
			k.Processes = len(targets)
		}
		if len(targets) == 0 {
			return k
		}
		if time.Now().After(deadline) {
			k.Left = len(targets)
			return k
		}
		_ = unix.Kill(-p.pgid, unix.SIGKILL)
		for _, pid := range targets {
			_ = unix.Kill(pid, unix.SIGKILL)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// groupAndDescendants lists the live processes of process group pgid and every live process descended from one of
// them, never this process.
func groupAndDescendants(pgid int) []int {
	type info struct{ pid, ppid, pgid int }
	ents, _ := os.ReadDir("/proc")
	var procs []info
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		b, err := os.ReadFile("/proc/" + e.Name() + "/stat")
		if err != nil {
			continue
		}
		i := strings.LastIndexByte(string(b), ')')
		if i < 0 {
			continue
		}
		f := strings.Fields(string(b[i+1:]))
		if len(f) < 3 || f[0] == "Z" || f[0] == "X" {
			continue
		}
		ppid, _ := strconv.Atoi(f[1])
		g, _ := strconv.Atoi(f[2])
		procs = append(procs, info{pid, ppid, g})
	}
	self := os.Getpid()
	in := map[int]bool{}
	for _, p := range procs {
		if p.pgid == pgid && p.pid != self {
			in[p.pid] = true
		}
	}
	for grew := true; grew; {
		grew = false
		for _, p := range procs {
			if !in[p.pid] && in[p.ppid] && p.pid != self {
				in[p.pid] = true
				grew = true
			}
		}
	}
	out := make([]int, 0, len(in))
	for pid := range in {
		out = append(out, pid)
	}
	return out
}

func openPty() (master, slave *os.File, err error) {
	fd, err := unix.Open("/dev/ptmx", unix.O_RDWR|unix.O_NOCTTY|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, nil, err
	}
	if err := unix.IoctlSetPointerInt(fd, unix.TIOCSPTLCK, 0); err != nil {
		unix.Close(fd)
		return nil, nil, fmt.Errorf("unlocking the terminal: %w", err)
	}
	n, err := unix.IoctlGetInt(fd, unix.TIOCGPTN)
	if err != nil {
		unix.Close(fd)
		return nil, nil, fmt.Errorf("naming the terminal: %w", err)
	}
	m := os.NewFile(uintptr(fd), "/dev/ptmx")
	sl, err := os.OpenFile(fmt.Sprintf("/dev/pts/%d", n), os.O_RDWR|unix.O_NOCTTY|unix.O_CLOEXEC, 0)
	if err != nil {
		m.Close()
		return nil, nil, err
	}
	return m, sl, nil
}

func setWinsize(f *os.File, rows, cols uint16) error {
	rc, err := f.SyscallConn()
	if err != nil {
		return err
	}
	var ioErr error
	if err := rc.Control(func(fd uintptr) {
		ioErr = unix.IoctlSetWinsize(int(fd), unix.TIOCSWINSZ, &unix.Winsize{Row: rows, Col: cols})
	}); err != nil {
		return err
	}
	return ioErr
}
