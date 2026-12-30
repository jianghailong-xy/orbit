package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The door an agent's background job comes in through. `orbit mcp` is a child of
// the engine, so anything IT spawns dies with the engine — which is the bug. So
// the MCP server does not spawn: it asks the runner, over a unix socket in the
// session's own scratch dir, and the runner spawns and keeps the process.
//
// The socket is per session run and lives as long as the session, not the
// engine: an engine that restarts leaves its jobs running, and the agent finds
// them again through the same socket with the same ids.

const (
	bgSocketProtocolVersion = 1
	// Past any command line, because owner_wait carries a whole tool call: a batch of tasks can run to
	// hundreds of kilobytes, and it used to reach the hosted job through a file nothing here read.
	bgSocketRequestCap = 8 * 1024 * 1024
	bgSocketTimeout    = 30 * time.Second
	// A unix socket path is bounded by sun_path — 108 bytes on Linux, 104 on
	// macOS, and a bind that exceeds it fails with a message about nothing in
	// particular. Refuse early and say which path was too long.
	bgSocketPathCap = 100
)

// bgTransportUnavailable is the error code the agent-facing tools report when
// they cannot reach the runner. Deliberately not a fallback to the engine's own
// background shell: an agent that thinks it has a runner-hosted job and actually
// has an engine child is worse off than one told plainly that this did not work.
const bgTransportUnavailable = "BG_TRANSPORT_UNAVAILABLE"

func bgSocketPath(sessionID string) string { return filepath.Join(runDir(sessionID), "bg.sock") }
func bgTokenPath(sessionID string) string  { return filepath.Join(runDir(sessionID), "bg.token") }

type bgSocketRequest struct {
	V     int                    `json:"v"`
	Token string                 `json:"token"`
	Op    string                 `json:"op"`
	Args  map[string]interface{} `json:"args"`
}

type bgSocketResponse struct {
	OK     bool        `json:"ok"`
	Error  string      `json:"error,omitempty"`
	Result interface{} `json:"result,omitempty"`
}

// bgJobService answers one session's background-job requests. Everything about
// WHERE a job runs comes from here — the session's own checkout and scratch dir —
// so a request cannot talk the runner into spawning somewhere else.
type bgJobService struct {
	bg         *bgTailer
	token      string
	execDir    string
	scratchDir string
	// Directories other than the checkout that a job may run in. The uploads dir
	// is deliberately outside the checkout so attachments stay out of git.
	extraDirs []string
	env       map[string]string
	// The session this service serves, carried onto every job it starts so a gated write inside
	// one still reaches the owner (see `bgJobSpec.SessionID`).
	sessionID string
	// What the gate reads (background_gate.go): the session's permission mode at this moment, the engine
	// it runs on, and where a card is filed. A nil mode refuses every job.
	mountHostOnce sync.Once
	mountHost     *mountHost
	mountCtx      context.Context
	liveMode      *sessionLiveMode
	mode          func() string
	engine        string
	t             *Transport

	// sandboxKinds is each sandbox's kind, as sandboxKindFor read it; sandboxKind, when set, reads one (the tests').
	sandboxKinds sync.Map
	sandboxKind  func(id string) (string, error)

	// Who is asking, for the hosted job of a call that waits for the owner (startOwnerWait).
	agentID            string
	taskID             string
	allowOrchestration bool
	// The runner's owner-request secrets, which secret_lease and secret_scan answer from (secret_exec.go). Nil holds
	// none.
	secrets *secretStore
	// What ends a held lease besides its revocation: the service stopping, or its context ending.
	leaseStop <-chan struct{}
	leaseCtx  context.Context
	// Closed when the session itself ended (endSessionLeases), as opposed to this runner process stopping: open
	// leases are then revoked rather than just closed.
	sessionEnded   chan struct{}
	endSessionOnce sync.Once
	// The session's claim, which a SubAgent's child engine is launched from (subagent.go), and the SubAgents it
	// hosts. A nil job hosts none.
	job *ClaimedSession
	// The runner's shared concurrency pool (session_pool.go), which SubAgents draw slots from. Nil in unit tests
	// that run without a pool (admits immediately).
	pool *sessionPool
	// claimMu guards env and job, which the session's next claim replaces while this service serves (adoptClaim).
	claimMu   sync.RWMutex
	subagents subagentRegistry
	// The workflows it hosts (subagent_workflow.go), whose calls are among subagents.
	workflows workflowRegistry
	// keptPastEnd: the session ended because its coordinator handed over, leaving its SubAgents running
	// (keepSubagentsPastEnd). The end of each then owes a wake, which the server forwards to the successor.
	keptPastEnd atomic.Bool
}

