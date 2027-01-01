package main

// Kimi Code runtime integration.
//
// Kimi's supported IDE/runtime surface is ACP (`kimi acp`): newline-delimited
// JSON-RPC over stdio. Driving that protocol instead of launching `kimi -p` for
// every turn preserves a real Kimi session, gives us an explicit turn boundary,
// supports cancellation, and lets Orbit inject its MCP server without writing
// project-local Kimi configuration.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	kimiACPProtocolVersion = 1
	kimiCancelWriteTimeout = 2 * time.Second
)

type kimiRPCError struct {
	Code    int         `json:"code"`
	Message string      `json:"message"`
	Data    interface{} `json:"data,omitempty"`
}

type kimiRPCMessage struct {
	ID     interface{}     `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Params json.RawMessage `json:"params,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *kimiRPCError   `json:"error,omitempty"`
}

// kimiInboundItem keeps ACP notifications and response barriers on one FIFO.
// Kimi emits transcript deltas as notifications immediately before the prompt
// response. A response must not wake its waiter until every preceding delta has
// been applied, otherwise finishTurn clears the active accumulator and loses the
// tail of the answer. A barrier has no message and is acknowledged by the single
// notification consumer.
type kimiInboundItem struct {
	message *kimiRPCMessage
	barrier chan struct{}
}

type kimiPendingRequest struct {
	id     string
	method string
	ch     chan kimiRPCMessage
}

// kimiOutbound is one entry in the ACP client's single FIFO writer. Keeping
// writes out of the session select loop means a large image prompt cannot stop
// Orbit from observing Stop or graceful shutdown while Kimi is slow to read.
// Permission responses carry a generation-checked cancelled fallback so a
// queued decision from an old turn cannot become valid again in a later turn.
type kimiOutbound struct {
	wire                 []byte
	cancelledWire        []byte
	permissionGeneration uint64
	checkPermission      bool
	ack                  chan error
}

type kimiRPCFailure struct {
	method string
	err    kimiRPCError
}

// kimiRPCErrorDataMax caps how much of a JSON-RPC error's `data` reaches the
// transcript. The useful part of an ACP failure is a sentence; the cap keeps a
// server that answers with its whole request context from flooding the session.
const kimiRPCErrorDataMax = 300

func (e *kimiRPCFailure) Error() string {
	msg := e.method + ": " + e.err.Message
	if e.err.Message == "" {
		msg = e.method + " failed"
	}
	if detail := kimiRPCErrorDetail(e.err.Data); detail != "" && detail != e.err.Message {
		return msg + " (" + clip(detail, kimiRPCErrorDataMax) + ")"
	}
	return msg
}

// kimiRPCErrorDetail renders a JSON-RPC error's `data` member as one line.
//
// `message` is by spec a short summary ("Internal error"), with the sentence that
// actually says what went wrong carried in `data` — Kimi rejects an MCP server it
// cannot identify with data.details, and dropping it left the transcript with a
// bare "session/new: Internal error" nobody could act on. Named string fields win
// because they are the human-readable part; anything else is JSON so the operator
// at least sees what the engine sent.
func kimiRPCErrorDetail(data interface{}) string {
	switch v := data.(type) {
	case nil:
		return ""
	case string:
		return strings.TrimSpace(v)
	case map[string]interface{}:
		if len(v) == 0 {
			return ""
		}
		if s := firstString(v, "details", "detail", "message", "error", "reason", "description"); s != "" {
			return strings.TrimSpace(s)
		}
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		return ""
	}
	return string(encoded)
}

type kimiACPClient struct {
	cmd    *exec.Cmd
	cancel context.CancelFunc
	stdin  io.WriteCloser

	mu      sync.Mutex
	nextID  int64
	pending map[string]chan kimiRPCMessage
	closed  bool

	outMu     sync.Mutex
	outQueue  []kimiOutbound
	outWake   chan struct{}
	outClosed bool

	notifications chan kimiInboundItem
	done          chan struct{}
	doneOnce      sync.Once
	wg            sync.WaitGroup

	// The `thinking` levels this session's handshake advertised. Written once
	// during the handshake and read by configureSession, both on the session
	// loop — a later reload reconfigures against the same engine generation.
	thinkingOptions []string

	permissionCtx context.Context
	permission    func(context.Context, map[string]interface{}) map[string]interface{}
	permissionMu  sync.Mutex
	permissions   map[string]context.CancelFunc
	permissionOff bool
	permissionGen uint64

	// toolInputs joins a permission request to its tool call's arguments. Kimi's
	// session/request_permission toolCall carries no rawInput (the engine builds it
	// from the approval's title and action text only), and the update that does
	// carry rawInput is sent when the call starts executing — after the permission
	// answer. What precedes the request on the wire is the argument stream:
	// tool_call (rawInput null) and tool_call_update notifications whose content
	// text is the arguments accumulated so far. Recorded in readLoop, in wire
	// order, so a request handler goroutine always sees every update Kimi wrote
	// before the request.
	inputsMu       sync.Mutex
	toolInputs     map[string]map[string]interface{}
	toolInputOrder []string
}

func (a *kimiACPClient) nextRequestID() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.nextID++
	return fmt.Sprintf("orbit-kimi-%d", a.nextID)
}

// queueRequest atomically registers a waiter against closeDone and appends the
// request to the writer FIFO. The returned write acknowledgement is deliberately
// separate: the main session loop can enqueue a prompt and immediately resume
// selecting inbox controls, while a later cancel is still ordered after it.
func (a *kimiACPClient) queueRequest(method string, params map[string]interface{}) (*kimiPendingRequest, <-chan error, error) {
	id := a.nextRequestID()
	ch := make(chan kimiRPCMessage, 1)
	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		return nil, nil, fmt.Errorf("kimi acp closed")
	}
	a.pending[id] = ch
	a.mu.Unlock()
	ack, err := a.queueWrite(map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
		"params":  params,
	})
	if err != nil {
		a.forget(id)
		return nil, nil, err
	}
	return &kimiPendingRequest{id: id, method: method, ch: ch}, ack, nil
}

func (a *kimiACPClient) waitRequest(ctx context.Context, pending *kimiPendingRequest) (map[string]interface{}, error) {
	select {
	case msg, ok := <-pending.ch:
		if !ok {
			return nil, fmt.Errorf("kimi acp closed")
		}
		if msg.Error != nil {
			return nil, &kimiRPCFailure{method: pending.method, err: *msg.Error}
		}
		return rawObject(msg.Result), nil
	case <-ctx.Done():
		a.forget(pending.id)
		return nil, ctx.Err()
	}
}

func (a *kimiACPClient) request(ctx context.Context, method string, params map[string]interface{}) (map[string]interface{}, error) {
	pending, writeAck, err := a.queueRequest(method, params)
	if err != nil {
		return nil, err
	}
	select {
	case err := <-writeAck:
		if err != nil {
			a.forget(pending.id)
			return nil, err
		}
	case <-ctx.Done():
		a.forget(pending.id)
		return nil, ctx.Err()
	case <-a.done:
		a.forget(pending.id)
		return nil, fmt.Errorf("kimi acp closed")
	}
	return a.waitRequest(ctx, pending)
}

func (a *kimiACPClient) notify(method string, params map[string]interface{}) error {
	ack, err := a.queueNotify(method, params)
	if err != nil {
		return err
	}
	select {
	case err := <-ack:
		return err
	case <-a.done:
		return fmt.Errorf("kimi acp closed")
	}
}

func (a *kimiACPClient) queueNotify(method string, params map[string]interface{}) (<-chan error, error) {
	return a.queueWrite(map[string]interface{}{
		"jsonrpc": "2.0",
		"method":  method,
		"params":  params,
	})
}

func (a *kimiACPClient) forget(id string) {
	a.mu.Lock()
	delete(a.pending, id)
	a.mu.Unlock()
}

func marshalKimiWire(msg map[string]interface{}) ([]byte, error) {
	b, err := json.Marshal(msg)
	if err != nil {
		return nil, err
	}
	wire := make([]byte, len(b)+1)
	copy(wire, b)
	wire[len(b)] = '\n'
	return wire, nil
}

func (a *kimiACPClient) queueWrite(msg map[string]interface{}) (<-chan error, error) {
	wire, err := marshalKimiWire(msg)
	if err != nil {
		return nil, err
	}
	return a.enqueueOutbound(kimiOutbound{wire: wire})
}

func (a *kimiACPClient) write(msg map[string]interface{}) error {
	ack, err := a.queueWrite(msg)
	if err != nil {
		return err
	}
	select {
	case err := <-ack:
		return err
	case <-a.done:
		return fmt.Errorf("kimi acp closed")
	}
}

func (a *kimiACPClient) enqueueOutbound(item kimiOutbound) (<-chan error, error) {
	item.ack = make(chan error, 1)
	a.outMu.Lock()
	if a.outClosed {
		a.outMu.Unlock()
		return nil, fmt.Errorf("kimi acp closed")
	}
	a.outQueue = append(a.outQueue, item)
	a.outMu.Unlock()
	select {
	case a.outWake <- struct{}{}:
	default:
	}
	return item.ack, nil
}

func (a *kimiACPClient) dequeueOutbound() (kimiOutbound, bool) {
	a.outMu.Lock()
	defer a.outMu.Unlock()
	if len(a.outQueue) == 0 {
		return kimiOutbound{}, false
	}
	item := a.outQueue[0]
	a.outQueue[0] = kimiOutbound{}
	a.outQueue = a.outQueue[1:]
	return item, true
}

func (a *kimiACPClient) closeOutbound(err error) {
	a.outMu.Lock()
	if a.outClosed {
		a.outMu.Unlock()
		return
	}
	a.outClosed = true
	queued := a.outQueue
	a.outQueue = nil
	a.outMu.Unlock()
	for _, item := range queued {
		item.ack <- err
		close(item.ack)
	}
}

func (a *kimiACPClient) permissionGenerationValid(generation uint64) bool {
	a.permissionMu.Lock()
	defer a.permissionMu.Unlock()
	return !a.permissionOff && a.permissionGen == generation
}

func (a *kimiACPClient) permissionGenerationSnapshot() uint64 {
	a.permissionMu.Lock()
	defer a.permissionMu.Unlock()
	return a.permissionGen
}

func kimiCancelledPermissionResult() map[string]interface{} {
	return map[string]interface{}{"outcome": map[string]interface{}{"outcome": "cancelled"}}
}

func (a *kimiACPClient) queuePermissionResponse(id interface{}, result map[string]interface{}, generation uint64) (<-chan error, error) {
	wire, err := marshalKimiWire(map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      id,
		"result":  result,
	})
	if err != nil {
		return nil, err
	}
	cancelledWire, err := marshalKimiWire(map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      id,
		"result":  kimiCancelledPermissionResult(),
	})
	if err != nil {
		return nil, err
	}
	return a.enqueueOutbound(kimiOutbound{
		wire:                 wire,
		cancelledWire:        cancelledWire,
		permissionGeneration: generation,
		checkPermission:      true,
	})
}

func (a *kimiACPClient) writerLoop() {
	for {
		item, ok := a.dequeueOutbound()
		if !ok {
			select {
			case <-a.outWake:
				continue
			case <-a.done:
				return
			}
		}
		wire := item.wire
		if item.checkPermission && !a.permissionGenerationValid(item.permissionGeneration) {
			wire = item.cancelledWire
		}
		n, err := a.stdin.Write(wire)
		if err == nil && n != len(wire) {
			err = io.ErrShortWrite
		}
		item.ack <- err
		close(item.ack)
		if err != nil {
			a.cancel()
			return
		}
	}
}

func (a *kimiACPClient) readLoop(r io.Reader) {
	defer a.closeDone()
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 1024*1024), 16*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var msg kimiRPCMessage
		if err := json.Unmarshal([]byte(line), &msg); err != nil {
			logln("kimi acp emitted malformed JSON:", err)
			return
		}
		if msg.Method != "" && msg.ID != nil {
			// A permission decision can wait on a human for hours. Never block the
			// stdout reader: prompt updates and session/cancel must keep flowing.
			// Snapshot the turn generation here, before goroutine scheduling, so an
			// old request cannot be reclassified after a new turn opens the gate.
			generation := a.permissionGenerationSnapshot()
			a.wg.Add(1)
			go func() {
				defer a.wg.Done()
				a.handleServerRequest(msg, generation)
			}()
			continue
		}
		if msg.ID != nil {
			// All notification items already read from stdout must be applied before
			// this response is visible to its waiter. Backpressure is intentional:
			// transcript/tool terminal events are durable data and may not be dropped.
			barrier := make(chan struct{})
			select {
			case a.notifications <- kimiInboundItem{barrier: barrier}:
			case <-a.done:
				return
			}
			select {
			case <-barrier:
			case <-a.done:
				return
			}
			a.deliverResponse(msg)
			continue
		}
		if msg.Method != "" {
			copy := msg
			if copy.Method == "session/update" {
				a.noteKimiToolInput(rawObject(copy.Params))
			}
			select {
			case a.notifications <- kimiInboundItem{message: &copy}:
			case <-a.done:
				return
			}
		}
	}
	if err := sc.Err(); err != nil {
		logln("kimi acp stdout read failed:", err)
	}
}

