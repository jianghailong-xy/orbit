package mux

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"orbit/vm-init/internal/wire"
)

func pair(t *testing.T) (*Conn, *Conn) {
	t.Helper()
	a, b := net.Pipe()
	t.Cleanup(func() { a.Close(); b.Close() })
	return New(a, Opener), New(b, Acceptor)
}

func ctx(t *testing.T) context.Context {
	c, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	return c
}

func accept(t *testing.T, c *Conn) *Stream {
	t.Helper()
	select {
	case s := <-c.Accepted():
		return s
	case <-time.After(5 * time.Second):
		t.Fatal("no stream was accepted")
		return nil
	}
}

// A run request may be 64 KiB, four times a control payload: the agent takes the open, and PID 1 still holds the
// agent to 16 KiB.
func TestLargeOpen(t *testing.T) {
	pid1, agent := pair(t)
	argv := []string{"pwsh", "-c", string(bytes.Repeat([]byte("x"), wire.MaxRunRequest-100))}
	if _, err := pid1.Open(wire.Request{Op: "run", Argv: argv}); err != nil {
		t.Fatal(err)
	}
	if as := accept(t, agent); len(as.Request.Argv) != 3 || as.Request.Argv[2] != argv[2] {
		t.Fatal("the open arrived changed")
	}
	if _, err := pid1.Open(wire.Request{Op: "run", Argv: []string{string(bytes.Repeat([]byte("x"), wire.MaxOpenPayload))}}); err == nil {
		t.Fatal("an open over the limit was sent")
	}
	if err := agent.SendControl(wire.Agent{Error: string(bytes.Repeat([]byte("e"), wire.MaxControlPayload))}); err == nil {
		t.Fatal("the agent sent a control payload over 16 KiB")
	}
}

func TestCallRoundTrip(t *testing.T) {
	pid1, agent := pair(t)
	s, err := pid1.Open(wire.Request{Op: "run", Argv: []string{"pwsh"}})
	if err != nil {
		t.Fatal(err)
	}
	as := accept(t, agent)
	if as.Request.Op != "run" || as.Request.Argv[0] != "pwsh" {
		t.Fatalf("accepted %+v", as.Request)
	}
	go func() {
		_ = as.Send(wire.Control{Started: &wire.Started{ID: "abc"}})
		_ = as.Write(ctx(t), wire.KindStdout, []byte("out"))
		_ = as.Write(ctx(t), wire.KindStderr, []byte("err"))
		code := 3
		_ = as.Send(wire.Control{Exit: &wire.Ended{Code: &code}})
	}()
	var got []string
	for {
		ev, err := s.Recv(ctx(t))
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		switch {
		case ev.Kind != wire.KindControl:
			got = append(got, string(ev.Data))
		case ev.Control.Started != nil:
			got = append(got, "started")
		case ev.Control.Exit != nil:
			got = append(got, "exit")
		}
	}
	if want := "started out err exit"; join(got) != want {
		t.Fatalf("got %q, want %q", join(got), want)
	}
	// The stream is gone on both sides; PID 1 may open 32 more.
	for i := 0; i < wire.MaxStreams; i++ {
		if _, err := pid1.Open(wire.Request{Op: "status"}); err != nil {
			t.Fatalf("open %d: %v", i, err)
		}
	}
	if _, err := pid1.Open(wire.Request{Op: "status"}); err != ErrTooMany {
		t.Fatalf("the 33rd open: %v", err)
	}
}

func join(s []string) string {
	var b bytes.Buffer
	for i, x := range s {
		if i > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(x)
	}
	return b.String()
}

