package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// Hosted service supervisor (docs/cloud-services-design.md §3.4, §4.2, Milestone S2).
//
// After proveEgress succeeds, ctl configure-service streams a serviceConfig (command, port,
// healthPath, environment, secrets, optional edgeKey) over stdin into PID 1. Secrets live
// strictly in PID 1's non-dumpable memory and the child's environment — they are never written
// to the volume or Pod spec, and child stdout/stderr are scrubbed by streamRedactor before
// hitting the 64 MiB rotated ring files outside the chroot.

const (
	maxServiceConfigBytes     = 1 << 20 // 1 MiB max stdin spec for configure-service
	serviceBackoffInitial     = 1 * time.Second
	serviceBackoffMax         = 60 * time.Second
	serviceBackoffResetAfter  = 60 * time.Second
	serviceHealthInterval     = 1 * time.Second
	serviceHealthTimeout      = 1 * time.Second
	serviceStopGrace          = 5 * time.Second
	serviceKillWait           = 5 * time.Second
	serviceOutputDrainTimeout = time.Second
)

type serviceConfig struct {
	Release     string            `json:"release,omitempty"`
	Command     []string          `json:"command"`
	Cwd         string            `json:"cwd,omitempty"`
	Port        int               `json:"port"`
	HealthPath  string            `json:"healthPath,omitempty"`
	Environment map[string]string `json:"environment,omitempty"`
	Env         []string          `json:"env,omitempty"`
	Secrets     map[string]string `json:"secrets,omitempty"`
	EdgeKey     string            `json:"edgeKey,omitempty"`
}

type configureServiceResult struct {
	Port       int           `json:"port"`
	HealthPath string        `json:"healthPath,omitempty"`
	State      string        `json:"state"`
	Ingress    *exposeResult `json:"ingress,omitempty"`
	// Roots are the release root filesystems on the volume.
	Roots []string `json:"roots,omitempty"`
}

type serviceExit struct {
	Code   *int   `json:"code,omitempty"`
	Signal int    `json:"signal,omitempty"`
	At     string `json:"at"`
}

type serviceStatus struct {
	Configured          bool         `json:"configured"`
	State               string       `json:"state"` // starting, running, backoff, stopped
	Pid                 int          `json:"pid,omitempty"`
	Port                int          `json:"port"`
	HealthPath          string       `json:"healthPath,omitempty"`
	Health              string       `json:"health"` // starting, healthy, unhealthy
	HealthDetail        string       `json:"healthDetail,omitempty"`
	LastHealthCheckAt   string       `json:"lastHealthCheckAt,omitempty"`
	HealthySince        string       `json:"healthySince,omitempty"`
	StartedAt           string       `json:"startedAt,omitempty"`
	Restarts            int          `json:"restarts"`
	ConsecutiveFailures int          `json:"consecutiveFailures"`
	BackoffMs           int64        `json:"backoffMs,omitempty"`
	NextRestartAt       string       `json:"nextRestartAt,omitempty"`
	LastExit            *serviceExit `json:"lastExit,omitempty"`
	LogBytes            int64        `json:"logBytes"`
	LogOldestOffset     int64        `json:"logOldestOffset"`
	LogEndOffset        int64        `json:"logEndOffset"`
}

type serviceManager struct {
	sup    *supervisor
	logDir string

	// Tunable hooks/durations (production defaults set in newServiceManager; tests shorten them).
	logCap            int64
	logSegSize        int64
	backoffInitial    time.Duration
	backoffMax        time.Duration
	backoffResetAfter time.Duration
	healthInterval    time.Duration
	healthTimeout     time.Duration
	stopGrace         time.Duration
	drainTimeout      time.Duration
	now               func() time.Time
	onBackoff         func(delay time.Duration) // optional test observer

	opMu sync.Mutex // serializes configure/close transitions

	mu                  sync.Mutex
	release             string
	configured          bool
	closed              bool
	state               string
	pid                 int
	port                int
	healthPath          string
	health              string
	healthDetail        string
	lastHealthCheckAt   time.Time
	healthySince        time.Time
	startedAt           time.Time
	restarts            int
	consecutiveFailures int
	backoffMs           int64
	nextRestartAt       time.Time
	lastExit            *serviceExit

	cancel  context.CancelFunc
	loopEnd chan struct{}
	ring    *serviceLogRing
}

