//go:build !windows

package macchannel

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/coder/websocket"

	"orbit/vm-init/internal/ctl"
	"orbit/vm-init/internal/macvm"
	"orbit/vm-init/internal/wire"
)

// An exec is framed as Kubernetes frames pods/exec, so that the apiserver's exec client works on it unchanged: a binary
// message is a channel byte and its data. v5 adds the message that closes a channel, which is how stdin ends.
const (
	execProtocol = "v5.channel.k8s.io"

	chStdin  = 0
	chStdout = 1
	chStderr = 2
	chStatus = 3
	chResize = 4
	chClose  = 255

	maxControl   = 1 << 10
	outputChunk  = 64 << 10
	statusLimit  = 10 * time.Second
	pingEvery    = 30 * time.Second
	stalledLimit = 10 * time.Minute // a client that takes nothing for this long is gone
)

// allowed is the whole of what an exec may ask: the guest agent's ctl verbs that a sandbox's client has, each with
// exactly its arguments, and the two that the channel does itself. set-time and check-network are the driver's own.
func allowed(argv []string) bool {
	if len(argv) == 0 {
		return false
	}
	switch argv[0] {
	case "status", "run", "attach", "kill", "tar-in", "tar-out":
		return ctl.Mac("").Accepts(argv)
	case "screenshot":
		return len(argv) == 1
	case "reset":
		return len(argv) == 2 && wire.ValidResetID(argv[1])
	}
	return false
}

func (s *Server) exec(w http.ResponseWriter, r *http.Request, name string, query url.Values) error {
	argv := query["command"]
	if !allowed(argv) {
		return refuse(403, "ARGV_REFUSED", "An exec runs one of the guest agent's verbs with its arguments: status, run, attach, kill, tar-in, tar-out, screenshot or reset.")
	}
	streams := map[string]bool{}
	for _, key := range []string{"stdin", "stdout", "stderr"} {
		switch v := query[key]; {
		case len(v) == 0 || len(v) == 1 && v[0] == "false":
		case len(v) == 1 && v[0] == "true":
			streams[key] = true
		default:
			return refuse(400, "PARAMETER_REFUSED", "%s is true or false.", key)
		}
	}
	vm, err := s.c.callable(name, argv[0] == "reset")
	if err != nil {
		return err
	}
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return refuse(426, "UPGRADE_REQUIRED", "An exec is a WebSocket.")
	}
	offered := strings.Split(strings.Join(r.Header.Values("Sec-WebSocket-Protocol"), ","), ",")
	if !slices.ContainsFunc(offered, func(p string) bool { return strings.TrimSpace(p) == execProtocol }) {
		return refuse(400, "PROTOCOL_REFUSED", "An exec speaks the WebSocket subprotocol %s.", execProtocol)
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{execProtocol}})
	if err != nil {
		s.log.Printf("exec %s: %v", name, err) // Accept has answered
		return nil
	}
	defer conn.CloseNow()
	conn.SetReadLimit(-1) // stdin goes through in pieces, whatever a message's size
	start := time.Now()
	code, err := serveExec(r.Context(), conn, vm, argv, streams)
	s.log.Printf("exec %s %s: %s, code %d, %v", name, argv[0], time.Since(start).Round(time.Millisecond), code, err)
	return nil
}

func serveExec(rctx context.Context, conn *websocket.Conn, vm *macvm.Machine, argv []string, streams map[string]bool) (int, error) {
	ctx, cancel := context.WithCancelCause(rctx)
	defer cancel(nil)
	in, stdin := io.Pipe()
	stdio := macvm.Stdio{}
	if streams["stdin"] {
		stdio.In = in
	}
	if streams["stdout"] {
		stdio.Out = &output{ctx, conn, chStdout}
	}
	if streams["stderr"] {
		stdio.Err = &output{ctx, conn, chStderr}
	}
	// A client that goes ends the call at once. Its stdin must not end first: a copy cut short would look complete.
	go func() { cancel(readInput(ctx, conn, stdin, argv[0])) }()
	go func() { cancel(ping(ctx, conn)) }()

	code, err := runVerb(ctx, vm, argv, stdio)
	in.Close() // whoever still writes or reads it stops
	if ctx.Err() != nil {
		return 0, context.Cause(ctx)
	}
	wctx, done := context.WithTimeout(rctx, statusLimit)
	defer done()
	if werr := conn.Write(wctx, websocket.MessageBinary, append([]byte{chStatus}, status(code, err)...)); werr != nil {
		return code, errors.Join(err, werr)
	}
	_ = conn.Close(websocket.StatusNormalClosure, "")
	return code, err
}

func runVerb(ctx context.Context, vm *macvm.Machine, argv []string, stdio macvm.Stdio) (int, error) {
	// As ctl reports a call that its server refused.
	refused := func(err error) (int, error) {
		if stdio.Err != nil {
			fmt.Fprintln(stdio.Err, "orbit-mac-channel: "+err.Error())
		}
		return ctl.ExitRefused, nil
	}
	switch argv[0] {
	case "screenshot":
		png, err := vm.Screenshot(ctx, stdio.Err)
		var fenced macvm.Fenced
		switch {
		case errors.As(err, &fenced):
			return 0, err
		case err != nil:
			return refused(err)
		}
		if stdio.Out != nil {
			_, err = stdio.Out.Write(png)
		}
		return 0, err
	case "reset":
		if err := vm.Reset(ctx, argv[1]); err != nil {
			return refused(err)
		}
		return 0, nil
	}
	return vm.Ctl(ctx, argv, stdio)
}

