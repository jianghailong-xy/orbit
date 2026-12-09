//go:build linux

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"orbit/win-init/internal/mux"
	"orbit/win-init/internal/winpath"
	"orbit/win-init/internal/wire"
)

// PID 1's control socket (§6). Every ctl verb is one SEQPACKET connection to /scratch/run/control.sock (0600). The
// first packet is a wire.Request as JSON. After it every packet is one kind byte and its payload, as in sandbox-init:
// 0 stdin (an empty one ends it), 1 stdout, 2 stderr, and 3 a wire.Control as JSON.

const (
	maxPacket  = wire.MaxOpenPayload // the request, or one kind byte and at most 64 KiB of data
	stdinChunk = 32 << 10
	maxDiag    = 64 << 10 // the stderr one copy passes on: a bounded diagnostic
	maxText    = 2 << 10  // the longest agent message a client sees
	maxSafe    = 1<<53 - 1
)

var errOversized = errors.New("a control packet over the limit")

// readPacket reads one packet into buf, which holds maxPacket+1 bytes. A packet that did not fit is an error, never
// a shorter one.
func readPacket(c *net.UnixConn, buf []byte) ([]byte, error) {
	n, _, flags, _, err := c.ReadMsgUnix(buf, nil)
	if err != nil {
		return nil, err
	}
	if flags&syscall.MSG_TRUNC != 0 || n > maxPacket {
		return nil, errOversized
	}
	if n == 0 {
		return nil, io.EOF
	}
	return buf[:n], nil
}

func writePacket(c *net.UnixConn, kind byte, p []byte) error {
	b := make([]byte, 1+len(p))
	b[0] = kind
	copy(b[1:], p)
	_, err := c.Write(b)
	return err
}

// encode is JSON without HTML escaping, so that a command's < > and & stay one byte each.
func encode(v any) []byte {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	_ = e.Encode(v)
	return bytes.TrimSuffix(b.Bytes(), []byte("\n"))
}

func writeControl(c *net.UnixConn, m wire.Control) error {
	return writePacket(c, wire.KindControl, encode(m))
}

func writeError(c *net.UnixConn, msg string) error { return writeControl(c, wire.Control{Error: msg}) }

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }

func exitWith(code int) wire.Control {
	return wire.Control{Exit: &wire.Ended{Code: &code, At: now()}}
}

// checkRequest is §4's argument rules, checked again where they take effect.
func checkRequest(r wire.Request) error {
	switch r.Op {
	case "status", "screenshot":
	case "reset":
		if !wire.ValidResetID(r.Reset) {
			return errors.New("A reset ID is 32 lowercase hex digits.")
		}
	case "run": // no argv is an interactive pwsh in C:\work on a ConPTY, which the agent starts
		if r.Cwd != "" {
			return winpath.Check(r.Cwd)
		}
	case "attach", "kill":
		if !wire.ValidID(r.ID) {
			return errors.New("A command ID is 16 lowercase hex digits.")
		}
		if r.Offset < 0 || r.Offset > maxSafe {
			return errors.New("An offset is a whole number of bytes.")
		}
	case "tar-in", "tar-out":
		return winpath.Check(r.Path)
	default:
		return fmt.Errorf("There is no operation %q.", r.Op)
	}
	return nil
}

func (s *supervisor) serveControl(l *net.UnixListener) {
	for {
		c, err := l.AcceptUnix()
		if err != nil {
			return
		}
		go s.handle(c)
	}
}

func (s *supervisor) handle(c *net.UnixConn) {
	defer c.Close()
	buf := make([]byte, maxPacket+1)
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	b, err := readPacket(c, buf)
	if err != nil {
		return
	}
	_ = c.SetReadDeadline(time.Time{})
	var req wire.Request
	if err := json.Unmarshal(b, &req); err != nil {
		_ = writeError(c, "The request is not valid JSON.")
		return
	}
	if err := checkRequest(req); err != nil {
		_ = writeError(c, err.Error())
		return
	}
	switch req.Op {
	case "status":
		_ = writeControl(c, wire.Control{Status: encode(s.status())})
	case "screenshot":
		png, err := s.screenshot()
		if err != nil {
			_ = writeError(c, err.Error())
			return
		}
		for len(png) > 0 {
			n := min(len(png), wire.MaxDataPayload)
			if writePacket(c, wire.KindStdout, png[:n]) != nil {
				return
			}
			png = png[n:]
		}
		_ = writeControl(c, exitWith(0))
	case "reset":
		r, err := s.reset(req.Reset)
		if err == nil {
			select {
			case <-r.done:
				err = r.err
			case <-s.ctx.Done():
				err = errors.New("The sandbox is stopping.")
			}
		}
		if err != nil {
			var f *failure
			if errors.As(err, &f) {
				err = f
			}
			_ = writeError(c, err.Error())
			return
		}
		_ = writeControl(c, exitWith(0))
	default:
		req.Reset = ""
		s.relay(c, buf, req)
	}
}