func newServiceManager(sup *supervisor) *serviceManager {
	return &serviceManager{
		sup:               sup,
		logDir:            filepath.Join(sup.vol, "orbit", "service-logs"),
		logCap:            defaultServiceLogCap,
		backoffInitial:    serviceBackoffInitial,
		backoffMax:        serviceBackoffMax,
		backoffResetAfter: serviceBackoffResetAfter,
		healthInterval:    serviceHealthInterval,
		healthTimeout:     serviceHealthTimeout,
		stopGrace:         serviceStopGrace,
		drainTimeout:      serviceOutputDrainTimeout,
		now:               time.Now,
	}
}

func validateServiceConfig(cfg *serviceConfig) error {
	if len(cfg.Command) == 0 || strings.TrimSpace(cfg.Command[0]) == "" {
		return errors.New("configure-service needs a command")
	}
	if cfg.Cwd != "" && !filepath.IsAbs(cfg.Cwd) {
		return errors.New("the working directory must be an absolute path")
	}
	if cfg.Port < 1 || cfg.Port > 65535 {
		return fmt.Errorf("invalid port %d: must be 1..65535", cfg.Port)
	}
	if cfg.Port == ingressPort {
		return fmt.Errorf("port %d is reserved for the ingress forwarder", ingressPort)
	}
	if cfg.HealthPath != "" {
		if !strings.HasPrefix(cfg.HealthPath, "/") {
			return errors.New("healthPath must start with /")
		}
		if strings.ContainsAny(cfg.HealthPath, " \t\r\n") {
			return errors.New("healthPath must not contain whitespace")
		}
	}
	for _, kv := range cfg.Env {
		k, v, ok := strings.Cut(kv, "=")
		if !ok || k == "" || strings.ContainsRune(k, '\x00') || strings.ContainsRune(v, '\x00') {
			return errors.New("invalid env entry: expected KEY=VALUE without NUL bytes")
		}
	}
	for k, v := range cfg.Environment {
		if k == "" || strings.ContainsAny(k, "=\x00") || strings.ContainsRune(v, '\x00') {
			return errors.New("invalid environment variable name or value")
		}
	}
	for k, v := range cfg.Secrets {
		if k == "" || strings.ContainsAny(k, "=\x00") || strings.ContainsRune(v, '\x00') {
			return errors.New("invalid secret name or value")
		}
	}
	return nil
}

// buildServiceEnv merges image Env, service Environment, and in-memory Secrets with
// Secrets taking highest precedence, then applies commandEnv for HOME and default PATH.
func buildServiceEnv(envList []string, environment, secrets map[string]string) []string {
	merged := map[string]string{}
	for _, kv := range envList {
		if k, v, ok := strings.Cut(kv, "="); ok && k != "" {
			merged[k] = v
		}
	}
	for k, v := range environment {
		merged[k] = v
	}
	for k, v := range secrets {
		merged[k] = v
	}
	keys := make([]string, 0, len(merged))
	for k := range merged {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]string, 0, len(keys))
	for _, k := range keys {
		out = append(out, k+"="+merged[k])
	}
	return commandEnv(out)
}

func nextBackoffDelay(prev, initial, max time.Duration) time.Duration {
	if initial <= 0 {
		initial = serviceBackoffInitial
	}
	if max < initial {
		max = initial
	}
	if prev <= 0 {
		return initial
	}
	if prev >= max/2 {
		return max
	}
	return prev * 2
}

func (m *serviceManager) ensureRingLocked() (*serviceLogRing, error) {
	if m.ring != nil {
		return m.ring, nil
	}
	ring, err := openServiceLogRing(m.logDir, m.logCap, m.logSegSize)
	if err != nil {
		return nil, err
	}
	m.ring = ring
	return ring, nil
}

