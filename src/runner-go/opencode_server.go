package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var (
	// openCodeServerStartTimeout bounds how long a session waits for its private
	// `opencode serve --hostname 127.0.0.1 --port 0` to announce a loopback URL
	// and answer an HTTP readiness probe before falling back cleanly to `opencode run --standalone`.
	openCodeServerStartTimeout = 15 * time.Second
	// openCodeServerIdleTimeout bounds how long an idle per-session private OpenCode 2
	// server stays warm between turns before being reaped.
	openCodeServerIdleTimeout = 5 * time.Minute
)

const openCodeServerUsername = "opencode"

// openCodeServerSpec is the immutable isolation configuration for one private OpenCode 2 server.
type openCodeServerSpec struct {
	BinPath     string
	ExecDir     string
	AgentName   string
	BaseEnv     []string
	Fingerprint string
}

// openCodeRunningServer owns one private `opencode serve --hostname 127.0.0.1 --port 0` child
// process scoped strictly to a single Orbit session supervisor.
type openCodeRunningServer struct {
	cmd         *exec.Cmd
	cancel      context.CancelFunc
	url         string
	password    string
	agentName   string
	fingerprint string
	exited      chan struct{}
	closeOnce   sync.Once
	// follower is the `run` that still waits for this server's background jobs (opencode_background.go).
	follower atomic.Pointer[openCodeFollower]
}

func (r *openCodeRunningServer) alive() bool {
	if r == nil {
		return false
	}
	select {
	case <-r.exited:
		return false
	default:
		return true
	}
}

func (r *openCodeRunningServer) stop() {
	if r == nil {
		return
	}
	r.closeOnce.Do(func() {
		// Taken off first, so that nothing `run` says about losing its server is shown.
		if f := r.follower.Swap(nil); f != nil {
			f.stop()
		}
		if r.cancel != nil {
			r.cancel()
		}
	})
	<-r.exited
}

// openCodeSessionServer supervises at most one private OpenCode 2 loopback server for a
// single Orbit session. It is never shared across sessions: each runOpenCodeSessionProcess
// allocates its own instance and closes it on exit.
type openCodeSessionServer struct {
	sessionID   string
	lifeCtx     context.Context
	lifeCancel  context.CancelFunc
	idleTimeout time.Duration

	mu        sync.Mutex
	closed    bool
	inUse     bool
	running   *openCodeRunningServer
	idleTimer *time.Timer
	idleGen   uint64
	startWG   sync.WaitGroup
}

func newOpenCodeSessionServer(parentCtx context.Context, sessionID string) *openCodeSessionServer {
	lifeCtx, lifeCancel := context.WithCancel(parentCtx)
	return &openCodeSessionServer{
		sessionID:   sessionID,
		lifeCtx:     lifeCtx,
		lifeCancel:  lifeCancel,
		idleTimeout: openCodeServerIdleTimeout,
	}
}

