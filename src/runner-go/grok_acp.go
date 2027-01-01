package main

// Resident Grok Build ACP session driver (docs/grok-build-runtime-contract.md).
//
// Each Orbit session runs one resident `grok --no-auto-update --permission-mode <mode> agent
// [--always-approve] [--model <model>] [--xai-api-base-url <url>] stdio` process speaking
// newline-delimited JSON-RPC 2.0 over stdio:
//   - Handshake via `initialize` (never calls `authenticate` for API keys; P0 showed -32602).
//   - Opens new conversations with `session/new`; continues existing ones with `session/resume`
//     (falling back to `session/load` only if `session/resume` returns -32601) so history is not
//     replayed with `_meta.isReplay=true`.
//   - Configures model and reasoning_effort via `session/set_config_option` only when offered by
//     the session's returned `configOptions`, and sets ACP mode (`default` or `plan`) via
//     `session/set_mode`.
//   - Serializes prompts one at a time and refuses mid-turn steers (`steersMidTurn: false`),
//     since P0 proved a second `session/prompt` queues behind the active turn (`_x.ai/queue/changed`).
//   - Bridges `session/request_permission`, maps `_x.ai/session_notification` compaction events
//     through `acpCompactionTracker`, redacts secrets from stderr/errors, and tracks turns in a
//     session-local turn ledger.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

type grokRPCError struct {
	Code    int         `json:"code"`
	Message string      `json:"message"`
	Data    interface{} `json:"data,omitempty"`
}

type grokRPCMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      interface{}     `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *grokRPCError   `json:"error,omitempty"`
}

type grokRPCReply struct {
	message grokRPCMessage
	err     error
}

type grokPending struct {
	method string
	reply  chan grokRPCReply
}

type grokWrite struct {
	wire []byte
	ack  chan error
}

// grokCallError is a JSON-RPC error returned by Grok Build's ACP server.
type grokCallError struct {
	code       int
	text       string
	detail     string
	dataCode   string // structured data.code (e.g. "FS_NOT_FOUND")
	httpStatus int    // structured data.http_status (e.g. 401, 404, 429)
}

func (e *grokCallError) Error() string { return e.text }

// GrokLaunchSpec describes a concrete `grok agent stdio` invocation.
type GrokLaunchSpec struct {
	Executable string
	Args       []string
	Cwd        string
	Env        []string
	Secrets    []string
	Policy     grokPermissionPolicy
}

// prepareGrokLaunch builds the argv, environment, and redaction secret list for a Grok Build
// ACP session strictly matching P0 flag placement rules:
//   - Root flags (`--no-auto-update`, `--permission-mode <cliMode>`) come BEFORE `agent`.
//   - Agent flags (`--always-approve`, `--model <m>`, `--xai-api-base-url <url>`) come AFTER `agent`,
//     BEFORE `stdio`.
//   - When an xAI API key is present (`XAI_API_KEY` or `GROK_CODE_XAI_API_KEY`) and no explicit
//     non-default model is set, `--model grok-4.6` is passed so Grok routes directly to `/v1/responses`.
func prepareGrokLaunch(job *ClaimedSession, execDir, exe string) (GrokLaunchSpec, error) {
	policy, err := grokPermissionPolicyFor(job.Agent.PermissionMode)
	if err != nil {
		return GrokLaunchSpec{}, err
	}
	if err := grokToolPolicyError(job.Agent); err != nil {
		return GrokLaunchSpec{}, err
	}
	cwd, err := filepath.Abs(execDir)
	if err != nil {
		return GrokLaunchSpec{}, err
	}
	if !filepath.IsAbs(exe) {
		if abs, absErr := filepath.Abs(exe); absErr == nil {
			exe = abs
		}
	}

	env := envWithAgent(job.Agent.Env)
	baseURL := strings.TrimSpace(envValue(env, grokBaseURLVar))
	hasKey := grokHasEnvAPIKey(env)

	// Strip internal Orbit base-URL handoff variable before handing env to `grok`.
	cleanEnv := make([]string, 0, len(env)+1)
	for _, entry := range env {
		if strings.HasPrefix(entry, grokBaseURLVar+"=") {
			continue
		}
		cleanEnv = append(cleanEnv, entry)
	}
	// Per live verification on Grok 2.0.13 (docs/grok-build-runtime-contract.md), an active OAuth
	// session in `$GROK_HOME/auth.json` (default `~/.grok/auth.json`) takes precedence over
	// `XAI_API_KEY`. Isolate API-key sessions to a session-scoped `GROK_HOME` (persisted under the
	// session run dir so `session/resume` still finds the conversation across runner restarts)
	// without changing `HOME` for child tools. A GROK_HOME the runner itself was started with holds
	// such a session as well, which not every session's requester may use (besideOthersLogin).
	ownHome := strings.TrimSpace(envValue(cleanEnv, "GROK_HOME")) == "" || job.besideOthersLogin("GROK_HOME")
	if hasKey && ownHome && strings.TrimSpace(job.SessionID) != "" {
		cleanEnv = envWithValue(cleanEnv, "GROK_HOME", filepath.Join(runDir(job.SessionID), "grok", "home"))
	}
	if isLandingReadOnlySession(job) {
		cleanEnv = append(withoutOrbitGitCredential(cleanEnv), envSessionRole+"="+job.OpenedBy)
		cleanEnv = append(cleanEnv, readOnlySessionGitEnv()...)
	}

	args := []string{"--no-auto-update", "--permission-mode", policy.CLIMode, "agent"}
	if policy.AlwaysApprove {
		args = append(args, "--always-approve")
	}
	model := strings.TrimSpace(job.Agent.Model)
	if model == "" || model == "default" {
		if hasKey {
			model = grokDefaultAPIModel
		} else {
			model = ""
		}
	}
	if model != "" {
		args = append(args, "--model", model)
	}
	if baseURL != "" {
		args = append(args, "--xai-api-base-url", baseURL)
	}
	args = append(args, "stdio")

	return GrokLaunchSpec{
		Executable: exe,
		Args:       args,
		Cwd:        cwd,
		Env:        cleanEnv,
		Secrets:    grokLaunchSecrets(cleanEnv),
		Policy:     policy,
	}, nil
}

func grokLaunchSecrets(env []string) []string {
	var secrets []string
	seen := map[string]bool{}
	for _, entry := range env {
		for _, prefix := range []string{"XAI_API_KEY=", "GROK_CODE_XAI_API_KEY="} {
			if value, ok := strings.CutPrefix(entry, prefix); ok {
				value = strings.TrimSpace(value)
				if value != "" && !seen[value] {
					seen[value] = true
					secrets = append(secrets, value)
				}
			}
		}
	}
	return secrets
}

var grokOrbitMCPCommand = func() (string, []string) { return orbitCLIExecutable(), []string{"mcp"} }

const grokMCPToolCallTimeout = 60 * time.Second

var grokMCPServerName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]*$`)