func (m *serviceManager) configure(cfg serviceConfig) (*configureServiceResult, error) {
	if err := m.sup.acceptingCommands(); err != nil {
		return nil, err
	}
	if err := validateServiceConfig(&cfg); err != nil {
		return nil, err
	}
	// Keep PID 1 non-dumpable before storing any secrets in memory.
	if err := unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0); err != nil {
		return nil, fmt.Errorf("marking supervisor non-dumpable: %w", err)
	}

	m.opMu.Lock()
	defer m.opMu.Unlock()

	if err := m.sup.acceptingCommands(); err != nil {
		return nil, err
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, errors.New("the sandbox is stopping")
	}
	alreadyConfigured := cfg.Release != "" && m.release == cfg.Release
	oldPort := m.port
	m.mu.Unlock()

	// Allow the TCP 7421 ingress forwarder for the service port before launching.
	var ingressRes *exposeResult
	if m.sup.ingress != nil {
		if strings.TrimSpace(cfg.EdgeKey) != "" || m.sup.ingress.hasEdgeKey() {
			res, err := m.sup.ingress.expose(cfg.Port, cfg.EdgeKey)
			if err != nil {
				return nil, err
			}
			ingressRes = res
		} else {
			if err := m.sup.ingress.allowPort(cfg.Port); err != nil {
				return nil, err
			}
		}
	}

	if alreadyConfigured {
		return &configureServiceResult{Port: cfg.Port, HealthPath: cfg.HealthPath, State: "starting", Ingress: ingressRes}, nil
	}

	// Open the rotated ring log directory outside the chroot.
	m.mu.Lock()
	ring, err := m.ensureRingLocked()
	m.mu.Unlock()
	if err != nil {
		return nil, err
	}

	// Stop any previously configured service loop before starting the new one.
	m.stopLoopLocked()

	if oldPort != 0 && oldPort != cfg.Port && m.sup.ingress != nil {
		_, _ = m.sup.ingress.unexpose(oldPort)
	}

	cwd := cfg.Cwd
	if cwd == "" {
		cwd = "/"
	}
	argv := append([]string(nil), cfg.Command...)
	env := buildServiceEnv(cfg.Env, cfg.Environment, cfg.Secrets)
	matcher := newSecretMatcher(cfg.Secrets)

	ctx, cancel := context.WithCancel(context.Background())
	loopEnd := make(chan struct{})

	m.mu.Lock()
	m.release = cfg.Release
	m.configured = true
	m.state = "starting"
	m.pid = 0
	m.port = cfg.Port
	m.healthPath = cfg.HealthPath
	m.health = "starting"
	m.healthDetail = ""
	m.lastHealthCheckAt = time.Time{}
	m.healthySince = time.Time{}
	m.startedAt = time.Time{}
	m.restarts = 0
	m.consecutiveFailures = 0
	m.backoffMs = 0
	m.nextRestartAt = time.Time{}
	m.lastExit = nil
	m.cancel = cancel
	m.loopEnd = loopEnd
	m.mu.Unlock()

	go m.runLoop(ctx, loopEnd, argv, cwd, cfg.Port, cfg.HealthPath, env, matcher, ring)

	return &configureServiceResult{
		Port:       cfg.Port,
		HealthPath: cfg.HealthPath,
		State:      "starting",
		Ingress:    ingressRes,
	}, nil
}

func (m *serviceManager) stopLoopLocked() {
	m.mu.Lock()
	cancel := m.cancel
	loopEnd := m.loopEnd
	m.cancel = nil
	m.loopEnd = nil
	m.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if loopEnd != nil {
		<-loopEnd
	}
}

func (m *serviceManager) close() {
	m.opMu.Lock()
	defer m.opMu.Unlock()

	m.mu.Lock()
	m.closed = true
	m.mu.Unlock()

	m.stopLoopLocked()

	m.mu.Lock()
	ring := m.ring
	m.ring = nil
	m.mu.Unlock()
	if ring != nil {
		_ = ring.Close()
	}
}

