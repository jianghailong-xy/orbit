package main

// Antigravity CLI (`agy acp`) runtime integration with mid-turn steering.
//
// Each Orbit session runs one resident `agy acp --stdio` process against the session's private
// Gemini directory (`antigravity_home.go`): newline-delimited JSON-RPC 2.0 on stdio.
//
// Protocol facts verified against `agy 1.5.25`:
//   - Handshake: `initialize`, then `authenticate` (`gemini-api-key`) in API-key mode; in Google
//     mode `authenticate` is omitted so `agy acp` silently loads `<geminiDir>/antigravity-cli/
//     antigravity-oauth-token` on `session/new` or `session/resume`.
//   - Continuity: `session/resume` resumes conversations created by both `agy acp` and legacy
//     `agy --print --input-format stream-json`.
//   - Mid-turn steering: sending a second `session/prompt` while one is active transfers ownership
//     of the running turn to the new request — `agy acp` immediately resolves the previous prompt
//     with `{"stopReason":"end_turn"}` (carrying any `usage` already accrued by model calls that
//     completed before the handoff, or omitting `usage` if none completed yet) and keeps streaming
//     under the same active turn until the latest owner prompt settles with the remaining `usage`.
//     If the running turn is blocked on a permission or question prompt, `agy acp` rejects the
//     second prompt with JSON-RPC `-32603` ("waiting for a permission or question answer") and
//     leaves the active turn intact.
//   - Interruption: `session/cancel` cancels the active turn (`stopReason: "cancelled"`) and keeps
//     the resident `agy acp` process alive for subsequent turns.
//   - Permissions: `session/request_permission` bridges directly to Orbit's approval cards (no
//     PreToolUse hook script needed). `--dangerously-skip-permissions` bypasses all permission asks.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	agyACPBootstrapTimeout           = 45 * time.Second
	agyACPOpenSessionTimeout         = 60 * time.Second
	agyACPConfigTimeout              = 20 * time.Second
	agyACPSteerQueueDepth            = 32
	agyACPAuthRequiredErr            = -32000
	agyACPNotFoundErr                = -32002
	noticeAntigravityStepsIncomplete = "antigravity-steps-incomplete"
	antigravityStepsIncompleteNotice = "Antigravity ended this turn with steps still in progress."
)

var (
	errAgySteerTargetExpired = errors.New("the CURRENT_WORK target turn is no longer active")
	errAgySteerBacklogged    = errors.New("too many messages are already waiting to join this turn; send it again once the turn ends")
	errAgySteerEngineGone    = errors.New("the engine stopped before this message could be written into the running turn; send it again")
	errAgySteerDropped       = errors.New("the turn ended before Antigravity accepted this message into the conversation; it was not delivered")
	errAgySteerDuplicate     = errors.New("this message had already been delivered into the running turn")
	errAgySteerBlockedOnAsk  = errors.New("Antigravity is waiting for a permission or question answer; answer it before steering")
)

type agyACPRPCError struct {
	Code    int         `json:"code"`
	Message string      `json:"message"`
	Data    interface{} `json:"data,omitempty"`
}

type agyACPRPCMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      interface{}     `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *agyACPRPCError `json:"error,omitempty"`
}

type agyACPCallError struct {
	Code    int
	Message string
}

func (e *agyACPCallError) Error() string {
	return e.Message
}

type agyACPReply struct {
	Result json.RawMessage
	Err    error
}

type agyACPWrite struct {
	wire []byte
	ack  chan error
}

type agyACPPermReq struct {
	id     interface{}
	params map[string]interface{}
}

type agyACPClient struct {
	cmd       *exec.Cmd
	cancel    context.CancelFunc
	stdin     io.WriteCloser
	google    bool
	tokenCopy string
	logFile   string

	mu          sync.Mutex
	nextID      int
	pending     map[string]chan agyACPReply
	promptReqs  map[string]bool
	terminalErr error

	writes     chan agyACPWrite
	updates    chan map[string]interface{}
	permReqs   chan agyACPPermReq
	promptDone chan agyACPPromptSettled
	done       chan struct{}
	exited     chan struct{}
	closeOnce  sync.Once

	stderrMu   sync.Mutex
	lastStderr string
	waitErr    error
	exitCode   int
}

func antigravityACPArgs(job *ClaimedSession, geminiDir string, google bool) []string {
	args := []string{
		"acp",
		"--stdio",
		"--gemini-dir", geminiDir,
		"--disable-telemetry",
	}
	if strings.TrimSpace(job.Agent.PermissionMode) == "bypassPermissions" {
		args = append(args, "--dangerously-skip-permissions")
	}
	if google {
		args = append(args, "--log-file", antigravityGoogleLogFile(geminiDir))
	}
	return args
}

func startAgyACPClient(ctx context.Context, job *ClaimedSession, execDir, geminiDir string, google bool, emit emitFn) (*agyACPClient, error) {
	procCtx, cancel := context.WithCancel(ctx)
	args := antigravityACPArgs(job, geminiDir, google)
	env := antigravityEnv(job, execDir)
	if google {
		env = antigravityGoogleEnv(env, geminiDir)
	}
	cmd := exec.CommandContext(procCtx, agyExecutable, args...)
	configureSessionProcessTree(cmd)
	cmd.Dir = execDir
	cmd.Env = env

	c := &agyACPClient{
		cmd:        cmd,
		cancel:     cancel,
		google:     google,
		pending:    map[string]chan agyACPReply{},
		promptReqs: map[string]bool{},
		writes:     make(chan agyACPWrite, 64),
		updates:    make(chan map[string]interface{}, 256),
		permReqs:   make(chan agyACPPermReq, 32),
		promptDone: make(chan agyACPPromptSettled, 64),
		done:       make(chan struct{}),
		exited:     make(chan struct{}),
	}
	if google {
		c.tokenCopy = antigravityTokenFile(geminiDir)
		c.logFile = antigravityGoogleLogFile(geminiDir)
	}

	stderrWriter := &agyACPStderrWriter{client: c, emit: emit}
	cmd.Stderr = stderrWriter
	stdin, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		cancel()
		return nil, err
	}
	c.stdin = stdin
	if err := startSessionEngine(cmd, job.SessionID); err != nil {
		_ = stdin.Close()
		cancel()
		return nil, err
	}

	// Single writer goroutine.
	go func() {
		defer func() { _ = stdin.Close() }()
		for {
			select {
			case w := <-c.writes:
				_, err := stdin.Write(w.wire)
				if w.ack != nil {
					w.ack <- err
				}
				if err != nil {
					return
				}
			case <-c.done:
				return
			}
		}
	}()

	// Reader + process reaper goroutine.
	go func() {
		defer close(c.exited)
		defer cancel()
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 0, 1024*1024), 16*1024*1024)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" {
				continue
			}
			var msg agyACPRPCMessage
			if err := json.Unmarshal([]byte(line), &msg); err != nil {
				logln("antigravity acp: invalid JSON from agy:", firstLine(line))
				continue
			}
			c.dispatchMessage(msg)
		}
		if err := sc.Err(); err != nil {
			logln("antigravity acp: reading stdout failed:", err)
		}
		waitErr := waitSessionProcessTree(cmd)
		stderrWriter.flush()
		if c.tokenCopy != "" {
			if _, err := removeAntigravityTokenFiles(c.tokenCopy); err != nil {
				logln("antigravity acp: removing Google sign-in copy failed:", err)
			}
		}
		exitCode := -1
		if cmd.ProcessState != nil {
			exitCode = cmd.ProcessState.ExitCode()
		}
		c.stderrMu.Lock()
		c.waitErr = waitErr
		c.exitCode = exitCode
		c.stderrMu.Unlock()

		c.failAllPending(errors.New(c.exitDetail()))
		c.closeOnce.Do(func() { close(c.done) })
		close(c.updates)
		close(c.permReqs)
		close(c.promptDone)
	}()

	return c, nil
}

func (c *agyACPClient) dispatchMessage(msg agyACPRPCMessage) {
	// Inbound server -> client request (has both method and id).
	if msg.Method != "" && msg.ID != nil {
		if msg.Method == "session/request_permission" {
			var params map[string]interface{}
			if len(msg.Params) > 0 {
				_ = json.Unmarshal(msg.Params, &params)
			}
			select {
			case c.permReqs <- agyACPPermReq{id: msg.ID, params: params}:
			case <-c.done:
			}
			return
		}
		// Never hang the server on unknown client callbacks.
		_ = c.respond(msg.ID, nil, &agyACPRPCError{Code: -32601, Message: "method not supported: " + msg.Method})
		return
	}
	// Inbound server -> client notification.
	if msg.Method != "" {
		if msg.Method == "session/update" && len(msg.Params) > 0 {
			var params map[string]interface{}
			if json.Unmarshal(msg.Params, &params) == nil {
				select {
				case c.updates <- params:
				case <-c.done:
				}
			}
		}
		return
	}
	// Response to a client -> server request.
	if msg.ID == nil {
		return
	}
	key := agyACPIDKey(msg.ID)
	c.mu.Lock()
	ch := c.pending[key]
	delete(c.pending, key)
	isPrompt := c.promptReqs[key]
	if isPrompt {
		delete(c.promptReqs, key)
	}
	c.mu.Unlock()
	if isPrompt {
		settled := agyACPPromptSettled{reqID: key}
		if msg.Error != nil {
			settled.err = &agyACPCallError{Code: msg.Error.Code, Message: msg.Error.Message}
		} else {
			settled.result = msg.Result
		}
		select {
		case c.promptDone <- settled:
		case <-c.done:
		}
		return
	}
	if ch == nil {
		return
	}
	var reply agyACPReply
	if msg.Error != nil {
		reply.Err = &agyACPCallError{Code: msg.Error.Code, Message: msg.Error.Message}
	} else {
		reply.Result = msg.Result
	}
	ch <- reply
	close(ch)
}

func agyACPIDKey(id interface{}) string {
	switch v := id.(type) {
	case string:
		return v
	case float64:
		return strconv.FormatInt(int64(v), 10)
	case int:
		return strconv.Itoa(v)
	case int64:
		return strconv.FormatInt(v, 10)
	default:
		b, _ := json.Marshal(v)
		return string(b)
	}
}

func (c *agyACPClient) failAllPending(err error) {
	c.mu.Lock()
	if c.terminalErr == nil {
		c.terminalErr = err
	}
	pending := c.pending
	c.pending = map[string]chan agyACPReply{}
	c.promptReqs = map[string]bool{}
	c.mu.Unlock()
	for _, ch := range pending {
		ch <- agyACPReply{Err: err}
		close(ch)
	}
}

func (c *agyACPClient) writeWire(payload interface{}, wait bool) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	w := agyACPWrite{wire: raw}
	if wait {
		w.ack = make(chan error, 1)
	}
	select {
	case c.writes <- w:
	case <-c.done:
		return errors.New("Antigravity ACP connection closed")
	}
	if !wait {
		return nil
	}
	select {
	case err := <-w.ack:
		return err
	case <-c.done:
		return errors.New("Antigravity ACP connection closed")
	}
}

func (c *agyACPClient) startRequest(method string, params interface{}) (string, <-chan agyACPReply, error) {
	c.mu.Lock()
	if c.terminalErr != nil {
		err := c.terminalErr
		c.mu.Unlock()
		return "", nil, err
	}
	c.nextID++
	idNum := c.nextID
	key := strconv.Itoa(idNum)
	ch := make(chan agyACPReply, 1)
	c.pending[key] = ch
	c.mu.Unlock()

	req := map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      idNum,
		"method":  method,
	}
	if params != nil {
		req["params"] = params
	}
	if err := c.writeWire(req, true); err != nil {
		c.mu.Lock()
		delete(c.pending, key)
		c.mu.Unlock()
		return "", nil, err
	}
	return key, ch, nil
}

// startPrompt sends a `session/prompt` request whose reply is delivered on c.promptDone in strict
// wire order so concurrent steer handoffs can never overtake each other across goroutines.
func (c *agyACPClient) startPrompt(params interface{}) (string, error) {
	c.mu.Lock()
	if c.terminalErr != nil {
		err := c.terminalErr
		c.mu.Unlock()
		return "", err
	}
	c.nextID++
	idNum := c.nextID
	key := strconv.Itoa(idNum)
	c.promptReqs[key] = true
	c.mu.Unlock()

	req := map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      idNum,
		"method":  "session/prompt",
		"params":  params,
	}
	if err := c.writeWire(req, true); err != nil {
		c.mu.Lock()
		delete(c.promptReqs, key)
		c.mu.Unlock()
		return "", err
	}
	return key, nil
}

func (c *agyACPClient) request(ctx context.Context, method string, params interface{}) (json.RawMessage, error) {
	key, ch, err := c.startRequest(method, params)
	if err != nil {
		return nil, err
	}
	select {
	case reply := <-ch:
		return reply.Result, reply.Err
	case <-ctx.Done():
		c.mu.Lock()
		delete(c.pending, key)
		c.mu.Unlock()
		return nil, ctx.Err()
	}
}

func (c *agyACPClient) notify(method string, params interface{}) error {
	msg := map[string]interface{}{
		"jsonrpc": "2.0",
		"method":  method,
	}
	if params != nil {
		msg["params"] = params
	}
	return c.writeWire(msg, false)
}

func (c *agyACPClient) respond(id interface{}, result interface{}, rpcErr *agyACPRPCError) error {
	msg := map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      id,
	}
	if rpcErr != nil {
		msg["error"] = rpcErr
	} else {
		msg["result"] = result
	}
	return c.writeWire(msg, false)
}

func (c *agyACPClient) close(grace time.Duration) {
	c.closeOnce.Do(func() { close(c.done) })
	select {
	case <-c.exited:
		return
	case <-time.After(grace):
	}
	c.cancel()
	<-c.exited
}

func (c *agyACPClient) exitDetail() string {
	c.stderrMu.Lock()
	waitErr := c.waitErr
	last := c.lastStderr
	c.stderrMu.Unlock()
	code := "exited"
	if waitErr != nil {
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) && exitErr.ExitCode() >= 0 {
			code = "exited with code " + strconv.Itoa(exitErr.ExitCode())
		} else {
			code = waitErr.Error()
		}
	}
	reason := strings.TrimPrefix(strings.TrimSpace(last), "error: ")
	if reason == "" {
		return "Antigravity " + code + " before finishing the turn"
	}
	return "Antigravity " + code + " before finishing the turn: " + reason
}

type agyACPStderrWriter struct {
	client *agyACPClient
	emit   emitFn
	buf    []byte
}

func (w *agyACPStderrWriter) Write(p []byte) (int, error) {
	w.buf = append(w.buf, p...)
	for {
		i := bytes.IndexByte(w.buf, '\n')
		if i < 0 {
			break
		}
		w.line(string(w.buf[:i]))
		w.buf = w.buf[i+1:]
	}
	if len(w.buf) > 64*1024 {
		w.flush()
	}
	return len(p), nil
}

func (w *agyACPStderrWriter) flush() {
	if len(w.buf) > 0 {
		w.line(string(w.buf))
		w.buf = nil
	}
}

func (w *agyACPStderrWriter) line(raw string) {
	line := strings.TrimRight(stripANSI(raw), "\r")
	if strings.TrimSpace(line) == "" {
		return
	}
	w.client.stderrMu.Lock()
	w.client.lastStderr = line
	w.client.stderrMu.Unlock()
	if strings.HasPrefix(line, "AGY_ERROR: ") || strings.HasPrefix(line, "Error: authentication required") ||
		strings.Contains(line, agyOutputRetriesExhausted) {
		logln("antigravity acp:", line)
		return
	}
	w.emit(evSystem, map[string]interface{}{"stderr": line + "\n"})
}

// ── Turn & Steer state ───────────────────────────────────────────────────────────────────────────

type agyACPSteer struct {
	orbitTurnID string
	targetTurn  string
	text        string
	attachments []map[string]interface{}
	requeueOK   bool
	reqID       string
	prevReqID   string
	state       deliveryState
	done        chan struct{}
	doneOnce    sync.Once
}

func (s *agyACPSteer) finishWorker() {
	s.doneOnce.Do(func() { close(s.done) })
}

type agyACPToolInfo struct {
	rawInput interface{}
	id       string
	rawName  string
	name     string
	input    interface{}
}

type agyACPActiveTurn struct {
	orbitTurnID string

	ownerReqID   string
	pendingSteer *agyACPSteer
	steersSeen   map[string]bool

	acknowledged    bool
	thinkingBuf     strings.Builder
	textBuf         strings.Builder
	allText         strings.Builder
	lastSegmentText strings.Builder
	stepsInProgress bool
	pauseAfterSteps bool

	toolsOpen    map[string]bool
	toolsOrder   []string
	toolsDone    map[string]bool
	toolsInfo    map[string]agyACPToolInfo
	refusedTools map[string]string
	// unasked is what the mode refused without asking anyone since the turn's last prompt, and saidAt how much
	// the agent had said when it did: agy ends the turn at such a refusal, saying nothing, so the turn is
	// carried on by a prompt that tells the agent why (carryOnPastRefusal), at most modeRefusalPromptLimit times.
	unasked          []string
	saidAt           int
	refusalCarries   int
	handoffLeading   bool
	handoffSessionID string

	inlineError   string
	usage         TokenUsage
	contextTokens int
	contextWindow int
	failure       engineFailure

	interrupted bool
	finishing   bool

	permCtx     context.Context
	cancelPerms context.CancelFunc
	permMu      sync.Mutex
	permActive  map[string]context.CancelFunc
}

func newAgyACPActiveTurn(parentCtx context.Context, orbitTurnID, ownerReqID string) *agyACPActiveTurn {
	permCtx, cancelPerms := context.WithCancel(parentCtx)
	return &agyACPActiveTurn{
		orbitTurnID:  orbitTurnID,
		ownerReqID:   ownerReqID,
		steersSeen:   map[string]bool{},
		toolsOpen:    map[string]bool{},
		toolsDone:    map[string]bool{},
		toolsInfo:    map[string]agyACPToolInfo{},
		refusedTools: map[string]string{},
		permCtx:      permCtx,
		cancelPerms:  cancelPerms,
		permActive:   map[string]context.CancelFunc{},
	}
}

func (turn *agyACPActiveTurn) addUsage(u *agyACPPromptUsage) {
	if u == nil {
		return
	}
	turn.usage.InputTokens += u.InputTokens
	turn.usage.OutputTokens += u.OutputTokens
	turn.usage.CacheReadInputTokens += u.CachedReadTokens
	turn.usage.CacheCreationInputTokens += u.CachedWriteTokens
	if turn.contextTokens == 0 && u.TotalTokens > 0 {
		turn.contextTokens = u.TotalTokens
	}
}

func (turn *agyACPActiveTurn) admission() *bool {
	return turnAdmission(strings.TrimSpace(turn.allText.String()) != "" || len(turn.toolsOpen) > 0 || len(turn.toolsDone) > 0, &turn.usage, 0)
}

func (turn *agyACPActiveTurn) cancelAllPermissions() {
	turn.cancelPerms()
	turn.permMu.Lock()
	for id, cancel := range turn.permActive {
		cancel()
		delete(turn.permActive, id)
	}
	turn.permMu.Unlock()
}

type agyACPPromptSettled struct {
	reqID  string
	result json.RawMessage
	err    error
}

type agyACPSteerSubmit struct {
	resp        *RunInboxResponse
	promptText  string
	attachments []map[string]interface{}
	done        chan struct{}
}

type agyACPPromptUsage struct {
	InputTokens       int `json:"inputTokens"`
	OutputTokens      int `json:"outputTokens"`
	CachedReadTokens  int `json:"cachedReadTokens"`
	CachedWriteTokens int `json:"cachedWriteTokens"`
	ThoughtTokens     int `json:"thoughtTokens"`
	TotalTokens       int `json:"totalTokens"`
}

type agyACPPromptResult struct {
	StopReason string             `json:"stopReason"`
	Usage      *agyACPPromptUsage `json:"usage,omitempty"`
}

func parseAgyACPPromptResult(raw json.RawMessage) agyACPPromptResult {
	var r agyACPPromptResult
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &r)
	}
	return r
}

type agyACPSteerRefusal struct {
	code      string
	retryable bool
	requeue   bool
}

func classifyAgyACPSteerFailure(err error) agyACPSteerRefusal {
	msg := strings.ToLower(err.Error())
	switch {
	case errors.Is(err, errNoTurnToSteer):
		return agyACPSteerRefusal{code: "E-NO-ACTIVE", retryable: true, requeue: true}
	case errors.Is(err, errAgySteerTargetExpired):
		return agyACPSteerRefusal{code: "E-MISMATCH", retryable: true, requeue: true}
	case errors.Is(err, errAgySteerBacklogged) || errors.Is(err, errAgySteerEngineGone):
		return agyACPSteerRefusal{code: "E-UNSENT", retryable: true, requeue: true}
	case errors.Is(err, errAgySteerBlockedOnAsk) ||
		strings.Contains(msg, "waiting for a permission or question answer"):
		return agyACPSteerRefusal{code: "E-WAITING-APPROVAL", retryable: true, requeue: true}
	case errors.Is(err, errAgySteerDuplicate):
		return agyACPSteerRefusal{code: "E-DUPLICATE", retryable: false}
	case errors.Is(err, errAgySteerDropped):
		return agyACPSteerRefusal{code: "E-DROPPED", retryable: true}
	case errors.Is(err, errSteerAbandoned):
		return agyACPSteerRefusal{code: "E-ABANDONED", retryable: true}
	default:
		return agyACPSteerRefusal{code: "E-UNKNOWN", retryable: true}
	}
}

// agyACPDriver owns one resident `agy acp` process and the active turn/steer state.
type agyACPDriver struct {
	ctx          context.Context
	t            *Transport
	job          *ClaimedSession
	execDir      string
	uploads      string
	scratchDir   string
	emit         emitFn
	emitFor      emitTurnFn
	setTurn      func(string)
	completeTurn turnCompleter

	client    *agyACPClient
	inbox     *inboxPoller
	sessionID string
	google    bool
	signedOut bool
	// configBroken is the guard's refusal when .agents config appeared while agy was running
	// (breakOnProjectConfig): the session ends once the turn it failed is settled.
	configBroken string
	// refusedConfig marks the next failed turn's error as the guard's refusal (agyRefusalFields).
	refusedConfig map[string]interface{}
	// failureCode is the code the next failed turn is decided with (agyRefusalCode), "" when none names it.
	failureCode string
	turn        *agyACPActiveTurn
	// trustedHooks are the checkout's hooks.json files this agy runs with on the owner's approval
	// (antigravity_hook_trust.go): while there are any, the guard runs again after every tool call.
	trustedHooks []agyHooksInspection
	// held is the turn kept back while the owner answers a hooks trust card (antigravity_acp_trust.go).
	held *agyHeldTurn

	stopTimer  *time.Timer
	ctxPing    contextPinger
	compaction *acpCompactionTracker
	handoff    *sessionHandoff

	// Tracks the last process-level settings so reloads know whether a live config update suffices
	// or a process restart is required (e.g. permission mode/env/account changes that rewrite settings.json).
	launchedMode   string
	launchedGoogle bool
}

func (d *agyACPDriver) spawn() error {
	trusted, err := d.inspectProjectConfig()
	if err != nil {
		return agyProjectConfigRefusal{err}
	}
	orbitExe := orbitCLIExecutable()
	auth := antigravitySessionAuth(d.job)
	google := auth == antigravityAuthGoogle
	logln("antigravity acp:", d.job.SessionID+":", "starting agy acp, auth source", auth)

	dir, err := prepareAntigravityGeminiDir(d.scratchDir, d.job, orbitExe, google)
	if err != nil {
		return fmt.Errorf("prepare the private Gemini directory: %w", err)
	}
	// Remove any legacy PreToolUse hook left behind by a prior stream-json run so ACP's native
	// session/request_permission is the sole approval gate.
	if err := removeAntigravityApprovalGate(dir); err != nil {
		return fmt.Errorf("remove legacy approval hook: %w", err)
	}
	if antigravityGuardedMode(d.job.Agent.PermissionMode) {
		if err := askAntigravityConfigWrites(dir, d.execDir); err != nil {
			return fmt.Errorf("write the .agents ask rules: %w", err)
		}
	}

	started := false
	defer func() {
		if google && !started {
			_ = removeAntigravityToken(dir)
		}
	}()

	client, err := startAgyACPClient(d.ctx, d.job, d.execDir, dir, google, d.emit)
	if err != nil {
		return err
	}
	started = true

	// Clean up process if handshake fails.
	ready := false
	defer func() {
		if !ready {
			client.close(agyStopGrace)
		}
	}()

	bootCtx, cancelBoot := context.WithTimeout(d.ctx, agyACPBootstrapTimeout)
	defer cancelBoot()

	if _, err := client.request(bootCtx, "initialize", map[string]interface{}{
		"protocolVersion": 1,
		"clientCapabilities": map[string]interface{}{
			"session": map[string]interface{}{"compaction": map[string]interface{}{}},
		},
		"clientInfo": map[string]interface{}{"name": "orbit", "version": version},
	}); err != nil {
		return fmt.Errorf("initialize agy acp: %w", err)
	}

	if !google {
		if _, err := client.request(bootCtx, "authenticate", map[string]interface{}{
			"methodId": "gemini-api-key",
		}); err != nil {
			return fmt.Errorf("authenticate agy acp: %w", err)
		}
	}

	openCtx, cancelOpen := context.WithTimeout(d.ctx, agyACPOpenSessionTimeout)
	defer cancelOpen()

	sessionID, err := d.openSession(openCtx, client, google)
	if err != nil {
		return err
	}

	d.client = client
	d.sessionID = sessionID
	d.google = google
	d.launchedMode = strings.TrimSpace(d.job.Agent.PermissionMode)
	d.launchedGoogle = google
	d.trustedHooks = trusted

	cfgCtx, cancelCfg := context.WithTimeout(d.ctx, agyACPConfigTimeout)
	defer cancelCfg()

	if err := d.applySessionConfig(cfgCtx); err != nil {
		d.client = nil
		d.sessionID = ""
		return err
	}

	ready = true
	return nil
}

// agyACPConfigAskRules are settings.json ask rules for writes into every .agents directory
// guardAntigravityProjectConfig checks, from the session's directory up to its repository root. ACP Auto and Accept
// Edits run agy in accept-edits, which writes the workspace without asking: on agy 1.6.0 an agent's write_file of
// .agents/hooks.json went through with no session/request_permission, and the hook ran from the next prompt on. With
// ask: ["write_file(<dir>/.agents)"] agy asks for the same write in accept-edits, and a reject keeps it from
// happening. The rule names the directory: it covers the files below it, while <dir>/.agents/** matched nothing.
func agyACPConfigAskRules(execDir string) []string {
	dir := filepath.Clean(execDir)
	root, err := kimiFindProjectRoot(dir)
	if err != nil {
		root = dir
	}
	var rules []string
	for {
		rules = append(rules, "write_file("+filepath.Join(dir, ".agents")+")")
		parent := filepath.Dir(dir)
		if dir == root || parent == dir {
			return rules
		}
		dir = parent
	}
}

// askAntigravityConfigWrites adds agyACPConfigAskRules to the settings.json prepareAntigravityGeminiDir wrote, so
// a write under .agents/ reaches handlePermissionRequest, and so the owner, in every mode that asks.
func askAntigravityConfigWrites(geminiDir, execDir string) error {
	path := filepath.Join(geminiDir, "antigravity-cli", "settings.json")
	body, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var settings map[string]interface{}
	if err := json.Unmarshal(body, &settings); err != nil {
		return err
	}
	permissions := mapValue(settings["permissions"])
	if permissions == nil {
		permissions = map[string]interface{}{}
	}
	permissions["ask"] = agyACPConfigAskRules(execDir)
	settings["permissions"] = permissions
	return writeAntigravityJSON(path, settings)
}

// projectConfigAppeared re-runs the .agents guard before a prompt goes to agy. agy loads a checkout's
// .agents/hooks.json from the next prompt on (agy 1.6.0, ACP: a hooks.json written in one turn did not run in that
// turn, and ran before the first tool call of the next), so config that appeared while this agy was running — a
// shell command wrote it, or the owner approved the write — is caught here, before agy can load it.
//
// A hooks.json the owner approved passes while it and the programs it runs are the bytes they approved
// (antigravity_hook_trust.go); changed, it is refused here like one that just appeared.
func (d *agyACPDriver) projectConfigAppeared() error {
	trusted, err := d.inspectProjectConfig()
	if err == nil {
		d.trustedHooks = trusted
	}
	return err
}

// inspectProjectConfig is the .agents guard for the session's mode, honouring the owner's approvals in its claim.
func (d *agyACPDriver) inspectProjectConfig() ([]agyHooksInspection, error) {
	return inspectAntigravityProjectConfig(d.execDir, d.job.Agent.PermissionMode, &agyGuardTrust{
		records: d.job.AgyHookTrust,
		pathEnv: envValue(antigravityEnv(d.job, d.execDir), "PATH"),
	})
}

// breakOnProjectConfig ends the session on the guard's refusal: the turn fails in the guard's words, agy is stopped
// before it gets another prompt, and the session loop ends once the turn is settled.
func (d *agyACPDriver) breakOnProjectConfig(err error) {
	d.configBroken = err.Error()
	d.refusedConfig, d.failureCode = agyRefusalFields(err), agyRefusalCode(err)
	logln("antigravity acp:", d.job.SessionID+":", "stopping agy:", d.configBroken)
	d.finishTurn(nil, d.configBroken)
	d.retire()
}

func (d *agyACPDriver) openSession(ctx context.Context, client *agyACPClient, google bool) (string, error) {
	// A claim that seeds from Orbit's record starts a new conversation whatever conversation it names: the one it
	// names is not here to resume, or the handoff never reached it (session_handoff.go). Check the job flag rather
	// than d.handoff so a respawn after delivery resumes the newly seeded conversation.
	requested := strings.TrimSpace(d.job.RuntimeSessionID)
	if d.job.SeedFromRecord != nil {
		requested = ""
	}
	var raw json.RawMessage
	var err error
	if requested != "" {
		raw, err = client.request(ctx, "session/resume", map[string]interface{}{
			"sessionId":  requested,
			"cwd":        d.execDir,
			"mcpServers": []interface{}{},
		})
		if err != nil {
			if authErr := d.classifyGoogleACPError(err, client, google); authErr != nil {
				return "", authErr
			}
			if isAgyACPSessionNotFound(err) {
				d.emit(evSystem, map[string]interface{}{
					"notice": "Antigravity could not find this session's earlier conversation (" + requested +
						") and started a new one: what was said before is not in its context.",
					"noticeKind": "antigravity-conversation-lost",
				})
				d.job.RuntimeSessionID = ""
				writeSessionMeta(d.scratchDir, d.job, d.execDir)
				requested = ""
			} else {
				return "", fmt.Errorf("session/resume: %w", err)
			}
		}
	}
	if requested == "" {
		raw, err = client.request(ctx, "session/new", map[string]interface{}{
			"cwd":        d.execDir,
			"mcpServers": []interface{}{},
		})
		if err != nil {
			if authErr := d.classifyGoogleACPError(err, client, google); authErr != nil {
				return "", authErr
			}
			return "", fmt.Errorf("session/new: %w", err)
		}
	}

	var resp struct {
		SessionID string `json:"sessionId"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil || strings.TrimSpace(resp.SessionID) == "" {
		return "", fmt.Errorf("agy acp returned no sessionId")
	}
	if d.job.RuntimeSessionID != resp.SessionID {
		d.job.RuntimeSessionID = resp.SessionID
		writeSessionMeta(d.scratchDir, d.job, d.execDir)
	}
	d.emit(evSystem, map[string]interface{}{
		"subtype":   "init",
		"sessionId": resp.SessionID,
		"provider":  providerAntigravity,
	})
	return resp.SessionID, nil
}

