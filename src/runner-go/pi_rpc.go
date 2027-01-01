package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// The resident `pi --mode rpc` process (docs/pi-runtime-contract.md §2.2): strict LF-delimited JSON lines on
// stdin and stdout. Commands carry an id their response echoes; everything else PI writes is an event, or an
// extension_ui_request: a dialog (select, confirm, input, editor) that blocks its caller until it is answered,
// or a fire-and-forget call (setStatus, notify, ...). orbit-gate.ts reaches the runner through both.

const (
	// How long orbit-gate.ts has to report itself loaded and answer its ping before PI is ended (§3.2).
	piHandshakeTimeout = 60 * time.Second
	// How long a closed stdin has to end PI before its process tree is ended.
	piExitGrace = 3 * time.Second
	// The most of PI's stderr kept for a failure's message.
	piStderrTailBytes = 4096
)

var errPiClosed = errors.New("Pi RPC transport closed")

// piProcess is one PI process to start.
type piProcess struct {
	node string
	args []string
	env  []string
	cwd  string
	// sessionID is the Orbit session the process runs for (startSessionEngine); "" for a runner probe.
	sessionID string
	// secrets are masked out of every diagnostic PI writes.
	secrets []string
}

// piDialog is a blocking extension UI request: PI's caller waits until it is answered.
type piDialog struct {
	ID      string
	Method  string
	Title   string
	Options []string
}

// piCommandError is a command PI answered with success:false.
type piCommandError struct {
	Command string
	Message string
}

func (e *piCommandError) Error() string {
	return "Pi " + e.Command + " failed: " + e.Message
}

type piReply struct {
	msg map[string]interface{}
	err error
}

type piClient struct {
	cmd    *exec.Cmd
	cancel context.CancelFunc
	stdin  io.WriteCloser

	writeMu sync.Mutex
	mu      sync.Mutex
	seq     int
	pending map[string]chan piReply
	dialogs map[string]bool
	err     error
	done    chan struct{}
	once    sync.Once
	wg      sync.WaitGroup

	stderrMu sync.Mutex
	stderr   []byte
	secrets  []string

	// onEvent sees every event and fire-and-forget UI call, in wire order, on the reader goroutine.
	onEvent func(map[string]interface{})
	// onDialog is handed every dialog on the reader goroutine; it must not block. nil cancels each one.
	onDialog func(piDialog)

	gateStatus chan string
	pong       chan string
}

// startPiRPC starts PI. onEvent and onDialog are fixed before the reader starts, so no line is missed.
func startPiRPC(ctx context.Context, proc piProcess, onEvent func(map[string]interface{}), onDialog func(piDialog)) (*piClient, error) {
	procCtx, cancel := context.WithCancel(ctx)
	cmd := exec.CommandContext(procCtx, proc.node, proc.args...)
	configureSessionProcessTree(cmd)
	cmd.Dir, cmd.Env = proc.cwd, proc.env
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
	if err := startSessionEngine(cmd, proc.sessionID); err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		_ = stderr.Close()
		cancel()
		return nil, err
	}
	c := &piClient{cmd: cmd, cancel: cancel, stdin: stdin, pending: map[string]chan piReply{}, dialogs: map[string]bool{},
		done: make(chan struct{}), secrets: proc.secrets, onEvent: onEvent, onDialog: onDialog,
		gateStatus: make(chan string, 1), pong: make(chan string, 1)}
	c.wg.Add(2)
	go func() { defer c.wg.Done(); c.readLoop(stdout) }()
	go func() { defer c.wg.Done(); c.stderrLoop(stderr) }()
	return c, nil
}

func (c *piClient) readLoop(r io.Reader) {
	br := bufio.NewReaderSize(r, 64*1024)
	for {
		line, err := br.ReadBytes('\n')
		// Records end at LF only; a CR before it is not part of the record (§2.2).
		if line = bytes.TrimSuffix(bytes.TrimSuffix(line, []byte("\n")), []byte("\r")); len(bytes.TrimSpace(line)) > 0 {
			c.handleLine(line)
		}
		if err != nil {
			if err == io.EOF {
				// Pi speaks to nobody but Orbit here: it closes its output by exiting.
				err = withErrorCode(failureCodeEngineExited, errPiClosed)
			}
			c.fail(err)
			return
		}
	}
}