func (a *kimiACPClient) deliverResponse(msg kimiRPCMessage) {
	id := rpcIDKey(msg.ID)
	a.mu.Lock()
	ch := a.pending[id]
	delete(a.pending, id)
	a.mu.Unlock()
	if ch != nil {
		ch <- msg
		close(ch)
	}
}

func (a *kimiACPClient) handleServerRequest(msg kimiRPCMessage, generation uint64) {
	params := rawObject(msg.Params)
	if msg.Method == "session/request_permission" && a.permission != nil {
		base := a.permissionCtx
		if base == nil {
			base = context.Background()
		}
		ctx, cancel := context.WithCancel(base)
		key := rpcIDKey(msg.ID)
		a.permissionMu.Lock()
		blocked := a.permissionOff || generation != a.permissionGen
		if !blocked {
			if prior := a.permissions[key]; prior != nil {
				prior()
			}
			a.permissions[key] = cancel
		}
		a.permissionMu.Unlock()
		if blocked {
			cancel()
			_ = a.write(map[string]interface{}{
				"jsonrpc": "2.0",
				"id":      msg.ID,
				"result":  kimiCancelledPermissionResult(),
			})
			return
		}
		defer func() {
			cancel()
			a.permissionMu.Lock()
			if a.permissionGen == generation {
				delete(a.permissions, key)
			}
			a.permissionMu.Unlock()
		}()
		result := a.permission(ctx, params)
		if ctx.Err() != nil {
			result = kimiCancelledPermissionResult()
		}
		if ack, err := a.queuePermissionResponse(msg.ID, result, generation); err == nil {
			select {
			case <-ack:
			case <-a.done:
			}
		}
		return
	}
	_ = a.write(map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      msg.ID,
		"error": map[string]interface{}{
			"code":    -32601,
			"message": "Orbit runner does not implement ACP request " + msg.Method,
		},
	})
}

// beginPermissionTurn opens the approval channel for a newly written prompt.
// cancelPermissions closes it for Stop/end/turn completion and cancels every
// reverse RPC already polling the control plane. Requests that race in after a
// Stop inherit the closed state and fail closed immediately.
func (a *kimiACPClient) beginPermissionTurn() {
	a.permissionMu.Lock()
	a.permissionGen++
	a.permissionOff = false
	a.permissionMu.Unlock()
}

func (a *kimiACPClient) cancelPermissions() {
	a.permissionMu.Lock()
	a.permissionGen++
	a.permissionOff = true
	for id, cancel := range a.permissions {
		cancel()
		delete(a.permissions, id)
	}
	a.permissionMu.Unlock()
}

func (a *kimiACPClient) closeDone() {
	a.doneOnce.Do(func() {
		// EOF makes this ACP generation unusable. Tear down stdin immediately so
		// a writer blocked on a large prompt cannot prevent the prompt waiter from
		// publishing its terminal result to the app.done branch.
		if a.cancel != nil {
			a.cancel()
		}
		if a.stdin != nil {
			_ = a.stdin.Close()
		}
		a.cancelPermissions()
		a.mu.Lock()
		a.closed = true
		for id, ch := range a.pending {
			delete(a.pending, id)
			close(ch)
		}
		a.mu.Unlock()
		a.closeOutbound(fmt.Errorf("kimi acp closed"))
		close(a.done)
	})
}

func (a *kimiACPClient) close() {
	a.cancelPermissions()
	a.cancel()
	_ = a.stdin.Close()
	_ = waitSessionProcessTree(a.cmd)
	a.closeDone()
	a.wg.Wait()
}

func startKimiACP(ctx context.Context, t *Transport, job *ClaimedSession, execDir, kimiHome string, emit emitFn) (*kimiACPClient, error) {
	procCtx, cancel := context.WithCancel(ctx)
	cmd := engineCommandContext(procCtx, providerKimi, "acp")
	configureSessionProcessTree(cmd)
	cmd.Dir = execDir
	cmd.Env = envWithAgent(job.Agent.Env)
	cmd.Env = append(cmd.Env,
		"ORBIT_SESSION_ID="+publicID(job.SessionID),
		"ORBIT_AGENT_ID="+publicID(job.AgentID),
		"ORBIT_TASK_ID="+publicID(job.TaskID),
		"ORBIT_ALLOW_ORCHESTRATION="+orchestrationEnv(job.AllowOrchestration),
		envWatches+"="+watchesEnv(job.WatchesDisabled),
		envWiki+"="+wikiEnv(job.WikiDisabled),
		envDocuments+"="+documentsEnv(job.DocumentsDisabled),
		envBrowser+"="+browserEnv(job.BrowserEnabled),
		envSandbox+"="+sandboxEnv(job.SandboxEnabled),
		envPreview+"="+previewEnv(job.PreviewEnabled),
		envServices+"="+servicesEnv(job.ServicesEnabled),
		envWorkflows+"="+workflowsEnv(job.WorkflowsDisabled),
		envScheduleRun+"="+scheduleRunEnv(job.ScheduleRun),
		envMCPPermissionPrompt+"=0",
		envSpawnDepth+"="+strconv.Itoa(job.SpawnDepth),
		// Kimi's own deadline for a call of `orbit mcp` (kimiMCPConfigRecord): a wait ends inside it.
		envMCPCallTimeout+"="+strconv.Itoa(int(kimiOrbitMCPToolTimeout/time.Second)),
	)
	if isLandingReadOnlySession(job) {
		cmd.Env = append(withoutOrbitGitCredential(cmd.Env), envSessionRole+"="+job.OpenedBy)
		cmd.Env = append(cmd.Env, readOnlySessionGitEnv()...)
	}
	// Runner-hosted background jobs (mcp__orbit__bg_run). Kimi's `orbit` MCP server
	// is configured with an empty env block on purpose and inherits this process's
	// environment (kimiMCPConfigRecord), so setting them here is what reaches it.
	//
	// Kimi gets the transport but NOT the guard, and it is the one engine where
	// that gap is load-bearing. Kimi's Bash tool has a real run_in_background
	// (with disable_timeout, and description required when it is set) — the exact
	// analogue of the Claude call stage 2 refuses. It is live here: Kimi enables it
	// when TaskList, TaskOutput and TaskStop are all active, and Orbit's disallow
	// list for that family (builtinTaskTools) is applied by claude_spawn.go only,
	// while Kimi's DisallowedTools are consulted as a permission filter that never
	// leaves Kimi's own tool registry. `orbit hook bg-guard` cannot be pointed at
	// it: Kimi's PreToolUse payload spells the fields toolName/toolInput, the hook
	// parses tool_name/tool_input, and a hook that reads neither fails OPEN — a
	// guard that looks installed and refuses nothing is worse than none. So a Kimi
	// agent that reaches for its native background shell still gets a process that
	// dies with the engine; noteEngineBackgroundShell (kimi tool_call handling
	// below) is what makes that visible to the user rather than silent.
	cmd.Env = append(cmd.Env, bgJobEnvPairs(job.SessionID)...)
	// The session's private Kimi home (see kimi_home.go), so runner-owned
	// configuration never lands in the user's own ~/.kimi-code.
	cmd.Env = envWithValue(cmd.Env, "KIMI_CODE_HOME", kimiHome)
	// On the Orbit Cloud runner with the browser on, a tool the agent runs opens its pages there (browser_opener.go).
	cmd.Env = browserOpenerEnv(cmd.Env, job.BrowserEnabled)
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
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		cancel()
		return nil, err
	}
	app := &kimiACPClient{
		cmd:           cmd,
		cancel:        cancel,
		stdin:         stdin,
		pending:       map[string]chan kimiRPCMessage{},
		outWake:       make(chan struct{}, 1),
		notifications: make(chan kimiInboundItem, 256),
		done:          make(chan struct{}),
		permissionCtx: procCtx,
		permissions:   map[string]context.CancelFunc{},
		permissionOff: true,
	}
	app.permission = func(permissionCtx context.Context, params map[string]interface{}) map[string]interface{} {
		return app.bridgeKimiPermission(permissionCtx, t, job, params)
	}
	if err := startSessionEngine(cmd, job.SessionID); err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		_ = stderr.Close()
		cancel()
		return nil, err
	}
	app.wg.Add(3)
	go func() {
		defer app.wg.Done()
		app.writerLoop()
	}()
	go func() {
		defer app.wg.Done()
		app.readLoop(stdout)
	}()
	go func() {
		defer app.wg.Done()
		sc := bufio.NewScanner(stderr)
		sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for sc.Scan() {
			emit(evSystem, map[string]interface{}{"stderr": stripANSI(sc.Text()) + "\n"})
		}
	}()
	return app, nil
}

func (a *kimiACPClient) initialize(ctx context.Context) error {
	_, err := a.request(ctx, "initialize", map[string]interface{}{
		"protocolVersion": kimiACPProtocolVersion,
		"clientCapabilities": map[string]interface{}{
			// Kimi runs locally on the runner and can use its own filesystem
			// backend. Advertising false prevents unnecessary reverse fs RPCs.
			"fs": map[string]interface{}{
				"readTextFile":  false,
				"writeTextFile": false,
			},
			"session": map[string]interface{}{
				"compaction": map[string]interface{}{},
			},
		},
		"clientInfo": map[string]interface{}{
			"name":    "orbit",
			"title":   "Orbit",
			"version": "0.1.0",
		},
	})
	if err != nil {
		return err
	}
	_, err = a.request(ctx, "authenticate", map[string]interface{}{"methodId": "login"})
	return err
}

func kimiAuthMessage(err error) string {
	if failure, ok := err.(*kimiRPCFailure); ok && failure.err.Code == -32000 {
		return "Failed to authenticate: Kimi Code is signed out on this runner"
	}
	msg := err.Error()
	if strings.Contains(strings.ToLower(msg), "auth") && !isAuthError(msg) {
		return "Failed to authenticate: " + msg
	}
	return asAuthError(msg)
}

// kimiSignedOut reports an answer that means Kimi Code has no sign-in it accepts. A plan without Kimi Code answers with
// the same code and is signed in.
func kimiSignedOut(err error) bool {
	failure, ok := err.(*kimiRPCFailure)
	return ok && failure.err.Code == -32000 && !strings.HasPrefix(failure.err.Message, kimiNoPlanAccess)
}

func (a *kimiACPClient) startOrResumeSession(ctx context.Context, job *ClaimedSession, execDir string) (string, error) {
	params := map[string]interface{}{
		"cwd":        execDir,
		"mcpServers": kimiMCPServers(job.Agent),
	}
	if job.RuntimeSessionID == "" {
		result, err := a.request(ctx, "session/new", params)
		if err != nil {
			return "", err
		}
		id := firstString(result, "sessionId", "session_id")
		if id == "" {
			return "", fmt.Errorf("session/new response did not include sessionId")
		}
		a.thinkingOptions = kimiConfigOptionValues(result, "thinking")
		return id, nil
	}
	params["sessionId"] = job.RuntimeSessionID
	result, err := a.request(ctx, "session/resume", params)
	if err != nil {
		return "", err
	}
	a.thinkingOptions = kimiConfigOptionValues(result, "thinking")
	return job.RuntimeSessionID, nil
}

// The values a `session/new` or `session/resume` result advertises for one
// config option's picker. Empty when the handshake does not describe it, which
// callers must read as "unknown", not as "nothing is allowed".
func kimiConfigOptionValues(result map[string]interface{}, configID string) []string {
	rows, _ := result["configOptions"].([]interface{})
	for _, row := range rows {
		option, _ := row.(map[string]interface{})
		if option == nil || firstString(option, "id") != configID {
			continue
		}
		choices, _ := option["options"].([]interface{})
		values := make([]string, 0, len(choices))
		for _, choice := range choices {
			if entry, _ := choice.(map[string]interface{}); entry != nil {
				if value := firstString(entry, "value"); value != "" {
					values = append(values, value)
				}
			}
		}
		return values
	}
	return nil
}

func kimiModeForPermission(mode string) string {
	switch mode {
	case "plan":
		return "plan"
	case "auto":
		return "auto"
	case "bypassPermissions":
		return "yolo"
	case "dontAsk":
		// Orbit's Don't Ask is fail-closed: unmatched permission prompts
		// are rejected. Kimi's `auto` is the opposite (fully autonomous),
		// so keep Kimi manual and let bridgeKimiPermission auto-reject.
		return "default"
	default:
		// Kimi has no accept-edits-only mode. Keeping it manual is safer:
		// ACP permission requests are bridged to Orbit's existing approval UI.
		return "default"
	}
}

// Kimi ACP does not currently expose its native per-session agent-file/tool-
// activation policy. Permission requests can enforce Don't Ask and pre-approved
// rules, but a denylist must also suppress tools Kimi considers safe (and hence
// never asks about). Refuse that strict configuration rather than silently run a
// disabled tool; ordinary Kimi agents have an empty denylist.
func kimiToolPolicyError(agent AgentExecConfig) string {
	for _, rule := range agent.DisallowedTools {
		if strings.TrimSpace(rule) != "" {
			return "Kimi ACP cannot enforce disallowedTools before execution yet; remove the denylist or use another runtime"
		}
	}
	return ""
}

