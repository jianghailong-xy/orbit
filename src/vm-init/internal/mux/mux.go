// Package mux carries many ctl calls over the one agent channel (docs/windows-sandbox-design.md §7), so a long
// command and a large copy share the virtio-serial port without blocking each other.
//
// Stream 0 is the agent's control channel. Every other stream is one call that the opener (PID 1) started with an
// `open`. Each direction of each stream starts with wire.InitialCredit bytes of data credit; a receiver grants more
// with {"credit":N} as it consumes, and a sender without credit waits, so one stalled stream never holds another.
//
// The opener trusts nothing it reads: a frame on a stream it did not open, data past its credit, data after the
// stream's final message, an `open` from the other side or a malformed control message is a ProtocolError, and the
// connection ends. The acceptor (the agent) ignores late frames for streams it has finished and an `open` of a stream
// that is open. It does not hold the opener to rising IDs: a guest restored from a checkpoint meets a new PID 1, which
// counts from 1 again.
package mux

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"time"

	"orbit/vm-init/internal/wire"
)

type Role int

const (
	Opener Role = iota
	Acceptor
)

// ProtocolError is a broken rule of the channel: what PID 1 ends the machine for (AGENT_PROTOCOL).
type ProtocolError struct{ Msg string }

func (e *ProtocolError) Error() string { return "agent protocol: " + e.Msg }

var (
	ErrTooMany = errors.New("too many calls are open at once")
	ErrClosed  = errors.New("the stream is closed")
)

const (
	maxQueued      = 1024 // control messages waiting on one stream before the opener calls it a flood
	controlBacklog = 256
	writeTimeout   = 10 * time.Second
)

// Conn is one connection over the agent channel.
type Conn struct {
	role Role
	r    io.Reader
	w    io.Writer
	wmu  sync.Mutex

	mu      sync.Mutex
	streams map[uint32]*Stream
	next    uint32 // the opener's last stream ID
	err     error
	done    chan struct{}

	control chan []byte
	accept  chan *Stream
}

// New starts reading rw. The caller ends the connection by closing rw.
func New(rw io.ReadWriter, role Role) *Conn {
	c := &Conn{role: role, r: rw, w: rw, streams: map[uint32]*Stream{}, done: make(chan struct{}),
		control: make(chan []byte, controlBacklog), accept: make(chan *Stream, wire.MaxStreams)}
	go c.read()
	return c
}

// limits are the control payloads this side reads and sends: PID 1 holds the guest to wire.MaxControlPayload, and
// the agent takes opens as large as a run request allows.
func (c *Conn) limits() (l struct{ read, send int }) {
	if c.role == Opener {
		l.read, l.send = wire.MaxControlPayload, wire.MaxOpenPayload
	} else {
		l.read, l.send = wire.MaxOpenPayload, wire.MaxControlPayload
	}
	return l
}

// Done is closed when the connection has ended; Err says why.
func (c *Conn) Done() <-chan struct{} { return c.done }

func (c *Conn) Err() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.err
}

// ControlMessages delivers stream 0's payloads in order.
func (c *Conn) ControlMessages() <-chan []byte { return c.control }

// Accepted delivers the streams the opener opened (acceptor only).
func (c *Conn) Accepted() <-chan *Stream { return c.accept }

// Open starts a call (opener only).
func (c *Conn) Open(req wire.Request) (*Stream, error) {
	c.mu.Lock()
	if c.err != nil {
		err := c.err
		c.mu.Unlock()
		return nil, err
	}
	if len(c.streams) >= wire.MaxStreams {
		c.mu.Unlock()
		return nil, ErrTooMany
	}
	c.next++
	s := newStream(c, c.next, req)
	c.streams[s.id] = s
	c.mu.Unlock()
	if err := s.Send(wire.Control{Open: &req}); err != nil {
		c.forget(s)
		return nil, err
	}
	return s, nil
}

// marshal is JSON without HTML escaping, so that a command's < > and & stay one byte each and a long command fits
// its open.
func marshal(v any) ([]byte, error) {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	if err := e.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(b.Bytes(), []byte("\n")), nil
}