// reuseAgentName returns the agent name configured inside the currently alive private
// server, or "" when no server is running. Reusing the name lets turn 2+ build its
// config against the same agent id so an unchanged session keeps its warm server.
func (s *openCodeSessionServer) reuseAgentName() string {
	if s == nil {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.running == nil || !s.running.alive() {
		return ""
	}
	return s.running.agentName
}

// acquire returns a live private loopback server matching fingerprint, reusing the warm
// server on turn 2+ or starting a fresh one when none is alive or the session's config
// changed. Caller must always pair a non-nil return with release(running, keepWarm).
func (s *openCodeSessionServer) acquire(
	turnCtx context.Context,
	fingerprint string,
	prepareSpec func(reuseMismatch bool) (openCodeServerSpec, error),
) (*openCodeRunningServer, error) {
	if s == nil {
		return nil, errors.New("no session server supervisor")
	}
	s.mu.Lock()
	if s.closed || s.lifeCtx.Err() != nil {
		s.mu.Unlock()
		return nil, context.Canceled
	}
	s.stopIdleTimerLocked()
	s.idleGen++
	s.inUse = true

	if s.running != nil && s.running.alive() && s.running.fingerprint == fingerprint {
		running := s.running
		running.quietFollower(true)
		s.mu.Unlock()
		return running, nil
	}

	// Tear down any dead or stale server outside the mutex before starting a fresh one.
	old := s.running
	s.running = nil
	hadOld := old != nil
	s.startWG.Add(1)
	s.mu.Unlock()

	defer s.startWG.Done()

	if old != nil {
		old.stop()
	}

	spec, err := prepareSpec(hadOld)
	if err != nil {
		s.clearInUse()
		return nil, err
	}

	password, err := newOpenCodeServerPassword()
	if err != nil {
		s.clearInUse()
		return nil, err
	}

	started, err := startOpenCodeRunningServer(s.lifeCtx, turnCtx, s.sessionID, spec, password)
	if err != nil {
		s.clearInUse()
		return nil, err
	}

	s.mu.Lock()
	if s.closed || s.lifeCtx.Err() != nil {
		s.inUse = false
		s.mu.Unlock()
		started.stop()
		return nil, context.Canceled
	}
	s.running = started
	s.mu.Unlock()
	return started, nil
}

func (s *openCodeSessionServer) clearInUse() {
	s.mu.Lock()
	s.inUse = false
	s.mu.Unlock()
}

// release ends an active turn's lease on running. When keepWarm is false (interrupt,
// cancellation, or attach failure) the server is stopped and reaped immediately; when
// keepWarm is true the idle timer is armed so the server stays warm for turn 2+ and is
// reaped if the session goes quiet.
func (s *openCodeSessionServer) release(running *openCodeRunningServer, keepWarm bool) {
	if s == nil || running == nil {
		return
	}
	s.mu.Lock()
	s.inUse = false
	if !keepWarm || s.closed || s.lifeCtx.Err() != nil {
		s.stopIdleTimerLocked()
		s.idleGen++
		if s.running == running {
			s.running = nil
		}
		s.mu.Unlock()
		running.stop()
		return
	}
	if s.running != running {
		s.mu.Unlock()
		return
	}
	if !running.alive() {
		s.running = nil
		s.mu.Unlock()
		return
	}
	running.quietFollower(false)
	// A server with a follower still runs background jobs: its timer starts when they are over (followed).
	if running.follower.Load() == nil {
		s.armIdleTimerLocked(running)
	}
	s.mu.Unlock()
}

func (s *openCodeSessionServer) armIdleTimerLocked(running *openCodeRunningServer) {
	if s.idleTimeout > 0 {
		s.stopIdleTimerLocked()
		s.idleGen++
		gen := s.idleGen
		s.idleTimer = time.AfterFunc(s.idleTimeout, func() {
			s.evictIdle(running, gen)
		})
	}
}

func (s *openCodeSessionServer) evictIdle(target *openCodeRunningServer, gen uint64) {
	s.mu.Lock()
	if s.closed || s.inUse || s.idleGen != gen || s.running != target {
		s.mu.Unlock()
		return
	}
	s.running = nil
	s.idleTimer = nil
	s.mu.Unlock()
	target.stop()
}

// invalidate stops any currently running private server (e.g. after a permission or
// config reload) while leaving the supervisor open so the next turn starts a fresh one.
func (s *openCodeSessionServer) invalidate() {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.stopIdleTimerLocked()
	s.idleGen++
	old := s.running
	s.running = nil
	s.mu.Unlock()
	if old != nil {
		old.stop()
	}
}

// close permanently shuts down the session's private server supervisor, stopping any
// active or starting server and waiting until its process tree is fully reaped.
func (s *openCodeSessionServer) close() {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.closed = true
	s.stopIdleTimerLocked()
	s.idleGen++
	old := s.running
	s.running = nil
	cancelLife := s.lifeCancel
	s.mu.Unlock()

	if cancelLife != nil {
		cancelLife()
	}
	if old != nil {
		old.stop()
	}
	s.startWG.Wait()
}

func (s *openCodeSessionServer) stopIdleTimerLocked() {
	if s.idleTimer != nil {
		s.idleTimer.Stop()
		s.idleTimer = nil
	}
}

func newOpenCodeServerPassword() (string, error) {
	var secret [16]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return "", fmt.Errorf("generate OpenCode server password: %w", err)
	}
	return hex.EncodeToString(secret[:]), nil
}