// startBgJobService listens on socketPath until ctx is cancelled, and writes the
// session token the caller must present. Returns the stop func.
func startBgJobService(ctx context.Context, svc *bgJobService, socketPath, tokenPath string) (func(), error) {
	if len(socketPath) > bgSocketPathCap {
		return nil, fmt.Errorf("background job socket path is too long for a unix socket (%d > %d): %s",
			len(socketPath), bgSocketPathCap, socketPath)
	}
	if err := os.MkdirAll(filepath.Dir(socketPath), 0o755); err != nil {
		return nil, err
	}
	// Windows ignores the modes below: the directory's access list is what keeps another user of this machine
	// from connecting or reading the token.
	if err := protectOwnerOnlyDir(filepath.Dir(socketPath)); err != nil {
		return nil, err
	}
	// A previous run of this same session left its socket file behind; that run is
	// over (its supervisor is this process's predecessor and has been drained), so
	// the file is stale by construction rather than by guess.
	_ = os.Remove(socketPath)
	listener, err := net.Listen("unix", socketPath)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(socketPath, 0o600); err != nil {
		listener.Close()
		return nil, err
	}
	if err := os.WriteFile(tokenPath, []byte(svc.token), 0o600); err != nil {
		listener.Close()
		return nil, err
	}

	var wg sync.WaitGroup
	var cancelMounts context.CancelFunc
	svc.mountCtx, cancelMounts = context.WithCancel(ctx)
	if svc.t != nil && svc.sessionID != "" && svc.scratchDir != "" {
		svc.restoreMounts()
	}
	done := make(chan struct{})
	svc.leaseStop, svc.leaseCtx = done, ctx
	if svc.sessionEnded == nil {
		svc.sessionEnded = make(chan struct{})
	}
	go func() {
		select {
		case <-ctx.Done():
		case <-done:
		}
		listener.Close()
	}()
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				svc.serveConn(conn)
			}()
		}
	}()

	var stopOnce sync.Once
	return func() {
		stopOnce.Do(func() {
			cancelMounts()
			close(done)
			listener.Close()
			wg.Wait()
			svc.stopSessionMounts()
			_ = os.Remove(socketPath)
			_ = os.Remove(tokenPath)
		})
	}, nil
}

// serveConn runs one exchange: read a request, answer it, close.
func (s *bgJobService) serveConn(conn net.Conn) {
	defer closeBgConn(conn)
	_ = conn.SetDeadline(time.Now().Add(bgSocketTimeout))
	var req bgSocketRequest
	if err := json.NewDecoder(io.LimitReader(conn, bgSocketRequestCap)).Decode(&req); err != nil {
		writeBgResponse(conn, bgSocketResponse{Error: "malformed request: " + err.Error()})
		return
	}
	if req.V != bgSocketProtocolVersion {
		writeBgResponse(conn, bgSocketResponse{Error: fmt.Sprintf("unsupported protocol version %d", req.V)})
		return
	}
	// The token binds a request to this session run. Same host, same user, many
	// sessions: file permissions cannot tell them apart, and one session's engine
	// must not be able to start or kill another's jobs.
	if s.token == "" || req.Token != s.token {
		writeBgResponse(conn, bgSocketResponse{Error: "background job token is not this session's"})
		return
	}
	// A lease is held on its connection for as long as the command using it runs.
	if req.Op == mountCallOp {
		s.serveMountCall(conn, req.Args)
		return
	}
	if req.Op == "sandbox_mount" {
		_ = conn.SetDeadline(time.Time{})
	}
	if req.Op == browserSignInOp {
		s.serveBrowserSignIn(conn, req.Args)
		return
	}
	if req.Op == "secret_lease" {
		s.serveSecretLease(conn, req.Args)
		return
	}
	if req.Op == memoryToolExitOp {
		writeBgResponse(conn, bgSocketResponse{OK: true, Result: map[string]string{"notice": s.reportMemoryToolExit(conn, req.Args)}})
		return
	}
	writeBgResponse(conn, s.handle(req))
}

