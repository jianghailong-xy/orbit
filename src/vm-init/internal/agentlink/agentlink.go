// Package agentlink is the supervisor's end of the channel to a guest agent.
package agentlink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"

	"orbit/vm-init/internal/mux"
	"orbit/vm-init/internal/wire"
)

// Failure is a termination reason (docs/windows-sandbox-design.md §6) and its English message.
type Failure struct {
	Reason  string `json:"reason"`
	Message string `json:"message"`
}

func (f *Failure) Error() string          { return f.Reason + ": " + f.Message }
func Failed(reason, message string) error { return &Failure{reason, message} }

// Link is PID 1's side of the agent channel (§7). Everything the guest sends is untrusted: stream 0 must be
// well-formed JSON, the mux enforces the frame rules, and either failure ends the machine with AGENT_PROTOCOL.

const (
	heartbeatMiss = 3 // consecutive missed heartbeats before AGENT_OFFLINE
	helloEvery    = time.Second
)

var HeartbeatEvery = 5 * time.Second // tests shorten it

var errAgentRestarted = errors.New("the guest agent started again, and its commands are gone")

type Link struct {
	rw      io.ReadWriteCloser
	mc      *mux.Conn
	session string

	mu        sync.Mutex
	next      uint64
	calls     map[uint64]chan wire.Agent
	pongs     map[int64]chan wire.Pong
	hello     chan wire.Hello // the agent's first hello
	greeted   bool
	failure   error // AGENT_PROTOCOL or a restarted agent
	failed    chan struct{}
	Offline   chan struct{}
	stopBeats chan struct{}
	beating   bool
}

func New(rw io.ReadWriteCloser, session string) *Link {
	l := &Link{rw: rw, mc: mux.New(rw, mux.Opener), session: session, calls: map[uint64]chan wire.Agent{},
		pongs: map[int64]chan wire.Pong{}, hello: make(chan wire.Hello, 1), failed: make(chan struct{}),
		Offline: make(chan struct{}), stopBeats: make(chan struct{})}
	go l.read()
	return l
}

func (l *Link) read() {
	for {
		select {
		case <-l.mc.Done():
			return
		case b := <-l.mc.ControlMessages():
			var m wire.Agent
			if err := json.Unmarshal(b, &m); err != nil {
				l.Fail(&mux.ProtocolError{Msg: "a malformed message on stream 0"})
				return
			}
			l.dispatch(m)
		}
	}
}

func (l *Link) dispatch(m wire.Agent) {
	l.mu.Lock()
	defer l.mu.Unlock()
	switch {
	case m.Hello != nil:
		if !l.greeted {
			l.greeted = true
			l.hello <- *m.Hello
			return
		}
		if m.Hello.Session != l.session {
			l.failLocked(errAgentRestarted)
		}
		// Otherwise it answers one of the hellos PID 1 sent while it waited.
	case m.Pong != nil:
		if ch := l.pongs[m.Pong.Seq]; ch != nil {
			delete(l.pongs, m.Pong.Seq)
			ch <- *m.Pong
		}
	case m.Reply != 0:
		if ch := l.calls[m.Reply]; ch != nil {
			delete(l.calls, m.Reply)
			ch <- m
		}
	}
}

func (l *Link) Fail(err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.failLocked(err)
}

func (l *Link) failLocked(err error) {
	if l.failure != nil {
		return
	}
	l.failure = err
	close(l.failed)
}

// Broken is closed when the link has failed for a reason of the agent's own (see failure), as opposed to the
// channel ending.
func (l *Link) Broken() <-chan struct{} { return l.failed }

// reason is why the agent link cannot go on: a ProtocolError (AGENT_PROTOCOL), errAgentRestarted, or the channel
// ending.
func (l *Link) reason() error {
	l.mu.Lock()
	f := l.failure
	l.mu.Unlock()
	if f != nil {
		return f
	}
	return l.mc.Err()
}

// Classify turns why the link ended into a termination reason.
func (l *Link) Classify() error {
	err := l.reason()
	var pe *mux.ProtocolError
	switch {
	case errors.As(err, &pe):
		return Failed("AGENT_PROTOCOL", "The guest broke the agent channel's rules: "+pe.Msg+".")
	case errors.Is(err, errAgentRestarted):
		return Failed("AGENT_OFFLINE", "The guest agent started again, and its commands are gone.")
	}
	return Failed("AGENT_OFFLINE", "The agent channel closed.")
}

func (l *Link) Done() <-chan struct{} { return l.mc.Done() }

func (l *Link) Close() {
	l.mu.Lock()
	if l.beating {
		close(l.stopBeats)
		l.beating = false
	}
	l.mu.Unlock()
	_ = l.rw.Close()
}

