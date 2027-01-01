package main

// Kimi Code local server runtime integration (`kimi server --json --port 0`).
//
// Driving Kimi's versioned HTTP + WebSocket protocol (Kimi Agent Protocol v1)
// instead of `kimi acp` unlocks true mid-turn steering (`POST /api/v1/sessions/{id}/steer`):
// Kimi aborts an active LLM stream or waits for the current tool call to reach a safe
// injection point, closes the sub-turn with `continuation: "turn"`, and immediately
// launches the continuation turn with the steered user input. Sessions stored in the
// account's `KIMI_CODE_HOME` are shared with `kimi acp`, so existing conversations
// resume without migration.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	kimiServerStartTimeout   = 30 * time.Second
	kimiServerRequestTimeout = 30 * time.Second
	kimiServerSteerTimeout   = 10 * time.Minute
	kimiServerWSReadLimit    = 16 * 1024 * 1024
)

// kimiServerPromptTimeout is how long POST .../prompts may take to answer (a var so tests can shorten it).
var kimiServerPromptTimeout = kimiServerRequestTimeout

// kimiServerPromptBudget is how long in all an Orbit turn's prompt is sent again, under the same id and body, while
// Kimi neither answers POST .../prompts nor shows the turn running (a var so tests can shorten it). Kimi answers that
// POST only once the turn has launched, so a slow host delays the answer; the same id and body again is answered as
// the first was and runs nothing twice.
var kimiServerPromptBudget = 5 * time.Minute

// kimiServerInterruptGrace is how long a stopped turn waits for Kimi's turn.ended before it is
// closed anyway (a var so tests can shorten it).
var kimiServerInterruptGrace = 15 * time.Second

var (
	errKimiSteerTargetExpired   = errors.New("steer target turn is no longer active")
	errKimiSteerWaitingApproval = errors.New("turn is waiting on a pending approval or question")
	errKimiSteerDuplicate       = errors.New("steer already delivered for this turn")
	errKimiSteerEngineGone      = errors.New("kimi server process is no longer running")
	errKimiSteerDropped         = errors.New("active turn ended before steer could be delivered")
)

type kimiServerReadyInfo struct {
	Origin  string `json:"origin"`
	WSURL   string `json:"ws_url"`
	Token   string `json:"token"`
	Version string `json:"kimi_agent_protocol_version"`
}

type kimiServerEnvelope struct {
	Code      int             `json:"code"`
	Msg       string          `json:"msg"`
	Data      json.RawMessage `json:"data"`
	RequestID string          `json:"request_id"`
	Details   interface{}     `json:"details,omitempty"`
}

type kimiServerAPIError struct {
	Status  int
	Code    int
	Message string
	Details interface{}
}

func (e *kimiServerAPIError) Error() string {
	msg := strings.TrimSpace(e.Message)
	if msg == "" {
		msg = fmt.Sprintf("kimi server error (http=%d code=%d)", e.Status, e.Code)
	}
	if detail := kimiRPCErrorDetail(e.Details); detail != "" && detail != msg {
		return msg + " (" + clip(detail, kimiRPCErrorDataMax) + ")"
	}
	return msg
}

// kimiServerClient manages one per-session `kimi server --json --port 0` child process,
// its authenticated HTTP client, and its ordered WebSocket event stream.
type kimiServerClient struct {
	cmd    *exec.Cmd
	cancel context.CancelFunc
	origin string
	wsURL  string
	token  string
	http   *http.Client

	wsMu sync.Mutex
	ws   *websocket.Conn

	events   chan map[string]interface{}
	subResp  chan map[string]interface{}
	done     chan struct{}
	doneOnce sync.Once
	wg       sync.WaitGroup

	// readErr is why the WebSocket read loop ended; it is set before done closes.
	readErr error

	// The process is reaped by watchExit alone: exit says how it ended once exited closes.
	// stdoutDone and stderrDone close when each pipe reads to its end; reapNow is close
	// telling watchExit to stop waiting for them.
	stdoutDone chan struct{}
	stderrDone chan struct{}
	reapNow    chan struct{}
	reapOnce   sync.Once
	exited     chan struct{}
	exit       string

	stderrMu    sync.Mutex
	stderrFirst []string // the first lines: what a failed start is explained by
	stderrLast  []string // the last lines: what a process that died mid-turn last said
}

// kimiServerStderrLines is how many stderr lines are kept from each end of the stream.
const kimiServerStderrLines = 20

// kimiServerStderrTailMax caps, in bytes, the stderr lines a lost server's turn error carries.
const kimiServerStderrTailMax = 2000

// kimiServerExitGrace is how long the turn loop waits, once the WebSocket has ended, for the process
// to be found exited before calling it a connection that ended while the process kept running.
const kimiServerExitGrace = 2 * time.Second

func startKimiServer(ctx context.Context, job *ClaimedSession, execDir, kimiHome string, emit emitFn) (*kimiServerClient, error) {
	procCtx, cancel := context.WithCancel(ctx)
	cmd := engineCommandContext(procCtx, providerKimi, "server", "--json", "--port", "0")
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
		envMCPCallTimeout+"="+strconv.Itoa(int(kimiOrbitMCPToolTimeout/time.Second)),
	)
	if isLandingReadOnlySession(job) {
		cmd.Env = append(withoutOrbitGitCredential(cmd.Env), envSessionRole+"="+job.OpenedBy)
		cmd.Env = append(cmd.Env, readOnlySessionGitEnv()...)
	}
	cmd.Env = append(cmd.Env, bgJobEnvPairs(job.SessionID)...)
	cmd.Env = envWithValue(cmd.Env, "KIMI_CODE_HOME", kimiHome)
	cmd.Env = browserOpenerEnv(cmd.Env, job.BrowserEnabled)

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = stdout.Close()
		cancel()
		return nil, err
	}
	if err := startSessionEngine(cmd, job.SessionID); err != nil {
		_ = stdout.Close()
		_ = stderr.Close()
		cancel()
		return nil, err
	}

	c := &kimiServerClient{
		cmd:        cmd,
		cancel:     cancel,
		http:       &http.Client{},
		events:     make(chan map[string]interface{}, 512),
		subResp:    make(chan map[string]interface{}, 8),
		done:       make(chan struct{}),
		stdoutDone: make(chan struct{}),
		stderrDone: make(chan struct{}),
		reapNow:    make(chan struct{}),
		exited:     make(chan struct{}),
	}
	go c.watchExit()

	// Capture stderr for diagnostics and transcript visibility.
	c.wg.Add(1)
	go func() {
		defer c.wg.Done()
		defer close(c.stderrDone)
		sc := bufio.NewScanner(stderr)
		sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for sc.Scan() {
			line := stripANSI(sc.Text())
			c.noteStderr(line)
			emit(evSystem, map[string]interface{}{"stderr": line + "\n"})
		}
	}()

	readyCh := make(chan kimiServerReadyInfo, 1)
	readyErrCh := make(chan error, 1)
	c.wg.Add(1)
	go func() {
		defer c.wg.Done()
		defer close(c.stdoutDone)
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		sent := false
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" || sent {
				continue
			}
			var info kimiServerReadyInfo
			if json.Unmarshal([]byte(line), &info) == nil && info.Origin != "" {
				sent = true
				readyCh <- info
			}
		}
		if !sent {
			if err := sc.Err(); err != nil {
				readyErrCh <- err
			} else {
				readyErrCh <- errors.New("kimi server exited before emitting ready JSON")
			}
		}
	}()

	startTimer := time.NewTimer(kimiServerStartTimeout)
	defer startTimer.Stop()
	select {
	case info := <-readyCh:
		c.origin = strings.TrimRight(info.Origin, "/")
		c.wsURL = info.WSURL
		if c.wsURL == "" {
			c.wsURL = strings.Replace(c.origin, "http://", "ws://", 1) + "/api/v1/ws"
		}
		c.token = info.Token
	case err := <-readyErrCh:
		c.close()
		if tail := c.stderrHead(); tail != "" {
			return nil, fmt.Errorf("%w: %s", err, clip(tail, kimiRPCErrorDataMax))
		}
		return nil, err
	case <-startTimer.C:
		c.close()
		return nil, errors.New("timed out waiting for kimi server ready JSON")
	case <-ctx.Done():
		c.close()
		return nil, ctx.Err()
	}

	// Dial WebSocket immediately so ordered event delivery starts before any session prompt.
	dialCtx, dialCancel := context.WithTimeout(procCtx, 10*time.Second)
	headers := http.Header{}
	if c.token != "" {
		headers.Set("Authorization", "Bearer "+c.token)
	}
	conn, _, err := websocket.Dial(dialCtx, c.wsURL, &websocket.DialOptions{HTTPHeader: headers})
	dialCancel()
	if err != nil {
		c.close()
		return nil, fmt.Errorf("connect kimi server websocket: %w", err)
	}
	conn.SetReadLimit(kimiServerWSReadLimit)
	c.wsMu.Lock()
	c.ws = conn
	c.wsMu.Unlock()

	c.wg.Add(1)
	go func() {
		defer c.wg.Done()
		c.closeDoneWith(c.readWSLoop(procCtx, conn))
	}()

	return c, nil
}

// readWSLoop reads the server's frames until the connection ends, and returns why it did.
func (c *kimiServerClient) readWSLoop(ctx context.Context, conn *websocket.Conn) error {
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return err
		}
		var msg map[string]interface{}
		if json.Unmarshal(data, &msg) != nil || msg == nil {
			continue
		}
		switch firstString(msg, "type") {
		case "ping":
			// kimi server pings every 10 s and closes the connection (1001 "heartbeat timeout") once
			// nothing has come in for two intervals; pong is the client's reply and needs no request_id.
			if err := conn.Write(ctx, websocket.MessageText, []byte(`{"type":"pong"}`)); err != nil {
				return fmt.Errorf("answer kimi server's ping: %w", err)
			}
			continue
		case "response":
			select {
			case c.subResp <- msg:
			case <-ctx.Done():
				return ctx.Err()
			}
			continue
		}
		select {
		case c.events <- msg:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func (c *kimiServerClient) sendWS(ctx context.Context, payload map[string]interface{}) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	c.wsMu.Lock()
	conn := c.ws
	c.wsMu.Unlock()
	if conn == nil {
		return errors.New("kimi server websocket closed")
	}
	return conn.Write(ctx, websocket.MessageText, raw)
}

func (c *kimiServerClient) subscribe(ctx context.Context, sessionID string) error {
	reqID := "orbit-sub-" + sessionID
	if err := c.sendWS(ctx, map[string]interface{}{
		"type":       "subscribe",
		"request_id": reqID,
		"session_id": sessionID,
	}); err != nil {
		return err
	}
	subCtx, cancel := context.WithTimeout(ctx, kimiServerRequestTimeout)
	defer cancel()
	for {
		select {
		case resp := <-c.subResp:
			if firstString(resp, "request_id") != reqID {
				continue
			}
			if code := toInt(resp["code"]); code != 0 {
				return &kimiServerAPIError{
					Code:    code,
					Message: firstString(resp, "msg", "message"),
				}
			}
			return nil
		case <-c.done:
			return errors.New("kimi server websocket closed before subscribe response")
		case <-subCtx.Done():
			return subCtx.Err()
		}
	}
}

func (c *kimiServerClient) doJSON(ctx context.Context, method, path string, body interface{}, timeout time.Duration) (json.RawMessage, error) {
	reqCtx := ctx
	var cancel context.CancelFunc
	if timeout > 0 {
		reqCtx, cancel = context.WithTimeout(ctx, timeout)
		defer cancel()
	}
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(reqCtx, method, c.origin+path, reader)
	if err != nil {
		return nil, err
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	rawResp, err := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
	if err != nil {
		return nil, err
	}
	var env kimiServerEnvelope
	if json.Unmarshal(rawResp, &env) != nil {
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return rawResp, nil
		}
		return nil, &kimiServerAPIError{
			Status:  resp.StatusCode,
			Message: strings.TrimSpace(string(rawResp)),
		}
	}
	if resp.StatusCode >= 400 || env.Code != 0 {
		return nil, &kimiServerAPIError{
			Status:  resp.StatusCode,
			Code:    env.Code,
			Message: env.Msg,
			Details: env.Details,
		}
	}
	return env.Data, nil
}

func (c *kimiServerClient) closeDone() { c.closeDoneWith(nil) }

// closeDoneWith closes done, recording readErr first when it is the first to close it.
func (c *kimiServerClient) closeDoneWith(readErr error) {
	c.doneOnce.Do(func() {
		c.readErr = readErr
		close(c.done)
	})
}

// watchExit reaps the process once both of its pipes have read to their end, or once close stops
// waiting for that, and records how it ended. It is the only caller of Wait.
func (c *kimiServerClient) watchExit() {
	for _, pipe := range []chan struct{}{c.stdoutDone, c.stderrDone} {
		select {
		case <-pipe:
		case <-c.reapNow:
		}
	}
	err := waitSessionProcessTree(c.cmd)
	if state := c.cmd.ProcessState; state != nil {
		c.exit = state.String()
	} else if err != nil {
		c.exit = err.Error()
	}
	close(c.exited)
}