// closeBgConn ends an exchange in order: this side's stream ends after the answer, and whatever the caller still
// sent is read off before the socket closes. Windows resets a socket closed with bytes it has not read, and the
// reset can discard the answer before the caller reads it ("An existing connection was forcibly closed").
func closeBgConn(conn net.Conn) {
	if unix, ok := conn.(*net.UnixConn); ok {
		_ = unix.CloseWrite()
		_ = conn.SetReadDeadline(time.Now().Add(time.Second))
		_, _ = io.Copy(io.Discard, io.LimitReader(conn, bgSocketRequestCap))
	}
	_ = conn.Close()
}

func writeBgResponse(conn net.Conn, resp bgSocketResponse) {
	_ = json.NewEncoder(conn).Encode(resp)
}

func (s *bgJobService) handle(req bgSocketRequest) bgSocketResponse {
	args := req.Args
	if args == nil {
		args = map[string]interface{}{}
	}
	switch req.Op {
	case "run":
		sandbox := strings.TrimSpace(getString(args, "sandbox"))
		mount, err := mountMode(args["mount"])
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		if mount != "" && sandbox == "" {
			return bgSocketResponse{Error: "mount requires a sandbox."}
		}
		dir, err := s.resolveDir(getString(args, "cwd"))
		if sandbox != "" {
			// What runs in a sandbox runs in its /work, with nothing of this machine's environment (§7.3).
			dir, err = s.execDir, sandboxJobRefusal(args)
		}
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		wakeOnExit, err := bgOptionalBool(args, "wakeOnExit")
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		wakeOnOutput, err := bgOptionalBool(args, "wakeOnOutput")
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		wakeOnStall, err := bgOptionalStall(args, "wakeOnStall")
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		env, job := s.claim()
		spec := bgJobSpec{
			Command:      getString(args, "command"),
			Kind:         getString(args, "kind"),
			Dir:          dir,
			ScratchDir:   s.scratchDir,
			Description:  getString(args, "description"),
			Env:          mergedBgEnv(env, args["env"]),
			SessionID:    s.sessionID,
			WakeOnExit:   wakeOnExit,
			WakeOnOutput: wakeOnOutput,
			WakeOnStall:  wakeOnStall,
			// A tool the job runs opens its pages as one the engine's shell runs does (browser_opener.go).
			BrowserOpener:   job != nil && job.BrowserEnabled && sandbox == "",
			BrowserEnabled:  job != nil && job.BrowserEnabled,
			SandboxEnabled:  job != nil && job.SandboxEnabled,
			PreviewEnabled:  job != nil && job.PreviewEnabled,
			ServicesEnabled: job != nil && job.ServicesEnabled,
			Sandbox:         sandbox,
			Mount:           mount,
		}
		if err := validateBgJobSpec(spec); err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		if sandbox != "" {
			// The sandbox's kind decides the shell, before the gate's card and before anything runs here
			// (docs/windows-sandbox-design.md §8): read, never guessed.
			kind, err := s.sandboxKindFor(sandbox)
			if err != nil {
				return bgSocketResponse{Error: err.Error()}
			}
			if refusal := sandboxKindRefusal(kind, "run"); refusal != "" {
				return bgSocketResponse{Error: refusal}
			}
			if mount != "" {
				if refusal := sandboxKindRefusal(kind, "mount"); refusal != "" {
					return bgSocketResponse{Error: refusal}
				}
			}
			spec.SandboxKind = kind
		}
		// The gate on every job, whoever asks (background_gate.go).
		verdict := s.admit(spec)
		if verdict.refusal != "" {
			return bgSocketResponse{Error: verdict.refusal}
		}
		start := s.bg.startJob
		if verdict.ask {
			start = s.startGatedJob
		}
		status, err := start(spec)
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		return bgSocketResponse{OK: true, Result: status}

	case "owner_wait":
		return s.startOwnerWait(args)

	case "sandbox_mount", "sandbox_unmount", mountConfigOp, mountCheckOp, mountNotesOp:
		data, err := s.mountOperation(req.Op, args)
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		return bgSocketResponse{OK: true, Result: data}
	case sandboxSeedOp:
		// sandbox_create {seed: checkout} from this session: the runner seeds it once it takes commands (sandbox_seed.go).
		return s.startSandboxSeed(args)

	case "subagent_start", "subagent_wait", "subagent_detach", "subagent_send":
		return s.handleSubagent(req.Op, args)
	case "workflow_start":
		return s.handleWorkflow(req.Op, args)

	case "output":
		tail, err := bgOptionalInt(args, "tail")
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		since, err := bgOptionalInt(args, "sinceOffset")
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		if tail > 0 && since > 0 {
			return bgSocketResponse{Error: "pass tail or sinceOffset, not both"}
		}
		out, err := s.bg.jobOutput(getString(args, "jobId"), tail, int64(since))
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		return bgSocketResponse{OK: true, Result: out}

	case "kill":
		status, err := s.bg.killJob(getString(args, "jobId"), bgKillTeardownGrace)
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		return bgSocketResponse{OK: true, Result: status}

	case browserMCPAcquireOp:
		// One browser tool call by this session (browser_mcp.go).
		return s.serveBrowserAcquire()
	case "secret_scan":
		return s.secretScan(getString(args, "path"))

	case "list":
		return bgSocketResponse{OK: true, Result: map[string]interface{}{
			"jobs": s.bg.listJobs(getBool(args, "includeFinished")), "liveCount": s.bg.liveJobCount(),
		}}

	case driveProgressOp:
		// How far a drive_put or drive_get call has got, as its live tool_output (drive_progress.go).
		return s.serveDriveProgress(args)

	case planGateModeOp:
		// The session's permission mode as it is now, for Orbit's own Plan gate (plan_gate.go): `orbit mcp` and
		// the in-session CLI ask before a write, because only this process sees the mode change mid-session.
		if s.mode == nil {
			return bgSocketResponse{Error: "this session's permission mode is not known to the runner"}
		}
		return bgSocketResponse{OK: true, Result: map[string]string{"permissionMode": s.mode()}}
	}
	return bgSocketResponse{Error: "unknown background job operation: " + req.Op}
}