// relayCall is one call the agent serves: run, attach, kill, tar-in or tar-out.
type relayCall struct {
	s       *supervisor
	c       *net.UnixConn
	st      *mux.Stream
	link    *agentLink
	req     wire.Request
	gen     int
	started bool
	offset  int64 // run and attach: where the client's next record starts
	diag    int   // copies: the stderr passed on
}

func (rc *relayCall) records() bool { return rc.req.Op == "run" || rc.req.Op == "attach" }

// relay passes the client's stdin and resizes to the agent and the agent's answer back, screened, until the call
// ends, the client goes, or the machine is fenced.
func (s *supervisor) relay(c *net.UnixConn, buf []byte, req wire.Request) {
	access, m, gen, err := s.acquire()
	if err != nil {
		_ = writeError(c, err.Error())
		return
	}
	if req.Op == "attach" || req.Op == "kill" {
		if g, ok := s.generationOf(req.ID); ok && g != gen {
			replaced(c, req, wire.KilledReset)
			return
		}
	}
	st, err := m.link.open(req)
	if err != nil {
		switch {
		case errors.Is(err, mux.ErrTooMany):
			err = errors.New("Too many calls are open on the Windows machine at once.")
		case strings.Contains(err.Error(), "over the limit"):
			err = errors.New("The command and its environment are too long.")
		}
		_ = writeError(c, err.Error())
		return
	}
	rc := &relayCall{s: s, c: c, st: st, link: m.link, req: req, gen: gen, offset: req.Offset}
	ctx, cancel := context.WithCancel(access)
	defer cancel()
	gone := make(chan struct{})
	go func() {
		defer close(gone)
		rc.fromClient(ctx, buf)
	}()
	go func() {
		select {
		case <-gone:
			cancel()
		case <-ctx.Done():
		}
	}()
	for {
		ev, err := st.Recv(ctx)
		if err != nil {
			break
		}
		if rc.forward(ev) {
			return
		}
	}
	if cause := context.Cause(access); cause != nil {
		kind := wire.KilledSandboxStop
		var f fenced
		if errors.As(cause, &f) {
			kind = f.kind
		}
		rc.fence(kind)
	}
	// The client went, the machine was fenced, or the channel failed (and the watchdog ends the machine). The agent
	// detaches from a command, which runs on for a later attach.
	st.Close()
}

// fromClient passes the client's stdin and resizes to the agent until the client goes.
func (rc *relayCall) fromClient(ctx context.Context, buf []byte) {
	for {
		p, err := readPacket(rc.c, buf)
		if err != nil {
			return
		}
		switch p[0] {
		case wire.KindStdin:
			if rc.records() || rc.req.Op == "tar-in" {
				if rc.st.Write(ctx, wire.KindStdin, p[1:]) != nil {
					return
				}
			}
		case wire.KindControl:
			var m wire.Control
			if rc.records() && json.Unmarshal(p[1:], &m) == nil && m.Resize != nil {
				_ = rc.st.Send(wire.Control{Resize: m.Resize})
			}
		}
	}
}