// hasExited reports whether the process has been reaped.
func (c *kimiServerClient) hasExited() bool {
	if c.exited == nil {
		return false
	}
	select {
	case <-c.exited:
		return true
	default:
		return false
	}
}

// awaitExit is how the process ended, waiting up to wait for it to; "" while it is still running.
func (c *kimiServerClient) awaitExit(wait time.Duration) string {
	select {
	case <-c.exited:
		return c.exit
	case <-time.After(wait):
		return ""
	}
}

func (c *kimiServerClient) noteStderr(line string) {
	c.stderrMu.Lock()
	defer c.stderrMu.Unlock()
	if len(c.stderrFirst) < kimiServerStderrLines {
		c.stderrFirst = append(c.stderrFirst, line)
	}
	c.stderrLast = append(c.stderrLast, line)
	if len(c.stderrLast) > kimiServerStderrLines {
		c.stderrLast = c.stderrLast[len(c.stderrLast)-kimiServerStderrLines:]
	}
}

// stderrHead is the first stderr lines, for a server that failed to start.
func (c *kimiServerClient) stderrHead() string {
	c.stderrMu.Lock()
	defer c.stderrMu.Unlock()
	return strings.TrimSpace(strings.Join(c.stderrFirst, "\n"))
}

// stderrTail is the last stderr lines, for a server that went away mid-turn.
func (c *kimiServerClient) stderrTail() string {
	c.stderrMu.Lock()
	defer c.stderrMu.Unlock()
	return strings.TrimSpace(strings.Join(c.stderrLast, "\n"))
}

// lostMessage says why the turn lost kimi server: the process exited, with how, or the WebSocket
// ended while the process kept running, with the close status the read loop got.
func (c *kimiServerClient) lostMessage() string {
	var msg string
	if exit := c.awaitExit(kimiServerExitGrace); exit != "" {
		msg = "kimi server exited during this turn (" + exit + ")"
	} else {
		why := "no reason given"
		if c.readErr != nil {
			why = c.readErr.Error()
		}
		msg = "kimi server's connection ended during this turn while the process kept running (" + why + ")"
	}
	if tail := c.stderrTail(); tail != "" {
		if len(tail) > kimiServerStderrTailMax {
			// Keep the end: the newest lines are the ones that say why it went away.
			tail = tail[len(tail)-kimiServerStderrTailMax:]
			if i := strings.IndexByte(tail, '\n'); i >= 0 {
				tail = tail[i+1:]
			}
			tail = "…\n" + tail
		}
		msg += "; its last stderr lines:\n" + tail
	}
	return msg
}

func (c *kimiServerClient) close() {
	c.wsMu.Lock()
	conn := c.ws
	c.ws = nil
	c.wsMu.Unlock()
	if conn != nil {
		_ = conn.Close(websocket.StatusNormalClosure, "orbit shutdown")
	}
	if c.cancel != nil {
		c.cancel()
	}
	c.reapOnce.Do(func() { close(c.reapNow) })
	if c.exited != nil {
		<-c.exited
	}
	c.closeDone()
	c.wg.Wait()
}

// kimiServerMCPConfigRecord builds the overlay `mcp.json` map for `kimi server`.
// Unlike ACP (which took http/sse servers as session/new parameters), `kimi server`
// loads stdio, http, and sse servers uniformly from the overlay home's `mcp.json`.
func kimiServerMCPConfigRecord(agent AgentExecConfig, orbitExe string) map[string]interface{} {
	servers := kimiMCPConfigRecord(agent, orbitExe)
	for name, value := range agent.McpConfig {
		if _, exists := servers[name]; exists {
			continue
		}
		if entry := kimiServerHTTPMCPConfigEntry(name, value); entry != nil {
			servers[name] = entry
		}
	}
	return servers
}

func kimiServerHTTPMCPConfigEntry(name string, value interface{}) map[string]interface{} {
	m := mapValue(value)
	if m == nil || strings.TrimSpace(name) == "" {
		return nil
	}
	if firstString(m, "command") != "" {
		return nil
	}
	rawURL := firstString(m, "url")
	if rawURL == "" {
		return nil
	}
	transport := strings.ToLower(firstString(m, "type", "transport"))
	if transport != "sse" {
		transport = "http"
	}
	entry := map[string]interface{}{
		"transport": transport,
		"url":       rawURL,
	}
	if headers := kimiStringMap(m["headers"]); len(headers) > 0 {
		entry["headers"] = headers
	}
	return entry
}

// kimiServerAgentConfig translates Orbit's AgentExecConfig into Kimi Server's
// `agent_config` object (`model`, `thinking`, `permission_mode`, `plan_mode`).
func kimiServerAgentConfig(agent AgentExecConfig, thinking string) map[string]interface{} {
	cfg := map[string]interface{}{}
	if agent.Model != "" && !kimiUsesEnvModel(agent.Env) {
		cfg["model"] = agent.Model
	}
	if thinking == "" {
		thinking = "on"
	}
	cfg["thinking"] = thinking
	permMode, planMode := kimiServerModesForPermission(agent.PermissionMode)
	cfg["permission_mode"] = permMode
	cfg["plan_mode"] = planMode
	return cfg
}

func kimiServerModesForPermission(mode string) (permissionMode string, planMode bool) {
	switch mode {
	case "plan":
		return "manual", true
	case "auto":
		return "auto", false
	case "bypassPermissions":
		return "yolo", false
	case "dontAsk":
		// Orbit's Don't Ask is fail-closed; keep Kimi manual so Orbit auto-rejects prompts.
		return "manual", false
	default:
		return "manual", false
	}
}

func kimiServerAuthMessage(err error) string {
	if apiErr, ok := err.(*kimiServerAPIError); ok {
		if apiErr.Code == 40101 || apiErr.Status == http.StatusUnauthorized ||
			strings.Contains(strings.ToLower(apiErr.Message), "not authenticated") ||
			strings.Contains(strings.ToLower(apiErr.Message), "signed out") {
			return "Failed to authenticate: Kimi Code is signed out on this runner"
		}
	}
	return kimiAuthMessage(err)
}

// kimiServerSignedOut reports an answer whose code or status means Kimi Code has no sign-in it accepts.
func kimiServerSignedOut(err error) bool {
	apiErr, ok := err.(*kimiServerAPIError)
	return ok && (apiErr.Code == 40101 || apiErr.Status == http.StatusUnauthorized)
}

func kimiServerRejectedThinking(err error) bool {
	apiErr, ok := err.(*kimiServerAPIError)
	if !ok {
		return false
	}
	low := strings.ToLower(apiErr.Error())
	return strings.Contains(low, "thinking") || strings.Contains(low, "effort") || apiErr.Code == 40001 || apiErr.Status == http.StatusBadRequest
}

const kimiServerMaxPromptBytes = 1048576

type kimiServerTooLargeError struct {
	bytes int
}

func (e *kimiServerTooLargeError) Error() string {
	return kimiServerTooLargeMessage(e.bytes)
}

func kimiServerTooLargeMessage(bodyBytes int) string {
	if bodyBytes <= 0 {
		return "This message is over 1 MB. Kimi Code accepts up to 1 MB per message. Shorten the text or attach it as a file."
	}
	return fmt.Sprintf("This message is %.1f MB. Kimi Code accepts up to 1 MB per message. Shorten the text or attach it as a file.",
		float64(bodyBytes)/float64(kimiServerMaxPromptBytes))
}

func isKimiTooLargeError(err error) bool {
	var tooLarge *kimiServerTooLargeError
	if errors.As(err, &tooLarge) {
		return true
	}
	var apiErr *kimiServerAPIError
	return errors.As(err, &apiErr) && (apiErr.Code == 50001 || strings.Contains(strings.ToLower(apiErr.Message), "request body is too large"))
}

func kimiServerRejectedImagePath(err error) bool {
	var apiErr *kimiServerAPIError
	if !errors.As(err, &apiErr) {
		return false
	}
	if apiErr.Code == 40001 || apiErr.Status == http.StatusBadRequest || apiErr.Status == http.StatusUnprocessableEntity {
		return true
	}
	low := strings.ToLower(apiErr.Error())
	return strings.Contains(low, "invalid") && (strings.Contains(low, "source") || strings.Contains(low, "path") || strings.Contains(low, "image"))
}

func checkKimiPromptSize(body map[string]interface{}) (int, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return 0, err
	}
	if len(raw) > kimiServerMaxPromptBytes {
		return len(raw), &kimiServerTooLargeError{bytes: len(raw)}
	}
	return len(raw), nil
}

// isKimiPromptConflict is kap-server's PROMPT_ID_CONFLICT (promptIDFor).
func isKimiPromptConflict(err error) bool {
	var apiErr *kimiServerAPIError
	return errors.As(err, &apiErr) && apiErr.Code == 40927
}

type kimiServerPreparedPrompt struct {
	content         []map[string]interface{}
	fallbackContent []map[string]interface{}
	refs            []map[string]interface{}
	failed          []string
}

func (p kimiServerPreparedPrompt) hasPathImages() bool {
	return len(p.fallbackContent) > 0
}

func prepareKimiServerPrompt(ctx context.Context, t *Transport, job *ClaimedSession, resp *RunInboxResponse, pendingShellCtx []string, instructions *kimiInstructionLedger) kimiServerPreparedPrompt {
	refs := []map[string]interface{}{}
	imageBlocks := []map[string]interface{}{}
	writtenPaths := []string{}
	allPaths := []string{}
	var failed []string
	for _, att := range resp.Attachments {
		data, err := t.fetchAttachment(ctx, job.SessionID, att.ID)
		if err != nil {
			logln("attachment fetch failed for", job.SessionID, att.ID+":", err)
			failed = append(failed, attachmentFailureName(att))
			continue
		}
		path, writeErr := writeUpload(job.SessionID, att.FileName, att.ID, data)
		if writeErr != nil {
			logln("attachment write failed for", job.SessionID, att.ID+":", writeErr)
			failed = append(failed, attachmentFailureName(att))
			continue
		}
		allPaths = append(allPaths, path)
		if att.MimeType == "image/png" || att.MimeType == "image/jpeg" ||
			att.MimeType == "image/webp" || att.MimeType == "image/gif" {
			imageBlocks = append(imageBlocks, map[string]interface{}{
				"type": "image",
				"source": map[string]interface{}{
					"kind": "path",
					"path": path,
				},
			})
		} else {
			writtenPaths = append(writtenPaths, path)
		}
		refs = append(refs, map[string]interface{}{"id": att.ID, "mime": att.MimeType, "name": att.FileName})
	}
	includeInstructions := instructions != nil && instructions.due()
	buildContent := func(images []map[string]interface{}, paths []string) []map[string]interface{} {
		out := make([]map[string]interface{}, 0, len(images)+1)
		out = append(out, images...)
		feedText := resp.Content
		if len(pendingShellCtx) > 0 {
			feedText = strings.Join(pendingShellCtx, "\n") + "\n\n" + feedText
		}
		feedText = leadWithReplyFileCorrection(job.SessionID, resp, feedText)
		if len(paths) > 0 {
			note := fmt.Sprintf("[The user uploaded %d file(s), saved at: %s - read or process them with your tools as needed.]",
				len(paths), strings.Join(paths, ", "))
			feedText = prependPromptNote(note, feedText)
		}
		feedText = prependPromptNote(attachmentFailurePromptNote(failed), feedText)
		if includeInstructions {
			feedText = kimiPromptText(job.instructionAgent(), job.sessionShape(orbitCLIExecutable()), feedText)
		}
		if feedText != "" || len(out) == 0 {
			out = append(out, map[string]interface{}{"type": "text", "text": feedText})
		}
		return out
	}
	content := buildContent(imageBlocks, writtenPaths)
	var fallbackContent []map[string]interface{}
	if len(imageBlocks) > 0 {
		fallbackContent = buildContent(nil, allPaths)
	}
	return kimiServerPreparedPrompt{
		content:         content,
		fallbackContent: fallbackContent,
		refs:            refs,
		failed:          failed,
	}
}

type kimiServerSteerRefusal struct {
	code      string
	retryable bool
	requeue   bool
}

func classifyKimiServerSteerFailure(err error) kimiServerSteerRefusal {
	switch {
	case errors.Is(err, errKimiSteerDuplicate):
		return kimiServerSteerRefusal{code: "E-DUPLICATE", retryable: false, requeue: false}
	case errors.Is(err, errNoTurnToSteer):
		return kimiServerSteerRefusal{code: "E-NO-ACTIVE-TURN", retryable: true, requeue: true}
	case errors.Is(err, errKimiSteerTargetExpired):
		return kimiServerSteerRefusal{code: "E-TARGET-MISMATCH", retryable: true, requeue: true}
	case errors.Is(err, errKimiSteerWaitingApproval):
		return kimiServerSteerRefusal{code: "E-WAITING-APPROVAL", retryable: true, requeue: true}
	case errors.Is(err, errKimiSteerEngineGone):
		return kimiServerSteerRefusal{code: "E-ENGINE-GONE", retryable: true, requeue: true}
	case errors.Is(err, errKimiSteerDropped):
		return kimiServerSteerRefusal{code: "E-TURN-ENDED", retryable: true, requeue: true}
	case isKimiTooLargeError(err):
		return kimiServerSteerRefusal{code: "E-REQUEST-TOO-LARGE", retryable: false, requeue: false}
	default:
		return kimiServerSteerRefusal{code: "E-STEER-FAILED", retryable: true, requeue: false}
	}
}