func (c *piClient) handleLine(line []byte) {
	var msg map[string]interface{}
	if err := json.Unmarshal(line, &msg); err != nil || msg == nil {
		logln("pi: stdout line is not JSON:", c.redact(clipRunes(string(line), 200)))
		return
	}
	switch firstString(msg, "type") {
	case "response":
		id := asString(msg["id"])
		c.mu.Lock()
		ch := c.pending[id]
		delete(c.pending, id)
		c.mu.Unlock()
		if ch != nil {
			ch <- piReply{msg: msg}
			return
		}
		// An answer to no command of the runner's: a line PI could not parse (command "parse").
		logln("pi: uncorrelated response:", c.redact(clipRunes(string(line), 300)))
	case "extension_ui_request":
		method := firstString(msg, "method")
		switch method {
		case "select", "confirm", "input", "editor":
			d := piDialog{ID: asString(msg["id"]), Method: method, Title: firstString(msg, "title"), Options: stringSlice(msg["options"])}
			c.mu.Lock()
			c.dialogs[d.ID] = true
			c.mu.Unlock()
			if c.onDialog == nil {
				_ = c.cancelDialog(d.ID)
				return
			}
			c.onDialog(d)
			return
		case "setStatus":
			if firstString(msg, "statusKey") == "orbit-gate" {
				select {
				case c.gateStatus <- firstString(msg, "statusText"):
				default:
				}
			}
		case "notify":
			if nonce, ok := strings.CutPrefix(firstString(msg, "message"), "ORBIT_GATE_PONG:"); ok {
				select {
				case c.pong <- nonce:
				default:
				}
			}
		}
		if c.onEvent != nil {
			c.onEvent(msg)
		}
	default:
		if c.onEvent != nil {
			c.onEvent(msg)
		}
	}
}

func (c *piClient) stderrLoop(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		text := c.redact(stripANSI(sc.Text()))
		c.stderrMu.Lock()
		c.stderr = append(c.stderr, text...)
		c.stderr = append(c.stderr, '\n')
		if over := len(c.stderr) - piStderrTailBytes; over > 0 {
			c.stderr = append([]byte(nil), c.stderr[over:]...)
		}
		c.stderrMu.Unlock()
		logln("pi stderr:", text)
	}
}

// stderrTail is the end of what PI wrote to stderr, for a failure's message.
func (c *piClient) stderrTail() string {
	c.stderrMu.Lock()
	defer c.stderrMu.Unlock()
	return strings.TrimSpace(string(c.stderr))
}

func (c *piClient) redact(text string) string {
	for _, secret := range c.secrets {
		if secret != "" {
			text = strings.ReplaceAll(text, secret, "[redacted]")
		}
	}
	return dshSecretPattern.ReplaceAllString(text, "sk-[redacted]")
}

// fail ends the transport: every waiting call gets err, the process tree is ended.
func (c *piClient) fail(err error) {
	c.once.Do(func() {
		c.mu.Lock()
		c.err = err
		for id, ch := range c.pending {
			ch <- piReply{err: err}
			delete(c.pending, id)
		}
		c.dialogs = map[string]bool{}
		close(c.done)
		c.mu.Unlock()
		_ = c.stdin.Close()
		c.cancel()
	})
}

func (c *piClient) closedErr() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.err != nil {
		return c.err
	}
	return errPiClosed
}