// status is the Status object that ends an exec, as Kubernetes writes it.
func status(code int, err error) []byte {
	type object = map[string]any
	var fenced macvm.Fenced
	v := object{"metadata": object{}, "status": "Failure"}
	switch {
	case errors.As(err, &fenced):
		v["reason"], v["code"], v["message"] = fenced.Kind, 410, "The machine was reset or stopped under the call."
	case errors.Is(err, macvm.ErrNotReady):
		v["reason"], v["code"], v["message"] = "MACHINE_NOT_READY", 409, err.Error()
	case err != nil:
		v["reason"], v["code"], v["message"] = "InternalError", 500, err.Error()
	case code == 0:
		v["status"] = "Success"
	default:
		v["reason"], v["code"], v["message"] = "NonZeroExitCode", 500, fmt.Sprintf("command terminated with non-zero exit code: exit status %d", code)
		v["details"] = object{"causes": []object{{"reason": "ExitCode", "message": fmt.Sprint(code)}}}
	}
	b, _ := json.Marshal(v)
	return b
}

// output is one channel of the call's output. A client that reads slowly holds the guest's command up.
type output struct {
	ctx  context.Context
	conn *websocket.Conn
	ch   byte
}

func (o *output) Write(p []byte) (int, error) {
	n := 0
	for chunk := range slices.Chunk(p, outputChunk) {
		if err := o.conn.Write(o.ctx, websocket.MessageBinary, append([]byte{o.ch}, chunk...)); err != nil {
			return n, err
		}
		n += len(chunk)
	}
	return n, nil
}

// ping finds a client that went while nothing reads from it, because its stdin waits for the guest.
func ping(ctx context.Context, conn *websocket.Conn) error {
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(pingEvery):
		}
		pctx, done := context.WithTimeout(ctx, stalledLimit)
		err := conn.Ping(pctx)
		done()
		if err != nil && !errors.Is(err, context.DeadlineExceeded) {
			return fmt.Errorf("the client is gone: %w", err)
		}
	}
}

// readInput takes the client's messages until its connection ends, and says why it did.
func readInput(ctx context.Context, conn *websocket.Conn, stdin *io.PipeWriter, verb string) error {
	broken := func(what string) error {
		_ = conn.Close(websocket.StatusPolicyViolation, what)
		return errors.New("the client broke the protocol: " + what)
	}
	var to io.Writer = stdin
	var rec *records
	if verb == "run" || verb == "attach" {
		rec = &records{w: stdin, open: verb == "attach"}
		to = rec
	}
	for {
		kind, msg, err := conn.Reader(ctx)
		if err != nil {
			return fmt.Errorf("the client is gone: %w", err)
		}
		var ch [1]byte
		if _, err := io.ReadFull(msg, ch[:]); errors.Is(err, io.EOF) {
			continue // Kubernetes sends an empty message, and so may its clients
		} else if err != nil {
			return fmt.Errorf("the client is gone: %w", err)
		}
		if kind != websocket.MessageBinary {
			return broken("a text message")
		}
		if ch[0] == chStdin {
			_, _ = io.Copy(to, msg) // it fails once the command reads no more, and the rest is dropped
			if _, err := io.Copy(io.Discard, msg); err != nil {
				return fmt.Errorf("the client is gone: %w", err)
			}
			continue
		}
		p, err := io.ReadAll(io.LimitReader(msg, maxControl+1))
		if err != nil {
			return fmt.Errorf("the client is gone: %w", err)
		}
		switch {
		case len(p) > maxControl:
			return broken("a control message over 1 KiB")
		case ch[0] == chClose && len(p) == 1 && p[0] == chStdin:
			stdin.Close()
		case ch[0] == chResize:
			var size struct{ Width, Height uint16 }
			if json.Unmarshal(p, &size) != nil || size.Width == 0 || size.Height == 0 {
				return broken("a terminal size")
			}
			if rec != nil { // the other verbs have no terminal
				rec.resize(size.Height, size.Width)
			}
		default:
			return broken(fmt.Sprintf("channel %d", ch[0]))
		}
	}
}

// records is the stdin of a run or an attach, which is a stream of records (wire.WriteRecord). It passes them on as they
// come, and puts a resize between two of them: the guest's terminal belongs to the command, not to this call.
type records struct {
	w    io.Writer
	open bool // a resize may go in: a run takes its request record first
	head []byte
	left uint32 // of the present record's payload
	size []byte // the resize that waits for the record's end
}

func (r *records) between() bool { return r.open && len(r.head) == 0 }

func (r *records) resize(rows, cols uint16) {
	r.size, _ = json.Marshal(wire.Control{Resize: &wire.Size{Rows: rows, Cols: cols}})
	if r.between() {
		_ = r.flush()
	}
}

func (r *records) flush() error {
	size := r.size
	r.size = nil
	return wire.WriteRecord(r.w, wire.KindControl, size)
}

func (r *records) Write(p []byte) (n int, err error) {
	from := 0 // what has been passed on
	for n < len(p) {
		if len(r.head) < wire.RecordHeader {
			r.head = append(r.head, p[n])
			n++
			if len(r.head) < wire.RecordHeader {
				continue
			}
			r.left = binary.BigEndian.Uint32(r.head[1:])
		} else {
			take := min(r.left, uint32(min(len(p)-n, 1<<30)))
			r.left -= take
			n += int(take)
		}
		if r.left > 0 {
			continue
		}
		r.head, r.open = r.head[:0], true
		if r.size != nil {
			if _, err := r.w.Write(p[from:n]); err != nil {
				return from, err
			}
			from = n
			if err := r.flush(); err != nil {
				return from, err
			}
		}
	}
	if from == n {
		return n, nil
	}
	_, err = r.w.Write(p[from:n])
	return n, err
}
