package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// PID 1 of the run Pod (§4.3): the mounts, the egress proof, the commands, and the stop sequence.
//
// The run container's root is read-only and holds only this binary, so the supervisor keeps no file of its own
// there: its control socket is an abstract unix socket, and the sandbox's files are all on the PVC at volRoot.

const (
	volRoot      = "/.orbit/vol"
	ctlSocket    = "@orbit-sandbox-init"
	stopGrace    = 20 * time.Second
	stopKillWait = 5 * time.Second
	maxRequest   = 256 << 10
)

type breach struct {
	Target string    `json:"target"`
	At     time.Time `json:"at"`
}

type supervisor struct {
	rootfs  string
	exe     string
	targets []string

	mu          sync.Mutex
	state       string // proving, confined, stopping
	provenAfter time.Duration
	lastReprobe time.Time
	breaches    []breach
	running     map[int]chan unix.WaitStatus // command pid -> its exit status
}

func serveMain(args []string) int {
	var targets []string
	reprobe := defaultReprobe
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--probe" && i+1 < len(args):
			i++
			targets = append(targets, args[i])
		case args[i] == "--reprobe-every" && i+1 < len(args):
			i++
			d, err := time.ParseDuration(args[i])
			if err != nil || d < time.Second {
				return fatal(2, "CONFIG: --reprobe-every needs a duration of at least 1s")
			}
			reprobe = d
		default:
			return fatal(2, "CONFIG: unknown argument "+args[i]+"\n"+usage)
		}
	}
	if len(targets) == 0 {
		targets = probeTargetsFromEnv() // the run Pod's form (pod_argv.go)
	}
	if err := parseProbeTargets(targets); err != nil {
		return fatal(2, "CONFIG: "+err.Error())
	}
	exe, err := os.Executable()
	if err != nil {
		return fatal(1, "CONFIG: cannot find this binary: "+err.Error())
	}
	s := &supervisor{
		rootfs:  filepath.Join(volRoot, "rootfs"),
		exe:     exe,
		targets: targets,
		state:   "proving",
		running: map[int]chan unix.WaitStatus{},
	}
	// Nothing in the sandbox may read or trace PID 1 through /proc/1 (its root, its exe, its memory).
	_ = unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0)

	sigs := make(chan os.Signal, 16)
	signal.Notify(sigs, unix.SIGTERM, unix.SIGINT, unix.SIGCHLD)

	if err := setupMounts(s.rootfs); err != nil {
		reason := err.Error()
		if !strings.HasPrefix(reason, "ROOTFS_MISSING") {
			reason = "MOUNT_FAILED: " + reason
		}
		return fatal(4, reason)
	}
	logf("mounts ready under %s", s.rootfs)

	ln, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: ctlSocket, Net: "unixpacket"})
	if err != nil {
		return fatal(1, "CONTROL_SOCKET: "+err.Error())
	}
	go s.acceptLoop(ln)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	unconfined := make(chan []string, 1)
	go func() {
		took, connected := proveEgress(ctx, s.targets, proofBudget, proofInterval, probeTimeout)
		if ctx.Err() != nil {
			return
		}
		if len(connected) > 0 {
			unconfined <- connected
			return
		}
		s.mu.Lock()
		if s.state == "proving" {
			s.state, s.provenAfter = "confined", took
		}
		s.mu.Unlock()
		logf("egress proven after %d ms: %d probe targets refused; accepting commands", took.Milliseconds(), len(s.targets))
		s.reprobeLoop(ctx, reprobe)
	}()

	for {
		select {
		case connected := <-unconfined:
			return fatal(3, fmt.Sprintf("NETWORK_UNCONFINED: probe targets still connect %d s after start: %s",
				int(proofBudget.Seconds()), strings.Join(connected, ", ")))
		case sig := <-sigs:
			switch sig {
			case unix.SIGCHLD:
				s.reap()
			default:
				cancel()
				s.stop()
				return 0
			}
		}
	}
}

func logf(format string, args ...any) {
	fmt.Fprintf(os.Stdout, "%s orbit-sandbox-init: %s\n", time.Now().UTC().Format(time.RFC3339Nano), fmt.Sprintf(format, args...))
}