func (a *kimiACPClient) configureSession(ctx context.Context, sessionID string, agent AgentExecConfig) error {
	setOption := func(configID, value string) (map[string]interface{}, error) {
		return a.request(ctx, "session/set_config_option", map[string]interface{}{
			"sessionId": sessionID,
			"configId":  configID,
			"value":     value,
		})
	}
	set := func(configID, value string) error {
		_, err := setOption(configID, value)
		return err
	}
	// KIMI_MODEL_* synthesizes an in-memory default alias. Setting Orbit's
	// managed model immediately afterwards would switch back to the OAuth model
	// and defeat the injected API key, so retain Kimi's environment-selected
	// default in that explicit override mode.
	if agent.Model != "" && !kimiUsesEnvModel(agent.Env) {
		result, err := setOption("model", agent.Model)
		if err != nil {
			return err
		}
		// Thinking levels are declared per model — K2.7 Coding declares none, K3
		// declares low/high/max — and this response re-describes the pickers for the
		// model just selected. The handshake's list belongs to the session's previous
		// model, so adopt this one before asking for a level.
		if levels := kimiConfigOptionValues(result, "thinking"); len(levels) > 0 {
			a.thinkingOptions = levels
		}
	}
	// `on` means the selected model's default thought level. This also gives
	// an explicit reset target when Orbit's effort picker is changed to Default.
	effort := kimiSupportedEffort(agent.Effort, a.thinkingOptions)
	if err := set("thinking", effort); err != nil {
		// Belt and braces for a handshake that described no picker: absorb the
		// rejection rather than failing the session over a tuning knob.
		if effort == "on" || !kimiRejectedEffort(err) {
			return err
		}
		logln("kimi rejected thinking effort", effort+"; falling back to the model default")
		if err := set("thinking", "on"); err != nil {
			return err
		}
	}
	return set("mode", kimiModeForPermission(agent.PermissionMode))
}

// The thinking level to ask for, given what this session's handshake advertised.
// Kimi validates the level against the current model's declared support_efforts,
// which is per-model and only knowable from the running CLI — a KIMI_MODEL_*
// provider declares none at all, so its picker offers nothing but off/on.
// Sending a level it never offered is answered with invalid_params, and the CLI
// prints that rejection to stderr, which Orbit surfaces as a failure in the
// transcript. So ask for the model's own default instead of provoking it.
func kimiSupportedEffort(effort string, advertised []string) string {
	if effort == "" {
		return "on"
	}
	// No picker described: the handshake predates config options, or this is a
	// stub. Send the request through and let the engine be the arbiter.
	if len(advertised) == 0 {
		return effort
	}
	for _, value := range advertised {
		if value == effort {
			return effort
		}
	}
	return "on"
}

// Kimi answers an unsupported thinking level with JSON-RPC invalid_params,
// raised before it reaches the engine so the session is otherwise untouched.
func kimiRejectedEffort(err error) bool {
	failure, ok := err.(*kimiRPCFailure)
	return ok && failure.err.Code == -32602
}

func kimiUsesEnvModel(env map[string]string) bool {
	return envValueWithAgentOverride(env, "KIMI_MODEL_NAME") != "" &&
		envValueWithAgentOverride(env, "KIMI_MODEL_API_KEY") != ""
}

// An MCP server reaches Kimi by one of two routes, and which route is not Orbit's to
// pick. The engine's own acpMcpServersToConfigRecord throws "does not declare a
// runtime identity" for any ACP entry without a `type`, and the stdio variant of its
// schema has no such field to set — so as of 0.38.0 a stdio server declared here fails
// session/new outright, which is the whole reason for the Kimi home overlay. It
// converts only `type` http and sse, dropping anything else with a warning, and its
// initialize result advertises exactly mcpCapabilities {http, sse}.
//
// So stdio servers move to the overlay's mcp.json (kimiMCPConfigRecord) and http/sse
// stay on ACP. Two routes rather than one, deliberately: ACP is the only route the
// engine still advertises for the transports it does accept, it is the shape already
// in use here, and moving those to the file too would be an unverified change to the
// one part of this that still works. The routes compose rather than compete — the ACP
// list becomes a per-session overlay merged over the file-declared servers by name
// (MergedMcpConnectionView), so file entries survive, and no name is ever put on both
// routes anyway.
func kimiMCPServers(agent AgentExecConfig) []map[string]interface{} {
	names := make([]string, 0, len(agent.McpConfig))
	for name := range agent.McpConfig {
		names = append(names, name)
	}
	sort.Strings(names)
	servers := make([]map[string]interface{}, 0, len(names))
	for _, name := range names {
		if converted := kimiMCPServer(name, agent.McpConfig[name]); converted != nil {
			servers = append(servers, converted)
		}
	}
	return servers
}

func kimiMCPServer(name string, value interface{}) map[string]interface{} {
	m := mapValue(value)
	if m == nil || strings.TrimSpace(name) == "" {
		return nil
	}
	// Command first, matching kimiMCPConfigEntry, so an entry naming both a command
	// and a url lands on exactly one route rather than being started twice.
	if firstString(m, "command") != "" {
		return nil
	}
	url := firstString(m, "url")
	if url == "" {
		return nil
	}
	typ := strings.ToLower(firstString(m, "type", "transport"))
	if typ != "sse" {
		typ = "http"
	}
	return map[string]interface{}{
		"name":    name,
		"type":    typ,
		"url":     url,
		"headers": kimiNameValuePairs(m["headers"]),
	}
}

// kimiMCPConfigRecord is the mcpServers body of the overlay home's mcp.json: every
// stdio server, keyed by name rather than listed. Orbit's own MCP server is always
// among them.
func kimiMCPConfigRecord(agent AgentExecConfig, orbitExe string) map[string]interface{} {
	servers := map[string]interface{}{}
	for name, value := range agent.McpConfig {
		if entry := kimiMCPConfigEntry(name, value); entry != nil {
			servers[name] = entry
		}
	}
	if orbitExe != "" {
		servers["orbit"] = map[string]interface{}{
			"command": orbitExe,
			"args":    []string{"mcp"},
			// Empty on purpose. `orbit mcp` reads the session it belongs to from
			// ORBIT_SESSION_ID and friends, which it inherits through kimi from the
			// env startKimiACP sets. Writing the ids here would pin this session's
			// identity into a file instead.
			"env": map[string]string{},
			// Kimi ends an MCP tool call after 60 seconds by default, which cuts a delegate or session_create
			// wait short and reports a call that is still running as failed. Orbit's own server gets the longest
			// wait it holds (`orbit mcp` is told it in startKimiACP, envMCPCallTimeout).
			"toolTimeoutMs": int(kimiOrbitMCPToolTimeout / time.Millisecond),
		}
	}
	return servers
}

// kimiOrbitMCPToolTimeout is how long Kimi lets a call of Orbit's own MCP server run: twice the longest wait
// `orbit mcp` holds a call for (maxSessionWaitPolls × sessionWaitInterval, 10 minutes), as longestInlineWait
// keeps a wait to half the engine's deadline.
const kimiOrbitMCPToolTimeout = 22 * time.Minute

func kimiMCPConfigEntry(name string, value interface{}) map[string]interface{} {
	m := mapValue(value)
	if m == nil || strings.TrimSpace(name) == "" {
		return nil
	}
	command := firstString(m, "command")
	if command == "" {
		return nil
	}
	return map[string]interface{}{
		"command": command,
		"args":    stringSlice(m["args"]),
		"env":     kimiStringMap(m["env"]),
	}
}