type kimiServerSteerReq struct {
	resp     *RunInboxResponse
	prepared kimiServerPreparedPrompt
	done     chan struct{}
}

type kimiServerSteerOutcome struct {
	steer  *kimiServerSteerReq
	turnID string // the active Orbit turn ID when the steer was submitted
	err    error
	data   map[string]interface{}
}

type kimiServerToolTrack struct {
	emittedID string
	name      string
	input     interface{}
	display   map[string]interface{}
	emitted   bool
	done      bool
}

type kimiServerTurnEnd struct {
	turnID       string
	outcome      string
	endReason    string
	continuation string
	err          *kimiTurnError
}

// kimiServerPromptPost is one POST .../prompts of an Orbit turn's prompt. done closes once that
// POST has answered, or once it is known never to be made; accepted (read after done) says
// whether Kimi took the prompt, running or queued.
type kimiServerPromptPost struct {
	id       string
	done     chan struct{}
	accepted bool
}

type kimiServerActiveTurn struct {
	orbitTurnID       string
	promptBody        map[string]interface{}
	fallbackContent   []map[string]interface{}
	hasPathImages     bool
	retriedImagePaths bool
	post              *kimiServerPromptPost // the latest prompt sent for this turn
	handoff           *sessionHandoff       // held until Kimi records the prompt or this turn ends unsent
	wirePath          string
	wireFrom          int64
	attempts          int
	conflicted        bool // its prompt was sent again after a 40927 (handlePromptConflict)
	// promptIDs are the prompt_ids sent for this turn, its steers' included (promptIDFor): a Kimi turn that opens
	// with one of them is this turn's (ownKimiTurnEvent).
	promptIDs map[string]bool

	kimiTurnID     string
	kimiTurnNumber int
	hasTurnNumber  bool

	text           strings.Builder
	thought        strings.Builder
	textFlushed    int
	thoughtFlushed int

	// Track per-item streamed text length so `item.started` + `item.delta` + `item.ended`
	// never duplicate or drop text regardless of whether Kimi sends text on started, delta, or ended.
	itemKinds  map[string]string
	itemStream map[string]int
	tools      map[string]*kimiServerToolTrack
	toolOrder  []string
	plans      int
	lastTodo   string

	steersSeen            map[string]bool
	steersInFlight        int
	expectingContinuation bool
	deferredEnd           *kimiServerTurnEnd
	steerStandalone       bool

	interrupted bool
	finishing   bool
	saidAny     bool

	unsent       chan struct{}
	unsentClosed bool

	// started closes once a Kimi turn opened with one of promptIDs: Kimi took the prompt, whatever its POST answers.
	started       chan struct{}
	startedClosed bool
	// unanswered: Kimi neither answered the prompt nor showed it running within kimiServerPromptBudget, or was never
	// sent it because its conversation could not be opened (kimiServerDriver.unopened), so no engine turn ran for it
	// (reported as 0 engine turns, which the control plane sends again on its retry ladder).
	unanswered bool

	interMu      sync.Mutex
	interactions map[string]context.CancelFunc
	interCtx     context.Context
	interCancel  context.CancelFunc
}

func newKimiServerActiveTurn(parentCtx context.Context, orbitTurnID string) *kimiServerActiveTurn {
	ictx, icancel := context.WithCancel(parentCtx)
	return &kimiServerActiveTurn{
		orbitTurnID:  orbitTurnID,
		itemKinds:    map[string]string{},
		itemStream:   map[string]int{},
		tools:        map[string]*kimiServerToolTrack{},
		steersSeen:   map[string]bool{},
		promptIDs:    map[string]bool{},
		unsent:       make(chan struct{}),
		started:      make(chan struct{}),
		interactions: map[string]context.CancelFunc{},
		interCtx:     ictx,
		interCancel:  icancel,
	}
}

func (a *kimiServerActiveTurn) flushThought(emit emitFn) {
	all := a.thought.String()
	if thought := strings.TrimSpace(all[a.thoughtFlushed:]); thought != "" {
		emit(evThinking, map[string]interface{}{"text": thought})
	}
	a.thoughtFlushed = len(all)
}

func (a *kimiServerActiveTurn) flushText(emit emitFn) {
	all := a.text.String()
	if text := strings.TrimSpace(all[a.textFlushed:]); text != "" {
		emit(evAssistant, map[string]interface{}{"text": text})
	}
	a.textFlushed = len(all)
}

func (a *kimiServerActiveTurn) hasPendingInteraction() bool {
	a.interMu.Lock()
	defer a.interMu.Unlock()
	return len(a.interactions) > 0
}

func (a *kimiServerActiveTurn) registerInteraction(id string, cancel context.CancelFunc) {
	a.interMu.Lock()
	if prior := a.interactions[id]; prior != nil {
		prior()
	}
	a.interactions[id] = cancel
	a.interMu.Unlock()
}

func (a *kimiServerActiveTurn) clearInteraction(id string) {
	a.interMu.Lock()
	if cancel := a.interactions[id]; cancel != nil {
		cancel()
		delete(a.interactions, id)
	}
	a.interMu.Unlock()
}

func (a *kimiServerActiveTurn) cancelAllInteractions() {
	a.interMu.Lock()
	for id, cancel := range a.interactions {
		cancel()
		delete(a.interactions, id)
	}
	a.interMu.Unlock()
	if a.interCancel != nil {
		a.interCancel()
	}
}

func (a *kimiServerActiveTurn) closeUnsent() {
	if !a.unsentClosed {
		a.unsentClosed = true
		close(a.unsent)
	}
}

func (a *kimiServerActiveTurn) markStarted() {
	if !a.startedClosed {
		a.startedClosed = true
		close(a.started)
	}
}

func (a *kimiServerActiveTurn) saidNothing() bool {
	return !a.saidAny &&
		strings.TrimSpace(a.text.String()) == "" &&
		strings.TrimSpace(a.thought.String()) == "" &&
		len(a.tools) == 0 &&
		a.plans == 0
}

func (a *kimiServerActiveTurn) toolEmitID(itemID string) string {
	if a.hasTurnNumber {
		return fmt.Sprintf("%d:%s", a.kimiTurnNumber, itemID)
	}
	if a.kimiTurnID != "" {
		return a.kimiTurnID + ":" + itemID
	}
	return itemID
}

// kimiServerAutomaticDecision applies Orbit's non-interactive permission policy to a Kimi Server
// approval interaction before creating a UI approval card.
func kimiServerAutomaticDecision(job *ClaimedSession, toolName string, input interface{}) (decision string, decided bool) {
	if job == nil {
		return "", false
	}
	for _, rule := range job.Agent.DisallowedTools {
		if kimiToolMatchesRule(rule, toolName, input) {
			return "rejected", true
		}
	}
	if readonlySubagentRefusesEdit(job, toolName) {
		return "rejected", true
	}
	if job.Agent.PermissionMode == "plan" && planDriveWrite(toolName, mapValue(input)) {
		return "rejected", true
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
			return "approved", true
		}
	}
	if allow, ok := readonlySubagentAnswer(job, toolName); ok {
		if allow {
			return "approved", true
		}
		return "rejected", true
	}
	if job.Agent.PermissionMode == "acceptEdits" && (toolName == "Edit" || toolName == "Write") {
		return "approved", true
	}
	if job.Agent.PermissionMode == "dontAsk" {
		return "rejected", true
	}
	return "", false
}

func kimiServerApprovalInput(req map[string]interface{}, joined interface{}) interface{} {
	if mapValue(joined) != nil {
		return joined
	}
	display := mapValue(req["tool_input_display"])
	if display != nil {
		switch firstString(display, "kind") {
		case "command":
			if cmd := firstString(display, "command"); cmd != "" {
				return map[string]interface{}{"command": cmd}
			}
		case "diff":
			out := map[string]interface{}{}
			if p := firstString(display, "path", "file_path"); p != "" {
				out["file_path"] = p
			}
			if oldText, ok := display["old_text"].(string); ok {
				out["old_string"] = oldText
			} else if oldText, ok := display["oldText"].(string); ok {
				out["old_string"] = oldText
			}
			if newText, ok := display["new_text"].(string); ok {
				out["new_string"] = newText
			} else if newText, ok := display["newText"].(string); ok {
				out["new_string"] = newText
			}
			if len(out) > 0 {
				return out
			}
		}
	}
	if action := strings.TrimSpace(firstString(req, "action")); action != "" {
		action = strings.TrimSpace(strings.TrimPrefix(action, "Requesting approval to "))
		return map[string]interface{}{"description": action}
	}
	return map[string]interface{}{}
}

func kimiServerPlanReviewCard(req map[string]interface{}) (toolName string, input map[string]interface{}, hasChoices bool, ok bool) {
	display := mapValue(req["tool_input_display"])
	if display == nil || firstString(display, "kind") != "plan_review" {
		return "", nil, false, false
	}
	plan := strings.TrimSpace(firstString(display, "plan"))
	if plan == "" {
		return "", nil, false, false
	}
	rawOpts, _ := display["options"].([]interface{})
	if len(rawOpts) >= 2 {
		qOpts := make([]map[string]interface{}, 0, len(rawOpts))
		for _, item := range rawOpts {
			opt := mapValue(item)
			if label := firstString(opt, "label"); label != "" {
				entry := map[string]interface{}{"label": label}
				if desc := firstString(opt, "description"); desc != "" {
					entry["description"] = desc
				}
				qOpts = append(qOpts, entry)
			}
		}
		if len(qOpts) >= 2 {
			return "AskUserQuestion", map[string]interface{}{
				"questions": []map[string]interface{}{{
					"question": plan,
					"options":  qOpts,
				}},
			}, true, true
		}
	}
	return "ExitPlanMode", map[string]interface{}{"plan": plan}, false, true
}

func kimiServerQuestionCard(questions []interface{}) (map[string]interface{}, []kimiServerQuestionMeta) {
	cards := make([]map[string]interface{}, 0, len(questions))
	metas := make([]kimiServerQuestionMeta, 0, len(questions))
	for _, rawQ := range questions {
		q := mapValue(rawQ)
		if q == nil {
			continue
		}
		qID := firstString(q, "id")
		qText := firstString(q, "question")
		if qID == "" || qText == "" {
			continue
		}
		meta := kimiServerQuestionMeta{
			id:           qID,
			question:     qText,
			multiSelect:  kimiBoolValue(q["multi_select"]),
			labelToOptID: map[string]string{},
		}
		cardOpts := []map[string]interface{}{}
		if opts, ok := q["options"].([]interface{}); ok {
			for _, rawOpt := range opts {
				opt := mapValue(rawOpt)
				optID := firstString(opt, "id")
				label := firstString(opt, "label")
				if optID == "" || label == "" {
					continue
				}
				meta.labelToOptID[label] = optID
				entry := map[string]interface{}{"label": label}
				if desc := firstString(opt, "description"); desc != "" {
					entry["description"] = desc
				}
				cardOpts = append(cardOpts, entry)
			}
		}
		card := map[string]interface{}{
			"question": qText,
			"options":  cardOpts,
		}
		if header := firstString(q, "header"); header != "" {
			card["header"] = header
		}
		if meta.multiSelect {
			card["multiSelect"] = true
		}
		cards = append(cards, card)
		metas = append(metas, meta)
	}
	return map[string]interface{}{"questions": cards}, metas
}

type kimiServerQuestionMeta struct {
	id           string
	question     string
	multiSelect  bool
	labelToOptID map[string]string
}

func kimiServerQuestionResponseBody(metas []kimiServerQuestionMeta, decision *ApprovalDecisionResponse) map[string]interface{} {
	if decision == nil || decision.Status != "ALLOWED" {
		return map[string]interface{}{"kind": "question", "dismissed": true}
	}
	answers := map[string]interface{}{}
	for _, meta := range metas {
		selected := decision.Answers[meta.question]
		if len(selected) == 0 {
			answers[meta.id] = map[string]interface{}{"kind": "skipped"}
			continue
		}
		if meta.multiSelect {
			var optIDs []string
			var otherParts []string
			for _, label := range selected {
				if id := meta.labelToOptID[label]; id != "" {
					optIDs = append(optIDs, id)
				} else if strings.TrimSpace(label) != "" {
					otherParts = append(otherParts, label)
				}
			}
			switch {
			case len(optIDs) > 0 && len(otherParts) > 0:
				answers[meta.id] = map[string]interface{}{
					"kind":       "multi_with_other",
					"option_ids": optIDs,
					"other_text": strings.Join(otherParts, ", "),
				}
			case len(optIDs) > 0:
				answers[meta.id] = map[string]interface{}{
					"kind":       "multi",
					"option_ids": optIDs,
				}
			default:
				answers[meta.id] = map[string]interface{}{
					"kind": "other",
					"text": strings.Join(otherParts, ", "),
				}
			}
			continue
		}
		first := selected[0]
		if id := meta.labelToOptID[first]; id != "" {
			answers[meta.id] = map[string]interface{}{
				"kind":      "single",
				"option_id": id,
			}
		} else {
			answers[meta.id] = map[string]interface{}{
				"kind": "other",
				"text": first,
			}
		}
	}
	return map[string]interface{}{"kind": "question", "answers": answers}
}