// reprobeLoop repeats one probe round every interval and reports each target that connects. The proof at start
// covers one moment; a policy removed or changed later shows here.
func (s *supervisor) reprobeLoop(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		connected := probeRound(s.targets, probeTimeout)
		now := time.Now().UTC()
		s.mu.Lock()
		s.lastReprobe = now
		for _, target := range connected {
			s.breaches = append(s.breaches, breach{Target: target, At: now})
		}
		s.mu.Unlock()
		if len(connected) == 0 {
			logf("re-probe: all %d probe targets refused", len(s.targets))
			continue
		}
		for _, target := range connected {
			msg := fmt.Sprintf("NETWORK_UNCONFINED: probe target %s connected at the re-probe, after the egress proof", target)
			logf("%s", msg)
			fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+msg)
		}
	}
}

// reap collects every exited child. PID 1 also inherits every orphan in the sandbox, so it reaps those too.
func (s *supervisor) reap() {
	for {
		var ws unix.WaitStatus
		pid, err := unix.Wait4(-1, &ws, unix.WNOHANG, nil)
		if err == unix.EINTR {
			continue
		}
		if pid <= 0 || err != nil {
			return
		}
		s.mu.Lock()
		ch, ok := s.running[pid]
		delete(s.running, pid)
		s.mu.Unlock()
		if ok {
			ch <- ws
		}
	}
}

// stop is §4.3's stop sequence: SIGTERM to every process, up to 20 s for them to exit, SIGKILL to what is left,
// then sync the volume.
func (s *supervisor) stop() {
	s.mu.Lock()
	s.state = "stopping"
	s.mu.Unlock()
	n := s.signalAll(unix.SIGTERM)
	logf("stopping: SIGTERM sent to %d processes", n)
	if left := s.waitForOthers(stopGrace); left > 0 {
		logf("stopping: %d processes left after %d s: SIGKILL", left, int(stopGrace.Seconds()))
		s.signalAll(unix.SIGKILL)
		s.waitForOthers(stopKillWait)
	}
	unix.Sync()
	logf("stopped: volume synced")
}