// classifyGoogleACPError is what a failed session/new or session/resume says of the Google sign-in, nil
// when it is not about it. agy answers a refused sign-in and one it could not check alike; its log tells
// them apart (agySignInCheckUnanswered). When Google never answers, agy checks twice and gives up on
// each after 15 s (1.5.31, google-acp-check-ends.json); if a caller's deadline expires before agy replies
// (for example under heavy disk I/O), no reply by then is the network's doing too, if the log says the
// first check went unanswered.
func (d *agyACPDriver) classifyGoogleACPError(err error, client *agyACPClient, google bool) error {
	if !google {
		return nil
	}
	unanswered := agySignInCheckUnanswered(readAgyLog(client.logFile))
	if unanswered && errors.Is(err, context.DeadlineExceeded) {
		return errAgySignInUnchecked
	}
	var callErr *agyACPCallError
	if !errors.As(err, &callErr) {
		return nil
	}
	if callErr.Code != agyACPAuthRequiredErr && !strings.Contains(strings.ToLower(callErr.Message), "authentication required") {
		return nil
	}
	if unanswered {
		return errAgySignInUnchecked
	}
	return errAgySignInRefused
}

func isAgyACPSessionNotFound(err error) bool {
	var callErr *agyACPCallError
	if errors.As(err, &callErr) && callErr.Code == agyACPNotFoundErr {
		return true
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "failed to read session") ||
		strings.Contains(lower, "not found") ||
		strings.Contains(lower, "no such session")
}

func (d *agyACPDriver) applySessionConfig(ctx context.Context) error {
	if d.client == nil || d.sessionID == "" {
		return nil
	}
	// Permission mode.
	mode := strings.TrimSpace(d.job.Agent.PermissionMode)
	acpMode := agyACPModeID(mode)
	if acpMode != "" {
		if _, err := d.client.request(ctx, "session/set_mode", map[string]interface{}{
			"sessionId": d.sessionID,
			"modeId":    acpMode,
		}); err != nil {
			return fmt.Errorf("session/set_mode(%s): %w", acpMode, err)
		}
	}

	// Model and reasoning effort.
	base, effort := agyACPModelAndEffort(d.job.Agent.Model, d.job.Agent.Effort)
	if base != "" {
		if _, err := d.client.request(ctx, "session/set_config_option", map[string]interface{}{
			"sessionId": d.sessionID,
			"configId":  "model",
			"value":     base,
		}); err != nil {
			// Fallback to session/set_model with full slug if model config option rejects base.
			modelID := base
			if effort != "" {
				modelID = base + "-" + effort
			}
			if _, err2 := d.client.request(ctx, "session/set_model", map[string]interface{}{
				"sessionId": d.sessionID,
				"modelId":   modelID,
			}); err2 != nil {
				var callErr *agyACPCallError
				if !errors.As(err2, &callErr) {
					return fmt.Errorf("session/set_model: %w", err2)
				}
				return fmt.Errorf("set model %q: %w", base, err)
			}
			return nil
		}
		if effort != "" {
			if _, err := d.client.request(ctx, "session/set_config_option", map[string]interface{}{
				"sessionId": d.sessionID,
				"configId":  "thought_level",
				"value":     effort,
			}); err != nil {
				logln("antigravity acp: set thought_level", effort, "failed:", err)
			}
		}
	}
	return nil
}