func (m *serviceManager) snapshot() *serviceStatus {
	m.mu.Lock()
	if !m.configured {
		m.mu.Unlock()
		return nil
	}
	st := &serviceStatus{
		Configured:          true,
		State:               m.state,
		Pid:                 m.pid,
		Port:                m.port,
		HealthPath:          m.healthPath,
		Health:              m.health,
		HealthDetail:        m.healthDetail,
		Restarts:            m.restarts,
		ConsecutiveFailures: m.consecutiveFailures,
		BackoffMs:           m.backoffMs,
	}
	if !m.lastHealthCheckAt.IsZero() {
		st.LastHealthCheckAt = m.lastHealthCheckAt.UTC().Format(time.RFC3339Nano)
	}
	if !m.healthySince.IsZero() {
		st.HealthySince = m.healthySince.UTC().Format(time.RFC3339Nano)
	}
	if !m.startedAt.IsZero() {
		st.StartedAt = m.startedAt.UTC().Format(time.RFC3339Nano)
	}
	if !m.nextRestartAt.IsZero() {
		st.NextRestartAt = m.nextRestartAt.UTC().Format(time.RFC3339Nano)
	}
	if m.lastExit != nil {
		cp := *m.lastExit
		if m.lastExit.Code != nil {
			code := *m.lastExit.Code
			cp.Code = &code
		}
		st.LastExit = &cp
	}
	ring := m.ring
	m.mu.Unlock()

	if ring != nil {
		st.LogBytes, st.LogOldestOffset, st.LogEndOffset = ring.stats()
	}
	return st
}

func (m *serviceManager) readLogs(req serviceLogsRequest) ([]byte, serviceLogsResult, error) {
	m.mu.Lock()
	ring := m.ring
	m.mu.Unlock()
	if ring == nil {
		// If no service has been configured yet in this run, check whether rotated files
		// already exist on disk (e.g. from an earlier run) without creating an empty dir.
		if _, err := os.Stat(m.logDir); os.IsNotExist(err) {
			return nil, serviceLogsResult{}, nil
		}
		m.mu.Lock()
		var err error
		ring, err = m.ensureRingLocked()
		m.mu.Unlock()
		if err != nil {
			return nil, serviceLogsResult{}, err
		}
	}
	return ring.Read(req)
}