func stringSlice(value interface{}) []string {
	switch values := value.(type) {
	case []string:
		return append([]string(nil), values...)
	case []interface{}:
		out := make([]string, 0, len(values))
		for _, value := range values {
			if s, ok := value.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		return []string{}
	}
}

// kimiStringMap is kimiNameValuePairs' counterpart for the config file, which spells
// env and headers as an object where ACP wants a [{name,value}] array. Both start from
// the same source shapes, so normalize once and fold.
func kimiStringMap(value interface{}) map[string]string {
	out := map[string]string{}
	for _, pair := range kimiNameValuePairs(value) {
		out[pair["name"]] = pair["value"]
	}
	return out
}

func kimiNameValuePairs(value interface{}) []map[string]string {
	pairs := []map[string]string{}
	switch values := value.(type) {
	case map[string]string:
		keys := make([]string, 0, len(values))
		for key := range values {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			pairs = append(pairs, map[string]string{"name": key, "value": values[key]})
		}
	case map[string]interface{}:
		keys := make([]string, 0, len(values))
		for key := range values {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			pairs = append(pairs, map[string]string{"name": key, "value": asString(values[key])})
		}
	case []interface{}:
		for _, value := range values {
			row := mapValue(value)
			if row != nil && firstString(row, "name") != "" {
				pairs = append(pairs, map[string]string{
					"name":  firstString(row, "name"),
					"value": firstString(row, "value"),
				})
			}
		}
	}
	return pairs
}

func kimiAgentInstructions(agent AgentExecConfig, shape SessionShape) string {
	parts := []string{}
	if strings.TrimSpace(agent.SystemPrompt) != "" {
		parts = append(parts, agent.SystemPrompt)
	}
	if appendPrompt := strings.TrimSpace(withOrbitInstructions(agent.AppendSystemPrompt, compose(shape, kimiProfile).System)); appendPrompt != "" {
		parts = append(parts, appendPrompt)
	}
	if len(agent.AllowedTools) > 0 {
		parts = append(parts, "Only use these tools when their Kimi equivalents are available: "+strings.Join(agent.AllowedTools, ", ")+".")
	}
	if len(agent.DisallowedTools) > 0 {
		parts = append(parts, "Do not use these tools: "+strings.Join(agent.DisallowedTools, ", ")+".")
	}
	return strings.Join(parts, "\n\n")
}

func kimiPromptText(agent AgentExecConfig, shape SessionShape, text string) string {
	instructions := kimiAgentInstructions(agent, shape)
	if instructions == "" {
		return text
	}
	return kimiInstructionsOpen + instructions + "\n</orbit-agent-instructions>\n\n" + text
}

type kimiPreparedPrompt struct {
	blocks []map[string]interface{}
	refs   []map[string]interface{}
	failed []string
}

// prepareKimiPrompt builds the prompt for one turn. It carries Orbit's instructions when instructions says the
// conversation does not hold them (kimiInstructionLedger.due; a nil ledger: always).
func prepareKimiPrompt(ctx context.Context, t *Transport, job *ClaimedSession, resp *RunInboxResponse, pendingShellCtx []string, instructions *kimiInstructionLedger) kimiPreparedPrompt {
	blocks := []map[string]interface{}{}
	refs := []map[string]interface{}{}
	writtenPaths := []string{}
	var failed []string
	for _, att := range resp.Attachments {
		data, err := t.fetchAttachment(ctx, job.SessionID, att.ID)
		if err != nil {
			logln("attachment fetch failed for", job.SessionID, att.ID+":", err)
			failed = append(failed, attachmentFailureName(att))
			continue
		}
		if att.MimeType == "image/png" || att.MimeType == "image/jpeg" ||
			att.MimeType == "image/webp" || att.MimeType == "image/gif" {
			blocks = append(blocks, map[string]interface{}{
				"type":     "image",
				"data":     base64.StdEncoding.EncodeToString(data),
				"mimeType": att.MimeType,
			})
		} else {
			path, writeErr := writeUpload(job.SessionID, att.FileName, att.ID, data)
			if writeErr != nil {
				logln("attachment write failed for", job.SessionID, att.ID+":", writeErr)
				failed = append(failed, attachmentFailureName(att))
				continue
			}
			writtenPaths = append(writtenPaths, path)
		}
		refs = append(refs, map[string]interface{}{"id": att.ID, "mime": att.MimeType, "name": att.FileName})
	}
	feedText := resp.Content
	if len(pendingShellCtx) > 0 {
		feedText = strings.Join(pendingShellCtx, "\n") + "\n\n" + feedText
	}
	feedText = leadWithReplyFileCorrection(job.SessionID, resp, feedText)
	if len(writtenPaths) > 0 {
		note := fmt.Sprintf("[The user uploaded %d file(s), saved at: %s - read or process them with your tools as needed.]",
			len(writtenPaths), strings.Join(writtenPaths, ", "))
		feedText = prependPromptNote(note, feedText)
	}
	feedText = prependPromptNote(attachmentFailurePromptNote(failed), feedText)
	if instructions.due() {
		feedText = kimiPromptText(job.instructionAgent(), job.sessionShape(orbitCLIExecutable()), feedText)
	}
	if feedText != "" || len(blocks) == 0 {
		blocks = append(blocks, map[string]interface{}{"type": "text", "text": feedText})
	}
	return kimiPreparedPrompt{blocks: blocks, refs: refs, failed: failed}
}

type kimiActiveTurn struct {
	orbitTurnID string
	text        strings.Builder
	thought     strings.Builder
	// textFlushed and thoughtFlushed mark how far into each buffer the durable transcript
	// already goes; the stretch past the mark has only left the runner as live deltas.
	textFlushed    int
	thoughtFlushed int
	seenTools      map[string]bool
	doneTools      map[string]bool
	plans          int // plan updates seen this turn; makes each one a distinct tool id
	// unsent is closed by an interrupt (under activeMu) so a prompt still waiting on a turn Kimi
	// runs by itself is not sent at all (waitKimiOwnTurn).
	unsent       chan struct{}
	unsentClosed bool
	// waiting is true while the Orbit turn is parked waiting for a turn Kimi opened on its own
	// to finish (before session/prompt is sent, or while backing off after turn.agent_busy).
	// Kimi 2.9.0 streams session/update notifications for its own turns; ignoring them while
	// waiting keeps them from leaking into this turn's transcript, reply, and admission state.
	waiting bool
}

// resetForBusyRetry clears any stray own-turn updates that landed during the brief RPC roundtrip
// before Kimi rejected session/prompt with turn.agent_busy, and re-parks the turn as waiting.
func (a *kimiActiveTurn) resetForBusyRetry() {
	a.waiting = true
	a.text.Reset()
	a.thought.Reset()
	a.textFlushed = 0
	a.thoughtFlushed = 0
	clear(a.seenTools)
	clear(a.doneTools)
	a.plans = 0
}

// Kimi's deltas carry no ordering across kinds, so the transcript's order is the runner's to
// make: a stretch is closed the moment the stream moves to output of another kind, landing
// its durable block where it happened — the shape claude's per-block events already have.
// Buffering the whole turn instead, as this replaced, rendered every thought after every
// tool call whatever the true order was, and the live drafts above one stretch of reply text
// could hold a later stretch of reasoning.
//
// At most one buffer holds an open stretch at any moment: starting one flushes the other, so
// a tool call or the turn's end finds one or none to close.
func (a *kimiActiveTurn) flushThought(emit emitFn) {
	all := a.thought.String()
	if thought := strings.TrimSpace(all[a.thoughtFlushed:]); thought != "" {
		emit(evThinking, map[string]interface{}{"text": thought})
	}
	a.thoughtFlushed = len(all)
}

func (a *kimiActiveTurn) flushText(emit emitFn) {
	all := a.text.String()
	if text := strings.TrimSpace(all[a.textFlushed:]); text != "" {
		emit(evAssistant, map[string]interface{}{"text": text})
	}
	a.textFlushed = len(all)
}

// kimiUsageGauge holds the session's last context reading: usage_update's `used` over its `size`.
// Kimi emits that notification only once a turn has settled, after the prompt response, so the
// reading always outlives the turn it was taken during — hung on the turn it was dropped, and
// every Kimi session read 0%. Parked on the session it survives finishTurn clearing the active
// turn, and the next turn_end reports it. Its own lock, because it is written with no turn open.
type kimiUsageGauge struct {
	mu     sync.Mutex
	tokens int
	window int
}

// record keeps the newest of each half. Kimi sends both together today; 0 means "not reported"
// and must not blank a half that was.
func (g *kimiUsageGauge) record(used, size int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if used > 0 {
		g.tokens = used
	}
	if size > 0 {
		g.window = size
	}
}

func (g *kimiUsageGauge) read() (tokens, window int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.tokens, g.window
}

func kimiContentText(value interface{}) string {
	content := mapValue(value)
	if content != nil && firstString(content, "type") == "text" {
		return firstString(content, "text")
	}
	return ""
}

func kimiToolOutput(update map[string]interface{}) string {
	if raw, ok := update["rawOutput"].(string); ok {
		return raw
	}
	if raw, ok := update["raw_output"].(string); ok {
		return raw
	}
	var texts []string
	if rows, ok := update["content"].([]interface{}); ok {
		for _, rowValue := range rows {
			row := mapValue(rowValue)
			if row == nil {
				continue
			}
			if text := kimiContentText(row["content"]); text != "" {
				texts = append(texts, text)
			}
		}
	}
	if len(texts) > 0 {
		return strings.Join(texts, "\n")
	}
	if raw := firstPresent(update, "rawOutput", "raw_output"); raw != nil {
		if b, err := json.Marshal(raw); err == nil {
			return string(b)
		}
	}
	return ""
}

func learnKimiCommands(update map[string]interface{}) {
	rows, _ := update["availableCommands"].([]interface{})
	commands := make([]string, 0, len(rows))
	for _, rowValue := range rows {
		row := mapValue(rowValue)
		if name := firstString(row, "name"); name != "" {
			commands = append(commands, name)
		}
	}
	slashReg.learnFor(providerKimi, commands, nil)
}

// withKimiContextWindow attaches the gauge's denominator, preferring the one Kimi reports beside
// each reading (usage_update's `size`) over the catalog's entry for the configured model id: it
// moves with the model the session is actually on — 262144 on K2.7, 1048576 on K3 — and is right
// without waiting for a catalog refresh. 0 means Kimi said nothing, and the catalog answers.
func withKimiContextWindow(payload map[string]interface{}, job *ClaimedSession, window int) map[string]interface{} {
	if window > 0 {
		payload["contextWindow"] = window
		return payload
	}
	return withContextWindow(payload, job)
}

// kimiTurnEndPayload closes the turn with the session's last reading: the occupancy Kimi reported,
// over the window Kimi named beside it. Kimi bills no cost and runs one ACP prompt per Orbit turn,
// so the other two are constants but for `numTurns`, which is 0 for the one prompt Kimi answered
// without opening a turn at all (kimiTurnOutcome): nothing ran and nothing was read, which is the
// shape the control plane re-sends on its own retry ladder instead of redelivering at once.
func kimiTurnEndPayload(gauge *kimiUsageGauge, subtype string, numTurns int, job *ClaimedSession) map[string]interface{} {
	tokens, window := gauge.read()
	return withKimiContextWindow(map[string]interface{}{
		"subtype":       subtype,
		"numTurns":      numTurns,
		"costUsd":       0,
		"contextTokens": tokens,
	}, job, window)
}

// kimiPingContext reports the running figure mid-turn off the same gauge turn_end reads, so the
// two halves the clients divide never come from different readings.
func kimiPingContext(ctxPing *contextPinger, gauge *kimiUsageGauge, job *ClaimedSession, emit emitFn) {
	tokens, window := gauge.read()
	ctxPing.ping(func(eventType string, payload map[string]interface{}) {
		emit(eventType, withKimiContextWindow(payload, job, window))
	}, tokens, job)
}

// bg may be nil: the tests that exercise this function's event mapping have no
// session and therefore no tailer. Only the background-shell note below reads it.
func handleKimiNotification(sessionID string, msg kimiRPCMessage, emit emitFn, activeMu *sync.Mutex, active **kimiActiveTurn, gauge *kimiUsageGauge, bg *bgTailer, compaction ...*acpCompactionTracker) {
	if msg.Method != "session/update" {
		return
	}
	params := rawObject(msg.Params)
	if id := firstString(params, "sessionId", "session_id"); sessionID != "" && id != "" && id != sessionID {
		return
	}
	update := mapValue(params["update"])
	if update == nil {
		return
	}
	kind := firstString(update, "sessionUpdate", "session_update")
	if kind == "available_commands_update" {
		learnKimiCommands(update)
		return
	}
	// Kimi reports occupancy and the window it is a fraction of after the turn it describes has
	// settled: the notification arrives behind the prompt response, by which time finishTurn has
	// cleared the active turn. Recorded before that check, and on the session, so it is not lost
	// as late — the reading reaches the next turn_end and the pings before it.
	if kind == "usage_update" {
		gauge.record(toInt(update["used"]), toInt(update["size"]))
		return
	}
	if isACPCompactionUpdate(kind) {
		activeMu.Lock()
		if *active != nil {
			(*active).flushThought(emit)
			(*active).flushText(emit)
		}
		activeMu.Unlock()
		var tracker *acpCompactionTracker
		if len(compaction) > 0 && compaction[0] != nil {
			tracker = compaction[0]
		} else {
			tracker = newACPUpdateCompactionTracker(emit)
		}
		tracker.handleACPUpdate(kind, update)
		return
	}
	activeMu.Lock()
	defer activeMu.Unlock()
	if *active == nil || (*active).waiting {
		return
	}
	a := *active
	switch kind {
	case "agent_message_chunk":
		if text := kimiContentText(update["content"]); text != "" {
			a.flushThought(emit)
			a.text.WriteString(text)
			emit(evTextDelta, map[string]interface{}{"text": text})
		}
	case "agent_thought_chunk":
		if text := kimiContentText(update["content"]); text != "" {
			a.flushText(emit)
			a.thought.WriteString(text)
			emit(evThinkingDelta, map[string]interface{}{"text": text})
		}
	case "tool_call":
		id := firstString(update, "toolCallId", "tool_call_id")
		if id != "" && !a.seenTools[id] {
			a.seenTools[id] = true
			a.flushThought(emit)
			a.flushText(emit)
			name := firstString(update, "title")
			input := firstPresent(update, "rawInput", "raw_input")
			emit(evToolUse, map[string]interface{}{"id": id, "name": name, "input": input})
			// Kimi's own background shell — see startKimiACP for why Orbit hosts a
			// job service for Kimi but cannot guard this call. Recording it is what
			// turns "the build vanished" into a tray entry that visibly stops when
			// the engine is recycled.
			if bg != nil && kimiToolStartsBackgroundShell(name, input) {
				bg.noteEngineBackgroundShell(id, id)
			}
		}
	case "tool_call_update":
		status := strings.ToLower(firstString(update, "status"))
		id := firstString(update, "toolCallId", "tool_call_id")
		if id != "" && (status == "completed" || status == "failed") && !a.doneTools[id] {
			a.doneTools[id] = true
			a.flushThought(emit)
			a.flushText(emit)
			emit(evToolResult, map[string]interface{}{
				"toolUseId": id,
				"content":   kimiToolOutput(update),
				"isError":   status == "failed",
			})
		}
	// ACP delivers Kimi's scratch checklist as a plan update rather than a tool call,
	// and Orbit rendered none of it. See plan_events.go. Each update replaces the whole
	// plan, so it gets its own id: successive versions are separate cards, not one card
	// whose result keeps being overwritten.
	case "plan":
		rows := planEntries(update)
		if len(rows) == 0 {
			return
		}
		a.flushThought(emit)
		a.flushText(emit)
		a.plans++
		id := fmt.Sprintf("kimi-plan-%d", a.plans)
		emit(evToolUse, map[string]interface{}{
			"id":    id,
			"name":  "plan",
			"input": map[string]interface{}{"entries": rows},
		})
		emit(evToolResult, map[string]interface{}{
			"toolUseId": id,
			"content":   planChecklist(rows),
			"isError":   false,
		})
	default:
		// user_message_chunk is Orbit's own prompt echoed back, and mode changes have no
		// transcript representation by design; config_option_update and session_info_update
		// describe the session rather than its content. None is a gap worth reporting.
		logUnhandledStreamKind("kimi", kind, "user_message_chunk", "current_mode_update",
			"config_option_update", "session_info_update")
	}
}

type kimiPromptResult struct {
	turnID string
	result map[string]interface{}
	err    error
	// outcome is what the turn's own record said about it (kimiTurnOutcome): the prompt Kimi
	// answered `end_turn` is the one case its answer does not describe.
	outcome kimiTurnOutcome
}

// kimiQuotaExhaustedError is the error Kimi records a turn ending on when its provider says the
// account's quota is spent: a 429 its own classifier reads as one (classifyKimiQuotaError — code
// exceeded_current_quota_error, or wording such as "exceeded your current quota"; OpenAI's
// insufficient_quota too).
const kimiQuotaExhaustedError = "APIProviderQuotaExhaustedError"

// kimiNoTurn is what a prompt Kimi answered without opening a turn is reported failed with. Kimi's
// ACP queues a prompt its agent's loop is not idle for and answers the prompt `end_turn` on the spot
// (packages/acp-server: agent.prompt() resolving `undefined` — "no turn launched (hook-blocked / not
// runnable)" — settles with end_turn), so no turn of this prompt's own ever reaches the wire. It is
// not a turn that ran and said nothing — nothing ran — and the control plane owed an answer to the
// message would otherwise be delivered again and again to an engine answering every one of them the
// same way. Reported failed with no engine turn behind it (numTurns 0), which is the shape the
// control plane re-sends on its own retry ladder instead of redelivering at once.
const kimiNoTurn = "Kimi Code did not run this turn: the prompt was accepted without a turn starting"

// kimiRefused is the reason of a turn Kimi ended as refused, which comes with no words of its own: a prompt the ACP
// answered with the refusal stop reason, or a Kimi Server turn that ended filtered or blocked (with that word added).
// Without it the control plane took the agent's last reply for the failure's reason.
const kimiRefused = "Kimi Code refused this turn"

// kimiTurnOutcomeWait bounds how long a turn's end is looked for in its wire once the prompt is
// answered: Kimi writes that record a moment after it answers — within 70 ms on kimi 2.1.1.
const kimiTurnOutcomeWait = 2 * time.Second

// kimiTurnWire is the main agent's wire of session id in home, and how much of it there is: where the
// records of the turn about to be prompted begin. "" when the session's directory cannot be found.
func kimiTurnWire(home, id string) (string, int64) {
	dir := kimiSessionDirIn(home, id)
	if dir == "" {
		return "", 0
	}
	wire := filepath.Join(dir, "agents", "main", "wire.jsonl")
	var from int64
	if info, err := os.Stat(wire); err == nil {
		from = info.Size()
	}
	return wire, from
}

// kimiTurnOutcome is what the turn's own record says about a prompt Kimi answered `end_turn`.
//
// It has to be read at all because Kimi's ACP answers a FAILED turn as end_turn and says nothing of
// why — its own comment: "failed → end_turn (with the out-of-band error logged by the caller)" — so
// the wire is the only place the reason exists. Reporting only the one error this used to name (the
// account's usage limit) left every other failed turn looking exactly like a turn that ran and
// completed with nothing to say: no assistant event, no result, no error. The control plane owes the
// person an answer to a message with none of those, so it delivered the same message again —
// seconds apart, unbacked-off, for as long as the provider kept failing (2026-10-10: one turn redelivered
// 67 times in three minutes) — and nothing anywhere said why.
type kimiTurnOutcome struct {
	// read is false when the session's wire could not be read at all: nothing is knowable about this
	// prompt, and the turn stands as the runner has always reported it.
	read bool
	// ran is true when a turn opened for this prompt reached its end record. False with read true is
	// the prompt Kimi never ran (kimiNoTurn).
	ran bool
	// failure is the sentence the turn failed with, "" when it did not fail; classified is what its
	// error's name says it was (kimiFailureRules), zero when it did not fail or the name is not mapped.
	failure    string
	classified engineFailure
	// compactionDropped is true when the turn failed because Kimi dropped the compaction it was
	// waiting on, before its model was asked anything (kimiTurnRecord.compactionDropped).
	compactionDropped bool
	// text is what the turn answered, as its record holds it. ACP streams nothing of a prompt Kimi
	// queued behind a turn of its own (kimiTurnLedger), so this is the only place that answer is.
	text string
}

// readKimiTurnOutcome reads the outcome of the turn this prompt opened, waiting up to
// kimiTurnOutcomeWait for its end record. A record that reaches the wire a moment after the answer
// is waited for; one that never does, with the prompt answered, is a turn that never opened. While
// a turn is open on the wire (turns, nil when nothing follows it) the wait goes on: Kimi queued
// this prompt behind a turn of its own and runs it when that one ends.
func readKimiTurnOutcome(ctx context.Context, wire string, from int64, turns *kimiTurnLedger) kimiTurnOutcome {
	if wire == "" {
		return kimiTurnOutcome{}
	}
	began := time.Now()
	deadline := began.Add(kimiTurnOutcomeWait)
	for {
		if ended, ok := kimiTurnEnded(wire, from); ok {
			if ended.Reason != "failed" {
				return kimiTurnOutcome{read: true, ran: true, text: ended.text}
			}
			return kimiTurnOutcome{read: true, ran: true, failure: kimiFailureSentence(ended.Error), classified: kimiTurnFailureOf(ended.Error), compactionDropped: ended.compactionDropped, text: ended.text}
		}
		if turns.running() && time.Since(began) < kimiQueuedTurnWait {
			deadline = time.Now().Add(kimiTurnOutcomeWait)
		}
		if !time.Now().Before(deadline) {
			// Answered `end_turn` with no turn on the wire behind it: the engine's agent was not idle
			// (or had no model), queued the prompt, and settled the answer without launching anything.
			return kimiTurnOutcome{read: true}
		}
		select {
		case <-ctx.Done():
			// Shutting down: the prompt's fate is the redelivery's to decide, not this reading's.
			return kimiTurnOutcome{}
		case <-time.After(20 * time.Millisecond):
		}
	}
}

// kimiFailureSentence is how a turn Kimi recorded as failed is reported, from the name and message
// of the record's error. The account's usage limit keeps the words the control plane and every
// client read as a spent quota (USAGE_LIMIT_ERROR_MARKERS, "hit your usage limit") — Kimi gives none
// of its own on this path — so a session on Automatic is moved to another account with room and
// re-sent, as a Codex one is, and Kimi's own message follows them. Every other name Kimi has
// (APIProviderRateLimitError, APIProviderOverloadedError, APIConnectionError, APIContextOverflowError,
// APIStatusError, …) keeps its own name and words: the sentence is what a person reads and what the
// control plane decides the failure was from, and inventing a shape for it — a status code this
// record does not carry, the words of another engine's classifier — would classify a failure by a
// guess.
func kimiFailureSentence(err *kimiTurnError) string {
	if err == nil {
		return "Kimi Code failed this turn"
	}
	message := strings.TrimSpace(err.Message)
	if err.Name == kimiQuotaExhaustedError {
		sentence := "You've hit your usage limit on this Kimi Code account"
		if message != "" {
			sentence += " — " + message
		}
		return sentence
	}
	sentence := "Kimi Code failed this turn"
	// An error Kimi raises itself has no name, only a code ("internal"): the code is the only word
	// that says what kind of failure it was.
	if label := firstNonEmpty(err.Name, err.Code); label != "" {
		sentence += " (" + label + ")"
	}
	if message != "" {
		sentence += ": " + clip(message, kimiRPCErrorDataMax)
	}
	return sentence
}

// kimiFailureRules is Kimi Code's table (§5.3). A turn record's error is matched by its name, which Kimi records as
// data, never by its words. A failed prompt Kimi answers as a JSON-RPC error instead has no name: newer Kimi CLIs
// reject the prompt of a turn whose provider refused the account with -32000 "Authentication required: <the
// provider's sentence>" (kimiPromptFailureOf), and that sentence is all there is to match. Each row's recorded
// sample is in kimi_failure_test.go. Not mapped, for want of a recorded turn: APIProviderOverloadedError,
// APIConnectionError, APIProviderRateLimitError, and any other sentence an authentication refusal carries.
var kimiFailureRules = []failureRule{
	{Code: kimiQuotaExhaustedError, Kind: failureUsageLimit, Text: func(said string) string {
		return kimiFailureSentence(&kimiTurnError{Name: kimiQuotaExhaustedError, Message: said})
	}},
	// Signed in, but the plan has no Kimi Code: a person has to change the subscription.
	{Prefix: kimiNoPlanAccess, Kind: failureAccountAction},
}

// kimiNoPlanAccess opens the prompt error of an account whose plan does not include Kimi Code (provider.auth_error).
const kimiNoPlanAccess = "Authentication required: Your current subscription does not have access to Kimi Code"

// kimiPromptFailureOf is what a prompt Kimi answered with a JSON-RPC error failed with: an authentication refusal
// (-32000) to session/prompt, classified by its sentence; zero for anything else. Its Text is what the transcript
// already shows for the error.
func kimiPromptFailureOf(err error) engineFailure {
	failure, ok := err.(*kimiRPCFailure)
	if !ok || failure.method != "session/prompt" || failure.err.Code != -32000 {
		return engineFailure{}
	}
	classified := matchFailure(kimiFailureRules, failure.err.Message, "")
	if classified.Kind == "" {
		return engineFailure{}
	}
	classified.Text = failure.Error()
	return classified
}

// kimiTurnFailureOf is what a turn Kimi recorded as failed failed with, by its error's name; zero when the name is
// not mapped. Its Text is kimiFailureSentence's.
func kimiTurnFailureOf(err *kimiTurnError) engineFailure {
	if err == nil {
		return engineFailure{}
	}
	failure := matchFailure(kimiFailureRules, err.Message, err.Name)
	if failure.Kind == "" {
		return engineFailure{}
	}
	failure.Text = kimiFailureSentence(err)
	return failure
}

// kimiTurnError is the error a turn.ended record carries when the turn failed: the engine's own
// name for it and the provider's sentence.
type kimiTurnError struct {
	Name    string `json:"name"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// kimiFinishedFailure is the classification of a turn that failed with errorText: the record's, when that is
// the sentence the turn failed with, else none (a refusal, a prompt that failed, a turn that never opened).
func kimiFinishedFailure(errorText string, outcome kimiTurnOutcome) engineFailure {
	if errorText == "" || errorText != outcome.failure {
		return engineFailure{}
	}
	return outcome.classified
}

// kimiTurnFailure is the classification of a finished prompt: its JSON-RPC error's, when it failed with one, else
// its turn record's (kimiFinishedFailure).
func kimiTurnFailure(errorText string, done kimiPromptResult) engineFailure {
	if done.err != nil {
		return kimiPromptFailureOf(done.err)
	}
	if errorText == kimiRefused {
		return engineFailure{Kind: failureRequestRefused, Scope: failureScopeRequest}
	}
	return kimiFinishedFailure(errorText, done.outcome)
}

// kimiTurnSaidNothing: whether the turn's stream carried no text, no reasoning, no tool call and no
// plan. The other half of "this prompt never opened a turn" (kimiNoTurn) — a prompt the engine
// queued instead of running sends no notification of any kind before its `end_turn`, so a turn
// whose stream is silent and whose record is missing is one that never started.
func kimiTurnSaidNothing(turn *kimiActiveTurn) bool {
	return strings.TrimSpace(turn.text.String()) == "" &&
		strings.TrimSpace(turn.thought.String()) == "" &&
		len(turn.seenTools) == 0 &&
		turn.plans == 0
}

// kimiTurnRecord is what is read of the records Kimi writes to an agent's wire as one of its turns
// opens (turn.prompt) and ends (turn.ended, whose error says why a failed one failed).
type kimiTurnRecord struct {
	Type    string          `json:"type"`
	AgentID string          `json:"agentId"`
	TurnID  json.RawMessage `json:"turnId"`
	Reason  string          `json:"reason"`
	Error   *kimiTurnError  `json:"error"`
	Kind    string          `json:"kind"`
	// Origin is what opened a turn.prompt: "user" for a prompt sent over ACP, "task" for a
	// background task's notification Kimi answers by itself. Absent on older records.
	Origin *struct {
		Kind string `json:"kind"`
	} `json:"origin"`
	// Event is a context.append_loop_event's event; only its text parts are read (text).
	Event *struct {
		Type   string          `json:"type"`
		TurnID json.RawMessage `json:"turnId"`
		Part   *struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"part"`
	} `json:"event"`
	// text is the answer the turn wrote: its text parts, in order.
	text string
	// compactionDropped: a full compaction of the main agent was cancelled in this turn and no model
	// request of the turn's own (an llm.request of kind "loop") came after it. Kimi 2.5.3 starts an
	// automatic compaction as a turn opens and makes the turn wait on it; when a message lands in the
	// history meanwhile (an MCP tool-update reminder), it throws the finished summary away and the
	// cancellation fails the waiting turn as `internal: [object Object]` — a turn that never ran,
	// which the same prompt sent again runs (session 34tldRMFzXMU1CBLQ1GFZ, 2026-11-12).
	compactionDropped bool
}