// grokMCPServers constructs the ACP `mcpServers` list for `session/new` and `session/resume`:
// Orbit's own `orbit mcp` stdio server first, followed by any configured agent MCP servers
// (stdio, HTTP, or SSE, matching Grok's advertised `mcpCapabilities: {http: true, sse: true}`).
func grokMCPServers(job *ClaimedSession) ([]interface{}, error) {
	command, args := grokOrbitMCPCommand()
	if !filepath.IsAbs(command) {
		return nil, withErrorCode(failureCodeEngineStateUnusable, errors.New("GROK_MCP_UNAVAILABLE: cannot resolve the orbit executable for the Orbit MCP server"))
	}
	servers := []interface{}{map[string]interface{}{
		"name":    "orbit",
		"command": command,
		"args":    args,
		"env":     orbitMCPDeclaredEnv(job, grokMCPToolCallTimeout),
	}}
	names := make([]string, 0, len(job.Agent.McpConfig))
	for name := range job.Agent.McpConfig {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if strings.EqualFold(name, "orbit") {
			continue
		}
		entry := mapValue(job.Agent.McpConfig[name])
		if !grokMCPServerName.MatchString(name) || strings.Contains(name, "__") || entry == nil {
			return nil, fmt.Errorf("GROK_MCP_INVALID: MCP server %q has no usable declaration", name)
		}
		if rawURL := firstString(entry, "url"); rawURL != "" {
			transport := strings.ToLower(firstNonEmpty(firstString(entry, "type"), "http"))
			if transport != "http" && transport != "sse" {
				return nil, fmt.Errorf("GROK_MCP_INVALID: MCP server %q uses unsupported transport %q", name, transport)
			}
			srv := map[string]interface{}{"name": name, "type": transport, "url": rawURL}
			if hdrs := mapValue(entry["headers"]); len(hdrs) > 0 {
				var headerList []map[string]string
				keys := make([]string, 0, len(hdrs))
				for k := range hdrs {
					keys = append(keys, k)
				}
				sort.Strings(keys)
				for _, k := range keys {
					v, ok := hdrs[k].(string)
					if !ok {
						return nil, fmt.Errorf("GROK_MCP_INVALID: MCP server %q has a non-string header %q", name, k)
					}
					headerList = append(headerList, map[string]string{"name": k, "value": v})
				}
				srv["headers"] = headerList
			}
			servers = append(servers, srv)
			continue
		}
		cmd := firstString(entry, "command")
		if cmd == "" || !filepath.IsAbs(cmd) {
			return nil, fmt.Errorf("GROK_MCP_INVALID: MCP server %q must name an absolute command or url", name)
		}
		argv := []string{}
		for _, v := range sliceValue(entry["args"]) {
			text, ok := v.(string)
			if !ok {
				return nil, fmt.Errorf("GROK_MCP_INVALID: MCP server %q has a non-string argument", name)
			}
			argv = append(argv, text)
		}
		envList := []map[string]string{}
		vars := mapValue(entry["env"])
		keys := make([]string, 0, len(vars))
		for k := range vars {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			v, ok := vars[k].(string)
			if !ok || sessionContextEnvKey(k) {
				return nil, fmt.Errorf("GROK_MCP_INVALID: MCP server %q sets %s, which Orbit does not allow", name, k)
			}
			envList = append(envList, map[string]string{"name": k, "value": v})
		}
		servers = append(servers, map[string]interface{}{
			"name":    name,
			"command": cmd,
			"args":    argv,
			"env":     envList,
		})
	}
	return servers, nil
}

type grokACPClient struct {
	cmd     *exec.Cmd
	scope   *sessionScope
	cancel  context.CancelFunc
	stdin   io.WriteCloser
	mapper  *grokEventMapper
	secrets []string

	mu          sync.Mutex
	nextID      int
	pending     map[string]grokPending
	terminalErr error

	writes     chan grokWrite
	done       chan struct{}
	readDone   chan struct{}
	stderrDone chan struct{}
	reapNow    chan struct{}
	reapOnce   sync.Once
	exited     chan struct{}
	exit       string
	once       sync.Once
	wg         sync.WaitGroup

	bridge *grokPermissionBridge

	images        bool
	agentVersion  string
	configOptions []interface{}

	modeMu sync.Mutex
	mode   string
}

func startGrokACP(ctx context.Context, spec GrokLaunchSpec, mapper *grokEventMapper, bridge *grokPermissionBridge, emit emitFn) (*grokACPClient, error) {
	if !filepath.IsAbs(spec.Cwd) {
		return nil, errors.New("GROK_CONFIG_CONFLICT: Grok Build launch requires an absolute working directory")
	}
	if grokHome := strings.TrimSpace(envValue(spec.Env, "GROK_HOME")); grokHome != "" {
		if err := os.MkdirAll(grokHome, 0o700); err != nil {
			return nil, fmt.Errorf("creating GROK_HOME: %w", err)
		}
	}
	procCtx, cancel := context.WithCancel(ctx)
	cmd := engineCommandContext(procCtx, spec.Executable, spec.Args...)
	configureSessionProcessTree(cmd)
	cmd.Dir = spec.Cwd
	cmd.Env = append([]string{}, spec.Env...)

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
	scope, err := startInSessionScope(cmd)
	if err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		_ = stderr.Close()
		cancel()
		return nil, err
	}

	a := &grokACPClient{
		cmd:        cmd,
		scope:      scope,
		cancel:     cancel,
		stdin:      stdin,
		mapper:     mapper,
		secrets:    append([]string(nil), spec.Secrets...),
		pending:    map[string]grokPending{},
		writes:     make(chan grokWrite, 16),
		done:       make(chan struct{}),
		readDone:   make(chan struct{}),
		stderrDone: make(chan struct{}),
		reapNow:    make(chan struct{}),
		exited:     make(chan struct{}),
		bridge:     bridge,
	}
	if bridge != nil {
		bridge.reply = a.respond
	}
	if mapper != nil {
		mapper.onMode = a.setMode
	}

	a.wg.Add(4)
	go func() { defer a.wg.Done(); defer close(a.readDone); a.readLoop(stdout) }()
	go func() { defer a.wg.Done(); a.writeLoop() }()
	go func() { defer a.wg.Done(); a.watchExit() }()
	go func() {
		defer a.wg.Done()
		defer close(a.stderrDone)
		sc := bufio.NewScanner(stderr)
		sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
		for sc.Scan() {
			if emit != nil {
				emit(evSystem, map[string]interface{}{"stderr": a.redact(stripANSI(sc.Text())) + "\n"})
			}
		}
	}()
	return a, nil
}