func (c *piClient) write(value map[string]interface{}) error {
	wire, err := json.Marshal(value)
	if err != nil {
		return err
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	select {
	case <-c.done:
		return c.closedErr()
	default:
	}
	if _, err := c.stdin.Write(append(wire, '\n')); err != nil {
		c.fail(fmt.Errorf("write to Pi: %w", err))
		return err
	}
	return nil
}

// call sends one command and waits for its response; a success:false answer is a *piCommandError.
func (c *piClient) call(ctx context.Context, command map[string]interface{}) (map[string]interface{}, error) {
	c.mu.Lock()
	if c.err != nil {
		c.mu.Unlock()
		return nil, c.err
	}
	c.seq++
	id := fmt.Sprintf("orbit-%d", c.seq)
	ch := make(chan piReply, 1)
	c.pending[id] = ch
	c.mu.Unlock()
	wire := make(map[string]interface{}, len(command)+1)
	for k, v := range command {
		wire[k] = v
	}
	wire["id"] = id
	if err := c.write(wire); err != nil {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		return nil, err
	}
	select {
	case reply := <-ch:
		if reply.err != nil {
			return nil, reply.err
		}
		if ok, _ := reply.msg["success"].(bool); !ok {
			return nil, &piCommandError{Command: firstString(command, "type"), Message: c.redact(firstString(reply.msg, "error"))}
		}
		data, _ := reply.msg["data"].(map[string]interface{})
		if data == nil {
			data = map[string]interface{}{}
		}
		return data, nil
	case <-ctx.Done():
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		return nil, ctx.Err()
	}
}

// takeDialog claims a pending dialog for its one answer.
func (c *piClient) takeDialog(id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.dialogs[id] {
		return false
	}
	delete(c.dialogs, id)
	return true
}

// answerDialog answers a select with value; a dialog already answered or cancelled is left alone.
func (c *piClient) answerDialog(id, value string) error {
	if !c.takeDialog(id) {
		return nil
	}
	return c.write(map[string]interface{}{"type": "extension_ui_response", "id": id, "value": value})
}

func (c *piClient) cancelDialog(id string) error {
	if !c.takeDialog(id) {
		return nil
	}
	return c.write(map[string]interface{}{"type": "extension_ui_response", "id": id, "cancelled": true})
}

// cancelDialogs cancels every pending dialog: a gate dialog then denies its tool, and an abort is not held behind
// one (§3.3: abort blocks while a dialog is pending).
func (c *piClient) cancelDialogs() {
	c.mu.Lock()
	ids := make([]string, 0, len(c.dialogs))
	for id := range c.dialogs {
		ids = append(ids, id)
	}
	c.mu.Unlock()
	for _, id := range ids {
		_ = c.cancelDialog(id)
	}
}

func (c *piClient) hasDialogs() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.dialogs) > 0
}

// abort stops the run in progress; PI answers once it has settled.
func (c *piClient) abort(ctx context.Context) error {
	c.cancelDialogs()
	_, err := c.call(ctx, map[string]interface{}{"type": "abort"})
	return err
}

// handshake is the verified load (§3.2): orbit-gate.ts reports itself from session_start, then answers a ping
// carrying this launch's nonce. Without both, PI runs without Orbit's gate and is ended.
func (c *piClient) handshake(ctx context.Context, nonce string) error {
	ctx, cancel := context.WithTimeout(ctx, piHandshakeTimeout)
	defer cancel()
	unverified := func(reason string) error {
		err := errors.New("PI_GATE_UNVERIFIED: " + reason)
		if tail := c.stderrTail(); tail != "" {
			err = fmt.Errorf("%w: %s", err, clipRunes(tail, 600))
		}
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			err = withErrorCode(failureCodeEngineStartTimeout, err)
		}
		c.fail(err)
		return err
	}
	select {
	case text := <-c.gateStatus:
		var status struct {
			Protocol string `json:"protocol"`
			Nonce    string `json:"nonce"`
		}
		if json.Unmarshal([]byte(text), &status) != nil || status.Protocol != piGateProtocol {
			return withErrorCode(failureCodeEngineProtocol, unverified("orbit-gate reported an unknown protocol"))
		}
		// The nonce is what proves the gate read this launch's configuration.
		if status.Nonce != nonce {
			return unverified("orbit-gate reported another launch's nonce")
		}
	case <-c.done:
		return unverified("Pi exited before orbit-gate loaded")
	case <-ctx.Done():
		return unverified("orbit-gate did not report itself loaded")
	}
	data, err := c.call(ctx, map[string]interface{}{"type": "prompt", "message": "/orbit-gate-ping " + nonce})
	if err != nil {
		return unverified("the gate ping failed: " + err.Error())
	}
	if disposition := firstString(data, "disposition"); disposition != "handled" {
		return unverified("the gate ping was not handled by orbit-gate (" + disposition + ")")
	}
	select {
	case got := <-c.pong:
		if got != nonce {
			return unverified("orbit-gate answered another nonce")
		}
	case <-c.done:
		return unverified("Pi exited during the gate ping")
	case <-ctx.Done():
		return unverified("orbit-gate did not answer its ping")
	}
	return nil
}

// dispose ends PI: stdin is closed so it can exit on its own, then its whole process tree is ended.
func (c *piClient) dispose() {
	_ = c.stdin.Close()
	select {
	case <-c.done:
	case <-time.After(piExitGrace):
	}
	c.fail(errors.New("Pi disposed"))
	_ = waitSessionProcessTree(c.cmd)
	c.wg.Wait()
}