// kimiTurnEnded reads, from the whole lines of wire past from, the turn.ended of the main agent's turn
// that opens there: the one its first turn.prompt names. By number, because the end of the turn before
// can be written after from too, when it took longer to reach the wire than it was waited for. A turn
// Kimi opened by itself (an origin other than "user") is not the prompt's, and is passed over. False
// while it is not there yet.
func kimiTurnEnded(wire string, from int64) (kimiTurnRecord, bool) {
	f, err := os.Open(wire)
	if err != nil {
		return kimiTurnRecord{}, false
	}
	defer f.Close()
	data, err := io.ReadAll(io.NewSectionReader(f, from, 1<<62))
	if err != nil {
		return kimiTurnRecord{}, false
	}
	// A line still being written is not read until it is whole.
	end := bytes.LastIndexByte(data, '\n')
	if end < 0 {
		return kimiTurnRecord{}, false
	}
	var turn json.RawMessage
	var text strings.Builder
	dropped := false
	for _, line := range bytes.Split(data[:end], []byte{'\n'}) {
		if !bytes.Contains(line, []byte(`"turn.`)) && !bytes.Contains(line, []byte(`"full_compaction.cancel"`)) &&
			!bytes.Contains(line, []byte(`"llm.request"`)) && !bytes.Contains(line, []byte(`"content.part"`)) {
			continue
		}
		var rec kimiTurnRecord
		if json.Unmarshal(line, &rec) != nil || rec.AgentID != "main" {
			continue
		}
		switch {
		case rec.Type == "context.append_loop_event":
			if ev := rec.Event; turn != nil && ev != nil && ev.Type == "content.part" && ev.Part != nil &&
				ev.Part.Type == "text" && strings.Trim(string(ev.TurnID), `"`) == strings.Trim(string(turn), `"`) {
				text.WriteString(ev.Part.Text)
			}
		case rec.Type == "full_compaction.cancel" && turn != nil:
			dropped = true
		case rec.Type == "llm.request" && rec.Kind == "loop" && turn != nil:
			dropped = false
		case len(rec.TurnID) == 0:
		case rec.Type == "turn.prompt" && turn == nil:
			if rec.Origin == nil || rec.Origin.Kind == "" || rec.Origin.Kind == "user" {
				turn = rec.TurnID
			}
		case rec.Type == "turn.ended" && turn != nil && bytes.Equal(rec.TurnID, turn):
			rec.compactionDropped = dropped && rec.Reason == "failed"
			rec.text = strings.TrimSpace(text.String())
			return rec, true
		}
	}
	return kimiTurnRecord{}, false
}