// openCodeServerAuthEnv layers per-session Basic Auth credentials onto a cloned
// copy of baseEnv so neither the caller's slice nor --standalone fallback env is
// mutated. OpenCode 2.5+ reads OPENCODE_PASSWORD before OPENCODE_SERVER_PASSWORD
// (and strips both from spawned tool/MCP processes), so setting both prevents an
// ambient OPENCODE_PASSWORD from hijacking auth on either `opencode serve` or
// `opencode run --server=<url>`.
func openCodeServerAuthEnv(baseEnv []string, password string) []string {
	return replaceEnv(append([]string(nil), baseEnv...), map[string]string{
		"OPENCODE_PASSWORD":        password,
		"OPENCODE_SERVER_USERNAME": openCodeServerUsername,
		"OPENCODE_SERVER_PASSWORD": password,
	})
}

// openCodeLoopbackURL extracts and validates a loopback http://127.0.0.1:<port> URL
// announced by `opencode serve --hostname 127.0.0.1 --port 0`.
func openCodeLoopbackURL(line string) string {
	raw := openCode2ListenRe.FindString(line)
	if raw == "" {
		return ""
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "http" || parsed.Hostname() != "127.0.0.1" {
		return ""
	}
	port, err := strconv.Atoi(parsed.Port())
	if err != nil || port <= 0 || port > 65535 {
		return ""
	}
	return fmt.Sprintf("http://127.0.0.1:%d", port)
}

func startOpenCodeRunningServer(
	lifeCtx context.Context,
	turnCtx context.Context,
	sessionID string,
	spec openCodeServerSpec,
	password string,
) (*openCodeRunningServer, error) {
	procCtx, cancel := context.WithCancel(lifeCtx)
	cmd := engineCommandContext(procCtx, spec.BinPath, "serve", "--hostname", "127.0.0.1", "--port", "0")
	cmd.Dir = spec.ExecDir
	cmd.Env = openCodeServerAuthEnv(spec.BaseEnv, password)
	configureSessionProcessTree(cmd)

	stdoutR, stdoutW, err := os.Pipe()
	if err != nil {
		cancel()
		return nil, fmt.Errorf("create opencode serve stdout pipe: %w", err)
	}
	stderrR, stderrW, err := os.Pipe()
	if err != nil {
		_ = stdoutR.Close()
		_ = stdoutW.Close()
		cancel()
		return nil, fmt.Errorf("create opencode serve stderr pipe: %w", err)
	}
	cmd.Stdout = stdoutW
	cmd.Stderr = stderrW

	err = startSessionEngine(cmd, sessionID)
	_ = stdoutW.Close()
	_ = stderrW.Close()
	if err != nil {
		_ = stdoutR.Close()
		_ = stderrR.Close()
		cancel()
		return nil, fmt.Errorf("start opencode serve: %w", err)
	}

	listeningCh := make(chan string, 1)
	var stderrMu sync.Mutex
	var stderrTail []string
	var ioWG sync.WaitGroup

	scanPipe := func(r *os.File, captureTail bool) {
		defer ioWG.Done()
		reader := bufio.NewReaderSize(r, 64*1024)
		for {
			line, readErr := reader.ReadString('\n')
			if line != "" {
				clean := strings.TrimSpace(stripANSI(line))
				if listenURL := openCodeLoopbackURL(clean); listenURL != "" {
					select {
					case listeningCh <- listenURL:
					default:
					}
				}
				if captureTail && clean != "" {
					stderrMu.Lock()
					if len(stderrTail) < 12 {
						stderrTail = append(stderrTail, clean)
					}
					stderrMu.Unlock()
				}
			}
			if readErr != nil {
				if readErr != io.EOF {
					return
				}
				return
			}
		}
	}

	ioWG.Add(2)
	go scanPipe(stdoutR, false)
	go scanPipe(stderrR, true)

	srv := &openCodeRunningServer{
		cmd:         cmd,
		cancel:      cancel,
		password:    password,
		agentName:   spec.AgentName,
		fingerprint: spec.Fingerprint,
		exited:      make(chan struct{}),
	}

	go func() {
		_ = waitSessionProcessTree(cmd)
		ioDone := make(chan struct{})
		go func() {
			ioWG.Wait()
			close(ioDone)
		}()
		select {
		case <-ioDone:
		case <-time.After(500 * time.Millisecond):
			_ = stdoutR.Close()
			_ = stderrR.Close()
			<-ioDone
		}
		_ = stdoutR.Close()
		_ = stderrR.Close()
		close(srv.exited)
	}()

	startTimer := time.NewTimer(openCodeServerStartTimeout)
	defer startTimer.Stop()

	select {
	case listenURL := <-listeningCh:
		srv.url = listenURL
		probeCtx, cancelProbe := context.WithCancel(lifeCtx)
		defer cancelProbe()
		ready := make(chan error, 1)
		go func() {
			ready <- probeOpenCodeReadiness(probeCtx, listenURL, password)
		}()

		select {
		case err = <-ready:
			if err == nil {
				return srv, nil
			}
		case <-startTimer.C:
			err = fmt.Errorf("opencode serve /api/info not ready within %s", openCodeServerStartTimeout)
		case <-turnCtx.Done():
			err = turnCtx.Err()
		case <-lifeCtx.Done():
			err = lifeCtx.Err()
		case <-srv.exited:
			err = errors.New("opencode serve exited before HTTP readiness")
		}
		cancelProbe()
		srv.stop()
		return nil, err
	case <-srv.exited:
		stderrMu.Lock()
		tail := strings.Join(stderrTail, " | ")
		stderrMu.Unlock()
		if tail != "" {
			return nil, fmt.Errorf("opencode serve exited before listening: %s", tail)
		}
		return nil, errors.New("opencode serve exited before listening")
	case <-startTimer.C:
		srv.stop()
		return nil, fmt.Errorf("opencode serve did not listen within %s", openCodeServerStartTimeout)
	case <-turnCtx.Done():
		srv.stop()
		return nil, turnCtx.Err()
	case <-lifeCtx.Done():
		srv.stop()
		return nil, lifeCtx.Err()
	}
}

// probeOpenCodeReadiness waits for the authenticated router to answer on loopback.
func probeOpenCodeReadiness(ctx context.Context, listenURL, password string) error {
	client := &http.Client{
		Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, listenURL+"/api/info", nil)
		if err == nil {
			req.SetBasicAuth(openCodeServerUsername, password)
			resp, err := client.Do(req)
			if err == nil {
				_, readErr := io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
				switch resp.StatusCode {
				case http.StatusOK, http.StatusNotFound:
					// OpenCode 2.3/2.4 did not have /api/info.
					if readErr == nil {
						return nil
					}
				case http.StatusServiceUnavailable:
					// The router is listening, but boot is still in progress.
				default:
					return fmt.Errorf("opencode serve /api/info returned HTTP %d", resp.StatusCode)
				}
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// openCodeServerFingerprint hashes every input that determines a private OpenCode 2
// server's behavior and isolation boundary: binary identity, execDir, scratchDir,
// permission mode, file-backed prompts, denied workspace symlinks, and the full
// resolved environment (which carries XDG_CONFIG_HOME, OPENCODE_CONFIG_CONTENT,
// OPENCODE_DISABLE_PROJECT_CONFIG, and all provider/Orbit env vars).
func openCodeServerFingerprint(binPath, execDir, scratchDir string, job *ClaimedSession, escaping []string, baseEnv []string) string {
	h := sha256.New()
	writePart := func(label, value string) {
		_, _ = io.WriteString(h, label)
		_, _ = io.WriteString(h, "=")
		_, _ = io.WriteString(h, value)
		_, _ = io.WriteString(h, "\x00")
	}
	writePart("bin", binPath)
	if info, err := os.Stat(binPath); err == nil {
		writePart("binStat", fmt.Sprintf("%d|%d", info.Size(), info.ModTime().UnixNano()))
	}
	writePart("execDir", execDir)
	writePart("scratchDir", scratchDir)
	writePart("permissionMode", strings.TrimSpace(job.Agent.PermissionMode))
	writePart("systemPrompt", job.Agent.SystemPrompt)
	writePart("appendPrompt", job.appendSystemPrompt())
	writePart("escaping", strings.Join(escaping, "\n"))

	sortedEnv := append([]string(nil), baseEnv...)
	sort.Strings(sortedEnv)
	for _, kv := range sortedEnv {
		writePart("env", kv)
	}
	return hex.EncodeToString(h.Sum(nil))
}