func kimiBoolValue(v interface{}) bool {
	b, _ := v.(bool)
	return b
}

func parseKimiServerTurnError(raw map[string]interface{}) *kimiTurnError {
	if raw == nil {
		return nil
	}
	name := firstString(raw, "name")
	code := firstString(raw, "code", "provider_error_code")
	msg := firstString(raw, "message")
	if name == "" && code == "" && msg == "" {
		return nil
	}
	return &kimiTurnError{Name: name, Code: code, Message: msg}
}

func kimiServerTurnFailure(err *kimiTurnError, fallbackText string) (string, engineFailure) {
	if err == nil {
		if fallbackText != "" {
			classified := matchFailure(kimiFailureRules, fallbackText, "")
			if classified.Kind != "" {
				classified.Text = fallbackText
			}
			return fallbackText, classified
		}
		return "Kimi Code failed this turn", engineFailure{}
	}
	sentence := kimiFailureSentence(err)
	classified := kimiTurnFailureOf(err)
	if classified.Kind == "" {
		// Also check prefix rules such as kimiNoPlanAccess against the raw message.
		if c := matchFailure(kimiFailureRules, err.Message, ""); c.Kind != "" {
			c.Text = sentence
			classified = c
		}
	}
	return sentence, classified
}

// kimiServerDriver runs one Kimi Server session process generation on a single event loop.
type kimiServerDriver struct {
	ctx            context.Context
	shutdownCtx    context.Context
	t              *Transport
	job            *ClaimedSession
	execDir        string
	scratchDir     string
	realHome       string
	emit           emitFn
	observed       emitFn
	emitFor        emitTurnFn
	setTurn        func(string)
	bg             *bgTailer
	completeTurn   turnCompleter
	waitTurnPermit turnPermitWaiter
	onLeaseLost    leaseLossHandler
	inbox          *inboxPoller
	shellCalls     *openShellCalls
	turns          *kimiTurnLedger
	instructions   *kimiInstructionLedger
	handoff        *sessionHandoff
	gauge          *kimiUsageGauge
	ctxPing        contextPinger
	compaction     *acpCompactionTracker

	client    *kimiServerClient
	sessionID string
	// unopened is why the conversation this run resumes could not be opened although its files are on this machine
	// (resumeMissingConversation). Set, the next message turn is answered with it, failed as no engine turn ran, which
	// the control plane re-sends on its retry ladder, and the run then ends.
	unopened string

	// promptsSent counts the prompts and steers sent for each Orbit turn (promptIDFor).
	promptsSent map[string]int
	// kimiTurns says, for each Kimi turn seen, whether it is the Orbit turn's (true) or one Kimi ran on its own
	// (false), as its opening item shows (ownKimiTurnEvent). heldStarts keeps a turn.started until that item comes.
	kimiTurns     map[string]bool
	heldStarts    map[string]map[string]interface{}
	turn          *kimiServerActiveTurn
	cut           turnCommands
	stopTimer     *time.Timer
	promptErrCh   chan kimiServerPromptErr
	steerSubmitCh chan kimiServerSteerReq
	steerDoneCh   chan kimiServerSteerOutcome
	pendingShell  []string
	draining      bool
	drainTimer    <-chan time.Time
}

type kimiServerPromptErr struct {
	orbitTurnID string
	cancelled   bool
	err         error
	unanswered  bool // err is the last of the timeouts kimiServerPromptBudget allowed, with no sign of the turn
}

func (d *kimiServerDriver) configureSession(ctx context.Context, agent AgentExecConfig) error {
	effort := agent.Effort
	if effort == "" {
		effort = "on"
	}
	path := "/api/v1/sessions/" + url.PathEscape(d.sessionID) + "/profile"
	_, err := d.client.doJSON(ctx, http.MethodPost, path, map[string]interface{}{
		"agent_config": kimiServerAgentConfig(agent, effort),
	}, kimiServerRequestTimeout)
	if err != nil && effort != "on" && kimiServerRejectedThinking(err) {
		logln("kimi server rejected thinking effort", effort+"; falling back to model default")
		_, err = d.client.doJSON(ctx, http.MethodPost, path, map[string]interface{}{
			"agent_config": kimiServerAgentConfig(agent, "on"),
		}, kimiServerRequestTimeout)
	}
	return err
}

func (d *kimiServerDriver) startOrResumeSession(ctx context.Context) (string, error) {
	if !kimiUsesEnvModel(d.job.Agent.Env) {
		if authData, err := d.client.doJSON(ctx, http.MethodGet, "/api/v1/auth", nil, kimiServerRequestTimeout); err == nil {
			authObj := rawObject(authData)
			if authObj != nil {
				modelsReady, hasReady := authObj["models_ready"].(bool)
				providersCount := toInt(authObj["providers_count"])
				if hasReady && !modelsReady && providersCount == 0 {
					return "", &kimiServerAPIError{
						Status:  http.StatusUnauthorized,
						Code:    40101,
						Message: "Kimi Code is signed out on this runner",
					}
				}
			}
		}
	}

	if d.job.RuntimeSessionID == "" {
		effort := d.job.Agent.Effort
		if effort == "" {
			effort = "on"
		}
		create := func(thinking string) (json.RawMessage, error) {
			return d.client.doJSON(ctx, http.MethodPost, "/api/v1/sessions", map[string]interface{}{
				"workspace_root": d.execDir,
				"agent_config":   kimiServerAgentConfig(d.job.Agent, thinking),
			}, kimiServerRequestTimeout)
		}
		data, err := create(effort)
		if err != nil && effort != "on" && kimiServerRejectedThinking(err) {
			logln("kimi server rejected thinking effort", effort+"; falling back to model default")
			data, err = create("on")
		}
		if err != nil {
			return "", err
		}
		obj := rawObject(data)
		id := firstString(obj, "id", "session_id", "sessionId")
		if id == "" {
			return "", errors.New("kimi server session create did not include id")
		}
		return id, nil
	}

	// Resume existing session (works for both prior kimi server and legacy kimi acp sessions).
	sid := d.job.RuntimeSessionID
	if _, err := d.client.doJSON(ctx, http.MethodGet, "/api/v1/sessions/"+url.PathEscape(sid), nil, kimiServerRequestTimeout); err != nil {
		return "", err
	}
	d.sessionID = sid
	if err := d.configureSession(ctx, d.job.Agent); err != nil {
		return "", err
	}
	return sid, nil
}

// kimiServerSessionMissing is Kimi's answer that it has no conversation under the id looked up: 40401 "session …
// does not exist", which kap-server 2.9 and 2.10 send with HTTP 200 and the code in the body.
func kimiServerSessionMissing(err error) bool {
	var apiErr *kimiServerAPIError
	return errors.As(err, &apiErr) && (apiErr.Code == 40401 || strings.Contains(apiErr.Message, "does not exist"))
}

// resumeMissingConversation follows a resume Kimi answered with "does not exist" (missing). With the conversation's
// directory gone from the Kimi home, nothing can bring it back: the run ends saying so, and nothing is re-sent. With
// its files on this machine, Kimi missed them (on 2026-12-07 a conversation copied from such a home was found every
// time, by 2.9.0 and 2.10.1 alike), so Kimi is restarted (restart) and asked once more. Missed again, the run goes on
// with d.unopened set: its next message is failed as no engine turn ran, which the control plane's retry ladder
// re-sends, resuming here again. Returns the conversation's id, or the error the run ends with.
func (d *kimiServerDriver) resumeMissingConversation(ctx context.Context, missing error, restart func() (*kimiServerClient, error)) (string, error) {
	sid := d.job.RuntimeSessionID
	dir := kimiSessionDirIn(d.realHome, sid)
	if dir == "" {
		logln("kimi:", d.job.SessionID, "— conversation", sid, "is not in", d.realHome, "("+missing.Error()+"); it cannot be resumed")
		return "", fmt.Errorf("Kimi's conversation %s is no longer on this machine: %s has no directory for it, so it cannot be resumed. Start a new session to continue the work.",
			sid, filepath.Join(d.realHome, "sessions"))
	}
	logln("kimi could not resume conversation", sid, "for", d.job.SessionID+", before its first turn, although its files are at", dir+"; restarting kimi server to look again:", missing)
	d.client.close()
	client, err := restart()
	if err != nil {
		return "", fmt.Errorf("Kimi could not open conversation %s, although its files are on this machine (%s), and restarting Kimi to look again failed: %w", sid, dir, err)
	}
	d.client = client
	id, err := d.startOrResumeSession(ctx)
	if err == nil {
		logln("kimi:", d.job.SessionID, "— conversation", sid, "found after restarting Kimi")
		return id, nil
	}
	if !kimiServerSessionMissing(err) {
		return "", err
	}
	logln("kimi:", d.job.SessionID, "— Kimi still did not find conversation", sid, "after a restart ("+err.Error()+"); its next message fails as retryable")
	d.unopened = fmt.Sprintf("Kimi could not open this conversation (%s), although its files are on this machine (%s). Kimi was restarted and still did not find it; Orbit will try again automatically.", sid, dir)
	return sid, nil
}

// promptIDFor is the prompt_id the next prompt or steer of an Orbit turn goes under: the turn's own id, and for one sent
// again the turn's id with a number. kap-server binds a prompt_id to the route and body first sent under it, for the
// session and as long as its process runs (beginPromptAttempt): another request under it is 40927
// PROMPT_ID_CONFLICT, and the same request again is answered without running anything. The id is recorded on turn,
// the active turn it is sent into, so the Kimi turn it opens is known as that turn's.
func (d *kimiServerDriver) promptIDFor(turn *kimiServerActiveTurn, orbitTurnID string) string {
	sent := d.promptsSent[orbitTurnID]
	d.promptsSent[orbitTurnID]++
	id := orbitTurnID
	if sent > 0 {
		id = fmt.Sprintf("%s-retry-%d", orbitTurnID, sent)
	}
	turn.promptIDs[id] = true
	return id
}

// handlePromptConflict is a 40927 for the running turn: Kimi has seen the prompt's id with another request and ran
// nothing for this one. The prompt goes again once under an id of its own. Refused again, the turn ends interrupted
// with Kimi's words, not failed: a failed turn ends the session.
func (d *kimiServerDriver) handlePromptConflict(conflict error) {
	turn := d.turn
	logln("kimi PROMPT_ID_CONFLICT for", d.job.SessionID+", turn", turn.orbitTurnID+":", conflict.Error())
	if !turn.conflicted && !turn.interrupted {
		turn.conflicted = true
		d.sendPromptAsync(turn, turn.orbitTurnID, map[string]interface{}{
			"content":   turn.promptBody["content"],
			"prompt_id": d.promptIDFor(turn, turn.orbitTurnID),
		})
		return
	}
	d.emit(evError, map[string]interface{}{"message": conflict.Error()})
	turn.interrupted = true
	d.finishTurn(nil, "")
}

func (d *kimiServerDriver) startMessageTurn(resp *RunInboxResponse) {
	if !d.waitTurnPermit(d.ctx) {
		return
	}
	d.setTurn(resp.TurnID)
	if d.inbox.isInflight(resp.TurnID) {
		return
	}
	if d.turn != nil {
		d.emit(evError, map[string]interface{}{"message": "Kimi already has an active turn"})
		d.setTurn("")
		return
	}
	d.inbox.markInflight(resp.TurnID)
	prepared := prepareKimiServerPrompt(d.ctx, d.t, d.job, resp, d.pendingShell, d.instructions)
	d.pendingShell = nil
	emitAttachmentFailureNotice(d.emit, prepared.failed)
	userEvent := map[string]interface{}{"text": resp.Content}
	if len(prepared.refs) > 0 {
		userEvent["attachments"] = prepared.refs
	}
	d.emit(evUser, userEvent)

	turn := newKimiServerActiveTurn(d.ctx, resp.TurnID)
	if record, claimed := d.handoff.lead(""); claimed {
		turn.handoff = d.handoff
		if record != "" {
			lead := []map[string]interface{}{{"type": "text", "text": record + "\n\n"}}
			prepared.content = append(lead, prepared.content...)
			if prepared.hasPathImages() {
				prepared.fallbackContent = append(lead, prepared.fallbackContent...)
			}
		}
	}
	turn.promptBody = map[string]interface{}{
		"content":   prepared.content,
		"prompt_id": d.promptIDFor(turn, resp.TurnID),
	}
	turn.fallbackContent = prepared.fallbackContent
	turn.hasPathImages = prepared.hasPathImages()
	d.turn = turn
	d.emit(evUserDelivery, map[string]interface{}{
		"turnId": resp.TurnID, "delivery": string(deliveryAcknowledged),
	})
	if d.unopened != "" {
		turn.unanswered = true
		d.finishTurn(nil, d.unopened)
		return
	}
	if _, sizeErr := checkKimiPromptSize(turn.promptBody); sizeErr != nil {
		turn.unanswered = true
		msg := sizeErr.Error()
		d.finishTurnClassified(nil, msg, "", engineFailure{
			Kind:  failureRequestRefused,
			Scope: failureScopeRequest,
			Said:  msg,
			Text:  msg,
		})
		return
	}

	wire, wireFrom := kimiTurnWire(d.realHome, d.sessionID)
	turn.wirePath = wire
	turn.wireFrom = wireFrom

	d.sendPromptAsync(turn, resp.TurnID, turn.promptBody)
}

