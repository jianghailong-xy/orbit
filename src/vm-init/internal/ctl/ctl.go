//go:build !windows

// Package ctl is the client of a control socket, PID 1's in a Windows sandbox's Pod or orbit-mac-agent's in a macOS
// guest, and the packets both ends speak.
package ctl

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"sync/atomic"
	"syscall"

	"orbit/vm-init/internal/wire"
)

// ctl is what a pods/exec into the Windows Pod runs (§4, §6): one call to PID 1 over its control socket, with the
// exact argv the CONNECT webhook allows.
//
// run and attach speak the Linux records on stdin and stdout (sandbox-init's --frames), and a frames client's stdin
// ending means the client is gone: the command is left running for a later attach. tar-in and tar-out carry the raw
// archive on stdin or stdout. Exit codes are the Linux ones: the command's own code, 125 when PID 1 refused the call,
// and 255 when the call was lost.

const (
	ExitRefused = 125
	ExitLost    = 255
)

// Client is one program's ctl: where its server is and what it accepts.
type Client struct {
	Name   string // what its messages start with
	Server string // what it calls the other end
	Usage  string
	Dial   func() (net.Conn, error)
	Check  func(wire.Request) error // the argument rules
}

// Windows is orbit-win-init's ctl, against PID 1's control socket at addr.
func Windows(addr string) Client {
	return Client{Name: "orbit-win-init", Server: "the supervisor", Usage: winUsage, Check: CheckRequest, Dial: func() (net.Conn, error) {
		return net.DialUnix("unixpacket", nil, &net.UnixAddr{Name: addr, Net: "unixpacket"})
	}}
}

// Mac is orbit-mac-agent's ctl, against the socket of its serve at addr.
func Mac(addr string) Client {
	return Client{Name: "orbit-mac-agent", Server: "the guest agent", Usage: macUsage, Check: CheckMacRequest, Dial: func() (net.Conn, error) {
		c, err := net.Dial("unix", addr)
		if err != nil {
			return nil, err
		}
		return &Stream{c}, nil
	}}
}

const winUsage = `usage:
  orbit-win-init ctl status
  orbit-win-init ctl run --frames              (the first stdin record is the command)
  orbit-win-init ctl attach --frames ID OFFSET
  orbit-win-init ctl kill ID
  orbit-win-init ctl tar-in PATH               (the archive on stdin)
  orbit-win-init ctl tar-out PATH              (the archive on stdout)
  orbit-win-init ctl screenshot                (a PNG on stdout)
  orbit-win-init ctl reset R`

const macUsage = `usage:
  orbit-mac-agent ctl status
  orbit-mac-agent ctl run --frames              (the first stdin record is the command)
  orbit-mac-agent ctl attach --frames ID OFFSET
  orbit-mac-agent ctl kill ID
  orbit-mac-agent ctl tar-in PATH               (the archive on stdin)
  orbit-mac-agent ctl tar-out PATH              (the archive on stdout)
  orbit-mac-agent ctl screenshot                (a PNG on stdout)
  orbit-mac-agent ctl set-time UTC
  orbit-mac-agent ctl check-network             (the targets as JSON on stdin)`

// parse is §4's allowlist: each verb with exactly its arguments. Check turns away the verbs its program lacks.
func (cl Client) parse(args []string) (wire.Request, bool) {
	n := len(args)
	if n == 0 {
		return wire.Request{}, false
	}
	req := wire.Request{Op: args[0]}
	switch {
	case n == 1 && (req.Op == "status" || req.Op == "screenshot"):
	case n == 2 && req.Op == "run" && args[1] == "--frames":
	case n == 4 && req.Op == "attach" && args[1] == "--frames":
		off, ok := decimal(args[3])
		if !ok {
			return req, false
		}
		req.ID, req.Offset = args[2], off
	case n == 2 && req.Op == "kill":
		req.ID = args[1]
	case n == 2 && (req.Op == "tar-in" || req.Op == "tar-out"):
		req.Path = args[1]
	case n == 2 && req.Op == "reset":
		req.Reset = args[1]
	case n == 2 && req.Op == "set-time":
		req.UTC = args[1]
	case n == 1 && req.Op == "check-network":
		req.Network = &wire.NetworkCheck{} // the targets come on stdin
	default:
		return req, false
	}
	if req.Op == "run" {
		return req, true // the command comes in the first stdin record
	}
	return req, cl.Check(req) == nil
}

// Accepts reports whether args is a verb of cl with exactly its arguments.
func (cl Client) Accepts(args []string) bool {
	_, ok := cl.parse(args)
	return ok
}

