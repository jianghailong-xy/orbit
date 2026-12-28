//go:build linux

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"
	"unicode/utf8"

	"orbit/vm-init/internal/agentlink"
	"orbit/vm-init/internal/ctl"
	"orbit/vm-init/internal/mux"
	"orbit/vm-init/internal/wire"
)

const (
	maxDiag = 64 << 10 // the stderr one copy passes on: a bounded diagnostic
	maxText = 2 << 10  // the longest agent message a client sees
)

func writeControl(c *net.UnixConn, m wire.Control) error {
	return ctl.WritePacket(c, wire.KindControl, ctl.Encode(m))
}

func writeError(c *net.UnixConn, msg string) error { return writeControl(c, wire.Control{Error: msg}) }

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }

func exitWith(code int) wire.Control {
	return wire.Control{Exit: &wire.Ended{Code: &code, At: now()}}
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
	buf := make([]byte, ctl.MaxPacket+1)
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	b, err := ctl.ReadPacket(c, buf)
	if err != nil {
		return
	}
	_ = c.SetReadDeadline(time.Time{})
	var req wire.Request
	if err := json.Unmarshal(b, &req); err != nil {
		_ = writeError(c, "The request is not valid JSON.")
		return
	}
	if err := ctl.CheckRequest(req); err != nil {
		_ = writeError(c, err.Error())
		return
	}
	switch req.Op {
	case "status":
		_ = writeControl(c, wire.Control{Status: ctl.Encode(s.status())})
	case "screenshot":
		png, err := s.screenshot()
		if err != nil {
			_ = writeError(c, err.Error())
			return
		}
		for len(png) > 0 {
			n := min(len(png), wire.MaxDataPayload)
			if ctl.WritePacket(c, wire.KindStdout, png[:n]) != nil {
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
	link    *agentlink.Link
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
	st, err := m.link.Open(req)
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
		p, err := ctl.ReadPacket(rc.c, buf)
		if err != nil {
			return
		}
		switch p[0] {
		case wire.KindStdin:
			if rc.records() || rc.req.Op == "tar-in" {
				// It fails when the call has ended, whose exit record is still to go out: only the client's going ends
				// the call here.
				_ = rc.st.Write(ctx, wire.KindStdin, p[1:])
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
			rc.link.Fail(&mux.ProtocolError{Msg: fmt.Sprintf("%v on stream %d", err, rc.st.ID())})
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
		rc.link.Fail(&mux.ProtocolError{Msg: fmt.Sprintf("stdin data from the agent on stream %d", rc.st.ID())})
		return true
	case rc.records():
		if !rc.started || len(data) > wire.MaxRecord {
			rc.link.Fail(&mux.ProtocolError{Msg: fmt.Sprintf("a record of %d bytes on stream %d out of turn", len(data), rc.st.ID())})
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
	if ctl.WritePacket(rc.c, ev.Kind, data) != nil {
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