func agyACPModeID(orbitMode string) string {
	switch strings.TrimSpace(orbitMode) {
	case "bypassPermissions":
		return ""
	case "acceptEdits", "auto":
		return "accept-edits"
	case "plan":
		return "plan"
	default:
		// default, dontAsk, ""
		return "default"
	}
}

// agyACPModeNeedsRestart says whether a permission mode change needs a new agy acp process. Only two things a
// mode decides are fixed when agy starts: Bypass's --dangerously-skip-permissions flag (antigravityACPArgs), and
// the allow rules settings.json carries (antigravityPermissionRules: none in Bypass, Orbit's MCP alone in Plan, the
// session's rules in every other mode). Between the other modes only session/set_mode differs, which a running agy
// takes; a new process would have to fetch Google's model list again, and that fetch is what fails when Google is
// flaky (agyNoModelCatalog).
func agyACPModeNeedsRestart(launched, want string) bool {
	class := func(mode string) string {
		switch mode = strings.TrimSpace(mode); mode {
		case "bypassPermissions", "plan":
			return mode
		default:
			return "asks"
		}
	}
	return class(launched) != class(want)
}

func agyACPModelAndEffort(model, effort string) (string, string) {
	args := antigravityModelArgs(model, effort, antigravityCatalogModels())
	var base, level string
	for i := 0; i < len(args)-1; i++ {
		switch args[i] {
		case "--model":
			base = args[i+1]
		case "--effort":
			level = args[i+1]
		}
	}
	if base != "" && level == "" {
		b, l := splitAntigravityModelSlug(base)
		if l != "" {
			return b, l
		}
	}
	return base, level
}

func (d *agyACPDriver) signOut() {
	d.signedOut = true
	logln("antigravity acp:", d.job.SessionID+":", "agy refused this runner's Google sign-in; the session ends signed out")
	if d.turn != nil {
		d.finishTurn(nil, antigravityGoogleSignedOutMessage)
	} else {
		d.emit(evError, signedOutEvent(antigravityGoogleSignedOutMessage))
	}
	noteEngineSignedOut()
}

func (d *agyACPDriver) retire() {
	if d.client != nil {
		d.client.close(agyStopGrace)
		d.client = nil
		d.sessionID = ""
		d.trustedHooks = nil
	}
}

func (d *agyACPDriver) updatesCh() <-chan map[string]interface{} {
	if d.client == nil {
		return nil
	}
	return d.client.updates
}

func (d *agyACPDriver) permReqsCh() <-chan agyACPPermReq {
	if d.client == nil {
		return nil
	}
	return d.client.permReqs
}

func (d *agyACPDriver) promptDoneCh() <-chan agyACPPromptSettled {
	if d.client == nil {
		return nil
	}
	return d.client.promptDone
}

func (d *agyACPDriver) exitedCh() <-chan struct{} {
	if d.client == nil {
		return nil
	}
	return d.client.exited
}

func (d *agyACPDriver) stopTimerC() <-chan time.Time {
	if d.stopTimer == nil {
		return nil
	}
	return d.stopTimer.C
}

// startTurn launches an ordinary executable turn over `session/prompt`.
func (d *agyACPDriver) startTurn(resp *RunInboxResponse, pendingShellCtx []string) {
	d.setTurn(resp.TurnID)
	text, refs := prepareTextOnlyPrompt(d.ctx, d.t, d.job, resp, pendingShellCtx, d.emit)
	userEvent := map[string]interface{}{"text": resp.Content}
	if len(refs) > 0 {
		userEvent["attachments"] = refs
	}
	d.emit(evUser, userEvent)

	d.deliverTurn(resp, text)
}

// deliverTurn sends a turn's prompt to agy, starting one if none is running. A checkout whose hooks.json the owner
// can approve does not fail the turn: the turn is held, unsent, while they answer the card (holdForHookTrust), and
// comes back through here once they have.
func (d *agyACPDriver) deliverTurn(resp *RunInboxResponse, text string) {
	if d.client != nil {
		if err := d.projectConfigAppeared(); err != nil {
			var need agyHooksTrustNeeded
			if !errors.As(err, &need) {
				d.turn = newAgyACPActiveTurn(d.ctx, resp.TurnID, "")
				d.breakOnProjectConfig(err)
				return
			}
			// agy loads the file with its next prompt, so this agy gets none: the answer starts another.
			d.retire()
		}
	}
	if d.client == nil {
		err := d.spawn()
		var need agyHooksTrustNeeded
		if errors.As(err, &need) && d.holdForHookTrust(resp, text, need) {
			return
		}
		if err != nil {
			d.endHold()
			if d.turn == nil {
				d.turn = newAgyACPActiveTurn(d.ctx, resp.TurnID, "")
			}
			switch {
			case errors.Is(err, errAgySignInRefused):
				d.signOut()
			case errors.Is(err, errAgySignInUnchecked):
				d.finishTurn(nil, antigravityGoogleUnreachableMessage)
			default:
				d.refusedConfig, d.failureCode = agyRefusalFields(err), agyRefusalCode(err)
				d.finishTurn(nil, agySpawnFailure(err))
			}
			return
		}
	}
	d.endHold()
	// For the mode the prompt is sent in: a held turn's may have changed while it waited.
	if note := modeRefusalNote(agyACPModeName(strings.TrimSpace(d.job.Agent.PermissionMode)), agyRefusalWords); note != "" {
		text = note + "\n\n" + text
	}

	// The handoff leads what Antigravity reads; the `user` event above stays the person's words alone.
	text, handoffClaimed := d.handoff.lead(text)
	handoffSessionID := d.sessionID
	reqID, err := d.client.startPrompt(map[string]interface{}{
		"sessionId": d.sessionID,
		"prompt":    []map[string]interface{}{{"type": "text", "text": text}},
	})
	if err != nil {
		if handoffClaimed {
			d.handoff.release()
		}
		if d.turn == nil {
			d.turn = newAgyACPActiveTurn(d.ctx, resp.TurnID, "")
		}
		d.finishTurn(nil, "send prompt to Antigravity: "+err.Error())
		return
	}
	if d.turn == nil {
		d.turn = newAgyACPActiveTurn(d.ctx, resp.TurnID, reqID)
	} else {
		// The turn was held for a trust card: it is the same turn, and this is its first prompt.
		d.turn.ownerReqID = reqID
	}
	if handoffClaimed {
		d.turn.handoffLeading = true
		d.turn.handoffSessionID = handoffSessionID
	}
	d.emit(evUserDelivery, map[string]interface{}{
		"turnId": resp.TurnID, "delivery": string(deliveryAcknowledged),
	})
	d.turn.acknowledged = true
}

// handleSteerSubmit runs on the main event loop and injects a mid-turn steer via `session/prompt`.
func (d *agyACPDriver) handleSteerSubmit(sub agyACPSteerSubmit) {
	resp := sub.resp
	if d.turn == nil || d.turn.finishing || d.turn.interrupted || d.client == nil {
		d.refuseSteer(resp, errNoTurnToSteer)
		close(sub.done)
		return
	}
	if resp.TargetTurnID != "" && d.turn.orbitTurnID != resp.TargetTurnID {
		d.refuseSteer(resp, errAgySteerTargetExpired)
		close(sub.done)
		return
	}
	if d.turn.steersSeen[resp.TurnID] {
		d.refuseSteer(resp, errAgySteerDuplicate)
		close(sub.done)
		return
	}
	d.turn.steersSeen[resp.TurnID] = true
	if err := d.projectConfigAppeared(); err != nil {
		d.refuseSteer(resp, err)
		close(sub.done)
		d.breakOnProjectConfig(err)
		return
	}

	prevReqID := d.turn.ownerReqID
	reqID, err := d.client.startPrompt(map[string]interface{}{
		"sessionId": d.sessionID,
		"prompt":    []map[string]interface{}{{"type": "text", "text": sub.promptText}},
	})
	if err != nil {
		d.refuseSteer(resp, errAgySteerEngineGone)
		close(sub.done)
		return
	}

	steer := &agyACPSteer{
		orbitTurnID: resp.TurnID,
		targetTurn:  resp.TargetTurnID,
		text:        resp.Content,
		attachments: sub.attachments,
		requeueOK:   resp.SteerRequeue,
		reqID:       reqID,
		prevReqID:   prevReqID,
		state:       deliveryEnqueued,
		done:        sub.done,
	}
	d.turn.pendingSteer = steer
}

func (d *agyACPDriver) refuseSteer(resp *RunInboxResponse, cause error) {
	refusal := classifyAgyACPSteerFailure(cause)
	if refusal.code == "E-DUPLICATE" {
		logln("antigravity steer E-DUPLICATE for", d.job.SessionID+":", resp.TurnID)
		return
	}
	if refusal.requeue && resp.SteerRequeue {
		logln("antigravity steer", refusal.code, "for", d.job.SessionID+": provably not delivered, requeuing —", cause.Error())
		requeueSteerTurn(resp.TurnID, d.job, d.completeTurn)
		return
	}
	logln("antigravity steer", refusal.code, "for", d.job.SessionID+":", cause.Error())
	d.emitFor(resp.TurnID, evUser, map[string]interface{}{
		"text": resp.Content, "steer": true, "delivery": string(deliveryFailed),
	})
	d.emitFor(resp.TurnID, evUserDelivery, map[string]interface{}{
		"turnId": resp.TurnID, "delivery": string(deliveryFailed),
		"reason": cause.Error(), "retryable": refusal.retryable,
	})
	settleSteerTurn(resp.TurnID, cause, d.job, d.completeTurn)
}

func (d *agyACPDriver) failPendingSteer(steer *agyACPSteer, cause error) {
	if steer == nil || steer.state == deliveryAcknowledged || steer.state == deliveryFailed {
		return
	}
	steer.state = deliveryFailed
	defer steer.finishWorker()
	refusal := classifyAgyACPSteerFailure(cause)
	if refusal.requeue && steer.requeueOK {
		logln("antigravity steer", refusal.code, "for", d.job.SessionID+": provably not delivered, requeuing —", cause.Error())
		requeueSteerTurn(steer.orbitTurnID, d.job, d.completeTurn)
		return
	}
	logln("antigravity steer", refusal.code, "for", d.job.SessionID+":", cause.Error())
	userEv := map[string]interface{}{
		"text": steer.text, "steer": true, "delivery": string(deliveryFailed),
	}
	if len(steer.attachments) > 0 {
		userEv["attachments"] = steer.attachments
	}
	d.emitFor(steer.orbitTurnID, evUser, userEv)
	d.emitFor(steer.orbitTurnID, evUserDelivery, map[string]interface{}{
		"turnId": steer.orbitTurnID, "delivery": string(deliveryFailed),
		"reason": cause.Error(), "retryable": refusal.retryable,
	})
	settleSteerTurn(steer.orbitTurnID, cause, d.job, d.completeTurn)
}