// decimal is a safe integer written in decimal digits only.
func decimal(s string) (int64, bool) {
	if s == "" || len(s) > 16 {
		return 0, false
	}
	var v int64
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
		v = v*10 + int64(s[i]-'0')
	}
	return v, v <= maxSafe
}

// Main runs one verb against the server.
func (cl Client) Main(args []string, in io.Reader, out, errw io.Writer) int {
	req, ok := cl.parse(args)
	if !ok {
		fmt.Fprintln(errw, cl.Usage)
		return 2
	}
	say := func(msg string) { fmt.Fprintln(errw, cl.Name+": "+msg) }
	frames := req.Op == "run" || req.Op == "attach"
	var fw *frameWriter
	if frames {
		fw = &frameWriter{w: bufio.NewWriterSize(out, 1<<16)}
	}
	if req.Op == "run" {
		var msg string
		req, msg = cl.readRunRequest(in)
		if msg != "" {
			_ = fw.control(wire.Control{Error: msg})
			return ExitRefused
		}
	}
	if req.Op == "check-network" {
		d := json.NewDecoder(io.LimitReader(in, MaxPacket))
		if err := d.Decode(req.Network); err != nil {
			say("the network check's targets are not valid JSON")
			return ExitRefused
		}
	}
	b := Encode(req)
	if len(b) > MaxPacket {
		if frames {
			_ = fw.control(wire.Control{Error: "The command and its environment are too long."})
		} else {
			say("the request is too long")
		}
		return ExitRefused
	}
	c, err := cl.Dial()
	if err != nil {
		say(cl.Server + " is not running: " + err.Error())
		return ExitLost
	}
	defer c.Close()
	if _, err := c.Write(b); err != nil {
		say(err.Error())
		return ExitLost
	}
	if frames {
		return cl.session(c, in, fw, say)
	}
	if req.Op == "tar-in" {
		go sendRaw(c, in)
	}
	return cl.answer(c, req.Op, out, errw, say)
}

// readRunRequest is §7's first record of a run: kind 3, at most 64 KiB, the command.
func (cl Client) readRunRequest(in io.Reader) (wire.Request, string) {
	kind, p, err := wire.ReadRecord(in, wire.MaxRunRequest)
	if err != nil || kind != wire.KindControl {
		return wire.Request{}, "A run starts with its request record."
	}
	var rr wire.RunRequest
	if err := json.Unmarshal(p, &rr); err != nil {
		return wire.Request{}, "The run request is not valid JSON."
	}
	req := wire.Request{Op: "run", Argv: rr.Argv, Cwd: rr.Cwd, Env: rr.Env, Tty: rr.Tty, Rows: rr.Rows, Cols: rr.Cols}
	if (rr.Rows == 0) != (rr.Cols == 0) {
		return req, "A terminal size needs both rows and cols."
	}
	if err := cl.Check(req); err != nil {
		return req, err.Error()
	}
	return req, ""
}

// frameWriter writes Linux records to the client, one at a time, flushed.
type frameWriter struct {
	mu sync.Mutex
	w  *bufio.Writer
}

func (f *frameWriter) record(kind byte, p []byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := wire.WriteRecord(f.w, kind, p); err != nil {
		return err
	}
	return f.w.Flush()
}

func (f *frameWriter) control(m wire.Control) error { return f.record(wire.KindControl, Encode(m)) }

// session is run and attach: PID 1's packets go to the client as records, and once the command has started, the
// client's stdin records and resizes go to the command.
func (cl Client) session(c net.Conn, in io.Reader, fw *frameWriter, say func(string)) int {
	var refused, clientGone atomic.Bool
	started := make(chan struct{})
	go func() {
		<-started // nothing goes to the command before it exists
		msg, ended := relayRecords(c, in)
		if ended {
			return // the client is still there, and the exit record may be too: the reader below goes on to it
		}
		if msg != "" {
			refused.Store(true)
			_ = fw.control(wire.Control{Error: msg})
		}
		clientGone.Store(true)
		c.Close() // the client is gone: detach, and leave the command running
	}()
	buf := make([]byte, MaxPacket+1)
	isStarted := false
	for {
		p, err := readAnswer(c, buf)
		if err != nil {
			switch {
			case refused.Load():
				return ExitRefused
			case clientGone.Load():
				return ExitLost
			}
			say("the connection to " + cl.Server + " was lost; the command's state is unknown")
			return ExitLost
		}
		if fw.record(p[0], p[1:]) != nil {
			return ExitLost // the client is gone
		}
		if p[0] != wire.KindControl {
			continue
		}
		var m wire.Control
		if json.Unmarshal(p[1:], &m) != nil {
			continue
		}
		switch {
		case m.Error != "":
			return ExitRefused
		case m.Started != nil && !isStarted:
			isStarted = true
			close(started)
		case m.Exit != nil:
			return exitCode(m.Exit)
		}
	}
}