func runKimiSessionProcess(ctx context.Context, shutdownCtx context.Context, t *Transport, job *ClaimedSession, leaseGeneration, execDir, scratchDir string, emit emitFn, emitFor emitTurnFn, setTurn func(string), _ bool, bg *bgTailer, completeTurn turnCompleter, waitTurnPermit turnPermitWaiter, onLeaseLost leaseLossHandler) (string, bool, bool) {
	setTurn("")
	if err := guardKimiProjectMCP(execDir); err != nil {
		emit(evError, errorEvent(err.Error(), failureCodeWorkDirUnusable))
		return stFailed, true, false
	}
	if msg := kimiToolPolicyError(job.Agent); msg != "" {
		emit(evError, map[string]interface{}{"message": msg})
		return stFailed, true, false
	}
	// The account's home: the KIMI_CODE_HOME the session's environment names, else Default's.
	realHome, err := effectiveKimiHome(envWithAgent(job.Agent.Env), execDir)
	if err != nil {
		emit(evError, errorEvent("failed to resolve the Kimi home directory: "+err.Error(), failureCodeEngineStateUnusable))
		return stFailed, true, false
	}
	if err := ensureKimiHomeStores(realHome); err != nil {
		emit(evError, errorEvent("failed to prepare the Kimi home: "+err.Error(), errorCode(err)))
		return stFailed, true, false
	}
	// A session that has run resumes what it said on whichever of this machine's Kimi accounts said it
	// last — one moved here by hand, or off an account whose usage limit stopped it — so that is carried
	// into this account first. One that cannot be carried is not resumed from an older copy here, which
	// would drop the turns it had since without anybody knowing: the run fails, and this account's
	// sessions are as they were.
	if job.RuntimeSessionID != "" {
		var recorded string
		if meta := readSessionMeta(filepath.Join(scratchDir, "meta.json")); meta != nil {
			recorded = meta.KimiCodeHome
		}
		if _, err := carryKimiConversation(realHome, job.RuntimeSessionID, recorded); err != nil {
			emit(evError, errorEvent("failed to bring this session's Kimi conversation to the account it now runs on: "+err.Error(), failureCodeConversationNotResumable))
			return stFailed, true, false
		}
	}
	kimiHome, err := prepareKimiHomeOverlay(scratchDir, realHome, kimiHomeWithout(job)...)
	if err != nil {
		emit(evError, errorEvent("failed to prepare the private Kimi home: "+err.Error(), failureCodeEngineStateUnusable))
		return stFailed, true, false
	}
	// Registered before the spawn so a failed start is cleaned up too. Defers run
	// LIFO, so the overlay outlives the process it belongs to.
	defer func() { _ = removeKimiHomeOverlay(kimiHome) }()
	if err := writeKimiHomeMCPConfig(kimiHome, kimiMCPConfigRecord(job.Agent, orbitCLIExecutable())); err != nil {
		emit(evError, errorEvent("failed to write the Kimi MCP configuration: "+err.Error(), failureCodeEngineStateUnusable))
		return stFailed, true, false
	}

	app, err := startKimiACP(ctx, t, job, execDir, kimiHome, emit)
	if err != nil {
		emit(evError, errorEvent("failed to spawn kimi acp: "+err.Error(), failureCodeEngineStartFailed))
		return stFailed, true, false
	}
	defer app.close()

	var activeMu sync.Mutex
	var active *kimiActiveTurn
	gauge := &kimiUsageGauge{}
	compaction := newACPUpdateCompactionTracker(emit)
	defer compaction.clearIfActive()
	var expectedSessionID atomic.Value
	expectedSessionID.Store("")
	// The shell calls Kimi has open: what a stop cuts (listTurnCommands).
	shellCalls := &openShellCalls{tools: kimiShellTools}
	observed := func(eventType string, payload map[string]interface{}) {
		shellCalls.observe(eventType, payload)
		emit(eventType, payload)
	}
	// Consume from process start, including initialize/session-new. Responses
	// carry FIFO barriers, so this single consumer is the ordering authority for
	// every notification that precedes them on Kimi's stdout.
	app.wg.Add(1)
	go func() {
		defer app.wg.Done()
		// Kimi reports usage mid-turn; a tool-heavy turn is many minutes from its turn_end, so
		// move the gauge as the reading moves instead of leaving it empty until then.
		var ctxPing contextPinger
		process := func(item kimiInboundItem) {
			if item.barrier != nil {
				close(item.barrier)
				return
			}
			if item.message != nil {
				handleKimiNotification(expectedSessionID.Load().(string), *item.message, observed, &activeMu, &active, gauge, bg, compaction)
				activeMu.Lock()
				inTurn := active != nil && !active.waiting
				activeMu.Unlock()
				if inTurn {
					kimiPingContext(&ctxPing, gauge, job, emit)
				}
			}
		}
		for {
			select {
			case <-ctx.Done():
				return
			case <-app.done:
				// readLoop closes done only after EOF, so no producer remains. Drain
				// every queued tail event before this engine generation can return.
				for {
					select {
					case item := <-app.notifications:
						process(item)
					default:
						return
					}
				}
			case item := <-app.notifications:
				process(item)
			}
		}
	}()

	if err := app.initialize(ctx); err != nil {
		emit(evError, startFailureEvent(kimiAuthMessage(err), kimiSignedOut(err)))
		return stFailed, true, false
	}
	// Read from before the resume: Kimi opens its turns for the background tasks its previous
	// process lost while resuming (kimiTurnLedger).
	turns := newKimiTurnLedger(realHome, job.RuntimeSessionID)
	sessionID, err := app.startOrResumeSession(ctx, job, execDir)
	if err != nil {
		emit(evError, startFailureEvent(kimiAuthMessage(err), kimiSignedOut(err)))
		return stFailed, true, false
	}
	turns.setSession(sessionID)
	job.RuntimeSessionID = sessionID
	// Whether the conversation holds Orbit's instructions, read from its own history (a resumed one's included).
	instructions := newKimiInstructionLedger(realHome, sessionID)
	expectedSessionID.Store(sessionID)
	writeKimiSessionMeta(scratchDir, job, execDir)
	if err := app.configureSession(ctx, sessionID, job.Agent); err != nil {
		emit(evError, map[string]interface{}{"message": "failed to configure Kimi session: " + err.Error()})
		return stFailed, true, false
	}
	emit(evSystem, map[string]interface{}{
		"subtype":   "init",
		"sessionId": sessionID,
		"provider":  providerKimi,
		"runtime":   "acp",
	})
	// ACP reports nothing of what a sub-agent does while an Agent call runs — its card spins
	// blank for minutes. The wires under the session's agents/ hold that work as it happens;
	// the relay re-emits it parent-stamped, so the card fills as the sub-agent runs. Its stop
	// must precede the overlay's removal: the wires are read through it.
	subRelay := startKimiSubRelay(ctx, kimiSessionDirIn(realHome, sessionID), scratchDir, emit)
	defer subRelay.stop()
	pollCtx, pollCancel := context.WithCancel(ctx)
	defer pollCancel()
	// The generation's inbox: what fetches its turns, and the turnIds being processed.
	inbox := newInboxPoller(t, job.SessionID, leaseGeneration)
	inbox.holdTurns(waitTurnPermit, job, completeTurn) // a turn waiting for its permit does not stop the inbox being read
	defer inbox.close()
	inboxCh := make(chan *RunInboxResponse, 8)
	app.wg.Add(1)
	go func() {
		defer app.wg.Done()
		for pollCtx.Err() == nil {
			resp, pollErr := inbox.next(pollCtx)
			if pollErr != nil {
				if pollCtx.Err() == nil && isLeaseOwnershipError(pollErr) {
					onLeaseLost(pollErr)
				}
				return
			}
			select {
			case inboxCh <- resp:
			case <-pollCtx.Done():
				return
			}
		}
	}()

	promptDone := make(chan kimiPromptResult, 1)
	var pendingShellCtx []string
	draining := false
	var drainTimer <-chan time.Time
	shutdownDone := shutdownCtx.Done()
	interruptRequested := false
	// The commands a stop cut, listed when it was asked for and ended once Kimi has answered it.
	var cut turnCommands

	finishTurn := func(done kimiPromptResult) {
		activeMu.Lock()
		if active == nil || active.orbitTurnID != done.turnID {
			activeMu.Unlock()
			return
		}
		turn := active
		active = nil
		activeMu.Unlock()
		compaction.clearIfActive()
		app.cancelPermissions()

		status, subtype := stSucceeded, "completed"
		resultText := strings.TrimSpace(turn.text.String())
		// Kimi answers a failed turn as ended and says nothing of why, so what the turn's own record
		// holds is reported as its error, as Codex reports its own, with whatever the turn said before
		// it. A prompt Kimi answered without opening a turn at all (kimiTurnOutcome) is a failure with
		// no engine turn behind it: reported as one, and counted as none, which is the shape the
		// control plane re-sends on its own retry ladder rather than redelivering at once.
		numTurns := 1
		var errorText string
		if done.err != nil {
			// Sent as the error too: a reply the record recovers below takes the result's place.
			status, subtype = stFailed, "error"
			resultText = done.err.Error()
			errorText = resultText
		} else {
			switch strings.ToLower(firstString(done.result, "stopReason", "stop_reason")) {
			case "cancelled":
				status, subtype = stInterrupted, "interrupted"
			case "refusal":
				status, subtype, errorText = stFailed, "refusal", kimiRefused
			default:
				switch {
				case done.outcome.failure != "":
					status, subtype, errorText = stFailed, "error", done.outcome.failure
				// A record the wire did not have is only a turn that never opened when the stream
				// showed nothing at all for it: a turn that said or did anything is one the record
				// merely reached the wire late for, and stands as it always has.
				case done.outcome.read && !done.outcome.ran && kimiTurnSaidNothing(turn):
					status, subtype, errorText, numTurns = stFailed, "error", kimiNoTurn, 0
				}
			}
		}
		// A prompt Kimi queued behind a turn of its own ran with nothing streamed (kimiTurnLedger):
		// its answer is the one its record holds.
		// §5.2: measured before the record's answer is added to the turn below.
		var admission *bool
		if status == stFailed {
			admission = turnAdmission(!kimiTurnSaidNothing(turn), nil, 0)
		}
		if done.outcome.ran && done.outcome.text != "" && kimiTurnSaidNothing(turn) {
			turn.text.WriteString(done.outcome.text)
			resultText = done.outcome.text
		}
		// Whatever the turn was in the middle of when it ended is the only stretch not yet
		// persisted; everything earlier landed where the stream moved past it.
		turn.flushThought(emit)
		turn.flushText(emit)
		if errorText != "" {
			emit(evError, map[string]interface{}{"message": errorText})
		}
		emit(evTurnEnd, kimiTurnEndPayload(gauge, subtype, numTurns, job))
		liveFiles, livePatches := liveDiff(job.WT)
		liveBaseSha := job.WT.baseSha()
		if completeErr := completeTurn(TurnCompleteRequest{
			TurnID:           done.turnID,
			Status:           status,
			Result:           resultText,
			Error:            errorText,
			Subtype:          subtype,
			NumTurns:         numTurns,
			RuntimeSessionID: sessionID,
			IsolationStatus:  job.IsolationStatus,
			ChangedFiles:     liveFiles,
			ChangedDiff:      livePatches,
			BaseSha:          liveBaseSha,
			WorktreeDirty:    worktreeIsDirty(job.WT),
			BranchSha:        effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
			BranchMerged:   branchMergedInto(job.WT),
			WorktreeBranch: currentBranch(job.WT),
		}.withFailure(kimiTurnFailure(errorText, done), admission)); completeErr != nil {
			logln("turn-complete failed for", job.SessionID+":", completeErr)
		}
		inbox.clearInflight(done.turnID)
		setTurn("")
	}

	for {
		select {
		case <-ctx.Done():
			app.cancelPermissions()
			return stCancelled, true, false
		case <-shutdownDone:
			if !draining {
				draining = true
				shutdownDone = nil
				pollCancel()
				drainTimer = time.After(stopDrainBudget(shutdownCtx, shutdownDrainTimeout))
				activeMu.Lock()
				idle := active == nil
				activeMu.Unlock()
				if idle {
					return stCancelled, true, false
				}
			}
		case <-drainTimer:
			// The turn still running is cut: marked, as the Claude drain marks its own (watchShutdownDrain).
			emit(evInterrupt, stopInterruptPayload(shutdownCtx))
			app.cancelPermissions()
			return stCancelled, true, false
		case <-app.done:
			if ctx.Err() != nil || shutdownCtx.Err() != nil {
				return stCancelled, true, false
			}
			// closeDone atomically closes every pending response channel before
			// done. An active prompt waiter therefore has exactly one terminal
			// result to publish; wait for it instead of using a scheduling timeout
			// that could replay an already side-effecting turn.
			activeMu.Lock()
			hadActiveTurn := active != nil
			activeMu.Unlock()
			if hadActiveTurn {
				select {
				case done := <-promptDone:
					if interruptRequested {
						done.err = nil
						done.result = map[string]interface{}{"stopReason": "cancelled"}
						finishTurn(done)
					} else if done.err == nil || !strings.Contains(done.err.Error(), "kimi acp closed") {
						finishTurn(done)
					}
				case <-ctx.Done():
					return stCancelled, true, false
				case <-shutdownCtx.Done():
					return stCancelled, true, false
				}
			}
			return stFailed, false, false
		case done := <-promptDone:
			if interruptRequested {
				done.err = nil
				done.result = map[string]interface{}{"stopReason": "cancelled"}
				// Kimi ends a stopped command itself, except where Windows refuses it the means:
				// there the runner ends the commands this stop cut.
				if n := cut.end(); n > 0 {
					logln("kimi:", job.SessionID, "— ended", n, "process tree(s) the stopped turn left running")
				}
			}
			finishTurn(done)
			interruptRequested = false
			if draining {
				return stCancelled, true, false
			}
		case resp := <-inboxCh:
			if draining || resp == nil {
				continue
			}
			switch resp.Kind {
			case "steer":
				// A message meant to join the turn already running. This engine's turn call is
				// outstanding until the turn ends, so there is nothing to hand it to — refuse it
				// where the sender can see it rather than let a leased turn go quiet.
				refuseUnsupportedSteer(resp.TurnID, resp.Content, providerKimi, job, emitFor, completeTurn)

			case "message":
				if !waitTurnPermit(ctx) {
					return stCancelled, true, false
				}
				setTurn(resp.TurnID)
				if inbox.isInflight(resp.TurnID) {
					continue
				}
				activeMu.Lock()
				busy := active != nil
				if !busy {
					active = &kimiActiveTurn{
						orbitTurnID: resp.TurnID,
						seenTools:   map[string]bool{},
						doneTools:   map[string]bool{},
						unsent:      make(chan struct{}),
						waiting:     true,
					}
				}
				activeMu.Unlock()
				if busy {
					emit(evError, map[string]interface{}{"message": "Kimi already has an active turn"})
					setTurn("")
					continue
				}
				inbox.markInflight(resp.TurnID)
				prepared := prepareKimiPrompt(ctx, t, job, resp, pendingShellCtx, instructions)
				pendingShellCtx = nil
				emitAttachmentFailureNotice(emit, prepared.failed)
				userEvent := map[string]interface{}{"text": resp.Content}
				if len(prepared.refs) > 0 {
					userEvent["attachments"] = prepared.refs
				}
				emit(evUser, userEvent)
				turnID := resp.TurnID
				interruptRequested = false
				prompt := map[string]interface{}{
					"sessionId": sessionID,
					"prompt":    prepared.blocks,
				}
				unsent := active.unsent
				app.wg.Add(1)
				go func() {
					defer app.wg.Done()
					var result map[string]interface{}
					var waitErr error
					var outcome kimiTurnOutcome
					compactionRetries := 0
					busyRetries := 0
					totalWaited := time.Duration(0)
					loggedOwnTurn := false
					for {
						// A prompt sent while Kimi runs a turn of its own is either queued behind it
						// and answered end_turn at once (kimi 2.6.0) or rejected with turn.agent_busy
						// (kimi 2.9.0): wait until no turn is open on the main agent's wire first.
						waited, ownTurnErr := waitKimiOwnTurn(ctx, app.done, unsent, turns)
						totalWaited += waited
						if ownTurnErr != nil {
							done := kimiPromptResult{turnID: turnID, err: ownTurnErr}
							if ownTurnErr == errKimiPromptUnsent {
								done = kimiPromptResult{turnID: turnID, result: map[string]interface{}{"stopReason": "cancelled"}}
							}
							select {
							case promptDone <- done:
							case <-ctx.Done():
							}
							return
						}
						// Under activeMu, with an interrupt's check of unsent: a Stop pressed while the
						// prompt waited is never followed by the prompt itself.
						activeMu.Lock()
						select {
						case <-unsent:
							activeMu.Unlock()
							select {
							case promptDone <- kimiPromptResult{turnID: turnID, result: map[string]interface{}{"stopReason": "cancelled"}}:
							case <-ctx.Done():
							}
							return
						default:
						}
						if active != nil && active.orbitTurnID == turnID {
							active.waiting = false
						}
						app.beginPermissionTurn()
						wire, wireFrom := kimiTurnWire(realHome, sessionID)
						pending, writeAck, promptErr := app.queueRequest("session/prompt", prompt)
						activeMu.Unlock()
						if promptErr != nil {
							select {
							case promptDone <- kimiPromptResult{turnID: turnID, err: promptErr}:
							case <-ctx.Done():
							}
							return
						}
						if !loggedOwnTurn && totalWaited >= kimiForeignTurnPoll {
							loggedOwnTurn = true
							logln("kimi ran a turn of its own; prompt for", job.SessionID, "sent after", totalWaited.Round(time.Millisecond))
						}

						result, waitErr, outcome = nil, nil, kimiTurnOutcome{}
						select {
						case waitErr = <-writeAck:
							if waitErr == nil {
								result, waitErr = app.waitRequest(ctx, pending)
							} else {
								app.forget(pending.id)
							}
						case <-app.done:
							app.forget(pending.id)
							waitErr = fmt.Errorf("kimi acp closed")
						case <-ctx.Done():
							app.forget(pending.id)
							waitErr = ctx.Err()
						}

						// Kimi 2.9.0 rejects a session/prompt sent while another turn is in progress
						// with turn.agent_busy instead of queuing it (e.g. a race right as an own turn
						// opens, or a quiet-timeout probe while a long silent command in an own turn
						// is still running). Park notifications and permissions again, wait for the
						// in-progress turn to finish, and retry the same prompt.
						if isKimiAgentBusy(waitErr) && ctx.Err() == nil {
							busyRetries++
							if busyRetries == 1 {
								logln("kimi reported turn.agent_busy for", job.SessionID+"; waiting for the in-progress turn to finish before retrying prompt")
							}
							activeMu.Lock()
							if active != nil && active.orbitTurnID == turnID {
								active.resetForBusyRetry()
							}
							activeMu.Unlock()
							app.cancelPermissions()
							backoff := kimiAgentBusyPoll
							if busyRetries > 1 && !turns.running() {
								backoff = min(kimiAgentBusyPoll*time.Duration(busyRetries), 2*time.Second)
							}
							select {
							case <-unsent:
								select {
								case promptDone <- kimiPromptResult{turnID: turnID, result: map[string]interface{}{"stopReason": "cancelled"}}:
								case <-ctx.Done():
								}
								return
							case <-app.done:
								waitErr = fmt.Errorf("kimi acp closed")
							case <-ctx.Done():
								waitErr = ctx.Err()
							case <-time.After(backoff):
								continue
							}
							break
						}

						// A failed turn is answered as end_turn, and only then is its record read.
						if waitErr == nil && strings.EqualFold(firstString(result, "stopReason", "stop_reason"), "end_turn") {
							outcome = readKimiTurnOutcome(ctx, wire, wireFrom, turns)
						}
						// A turn failed only by the compaction Kimi dropped never reached its model: the
						// same prompt is sent once more, as part of the same Orbit turn, and it is that
						// attempt that answers the turn (kimiTurnRecord.compactionDropped).
						if !outcome.compactionDropped || compactionRetries > 0 || ctx.Err() != nil {
							break
						}
						compactionRetries++
						logln("kimi dropped the compaction turn", turnID, "waited on; sending its prompt again for", job.SessionID)
					}
					select {
					case promptDone <- kimiPromptResult{turnID: turnID, result: result, err: waitErr, outcome: outcome}:
					case <-ctx.Done():
					}
				}()

			case "shell":
				if !waitTurnPermit(ctx) {
					return stCancelled, true, false
				}
				if !inbox.markInflight(resp.TurnID) {
					continue
				}
				setTurn(resp.TurnID)
				if shellCommand, background := shellTurnBackgroundCommand(resp); background {
					runShellTurnBackground(bg, execDir, scratchDir, shellCommand, resp.TurnID, emit, job.Agent.Env)
					if err := completeTurn(TurnCompleteRequest{
						TurnID: resp.TurnID, Status: stSucceeded, Result: "started in background", Subtype: "shell",
						RuntimeSessionID: sessionID, BranchSha: effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
					}); err != nil {
						logln("shell turn-complete failed for", job.SessionID+":", err)
					}
				} else {
					req, shellErr := runSynchronousShellTurn(ctx, t, job, execDir, resp, emit, inbox)
					if shellErr != nil {
						logln("executable shell start failed for", job.SessionID+":", shellErr)
						req = TurnCompleteRequest{TurnID: resp.TurnID, Status: stFailed, Result: shellErr.Error(), Subtype: "shell"}
					}
					if req.ShellOutput != nil {
						pendingShellCtx = append(pendingShellCtx,
							fmt.Sprintf("<bash-input>%s</bash-input>\n<bash-stdout>%s</bash-stdout>", resp.Content, *req.ShellOutput))
					}
					req.RuntimeSessionID = sessionID
					req.BranchSha = effectiveBranchSha(job.WT)
					if err := completeTurn(req); err != nil {
						logln("shell turn-complete failed for", job.SessionID+":", err)
					}
				}
				inbox.clearInflight(resp.TurnID)
				setTurn("")

			case "interrupt":
				// RunInterruptRequest.stopBackgroundWork — the composer's Stop ends this
				// session's background work with the turn; see bgTailer.stopBackgroundWork.
				stopBackgroundWorkForTurn(bg, resp)
				// A Stop that ended a `!` shell command wrote its marker with that turn, and Kimi, idle
				// while the command ran, has nothing to cancel (shell_turn_stop.go).
				if inbox.stoppedShellTurn(resp) {
					activeMu.Lock()
					idle := active == nil
					activeMu.Unlock()
					if idle {
						continue
					}
				}
				emit(evInterrupt, map[string]interface{}{})
				// Listed before Kimi is asked, and once a turn: its answer closes the calls the stop cuts.
				if !interruptRequested {
					cut = listTurnCommands(app.cmd, shellCalls.openSince())
				}
				interruptRequested = true
				activeMu.Lock()
				if active != nil && !active.unsentClosed {
					close(active.unsent)
					active.unsentClosed = true
				}
				activeMu.Unlock()
				app.cancelPermissions()
				ack, cancelErr := app.queueNotify("session/cancel", map[string]interface{}{"sessionId": sessionID})
				if cancelErr != nil {
					app.cancel()
				} else {
					// A wedged child may stop reading midway through a large prompt. The
					// FIFO preserves prompt->cancel order; this watchdog bounds the wait
					// and recycles the engine if those bytes cannot be delivered.
					app.wg.Add(1)
					go func() {
						defer app.wg.Done()
						select {
						case err := <-ack:
							if err != nil {
								app.cancel()
							}
						case <-time.After(kimiCancelWriteTimeout):
							app.cancel()
						case <-app.done:
						}
					}()
				}

			case "reload":
				applyRuntimeReload(job, resp.Content)
				if applyProviderEnv(job, resp) {
					// KIMI_MODEL_* is read when the CLI starts — it is what makes the ACP
					// process talk to this provider at all — so a switch cannot be
					// reconfigured into the running session. Re-spawn instead; the ACP
					// session id is on the job and the conversation resumes with it.
					return stCancelled, false, true
				}
				if err := app.configureSession(ctx, sessionID, job.Agent); err != nil {
					emit(evError, map[string]interface{}{"message": "failed to reconfigure Kimi session: " + err.Error()})
				} else {
					emit(evSystem, map[string]interface{}{
						"subtype": "resumed", "reason": "config_changed", "runtime": "acp",
					})
				}

			case "diff":
				liveFiles, livePatches := liveDiff(job.WT)
				liveBaseSha := job.WT.baseSha()
				if err := t.diffResult(job.SessionID, DiffResultRequest{
					ChangedFiles: liveFiles, ChangedDiff: livePatches,
					BaseSha:       liveBaseSha,
					WorktreeDirty: worktreeIsDirty(job.WT), BranchMerged: branchMergedInto(job.WT),
					BranchSha: effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT), WorktreeBranch: currentBranch(job.WT),
				}); err != nil {
					logln("diff-result failed for", job.SessionID+":", err)
				}

			case "end":
				app.cancelPermissions()
				return stSucceeded, true, false
			}
		}
	}
}