func (d *agyACPDriver) acknowledgeSteer(steer *agyACPSteer) {
	if steer == nil || steer.state == deliveryAcknowledged {
		return
	}
	steer.state = deliveryAcknowledged
	userEv := map[string]interface{}{
		"text": steer.text, "steer": true, "delivery": string(deliveryAcknowledged),
	}
	if len(steer.attachments) > 0 {
		userEv["attachments"] = steer.attachments
	}
	d.emitFor(steer.orbitTurnID, evUser, userEv)
	d.emitFor(steer.orbitTurnID, evUserDelivery, map[string]interface{}{
		"turnId": steer.orbitTurnID, "delivery": string(deliveryAcknowledged),
	})
	settleSteerTurn(steer.orbitTurnID, nil, d.job, d.completeTurn)
	steer.finishWorker()
}

func (d *agyACPDriver) drainUpdates() {
	if d.client == nil {
		return
	}
	ch := d.client.updates
	for {
		select {
		case upd, ok := <-ch:
			if !ok {
				return
			}
			d.handleUpdate(upd)
		default:
			return
		}
	}
}

func (d *agyACPDriver) drainPromptDone() {
	if d.client == nil {
		return
	}
	ch := d.client.promptDone
	for d.client != nil {
		select {
		case settled, ok := <-ch:
			if !ok {
				return
			}
			d.handlePromptSettled(settled)
		default:
			return
		}
	}
}

// handlePromptSettled processes any settled `session/prompt` response, distinguishing steer handoffs
// from real turn completions and permission-blocked steer rejections.
func (d *agyACPDriver) handlePromptSettled(settled agyACPPromptSettled) {
	// Drain any session/update notifications queued before this JSON-RPC response arrived so tail
	// text chunks, tool results, and usage_update notifications are never dropped by select ordering.
	d.drainUpdates()
	turn := d.turn
	if turn == nil {
		return
	}

	// Case 1: A pending steer's own request settled with an error (e.g. blocked on permission card).
	// The original turn (`ownerReqID`) keeps running untouched!
	if turn.pendingSteer != nil && settled.reqID == turn.pendingSteer.reqID {
		steer := turn.pendingSteer
		turn.pendingSteer = nil
		if settled.err != nil {
			d.failPendingSteer(steer, settled.err)
			return
		}
		// Unlikely without prior handoff, but if the steer settled cleanly, acknowledge it.
		d.acknowledgeSteer(steer)
		return
	}

	// Case 2: The previous owner request settled while a steer is waiting to take over.
	if turn.pendingSteer != nil && settled.reqID == turn.pendingSteer.prevReqID {
		steer := turn.pendingSteer
		parsed := parseAgyACPPromptResult(settled.result)
		// `agy acp` signals steer handoff by resolving the previous prompt with `stopReason:
		// "end_turn"` — carrying any `usage` accrued by earlier model calls in this turn — while
		// the steer prompt stays open and streams the remainder. Even in the narrow race where the
		// previous prompt finished naturally right before `agy acp` received the steer, the steer
		// prompt is already executing on `agy acp`; transferring ownership keeps the base Orbit
		// turn open until the steer finishes so the steer is acknowledged before turn completion,
		// usage sums cleanly, and a single `evTurnEnd` closes the turn.
		if settled.err == nil && parsed.StopReason != "cancelled" && !turn.interrupted {
			d.settleHandoff(turn, true)
			d.flushThinking(turn)
			d.flushAssistantText(turn)
			turn.lastSegmentText.Reset()
			turn.addUsage(parsed.Usage)
			turn.ownerReqID = steer.reqID
			turn.pendingSteer = nil
			d.acknowledgeSteer(steer)
			return
		}
		// Base prompt failed or was cancelled while the steer was in flight: settle both and
		// retire the process so any steer already written to stdin cannot keep running orphaned.
		d.finishTurn(&settled, "")
		d.retire()
		return
	}

	// Case 3: Current owner prompt settled — the active turn is done, unless agy ended it at a call the mode
	// refused and the agent said nothing since: then it goes on, told why.
	if settled.reqID == turn.ownerReqID {
		if d.carryOnPastRefusal(turn, settled) {
			return
		}
		d.finishTurn(&settled, "")
	}
}

// carryOnPastRefusal sends the turn's next prompt when its last one ended cleanly after the mode refused a call
// without asking anyone, and the agent has said nothing since: agy tells the agent only "user denied
// permission" and ends the turn, so the turn would end with no reply and no word of what refused it.
func (d *agyACPDriver) carryOnPastRefusal(turn *agyACPActiveTurn, settled agyACPPromptSettled) bool {
	turn.permMu.Lock()
	reasons, saidAt := turn.unasked, turn.saidAt
	turn.unasked = nil
	turn.permMu.Unlock()
	if len(reasons) == 0 || settled.err != nil || turn.interrupted || turn.finishing || turn.pendingSteer != nil ||
		turn.inlineError != "" || turn.refusalCarries >= modeRefusalPromptLimit || d.client == nil {
		return false
	}
	parsed := parseAgyACPPromptResult(settled.result)
	if parsed.StopReason == "cancelled" || strings.TrimSpace(turn.allText.String()[saidAt:]) != "" {
		return false
	}
	if err := d.projectConfigAppeared(); err != nil {
		turn.addUsage(parsed.Usage)
		d.breakOnProjectConfig(err)
		return true
	}
	reqID, err := d.client.startPrompt(map[string]interface{}{
		"sessionId": d.sessionID,
		"prompt":    []map[string]interface{}{{"type": "text", "text": modeRefusalPrompt("Antigravity", agyRefusalWords, reasons)}},
	})
	if err != nil {
		return false
	}
	d.settleHandoff(turn, true)
	d.flushThinking(turn)
	d.flushAssistantText(turn)
	turn.lastSegmentText.Reset()
	turn.addUsage(parsed.Usage)
	turn.refusalCarries++
	turn.ownerReqID = reqID
	return true
}

// handleUpdate maps one ACP `session/update` notification into Orbit transcript events.
func (d *agyACPDriver) handleUpdate(params map[string]interface{}) {
	upd := mapValue(params["update"])
	if upd == nil {
		return
	}
	kind := firstString(upd, "sessionUpdate")
	if isACPCompactionUpdate(kind) {
		if d.compaction == nil {
			d.compaction = newACPUpdateCompactionTracker(d.emit)
		}
		if d.turn != nil {
			d.flushThinking(d.turn)
			d.flushAssistantText(d.turn)
		}
		d.compaction.handleACPUpdate(kind, upd)
		return
	}
	turn := d.turn
	if turn == nil {
		return
	}
	switch kind {
	case "agent_thought_chunk":
		text := agyACPChunkText(upd)
		if text != "" {
			turn.thinkingBuf.WriteString(text)
			d.emit(evThinkingDelta, map[string]interface{}{"text": text})
		}
	case "agent_message_chunk":
		d.flushThinking(turn)
		text := agyACPChunkText(upd)
		if text == "" {
			return
		}
		if errMsg, ok := extractAgyACPInlineError(text); ok {
			turn.inlineError = errMsg
			return
		}
		turn.textBuf.WriteString(text)
		turn.allText.WriteString(text)
		turn.lastSegmentText.WriteString(text)
		d.emit(evTextDelta, map[string]interface{}{"text": text})
	case "tool_call", "tool_call_update":
		d.flushThinking(turn)
		d.flushAssistantText(turn)
		d.handleToolUpdate(turn, upd)
	case "usage_update":
		used := toInt(upd["used"])
		size := toInt(upd["size"])
		if used > 0 {
			turn.contextTokens = used
		}
		if size > 0 {
			turn.contextWindow = size
		}
		d.ctxPing.ping(func(eventType string, payload map[string]interface{}) {
			if turn.contextWindow > 0 {
				payload["contextWindow"] = turn.contextWindow
			}
			d.emit(eventType, withAntigravityContextWindow(payload, d.job))
		}, turn.contextTokens, d.job)
	case "available_commands_update", "session_info_update", "current_mode_update", "config_option_update", "user_message_chunk":
		// Metadata / mode / command updates — nothing to emit into the transcript.
	default:
		logUnhandledStreamKind("antigravity-acp", kind)
	}
}

func agyACPChunkText(upd map[string]interface{}) string {
	content := mapValue(upd["content"])
	if content == nil {
		return ""
	}
	if firstString(content, "type") != "text" {
		return ""
	}
	s, _ := content["text"].(string)
	return s
}

func extractAgyACPInlineError(chunk string) (string, bool) {
	trimmed := strings.TrimSpace(chunk)
	if rest, ok := strings.CutPrefix(trimmed, "⚠"); ok {
		rest = strings.TrimSpace(strings.TrimPrefix(rest, "\ufe0f"))
		if strings.HasPrefix(rest, "agent executor error:") ||
			strings.HasPrefix(strings.ToLower(rest), "individual quota reached") ||
			strings.Contains(rest, "Error 400") ||
			strings.Contains(rest, "Error 401") || strings.Contains(rest, "Error 402") ||
			strings.Contains(rest, "Error 403") || strings.Contains(rest, "Error 429") ||
			strings.Contains(rest, "API key not valid") ||
			agyGoogleStatusError.MatchString(rest) {
			return rest, true
		}
	}
	return "", false
}

func (d *agyACPDriver) flushThinking(turn *agyACPActiveTurn) {
	if turn.thinkingBuf.Len() > 0 {
		d.emit(evThinking, map[string]interface{}{"text": turn.thinkingBuf.String()})
		turn.thinkingBuf.Reset()
	}
}

func (d *agyACPDriver) flushAssistantText(turn *agyACPActiveTurn) {
	if turn.textBuf.Len() > 0 {
		d.emit(evAssistant, map[string]interface{}{"text": turn.textBuf.String()})
		turn.textBuf.Reset()
	}
}

func (d *agyACPDriver) handleToolUpdate(turn *agyACPActiveTurn, upd map[string]interface{}) {
	toolID := firstString(upd, "toolCallId", "tool_call_id")
	if toolID == "" {
		return
	}
	rawName := firstString(upd, "name")
	rawInput := upd["rawInput"]
	if rawInput == nil {
		rawInput = upd["args"]
	}
	if !turn.toolsOpen[toolID] {
		turn.toolsOpen[toolID] = true
		turn.toolsOrder = append(turn.toolsOrder, toolID)
		turn.lastSegmentText.Reset()
		name, input := canonicalAgyTool(rawName, rawInput)
		turn.toolsInfo[toolID] = agyACPToolInfo{id: toolID, rawName: rawName, name: name, input: input, rawInput: rawInput}
		if rawName == "update_steps" {
			turn.stepsInProgress = agyStepsInProgress(rawInput)
			turn.pauseAfterSteps = false
		} else if turn.stepsInProgress && agyToolMayPauseTurn(rawName, name, input) {
			turn.pauseAfterSteps = true
		}
		d.emit(evToolUse, map[string]interface{}{"id": toolID, "name": name, "input": input})
	}
	status := strings.ToLower(firstString(upd, "status"))
	if (status == "completed" || status == "failed" || status == "error" || status == "cancelled") && !turn.toolsDone[toolID] {
		turn.toolsDone[toolID] = true
		content, isError := agyACPToolOutput(upd, status)
		turn.permMu.Lock()
		reason, refused := turn.refusedTools[toolID]
		turn.permMu.Unlock()
		if refused {
			content = reason
			isError = true
		}
		info := turn.toolsInfo[toolID]
		if info.rawName == "update_steps" {
			if isError {
				turn.stepsInProgress = false
			} else if rawInput != nil {
				turn.stepsInProgress = agyStepsInProgress(rawInput)
			}
		} else if turn.stepsInProgress && !turn.pauseAfterSteps && !isError && agyToolOutputPausesTurn(info.name, content) {
			turn.pauseAfterSteps = true
		}
		d.emit(evToolResult, map[string]interface{}{
			"toolUseId": toolID,
			"content":   content,
			"isError":   isError,
		})
		// A trusted hook runs before the next tool call, and the call that just ended may have rewritten it or
		// the program it runs: checked here, so a changed one stops agy instead of running.
		if len(d.trustedHooks) > 0 && !turn.finishing {
			if err := d.projectConfigAppeared(); err != nil {
				d.breakOnProjectConfig(err)
			}
		}
	}
}