// readAnswer reads the server's next packet. A server that closed with stdin of ours unread gives ECONNRESET once,
// and on a SEQPACKET socket before the packets it had sent, the exit record among them: those come from the next read.
func readAnswer(c net.Conn, buf []byte) ([]byte, error) {
	p, err := ReadPacket(c, buf)
	if errors.Is(err, syscall.ECONNRESET) {
		return ReadPacket(c, buf)
	}
	return p, err
}

// relayRecords passes the client's stdin records and resizes to PID 1 until the client's stream ends, or until PID 1
// takes no more because the call has ended. A second run request is refused, with its message returned.
func relayRecords(c net.Conn, in io.Reader) (msg string, ended bool) {
	for {
		kind, p, err := wire.ReadRecord(in, wire.MaxClientFrame)
		if err != nil {
			return "", false
		}
		switch kind {
		case wire.KindStdin:
			if len(p) == 0 {
				if WritePacket(c, wire.KindStdin, nil) != nil {
					return "", true
				}
			}
			for len(p) > 0 {
				n := min(len(p), stdinChunk)
				if WritePacket(c, wire.KindStdin, p[:n]) != nil {
					return "", true
				}
				p = p[n:]
			}
		case wire.KindControl:
			var keys map[string]json.RawMessage
			if json.Unmarshal(p, &keys) == nil && keys["argv"] != nil {
				return "A run takes one request record.", false
			}
			if len(p) <= wire.MaxControlPayload && WritePacket(c, wire.KindControl, p) != nil {
				return "", true
			}
		}
	}
}

// exitCode is how a command's end exits ctl: its own code, 128+N for signal N, and 255 when no client was attached
// for the limit or the machine stopped or reset under it. A Windows code outside 0–255 exits 1; the exit record
// carries it whole.
func exitCode(e *wire.Ended) int {
	switch {
	case e.Killed == wire.KilledUnattached:
		return ExitLost
	case (e.Killed == wire.KilledSandboxStop || e.Killed == wire.KilledReset) && e.Code == nil:
		return ExitLost
	case e.Code != nil && *e.Code >= 0 && *e.Code <= 255:
		return *e.Code
	case e.Code != nil:
		return 1
	case e.Signal != 0:
		return 128 + e.Signal
	}
	return ExitLost
}

// sendRaw is tar-in's archive: stdin as it comes, then an empty packet for its end.
func sendRaw(c net.Conn, in io.Reader) {
	buf := make([]byte, 1+stdinChunk)
	buf[0] = wire.KindStdin
	for {
		n, err := in.Read(buf[1:])
		if n > 0 {
			if _, werr := c.Write(buf[:1+n]); werr != nil {
				return
			}
		}
		if err != nil {
			_, _ = c.Write([]byte{wire.KindStdin})
			return
		}
	}
}

// answer is every other verb: PID 1's packets until its final message. stdout data goes to out raw, stderr to errw.
func (cl Client) answer(c net.Conn, op string, out, errw io.Writer, say func(string)) int {
	buf := make([]byte, MaxPacket+1)
	var wrote int64
	for {
		p, err := readAnswer(c, buf)
		if err != nil {
			say("no answer from " + cl.Server)
			return ExitLost
		}
		switch p[0] {
		case wire.KindStdout:
			wrote += int64(len(p) - 1)
			if op == "screenshot" && wrote > MaxScreen {
				say("the screenshot is over 32 MiB")
				return ExitLost
			}
			if _, err := out.Write(p[1:]); err != nil {
				return ExitLost
			}
			continue
		case wire.KindStderr:
			_, _ = errw.Write(p[1:])
			continue
		case wire.KindControl:
		default:
			continue
		}
		var m wire.Control
		if err := json.Unmarshal(p[1:], &m); err != nil {
			continue
		}
		switch {
		case m.Error != "":
			say(m.Error)
			return ExitRefused
		case m.Status != nil:
			fmt.Fprintln(out, string(m.Status))
			return 0
		case m.Kill != nil:
			b, _ := json.Marshal(m.Kill)
			fmt.Fprintln(out, string(b))
			if m.Kill.Left > 0 {
				return 1
			}
			return 0
		case m.Exit != nil:
			return exitCode(m.Exit)
		}
	}
}
