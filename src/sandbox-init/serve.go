package main

import (
	"context"
	"encoding/json"
	"errors"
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
	volRoot   = "/.orbit/vol"
	ctlSocket = "@orbit-sandbox-init"
	// A hosted service's Pod keeps its control socket and hosts file here, on a tmpfs of its own. An abstract socket
	// checks no permission, and a component must not be able to ask PID 1 for a command as root.
	serviceRunDir    = volRoot + "/orbit/run"
	serviceCtlSocket = serviceRunDir + "/ctl.sock"

	stopGrace    = 20 * time.Second
	stopKillWait = 5 * time.Second
	maxRequest   = 256 << 10
)

type breach struct {
	Target string    `json:"target"`
	At     time.Time `json:"at"`
}

type supervisor struct {
	mountInfo string // mountinfo source, read without touching the worktree
	vol       string // the sandbox's volume
	rootfs    string // the sandbox's root, on the volume
	execRoot  string // the commands' output files, on the volume and outside the root
	exe       string
	targets   []string
	direct    bool // tests only: run commands without the helper (no chroot, no privileges to give up)

	outputCap       int64
	unattachedLimit time.Duration
	retention       time.Duration
	sweepEvery      time.Duration

	mu          sync.Mutex
	state       string // proving, confined, stopping
	provenAfter time.Duration
	lastReprobe time.Time
	breaches    []breach
	running     map[int]chan unix.WaitStatus // child pid -> its exit status
	servicePids map[int]struct{}             // pids in running that belong to supervised service components
	commands    map[string]*command          // by id, running and ended
	ingress     *ingressForwarder            // TCP 7421 mTLS preview forwarder
	service     *serviceManager              // hosted service supervisor
	folderUsage folderUsage                  // what each kept folder uses of the disk
	volumes     []*serviceVolume             // each component of a hosted service; none in a sandbox
}

func newSupervisor(vol, exe string, targets []string) *supervisor {
	s := &supervisor{
		mountInfo:       "/proc/self/mountinfo",
		vol:             vol,
		rootfs:          filepath.Join(vol, "rootfs"),
		execRoot:        filepath.Join(vol, "orbit", "exec"),
		exe:             exe,
		targets:         targets,
		outputCap:       defaultOutputCap,
		unattachedLimit: defaultUnattachedLimit,
		retention:       defaultRetention,
		sweepEvery:      defaultSweepEvery,
		state:           "proving",
		running:         map[int]chan unix.WaitStatus{},
		servicePids:     map[int]struct{}{},
		commands:        map[string]*command{},
	}
	s.ingress = newIngressForwarder(s.acceptingCommands)
	s.service = newServiceManager(s)
	return s
}

func serveMain(args []string) int {
	var targets []string
	reprobe := defaultReprobe
	unattached := defaultUnattachedLimit
	// A hosted service names each component's root and the folders it keeps; a sandbox has the one root.
	volumes, args, err := parseServiceComponents(volRoot, args)
	if err != nil {
		return fatal(2, "CONFIG: "+err.Error())
	}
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
		case args[i] == "--unattached-kill" && i+1 < len(args):
			i++
			d, err := time.ParseDuration(args[i])
			if err != nil || d < time.Second {
				return fatal(2, "CONFIG: --unattached-kill needs a duration of at least 1s")
			}
			unattached = d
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
	s := newSupervisor(volRoot, exe, targets)
	s.unattachedLimit = unattached
	socket := ctlSocket
	if len(volumes) > 0 {
		s.volumes, s.rootfs, socket = volumes, volumes[0].rootfs(), serviceCtlSocket
	}
	// Nothing in the sandbox may read or trace PID 1 through /proc/1 (its root, its exe, its memory).
	_ = unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0)

	sigs := make(chan os.Signal, 16)
	signal.Notify(sigs, unix.SIGTERM, unix.SIGINT, unix.SIGCHLD)

	if len(volumes) > 0 {
		err = setupServiceMounts(volumes)
	} else {
		err = setupMounts(s.rootfs, "/etc/hosts")
	}
	if err != nil {
		reason := err.Error()
		if !strings.HasPrefix(reason, "ROOTFS_MISSING") && !strings.HasPrefix(reason, "FOLDER_") {
			reason = "MOUNT_FAILED: " + reason
		}
		return fatal(4, reason)
	}
	logf("mounts ready under %s", s.rootfs)
	if err := clearRunMountRecords(s.vol); err != nil {
		return fatal(1, "MOUNT_RECORDS: "+err.Error())
	}
	s.loadCommands()
	sweepStop := make(chan struct{})
	defer close(sweepStop)
	go s.sweepLoop(sweepStop)

	ln, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: socket, Net: "unixpacket"})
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
		delete(s.servicePids, pid)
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
	if s.ingress != nil {
		s.ingress.close()
	}
	if s.service != nil {
		s.service.close()
	}
	n := s.signalAll(unix.SIGTERM)
	logf("stopping: SIGTERM sent to %d processes", n)
	if left := s.waitForOthers(stopGrace); left > 0 {
		logf("stopping: %d processes left after %d s: SIGKILL", left, int(stopGrace.Seconds()))
		s.signalAll(unix.SIGKILL)
		s.waitForOthers(stopKillWait)
	}
	m, err := readMounts(s.mountInfo)
	if err == nil {
		err = detachFuse(m, s.rootfs, unix.Unmount)
	}
	if err != nil {
		// Do not enter a global sync on a FUSE connection we could not detach.
		logf("could not detach all mounts before sync: %v", err)
		f, err := os.Open(s.vol)
		if err == nil {
			err = unix.Syncfs(int(f.Fd()))
			f.Close()
		}
		if err != nil {
			logf("syncing the sandbox volume: %v", err)
			return
		}
	} else {
		unix.Sync()
	}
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