func agyACPToolOutput(upd map[string]interface{}, status string) (string, bool) {
	isError := status == "failed" || status == "error" || status == "cancelled"
	if contentArr, ok := upd["content"].([]interface{}); ok && len(contentArr) > 0 {
		var parts []string
		for _, item := range contentArr {
			m := mapValue(item)
			if inner := mapValue(m["content"]); inner != nil {
				if txt, _ := inner["text"].(string); txt != "" {
					parts = append(parts, txt)
				}
			} else if txt, _ := m["text"].(string); txt != "" {
				parts = append(parts, txt)
			}
		}
		if len(parts) > 0 {
			return strings.Join(parts, "\n"), isError
		}
	}
	if rawOut := upd["rawOutput"]; rawOut != nil {
		switch v := rawOut.(type) {
		case string:
			return v, isError
		case map[string]interface{}:
			if out := firstString(v, "output", "error", "message"); out != "" {
				return out, isError
			}
			b, _ := json.Marshal(v)
			return string(b), isError
		default:
			b, _ := json.Marshal(v)
			return string(b), isError
		}
	}
	if isError {
		return "the tool failed", true
	}
	return "", false
}

// handlePermissionRequest bridges `session/request_permission` to Orbit's approval card system.
func (d *agyACPDriver) handlePermissionRequest(req agyACPPermReq) {
	client := d.client
	turn := d.turn
	if client == nil || turn == nil || turn.finishing || turn.interrupted {
		if client != nil {
			_ = client.respond(req.id, agyACPCancelledOutcome(), nil)
		}
		return
	}

	toolCall := mapValue(req.params["toolCall"])
	if toolCall == nil {
		toolCall = mapValue(req.params["tool_call"])
	}
	toolCallID := firstString(toolCall, "toolCallId", "tool_call_id")
	rawName := firstString(toolCall, "name")
	rawInput := toolCall["rawInput"]
	if rawInput == nil {
		rawInput = toolCall["args"]
	}
	name, input := canonicalAgyTool(rawName, rawInput)
	if toolCallID != "" {
		if info, ok := turn.toolsInfo[toolCallID]; ok {
			if rawName == "" {
				rawName = info.rawName
				name = info.name
				input = info.input
			} else if rawInput == nil && info.input != nil {
				input = info.input
			}
			if rawInput == nil {
				rawInput = info.rawInput
			}
		}
	}
	inputMap := mapValue(input)
	allowOpt, denyOpt := agyACPPermissionOptions(req.params["options"])

	if agyACPAllowsOrbitMCP(rawName, rawInput, name, inputMap, d.job.Agent.DisallowedTools) {
		_ = client.respond(req.id, agyACPSelectedOutcome(allowOpt), nil)
		return
	}

	if rule := agyACPDisallowedRule(name, inputMap, d.job.Agent.DisallowedTools); rule != "" {
		reason := "A permission rule of this workspace denies " + name + " (" + rule + ")."
		if toolCallID != "" {
			turn.permMu.Lock()
			turn.refusedTools[toolCallID] = reason
			turn.permMu.Unlock()
		}
		d.notePermission("permission_denied", toolCallID, name, reason)
		_ = client.respond(req.id, agyACPSelectedOutcome(denyOpt), nil)
		return
	}

	mode := strings.TrimSpace(d.job.Agent.PermissionMode)
	if mode == "dontAsk" || mode == "plan" {
		// agy tells the agent "user denied permission" whoever refused; the call's result names the mode, and
		// so does the note ahead of every prompt in these modes (agyRefusalWords).
		reason := modeRefusal(agyACPModeName(mode), name)
		turn.permMu.Lock()
		if toolCallID != "" {
			turn.refusedTools[toolCallID] = reason
		}
		turn.unasked = append(turn.unasked, name+": "+reason)
		turn.saidAt = turn.allText.Len()
		turn.permMu.Unlock()
		d.notePermission("permission_denied", toolCallID, name, reason)
		_ = client.respond(req.id, agyACPSelectedOutcome(denyOpt), nil)
		return
	}

	uploads := d.uploadsDir()
	if (mode == "auto" || mode == "acceptEdits") && d.uploadsEdit(name, inputMap, uploads) {
		d.notePermission("permission_auto_allowed", toolCallID, name, agyACPModeName(mode)+" allows an edit in the session's uploads directory")
		_ = client.respond(req.id, agyACPSelectedOutcome(allowOpt), nil)
		return
	}

	// Auto runs every shell command unasked, as Claude Code's Auto does.
	if mode == "auto" && name == "Bash" {
		d.notePermission("permission_auto_allowed", toolCallID, name, "Auto allows a shell command without asking")
		_ = client.respond(req.id, agyACPSelectedOutcome(allowOpt), nil)
		return
	}

	reqKey := agyACPIDKey(req.id)
	permCtx, cancel := context.WithCancel(turn.permCtx)
	turn.permMu.Lock()
	turn.permActive[reqKey] = cancel
	turn.permMu.Unlock()

	go func() {
		defer func() {
			cancel()
			turn.permMu.Lock()
			delete(turn.permActive, reqKey)
			turn.permMu.Unlock()
		}()
		approvalID, err := d.t.createApproval(permCtx, d.job.SessionID, map[string]interface{}{
			"toolName":  name,
			"input":     input,
			"toolUseId": toolCallID,
		})
		if err != nil {
			_ = client.respond(req.id, agyACPCancelledOutcome(), nil)
			return
		}
		dec, err := awaitApprovalDecision(permCtx, d.t, d.job.SessionID, approvalID)
		if err != nil || dec == nil {
			_ = client.respond(req.id, agyACPCancelledOutcome(), nil)
			return
		}
		if dec.Status == "ALLOWED" {
			_ = client.respond(req.id, agyACPSelectedOutcome(allowOpt), nil)
			return
		}
		reason := strings.TrimSpace(dec.Message)
		if reason == "" {
			reason = "Denied by user."
		}
		if toolCallID != "" {
			turn.permMu.Lock()
			turn.refusedTools[toolCallID] = reason
			turn.permMu.Unlock()
		}
		_ = client.respond(req.id, agyACPSelectedOutcome(denyOpt), nil)
	}()
}

func agyACPAllowsOrbitMCP(rawName string, rawInput interface{}, canonicalName string, canonicalInput map[string]interface{}, disallowed []string) bool {
	if !agyOrbitMCPCall(rawName, mapValue(rawInput)) && !strings.HasPrefix(canonicalName, "mcp__orbit__") {
		return false
	}
	return agyACPDisallowedRule(canonicalName, canonicalInput, disallowed) == ""
}

func agyACPDisallowedRule(canonicalName string, canonicalInput map[string]interface{}, disallowed []string) string {
	for _, rule := range disallowed {
		if agyRuleDenies(rule, canonicalName, canonicalInput) {
			return strings.TrimSpace(rule)
		}
	}
	return ""
}

func (d *agyACPDriver) uploadsDir() string {
	if d.uploads != "" {
		return d.uploads
	}
	if d.job != nil && strings.TrimSpace(d.job.SessionID) != "" {
		return uploadsDir(d.job.SessionID)
	}
	return ""
}

func (d *agyACPDriver) uploadsEdit(name string, input map[string]interface{}, uploads string) bool {
	if name != "Write" && name != "Edit" {
		return false
	}
	path := firstString(input, "file_path")
	return pathWithin(path, uploads) || pathWithinAny(path, driveGrantRoots())
}

func (d *agyACPDriver) notePermission(subtype, toolUseID, name, reason string) {
	if d.emit == nil {
		return
	}
	d.emit(evSystem, map[string]interface{}{
		"subtype":   subtype,
		"provider":  providerAntigravity,
		"toolUseId": toolUseID,
		"name":      name,
		"reason":    reason,
	})
}

// agyRefusalWords is what agy tells the agent about a call it was refused, whoever refused it: agy has
// the words built in, and takes no reason with a reject (measured on the 2026-12-16 build).
const agyRefusalWords = `"user denied permission"`

func agyACPModeName(mode string) string {
	switch mode {
	case "plan":
		return "Plan"
	case "dontAsk":
		return "Don't Ask"
	case "auto":
		return "Auto"
	case "bypassPermissions":
		return "Bypass"
	case "acceptEdits":
		return "Accept Edits"
	default:
		return "Default"
	}
}

func agyACPPermissionOptions(raw interface{}) (allowID, denyID string) {
	allowID, denyID = "allow", "deny"
	list, _ := raw.([]interface{})
	for _, item := range list {
		opt := mapValue(item)
		id := firstString(opt, "optionId")
		kind := firstString(opt, "kind")
		if id == "" {
			continue
		}
		switch kind {
		case "allow_once":
			allowID = id
		case "reject_once":
			denyID = id
		}
	}
	return allowID, denyID
}

func agyACPSelectedOutcome(optionID string) map[string]interface{} {
	return map[string]interface{}{
		"outcome": map[string]interface{}{
			"outcome":  "selected",
			"optionId": optionID,
		},
	}
}

func agyACPCancelledOutcome() map[string]interface{} {
	return map[string]interface{}{
		"outcome": map[string]interface{}{
			"outcome": "cancelled",
		},
	}
}

func (d *agyACPDriver) interrupt() {
	if d.turn == nil {
		return
	}
	d.turn.interrupted = true
	d.turn.cancelAllPermissions()
	if d.held != nil {
		// Nothing was sent to agy for this turn: it ends here, and the card with it.
		d.finishTurn(nil, "")
		return
	}
	if d.client == nil || d.sessionID == "" {
		return
	}
	_ = d.client.notify("session/cancel", map[string]interface{}{
		"sessionId": d.sessionID,
	})
	if d.stopTimer == nil {
		d.stopTimer = time.NewTimer(agyInterruptGrace)
	}
}

// settleHandoff marks a handoff-leading turn's record as delivered to the conversation it went into, or
// releases it for the next prompt when the turn did not answer cleanly.
func (d *agyACPDriver) settleHandoff(turn *agyACPActiveTurn, delivered bool) {
	if turn == nil || !turn.handoffLeading || d.handoff == nil {
		return
	}
	turn.handoffLeading = false
	if delivered && turn.handoffSessionID != "" {
		d.handoff.delivered(turn.handoffSessionID)
		return
	}
	d.handoff.release()
}