// sandboxJobRefusal refuses what a bg_run {sandbox} call may not carry: a cwd (its command runs in /work) and env (no
// variable of this machine's reaches the sandbox, and the card shows the command alone).
// sandboxKindFor is a bg_run {sandbox} job's sandbox kind: one GET through this session's runner credential, kept for
// the service's life, since a sandbox's kind never changes.
func (s *bgJobService) sandboxKindFor(id string) (string, error) {
	if kind, ok := s.sandboxKinds.Load(id); ok {
		return kind.(string), nil
	}
	lookup := s.sandboxKind
	if lookup == nil {
		if s.t == nil {
			return "", fmt.Errorf("this runner has no control plane to read sandbox %s's kind through", id)
		}
		lookup = func(id string) (string, error) { return sandboxKindOf(s.t, publicID(s.sessionID), id) }
	}
	kind, err := lookup(id)
	if err != nil {
		return "", fmt.Errorf("reading sandbox %s's kind: %w", id, err)
	}
	s.sandboxKinds.Store(id, kind)
	return kind, nil
}

func sandboxJobRefusal(args map[string]interface{}) error {
	if strings.TrimSpace(getString(args, "cwd")) != "" {
		return errors.New("cwd is not taken with sandbox: the command runs in /work in the sandbox; put a cd in the command to run elsewhere")
	}
	if env, ok := args["env"].(map[string]interface{}); (ok && len(env) > 0) || (!ok && args["env"] != nil) {
		return errors.New("env is not taken with sandbox: nothing of this machine's environment reaches the sandbox; set a variable in the command (FOO=bar make test)")
	}
	return nil
}

