//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"orbit/vm-init/internal/agent"
	"orbit/vm-init/internal/ctl"
	"orbit/vm-init/internal/mux"
	"orbit/vm-init/internal/wire"
)

const checkLimit = time.Minute

type server struct {
	a         *agent.Agent
	redrawing string // desktop.go's file
}

// serve answers ctl calls on the unix socket at path until the process ends.
func serve(a *agent.Agent, path, redrawing string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	l, err := listen(path)
	if err != nil {
		return err
	}
	if err := a.Start(); err != nil {
		return fmt.Errorf("starting: %w", err)
	}
	a.Log.Printf("orbit-mac-agent %s for %s on %s", a.Version, a.Profile, path)
	return (&server{a, redrawing}).accept(l)
}

// listen takes the place of a socket whose serve is gone, never of one that still answers.
func listen(path string) (net.Listener, error) {
	if c, err := net.Dial("unix", path); err == nil {
		c.Close()
		return nil, fmt.Errorf("another orbit-mac-agent serves %s", path)
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	old := syscall.Umask(0o177)
	defer syscall.Umask(old)
	return net.Listen("unix", path)
}

func (s *server) accept(l net.Listener) error {
	for {
		c, err := l.Accept()
		if err != nil {
			return err
		}
		go s.handle(&ctl.Stream{Conn: c})
	}
}

func send(c net.Conn, m wire.Control) error {
	return ctl.WritePacket(c, wire.KindControl, ctl.Encode(m))
}

// handle is one ctl call: its request, then what the agent answers.
func (s *server) handle(c net.Conn) {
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
		_ = send(c, wire.Control{Error: "The request is not valid JSON."})
		return
	}
	if err := ctl.CheckMacRequest(req); err != nil {
		_ = send(c, wire.Control{Error: err.Error()})
		return
	}
	answer := func(v any) { _ = send(c, wire.Control{Status: ctl.Encode(v)}) }
	switch req.Op {
	case "status":
		answer(s.a.Status())
	case "set-time":
		t, _ := time.Parse(time.RFC3339Nano, req.UTC) // CheckMacRequest has parsed it
		if err := s.a.SetTime(t); err != nil {
			_ = send(c, wire.Control{Error: "Setting the clock failed: " + err.Error()})
			return
		}
		start := time.Now()
		now := start.UTC().Format(time.RFC3339Nano)
		if err := os.WriteFile(s.redrawing, []byte(now), 0o600); err != nil {
			s.a.Log.Printf("a screenshot will not wait for the desktop: %v", err)
		} else {
			go func() {
				if err := watchDesktop(s.redrawing); err != nil {
					s.a.Log.Printf("watching the desktop: %v", err)
					return
				}
				s.a.Log.Printf("the desktop is whole %.1f s after the clock was set", time.Since(start).Seconds())
			}()
		}
		answer(wire.SetTime{UTC: now})
	case "check-network":
		ctx, cancel := context.WithTimeout(context.Background(), checkLimit)
		defer cancel()
		ck := s.a.Network(ctx, *req.Network)
		ck.Name = wire.CheckNetwork
		answer(ck)
	default:
		s.relay(c, buf, req)
	}
}

// relay opens the call on the agent and passes the client's stdin and resizes in and the agent's records out, until the
// call ends or the client goes. Each call has an agent channel of its own, so none waits for another. A client that
// goes leaves its command running for a later attach.
func (s *server) relay(c net.Conn, buf []byte, req wire.Request) {
	near, far := net.Pipe()
	defer near.Close()
	go func() {
		_ = s.a.Serve(far)
		far.Close()
	}()
	st, err := mux.New(near, mux.Opener).Open(req)
	if err != nil {
		_ = send(c, wire.Control{Error: err.Error()})
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		defer cancel()
		for {
			p, err := ctl.ReadPacket(c, buf)
			if err != nil {
				return
			}
			switch p[0] {
			case wire.KindStdin:
				// It fails when the call has ended, whose exit record is still to go out: only the client's going cancels.
				_ = st.Write(ctx, wire.KindStdin, p[1:])
			case wire.KindControl:
				var m wire.Control
				if json.Unmarshal(p[1:], &m) == nil && m.Resize != nil {
					_ = st.Send(wire.Control{Resize: m.Resize})
				}
			}
		}
	}()
	for {
		ev, err := st.Recv(ctx)
		if err != nil {
			return
		}
		if ev.Kind != wire.KindControl {
			err = ctl.WritePacket(c, ev.Kind, ev.Data)
		} else {
			err = send(c, ev.Control)
		}
		if err != nil || ev.Kind == wire.KindControl && ev.Control.Final() {
			return
		}
	}
}