// kimiToolInputRegistryMax bounds the joined-input map; entries past it are
// evicted oldest-first. A permission request names a call from the current
// turn, so a few hundred entries is far beyond reach.
const kimiToolInputRegistryMax = 512

// noteKimiToolInput records a session/update's tool arguments, keyed by
// toolCallId, for the permission bridge. Runs in readLoop, so every line Kimi
// wrote before a session/request_permission is recorded before the request's
// handler goroutine can run.
func (a *kimiACPClient) noteKimiToolInput(params map[string]interface{}) {
	update := mapValue(params["update"])
	kind := firstString(update, "sessionUpdate", "session_update")
	if kind != "tool_call" && kind != "tool_call_update" {
		return
	}
	id := firstString(update, "toolCallId", "tool_call_id")
	if id == "" {
		return
	}
	input := mapValue(firstPresent(update, "rawInput", "raw_input"))
	if input == nil {
		input = kimiStreamedArgs(update)
	}
	if input == nil {
		return
	}
	a.inputsMu.Lock()
	defer a.inputsMu.Unlock()
	if a.toolInputs == nil {
		a.toolInputs = map[string]map[string]interface{}{}
	}
	if _, ok := a.toolInputs[id]; !ok {
		a.toolInputOrder = append(a.toolInputOrder, id)
		for len(a.toolInputOrder) > kimiToolInputRegistryMax {
			delete(a.toolInputs, a.toolInputOrder[0])
			a.toolInputOrder = a.toolInputOrder[1:]
		}
	}
	a.toolInputs[id] = input
}