// signalAll signals every other process of the sandbox when this is PID 1 (kill(-1) reaches every process of the
// PID namespace but its init), and only the commands' process groups otherwise. It returns how many were there.
func (s *supervisor) signalAll(sig unix.Signal) int {
	n := s.othersAlive()
	if os.Getpid() == 1 {
		_ = unix.Kill(-1, sig)
		return n
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for pid := range s.running {
		_ = unix.Kill(-pid, sig)
	}
	return n
}

func (s *supervisor) waitForOthers(d time.Duration) int {
	deadline := time.Now().Add(d)
	for {
		s.reap()
		left := s.othersAlive()
		if left == 0 || time.Now().After(deadline) {
			return left
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// othersAlive counts the sandbox's processes other than this one: every pid in /proc when this is PID 1.
func (s *supervisor) othersAlive() int {
	if os.Getpid() != 1 {
		s.mu.Lock()
		defer s.mu.Unlock()
		return len(s.running)
	}
	ents, err := os.ReadDir("/proc")
	if err != nil {
		return 0
	}
	n := 0
	for _, e := range ents {
		if pid, err := strconv.Atoi(e.Name()); err == nil && pid != 1 {
			n++
		}
	}
	return n
}

// ctlRequest is one call on the control socket. run passes the caller's stdin, stdout and stderr with it, so the
// command reads and writes the pods/exec stream directly.
type ctlRequest struct {
	Op   string   `json:"op"`
	Argv []string `json:"argv,omitempty"`
	Cwd  string   `json:"cwd,omitempty"`
	Env  []string `json:"env,omitempty"`
}

type ctlReply struct {
	Error   string  `json:"error,omitempty"`
	Started int     `json:"started,omitempty"`
	Exit    *int    `json:"exit,omitempty"`
	Signal  int     `json:"signal,omitempty"`
	Status  *status `json:"status,omitempty"`
}

type status struct {
	State           string   `json:"state"`
	ProvenAfterMs   int64    `json:"provenAfterMs,omitempty"`
	ProbeTargets    []string `json:"probeTargets"`
	LastReprobeAt   string   `json:"lastReprobeAt,omitempty"`
	Breaches        []breach `json:"breaches"`
	CommandsRunning int      `json:"commandsRunning"`
}

func (s *supervisor) acceptLoop(ln *net.UnixListener) {
	for {
		c, err := ln.AcceptUnix()
		if err != nil {
			time.Sleep(100 * time.Millisecond)
			continue
		}
		go s.handle(c)
	}
}

func send(c *net.UnixConn, r ctlReply) {
	b, _ := json.Marshal(r)
	_, _ = c.Write(b)
}

func (s *supervisor) handle(c *net.UnixConn) {
	defer c.Close()
	buf := make([]byte, maxRequest)
	oob := make([]byte, unix.CmsgSpace(3*4))
	n, oobn, _, _, err := c.ReadMsgUnix(buf, oob)
	if err != nil {
		return
	}
	fds := receivedFds(oob[:oobn])
	var req ctlRequest
	if err := json.Unmarshal(buf[:n], &req); err != nil {
		closeFds(fds)
		send(c, ctlReply{Error: "bad request: " + err.Error()})
		return
	}
	switch req.Op {
	case "status":
		closeFds(fds)
		send(c, ctlReply{Status: s.status()})
	case "run":
		s.run(c, req, fds) // closes fds
	default:
		closeFds(fds)
		send(c, ctlReply{Error: "unknown operation " + req.Op})
	}
}

func closeFds(fds []int) {
	for _, fd := range fds {
		unix.Close(fd)
	}
}

func receivedFds(oob []byte) []int {
	msgs, err := unix.ParseSocketControlMessage(oob)
	if err != nil {
		return nil
	}
	var fds []int
	for _, m := range msgs {
		if rights, err := unix.ParseUnixRights(&m); err == nil {
			fds = append(fds, rights...)
		}
	}
	return fds
}

func (s *supervisor) status() *status {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := &status{State: s.state, ProbeTargets: s.targets, Breaches: s.breaches, CommandsRunning: len(s.running)}
	if st.Breaches == nil {
		st.Breaches = []breach{}
	}
	if s.provenAfter > 0 {
		st.ProvenAfterMs = s.provenAfter.Milliseconds()
	}
	if !s.lastReprobe.IsZero() {
		st.LastReprobeAt = s.lastReprobe.Format(time.RFC3339)
	}
	return st
}

// run starts one command and answers with its exit status. It owns fds: the command keeps its own copies, and the
// supervisor's are closed once it has started, so the caller's stream ends when the command's does.
func (s *supervisor) run(c *net.UnixConn, req ctlRequest, fds []int) {
	defer func() { closeFds(fds) }() // fds is cleared once the command holds its own copies
	if len(fds) != 3 {
		send(c, ctlReply{Error: "run needs the caller's stdin, stdout and stderr"})
		return
	}
	if len(req.Argv) == 0 {
		send(c, ctlReply{Error: "run needs a command"})
		return
	}
	cwd := req.Cwd
	if cwd == "" {
		cwd = "/"
	}
	if !filepath.IsAbs(cwd) {
		send(c, ctlReply{Error: "the working directory must be an absolute path"})
		return
	}
	s.mu.Lock()
	switch s.state {
	case "proving":
		s.mu.Unlock()
		send(c, ctlReply{Error: "the sandbox's network is not yet confined"})
		return
	case "stopping":
		s.mu.Unlock()
		send(c, ctlReply{Error: "the sandbox is stopping"})
		return
	}
	argv := append([]string{"orbit-sandbox-init", execHelperArg, s.rootfs, cwd, "--"}, req.Argv...)
	// Under the lock, so the reaper cannot collect this pid before it is in the table.
	pid, err := syscall.ForkExec(s.exe, argv, &syscall.ProcAttr{
		Env:   commandEnv(req.Env),
		Files: []uintptr{uintptr(fds[0]), uintptr(fds[1]), uintptr(fds[2])},
		Sys:   &syscall.SysProcAttr{Setpgid: true},
	})
	if err != nil {
		s.mu.Unlock()
		send(c, ctlReply{Error: "starting the command: " + err.Error()})
		return
	}
	done := make(chan unix.WaitStatus, 1)
	s.running[pid] = done
	s.mu.Unlock()
	closeFds(fds)
	fds = nil
	send(c, ctlReply{Started: pid})

	ws := <-done
	switch {
	case ws.Exited():
		code := ws.ExitStatus()
		send(c, ctlReply{Exit: &code})
	case ws.Signaled():
		send(c, ctlReply{Signal: int(ws.Signal())})
	}
}