func (m *serviceManager) runLoop(
	ctx context.Context,
	loopEnd chan struct{},
	argv []string,
	cwd string,
	port int,
	healthPath string,
	env []string,
	matcher *secretMatcher,
	ring *serviceLogRing,
) {
	defer close(loopEnd)

	backoff := m.backoffInitial
	if backoff <= 0 {
		backoff = serviceBackoffInitial
	}

	for {
		if ctx.Err() != nil {
			m.markStopped("service stopped")
			return
		}

		spawnAt := m.now().UTC()
		pid, exitCh, readers, err := m.spawnChild(argv, cwd, env)
		if err != nil {
			if ctx.Err() != nil {
				m.markStopped("service stopped")
				return
			}
			delay := backoff
			backoff = nextBackoffDelay(backoff, m.backoffInitial, m.backoffMax)
			m.recordBackoff(nil, delay, "spawn failed: "+err.Error())
			if !m.waitBackoff(ctx, delay) {
				m.markStopped("service stopped")
				return
			}
			continue
		}

		m.mu.Lock()
		m.state = "running"
		m.pid = pid
		m.startedAt = spawnAt
		m.health = "starting"
		m.healthDetail = ""
		m.healthySince = time.Time{}
		m.backoffMs = 0
		m.nextRestartAt = time.Time{}
		m.mu.Unlock()

		// Stream stdout and stderr independently through exact-value redactors into the ring.
		var pumps sync.WaitGroup
		for _, r := range readers {
			pumps.Add(1)
			go func(pipeR *os.File) {
				defer pumps.Done()
				red := newStreamRedactor(matcher, ring)
				buf := make([]byte, maxChunk)
				for {
					n, rerr := pipeR.Read(buf)
					if n > 0 {
						_, _ = red.Write(buf[:n])
					}
					if rerr != nil {
						_ = red.Flush()
						return
					}
				}
			}(r)
		}

		// Probe 127.0.0.1:<port> by HTTP path or TCP while this child instance is alive.
		probeCtx, probeCancel := context.WithCancel(ctx)
		var probeWg sync.WaitGroup
		probeWg.Add(1)
		go func() {
			defer probeWg.Done()
			m.probeLoop(probeCtx, port, healthPath)
		}()

		var ws unix.WaitStatus
		stoppedByCtx := false
		select {
		case ws = <-exitCh:
			probeCancel()
			probeWg.Wait()
			// Kill any orphaned descendants left in the child's process group so they cannot
			// keep holding the service port or log pipes across the restart.
			m.killGroup(pid)
		case <-ctx.Done():
			stoppedByCtx = true
			probeCancel()
			probeWg.Wait()
			ws = m.terminateChild(pid, exitCh)
		}

		// Drain remaining bytes from the pipes and flush both redactors.
		drained := make(chan struct{})
		go func() {
			pumps.Wait()
			close(drained)
		}()
		drainWait := m.drainTimeout
		if drainWait <= 0 {
			drainWait = serviceOutputDrainTimeout
		}
		select {
		case <-drained:
		case <-time.After(drainWait):
		}
		for _, r := range readers {
			_ = r.Close()
		}
		<-drained

		ex := buildServiceExit(ws, m.now().UTC())
		if stoppedByCtx || ctx.Err() != nil {
			m.mu.Lock()
			m.lastExit = ex
			m.mu.Unlock()
			m.markStopped("service stopped")
			return
		}

		uptime := m.now().UTC().Sub(spawnAt)
		resetAfter := m.backoffResetAfter
		if resetAfter <= 0 {
			resetAfter = serviceBackoffResetAfter
		}
		var delay time.Duration
		if uptime >= resetAfter {
			m.mu.Lock()
			m.consecutiveFailures = 0
			m.mu.Unlock()
			delay = m.backoffInitial
			if delay <= 0 {
				delay = serviceBackoffInitial
			}
			backoff = nextBackoffDelay(delay, m.backoffInitial, m.backoffMax)
		} else {
			delay = backoff
			backoff = nextBackoffDelay(backoff, m.backoffInitial, m.backoffMax)
		}

		m.recordBackoff(ex, delay, "process exited")
		if !m.waitBackoff(ctx, delay) {
			m.markStopped("service stopped")
			return
		}
	}
}

func (m *serviceManager) spawnChild(argv []string, cwd string, env []string) (int, chan unix.WaitStatus, []*os.File, error) {
	devNull, err := os.OpenFile(os.DevNull, os.O_RDONLY, 0)
	if err != nil {
		return 0, nil, nil, err
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		_ = devNull.Close()
		return 0, nil, nil, err
	}
	errR, errW, err := os.Pipe()
	if err != nil {
		_ = devNull.Close()
		_ = outR.Close()
		_ = outW.Close()
		return 0, nil, nil, err
	}

	path, execArgv, dir := m.sup.exe, append([]string{"orbit-sandbox-init", execHelperArg, m.sup.rootfs, cwd, "--"}, argv...), ""
	if m.sup.direct {
		path, execArgv, dir = "/usr/bin/env", append([]string{"env", "--"}, argv...), cwd
	}

	done := make(chan unix.WaitStatus, 1)
	m.sup.mu.Lock()
	pid, err := syscall.ForkExec(path, execArgv, &syscall.ProcAttr{
		Dir:   dir,
		Env:   env,
		Files: []uintptr{devNull.Fd(), outW.Fd(), errW.Fd()},
		Sys:   &syscall.SysProcAttr{Setpgid: true},
	})
	if err != nil {
		m.sup.mu.Unlock()
		_ = devNull.Close()
		_ = outR.Close()
		_ = outW.Close()
		_ = errR.Close()
		_ = errW.Close()
		return 0, nil, nil, err
	}
	m.sup.running[pid] = done
	m.sup.mu.Unlock()

	_ = devNull.Close()
	_ = outW.Close()
	_ = errW.Close()
	return pid, done, []*os.File{outR, errR}, nil
}