// kimiStreamedArgs reads a streaming tool_call_update's content text as the
// call's arguments. Each delta carries the whole arguments document so far
// (not a fragment), so the last text of a pending/in_progress update is the
// input once it parses as a JSON object. A completed update's content is the
// tool's result instead, and is never taken for the input.
func kimiStreamedArgs(update map[string]interface{}) map[string]interface{} {
	switch status := strings.ToLower(firstString(update, "status")); status {
	case "", "pending", "in_progress":
	default:
		return nil
	}
	rows, _ := update["content"].([]interface{})
	text := ""
	for _, rowValue := range rows {
		row := mapValue(rowValue)
		if t := kimiContentText(row["content"]); t != "" {
			text = t
		}
	}
	text = strings.TrimSpace(text)
	if !strings.HasPrefix(text, "{") || !strings.HasSuffix(text, "}") {
		return nil
	}
	var parsed map[string]interface{}
	if err := json.Unmarshal([]byte(text), &parsed); err != nil {
		return nil
	}
	return parsed
}

// kimiToolInputLookup answers the arguments recorded for a tool call, or nil.
func (a *kimiACPClient) kimiToolInputLookup(toolCallID string) map[string]interface{} {
	a.inputsMu.Lock()
	defer a.inputsMu.Unlock()
	return a.toolInputs[toolCallID]
}

// kimiPermissionToolInput resolves the input a permission card is filed with.
// Kimi's request carries no rawInput, so the joined stream answers by
// toolCallId; kimiPermissionFallbackInput is the last resort, never the raw
// toolCall map — filing it rendered the web card as a bare "$".
func (a *kimiACPClient) kimiPermissionToolInput(toolCall map[string]interface{}, toolUseID string) interface{} {
	if input := firstPresent(toolCall, "rawInput", "raw_input"); mapValue(input) != nil {
		return input
	}
	if joined := a.kimiToolInputLookup(toolUseID); joined != nil {
		return joined
	}
	return kimiPermissionFallbackInput(toolCall)
}

// kimiPermissionFallbackInput derives a card body from the permission
// request's own content when the stream had no arguments to join: a diff entry
// (Kimi's Edit/Write approvals carry one) becomes the file fields the card
// renders, and anything else keeps the engine's action line
// ("Requesting approval to …") as the description so one card can still be
// told from another.
func kimiPermissionFallbackInput(toolCall map[string]interface{}) map[string]interface{} {
	rows, _ := toolCall["content"].([]interface{})
	for _, rowValue := range rows {
		row := mapValue(rowValue)
		if firstString(row, "type") != "diff" {
			continue
		}
		input := map[string]interface{}{}
		if path := firstString(row, "path"); path != "" {
			input["file_path"] = path
		}
		if oldText, ok := row["oldText"].(string); ok {
			input["old_string"] = oldText
		}
		if newText, ok := row["newText"].(string); ok {
			input["new_string"] = newText
		}
		if len(input) > 0 {
			return input
		}
	}
	for _, rowValue := range rows {
		row := mapValue(rowValue)
		text := kimiContentText(row["content"])
		if action := strings.TrimSpace(strings.TrimPrefix(text, "Requesting approval to ")); action != "" {
			return map[string]interface{}{"description": action}
		}
	}
	return map[string]interface{}{}
}

func (a *kimiACPClient) bridgeKimiPermission(ctx context.Context, t *Transport, job *ClaimedSession, params map[string]interface{}) map[string]interface{} {
	if ctx.Err() != nil {
		return kimiCancelledPermissionResult()
	}
	toolCall := mapValue(params["toolCall"])
	if toolCall == nil {
		toolCall = mapValue(params["tool_call"])
	}
	options, _ := params["options"].([]interface{})
	toolName := firstString(toolCall, "title")
	toolUseID := firstString(toolCall, "toolCallId", "tool_call_id")
	input := a.kimiPermissionToolInput(toolCall, toolUseID)
	question, questionOptions := kimiQuestionFromPermission(toolCall, options)
	if question != "" && len(questionOptions) > 0 {
		toolName = "AskUserQuestion"
		input = map[string]interface{}{
			"questions": []map[string]interface{}{{
				"question": question,
				"options":  questionOptions,
			}},
		}
		// One plan to approve is Orbit's plan card, which renders the plan as Markdown: its Approve is
		// Kimi's allow_once plan_approve and its Keep planning the first reject_once, plan_revise
		// (kimiPermissionOption). A choice between plans (plan_opt_*) stays a question.
		if kimiHasOption(options, "plan_approve") {
			toolName = "ExitPlanMode"
			input = map[string]interface{}{"plan": question}
		}
	}
	if ctx.Err() != nil {
		return kimiCancelledPermissionResult()
	}
	if optionID, decided := kimiAutomaticPermissionOption(job, toolName, input, options, question); decided {
		if ctx.Err() != nil {
			return kimiCancelledPermissionResult()
		}
		if optionID == "" {
			return kimiCancelledPermissionResult()
		}
		return map[string]interface{}{
			"outcome": map[string]interface{}{"outcome": "selected", "optionId": optionID},
		}
	}
	approvalID, err := t.createApproval(ctx, job.SessionID, map[string]interface{}{
		"toolName":  toolName,
		"input":     input,
		"toolUseId": toolUseID,
	})
	if err != nil {
		return kimiCancelledPermissionResult()
	}
	decision, err := awaitApprovalDecision(ctx, t, job.SessionID, approvalID)
	if err != nil {
		return kimiCancelledPermissionResult()
	}
	optionID := kimiPermissionOption(options, decision, question)
	if optionID == "" {
		return kimiCancelledPermissionResult()
	}
	return map[string]interface{}{
		"outcome": map[string]interface{}{"outcome": "selected", "optionId": optionID},
	}
}

// kimiAutomaticPermissionOption applies Orbit's non-interactive policy before
// creating a UI approval. Questions and plan choices always reach the user.
// Explicit deny rules win, explicit allow rules are one-shot approved, Accept
// Edits approves Kimi's file mutation tools, and Don't Ask rejects every other
// permission prompt. The second return value distinguishes "ask the user"
// from a fail-closed decision when Kimi supplies no matching reject option.
func kimiAutomaticPermissionOption(job *ClaimedSession, toolName string, input interface{}, options []interface{}, question string) (string, bool) {
	if job == nil || question != "" {
		return "", false
	}
	selectDecision := func(allowed bool) (string, bool) {
		status := "DENIED"
		if allowed {
			status = "ALLOWED"
		}
		return kimiPermissionOption(options, &ApprovalDecisionResponse{Status: status}, ""), true
	}
	for _, rule := range job.Agent.DisallowedTools {
		if kimiToolMatchesRule(rule, toolName, input) {
			return selectDecision(false)
		}
	}
	if readonlySubagentRefusesEdit(job, toolName) {
		return selectDecision(false)
	}
	// The Files drive is read-only in Plan: Kimi's plan mode asks about every shell call, and one that writes the
	// drive is refused here rather than put on a card or allowed by a rule (plan_drive.go).
	if job.Agent.PermissionMode == "plan" && planDriveWrite(toolName, mapValue(input)) {
		return selectDecision(false)
	}
	allowed := appendUnique(job.Agent.AllowedTools,
		orbitCLIAllowedTools(
			orbitCLIPermissionExecutable(orbitCLIExecutable()),
			job.AllowOrchestration && strings.TrimSpace(job.OrchestrationToken) != "",
			job.BrowserEnabled,
			job.SandboxEnabled,
		)...)
	for _, rule := range allowed {
		if kimiToolMatchesRule(rule, toolName, input) {
			return selectDecision(true)
		}
	}
	if allowed, decided := readonlySubagentAnswer(job, toolName); decided {
		return selectDecision(allowed)
	}
	if job.Agent.PermissionMode == "acceptEdits" && (toolName == "Edit" || toolName == "Write") {
		return selectDecision(true)
	}
	if job.Agent.PermissionMode == "dontAsk" {
		return selectDecision(false)
	}
	return "", false
}

// kimiToolMatchesRule recognizes the conservative subset shared by Orbit's
// configured rules and the rules it generates itself: exact tool names,
// trailing-star tool globs (`mcp__orbit__*`), and non-shell Tool(subject) forms.
// Shell subjects are never auto-approved: matching their raw command prefix
// cannot prove that a suffix contains no operator, redirection, or substitution.
// Anything more exotic fails closed.
func kimiToolMatchesRule(rule, toolName string, input interface{}) bool {
	rule = strings.TrimSpace(rule)
	if rule == "" || toolName == "" {
		return false
	}
	if open := strings.IndexByte(rule, '('); open >= 0 && strings.HasSuffix(rule, ")") {
		if strings.TrimSpace(rule[:open]) != toolName {
			return false
		}
		if toolName == "Bash" || toolName == "Terminal" {
			return false
		}
		pattern := strings.TrimSpace(rule[open+1 : len(rule)-1])
		return kimiRuleValueMatches(pattern, kimiToolRuleSubject(toolName, input))
	}
	return kimiRuleValueMatches(rule, toolName)
}

func kimiRuleValueMatches(pattern, value string) bool {
	if pattern == value {
		return true
	}
	if strings.HasSuffix(pattern, "*") && !strings.Contains(pattern[:len(pattern)-1], "*") {
		return strings.HasPrefix(value, strings.TrimSuffix(pattern, "*"))
	}
	return false
}

func kimiToolRuleSubject(toolName string, input interface{}) string {
	m := mapValue(input)
	if m == nil {
		return ""
	}
	if toolName == "Bash" || toolName == "Terminal" {
		return firstString(m, "command", "cmd")
	}
	return firstString(m, "path", "file_path", "filePath", "url", "query")
}

func kimiQuestionFromPermission(toolCall map[string]interface{}, options []interface{}) (string, []map[string]interface{}) {
	var question string
	if rows, ok := toolCall["content"].([]interface{}); ok {
		for _, rowValue := range rows {
			row := mapValue(rowValue)
			if text := kimiContentText(row["content"]); text != "" {
				question = text
				break
			}
		}
	}
	// Kimi heads a plan review with where it saved the plan, a path in the engine's own home that
	// nobody reading the card can open.
	if strings.HasPrefix(question, "Plan saved to: ") {
		if _, plan, ok := strings.Cut(question, "\n\n"); ok {
			question = strings.TrimSpace(plan)
		}
	}
	questionOptions := []map[string]interface{}{}
	for _, optionValue := range options {
		option := mapValue(optionValue)
		id := firstString(option, "optionId", "option_id")
		if option == nil || (!strings.HasPrefix(id, "q0_opt_") && !strings.HasPrefix(id, "plan_")) {
			continue
		}
		questionOptions = append(questionOptions, map[string]interface{}{
			"label": firstString(option, "name"),
		})
	}
	if len(questionOptions) == 0 {
		return "", nil
	}
	return question, questionOptions
}

func kimiHasOption(options []interface{}, optionID string) bool {
	for _, optionValue := range options {
		if firstString(mapValue(optionValue), "optionId", "option_id") == optionID {
			return true
		}
	}
	return false
}

func kimiPermissionOption(options []interface{}, decision *ApprovalDecisionResponse, question string) string {
	if decision == nil {
		return ""
	}
	if decision.Status == "ALLOWED" && question != "" {
		labels := decision.Answers[question]
		if len(labels) > 0 {
			for _, optionValue := range options {
				option := mapValue(optionValue)
				if firstString(option, "name") == labels[0] {
					return firstString(option, "optionId", "option_id")
				}
			}
		}
	}
	wantAllow := decision.Status == "ALLOWED"
	wantAlways := wantAllow && len(decision.resolveRememberRules()) > 0
	var fallback string
	for _, optionValue := range options {
		option := mapValue(optionValue)
		id := firstString(option, "optionId", "option_id")
		kind := strings.ToLower(firstString(option, "kind"))
		if id == "" {
			continue
		}
		if wantAllow && strings.HasPrefix(kind, "allow_") {
			if fallback == "" {
				fallback = id
			}
			if (wantAlways && kind == "allow_always") || (!wantAlways && kind == "allow_once") {
				return id
			}
		}
		if !wantAllow && strings.HasPrefix(kind, "reject_") {
			if fallback == "" {
				fallback = id
			}
			if kind == "reject_once" {
				return id
			}
		}
	}
	return fallback
}

// kimiToolStartsBackgroundShell reports whether a Kimi tool call leaves a process
// running past the call. Kimi's Bash tool takes run_in_background as a sibling of
// command, and it is a real background shell: the tool returns at once with a task
// id and the process keeps going, addressed afterwards through TaskOutput/TaskStop.
//
// Deliberately narrow. `Terminal` is Kimi's other shell spelling and carries the
// same flag; the agent-launch tools also have a run_in_background, but what they
// leave running is a sub-agent INSIDE the engine, which is not a process the
// runner could have hosted and not one worth telling the user died with it.
func kimiToolStartsBackgroundShell(toolName string, input interface{}) bool {
	if toolName != "Bash" && toolName != "Terminal" {
		return false
	}
	args := mapValue(input)
	if args == nil {
		return false
	}
	return asBool(args["run_in_background"])
}