func (d *kimiServerDriver) sendPromptAsync(turn *kimiServerActiveTurn, orbitTurnID string, body map[string]interface{}) {
	unsent := turn.unsent
	sessionID := d.sessionID
	client := d.client
	turns := d.turns
	promptID, _ := body["prompt_id"].(string)
	post := &kimiServerPromptPost{id: promptID, done: make(chan struct{})}
	turn.post = post
	d.client.wg.Add(1)
	go func() {
		defer d.client.wg.Done()
		posted := false
		defer func() {
			if !posted {
				close(post.done)
			}
		}()
		waited, ownErr := waitKimiOwnTurn(d.ctx, client.done, unsent, turns)
		if ownErr != nil {
			res := kimiServerPromptErr{orbitTurnID: orbitTurnID, err: ownErr}
			if ownErr == errKimiPromptUnsent {
				res = kimiServerPromptErr{orbitTurnID: orbitTurnID, cancelled: true}
			}
			select {
			case d.promptErrCh <- res:
			case <-d.ctx.Done():
			}
			return
		}
		if waited >= kimiForeignTurnPoll {
			logln("kimi ran a turn of its own; prompt for", d.job.SessionID, "sent after", waited.Round(time.Millisecond))
		}
		select {
		case <-unsent:
			select {
			case d.promptErrCh <- kimiServerPromptErr{orbitTurnID: orbitTurnID, cancelled: true}:
			case <-d.ctx.Done():
			}
			return
		default:
		}
		path := "/api/v1/sessions/" + url.PathEscape(sessionID) + "/prompts"
		err, unanswered, stopped := d.postPrompt(client, turn, path, body)
		// A Stop that came while Kimi kept quiet cannot know whether Kimi has the prompt: it is withdrawn all the
		// same, and :abort of an id Kimi never took is answered 404 and changes nothing.
		post.accepted = err == nil || stopped
		posted = true
		close(post.done)
		res := kimiServerPromptErr{orbitTurnID: orbitTurnID, err: err, unanswered: unanswered}
		if stopped {
			res = kimiServerPromptErr{orbitTurnID: orbitTurnID, cancelled: true}
		} else if err == nil {
			return
		}
		select {
		case d.promptErrCh <- res:
		case <-d.ctx.Done():
		}
	}()
}

// postPrompt is POST .../prompts of body, sent again under the same id and body each time kimiServerPromptTimeout
// passes with no answer, for kimiServerPromptBudget in all, while the process lives and the turn is not stopped.
// Never through promptIDFor: a new id is a new prompt, which could run twice. A Kimi turn that opened with the prompt
// (turn.started) is Kimi's acceptance, whatever the POST answers. unanswered: the budget ran out with neither an answer
// nor the turn; stopped: the turn was stopped or ended while Kimi kept quiet.
func (d *kimiServerDriver) postPrompt(client *kimiServerClient, turn *kimiServerActiveTurn, path string, body map[string]interface{}) (err error, unanswered, stopped bool) {
	bodyBytes, sizeErr := checkKimiPromptSize(body)
	if sizeErr != nil {
		return sizeErr, false, false
	}
	deadline := time.Now().Add(kimiServerPromptBudget)
	for sent := 1; ; sent++ {
		wait := kimiServerPromptTimeout
		if left := time.Until(deadline); left < wait {
			wait = left
		}
		_, err = client.doJSON(d.ctx, http.MethodPost, path, body, wait)
		if isKimiTooLargeError(err) {
			return &kimiServerTooLargeError{bytes: bodyBytes}, false, false
		}
		if err == nil || !errors.Is(err, context.DeadlineExceeded) || d.ctx.Err() != nil {
			return err, false, false
		}
		select {
		case <-turn.started: // first: a turn that ran and has since ended closed unsent as well
			logln("kimi took the prompt for", d.job.SessionID+", turn", turn.orbitTurnID, "before answering it; its turn is running")
			return nil, false, false
		default:
		}
		select {
		case <-turn.unsent:
			return err, false, true
		case <-client.done:
			return err, false, false // the server is lost: the event loop ends the turn and says why
		default:
		}
		if time.Until(deadline) <= 0 {
			return err, true, false
		}
		logln("kimi has not answered the prompt for", d.job.SessionID+", turn", turn.orbitTurnID, "in", wait.Round(time.Millisecond).String()+
			"; sending it again under the same id (send", sent+1, "within", kimiServerPromptBudget.String()+")")
	}
}

func (d *kimiServerDriver) handleSteerSubmit(sub kimiServerSteerReq) {
	resp := sub.resp
	turn := d.turn
	if turn == nil || turn.finishing || turn.interrupted || d.client == nil {
		d.refuseSteer(resp, sub.prepared.refs, errNoTurnToSteer)
		close(sub.done)
		return
	}
	if resp.TargetTurnID != "" && turn.orbitTurnID != resp.TargetTurnID {
		d.refuseSteer(resp, sub.prepared.refs, errKimiSteerTargetExpired)
		close(sub.done)
		return
	}
	if turn.hasPendingInteraction() {
		d.refuseSteer(resp, sub.prepared.refs, errKimiSteerWaitingApproval)
		close(sub.done)
		return
	}
	if turn.steersSeen[resp.TurnID] {
		d.refuseSteer(resp, sub.prepared.refs, errKimiSteerDuplicate)
		close(sub.done)
		return
	}
	turn.steersSeen[resp.TurnID] = true
	body := map[string]interface{}{
		"content":   sub.prepared.content,
		"prompt_id": d.promptIDFor(turn, resp.TurnID),
	}
	bodyBytes, sizeErr := checkKimiPromptSize(body)
	if sizeErr != nil {
		d.refuseSteer(resp, sub.prepared.refs, sizeErr)
		close(sub.done)
		return
	}
	var fallbackPromptID string
	if sub.prepared.hasPathImages() {
		fallbackPromptID = d.promptIDFor(turn, resp.TurnID)
	}
	turn.steersInFlight++

	steerCopy := sub
	orbitTurnID := turn.orbitTurnID
	sessionID := d.sessionID
	client := d.client
	client.wg.Add(1)
	go func() {
		defer client.wg.Done()
		path := "/api/v1/sessions/" + url.PathEscape(sessionID) + "/steer"
		raw, err := client.doJSON(d.ctx, http.MethodPost, path, body, kimiServerSteerTimeout)
		if err != nil && sub.prepared.hasPathImages() && kimiServerRejectedImagePath(err) {
			fallbackBody := map[string]interface{}{
				"content":   sub.prepared.fallbackContent,
				"prompt_id": fallbackPromptID,
			}
			if fbBytes, fbSizeErr := checkKimiPromptSize(fallbackBody); fbSizeErr != nil {
				err = fbSizeErr
			} else {
				bodyBytes = fbBytes
				raw, err = client.doJSON(d.ctx, http.MethodPost, path, fallbackBody, kimiServerSteerTimeout)
			}
		}
		if isKimiTooLargeError(err) {
			err = &kimiServerTooLargeError{bytes: bodyBytes}
		}
		var data map[string]interface{}
		if err == nil {
			data = rawObject(raw)
		}
		select {
		case d.steerDoneCh <- kimiServerSteerOutcome{
			steer:  &steerCopy,
			turnID: orbitTurnID,
			err:    err,
			data:   data,
		}:
		case <-d.ctx.Done():
			close(steerCopy.done)
		}
	}()
}

func (d *kimiServerDriver) handleSteerDone(out kimiServerSteerOutcome) {
	d.drainWSEvents()
	sub := out.steer
	defer close(sub.done)

	turn := d.turn
	if turn != nil && turn.orbitTurnID == out.turnID && turn.steersInFlight > 0 {
		turn.steersInFlight--
	}

	if out.err != nil {
		cause := out.err
		if d.client == nil {
			cause = errKimiSteerEngineGone
		}
		d.refuseSteer(sub.resp, sub.prepared.refs, cause)
		if turn != nil && turn.orbitTurnID == out.turnID && turn.deferredEnd != nil && turn.steersInFlight == 0 && !turn.expectingContinuation {
			ended := turn.deferredEnd
			turn.deferredEnd = nil
			d.finishTurn(ended, "")
		}
		return
	}

	// Kimi accepted and launched the steered prompt.
	userEv := map[string]interface{}{
		"text":     sub.resp.Content,
		"steer":    true,
		"delivery": string(deliveryAcknowledged),
	}
	if len(sub.prepared.refs) > 0 {
		userEv["attachments"] = sub.prepared.refs
	}
	d.emitFor(sub.resp.TurnID, evUser, userEv)
	d.emitFor(sub.resp.TurnID, evUserDelivery, map[string]interface{}{
		"turnId":   sub.resp.TurnID,
		"delivery": string(deliveryAcknowledged),
	})
	settleSteerTurn(sub.resp.TurnID, nil, d.job, d.completeTurn)

	// If a deferred turn.ended arrived (race: original turn finished right before steer hit
	// Kimi) and no continuation turn has started for this active turn, finish the base turn
	// cleanly and track Kimi's standalone steer turn until it finishes.
	if turn != nil && turn.orbitTurnID == out.turnID && turn.deferredEnd != nil && turn.steersInFlight == 0 && !turn.expectingContinuation {
		ended := turn.deferredEnd
		turn.deferredEnd = nil
		d.finishTurn(ended, "")
		if d.turn == nil && d.client != nil {
			follow := newKimiServerActiveTurn(d.ctx, sub.resp.TurnID)
			follow.steerStandalone = true
			d.turn = follow
			d.setTurn(sub.resp.TurnID)
		}
	}
}

func (d *kimiServerDriver) refuseSteer(resp *RunInboxResponse, refs []map[string]interface{}, cause error) {
	refusal := classifyKimiServerSteerFailure(cause)
	if refusal.code == "E-DUPLICATE" {
		logln("kimi steer E-DUPLICATE for", d.job.SessionID+":", resp.TurnID)
		return
	}
	if refusal.requeue && resp.SteerRequeue {
		logln("kimi steer", refusal.code, "for", d.job.SessionID+": provably not delivered, requeuing —", cause.Error())
		requeueSteerTurn(resp.TurnID, d.job, d.completeTurn)
		return
	}
	logln("kimi steer", refusal.code, "for", d.job.SessionID+":", cause.Error())
	userEv := map[string]interface{}{
		"text":     resp.Content,
		"steer":    true,
		"delivery": string(deliveryFailed),
	}
	if len(refs) > 0 {
		userEv["attachments"] = refs
	}
	d.emitFor(resp.TurnID, evUser, userEv)
	d.emitFor(resp.TurnID, evUserDelivery, map[string]interface{}{
		"turnId":    resp.TurnID,
		"delivery":  string(deliveryFailed),
		"reason":    cause.Error(),
		"retryable": refusal.retryable,
	})
	settleSteerTurn(resp.TurnID, cause, d.job, d.completeTurn)
}

func (d *kimiServerDriver) drainWSEvents() {
	if d.client == nil {
		return
	}
	for {
		select {
		case ev := <-d.client.events:
			d.handleWSEvent(ev)
		default:
			return
		}
	}
}

func (d *kimiServerDriver) handleWSEvent(ev map[string]interface{}) {
	if ev == nil {
		return
	}
	if sid := firstString(ev, "session_id"); sid != "" && d.sessionID != "" && sid != d.sessionID {
		return
	}
	if aid := firstString(ev, "agent_id"); aid != "" && aid != "main" {
		return
	}
	kind := firstString(ev, "type")
	switch kind {
	case "context":
		d.gauge.record(toInt(ev["context_tokens"]), toInt(ev["max_context_tokens"]))
		if d.turn != nil {
			kimiPingContext(&d.ctxPing, d.gauge, d.job, d.emit)
		}
		return

	case "agent":
		if compacting, ok := ev["compacting"].(bool); ok {
			if d.compaction == nil {
				d.compaction = newACPUpdateCompactionTracker(d.emit)
			}
			if compacting {
				d.compaction.start("", "")
			} else {
				d.compaction.clearIfActive()
			}
		}
		return

	case "turns", "task.list", "task", "goal", "session", "turn.updated", "item.removed", "turns.removed", "turns.failed":
		return

	case "notice":
		if strings.EqualFold(firstString(ev, "level"), "error") && d.turn != nil {
			msg := firstNonEmpty(firstString(ev, "detail"), firstString(ev, "title"))
			if msg != "" {
				logln("kimi server notice error for", d.job.SessionID+":", msg)
			}
		}
		return

	case "todo":
		d.handleTodoEvent(ev)
		return

	case "interaction":
		d.handleInteractionEvent(ev)
		return

	case "item.started", "item.ended":
		if d.handleCompactionItem(kind, ev) {
			return
		}
	}

	if !d.ownKimiTurnEvent(kind, ev) {
		return
	}

	turn := d.turn
	if turn == nil {
		return
	}

	switch kind {
	case "turn.started":
		tObj := mapValue(ev["turn"])
		if tObj != nil {
			if tid := firstString(tObj, "turn_id"); tid != "" {
				turn.kimiTurnID = tid
			}
			if _, ok := tObj["turn_number"]; ok {
				turn.kimiTurnNumber = toInt(tObj["turn_number"])
				turn.hasTurnNumber = true
			}
		}
		turn.expectingContinuation = false
		turn.deferredEnd = nil

	case "item.started":
		d.handleItemStarted(turn, ev)

	case "item.delta":
		d.handleItemDelta(turn, ev)

	case "item.updated":
		d.handleItemUpdated(turn, ev)

	case "item.ended":
		d.handleItemEnded(turn, ev)

	case "turn.ended":
		d.handleTurnEnded(turn, ev)

	default:
		logUnhandledStreamKind("kimi-server", kind)
	}
}