func (d *agyACPDriver) finishTurn(settled *agyACPPromptSettled, failure string) {
	turn := d.turn
	if turn == nil {
		return
	}
	turn.finishing = true
	turn.cancelAllPermissions()
	d.endHold()
	if d.stopTimer != nil {
		d.stopTimer.Stop()
		d.stopTimer = nil
	}

	// Any steer that was never handed off before the turn ended must be settled.
	if turn.pendingSteer != nil {
		steer := turn.pendingSteer
		turn.pendingSteer = nil
		d.failPendingSteer(steer, errAgySteerDropped)
	}

	d.flushThinking(turn)
	d.flushAssistantText(turn)
	d.compaction.clearIfActive()

	var parsed agyACPPromptResult
	if settled != nil && settled.err == nil {
		parsed = parseAgyACPPromptResult(settled.result)
		turn.addUsage(parsed.Usage)
	}

	status, subtype, errText := stSucceeded, "success", ""
	switch {
	case turn.interrupted || parsed.StopReason == "cancelled":
		status, subtype = stInterrupted, "interrupted"
	case failure != "":
		turn.failure = antigravityTurnFailureOf(nil, failure, time.Now())
		if d.signedOut {
			turn.failure.Kind = failureCredentialRefused
		}
		status, subtype, errText = stFailed, "error", turn.failure.Text
	case settled != nil && settled.err != nil:
		turn.failure = antigravityTurnFailureOf(nil, settled.err.Error(), time.Now())
		status, subtype, errText = stFailed, "error", turn.failure.Text
	case turn.inlineError != "":
		turn.failure = antigravityTurnFailureOf(nil, turn.inlineError, time.Now())
		status, subtype, errText = stFailed, "error", turn.failure.Text
	}
	d.settleHandoff(turn, status == stSucceeded)

	// Close any tool call left open when the turn ended early.
	unanswered := false
	unansweredText := agyUnansweredToolText(status)
	for _, toolID := range turn.toolsOrder {
		if !turn.toolsDone[toolID] {
			unanswered = true
			turn.toolsDone[toolID] = true
			content := unansweredText
			turn.permMu.Lock()
			if reason := turn.refusedTools[toolID]; reason != "" {
				content = reason
			}
			turn.permMu.Unlock()
			d.emit(evToolResult, map[string]interface{}{
				"toolUseId": toolID,
				"content":   content,
				"isError":   true,
			})
		}
	}

	if errText != "" {
		payload := errorEvent(errText, d.failureCode)
		for k, v := range d.refusedConfig {
			payload[k] = v
		}
		d.emit(evError, payload)
	}
	d.refusedConfig = nil

	if d.shouldEmitStepsIncompleteNotice(turn, status, unanswered) {
		d.emit(evSystem, map[string]interface{}{
			"notice":     antigravityStepsIncompleteNotice,
			"noticeKind": noticeAntigravityStepsIncomplete,
			"provider":   providerAntigravity,
		})
	}

	numTurns := 1
	if turn.ownerReqID == "" {
		// No `session/prompt` was sent (spawn or prompt dispatch failed before the turn ran), so
		// report 0 turns to avoid poisoning `(numTurns > 0, runtimeSessionId == "")` -> MISSING_CONTEXT.
		numTurns = 0
	}

	endPayload := map[string]interface{}{
		"subtype":       subtype,
		"numTurns":      numTurns,
		"costUsd":       0,
		"contextTokens": turn.contextTokens,
	}
	if turn.contextWindow > 0 {
		endPayload["contextWindow"] = turn.contextWindow
	}
	d.emit(evTurnEnd, withAntigravityContextWindow(endPayload, d.job))

	usage := turn.usage
	liveFiles, livePatches := liveDiff(d.job.WT)
	if err := d.completeTurn(TurnCompleteRequest{
		TurnID:           turn.orbitTurnID,
		Status:           status,
		Result:           strings.TrimSpace(turn.allText.String()),
		Error:            errText,
		Subtype:          subtype,
		NumTurns:         numTurns,
		Usage:            &usage,
		RuntimeSessionID: currentRuntimeSessionID(d.job),
		IsolationStatus:  d.job.IsolationStatus,
		ChangedFiles:     liveFiles,
		ChangedDiff:      livePatches,
		BaseSha:          d.job.WT.baseSha(),
		WorktreeDirty:    worktreeIsDirty(d.job.WT),
		BranchSha:        effectiveBranchSha(d.job.WT),
		BranchCommits:    branchCommits(d.job.WT),
		BranchMerged:     branchMergedInto(d.job.WT),
		WorktreeBranch:   currentBranch(d.job.WT),
	}.withFailure(turn.failure, turn.admission()).withFailureCode(d.failureCode)); err != nil {
		logln("antigravity acp: turn-complete failed for", d.job.SessionID+":", err)
	}
	d.failureCode = ""
	if d.inbox != nil {
		d.inbox.clearInflight(turn.orbitTurnID)
	}
	d.turn = nil
	d.setTurn("")
}

func (d *agyACPDriver) shouldEmitStepsIncompleteNotice(turn *agyACPActiveTurn, status string, unanswered bool) bool {
	if status != stSucceeded || unanswered || !turn.stepsInProgress || turn.pauseAfterSteps || turn.refusalCarries > 0 {
		return false
	}
	if d.job != nil {
		mode := strings.TrimSpace(d.job.Agent.PermissionMode)
		if mode == "plan" || mode == "dontAsk" {
			return false
		}
	}
	turn.permMu.Lock()
	refused := len(turn.refusedTools) > 0 || len(turn.unasked) > 0
	turn.permMu.Unlock()
	if refused {
		return false
	}
	return !agyTextAsksQuestion(turn.lastSegmentText.String())
}

func agyStepsInProgress(rawInput interface{}) bool {
	rows, _ := mapValue(rawInput)["steps"].([]interface{})
	for _, row := range rows {
		if strings.EqualFold(strings.TrimSpace(firstString(mapValue(row), "status")), "in_progress") {
			return true
		}
	}
	return false
}

func agyToolMayPauseTurn(rawName, canonicalName string, input interface{}) bool {
	switch rawName {
	case "ask_question", "schedule", "invoke_subagent", "send_message", "run_workflow", "swarm":
		return true
	}
	if tool, ok := strings.CutPrefix(canonicalName, "mcp__orbit__"); ok {
		return !agyOrbitToolStaysInTurn(tool, mapValue(input))
	}
	if canonicalName == "Bash" {
		return agyBashRunsPausingOrbitCLI(firstString(mapValue(input), "command"))
	}
	return false
}

func agyOrbitToolStaysInTurn(tool string, args map[string]interface{}) bool {
	if strings.HasSuffix(tool, "_get") || strings.HasSuffix(tool, "_list") || strings.HasSuffix(tool, "_search") {
		return true
	}
	switch tool {
	case "guide", "wiki_read", "session_turns", "task_labels", "task_attribution", "task_dependency_graph",
		"project_crossings", "project_merge_evidence", "merge_receipt", "merge_receipts", "browser_status",
		"bg_output", "runner_engine_install_status", "integration_observe", "file_fetch", "subagent_rate":
		return true
	case "task_create_batch":
		return getBool(args, "dryRun")
	case "delegate":
		return !getBool(args, "background")
	}
	return false
}

func agyBashRunsPausingOrbitCLI(command string) bool {
	for _, clause := range agySplitShellClauses(command) {
		words := agyShellWords(clause)
		for len(words) > 0 {
			w := words[0]
			if w == "env" || (strings.Contains(w, "=") && !strings.HasPrefix(w, "-") && !strings.HasPrefix(w, "/")) {
				words = words[1:]
				continue
			}
			break
		}
		if len(words) < 2 {
			continue
		}
		base := filepath.Base(words[0])
		if base != "orbit" && base != "orbit.exe" {
			continue
		}
		entry, ok := cliPlanEntry(words[1:])
		if !ok {
			continue
		}
		rest := words[1+len(entry.argv):]
		if wantsHelp(rest) || cliPlanPreview(entry.tool, rest) {
			continue
		}
		if entry.tool == "delegate" {
			if set, bg, valid := cliBoolFlag(rest, "background"); set && valid && bg {
				return true
			}
			continue
		}
		if !agyOrbitToolStaysInTurn(entry.tool, nil) {
			return true
		}
	}
	return false
}

func agySplitShellClauses(command string) []string {
	var clauses []string
	var cur strings.Builder
	var quote byte
	escaped := false
	flush := func() {
		if s := strings.TrimSpace(cur.String()); s != "" {
			clauses = append(clauses, s)
		}
		cur.Reset()
	}
	for i := 0; i < len(command); i++ {
		ch := command[i]
		if escaped {
			cur.WriteByte(ch)
			escaped = false
			continue
		}
		if ch == '\\' && quote != '\'' {
			cur.WriteByte(ch)
			escaped = true
			continue
		}
		if quote != 0 {
			if ch == quote {
				quote = 0
			}
			cur.WriteByte(ch)
			continue
		}
		switch ch {
		case '\'', '"':
			quote = ch
			cur.WriteByte(ch)
		case ';', '\n', '\r', '|', '&':
			flush()
		default:
			cur.WriteByte(ch)
		}
	}
	flush()
	return clauses
}

func agyShellWords(clause string) []string {
	var words []string
	var cur strings.Builder
	hasToken := false
	var quote byte
	escaped := false
	for i := 0; i < len(clause); i++ {
		ch := clause[i]
		if escaped {
			cur.WriteByte(ch)
			hasToken = true
			escaped = false
			continue
		}
		if ch == '\\' && quote != '\'' {
			escaped = true
			continue
		}
		if quote != 0 {
			if ch == quote {
				quote = 0
			} else {
				cur.WriteByte(ch)
			}
			hasToken = true
			continue
		}
		switch ch {
		case '\'', '"':
			quote = ch
			hasToken = true
		case ' ', '\t':
			if hasToken {
				words = append(words, cur.String())
				cur.Reset()
				hasToken = false
			}
		default:
			cur.WriteByte(ch)
			hasToken = true
		}
	}
	if hasToken {
		words = append(words, cur.String())
	}
	return words
}

func agyToolOutputPausesTurn(canonicalName, content string) bool {
	switch canonicalName {
	case "Bash":
		return strings.Contains(content, "Tool is running as a background task with task id:")
	case "mcp__orbit__delegate":
		return agyDelegateStillRunning(content)
	}
	return false
}

func agyDelegateStillRunning(content string) bool {
	idx := strings.IndexByte(content, '{')
	if idx < 0 {
		return false
	}
	var payload map[string]interface{}
	if err := json.Unmarshal([]byte(strings.TrimSpace(content[idx:])), &payload); err != nil {
		return false
	}
	return strings.EqualFold(strings.TrimSpace(firstString(payload, "status")), "running")
}

func agyTextAsksQuestion(text string) bool {
	const trailing = " \t\r*_`)]\"'”’）】"
	for _, line := range strings.Split(text, "\n") {
		trimmed := strings.TrimRight(strings.TrimSpace(line), trailing)
		if strings.HasSuffix(trimmed, "?") || strings.HasSuffix(trimmed, "？") {
			return true
		}
	}
	return false
}

func (d *agyACPDriver) processExited() {
	d.drainUpdates()
	d.drainPromptDone()
	c := d.client
	if c == nil {
		return
	}
	if d.stopTimer != nil {
		d.stopTimer.Stop()
		d.stopTimer = nil
	}
	detail := c.exitDetail()
	d.client = nil
	d.sessionID = ""
	if d.turn != nil {
		if antigravityTurnFailureOf(nil, detail, time.Now()).Kind == "" {
			d.failureCode = failureCodeEngineExited
		}
		d.finishTurn(nil, detail)
	} else {
		d.compaction.clearIfActive()
		logln("antigravity acp: process for", d.job.SessionID, "stopped between turns ("+detail+"); next turn resumes")
	}
}