// resolveDir keeps a job inside the session's own directories. An agent asking to
// run somewhere else is asking the runner to write outside the checkout its fence
// protects, which is the one thing this door must not do.
func (s *bgJobService) resolveDir(cwd string) (string, error) {
	if strings.TrimSpace(cwd) == "" {
		return s.execDir, nil
	}
	abs := cwd
	if !filepath.IsAbs(abs) {
		// On Windows `/etc`, as the agent's shell writes a path, is no drive's absolute path but names the root of
		// one, never a place inside the checkout. Unix never gets here with one.
		if os.IsPathSeparator(abs[0]) {
			return "", fmt.Errorf("cwd must be inside %s", s.execDir)
		}
		abs = filepath.Join(s.execDir, cwd)
	}
	abs = filepath.Clean(abs)
	for _, root := range append([]string{s.execDir}, s.extraDirs...) {
		if root == "" {
			continue
		}
		if abs == root || strings.HasPrefix(abs, root+string(filepath.Separator)) {
			return abs, nil
		}
	}
	return "", fmt.Errorf("cwd must be inside %s", s.execDir)
}

// mergedBgEnv layers the request's env over the agent's own.
func mergedBgEnv(base map[string]string, raw interface{}) map[string]string {
	merged := map[string]string{}
	for k, v := range base {
		merged[k] = v
	}
	if extra, ok := raw.(map[string]interface{}); ok {
		for k, v := range extra {
			if s, ok := v.(string); ok {
				merged[k] = s
			}
		}
	}
	return merged
}

func bgOptionalInt(args map[string]interface{}, key string) (int, error) {
	switch v := args[key].(type) {
	case nil:
		return 0, nil
	case float64:
		if v < 0 || v != float64(int(v)) {
			return 0, fmt.Errorf("%s must be a non-negative integer", key)
		}
		return int(v), nil
	default:
		return 0, fmt.Errorf("%s must be a non-negative integer", key)
	}
}

func bgOptionalBool(args map[string]interface{}, key string) (bool, error) {
	switch v := args[key].(type) {
	case nil:
		return false, nil
	case bool:
		return v, nil
	default:
		return false, fmt.Errorf("%s must be true or false", key)
	}
}

// bgOptionalStall reads bg_run's wakeOnStall, {"afterSeconds": N}, as the silence it asks to be woken
// after — zero when the call did not ask. Anything else is refused rather than run without it: a job
// its agent believes will wake it if it hangs, and that will not, is the silence this exists to end.
func bgOptionalStall(args map[string]interface{}, key string) (time.Duration, error) {
	raw := args[key]
	if raw == nil {
		return 0, nil
	}
	shape := fmt.Sprintf(`%s must be {"afterSeconds": N}, N a whole number of seconds from %d to %d`,
		key, bgWakeOnStallMinSeconds, bgWakeOnStallMaxSeconds)
	spec, ok := raw.(map[string]interface{})
	if !ok {
		return 0, fmt.Errorf("%s, got %v", shape, raw)
	}
	for field := range spec {
		if field != "afterSeconds" {
			return 0, fmt.Errorf("%s; it has no field %q", shape, field)
		}
	}
	seconds, ok := spec["afterSeconds"].(float64)
	if !ok || seconds < float64(bgWakeOnStallMinSeconds) || seconds > bgWakeOnStallMaxSeconds ||
		seconds != math.Trunc(seconds) {
		return 0, fmt.Errorf("%s, got afterSeconds %v", shape, spec["afterSeconds"])
	}
	return time.Duration(seconds) * time.Second, nil
}