// ownKimiTurnEvent says whether a turn's event belongs to the Orbit turn. Kimi runs turns of its own (a background
// task's notification, a cron) and runs a prompt queued behind one in the turn after it, so a Kimi turn is the Orbit
// turn's only when it opens with a user_message naming one of that turn's prompt ids. A turn.started is held until that
// opening item comes; the events of Kimi's own turns are dropped whole.
func (d *kimiServerDriver) ownKimiTurnEvent(kind string, ev map[string]interface{}) bool {
	var id string
	switch kind {
	case "turn.started", "turn.ended":
		id = firstString(mapValue(ev["turn"]), "turn_id")
	case "item.started", "item.delta", "item.updated", "item.ended":
		id = firstString(ev, "turn_id")
	}
	if id == "" {
		return true
	}
	if d.kimiTurns == nil {
		d.kimiTurns = map[string]bool{}
		d.heldStarts = map[string]map[string]interface{}{}
	}
	ours, known := d.kimiTurns[id]
	switch kind {
	case "turn.started":
		if !known {
			d.heldStarts[id] = ev
		}
		return ours
	case "turn.ended":
		delete(d.heldStarts, id)
		if !known {
			d.kimiTurns[id] = false
			d.logOwnKimiTurn(id)
		}
		if ours {
			return true
		}
		// The Stop that withdrew the Orbit turn's prompt cancelled the turn it waited behind: that turn's end is
		// the stopped turn's end.
		turn := d.turn
		return turn != nil && turn.interrupted && turn.kimiTurnID == ""
	}
	if known {
		return ours
	}
	ours = d.opensOrbitTurn(ev)
	d.kimiTurns[id] = ours
	if ours {
		d.turn.markStarted()
	}
	held := d.heldStarts[id]
	delete(d.heldStarts, id)
	if !ours {
		d.logOwnKimiTurn(id)
	} else if held != nil {
		d.handleWSEvent(held)
	}
	return ours
}

// opensOrbitTurn: the item is a user_message naming a prompt id the active Orbit turn sent.
func (d *kimiServerDriver) opensOrbitTurn(ev map[string]interface{}) bool {
	item := mapValue(ev["item"])
	if d.turn == nil || firstString(item, "type") != "user_message" {
		return false
	}
	ids, _ := item["prompt_ids"].([]interface{})
	for _, v := range ids {
		if id, _ := v.(string); d.turn.promptIDs[id] {
			return true
		}
	}
	return false
}

func (d *kimiServerDriver) logOwnKimiTurn(kimiTurnID string) {
	if d.turn == nil {
		logln("kimi ran a turn of its own for", d.job.SessionID+":", kimiTurnID)
		return
	}
	logln("kimi ran a turn of its own for", d.job.SessionID+", turn", d.turn.orbitTurnID+":", kimiTurnID, "is kept out of it")
}

func (d *kimiServerDriver) handleCompactionItem(eventKind string, ev map[string]interface{}) bool {
	item := mapValue(ev["item"])
	if item == nil {
		return false
	}
	if firstString(item, "type") != "system" || firstString(item, "kind") != "compaction" {
		return false
	}
	if d.compaction == nil {
		d.compaction = newACPUpdateCompactionTracker(d.emit)
	}
	if d.turn != nil {
		d.turn.flushThought(d.observed)
		d.turn.flushText(d.observed)
	}
	itemID := firstString(item, "item_id", "itemId", "id")
	outcome := acpCompactionOutcomeFromMap(itemID, item)
	status := strings.ToLower(firstString(item, "status"))
	result := strings.ToLower(firstString(item, "outcome"))

	if eventKind == "item.started" && status != "ended" && result == "" && outcome.Error == "" {
		d.compaction.start(itemID, outcome.Trigger)
		return true
	}
	switch {
	case result == "failed" || outcome.Error != "":
		d.compaction.terminate("failed", outcome)
	case result == "cancelled" || result == "canceled":
		d.compaction.terminate("cancelled", outcome)
	default:
		d.compaction.complete(outcome)
	}
	return true
}

func (d *kimiServerDriver) handleTodoEvent(ev map[string]interface{}) {
	turn := d.turn
	if turn == nil {
		return
	}
	rows := planEntries(ev)
	if len(rows) == 0 {
		return
	}
	checklist := planChecklist(rows)
	if checklist == "" || checklist == turn.lastTodo {
		return
	}
	turn.lastTodo = checklist
	turn.flushThought(d.observed)
	turn.flushText(d.observed)
	turn.plans++
	id := fmt.Sprintf("kimi-plan-%d", turn.plans)
	d.observed(evToolUse, map[string]interface{}{
		"id":    id,
		"name":  "plan",
		"input": map[string]interface{}{"entries": rows},
	})
	d.observed(evToolResult, map[string]interface{}{
		"toolUseId": id,
		"content":   checklist,
		"isError":   false,
	})
}

func (d *kimiServerDriver) handleItemStarted(turn *kimiServerActiveTurn, ev map[string]interface{}) {
	item := mapValue(ev["item"])
	if item == nil {
		return
	}
	itemType := firstString(item, "type")
	itemID := firstString(item, "item_id")
	if itemID != "" {
		turn.itemKinds[itemID] = itemType
	}
	switch itemType {
	case "reasoning":
		turn.flushText(d.observed)
		if text := firstString(item, "text"); text != "" {
			turn.saidAny = true
			turn.thought.WriteString(text)
			turn.itemStream[itemID] = len(text)
			d.observed(evThinkingDelta, map[string]interface{}{"text": text})
		}
	case "assistant_message":
		turn.flushThought(d.observed)
		if text := firstString(item, "text"); text != "" {
			turn.saidAny = true
			turn.text.WriteString(text)
			turn.itemStream[itemID] = len(text)
			d.observed(evTextDelta, map[string]interface{}{"text": text})
		}
	case "tool_call":
		if itemID == "" {
			return
		}
		turn.saidAny = true
		tr := turn.tools[itemID]
		if tr == nil {
			tr = &kimiServerToolTrack{
				emittedID: turn.toolEmitID(itemID),
				name:      firstString(item, "name"),
			}
			turn.tools[itemID] = tr
			turn.toolOrder = append(turn.toolOrder, itemID)
		}
		if name := firstString(item, "name"); name != "" {
			tr.name = name
		}
		if disp := mapValue(item["display"]); disp != nil {
			tr.display = disp
		}
		if input := item["input"]; input != nil {
			tr.input = input
			d.emitToolUseOnce(turn, tr)
		}
	}
}

func (d *kimiServerDriver) handleItemDelta(turn *kimiServerActiveTurn, ev map[string]interface{}) {
	itemID := firstString(ev, "item_id")
	field := firstString(ev, "field")
	delta := firstString(ev, "delta")
	if itemID == "" || delta == "" || field != "text" {
		return
	}
	switch turn.itemKinds[itemID] {
	case "reasoning":
		turn.saidAny = true
		turn.flushText(d.observed)
		turn.thought.WriteString(delta)
		turn.itemStream[itemID] += len(delta)
		d.observed(evThinkingDelta, map[string]interface{}{"text": delta})
	case "assistant_message":
		turn.saidAny = true
		turn.flushThought(d.observed)
		turn.text.WriteString(delta)
		turn.itemStream[itemID] += len(delta)
		d.observed(evTextDelta, map[string]interface{}{"text": delta})
	}
}

func (d *kimiServerDriver) handleItemUpdated(turn *kimiServerActiveTurn, ev map[string]interface{}) {
	itemID := firstString(ev, "item_id")
	set := mapValue(ev["set"])
	if itemID == "" || set == nil {
		return
	}
	tr := turn.tools[itemID]
	if tr == nil {
		return
	}
	if name := firstString(set, "name"); name != "" {
		tr.name = name
	}
	if disp := mapValue(set["display"]); disp != nil {
		tr.display = disp
	}
	if input, ok := set["input"]; ok && input != nil {
		tr.input = input
		d.emitToolUseOnce(turn, tr)
		return
	}
	if stage := firstString(set, "stage"); (stage == "executing" || stage == "awaiting_approval") && !tr.emitted {
		d.emitToolUseOnce(turn, tr)
	}
}

func (d *kimiServerDriver) handleItemEnded(turn *kimiServerActiveTurn, ev map[string]interface{}) {
	item := mapValue(ev["item"])
	if item == nil {
		return
	}
	itemType := firstString(item, "type")
	itemID := firstString(item, "item_id")
	switch itemType {
	case "user_message":
		// A queued POST can still be withdrawn. The opener names the prompt Kimi actually put in its conversation.
		if turn.handoff != nil && turn.post != nil && slices.Contains(stringSlice(item["prompt_ids"]), turn.post.id) {
			turn.handoff.delivered(d.sessionID)
			turn.handoff = nil
		}
	case "reasoning":
		full := firstString(item, "text")
		streamed := turn.itemStream[itemID]
		if len(full) > streamed {
			tail := full[streamed:]
			turn.saidAny = true
			turn.flushText(d.observed)
			turn.thought.WriteString(tail)
			turn.itemStream[itemID] = len(full)
			d.observed(evThinkingDelta, map[string]interface{}{"text": tail})
		}
		turn.flushThought(d.observed)

	case "assistant_message":
		full := firstString(item, "text")
		streamed := turn.itemStream[itemID]
		if len(full) > streamed {
			tail := full[streamed:]
			turn.saidAny = true
			turn.flushThought(d.observed)
			turn.text.WriteString(tail)
			turn.itemStream[itemID] = len(full)
			d.observed(evTextDelta, map[string]interface{}{"text": tail})
		}
		turn.flushText(d.observed)

	case "tool_call":
		if itemID == "" {
			return
		}
		tr := turn.tools[itemID]
		if tr == nil {
			tr = &kimiServerToolTrack{
				emittedID: turn.toolEmitID(itemID),
				name:      firstString(item, "name"),
			}
			turn.tools[itemID] = tr
			turn.toolOrder = append(turn.toolOrder, itemID)
		}
		if tr.input == nil && item["input"] != nil {
			tr.input = item["input"]
		}
		d.emitToolUseOnce(turn, tr)
		if !tr.done {
			tr.done = true
			turn.flushThought(d.observed)
			turn.flushText(d.observed)
			outcome := strings.ToLower(firstString(item, "outcome"))
			errMsg := firstString(item, "error")
			outText := firstString(item, "output")
			if outText == "" && errMsg != "" {
				outText = errMsg
			}
			d.observed(evToolResult, map[string]interface{}{
				"toolUseId": tr.emittedID,
				"content":   outText,
				"isError":   outcome == "failed" || errMsg != "",
			})
		}
	}
}

func (d *kimiServerDriver) emitToolUseOnce(turn *kimiServerActiveTurn, tr *kimiServerToolTrack) {
	if tr.emitted {
		return
	}
	tr.emitted = true
	turn.flushThought(d.observed)
	turn.flushText(d.observed)
	d.observed(evToolUse, map[string]interface{}{
		"id":    tr.emittedID,
		"name":  tr.name,
		"input": tr.input,
	})
	if d.bg != nil && kimiToolStartsBackgroundShell(tr.name, tr.input) {
		d.bg.noteEngineBackgroundShell(tr.emittedID, tr.emittedID)
	}
}