// forward passes one of the agent's events to the client, screened. It reports whether the call is over.
func (rc *relayCall) forward(ev mux.Event) bool {
	if ev.Kind == wire.KindControl {
		m, err := rc.screen(ev.Control)
		if err != nil {
			rc.link.fail(&mux.ProtocolError{Msg: fmt.Sprintf("%v on stream %d", err, rc.st.ID())})
			return true
		}
		if m == nil {
			return ev.Control.Final()
		}
		if m.Started != nil {
			rc.started = true
			rc.offset = m.Started.Offset
			rc.s.remember(m.Started.ID, rc.gen)
		}
		if writeControl(rc.c, *m) != nil {
			rc.st.Close()
			return true
		}
		return m.Final()
	}
	data := ev.Data
	switch {
	case ev.Kind == wire.KindStdin:
		rc.link.fail(&mux.ProtocolError{Msg: fmt.Sprintf("stdin data from the agent on stream %d", rc.st.ID())})
		return true
	case rc.records():
		if !rc.started || len(data) > wire.MaxRecord {
			rc.link.fail(&mux.ProtocolError{Msg: fmt.Sprintf("a record of %d bytes on stream %d out of turn", len(data), rc.st.ID())})
			return true
		}
		rc.offset += int64(wire.RecordHeader + len(data))
	case rc.req.Op == "kill":
		return false
	case ev.Kind == wire.KindStderr:
		room := maxDiag - rc.diag
		if room <= 0 {
			return false
		}
		if len(data) > room {
			data = data[:room]
		}
		rc.diag += len(data)
	case rc.req.Op != "tar-out":
		return false // tar-in writes no stdout
	}
	if writePacket(rc.c, ev.Kind, data) != nil {
		rc.st.Close()
		return true
	}
	return false
}

var endReasons = map[string]bool{"": true, wire.KilledByCtl: true, wire.KilledUnattached: true,
	wire.KilledSandboxStop: true, wire.KilledReset: true}

// screen is what of an agent's control message reaches the client: only what the call may carry, checked. nil is
// nothing (a credit, the agent's closed).
func (rc *relayCall) screen(m wire.Control) (*wire.Control, error) {
	switch {
	case m.Started != nil:
		st := *m.Started
		want := int64(0)
		if rc.req.Op == "attach" {
			want = rc.req.Offset
		}
		if !rc.records() || rc.started || !wire.ValidID(st.ID) || st.Offset != want || (rc.req.Op == "attach" && st.ID != rc.req.ID) {
			return nil, errors.New("a started that does not match its call")
		}
		return &wire.Control{Started: &st}, nil
	case m.Exit != nil:
		e := *m.Exit
		if !endReasons[e.Killed] || e.Signal < 0 || e.Signal > 255 || e.Dropped < 0 || e.Offset < 0 {
			return nil, errors.New("a malformed exit")
		}
		if t, err := time.Parse(time.RFC3339Nano, e.At); err != nil || len(e.At) > 40 {
			e.At = now()
		} else {
			e.At = t.UTC().Format(time.RFC3339Nano)
		}
		if rc.records() {
			e.Offset = rc.offset // where the client's records end, whatever the agent claims
		}
		return &wire.Control{Exit: &e}, nil
	case m.Error != "":
		return &wire.Control{Error: clip(m.Error)}, nil
	case m.Kill != nil:
		if rc.req.Op != "kill" || m.Kill.Processes < 0 || m.Kill.Left < 0 {
			return nil, errors.New("an unexpected kill reply")
		}
		k := *m.Kill
		return &wire.Control{Kill: &k}, nil
	}
	return nil, nil
}

// clip is an agent's text as a client sees it: valid UTF-8 of at most maxText bytes.
func clip(s string) string {
	s = strings.ToValidUTF8(s, "?")
	if len(s) <= maxText {
		return s
	}
	s = s[:maxText]
	for !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s + "…"
}

// fence ends the call for the client when the machine is reset or stopped under it.
func (rc *relayCall) fence(kind string) {
	_ = rc.c.SetWriteDeadline(time.Now().Add(5 * time.Second))
	switch {
	case rc.req.Op == "run" && !rc.started:
		_ = writeError(rc.c, "The Windows machine was reset or stopped before the command started.")
	case rc.req.Op == "attach" && !rc.started, rc.req.Op == "kill":
		replaced(rc.c, rc.req, kind)
	default:
		_ = writeControl(rc.c, wire.Control{Exit: &wire.Ended{Killed: kind, At: now(), Offset: rc.offset}})
	}
}

// replaced answers a call for a command whose machine a reset or a stop has ended: the command ended with it.
func replaced(c *net.UnixConn, req wire.Request, kind string) {
	if req.Op == "kill" {
		_ = writeControl(c, wire.Control{Kill: &wire.Killed{}})
		return
	}
	if writeControl(c, wire.Control{Started: &wire.Started{ID: req.ID, Offset: req.Offset}}) == nil {
		_ = writeControl(c, wire.Control{Exit: &wire.Ended{Killed: kind, At: now(), Offset: req.Offset}})
	}
}