type status struct {
	Mounts          []mountStatus   `json:"mounts"`
	State           string          `json:"state"`
	ProvenAfterMs   int64           `json:"provenAfterMs,omitempty"`
	ProbeTargets    []string        `json:"probeTargets"`
	LastReprobeAt   string          `json:"lastReprobeAt,omitempty"`
	Breaches        []breach        `json:"breaches"`
	CommandsRunning int             `json:"commandsRunning"`
	Commands        []commandStatus `json:"commands"`
	// Disk is the sandbox volume's used and total bytes (statfs), left out when statfs fails.
	Disk *diskUse `json:"disk,omitempty"`
	// Folders is what each kept folder of a hosted service uses of Disk, left out until it is known.
	Folders []folderUse `json:"folders,omitempty"`
	// LastIngressAt records the latest forwarded connection or stream activity on TCP 7421, split
	// by owner-authenticated versus public traffic.
	LastIngressAt *ingressActivity `json:"lastIngressAt,omitempty"`
	// Ingress reports the TCP 7421 preview forwarder's state once exposed.
	Ingress *ingressStatus `json:"ingress,omitempty"`
	// Service reports the supervised hosted service's state and health once configured.
	Service *serviceStatus `json:"service,omitempty"`
}

type diskUse struct {
	UsedBytes  uint64 `json:"usedBytes"`
	TotalBytes uint64 `json:"totalBytes"`
}

func (s *supervisor) acceptLoop(ln *net.UnixListener) {
	for {
		c, err := ln.AcceptUnix()
		if errors.Is(err, net.ErrClosed) {
			return
		}
		if err != nil {
			time.Sleep(100 * time.Millisecond)
			continue
		}
		go s.handle(c)
	}
}