// runAntigravityACPSessionProcess drives one engine generation of an Antigravity session over ACP,
// supporting mid-turn steering (`session-antigravity-steer-v1`).
func runAntigravityACPSessionProcess(
	ctx context.Context,
	shutdownCtx context.Context,
	t *Transport,
	job *ClaimedSession,
	leaseGeneration, execDir, scratchDir string,
	emit emitFn,
	emitFor emitTurnFn,
	setTurn func(string),
	_ bool,
	bg *bgTailer,
	completeTurn turnCompleter,
	waitTurnPermit turnPermitWaiter,
	onLeaseLost leaseLossHandler,
) (string, bool, bool) {
	setTurn("")

	d := &agyACPDriver{
		ctx: ctx, t: t, job: job, execDir: execDir, uploads: uploadsDir(job.SessionID), scratchDir: scratchDir,
		emit: emit, emitFor: emitFor, setTurn: setTurn, completeTurn: completeTurn,
		compaction: newACPUpdateCompactionTracker(emit),
		handoff:    newSessionHandoff(ctx, t, job, emit),
	}
	defer func() {
		if d.stopTimer != nil {
			d.stopTimer.Stop()
		}
		if d.turn != nil {
			d.turn.cancelAllPermissions()
		}
		d.endHold()
		if d.client != nil {
			d.client.close(agyStopGrace)
		}
	}()

	if err := d.spawn(); errors.Is(err, errAgySignInRefused) {
		d.signOut()
		return stFailed, true, false
	} else if errors.Is(err, errAgySignInUnchecked) {
		emit(evError, map[string]interface{}{"message": antigravityGoogleUnreachableMessage})
		return stFailed, true, false
	} else if errors.As(err, new(agyHooksTrustNeeded)) {
		logln("antigravity acp:", job.SessionID+":", "the checkout's hooks.json needs the owner's approval; the first turn asks")
	} else if err != nil {
		payload := errorEvent(agySpawnFailure(err), agyRefusalCode(err))
		for k, v := range agyRefusalFields(err) {
			payload[k] = v
		}
		emit(evError, payload)
		return stFailed, true, false
	}

	inboxCtx, stopInbox := contextUntilEither(ctx, shutdownCtx)
	defer stopInbox()
	inbox := newInboxPoller(t, job.SessionID, leaseGeneration)
	inbox.holdTurns(waitTurnPermit, job, completeTurn)
	d.inbox = inbox
	defer inbox.close()

	inboxCh := make(chan agyInboxResult, 16)
	go func() {
		for {
			resp, err := inbox.next(inboxCtx)
			if err != nil && !isLeaseOwnershipError(err) {
				return
			}
			select {
			case inboxCh <- agyInboxResult{response: resp, err: err}:
			case <-inboxCtx.Done():
				return
			}
			if err != nil {
				return
			}
		}
	}()

	// Dedicated serialized steer worker so attachment fetches never block the main loop and
	// chained steers arrive in strict inbox order.
	steerQueue := make(chan *RunInboxResponse, agyACPSteerQueueDepth)
	steerSubmitCh := make(chan agyACPSteerSubmit)
	workerCtx, cancelWorker := context.WithCancel(ctx)
	defer cancelWorker()
	go func() {
		for {
			select {
			case resp := <-steerQueue:
				text, refs := prepareTextOnlyPrompt(workerCtx, t, job, resp, nil, emit)
				if workerCtx.Err() != nil {
					d.refuseSteer(resp, errAgySteerEngineGone)
					continue
				}
				done := make(chan struct{})
				select {
				case steerSubmitCh <- agyACPSteerSubmit{resp: resp, promptText: text, attachments: refs, done: done}:
				case <-workerCtx.Done():
					d.refuseSteer(resp, errAgySteerEngineGone)
					continue
				}
				// Wait for handoff or rejection before sending the next steer so chained steers
				// advance ownerReqID cleanly one at a time.
				select {
				case <-done:
				case <-workerCtx.Done():
				}
			case <-workerCtx.Done():
				return
			}
		}
	}()

	enqueueSteer := func(resp *RunInboxResponse) {
		select {
		case steerQueue <- resp:
		default:
			d.refuseSteer(resp, errAgySteerBacklogged)
		}
	}

	var queued []*RunInboxResponse
	queuedIDs := map[string]bool{}
	var pendingShellCtx []string
	var pendingReloads []*RunInboxResponse
	endRequested := false
	draining := false
	var drainTimer <-chan time.Time
	shutdownDone := shutdownCtx.Done()

	applyReloads := func() {
		if len(pendingReloads) == 0 {
			return
		}
		envChanged := false
		for _, reload := range pendingReloads {
			applyRuntimeReload(job, reload.Content)
			// An empty environment is a change too: it is how a move onto Default is told.
			if applyProviderEnv(job, reload) {
				envChanged = true
			}
		}
		pendingReloads = nil
		wantMode := strings.TrimSpace(job.Agent.PermissionMode)
		wantGoogle := antigravitySessionAuth(job) == antigravityAuthGoogle
		if envChanged || agyACPModeNeedsRestart(d.launchedMode, wantMode) || wantGoogle != d.launchedGoogle || d.client == nil {
			d.retire()
		} else {
			cfgCtx, cancelCfg := context.WithTimeout(ctx, agyACPConfigTimeout)
			if err := d.applySessionConfig(cfgCtx); err != nil {
				logln("antigravity acp: live reload config failed, retiring process:", err)
				d.retire()
			}
			cancelCfg()
		}
		writeSessionMeta(scratchDir, job, execDir)
		emit(evSystem, map[string]interface{}{"subtype": "resumed", "reason": "config_changed"})
	}

	handleIdle := func(resp *RunInboxResponse) (string, bool) {
		switch resp.Kind {
		case "message":
			if inbox.isInflight(resp.TurnID) {
				return "", false
			}
			if !waitTurnPermit(ctx) {
				return stCancelled, true
			}
			inbox.markInflight(resp.TurnID)
			d.startTurn(resp, pendingShellCtx)
			pendingShellCtx = nil
		case "shell":
			if inbox.isInflight(resp.TurnID) {
				return "", false
			}
			if !waitTurnPermit(ctx) {
				return stCancelled, true
			}
			inbox.markInflight(resp.TurnID)
			setTurn(resp.TurnID)
			if command, background := shellTurnBackgroundCommand(resp); background {
				runShellTurnBackground(bg, execDir, scratchDir, command, resp.TurnID, emit, job.Agent.Env)
				if err := completeTurn(TurnCompleteRequest{
					TurnID: resp.TurnID, Status: stSucceeded, Result: "started in background", Subtype: "shell",
					RuntimeSessionID: currentRuntimeSessionID(job), BranchSha: effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
				}); err != nil {
					logln("shell turn-complete failed for", job.SessionID+":", err)
				}
			} else {
				shellCtx, stopShell := contextWithStopGrace(ctx, shutdownCtx, shutdownDrainTimeout)
				req, shellErr := runSynchronousShellTurn(shellCtx, t, job, execDir, resp, emit, inbox)
				stopShell()
				if shellErr != nil {
					logln("executable shell start failed for", job.SessionID+":", shellErr)
					req = TurnCompleteRequest{TurnID: resp.TurnID, Status: stFailed, Result: shellErr.Error(), Subtype: "shell"}
				}
				if req.ShellOutput != nil {
					pendingShellCtx = append(pendingShellCtx, fmt.Sprintf("<bash-input>%s</bash-input>\n<bash-stdout>%s</bash-stdout>", resp.Content, *req.ShellOutput))
				}
				req.RuntimeSessionID = currentRuntimeSessionID(job)
				req.BranchSha = effectiveBranchSha(job.WT)
				if err := completeTurn(req); err != nil {
					logln("shell turn-complete failed for", job.SessionID+":", err)
				}
			}
			inbox.clearInflight(resp.TurnID)
			setTurn("")
		case "steer":
			// No turn is running: provably not delivered, so requeue if the control plane supports it.
			d.refuseSteer(resp, errNoTurnToSteer)
		case "interrupt":
			stopBackgroundWorkForTurn(bg, resp)
			if !inbox.stoppedShellTurn(resp) {
				emit(evInterrupt, map[string]interface{}{})
			}
		case "reload":
			pendingReloads = append(pendingReloads, resp)
			applyReloads()
		case "diff":
			reportOpenCodeDiff(inboxCtx, t, job)
		case "end":
			return stSucceeded, true
		default:
			reportUnknownInboxKind(resp, job, completeTurn)
		}
		return "", false
	}

	for {
		if d.turn == nil {
			if d.signedOut || d.configBroken != "" {
				return stFailed, true, false
			}
			if endRequested {
				return stSucceeded, true, false
			}
			if ctx.Err() != nil || draining {
				return stCancelled, true, false
			}
			if len(queued) > 0 {
				resp := queued[0]
				queued = queued[1:]
				delete(queuedIDs, resp.TurnID)
				if status, done := handleIdle(resp); done {
					return status, true, false
				}
				continue
			}
		}

		select {
		case <-ctx.Done():
			return stCancelled, true, false
		case <-shutdownDone:
			shutdownDone = nil
			draining = true
			stopInbox()
			drainTimer = time.After(stopDrainBudget(shutdownCtx, shutdownDrainTimeout))
		case <-drainTimer:
			logln("Antigravity ACP drain timeout for", job.SessionID+"; stopping the running turn")
			emit(evInterrupt, stopInterruptPayload(shutdownCtx))
			return stCancelled, true, false
		case <-d.stopTimerC():
			d.stopTimer = nil
			if d.client != nil {
				logln("antigravity acp: agy did not cancel within grace; killing process tree")
				d.client.cancel()
			}
		case upd, ok := <-d.updatesCh():
			if !ok {
				d.processExited()
				if d.turn == nil {
					applyReloads()
				}
				continue
			}
			d.handleUpdate(upd)
		case req, ok := <-d.permReqsCh():
			if !ok {
				continue
			}
			d.handlePermissionRequest(req)
		case settled, ok := <-d.promptDoneCh():
			if !ok {
				d.processExited()
				if d.turn == nil {
					applyReloads()
				}
				continue
			}
			d.handlePromptSettled(settled)
			if d.turn == nil {
				applyReloads()
			}
		case sub := <-steerSubmitCh:
			d.handleSteerSubmit(sub)
		case answer := <-d.heldAnswerCh():
			d.handleHookTrustAnswer(answer)
		case <-d.exitedCh():
			d.processExited()
			if d.turn == nil {
				applyReloads()
			}
		case item := <-inboxCh:
			if item.err != nil {
				stopInbox()
				onLeaseLost(item.err)
				return stCancelled, true, false
			}
			resp := item.response
			if draining {
				continue
			}
			if d.turn == nil && len(queued) == 0 {
				if status, done := handleIdle(resp); done {
					return status, true, false
				}
				continue
			}
			switch resp.Kind {
			case "interrupt":
				stopBackgroundWorkForTurn(bg, resp)
				emit(evInterrupt, map[string]interface{}{})
				d.interrupt()
			case "steer":
				enqueueSteer(resp)
			case "end":
				endRequested = true
				queued, queuedIDs = nil, map[string]bool{}
				d.interrupt()
			case "reload":
				pendingReloads = append(pendingReloads, resp)
			case "diff":
				reportOpenCodeDiff(inboxCtx, t, job)
			default:
				if resp.TurnID != "" && !inbox.isInflight(resp.TurnID) && !queuedIDs[resp.TurnID] && !endRequested &&
					(d.turn == nil || resp.TurnID != d.turn.orbitTurnID) {
					queued = append(queued, resp)
					queuedIDs[resp.TurnID] = true
				}
			}
		}
	}
}