func (m *serviceManager) terminateChild(pid int, exitCh chan unix.WaitStatus) unix.WaitStatus {
	_ = unix.Kill(-pid, unix.SIGTERM)
	for _, p := range groupAndDescendants(pid) {
		_ = unix.Kill(p, unix.SIGTERM)
	}
	grace := m.stopGrace
	if grace <= 0 {
		grace = serviceStopGrace
	}
	select {
	case ws := <-exitCh:
		m.killGroup(pid)
		return ws
	case <-time.After(grace):
	}
	m.killGroup(pid)
	select {
	case ws := <-exitCh:
		return ws
	case <-time.After(serviceKillWait):
		return 0
	}
}

func (m *serviceManager) killGroup(pgid int) {
	if pgid <= 0 {
		return
	}
	deadline := time.Now().Add(serviceKillWait)
	for {
		targets := groupAndDescendants(pgid)
		if len(targets) == 0 {
			return
		}
		if time.Now().After(deadline) {
			return
		}
		_ = unix.Kill(-pgid, unix.SIGKILL)
		for _, p := range targets {
			_ = unix.Kill(p, unix.SIGKILL)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func buildServiceExit(ws unix.WaitStatus, at time.Time) *serviceExit {
	ex := &serviceExit{At: at.Format(time.RFC3339Nano)}
	switch {
	case ws.Exited():
		code := ws.ExitStatus()
		ex.Code = &code
	case ws.Signaled():
		ex.Signal = int(ws.Signal())
	}
	return ex
}

func (m *serviceManager) recordBackoff(ex *serviceExit, delay time.Duration, detail string) {
	now := m.now().UTC()
	m.mu.Lock()
	m.state = "backoff"
	m.pid = 0
	m.health = "unhealthy"
	m.healthDetail = detail
	m.healthySince = time.Time{}
	m.restarts++
	m.consecutiveFailures++
	m.backoffMs = delay.Milliseconds()
	m.nextRestartAt = now.Add(delay)
	if ex != nil {
		m.lastExit = ex
	}
	m.mu.Unlock()
}

func (m *serviceManager) waitBackoff(ctx context.Context, delay time.Duration) bool {
	if m.onBackoff != nil {
		m.onBackoff(delay)
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (m *serviceManager) markStopped(detail string) {
	m.mu.Lock()
	m.state = "stopped"
	m.pid = 0
	m.health = "unhealthy"
	m.healthDetail = detail
	m.healthySince = time.Time{}
	m.backoffMs = 0
	m.nextRestartAt = time.Time{}
	m.mu.Unlock()
}

func (m *serviceManager) probeLoop(ctx context.Context, port int, healthPath string) {
	interval := m.healthInterval
	if interval <= 0 {
		interval = serviceHealthInterval
	}
	timeout := m.healthTimeout
	if timeout <= 0 {
		timeout = serviceHealthTimeout
	}
	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			DisableKeepAlives: true,
		},
		// Never follow redirects off 127.0.0.1:<port>.
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	defer client.CloseIdleConnections()

	runOne := func() {
		if ctx.Err() != nil {
			return
		}
		ok, detail := probeServiceOnce(ctx, client, port, healthPath, timeout)
		if ctx.Err() != nil {
			return
		}
		now := m.now().UTC()
		m.mu.Lock()
		m.lastHealthCheckAt = now
		if ok {
			if m.health != "healthy" {
				m.healthySince = now
			}
			m.health = "healthy"
			m.healthDetail = detail
		} else {
			m.health = "unhealthy"
			m.healthDetail = detail
			m.healthySince = time.Time{}
		}
		m.mu.Unlock()
	}

	runOne()
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			runOne()
		}
	}
}

func probeServiceOnce(ctx context.Context, client *http.Client, port int, healthPath string, timeout time.Duration) (bool, string) {
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	if healthPath == "" {
		d := net.Dialer{Timeout: timeout}
		c, err := d.DialContext(ctx, "tcp", addr)
		if err != nil {
			return false, "tcp probe failed: " + err.Error()
		}
		_ = c.Close()
		return true, "tcp ok"
	}

	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, "http://"+addr+healthPath, nil)
	if err != nil {
		return false, "http probe failed: " + err.Error()
	}
	resp, err := client.Do(req)
	if err != nil {
		return false, "http probe failed: " + err.Error()
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return true, fmt.Sprintf("http %d", resp.StatusCode)
	}
	return false, fmt.Sprintf("http %d", resp.StatusCode)
}

// handleConfigureService reads the JSON serviceConfig streamed from ctl configure-service over
// kindStdin packets and starts (or reconfigures) the hosted service supervisor.
func (s *supervisor) handleConfigureService(c *net.UnixConn, req ctlRequest) {
	if s.service == nil {
		send(c, control{Error: "service supervisor is not initialized"})
		return
	}
	var payload bytes.Buffer
	buf := make([]byte, maxRequest)
	for {
		n, err := c.Read(buf)
		if err != nil || n == 0 {
			clear(payload.Bytes())
			send(c, control{Error: "configure-service input ended unexpectedly"})
			return
		}
		if buf[0] != kindStdin {
			clear(payload.Bytes())
			send(c, control{Error: "configure-service expected stdin payload"})
			return
		}
		chunk := buf[1:n]
		if len(chunk) == 0 {
			break
		}
		if payload.Len()+len(chunk) > maxServiceConfigBytes {
			clear(payload.Bytes())
			send(c, control{Error: "configure-service payload exceeds 1 MiB limit"})
			return
		}
		payload.Write(chunk)
	}

	raw := payload.Bytes()
	var cfg serviceConfig
	err := json.Unmarshal(raw, &cfg)
	clear(raw)
	if err != nil {
		send(c, control{Error: "bad configure-service JSON: " + err.Error()})
		return
	}
	if strings.TrimSpace(req.EdgeKey) != "" && strings.TrimSpace(cfg.EdgeKey) == "" {
		cfg.EdgeKey = req.EdgeKey
	}

	res, err := s.service.configure(cfg)
	if err != nil {
		send(c, control{Error: err.Error()})
		return
	}
	if s.volume != nil {
		res.Roots = s.volume.roots()
	}
	if cfg.Release != "" {
		// A retry of the same release polls the same process, including after an ambiguous exec result.
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			if st := s.service.snapshot(); st != nil && st.Health == "healthy" {
				res.State = "healthy"
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	send(c, control{ConfigureService: res})
}

// handleServiceLogs streams the requested slice of redacted ring log bytes as kindStdout packets,
// followed by a kindControl metadata packet.
func (s *supervisor) handleServiceLogs(c *net.UnixConn, req ctlRequest) {
	if s.service == nil {
		send(c, control{Error: "service supervisor is not initialized"})
		return
	}
	var lreq serviceLogsRequest
	if req.ServiceLogs != nil {
		lreq = *req.ServiceLogs
	}
	data, meta, err := s.service.readLogs(lreq)
	if err != nil {
		send(c, control{Error: err.Error()})
		return
	}
	for len(data) > 0 {
		n := len(data)
		if n > maxChunk {
			n = maxChunk
		}
		pkt := make([]byte, 1+n)
		pkt[0] = kindStdout
		copy(pkt[1:], data[:n])
		if _, err := c.Write(pkt); err != nil {
			return
		}
		data = data[n:]
	}
	send(c, control{ServiceLogs: &meta})
}