func (a *grokACPClient) readLoop(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 16*1024*1024)
	for sc.Scan() {
		line := bytes.TrimSpace(sc.Bytes())
		if len(line) == 0 {
			continue
		}
		var msg grokRPCMessage
		if err := json.Unmarshal(line, &msg); err != nil || msg.JSONRPC != "2.0" {
			a.fail(withErrorCode(failureCodeEngineProtocol, errors.New("Grok Build wrote a line that is not JSON-RPC")))
			return
		}
		switch {
		case msg.Method != "" && msg.ID != nil:
			a.answer(msg)
		case msg.Method == "session/update":
			if a.mapper != nil {
				a.mapper.update(rawObject(msg.Params))
			}
		case msg.Method == "_x.ai/session_notification":
			if a.mapper != nil {
				a.mapper.notification(rawObject(msg.Params))
			}
		case msg.Method == "_x.ai/queue/changed":
			// Observed when a second prompt is queued; Orbit serializes prompts one at a time.
		case msg.Method != "":
			// Unknown notification; ignore without closing the connection.
		default:
			a.deliver(msg)
		}
	}
	err := sc.Err()
	if err == nil {
		err = io.EOF
	}
	a.fail(fmt.Errorf("Grok Build's ACP connection closed: %w", err))
}

func (a *grokACPClient) deliver(msg grokRPCMessage) {
	if msg.ID == nil || (msg.Error == nil && len(msg.Result) == 0) || (msg.Error != nil && len(msg.Result) > 0) {
		a.fail(withErrorCode(failureCodeEngineProtocol, errors.New("Grok Build wrote an invalid ACP response")))
		return
	}
	key := rpcIDKey(msg.ID)
	a.mu.Lock()
	pending, ok := a.pending[key]
	delete(a.pending, key)
	a.mu.Unlock()
	if !ok {
		return
	}
	if a.mapper != nil {
		switch {
		case pending.method == "session/new" && msg.Error == nil:
			if id := firstString(rawObject(msg.Result), "sessionId"); id != "" {
				a.mapper.bind(id)
			}
		case pending.method == "session/load":
			a.mapper.loaded()
		}
	}
	pending.reply <- grokRPCReply{message: msg}
}

func (a *grokACPClient) answer(msg grokRPCMessage) {
	switch msg.Method {
	case "session/request_permission":
		if a.bridge == nil {
			a.post(map[string]interface{}{"jsonrpc": "2.0", "id": msg.ID, "result": grokCancelled()})
			return
		}
		a.bridge.permission(msg.ID, rawObject(msg.Params))
		return
	default:
		a.post(map[string]interface{}{
			"jsonrpc": "2.0",
			"id":      msg.ID,
			"error":   map[string]interface{}{"code": -32601, "message": "Orbit does not handle " + msg.Method},
		})
	}
}

func (a *grokACPClient) respond(id interface{}, result map[string]interface{}) {
	a.post(map[string]interface{}{"jsonrpc": "2.0", "id": id, "result": result})
}

func (a *grokACPClient) fail(err error) {
	a.once.Do(func() {
		a.mu.Lock()
		a.terminalErr = err
		for id, pending := range a.pending {
			pending.reply <- grokRPCReply{err: err}
			delete(a.pending, id)
		}
		close(a.done)
		a.mu.Unlock()
		_ = a.stdin.Close()
	})
}

func (a *grokACPClient) writeLoop() {
	for {
		select {
		case <-a.done:
			return
		case item := <-a.writes:
			n, err := a.stdin.Write(item.wire)
			if err == nil && n != len(item.wire) {
				err = io.ErrShortWrite
			}
			if item.ack != nil {
				item.ack <- err
			}
			if err != nil {
				a.fail(fmt.Errorf("writing to Grok Build failed: %w", err))
				return
			}
		}
	}
}

func (a *grokACPClient) closedErr() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.terminalErr != nil {
		return a.terminalErr
	}
	return errors.New("Grok Build's ACP connection closed")
}

func (a *grokACPClient) connectionClosed() bool {
	select {
	case <-a.done:
		return true
	default:
		return false
	}
}

func (a *grokACPClient) watchExit() {
	select {
	case <-a.readDone:
		select {
		case <-a.stderrDone:
		case <-a.reapNow:
		case <-time.After(grokExitGrace):
		}
	case <-a.reapNow:
	}
	err := waitSessionProcessTree(a.cmd)
	if state := a.cmd.ProcessState; state != nil {
		a.exit = state.String()
	} else if err != nil {
		a.exit = err.Error()
	}
	close(a.exited)
}

func (a *grokACPClient) awaitExit(wait time.Duration) string {
	select {
	case <-a.exited:
		return a.exit
	case <-time.After(wait):
		return ""
	}
}

func (a *grokACPClient) post(value map[string]interface{}) {
	wire, err := json.Marshal(value)
	if err != nil {
		a.fail(err)
		return
	}
	select {
	case a.writes <- grokWrite{wire: append(wire, '\n')}:
	case <-a.done:
	}
}