// Greet waits for the agent's hello. A restored agent answers PID 1's, which Greet sends every second when send is
// set; a freshly booted one sends its own when it opens the port, so a cold boot waits without sending (a guest with
// its port closed takes nothing, and the hellos would wait in QEMU's socket for it).
func (l *Link) Greet(ctx context.Context, profile string, send bool) (wire.Hello, error) {
	t := time.NewTicker(helloEvery)
	defer t.Stop()
	for {
		if send {
			if err := l.mc.SendControl(wire.Agent{Hello: &wire.Hello{Proto: wire.Proto, Profile: profile, Session: l.session}}); err != nil {
				return wire.Hello{}, err
			}
		}
		select {
		case h := <-l.hello:
			return h, nil
		case <-l.failed:
			return wire.Hello{}, l.Classify()
		case <-l.mc.Done():
			return wire.Hello{}, l.Classify()
		case <-ctx.Done():
			return wire.Hello{}, ctx.Err()
		case <-t.C:
		}
	}
}

// Call sends one stream 0 call and waits for its reply.
func (l *Link) Call(ctx context.Context, m wire.Agent) (wire.Agent, error) {
	l.mu.Lock()
	l.next++
	id := l.next
	ch := make(chan wire.Agent, 1)
	l.calls[id] = ch
	l.mu.Unlock()
	defer func() {
		l.mu.Lock()
		delete(l.calls, id)
		l.mu.Unlock()
	}()
	m.Call = id
	if err := l.mc.SendControl(m); err != nil {
		return wire.Agent{}, err
	}
	select {
	case r := <-ch:
		if r.Error != "" {
			return r, fmt.Errorf("the agent answered: %s", r.Error)
		}
		return r, nil
	case <-l.failed:
		return wire.Agent{}, l.Classify()
	case <-l.mc.Done():
		return wire.Agent{}, l.Classify()
	case <-ctx.Done():
		return wire.Agent{}, ctx.Err()
	}
}

// ping measures the round trip and the guest clock's offset from this one, taken at the round trip's middle.
func (l *Link) ping(ctx context.Context) (rtt, skew time.Duration, err error) {
	l.mu.Lock()
	l.next++
	seq := int64(l.next)
	ch := make(chan wire.Pong, 1)
	l.pongs[seq] = ch
	l.mu.Unlock()
	defer func() {
		l.mu.Lock()
		delete(l.pongs, seq)
		l.mu.Unlock()
	}()
	sent := time.Now()
	if err := l.mc.SendControl(wire.Agent{Ping: &wire.Ping{Seq: seq}}); err != nil {
		return 0, 0, err
	}
	select {
	case p := <-ch:
		got := time.Now()
		rtt = got.Sub(sent)
		utc, err := time.Parse(time.RFC3339Nano, p.UTC)
		if err != nil {
			return rtt, 0, Failed("AGENT_PROTOCOL", "The guest agent's pong carries no time.")
		}
		return rtt, utc.Sub(sent.Add(rtt / 2)), nil
	case <-l.failed:
		return 0, 0, l.Classify()
	case <-l.mc.Done():
		return 0, 0, l.Classify()
	case <-ctx.Done():
		return 0, 0, ctx.Err()
	}
}

// Skew is the guest clock's offset from the best of three pings.
func (l *Link) Skew(ctx context.Context) (time.Duration, error) {
	best, bestRTT := time.Duration(0), time.Duration(-1)
	for i := 0; i < 3; i++ {
		rtt, s, err := l.ping(ctx)
		if err != nil {
			return 0, err
		}
		if bestRTT < 0 || rtt < bestRTT {
			best, bestRTT = s, rtt
		}
	}
	return best, nil
}

// Heartbeat pings the agent every HeartbeatEvery and closes Offline after heartbeatMiss pings in a row go
// unanswered, until the link closes.
func (l *Link) Heartbeat() {
	l.mu.Lock()
	if l.beating {
		l.mu.Unlock()
		return
	}
	l.beating = true
	stop := l.stopBeats
	l.mu.Unlock()
	go func() {
		missed := 0
		t := time.NewTicker(HeartbeatEvery)
		defer t.Stop()
		for {
			ctx, cancel := context.WithTimeout(context.Background(), HeartbeatEvery)
			_, _, err := l.ping(ctx)
			cancel()
			if err != nil {
				missed++
			} else {
				missed = 0
			}
			if missed >= heartbeatMiss {
				close(l.Offline)
				return
			}
			select {
			case <-stop:
				return
			case <-l.mc.Done():
				return
			case <-t.C:
			}
		}
	}()
}

// pause stops the heartbeat, so that nothing is in flight on the channel (before a capture).
func (l *Link) pause() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.beating {
		close(l.stopBeats)
		l.beating = false
		l.stopBeats = make(chan struct{})
	}
}

func (l *Link) Open(req wire.Request) (*mux.Stream, error) { return l.mc.Open(req) }