// SendControl sends a stream 0 message.
func (c *Conn) SendControl(v any) error {
	b, err := marshal(v)
	if err != nil {
		return err
	}
	if len(b) > wire.MaxControlPayload {
		return fmt.Errorf("a control message of %d bytes is over the limit", len(b))
	}
	return c.write(wire.Frame{Stream: 0, Kind: wire.KindControl, Payload: b})
}

func (c *Conn) write(f wire.Frame) error {
	buf := wire.AppendFrame(make([]byte, 0, wire.FrameHeader+len(f.Payload)), f)
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if err := c.Err(); err != nil {
		return err
	}
	if d, ok := c.w.(interface{ SetWriteDeadline(time.Time) error }); ok && c.role == Opener {
		_ = d.SetWriteDeadline(time.Now().Add(writeTimeout))
	}
	_, err := c.w.Write(buf)
	if err != nil {
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			err = fmt.Errorf("the agent channel took no data for %s", writeTimeout)
		}
		c.fail(err)
	}
	return err
}

func (c *Conn) fail(err error) {
	c.mu.Lock()
	if c.err != nil {
		c.mu.Unlock()
		return
	}
	c.err = err
	streams := make([]*Stream, 0, len(c.streams))
	for _, s := range c.streams {
		streams = append(streams, s)
	}
	c.mu.Unlock()
	close(c.done)
	if cl, ok := c.r.(io.Closer); ok {
		_ = cl.Close()
	}
	for _, s := range streams {
		s.abort(err)
	}
}

func (c *Conn) violation(format string, a ...any) error {
	return &ProtocolError{fmt.Sprintf(format, a...)}
}

func (c *Conn) read() {
	for {
		f, err := wire.ReadFrame(c.r, c.limits().read)
		if err != nil {
			var fe *wire.FrameError
			if errors.As(err, &fe) {
				err = &ProtocolError{fe.Msg}
			}
			c.fail(err)
			return
		}
		if err := c.dispatch(f); err != nil {
			c.fail(err)
			return
		}
	}
}

func (c *Conn) dispatch(f wire.Frame) error {
	if f.Stream == 0 {
		if f.Kind != wire.KindControl {
			return c.violation("data on the control stream")
		}
		if c.role == Opener {
			select {
			case c.control <- f.Payload:
				return nil
			default:
				return c.violation("more control messages than PID 1 takes")
			}
		}
		select {
		case c.control <- f.Payload:
		case <-c.done:
		}
		return nil
	}
	c.mu.Lock()
	s := c.streams[f.Stream]
	c.mu.Unlock()
	if s != nil {
		return s.receive(f)
	}
	if c.role == Opener {
		return c.violation("a frame on stream %d, which is not open", f.Stream)
	}
	// The acceptor: an open, or a late frame for a stream it has finished.
	if f.Kind != wire.KindControl {
		return nil
	}
	var m wire.Control
	if json.Unmarshal(f.Payload, &m) != nil || m.Open == nil {
		return nil
	}
	c.mu.Lock()
	if c.streams[f.Stream] != nil || c.err != nil {
		c.mu.Unlock()
		return nil
	}
	s = newStream(c, f.Stream, *m.Open)
	c.streams[s.id] = s
	c.mu.Unlock()
	select {
	case c.accept <- s:
	case <-c.done:
	}
	return nil
}

func (c *Conn) forget(s *Stream) {
	c.mu.Lock()
	if c.streams[s.id] == s {
		delete(c.streams, s.id)
	}
	c.mu.Unlock()
}

// Event is one thing the peer sent on a stream: data of kind 0–2, or a control message.
type Event struct {
	Kind    byte
	Data    []byte
	Control wire.Control
}

// Stream is one call.
type Stream struct {
	c       *Conn
	id      uint32
	Request wire.Request

	order sync.Mutex // held while a control message goes out, so that no credit follows the final one

	mu         sync.Mutex
	wake       chan struct{} // closed and replaced when queue, credit or state change
	queue      []Event
	recvWindow int64 // data the peer may still send
	ungranted  int64 // data handed to the reader and not yet granted back
	sendCredit int64
	closing    bool // the opener asked the agent to stop
	finished   bool // the final message was sent or received
	err        error
}