// A reader that stops reading holds its sender at the initial credit, and only that stream.
func TestCreditHoldsOnlyItsStream(t *testing.T) {
	pid1, agent := pair(t)
	slow, _ := pid1.Open(wire.Request{Op: "tar-out"})
	slowA := accept(t, agent)
	var sent atomic.Int64
	go func() {
		chunk := make([]byte, 16<<10)
		for i := 0; i < 64; i++ {
			if slowA.Write(context.Background(), wire.KindStdout, chunk) != nil {
				return
			}
			sent.Add(int64(len(chunk)))
		}
	}()
	time.Sleep(200 * time.Millisecond)
	if got := sent.Load(); got != wire.InitialCredit {
		t.Fatalf("the sender wrote %d bytes before any credit came back, want %d", got, wire.InitialCredit)
	}

	fast, _ := pid1.Open(wire.Request{Op: "tar-out"})
	fastA := accept(t, agent)
	payload := bytes.Repeat([]byte("0123456789abcdef"), 1<<18) // 4 MiB
	go func() {
		_ = fastA.Write(context.Background(), wire.KindStdout, payload)
		_ = fastA.Send(wire.Control{Exit: &wire.Ended{}})
	}()
	var got bytes.Buffer
	for {
		ev, err := fast.Recv(ctx(t))
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		got.Write(ev.Data)
	}
	if !bytes.Equal(got.Bytes(), payload) {
		t.Fatalf("the second stream carried %d bytes, want %d", got.Len(), len(payload))
	}
	if sent.Load() != wire.InitialCredit {
		t.Fatal("the stalled stream moved")
	}
	// Consuming the slow stream releases its sender.
	for n := int64(0); n < 64*16<<10; {
		ev, err := slow.Recv(ctx(t))
		if err != nil {
			t.Fatal(err)
		}
		n += int64(len(ev.Data))
	}
}