// newBgSessionToken mints the per-session credential for the socket.
func newBgSessionToken() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}

// bgSocketCall is the client half, used by `orbit mcp` (a child of the engine) to
// reach the runner. One exchange per connection, like the machine broker.
func bgSocketCall(socketPath, token, op string, args map[string]interface{}) (json.RawMessage, error) {
	if socketPath == "" || token == "" {
		return nil, errors.New("this session has no runner-hosted background job socket")
	}
	conn, err := net.DialTimeout("unix", socketPath, bgSocketTimeout)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(bgSocketTimeout))
	if op == "sandbox_mount" || op == browserSignInOp {
		_ = conn.SetDeadline(time.Time{})
	}
	req := bgSocketRequest{V: bgSocketProtocolVersion, Token: token, Op: op, Args: args}
	if err := json.NewEncoder(conn).Encode(req); err != nil {
		return nil, err
	}
	var resp struct {
		OK     bool            `json:"ok"`
		Error  string          `json:"error"`
		Result json.RawMessage `json:"result"`
	}
	if err := json.NewDecoder(conn).Decode(&resp); err != nil {
		return nil, err
	}
	if !resp.OK {
		return nil, errors.New(resp.Error)
	}
	return resp.Result, nil
}

// startSessionBgJobService wires one session's job service: a fresh token per
// run (so a socket left by a predecessor cannot be talked to with an old one)
// and the session's own directories as the only places a job may run.
// bgJobDirs is where a session's background jobs start when they name no cwd, and the other directories one may name:
// the session's working directory, with its uploads directory and the drive beside it. A Drive chat's jobs start in
// its uploads directory and stay there, never in the drive: a remount would strand a process whose cwd is in it, and
// every file it wrote there would show in the owner's Drive at once (drive_chat_cwd.go, S7b).
func bgJobDirs(job *ClaimedSession, execDir string) (string, []string) {
	if isDriveChat(job) {
		return uploadsDir(job.SessionID), nil
	}
	return execDir, append([]string{uploadsDir(job.SessionID)}, driveGrantRoots()...)
}

func startSessionBgJobService(ctx context.Context, t *Transport, bg *bgTailer, job *ClaimedSession, execDir, scratchDir string, pools ...*sessionPool) (func(), error) {
	var pool *sessionPool
	if len(pools) > 0 {
		pool = pools[0]
	}
	token, err := newBgSessionToken()
	if err != nil {
		return nil, err
	}
	liveMode := &sessionLiveMode{mode: job.Agent.PermissionMode, orbitMode: job.Agent.PermissionMode, orbitKnown: !job.configOnClaim}
	job.liveMode = liveMode
	jobDir, jobDirs := bgJobDirs(job, execDir)
	svc := &bgJobService{
		bg:                 bg,
		token:              token,
		execDir:            jobDir,
		scratchDir:         scratchDir,
		extraDirs:          jobDirs,
		env:                job.Agent.Env,
		sessionID:          job.SessionID,
		mode:               liveMode.current,
		liveMode:           liveMode,
		engine:             runtimeProvider(job),
		t:                  t,
		agentID:            publicID(job.AgentID),
		taskID:             publicID(job.TaskID),
		allowOrchestration: job.AllowOrchestration,
		secrets:            runnerSecrets(),
		job:                job,
		pool:               pool,
	}
	stop, err := startBgJobService(ctx, svc, bgSocketPath(job.SessionID), bgTokenPath(job.SessionID))
	if err != nil {
		return nil, err
	}
	bg.mu.Lock()
	bg.stopSubagents = svc.stopSubagents
	bg.keepSubagents = svc.keepSubagentsPastEnd
	bg.announceSubagents = svc.announceSubagents
	bg.runningSubagentCalls = svc.runningSubagentCalls
	bg.mu.Unlock()
	key := decodeSessionID(job.SessionID)
	bgSessionServices.Store(key, svc)
	return func() {
		bgSessionServices.CompareAndDelete(key, svc)
		stop()
	}, nil
}