func newStream(c *Conn, id uint32, req wire.Request) *Stream {
	return &Stream{c: c, id: id, Request: req, wake: make(chan struct{}), recvWindow: wire.InitialCredit,
		sendCredit: wire.InitialCredit}
}

func (s *Stream) ID() uint32 { return s.id }

func (s *Stream) notifyLocked() {
	close(s.wake)
	s.wake = make(chan struct{})
}

func (s *Stream) abort(err error) {
	s.mu.Lock()
	if s.err == nil {
		s.err = err
	}
	s.notifyLocked()
	s.mu.Unlock()
}

func (s *Stream) receive(f wire.Frame) error {
	opener := s.c.role == Opener
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.finished {
		if opener {
			return s.c.violation("a frame on stream %d after its final message", s.id)
		}
		return nil
	}
	if f.Kind == wire.KindControl {
		var m wire.Control
		if err := json.Unmarshal(f.Payload, &m); err != nil {
			if opener {
				return s.c.violation("a malformed control message on stream %d", s.id)
			}
			return nil
		}
		if m.Credit < 0 || m.Credit > 1<<40 {
			return s.c.violation("a credit of %d on stream %d", m.Credit, s.id)
		}
		if m.Credit > 0 {
			s.sendCredit += m.Credit
			s.notifyLocked()
			m.Credit = 0
		}
		if m.Open != nil {
			if opener {
				return s.c.violation("the agent opened stream %d", s.id)
			}
			return nil
		}
		if opener && m.Close {
			return s.c.violation("the agent sent close on stream %d", s.id)
		}
		if !opener && m.Close {
			s.closing = true
			if s.err == nil {
				s.err = ErrClosed
			}
			s.notifyLocked()
			return nil
		}
		if empty(m) {
			return nil
		}
		if opener && m.Final() {
			s.finished = true
			s.c.forget(s)
		}
		if s.closing {
			if s.finished {
				s.notifyLocked()
			}
			return nil
		}
		if opener && len(s.queue) >= maxQueued {
			return s.c.violation("a flood of control messages on stream %d", s.id)
		}
		s.queue = append(s.queue, Event{Kind: wire.KindControl, Control: m})
		s.notifyLocked()
		return nil
	}
	n := int64(len(f.Payload))
	if n > s.recvWindow {
		if opener {
			return s.c.violation("stream %d sent %d bytes with %d of credit", s.id, n, s.recvWindow)
		}
	}
	s.recvWindow -= n
	if s.closing || s.err != nil {
		return nil
	}
	s.queue = append(s.queue, Event{Kind: f.Kind, Data: f.Payload})
	s.notifyLocked()
	return nil
}

func empty(m wire.Control) bool {
	return m.Started == nil && m.Exit == nil && m.Error == "" && m.Resize == nil && m.Kill == nil && len(m.Status) == 0 &&
		m.Open == nil && !m.Close && !m.Closed
}

// Recv returns the next event. Data returned by the previous call counts as consumed, and its credit goes back to
// the sender now.
func (s *Stream) Recv(ctx context.Context) (Event, error) {
	if err := s.grant(); err != nil {
		return Event{}, err
	}
	s.mu.Lock()
	for {
		if len(s.queue) > 0 {
			ev := s.queue[0]
			s.queue = s.queue[1:]
			s.ungranted += int64(len(ev.Data))
			s.mu.Unlock()
			return ev, nil
		}
		if s.err != nil {
			err := s.err
			s.mu.Unlock()
			return Event{}, err
		}
		if s.finished {
			s.mu.Unlock()
			return Event{}, io.EOF
		}
		wake := s.wake
		s.mu.Unlock()
		select {
		case <-wake:
		case <-ctx.Done():
			return Event{}, ctx.Err()
		}
		s.mu.Lock()
	}
}

// grant gives the sender back the credit of the data the reader has consumed. The final message can go out on another
// goroutine meanwhile, and the opener takes any frame after it as a violation.
func (s *Stream) grant() error {
	s.order.Lock()
	defer s.order.Unlock()
	s.mu.Lock()
	g := s.ungranted
	if g == 0 || s.finished || s.err != nil {
		s.mu.Unlock()
		return nil
	}
	s.ungranted = 0
	s.recvWindow += g
	s.mu.Unlock()
	return s.sendControl(wire.Control{Credit: g})
}