func TestCloseEndsTheAgentSide(t *testing.T) {
	pid1, agent := pair(t)
	s, _ := pid1.Open(wire.Request{Op: "attach", ID: "x"})
	as := accept(t, agent)
	done := make(chan error, 1)
	go func() {
		for {
			if err := as.Write(context.Background(), wire.KindStdout, make([]byte, 1<<10)); err != nil {
				done <- err
				_ = as.Send(wire.Control{Closed: true})
				return
			}
		}
	}()
	time.Sleep(50 * time.Millisecond)
	s.Close()
	select {
	case err := <-done:
		if err != ErrClosed {
			t.Fatalf("the agent's writer ended with %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("close did not reach the agent's writer")
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		pid1.mu.Lock()
		n := len(pid1.streams)
		pid1.mu.Unlock()
		if n == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the closed stream still holds a slot")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if pid1.Err() != nil {
		t.Fatalf("the connection ended: %v", pid1.Err())
	}
}

// The agent reads a call's stdin and sends its output and end on two goroutines. No credit for the stdin follows the
// end, which PID 1 would take as a violation. Calls side by side make the two wait for their turn to write.
func TestNoCreditAfterTheEnd(t *testing.T) {
	pid1, agent := pair(t)
	go func() {
		for as := range agent.Accepted() {
			go func() {
				_, _ = as.Recv(context.Background())
				go func() { _, _ = as.Recv(context.Background()) }() // grants the first record's credit
				_ = as.Send(wire.Control{Exit: &wire.Ended{}})
			}()
		}
	}()
	var calls sync.WaitGroup
	for range wire.MaxStreams / 2 {
		calls.Add(1)
		go func() {
			defer calls.Done()
			for range 1000 {
				s, err := pid1.Open(wire.Request{Op: "run"})
				if err == nil {
					err = s.Write(ctx(t), wire.KindStdin, []byte("in"))
				}
				if err != nil {
					t.Error(err)
					return
				}
				if ev, err := s.Recv(ctx(t)); err != nil || ev.Control.Exit == nil {
					t.Errorf("a call ended with %+v, %v", ev, err)
					return
				}
			}
		}()
	}
	calls.Wait()
}

func TestStreamZero(t *testing.T) {
	pid1, agent := pair(t)
	go func() { _ = pid1.SendControl(wire.Agent{Ping: &wire.Ping{Seq: 4}}) }()
	var m wire.Agent
	select {
	case b := <-agent.ControlMessages():
		if err := json.Unmarshal(b, &m); err != nil || m.Ping == nil || m.Ping.Seq != 4 {
			t.Fatalf("got %s", b)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no control message")
	}
}

// Every way an agent can break the channel ends PID 1's side with a ProtocolError.
func TestOpenerRefusesABrokenAgent(t *testing.T) {
	ctl := func(stream uint32, v any) []byte {
		b, _ := json.Marshal(v)
		return wire.AppendFrame(nil, wire.Frame{Stream: stream, Kind: wire.KindControl, Payload: b})
	}
	data := func(stream uint32, n int) []byte {
		return wire.AppendFrame(nil, wire.Frame{Stream: stream, Kind: wire.KindStdout, Payload: make([]byte, n)})
	}
	code := 0
	cases := map[string][]byte{
		"a frame on a stream never opened": ctl(9, wire.Control{Started: &wire.Started{}}),
		"data past its credit":             append(append(append(append(data(1, 65536), data(1, 65536)...), data(1, 65536)...), data(1, 65536)...), data(1, 1)...),
		"data after exit":                  append(ctl(1, wire.Control{Exit: &wire.Ended{Code: &code}}), data(1, 1)...),
		"an open from the agent":           ctl(1, wire.Control{Open: &wire.Request{Op: "run"}}),
		"close from the agent":             ctl(1, wire.Control{Close: true}),
		"a malformed control message":      wire.AppendFrame(nil, wire.Frame{Stream: 1, Kind: wire.KindControl, Payload: []byte("{")}),
		"data on stream 0":                 data(0, 1),
		"an oversized frame":               data(1, wire.MaxDataPayload+1),
		"a negative credit":                ctl(1, wire.Control{Credit: -1}),
	}
	for name, raw := range cases {
		t.Run(name, func(t *testing.T) {
			a, b := net.Pipe()
			defer a.Close()
			defer b.Close()
			pid1 := New(a, Opener)
			go func() { _, _ = io.Copy(io.Discard, b) }()
			if _, err := pid1.Open(wire.Request{Op: "run"}); err != nil {
				t.Fatal(err)
			}
			go func() { _, _ = b.Write(raw) }()
			select {
			case <-pid1.Done():
			case <-time.After(5 * time.Second):
				t.Fatal("the connection did not end")
			}
			var pe *ProtocolError
			if !errors.As(pid1.Err(), &pe) {
				t.Fatalf("ended with %v, want a protocol error", pid1.Err())
			}
		})
	}
}

func TestControlFloodIsAViolation(t *testing.T) {
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	pid1 := New(a, Opener)
	go func() {
		msg, _ := json.Marshal(wire.Agent{Pong: &wire.Pong{Seq: 1}})
		f := wire.AppendFrame(nil, wire.Frame{Stream: 0, Kind: wire.KindControl, Payload: msg})
		for i := 0; i <= controlBacklog; i++ {
			if _, err := b.Write(f); err != nil {
				return
			}
		}
	}()
	select {
	case <-pid1.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("a flood of control messages was taken")
	}
	var pe *ProtocolError
	if !errors.As(pid1.Err(), &pe) {
		t.Fatal(pid1.Err())
	}
}

// The agent ignores an open of a stream that is open and late frames for streams it has finished. It accepts a lower
// ID than one it has seen: after a restore, a new PID 1 counts from 1 again.
func TestAcceptorIgnoresOpenStreamsAndLateFrames(t *testing.T) {
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	agent := New(b, Acceptor)
	go func() { _, _ = io.Copy(io.Discard, a) }()
	open := func(id uint32) []byte {
		p, _ := json.Marshal(wire.Control{Open: &wire.Request{Op: "status"}})
		return wire.AppendFrame(nil, wire.Frame{Stream: id, Kind: wire.KindControl, Payload: p})
	}
	go func() {
		_, _ = a.Write(open(2))
		_, _ = a.Write(open(2))
		_, _ = a.Write(wire.AppendFrame(nil, wire.Frame{Stream: 7, Kind: wire.KindStdin, Payload: []byte("late")}))
		_, _ = a.Write(open(1))
	}()
	if s := accept(t, agent); s.ID() != 2 {
		t.Fatalf("first stream %d", s.ID())
	}
	if s := accept(t, agent); s.ID() != 1 {
		t.Fatalf("second stream %d, want 1: an open of an open stream was accepted", s.ID())
	}
	if agent.Err() != nil {
		t.Fatal(agent.Err())
	}
}