// claim is the env a job starts with and the claim the service serves, as the session's latest claim left them.
func (s *bgJobService) claim() (map[string]string, *ClaimedSession) {
	s.claimMu.RLock()
	defer s.claimMu.RUnlock()
	return s.env, s.job
}

func (s *bgJobService) currentEnv() map[string]string {
	env, _ := s.claim()
	return env
}

func (s *bgJobService) currentJob() *ClaimedSession {
	_, job := s.claim()
	return job
}

// adoptClaim serves job from now on: the claim a cold supervisor adopts before its engine starts. A cold reclaim row's
// env, from which the service started, may be withheld (ClaimedSession.configOnClaim); every job and SubAgent started
// after the claim runs with the claim's.
func (s *bgJobService) adoptClaim(job *ClaimedSession) {
	s.claimMu.Lock()
	defer s.claimMu.Unlock()
	s.env, s.job = job.Agent.Env, job
}

// adoptSessionClaim hands a session's job service the claim its supervisor adopted; nothing where none is serving.
func adoptSessionClaim(job *ClaimedSession) {
	if svc, ok := bgSessionServices.Load(decodeSessionID(job.SessionID)); ok {
		svc.(*bgJobService).adoptClaim(job)
	}
}

// bgSessionServices is each live session's job service, by session id, for endSessionLeases.
var bgSessionServices sync.Map

// endSessionLeases revokes every secret lease open on a session's socket: the session has ended, so a command
// holding one is told so instead of asking again until the grant expires. A runner that is only stopping does not
// call this; its leases just close, and their commands ask the next process.
func endSessionLeases(sessionID string) {
	if svc, ok := bgSessionServices.Load(decodeSessionID(sessionID)); ok {
		svc.(*bgJobService).endSession()
	}
}

func (s *bgJobService) endSession() {
	s.endSessionOnce.Do(func() {
		if s.sessionEnded != nil {
			close(s.sessionEnded)
		}
	})
}

// bgJobEnvPairs is how an engine's `orbit mcp` child finds this session's
// runner-hosted job service. Read from the token file the service wrote rather
// than threaded through the spawn, so a process started at any point in the
// session sees the socket the supervisor is actually serving — and sees nothing
// when the service failed to start, which is the case the bg_* tools report as
// BG_TRANSPORT_UNAVAILABLE rather than quietly running an engine child.
//
// Every engine spawn site passes these, because the runner-hosted path is the
// one thing about background work that does not depend on which engine asked:
// the job is the runner's process either way.
func bgJobEnvPairs(sessionID string) []string {
	env := bgJobEnv(sessionID)
	// Fixed order, not map iteration order: an argv or an env block that differs
	// run to run is a diff no test can pin.
	pairs := make([]string, 0, len(env))
	for _, key := range []string{envBgSocket, envBgToken} {
		if value := env[key]; value != "" {
			pairs = append(pairs, key+"="+value)
		}
	}
	return pairs
}

// bgJobEnv is the same two variables for the spawn sites that take a map
// (OpenCode configures its MCP servers with one).
func bgJobEnv(sessionID string) map[string]string {
	token, err := os.ReadFile(bgTokenPath(sessionID))
	if err != nil {
		return nil
	}
	trimmed := strings.TrimSpace(string(token))
	if trimmed == "" {
		return nil
	}
	return map[string]string{envBgSocket: bgSocketPath(sessionID), envBgToken: trimmed}
}