func (d *kimiServerDriver) handleInteractionEvent(ev map[string]interface{}) {
	interactionID := firstString(ev, "interaction_id")
	if interactionID == "" {
		return
	}
	status := strings.ToLower(firstString(ev, "status"))
	turn := d.turn
	if status != "pending" {
		if turn != nil {
			turn.clearInteraction(interactionID)
		}
		return
	}
	if turn == nil || turn.finishing || turn.interrupted || d.client == nil {
		return
	}
	kind := strings.ToLower(firstString(ev, "kind"))
	req := mapValue(ev["request"])
	if req == nil {
		return
	}
	toolCallID := firstString(ev, "tool_call_id")
	var joinedInput interface{}
	emittedToolID := toolCallID
	if tr := turn.tools[toolCallID]; tr != nil {
		joinedInput = tr.input
		emittedToolID = tr.emittedID
	}

	iCtx, iCancel := context.WithCancel(turn.interCtx)
	turn.registerInteraction(interactionID, iCancel)

	sessionID := d.sessionID
	client := d.client
	job := d.job
	t := d.t

	client.wg.Add(1)
	go func() {
		defer client.wg.Done()
		defer turn.clearInteraction(interactionID)

		replyPath := "/api/v1/sessions/" + url.PathEscape(sessionID) + "/interactions/" + url.PathEscape(interactionID)
		respond := func(body map[string]interface{}) {
			if iCtx.Err() != nil {
				return
			}
			_, _ = client.doJSON(iCtx, http.MethodPost, replyPath, body, kimiServerRequestTimeout)
		}

		switch kind {
		case "approval":
			if cardTool, cardInput, hasChoices, isPlan := kimiServerPlanReviewCard(req); isPlan {
				approvalID, err := t.createApproval(iCtx, job.SessionID, map[string]interface{}{
					"toolName":  cardTool,
					"input":     cardInput,
					"toolUseId": emittedToolID,
				})
				if err != nil {
					respond(map[string]interface{}{"kind": "approval", "decision": "cancelled"})
					return
				}
				dec, err := awaitApprovalDecision(iCtx, t, job.SessionID, approvalID)
				if err != nil || dec == nil {
					respond(map[string]interface{}{"kind": "approval", "decision": "cancelled"})
					return
				}
				if dec.Status == "ALLOWED" {
					body := map[string]interface{}{"kind": "approval", "decision": "approved"}
					if hasChoices {
						planText := firstString(mapValue(req["tool_input_display"]), "plan")
						if labels := dec.Answers[strings.TrimSpace(planText)]; len(labels) > 0 && labels[0] != "" {
							body["selected_label"] = labels[0]
						}
					}
					respond(body)
					return
				}
				body := map[string]interface{}{"kind": "approval", "decision": "rejected"}
				if !hasChoices {
					body["selected_label"] = "Revise"
				}
				if msg := strings.TrimSpace(dec.Message); msg != "" {
					body["feedback"] = msg
				}
				respond(body)
				return
			}

			toolName := firstString(req, "tool_name")
			input := kimiServerApprovalInput(req, joinedInput)
			if autoDec, decided := kimiServerAutomaticDecision(job, toolName, input); decided {
				respond(map[string]interface{}{"kind": "approval", "decision": autoDec})
				return
			}
			approvalID, err := t.createApproval(iCtx, job.SessionID, map[string]interface{}{
				"toolName":  toolName,
				"input":     input,
				"toolUseId": emittedToolID,
			})
			if err != nil {
				respond(map[string]interface{}{"kind": "approval", "decision": "cancelled"})
				return
			}
			dec, err := awaitApprovalDecision(iCtx, t, job.SessionID, approvalID)
			if err != nil || dec == nil {
				respond(map[string]interface{}{"kind": "approval", "decision": "cancelled"})
				return
			}
			if dec.Status == "ALLOWED" {
				body := map[string]interface{}{"kind": "approval", "decision": "approved"}
				if len(dec.resolveRememberRules()) > 0 {
					body["scope"] = "session"
				}
				respond(body)
				return
			}
			body := map[string]interface{}{"kind": "approval", "decision": "rejected"}
			if msg := strings.TrimSpace(dec.Message); msg != "" {
				body["feedback"] = msg
			}
			respond(body)

		case "question":
			rawQuestions, _ := req["questions"].([]interface{})
			cardInput, metas := kimiServerQuestionCard(rawQuestions)
			if len(metas) == 0 {
				respond(map[string]interface{}{"kind": "question", "dismissed": true})
				return
			}
			approvalID, err := t.createApproval(iCtx, job.SessionID, map[string]interface{}{
				"toolName":  "AskUserQuestion",
				"input":     cardInput,
				"toolUseId": emittedToolID,
			})
			if err != nil {
				respond(map[string]interface{}{"kind": "question", "dismissed": true})
				return
			}
			dec, err := awaitApprovalDecision(iCtx, t, job.SessionID, approvalID)
			if err != nil || dec == nil {
				respond(map[string]interface{}{"kind": "question", "dismissed": true})
				return
			}
			respond(kimiServerQuestionResponseBody(metas, dec))
		}
	}()
}

func (d *kimiServerDriver) handleTurnEnded(turn *kimiServerActiveTurn, ev map[string]interface{}) {
	tObj := mapValue(ev["turn"])
	if tObj == nil {
		return
	}
	ended := &kimiServerTurnEnd{
		turnID:       firstString(tObj, "turn_id"),
		outcome:      strings.ToLower(firstString(tObj, "outcome")),
		endReason:    strings.ToLower(firstString(tObj, "end_reason")),
		continuation: strings.ToLower(firstString(tObj, "continuation")),
		err:          parseKimiServerTurnError(mapValue(tObj["error"])),
	}

	// Kimi closes a sub-turn with `continuation: "turn"` when a mid-turn steer takes over.
	// Flush any open stretches so transcript ordering is preserved, and keep the Orbit turn
	// alive for the continuation turn that Kimi starts immediately after.
	if ended.continuation == "turn" && !turn.interrupted {
		turn.flushThought(d.observed)
		turn.flushText(d.observed)
		turn.expectingContinuation = true
		return
	}

	// Dropped compaction recovery: Kimi cancels an auto-compaction and fails the waiting turn
	// before any model step runs. Re-send the same prompt once within the same Orbit turn.
	if ended.outcome == "failed" && turn.attempts == 0 && !turn.interrupted && !turn.steerStandalone && turn.wirePath != "" && d.ctx.Err() == nil {
		if rec, ok := kimiTurnEnded(turn.wirePath, turn.wireFrom); ok && rec.compactionDropped {
			logln("kimi server dropped the compaction turn", turn.orbitTurnID, "waited on; sending its prompt again for", d.job.SessionID)
			turn.attempts++
			wire, wireFrom := kimiTurnWire(d.realHome, d.sessionID)
			turn.wirePath = wire
			turn.wireFrom = wireFrom
			retryBody := map[string]interface{}{
				"content":   turn.promptBody["content"],
				"prompt_id": d.promptIDFor(turn, turn.orbitTurnID),
			}
			d.sendPromptAsync(turn, turn.orbitTurnID, retryBody)
			return
		}
	}

	// If a steer HTTP call is concurrently in flight, wait for it to resolve before closing
	// the Orbit turn so we never race ahead of a continuation handoff.
	if turn.steersInFlight > 0 && !turn.interrupted {
		turn.deferredEnd = ended
		return
	}

	d.finishTurn(ended, "")
}

func (d *kimiServerDriver) finishTurn(ended *kimiServerTurnEnd, directErr string) {
	d.finishTurnClassified(ended, directErr, "", engineFailure{})
}

// finishTurnCoded is finishTurn with the code a direct failure was decided with (failure_code.go), sent on the turn's
// completion and its ERROR event when the turn fails.
func (d *kimiServerDriver) finishTurnCoded(ended *kimiServerTurnEnd, directErr, directCode string) {
	d.finishTurnClassified(ended, directErr, directCode, engineFailure{})
}

func (d *kimiServerDriver) finishTurnClassified(ended *kimiServerTurnEnd, directErr, directCode string, directClassified engineFailure) {
	turn := d.turn
	if turn == nil {
		return
	}
	turn.finishing = true
	if turn.handoff != nil {
		turn.handoff.release()
	}
	turn.closeUnsent()
	turn.cancelAllInteractions()
	if d.stopTimer != nil {
		d.stopTimer.Stop()
		d.stopTimer = nil
	}

	if turn.interrupted {
		if n := d.cut.end(); n > 0 {
			logln("kimi:", d.job.SessionID, "— ended", n, "process tree(s) the stopped turn left running")
		}
	}

	status, subtype := stSucceeded, "completed"
	resultText := strings.TrimSpace(turn.text.String())
	numTurns := 1
	if turn.unanswered {
		numTurns = 0
	}
	var errorText, failureCode string
	var classified engineFailure

	switch {
	case turn.interrupted:
		status, subtype = stInterrupted, "interrupted"
	case directErr != "":
		status, subtype = stFailed, "error"
		errorText, failureCode = directErr, directCode
		resultText = directErr
		if directClassified.Kind != "" {
			classified = directClassified
		} else {
			_, classified = kimiServerTurnFailure(nil, directErr)
		}
	case ended != nil:
		switch ended.outcome {
		case "interrupted":
			status, subtype = stInterrupted, "interrupted"
		case "failed":
			status, subtype = stFailed, "error"
			errorText, classified = kimiServerTurnFailure(ended.err, "")
		default:
			if ended.endReason == "user_cancelled" || ended.endReason == "aborted" {
				status, subtype = stInterrupted, "interrupted"
			} else if ended.endReason == "filtered" || ended.endReason == "blocked" {
				status, subtype = stFailed, "refusal"
				errorText = kimiRefused + " (" + ended.endReason + ")"
				classified = engineFailure{Kind: failureRequestRefused, Scope: failureScopeRequest}
			}
		}
	}

	var admission *bool
	if status == stFailed {
		admission = turnAdmission(!turn.saidNothing(), nil, 0)
	}

	turn.flushThought(d.observed)
	turn.flushText(d.observed)
	d.compaction.clearIfActive()
	if errorText != "" {
		d.emit(evError, errorEvent(errorText, failureCode))
	}

	if turn.steerStandalone {
		d.turn = nil
		d.setTurn("")
		return
	}

	d.emit(evTurnEnd, kimiTurnEndPayload(d.gauge, subtype, numTurns, d.job))
	liveFiles, livePatches := liveDiff(d.job.WT)
	liveBaseSha := d.job.WT.baseSha()
	if err := d.completeTurn(TurnCompleteRequest{
		TurnID:           turn.orbitTurnID,
		Status:           status,
		Result:           resultText,
		Error:            errorText,
		Subtype:          subtype,
		NumTurns:         numTurns,
		RuntimeSessionID: d.sessionID,
		IsolationStatus:  d.job.IsolationStatus,
		ChangedFiles:     liveFiles,
		ChangedDiff:      livePatches,
		BaseSha:          liveBaseSha,
		WorktreeDirty:    worktreeIsDirty(d.job.WT),
		BranchSha:        effectiveBranchSha(d.job.WT),
		BranchCommits:    branchCommits(d.job.WT),
		BranchMerged:     branchMergedInto(d.job.WT),
		WorktreeBranch:   currentBranch(d.job.WT),
	}.withFailure(classified, admission).withFailureCode(failureCode)); err != nil {
		logln("turn-complete failed for", d.job.SessionID+":", err)
	}
	d.inbox.clearInflight(turn.orbitTurnID)
	d.turn = nil
	d.setTurn("")
}

func (d *kimiServerDriver) interrupt(resp *RunInboxResponse) {
	stopBackgroundWorkForTurn(d.bg, resp)
	if d.inbox.stoppedShellTurn(resp) && d.turn == nil {
		return
	}
	d.emit(evInterrupt, map[string]interface{}{})
	var post *kimiServerPromptPost
	if d.turn != nil && !d.turn.interrupted {
		post = d.turn.post
		d.cut = listTurnCommands(d.client.cmd, d.shellCalls.openSince())
		d.turn.interrupted = true
		d.turn.closeUnsent()
		d.turn.cancelAllInteractions()
		if d.stopTimer == nil {
			d.stopTimer = time.NewTimer(kimiServerInterruptGrace)
		}
	}
	sessionID := d.sessionID
	client := d.client
	if client != nil && sessionID != "" {
		client.wg.Add(1)
		go func() {
			defer client.wg.Done()
			// A prompt Kimi queued behind a turn of its own is not what :cancel ends: Kimi's
			// cancelActiveTurn aborts its loop with continue: hasUserContinuation, so the queued
			// prompt would run next and answer into the stopped turn. Withdraw it first with
			// kap-server's POST .../prompts/{prompt_id}:abort (abortPromptAction: a queued prompt
			// leaves the queue, the running one is cancelled), once its own POST has answered so
			// the abort cannot overtake it; then :cancel whatever turn is still active.
			if post != nil {
				select {
				case <-post.done:
				case <-d.ctx.Done():
					return
				}
				if post.accepted && post.id != "" {
					path := "/api/v1/sessions/" + url.PathEscape(sessionID) + "/prompts/" + url.PathEscape(post.id) + ":abort"
					if _, err := client.doJSON(d.ctx, http.MethodPost, path, map[string]interface{}{}, kimiCancelWriteTimeout); err != nil {
						logln("kimi server prompt :abort failed for", d.job.SessionID+":", err)
					}
				}
			}
			path := "/api/v1/sessions/" + url.PathEscape(sessionID) + ":cancel"
			if _, err := client.doJSON(d.ctx, http.MethodPost, path, map[string]interface{}{}, kimiCancelWriteTimeout); err != nil {
				logln("kimi server :cancel failed for", d.job.SessionID+":", err)
			}
		}()
	}
}