// Write sends p as data of kind, in frames that fit the peer's credit, waiting for more credit when it runs out.
func (s *Stream) Write(ctx context.Context, kind byte, p []byte) error {
	if kind > wire.KindStderr {
		return fmt.Errorf("kind %d is not data", kind)
	}
	if len(p) == 0 {
		return s.writeFrame(kind, nil)
	}
	for len(p) > 0 {
		s.mu.Lock()
		for s.sendCredit <= 0 && s.err == nil && !s.finished {
			wake := s.wake
			s.mu.Unlock()
			select {
			case <-wake:
			case <-ctx.Done():
				return ctx.Err()
			}
			s.mu.Lock()
		}
		if s.err != nil || s.finished {
			err := s.err
			s.mu.Unlock()
			if err == nil {
				err = ErrClosed
			}
			return err
		}
		n := min(int64(len(p)), s.sendCredit, wire.MaxDataPayload)
		s.sendCredit -= n
		s.mu.Unlock()
		if err := s.writeFrame(kind, p[:n]); err != nil {
			return err
		}
		p = p[n:]
	}
	return nil
}

// WriteRecord sends p as exactly one data frame, waiting until the peer's credit covers all of it, so that one
// record of output stays one record for the client and its offsets stay exact.
func (s *Stream) WriteRecord(ctx context.Context, kind byte, p []byte) error {
	if kind > wire.KindStderr || len(p) > wire.MaxDataPayload {
		return fmt.Errorf("a record of kind %d and %d bytes does not fit one frame", kind, len(p))
	}
	s.mu.Lock()
	for s.sendCredit < int64(len(p)) && s.err == nil && !s.finished {
		wake := s.wake
		s.mu.Unlock()
		select {
		case <-wake:
		case <-ctx.Done():
			return ctx.Err()
		}
		s.mu.Lock()
	}
	if s.err != nil || s.finished {
		err := s.err
		s.mu.Unlock()
		if err == nil {
			err = ErrClosed
		}
		return err
	}
	s.sendCredit -= int64(len(p))
	s.mu.Unlock()
	return s.writeFrame(kind, p)
}

func (s *Stream) writeFrame(kind byte, p []byte) error {
	return s.c.write(wire.Frame{Stream: s.id, Kind: kind, Payload: p})
}

func (s *Stream) sendControl(m wire.Control) error {
	b, err := marshal(m)
	if err != nil {
		return err
	}
	if len(b) > s.c.limits().send {
		return fmt.Errorf("a control message of %d bytes is over the limit", len(b))
	}
	return s.c.write(wire.Frame{Stream: s.id, Kind: wire.KindControl, Payload: b})
}

// Send sends a control message. A final one (exit, error, kill, status, closed) ends the stream on this side.
func (s *Stream) Send(m wire.Control) error {
	s.order.Lock()
	defer s.order.Unlock()
	s.mu.Lock()
	if s.finished {
		s.mu.Unlock()
		return ErrClosed
	}
	if m.Final() {
		s.finished = true
		s.notifyLocked()
	}
	s.mu.Unlock()
	err := s.sendControl(m)
	if m.Final() {
		s.c.forget(s)
	}
	return err
}

// Close tells the agent the opener reads no more of this stream. Frames already on their way are dropped until the
// agent's final message, which ends the stream.
func (s *Stream) Close() {
	s.mu.Lock()
	if s.finished || s.closing || s.err != nil {
		s.mu.Unlock()
		return
	}
	s.closing = true
	s.queue = nil
	s.notifyLocked()
	s.mu.Unlock()
	_ = s.sendControl(wire.Control{Close: true})
}

// Closing reports whether the opener asked this stream to stop (acceptor side).
func (s *Stream) Closing() <-chan struct{} {
	ch := make(chan struct{})
	go func() {
		defer close(ch)
		for {
			s.mu.Lock()
			if s.closing || s.err != nil || s.finished {
				s.mu.Unlock()
				return
			}
			wake := s.wake
			s.mu.Unlock()
			<-wake
		}
	}()
	return ch
}