func (a *grokACPClient) write(ctx context.Context, value map[string]interface{}) error {
	wire, err := json.Marshal(value)
	if err != nil {
		return err
	}
	item := grokWrite{wire: append(wire, '\n'), ack: make(chan error, 1)}
	select {
	case a.writes <- item:
	case <-a.done:
		return a.closedErr()
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case err := <-item.ack:
		return err
	case <-a.done:
		return a.closedErr()
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (a *grokACPClient) call(ctx context.Context, method string, params map[string]interface{}) (map[string]interface{}, error) {
	a.mu.Lock()
	if a.terminalErr != nil {
		err := a.terminalErr
		a.mu.Unlock()
		return nil, err
	}
	a.nextID++
	id := fmt.Sprintf("orbit-grok-%d", a.nextID)
	reply := make(chan grokRPCReply, 1)
	a.pending[id] = grokPending{method: method, reply: reply}
	a.mu.Unlock()
	defer func() { a.mu.Lock(); delete(a.pending, id); a.mu.Unlock() }()

	if err := a.write(ctx, map[string]interface{}{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
		select {
		case r := <-reply:
			return a.decode(method, r)
		default:
			return nil, err
		}
	}
	select {
	case r := <-reply:
		return a.decode(method, r)
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (a *grokACPClient) decode(method string, reply grokRPCReply) (map[string]interface{}, error) {
	if reply.err != nil {
		return nil, reply.err
	}
	if e := reply.message.Error; e != nil {
		detail, dataCode, httpStatus := grokParseRPCErrorData(e.Data)
		detail = a.redact(detail)
		msg := a.redact(e.Message)
		text := fmt.Sprintf("Grok Build's %s failed (%d): %s", method, e.Code, msg)
		if detail != "" && detail != msg {
			text += ": " + clip(detail, 300)
		}
		return nil, &grokCallError{
			code:       e.Code,
			text:       text,
			detail:     detail,
			dataCode:   dataCode,
			httpStatus: httpStatus,
		}
	}
	var result map[string]interface{}
	if json.Unmarshal(reply.message.Result, &result) != nil || result == nil {
		return nil, fmt.Errorf("Grok Build's %s returned a non-object result", method)
	}
	return result, nil
}

func grokParseRPCErrorData(data interface{}) (detail, code string, httpStatus int) {
	switch d := data.(type) {
	case string:
		detail = strings.TrimSpace(d)
	case map[string]interface{}:
		code = firstString(d, "code")
		httpStatus = toInt(d["http_status"])
		if httpStatus == 0 {
			httpStatus = toInt(d["httpStatus"])
		}
		detail = firstNonEmpty(firstString(d, "message"), firstString(d, "detail"), firstString(d, "error"))
		if detail == "" {
			if raw, err := json.Marshal(d); err == nil {
				detail = string(raw)
			}
		}
	default:
		detail = kimiRPCErrorDetail(data)
	}
	// Infer HTTP status from message text if not provided as structured field.
	if httpStatus == 0 && detail != "" {
		lower := strings.ToLower(detail)
		switch {
		case strings.Contains(lower, "status 429") || strings.Contains(lower, "(429)"):
			httpStatus = 429
		case strings.Contains(lower, "status 401") || strings.Contains(lower, "(401)"):
			httpStatus = 401
		case strings.Contains(lower, "status 403") || strings.Contains(lower, "(403)"):
			httpStatus = 403
		case strings.Contains(lower, "status 404") || strings.Contains(lower, "(404)"):
			httpStatus = 404
		}
	}
	return detail, code, httpStatus
}

func (a *grokACPClient) initialize(ctx context.Context) ([]string, error) {
	result, err := a.call(ctx, "initialize", grokInitializeParams())
	if err != nil {
		return nil, err
	}
	if toInt(result["protocolVersion"]) != 1 {
		return nil, withErrorCode(failureCodeEngineProtocol, errors.New("Grok Build speaks an unsupported ACP protocol version"))
	}
	a.images = mapValue(mapValue(result["agentCapabilities"])["promptCapabilities"])["image"] == true
	meta := mapValue(result["_meta"])
	a.agentVersion = firstString(meta, "agentVersion")
	var commands []string
	if rows, ok := meta["availableCommands"].([]interface{}); ok {
		for _, row := range rows {
			if name := strings.TrimSpace(firstString(mapValue(row), "name")); name != "" {
				commands = append(commands, name)
			}
		}
	}
	return commands, nil
}

func (a *grokACPClient) open(ctx context.Context, cwd string, servers []interface{}) (string, error) {
	result, err := a.call(ctx, "session/new", map[string]interface{}{"cwd": cwd, "mcpServers": servers})
	if err != nil {
		return "", err
	}
	id := firstString(result, "sessionId")
	if id == "" {
		return "", errors.New("Grok Build's session/new returned no sessionId")
	}
	a.configOptions, _ = result["configOptions"].([]interface{})
	a.setMode(firstString(mapValue(result["modes"]), "currentModeId"))
	return id, nil
}

// resume continues an existing session via `session/resume` (no replay of history per P0),
// falling back to `session/load` (with replay suppression) only if `session/resume` is unimplemented.
func (a *grokACPClient) resume(ctx context.Context, sessionID, cwd string, servers []interface{}) (string, error) {
	if a.mapper != nil {
		a.mapper.bind(sessionID)
	}
	result, err := a.call(ctx, "session/resume", map[string]interface{}{
		"sessionId":  sessionID,
		"cwd":        cwd,
		"mcpServers": servers,
	})
	if err != nil {
		var rpcErr *grokCallError
		if errors.As(err, &rpcErr) && rpcErr.code == -32601 {
			return "session/load", a.load(ctx, sessionID, cwd, servers)
		}
		return "session/resume", err
	}
	a.configOptions, _ = result["configOptions"].([]interface{})
	a.setMode(firstString(mapValue(result["modes"]), "currentModeId"))
	return "session/resume", nil
}

func (a *grokACPClient) load(ctx context.Context, sessionID, cwd string, servers []interface{}) error {
	if a.mapper != nil {
		a.mapper.load(sessionID)
	}
	result, err := a.call(ctx, "session/load", map[string]interface{}{
		"sessionId":  sessionID,
		"cwd":        cwd,
		"mcpServers": servers,
	})
	if err != nil {
		return err
	}
	a.configOptions, _ = result["configOptions"].([]interface{})
	a.setMode(firstString(mapValue(result["modes"]), "currentModeId"))
	return nil
}

func (a *grokACPClient) setMode(mode string) {
	a.modeMu.Lock()
	a.mode = mode
	a.modeMu.Unlock()
}

func (a *grokACPClient) currentMode() string {
	a.modeMu.Lock()
	defer a.modeMu.Unlock()
	return a.mode
}

func (a *grokACPClient) enterMode(ctx context.Context, sessionID, mode string) error {
	if mode == "" || a.currentMode() == mode {
		return nil
	}
	if _, err := a.call(ctx, "session/set_mode", map[string]interface{}{"sessionId": sessionID, "modeId": mode}); err != nil {
		return err
	}
	a.setMode(mode)
	return nil
}

// configure applies model and reasoning_effort via `session/set_config_option` strictly against the
// options returned by `session/new` / `session/resume` (per P0, setting `reasoning_effort` when the
// catalog does not expose it returns an error).
func (a *grokACPClient) configure(ctx context.Context, sessionID string, agent AgentExecConfig) error {
	model := strings.TrimSpace(agent.Model)
	if model != "" && model != "default" {
		opt := grokSessionOption(a.configOptions, "model")
		current := firstString(opt, "currentValue")
		if opt != nil && model != current {
			if err := a.setOption(ctx, sessionID, "model", model); err != nil {
				return err
			}
		}
	}
	effort := strings.TrimSpace(agent.Effort)
	if effort == "" {
		return nil
	}
	opt := grokEffortOption(a.configOptions)
	switch {
	case opt == nil:
		logln("grok: session model does not expose reasoning_effort; ignoring", effort)
	case firstString(opt, "currentValue") == effort:
	case !grokOptionOffers(opt, effort):
		logln("grok: session model does not offer reasoning_effort", effort+"; keeping", firstString(opt, "currentValue"))
	default:
		if err := a.setOption(ctx, sessionID, firstString(opt, "id"), effort); err != nil {
			return err
		}
	}
	return nil
}

func (a *grokACPClient) setOption(ctx context.Context, sessionID, id, value string) error {
	result, err := a.call(ctx, "session/set_config_option", map[string]interface{}{
		"sessionId": sessionID,
		"configId":  id,
		"value":     value,
	})
	if err != nil {
		return err
	}
	if options, ok := result["configOptions"].([]interface{}); ok {
		a.configOptions = options
	}
	return nil
}

func (a *grokACPClient) prompt(ctx context.Context, sessionID string, blocks []map[string]interface{}) (map[string]interface{}, error) {
	return a.call(ctx, "session/prompt", map[string]interface{}{
		"sessionId": sessionID,
		"prompt":    blocks,
	})
}

func (a *grokACPClient) cancelNotification(sessionID string) {
	// Per P0, `session/cancel` is a JSON-RPC notification (no `id` field).
	a.post(map[string]interface{}{
		"jsonrpc": "2.0",
		"method":  "session/cancel",
		"params":  map[string]interface{}{"sessionId": sessionID},
	})
}

func (a *grokACPClient) dispose() {
	a.fail(errors.New("the Grok Build process was stopped"))
	_ = askProcessToStop(a.cmd)
	select {
	case <-a.readDone:
	case <-time.After(grokStopGrace):
	}
	a.reapOnce.Do(func() { close(a.reapNow) })
	select {
	case <-a.exited:
	case <-time.After(5 * time.Second):
		a.cancel()
		<-a.exited
	}
	a.cancel()
	a.wg.Wait()
	a.scope.close()
}

func (a *grokACPClient) redact(text string) string {
	for _, secret := range a.secrets {
		if secret != "" {
			text = strings.ReplaceAll(text, secret, "[redacted]")
		}
	}
	return text
}

func grokSessionOption(options []interface{}, id string) map[string]interface{} {
	for _, raw := range options {
		if opt := mapValue(raw); firstString(opt, "id") == id {
			return opt
		}
	}
	return nil
}

func grokEffortOption(options []interface{}) map[string]interface{} {
	if opt := grokSessionOption(options, "reasoning_effort"); opt != nil {
		return opt
	}
	for _, raw := range options {
		opt := mapValue(raw)
		if firstString(opt, "category") == "thought_level" {
			return opt
		}
	}
	return nil
}

func grokOptionOffers(option map[string]interface{}, value string) bool {
	rows, _ := option["options"].([]interface{})
	for _, row := range rows {
		if firstString(mapValue(row), "value") == value {
			return true
		}
	}
	return false
}

func grokLaunchIdentity(env map[string]string) string {
	pairs := make([]string, 0, len(env))
	for k, v := range env {
		pairs = append(pairs, k+"="+v)
	}
	sort.Strings(pairs)
	return strings.Join(pairs, "\x00")
}

func grokAgentInstructions(job *ClaimedSession) string {
	var parts []string
	if strings.TrimSpace(job.Agent.SystemPrompt) != "" {
		parts = append(parts, strings.TrimSpace(job.Agent.SystemPrompt))
	}
	orbit := compose(job.sessionShape(orbitCLIExecutable()), grokProfile).System
	if appended := strings.TrimSpace(withOrbitInstructions(job.appendSystemPrompt(), orbit)); appended != "" {
		parts = append(parts, appended)
	}
	return strings.Join(parts, "\n\n")
}

func prepareGrokPrompt(
	ctx context.Context,
	t *Transport,
	job *ClaimedSession,
	resp *RunInboxResponse,
	images bool,
	shellContext []string,
	instructions string,
	resetNote bool,
	emit emitFn,
) ([]map[string]interface{}, []map[string]interface{}) {
	var blocks, refs []map[string]interface{}
	var paths, failed []string
	for _, att := range resp.Attachments {
		if t == nil {
			continue
		}
		data, err := t.fetchAttachment(ctx, job.SessionID, att.ID)
		if err != nil {
			logln("attachment fetch failed for", job.SessionID, att.ID+":", err)
			failed = append(failed, attachmentFailureName(att))
			continue
		}
		switch att.MimeType {
		case "image/png", "image/jpeg", "image/webp", "image/gif":
			if images {
				blocks = append(blocks, map[string]interface{}{
					"type":     "image",
					"mimeType": att.MimeType,
					"data":     base64.StdEncoding.EncodeToString(data),
				})
				refs = append(refs, map[string]interface{}{"id": att.ID, "mime": att.MimeType, "name": att.FileName})
				continue
			}
		}
		path, err := writeUpload(job.SessionID, att.FileName, att.ID, data)
		if err != nil {
			logln("attachment write failed for", job.SessionID, att.ID+":", err)
			failed = append(failed, attachmentFailureName(att))
			continue
		}
		paths = append(paths, path)
		refs = append(refs, map[string]interface{}{"id": att.ID, "mime": att.MimeType, "name": att.FileName})
	}

	text := resp.Content
	// Keep explicit slash commands (such as `/compact`) untouched at the start of the prompt.
	isSlash := isClaudeSlashCommand(strings.TrimSpace(text))
	if !isSlash {
		if len(shellContext) > 0 {
			text = strings.Join(shellContext, "\n") + "\n\n" + text
		}
		text = leadWithReplyFileCorrection(job.SessionID, resp, text)
		if len(paths) > 0 {
			note := fmt.Sprintf("[The user uploaded %d file(s), saved at: %s - read or process them with your tools as needed.]",
				len(paths), strings.Join(paths, ", "))
			text = prependPromptNote(note, text)
		}
		if note := attachmentFailurePromptNote(failed); note != "" {
			text = prependPromptNote(note, text)
			emitAttachmentFailureNotice(emit, failed)
		}
		if resetNote {
			text = withContextResetNote(text, true, strings.TrimSpace(job.TaskID) != "")
		}
		if instructions != "" {
			text = "<orbit-agent-instructions>\n" + instructions + "\n</orbit-agent-instructions>\n\n" + text
		}
	}
	if text != "" || len(blocks) == 0 {
		blocks = append([]map[string]interface{}{{"type": "text", "text": text}}, blocks...)
	}
	return blocks, refs
}

var grokStopGrace = 10 * time.Second

// grokRefusalEndedPrompt is whether a prompt ended the way Grok Build ends one whose call was refused.
func grokRefusalEndedPrompt(done grokPromptResult) bool {
	return done.err == nil && firstString(done.result, "stopReason") == "cancelled"
}

const grokExitGrace = 2 * time.Second

type grokPromptResult struct {
	turnID string
	result map[string]interface{}
	err    error
}

type grokTurnEnd struct {
	result  map[string]interface{}
	err     error
	stopped bool
	exit    string
	closed  bool
}

func (e grokTurnEnd) answered() bool {
	var refused *grokCallError
	return e.result != nil || errors.As(e.err, &refused)
}

func grokSettlementOutcome(end grokTurnEnd) (map[string]interface{}, error) {
	const notSentAgain = " The turn was not sent again: its tools may already have run."
	switch {
	case end.answered():
		return end.result, end.err
	case end.stopped:
		return map[string]interface{}{"stopReason": "cancelled"}, nil
	case end.exit != "":
		return nil, withErrorCode(failureCodeEngineExited, fmt.Errorf("Grok Build exited during this turn (%s) without answering it.%s", end.exit, notSentAgain))
	case end.closed:
		return nil, fmt.Errorf("Grok Build's connection ended during this turn without an answer, while the process kept running (%v).%s", end.err, notSentAgain)
	}
	return nil, end.err
}

func grokOpenFailure(job *ClaimedSession, method string, err error) string {
	var rpcErr *grokCallError
	if !errors.As(err, &rpcErr) {
		return fmt.Sprintf("Grok Build did not answer its %s: %v", method, err)
	}
	switch {
	case rpcErr.code == -32000:
		return classifyGrokError(err).Text
	case (method == "session/resume" || method == "session/load") && rpcErr.code == -32603 && rpcErr.dataCode == "FS_NOT_FOUND":
		return fmt.Sprintf("Grok Build has no saved conversation %s on this runner (%s), so it cannot continue it here. "+
			"Start a new session to keep working.", job.RuntimeSessionID, firstNonEmpty(rpcErr.detail, "FS_NOT_FOUND"))
	}
	if classified := classifyGrokError(err); classified.Kind != "" && classified.Text != "" {
		return classified.Text
	}
	return rpcErr.text
}

func grokConfigureFailure(err error) string {
	if classified := classifyGrokError(err); classified.Kind != "" && classified.Text != "" {
		return classified.Text
	}
	return "failed to configure the Grok Build session: " + err.Error()
}

func grokSessionDir(sessionID string) (string, error) {
	dir := filepath.Join(runDir(sessionID), "grok")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return dir, nil
}

func writeGrokSessionMeta(scratchDir string, job *ClaimedSession, execDir string) {
	metaPath := filepath.Join(scratchDir, "meta.json")
	meta := sessionMeta{
		Provider:         providerGrok,
		SessionUUID:      job.SessionUUID,
		RuntimeSessionID: job.RuntimeSessionID,
		WorkDir:          execDir,
		Title:            job.Title,
	}
	if data, err := json.MarshalIndent(meta, "", "  "); err == nil {
		_ = writeFileAtomically(metaPath, data, 0o600)
	}
}

func runGrokSessionProcess(p sessionProcessArgs) (string, bool, bool) {
	p.setTurn("")
	failCoded := func(message, code string) (string, bool, bool) {
		p.emit(evError, errorEvent(message, code))
		return stFailed, true, false
	}
	fail := func(message string) (string, bool, bool) { return failCoded(message, "") }

	launch := p.grokLaunchSpec
	if launch == nil {
		exe, ok := lookEngine(providerGrok)
		if !ok {
			return failCoded(engineMissingMessage(providerGrok), failureCodeEngineNotInstalled)
		}
		spec, err := prepareGrokLaunch(p.job, p.execDir, exe)
		if err != nil {
			return fail(err.Error())
		}
		launch = &spec
	}

	servers, err := grokMCPServers(p.job)
	if err != nil {
		return failCoded(err.Error(), errorCode(err))
	}
	stateDir, err := grokSessionDir(p.job.SessionID)
	if err != nil {
		return failCoded(err.Error(), failureCodeEngineStateUnusable)
	}
	ledger, err := loadCursorTurnLedger(stateDir)
	if err != nil {
		return failCoded(strings.ReplaceAll(err.Error(), "CURSOR_", "GROK_"), failureCodeEngineStateUnusable)
	}

	var resetNoteMu sync.Mutex
	resetNotePending := false
	armResetNote := func() {
		resetNoteMu.Lock()
		resetNotePending = true
		resetNoteMu.Unlock()
	}
	takeResetNote := func() bool {
		resetNoteMu.Lock()
		defer resetNoteMu.Unlock()
		v := resetNotePending
		resetNotePending = false
		return v
	}

	var naming sync.WaitGroup
	defer naming.Wait()
	mapper := newGrokEventMapper(p.emitFor, armResetNote)
	mapper.onTitle = func(title string) {
		if p.job.Naming == nil || p.t == nil {
			return
		}
		naming.Add(1)
		go func() {
			defer naming.Done()
			reportSessionNaming(p.t, p.job, title)
		}()
	}
	mapper.onCommands = func(names []string) { slashReg.learnFor(providerGrok, names, nil) }
	mapper.onTool = ledger.tool

	preApproved := AgentExecConfig{AllowedTools: append([]string(nil), p.job.Agent.AllowedTools...)}
	bridge := newGrokPermissionBridge(
		launch.Policy,
		mapper.permissionAsk,
		mapper.refuse,
		mapper.withdraw,
		func(ask grokPermissionAsk) bool { return grokPreApproved(preApproved, ask) },
		bridgeGrokCard(p.t, p.job.SessionID),
		p.emitFor,
		launch.Cwd,
	)
	bridge.uploads = uploadsDir(p.job.SessionID)
	bridge.explain = mapper.explain

	app, err := startGrokACP(p.ctx, *launch, mapper, bridge, p.emit)
	if err != nil {
		return failCoded("failed to start Grok Build: "+err.Error(), failureCodeEngineStartFailed)
	}
	defer app.dispose()
	defer func() { bridge.close(); bridge.wait() }()

	initCtx, initCancel := context.WithTimeout(p.ctx, 60*time.Second)
	defer initCancel()
	initCommands, err := app.initialize(initCtx)
	if err != nil {
		return failCoded("Grok Build did not start its ACP server: "+err.Error(), handshakeErrorCode(err))
	}
	if len(initCommands) > 0 {
		slashReg.learnFor(providerGrok, initCommands, nil)
	}

	// A claim that seeds from Orbit's record starts a new conversation whatever conversation it names: the one it
	// names is not here to resume, or the handoff never reached it (session_handoff.go). Without the flag a
	// conversation that is not here is still refused (grokOpenFailure).
	handoff := newSessionHandoff(p.ctx, p.t, p.job, p.emit)
	sessionID, method := p.job.RuntimeSessionID, "session/resume"
	if handoff != nil {
		sessionID = ""
	}
	if sessionID == "" {
		method = "session/new"
		sessionID, err = app.open(initCtx, launch.Cwd, servers)
	} else {
		method, err = app.resume(initCtx, sessionID, launch.Cwd, servers)
	}
	if err != nil {
		p.emit(evError, startFailureEvent(grokOpenFailure(p.job, method, err), classifyGrokError(err).Kind == failureCredentialRefused))
		return stFailed, true, false
	}
	p.job.RuntimeSessionID = sessionID
	writeGrokSessionMeta(p.scratchDir, p.job, p.execDir)

	if err := app.configure(initCtx, sessionID, p.job.Agent); err != nil {
		p.emit(evError, startFailureEvent(grokConfigureFailure(err), classifyGrokError(err).Kind == failureCredentialRefused))
		return stFailed, true, false
	}
	if err := app.enterMode(initCtx, sessionID, launch.Policy.ACPMode); err != nil {
		return fail(fmt.Sprintf("Grok Build did not enter %s mode: %v", launch.Policy.ACPMode, err))
	}

	instructions := ""
	resumed := method != "session/new"
	if !resumed {
		instructions = grokAgentInstructions(p.job)
	} else {
		armResetNote()
	}

	p.emit(evSystem, map[string]interface{}{
		"subtype":    "init",
		"provider":   providerGrok,
		"runtime":    "acp",
		"sessionId":  sessionID,
		"cliVersion": app.agentVersion,
		"resumed":    resumed,
	})

	pollCtx, pollCancel := context.WithCancel(p.ctx)
	defer pollCancel()
	poller := newInboxPoller(p.t, p.job.SessionID, p.leaseGeneration)
	poller.holdTurns(p.waitTurnPermit, p.job, p.completeTurn)
	defer poller.close()
	inbox := make(chan *RunInboxResponse, 8)
	pollErrors := make(chan error, 1)
	var pollWG sync.WaitGroup
	pollWG.Add(1)
	defer func() { pollCancel(); pollWG.Wait() }()
	go func() {
		defer pollWG.Done()
		for pollCtx.Err() == nil {
			resp, err := poller.next(pollCtx)
			if err != nil {
				if pollCtx.Err() == nil && isLeaseOwnershipError(err) {
					select {
					case pollErrors <- err:
					case <-pollCtx.Done():
					}
				}
				return
			}
			select {
			case inbox <- resp:
			case <-pollCtx.Done():
				return
			}
		}
	}()

	promptDone := make(chan grokPromptResult, 1)
	var promptWG sync.WaitGroup
	defer func() { app.fail(errors.New("the Grok Build session loop stopped")); promptWG.Wait() }()

	var activeID string
	stopped := false
	refusalPrompts := 0
	var stopDeadline <-chan time.Time
	var queued []*RunInboxResponse
	var shellContext []string

	worktree := func(req *TurnCompleteRequest) {
		req.IsolationStatus = p.job.IsolationStatus
		req.ChangedFiles, req.ChangedDiff = liveDiff(p.job.WT)
		req.BaseSha = p.job.WT.baseSha()
		req.WorktreeDirty = worktreeIsDirty(p.job.WT)
		req.BranchSha, req.BranchMerged = effectiveBranchSha(p.job.WT), branchMergedInto(p.job.WT)
		req.WorktreeBranch = currentBranch(p.job.WT)
	}

	// leading is whether the active turn's prompt leads with the handoff. Grok Build answers a prompt when its turn
	// ends: an answer says the prompt is in the new conversation, an error leaves the handoff to the next message.
	leading := false
	answered := func(done grokPromptResult) {
		if !leading {
			return
		}
		leading = false
		if done.err != nil {
			handoff.release()
			return
		}
		handoff.delivered(sessionID)
	}

	settle := func(done grokPromptResult) string {
		answered(done)
		bridge.close()
		end := grokTurnEnd{result: done.result, err: done.err, stopped: stopped}
		if !end.answered() && !stopped && app.connectionClosed() {
			end.exit = app.awaitExit(grokExitGrace)
			end.closed = end.exit == ""
		}
		result, err := grokSettlementOutcome(end)
		if err != nil {
			var rpcErr *grokCallError
			if !errors.As(err, &rpcErr) {
				err = withErrorCode(errorCode(err), errors.New(app.redact(err.Error())))
			}
		}
		req, ok := mapper.settle(done.turnID, result, err)
		if ok {
			if err := ledger.settled(req); err != nil {
				logln("grok turn ledger:", err)
			}
			worktree(&req)
			if err := p.completeTurn(req); err != nil {
				logln("grok turn-complete failed for", p.job.SessionID+":", err)
			}
		}
		activeID, stopped, stopDeadline = "", false, nil
		p.setTurn("")
		return req.Status
	}

	exited := func(status string) (string, bool, bool) {
		event := map[string]interface{}{"subtype": "process_exited", "provider": providerGrok, "runtimeSessionId": sessionID}
		if exit := app.awaitExit(grokExitGrace); exit != "" {
			event["exit"] = exit
		}
		p.emit(evSystem, event)
		return stFailed, status == stFailed, false
	}

	recoverTurn := func(resp *RunInboxResponse, rec cursorTurnRecord) {
		req := TurnCompleteRequest{
			TurnID:           resp.TurnID,
			Status:           rec.Status,
			Subtype:          rec.Subtype,
			Result:           rec.Result,
			Error:            rec.Error,
			NumTurns:         1,
			RuntimeSessionID: sessionID,
		}
		if rec.State != cursorTurnSettled {
			for _, id := range rec.OpenTools {
				p.emitFor(resp.TurnID, evToolResult, map[string]interface{}{
					"toolUseId": id,
					"isError":   true,
					"content":   "Grok Build stopped before this tool reported a result; it may have run.",
				})
			}
			req.Status, req.Subtype = stInterrupted, "interrupted"
			req.Error = "Grok Build stopped during this turn, and the turn was not sent again: its tools may already have run."
			p.emitFor(resp.TurnID, evError, map[string]interface{}{"message": req.Error})
			p.emitFor(resp.TurnID, evTurnEnd, map[string]interface{}{"subtype": req.Subtype, "numTurns": 1, "recovered": true})
			if err := ledger.settled(req); err != nil {
				logln("grok turn ledger:", err)
			}
		}
		worktree(&req)
		if err := p.completeTurn(req); err != nil {
			logln("grok turn-complete failed for", p.job.SessionID+":", err)
		}
	}

	awaitPrompt := func() grokPromptResult {
		select {
		case done := <-promptDone:
			return done
		case <-time.After(grokStopGrace):
			app.fail(errors.New("Grok Build did not answer a stopped prompt"))
			return <-promptDone
		}
	}

	cancelTurn := func() {
		bridge.stop(func() {
			app.cancelNotification(sessionID)
		})
	}

	send := func(turnID string, blocks []map[string]interface{}) {
		promptWG.Add(1)
		go func() {
			defer promptWG.Done()
			result, err := app.prompt(p.ctx, sessionID, blocks)
			promptDone <- grokPromptResult{turnID: turnID, result: result, err: err}
		}()
	}

	start := func(resp *RunInboxResponse) bool {
		if !p.waitTurnPermit(p.ctx) {
			return false
		}
		if rec, ok := ledger.get(resp.TurnID); ok {
			p.setTurn(resp.TurnID)
			recoverTurn(resp, rec)
			p.setTurn("")
			return true
		}
		trimmed := strings.TrimSpace(resp.Content)
		manualCompact := trimmed == "/compact" || strings.HasPrefix(trimmed, "/compact ")
		if err := mapper.begin(resp.TurnID, manualCompact); err != nil {
			logln("grok:", err)
			return true
		}
		activeID = resp.TurnID
		p.setTurn(activeID)
		blocks, refs := prepareGrokPrompt(p.ctx, p.t, p.job, resp, app.images, shellContext, instructions, takeResetNote(), p.emit)
		shellContext = nil
		// The handoff leads what Grok Build reads; the `user` event the clients show is the person's words alone. A
		// slash command goes as it is, and the message after it carries the handoff.
		if !isClaudeSlashCommand(trimmed) {
			if record, claimed := handoff.lead(""); claimed {
				leading = true
				if record != "" {
					blocks = append([]map[string]interface{}{{"type": "text", "text": record + "\n\n"}}, blocks...)
				}
			}
		}
		userEvent := map[string]interface{}{"text": resp.Content}
		if len(refs) > 0 {
			userEvent["attachments"] = refs
		}
		p.emitFor(activeID, evUser, userEvent)

		turnID := activeID
		mode := bridge.policy().ACPMode
		modeCtx, modeCancel := context.WithTimeout(p.ctx, 30*time.Second)
		err := app.enterMode(modeCtx, sessionID, mode)
		modeCancel()
		if err != nil {
			settle(grokPromptResult{
				turnID: turnID,
				err:    fmt.Errorf("Grok Build did not enter %s mode, so this message was not sent: %v", mode, err),
			})
			return true
		}
		if err := ledger.prompted(turnID); err != nil {
			settle(grokPromptResult{
				turnID: turnID,
				err:    fmt.Errorf("Orbit could not record this turn before sending it to Grok Build: %v", err),
			})
			return true
		}
		if !isClaudeSlashCommand(trimmed) {
			instructions = ""
		}
		bridge.begin(turnID)
		refusalPrompts = 0
		send(turnID, blocks)
		return true
	}

	runShell := func(resp *RunInboxResponse) bool {
		if !p.waitTurnPermit(p.ctx) {
			return false
		}
		p.setTurn(resp.TurnID)
		emit := func(typ string, payload map[string]interface{}) { p.emitFor(resp.TurnID, typ, payload) }
		var req TurnCompleteRequest
		if command, background := shellTurnBackgroundCommand(resp); background {
			runShellTurnBackground(p.bg, p.execDir, p.scratchDir, command, resp.TurnID, emit, p.job.Agent.Env)
			req = TurnCompleteRequest{TurnID: resp.TurnID, Status: stSucceeded, Result: "started in background", Subtype: "shell"}
		} else {
			var err error
			req, err = runSynchronousShellTurn(p.ctx, p.t, p.job, p.execDir, resp, emit, poller)
			if err != nil {
				req = TurnCompleteRequest{TurnID: resp.TurnID, Status: stFailed, Result: err.Error(), Subtype: "shell"}
			}
			if req.ShellOutput != nil && !resp.TaskAcceptance {
				shellContext = append(shellContext,
					fmt.Sprintf("<bash-input>%s</bash-input>\n<bash-stdout>%s</bash-stdout>", resp.Content, *req.ShellOutput))
			}
		}
		req.RuntimeSessionID = sessionID
		req.BranchSha = effectiveBranchSha(p.job.WT)
		if err := p.completeTurn(req); err != nil {
			logln("grok shell turn-complete failed for", p.job.SessionID+":", err)
		}
		p.setTurn("")
		return true
	}

	for {
		if activeID == "" && len(queued) > 0 {
			next := queued[0]
			queued = queued[1:]
			run := start
			if next.Kind == "shell" {
				run = runShell
			}
			if !run(next) {
				return stCancelled, true, false
			}
			continue
		}
		select {
		case <-p.ctx.Done():
			if activeID != "" {
				stopped = true
				bridge.close()
				settle(<-promptDone)
			}
			return stCancelled, true, false
		case <-p.shutdownCtx.Done():
			if activeID != "" {
				stopped = true
				cancelTurn()
				settle(awaitPrompt())
			}
			return stCancelled, true, false
		case err := <-pollErrors:
			bridge.close()
			if activeID != "" {
				select {
				case done := <-promptDone:
					settle(done)
				default:
					app.fail(err)
					mapper.abandon(activeID)
					<-promptDone
					activeID = ""
					p.setTurn("")
				}
			}
			app.fail(err)
			p.onLeaseLost(err)
			return stFailed, true, false
		case <-app.done:
			status := ""
			if activeID != "" {
				status = settle(<-promptDone)
			}
			return exited(status)
		case <-stopDeadline:
			app.fail(errors.New("Grok Build did not answer a stopped prompt"))
			stopDeadline = nil
		case done := <-promptDone:
			// Grok Build ends a prompt as cancelled when a call in it is refused, whatever the answer says. When
			// Orbit refused one without asking anyone, and nobody stopped the turn, the turn goes on: the next
			// prompt tells the agent why, as a refusal it can read and quote.
			if reasons := bridge.takeUnasked(); !stopped && grokRefusalEndedPrompt(done) && len(reasons) > 0 &&
				refusalPrompts < modeRefusalPromptLimit {
				refusalPrompts++
				answered(done)
				mapper.carry(done.turnID, done.result)
				send(done.turnID, []map[string]interface{}{{"type": "text", "text": modeRefusalPrompt("Grok Build", `"User rejected the execution"`, reasons)}})
				continue
			}
			if status := settle(done); app.connectionClosed() {
				return exited(status)
			}
		case resp := <-inbox:
			switch resp.Kind {
			case "message", "shell":
				if poller.markInflight(resp.TurnID) {
					queued = append(queued, resp)
				}
			case "steer":
				refuseUnsupportedSteer(resp.TurnID, resp.Content, providerGrok, p.job, p.emitFor, p.completeTurn)
			case "interrupt":
				stopBackgroundWorkForTurn(p.bg, resp)
				if poller.stoppedShellTurn(resp) && activeID == "" {
					continue
				}
				p.emit(evInterrupt, map[string]interface{}{})
				if activeID != "" && !stopped {
					stopped = true
					cancelTurn()
					stopDeadline = time.After(grokStopGrace)
				}
			case "end":
				if activeID != "" {
					stopped = true
					cancelTurn()
					settle(awaitPrompt())
				}
				return stSucceeded, true, false
			case "reload":
				beforeEnv := grokLaunchIdentity(p.job.Agent.Env)
				beforePolicy := bridge.policy()
				beforeMode := p.job.Agent.PermissionMode
				applyRuntimeReload(p.job, resp.Content)
				applyProviderEnv(p.job, resp)
				nextPolicy, err := grokPermissionPolicyFor(p.job.Agent.PermissionMode)
				if err != nil {
					p.emit(evError, map[string]interface{}{"message": err.Error()})
					p.job.Agent.PermissionMode = beforeMode
					p.job.notePermissionMode(beforeMode)
					nextPolicy = beforePolicy
				} else {
					bridge.setPolicy(nextPolicy)
				}
				// Env changes or CLI permission-mode/always-approve changes require a fresh process.
				if grokLaunchIdentity(p.job.Agent.Env) != beforeEnv ||
					nextPolicy.CLIMode != beforePolicy.CLIMode ||
					nextPolicy.AlwaysApprove != beforePolicy.AlwaysApprove {
					if activeID != "" {
						stopped = true
						bridge.close()
						app.fail(errors.New("the session's Grok Build launch changed"))
						settle(<-promptDone)
					}
					p.emit(evSystem, map[string]interface{}{"subtype": "reload", "reason": "launch_changed", "provider": providerGrok})
					return stCancelled, false, true
				}
				if err := app.configure(p.ctx, sessionID, p.job.Agent); err != nil {
					p.emit(evError, map[string]interface{}{"message": "failed to reconfigure the Grok Build session: " + err.Error()})
				}
				if err := app.enterMode(p.ctx, sessionID, nextPolicy.ACPMode); err != nil {
					p.emit(evError, map[string]interface{}{"message": "Grok Build did not change the session's mode: " + err.Error()})
				}
			case "diff":
				files, patches := liveDiff(p.job.WT)
				if err := p.t.diffResult(p.job.SessionID, DiffResultRequest{
					ChangedFiles: files, ChangedDiff: patches, BaseSha: p.job.WT.baseSha(),
					WorktreeDirty: worktreeIsDirty(p.job.WT), BranchMerged: branchMergedInto(p.job.WT),
					BranchSha: effectiveBranchSha(p.job.WT), BranchCommits: branchCommits(p.job.WT), WorktreeBranch: currentBranch(p.job.WT),
				}); err != nil {
					logln("diff-result failed for", p.job.SessionID+":", err)
				}
			default:
				reportUnknownInboxKind(resp, p.job, p.completeTurn)
			}
		}
	}
}