func runKimiServerSessionProcess(ctx context.Context, shutdownCtx context.Context, t *Transport, job *ClaimedSession, leaseGeneration, execDir, scratchDir string, emit emitFn, emitFor emitTurnFn, setTurn func(string), _ bool, bg *bgTailer, completeTurn turnCompleter, waitTurnPermit turnPermitWaiter, onLeaseLost leaseLossHandler) (string, bool, bool) {
	setTurn("")
	if err := guardKimiProjectMCP(execDir); err != nil {
		emit(evError, errorEvent(err.Error(), failureCodeWorkDirUnusable))
		return stFailed, true, false
	}
	if msg := kimiToolPolicyError(job.Agent); msg != "" {
		emit(evError, map[string]interface{}{"message": msg})
		return stFailed, true, false
	}
	realHome, err := effectiveKimiHome(envWithAgent(job.Agent.Env), execDir)
	if err != nil {
		emit(evError, errorEvent("failed to resolve the Kimi home directory: "+err.Error(), failureCodeEngineStateUnusable))
		return stFailed, true, false
	}
	if err := ensureKimiHomeStores(realHome); err != nil {
		emit(evError, errorEvent("failed to prepare the Kimi home: "+err.Error(), errorCode(err)))
		return stFailed, true, false
	}
	handoff := newSessionHandoff(ctx, t, job, emit)
	if handoff != nil {
		// A reclaim can name a conversation that never took the handoff. Skip its account carry and resume.
		setRuntimeSessionID(job, "")
	}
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
	defer func() { _ = removeKimiHomeOverlay(kimiHome) }()
	if err := writeKimiHomeMCPConfig(kimiHome, kimiServerMCPConfigRecord(job.Agent, orbitCLIExecutable())); err != nil {
		emit(evError, errorEvent("failed to write the Kimi MCP configuration: "+err.Error(), failureCodeEngineStateUnusable))
		return stFailed, true, false
	}

	client, err := startKimiServer(ctx, job, execDir, kimiHome, emit)
	if err != nil {
		emit(evError, errorEvent("failed to spawn kimi server: "+err.Error(), failureCodeEngineStartFailed))
		return stFailed, true, false
	}
	// Closes the process the run ends with: a resume that restarts Kimi (resumeMissingConversation) replaces it.
	defer func() { client.close() }()

	shellCalls := &openShellCalls{tools: kimiShellTools}
	observed := func(eventType string, payload map[string]interface{}) {
		shellCalls.observe(eventType, payload)
		emit(eventType, payload)
	}

	turns := newKimiTurnLedger(realHome, job.RuntimeSessionID)
	d := &kimiServerDriver{
		ctx:            ctx,
		shutdownCtx:    shutdownCtx,
		t:              t,
		job:            job,
		execDir:        execDir,
		scratchDir:     scratchDir,
		realHome:       realHome,
		emit:           emit,
		observed:       observed,
		emitFor:        emitFor,
		setTurn:        setTurn,
		bg:             bg,
		completeTurn:   completeTurn,
		waitTurnPermit: waitTurnPermit,
		onLeaseLost:    onLeaseLost,
		shellCalls:     shellCalls,
		turns:          turns,
		handoff:        handoff,
		gauge:          &kimiUsageGauge{},
		compaction:     newACPUpdateCompactionTracker(emit),
		client:         client,
		promptsSent:    map[string]int{},
		promptErrCh:    make(chan kimiServerPromptErr, 4),
		steerSubmitCh:  make(chan kimiServerSteerReq, 8),
		steerDoneCh:    make(chan kimiServerSteerOutcome, 8),
	}

	sessionID, err := d.startOrResumeSession(ctx)
	if err != nil && job.RuntimeSessionID != "" && kimiServerSessionMissing(err) {
		sessionID, err = d.resumeMissingConversation(ctx, err, func() (*kimiServerClient, error) {
			return startKimiServer(ctx, job, execDir, kimiHome, emit)
		})
		client = d.client
	}
	if err != nil {
		if job.RuntimeSessionID != "" {
			logln("kimi could not resume conversation", job.RuntimeSessionID, "for", job.SessionID+", before its first turn:", err)
		} else {
			logln("kimi could not start a conversation for", job.SessionID+", before its first turn:", err)
		}
		emit(evError, startFailureEvent(kimiServerAuthMessage(err), kimiServerSignedOut(err)))
		return stFailed, true, false
	}
	d.sessionID = sessionID
	turns.setSession(sessionID)
	setRuntimeSessionID(job, sessionID)
	d.instructions = newKimiInstructionLedger(realHome, sessionID)
	writeKimiSessionMeta(scratchDir, job, execDir)

	// A conversation Kimi cannot open has no event stream to subscribe to: the run only waits for its next message.
	if d.unopened == "" {
		if err := client.subscribe(ctx, sessionID); err != nil {
			emit(evError, map[string]interface{}{"message": "failed to subscribe to Kimi session: " + err.Error()})
			return stFailed, true, false
		}
	}

	emit(evSystem, map[string]interface{}{
		"subtype":   "init",
		"sessionId": sessionID,
		"provider":  providerKimi,
		"runtime":   "server",
	})

	subRelay := startKimiSubRelay(ctx, kimiSessionDirIn(realHome, sessionID), scratchDir, emit)
	defer subRelay.stop()
	defer d.compaction.clearIfActive()

	pollCtx, pollCancel := context.WithCancel(ctx)
	defer pollCancel()
	inbox := newInboxPoller(t, job.SessionID, leaseGeneration)
	inbox.holdTurns(waitTurnPermit, job, completeTurn)
	defer inbox.close()
	d.inbox = inbox

	inboxCh := make(chan *RunInboxResponse, 8)
	client.wg.Add(1)
	go func() {
		defer client.wg.Done()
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

	// Serialized steer preparation worker so attachment fetches never block the event loop
	// and multiple steers preserve strict FIFO order.
	steerRawCh := make(chan *RunInboxResponse, 16)
	client.wg.Add(1)
	go func() {
		defer client.wg.Done()
		for {
			select {
			case <-pollCtx.Done():
				return
			case resp := <-steerRawCh:
				prepared := prepareKimiServerPrompt(pollCtx, t, job, resp, nil, nil)
				emitAttachmentFailureNotice(d.emit, prepared.failed)
				done := make(chan struct{})
				select {
				case d.steerSubmitCh <- kimiServerSteerReq{resp: resp, prepared: prepared, done: done}:
				case <-pollCtx.Done():
					return
				}
				select {
				case <-done:
				case <-pollCtx.Done():
					return
				}
			}
		}
	}()

	shutdownDone := shutdownCtx.Done()
	for {
		var stopTimerCh <-chan time.Time
		if d.stopTimer != nil {
			stopTimerCh = d.stopTimer.C
		}
		select {
		case <-ctx.Done():
			if d.turn != nil {
				d.turn.cancelAllInteractions()
			}
			return stCancelled, true, false

		case <-shutdownDone:
			if !d.draining {
				d.draining = true
				shutdownDone = nil
				pollCancel()
				d.drainTimer = time.After(stopDrainBudget(shutdownCtx, shutdownDrainTimeout))
				if d.turn == nil {
					return stCancelled, true, false
				}
			}

		case <-d.drainTimer:
			emit(evInterrupt, stopInterruptPayload(shutdownCtx))
			if d.turn != nil {
				d.turn.cancelAllInteractions()
			}
			return stCancelled, true, false

		case <-stopTimerCh:
			d.stopTimer = nil
			if d.turn != nil && d.turn.interrupted {
				d.finishTurn(nil, "")
				return stCancelled, false, true
			}

		case <-client.done:
			d.drainWSEvents()
			if ctx.Err() != nil || shutdownCtx.Err() != nil {
				return stCancelled, true, false
			}
			switch {
			case d.turn == nil:
				logln("kimi server lost for", d.job.SessionID+", between turns:", client.lostMessage())
			case d.turn.interrupted:
				d.finishTurn(nil, "")
			default:
				msg := client.lostMessage()
				logln("kimi server lost for", d.job.SessionID+", turn", d.turn.orbitTurnID+":", msg)
				// lostMessage waited for the exit: a server that exited under the turn is ENGINE_EXITED. A connection
				// that ended while the process kept running names no code.
				code := ""
				if client.hasExited() {
					code = failureCodeEngineExited
				}
				d.finishTurnCoded(nil, msg, code)
			}
			return stFailed, false, false

		case ev := <-client.events:
			d.handleWSEvent(ev)
			if d.draining && d.turn == nil {
				return stCancelled, true, false
			}

		case perr := <-d.promptErrCh:
			if perr.err != nil {
				select {
				case <-client.done:
					continue // the server is lost: the case above ends the turn and says why
				default:
				}
			}
			if d.turn != nil && d.turn.orbitTurnID == perr.orbitTurnID {
				if perr.cancelled {
					d.turn.interrupted = true
					d.finishTurn(nil, "")
				} else if isKimiPromptConflict(perr.err) {
					d.handlePromptConflict(perr.err)
				} else if perr.unanswered && !d.turn.startedClosed {
					logln("kimi prompt timed out after", kimiServerPromptBudget, "for", job.SessionID+", turn", perr.orbitTurnID+": no answer and no sign of its turn; stopping kimi server:", perr.err)
					d.turn.unanswered = true
					d.finishTurnCoded(nil, fmt.Sprintf("Kimi Code did not answer this message for %s and showed no sign of running it, so Orbit stopped Kimi Code. Nothing ran for this message.", kimiServerPromptBudget), failureCodeEngineProtocol)
					return stFailed, false, false // the deferred client.close stops the process
				} else if perr.unanswered {
					// Its turn opened just as the last wait ran out: Kimi took the prompt, and the turn goes on.
					logln("kimi took the prompt for", job.SessionID+", turn", perr.orbitTurnID, "as its last wait ran out; its turn is running")
				} else if isKimiTooLargeError(perr.err) {
					d.turn.unanswered = true
					msg := perr.err.Error()
					d.finishTurnClassified(nil, msg, "", engineFailure{
						Kind:  failureRequestRefused,
						Scope: failureScopeRequest,
						Said:  msg,
						Text:  msg,
					})
				} else if d.turn.hasPathImages && !d.turn.retriedImagePaths && kimiServerRejectedImagePath(perr.err) {
					d.turn.retriedImagePaths = true
					d.turn.promptBody = map[string]interface{}{
						"content":   d.turn.fallbackContent,
						"prompt_id": d.promptIDFor(d.turn, d.turn.orbitTurnID),
					}
					if _, sizeErr := checkKimiPromptSize(d.turn.promptBody); sizeErr != nil {
						d.turn.unanswered = true
						msg := sizeErr.Error()
						d.finishTurnClassified(nil, msg, "", engineFailure{
							Kind:  failureRequestRefused,
							Scope: failureScopeRequest,
							Said:  msg,
							Text:  msg,
						})
					} else {
						d.sendPromptAsync(d.turn, d.turn.orbitTurnID, d.turn.promptBody)
					}
				} else if perr.err != nil {
					if errors.Is(perr.err, context.DeadlineExceeded) {
						logln("kimi prompt timed out after", kimiServerPromptTimeout, "for", job.SessionID+", turn", perr.orbitTurnID+":", perr.err)
					} else {
						logln("kimi prompt failed for", job.SessionID+", turn", perr.orbitTurnID+":", perr.err)
					}
					var classified engineFailure
					if kimiServerSignedOut(perr.err) {
						classified.Kind = failureCredentialRefused
					}
					d.finishTurnClassified(nil, kimiServerAuthMessage(perr.err), "", classified)
				}
			} else if perr.err != nil {
				logln("kimi prompt error for turn", perr.orbitTurnID, "of", job.SessionID, "after it ended, ignored:", perr.err)
			}
			if d.draining && d.turn == nil {
				return stCancelled, true, false
			}

		case sub := <-d.steerSubmitCh:
			d.handleSteerSubmit(sub)

		case out := <-d.steerDoneCh:
			d.handleSteerDone(out)
			if d.draining && d.turn == nil {
				return stCancelled, true, false
			}

		case resp := <-inboxCh:
			if d.draining || resp == nil || inbox.stale(resp) {
				continue
			}
			switch resp.Kind {
			case "steer":
				select {
				case steerRawCh <- resp:
				case <-pollCtx.Done():
				}

			case "message":
				d.startMessageTurn(resp)
				if d.unopened != "" && d.turn == nil {
					return stFailed, false, false
				}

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
						d.pendingShell = append(d.pendingShell,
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
				d.interrupt(resp)

			case "reload":
				applyRuntimeReload(job, resp.Content)
				if applyProviderEnv(job, resp) {
					return stCancelled, false, true
				}
				if err := d.configureSession(ctx, job.Agent); err != nil {
					emit(evError, map[string]interface{}{"message": "failed to reconfigure Kimi session: " + err.Error()})
				} else {
					emit(evSystem, map[string]interface{}{
						"subtype": "resumed", "reason": "config_changed", "runtime": "server",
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
				if d.turn != nil {
					d.turn.cancelAllInteractions()
				}
				return stSucceeded, true, false
			}
		}
	}
}