func send(c *net.UnixConn, m control) {
	_, _ = c.Write(controlPacket(m))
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
		send(c, control{Error: "bad request: " + err.Error()})
		return
	}
	if req.Op != "tar-in" && req.Op != "tar-out" {
		closeFds(fds)
	}
	switch req.Op {
	case "status":
		send(c, control{Status: s.status()})
	case "df":
		d, err := statDf(s.vol)
		if err != nil {
			send(c, control{Error: err.Error()})
			return
		}
		send(c, control{Df: d})
	case "run":
		cmd, err := s.startCommand(req)
		if err != nil {
			send(c, control{Error: err.Error()})
			return
		}
		s.attach(c, cmd, 0)
	case "attach", "kill":
		cmd := s.lookup(req.ID)
		if cmd == nil {
			send(c, control{Error: fmt.Sprintf("no command %q in this sandbox", req.ID)})
			return
		}
		if req.Op == "attach" {
			s.attach(c, cmd, req.Offset)
			return
		}
		k := s.kill(cmd, killedByCtl)
		send(c, control{Kill: &k})
	case "tar-in", "tar-out":
		s.spawnWithFds(c, req, fds) // closes fds
	case "expose":
		res, err := s.expose(req)
		if err != nil {
			send(c, control{Error: err.Error()})
			return
		}
		send(c, control{Expose: res})
	case "unexpose":
		res, err := s.unexpose(req)
		if err != nil {
			send(c, control{Error: err.Error()})
			return
		}
		send(c, control{Unexpose: res})
	case "configure-service":
		s.handleConfigureService(c, req)
	case "service-logs":
		s.handleServiceLogs(c, req)
	default:
		send(c, control{Error: "unknown operation " + req.Op})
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
	cmds := s.commandStatuses()
	mounts := []mountStatus{}
	if m, err := readMounts(s.mountInfo); err == nil {
		mounts = mountedWorktrees(s.vol, s.rootfs, m, daemonAlive)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	runningCmds := max(len(s.running)-len(s.servicePids), 0)
	st := &status{Mounts: mounts, State: s.state, ProbeTargets: s.targets, Breaches: s.breaches, CommandsRunning: runningCmds, Commands: cmds}
	if st.Breaches == nil {
		st.Breaches = []breach{}
	}
	if d, err := statDf(s.vol); err == nil {
		st.Disk = &diskUse{UsedBytes: d.UsedBytes, TotalBytes: d.TotalBytes}
	}
	if s.provenAfter > 0 {
		st.ProvenAfterMs = s.provenAfter.Milliseconds()
	}
	if !s.lastReprobe.IsZero() {
		st.LastReprobeAt = s.lastReprobe.Format(time.RFC3339)
	}
	if s.ingress != nil {
		st.Ingress, st.LastIngressAt = s.ingress.snapshot()
	}
	if s.service != nil {
		st.Service = s.service.snapshot()
		if st.Disk != nil {
			st.Folders = s.folderUsage.read(filepath.Join(s.vol, dataDir), *st.Disk)
		}
	}
	return st
}

func (s *supervisor) expose(req ctlRequest) (*exposeResult, error) {
	if s.ingress == nil {
		return nil, errors.New("ingress forwarder is not initialized")
	}
	return s.ingress.expose(req.Port, req.EdgeKey)
}

func (s *supervisor) unexpose(req ctlRequest) (*unexposeResult, error) {
	if s.ingress == nil {
		return nil, errors.New("ingress forwarder is not initialized")
	}
	if s.service != nil {
		return s.service.unexposePort(req.Port, req.Release)
	}
	return s.ingress.unexpose(req.Port)
}

// spawnWithFds runs tar-in or tar-out in the sandbox with the caller's own stdin, stdout and stderr, and answers
// with its exit status. It owns fds: the helper keeps its own copies, and the supervisor's are closed once it has
// started, so the caller's stream ends when the helper's does.
func (s *supervisor) spawnWithFds(c *net.UnixConn, req ctlRequest, fds []int) {
	defer func() { closeFds(fds) }() // fds is cleared once the helper holds its own copies
	if len(fds) != 3 {
		send(c, control{Error: req.Op + " needs the caller's stdin, stdout and stderr"})
		return
	}
	if !filepath.IsAbs(req.Path) {
		send(c, control{Error: req.Op + " needs an absolute path in the sandbox"})
		return
	}
	if err := s.acceptingCommands(); err != nil {
		send(c, control{Error: err.Error()})
		return
	}
	mode := tarInArg
	if req.Op == "tar-out" {
		mode = tarOutArg
	}
	s.mu.Lock()
	// Under the lock, so the reaper cannot collect this pid before it is in the table.
	pid, err := syscall.ForkExec(s.exe, []string{"orbit-sandbox-init", mode, s.rootfs, req.Path}, &syscall.ProcAttr{
		Env:   commandEnv(nil),
		Files: []uintptr{uintptr(fds[0]), uintptr(fds[1]), uintptr(fds[2])},
		Sys:   &syscall.SysProcAttr{Setpgid: true},
	})
	if err != nil {
		s.mu.Unlock()
		send(c, control{Error: "starting " + req.Op + ": " + err.Error()})
		return
	}
	done := make(chan unix.WaitStatus, 1)
	s.running[pid] = done
	s.mu.Unlock()
	closeFds(fds)
	fds = nil

	ws := <-done
	e := &ended{At: time.Now().UTC().Format(time.RFC3339Nano)}
	switch {
	case ws.Exited():
		code := ws.ExitStatus()
		e.Code = &code
	case ws.Signaled():
		e.Signal = int(ws.Signal())
	}
	send(c, control{Exit: e})
}
