package qmp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeQEMU answers like QEMU: a greeting, then a reply to each command and an event after "stop".
func fakeQEMU(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "qmp.sock")
	l, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		c, err := l.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		_, _ = c.Write([]byte(`{"QMP": {"version": {"qemu": {"major": 10}}, "capabilities": []}}` + "\r\n"))
		r := bufio.NewReader(c)
		for {
			line, err := r.ReadBytes('\n')
			if err != nil {
				return
			}
			var m struct {
				Execute string `json:"execute"`
				ID      string `json:"id"`
			}
			_ = json.Unmarshal(line, &m)
			switch m.Execute {
			case "qmp_capabilities":
				_, _ = c.Write([]byte(`{"return": {}, "id": "` + m.ID + `"}` + "\r\n"))
			case "query-status":
				_, _ = c.Write([]byte(`{"return": {"status": "paused", "running": false}, "id": "` + m.ID + `"}` + "\r\n"))
			case "stop":
				_, _ = c.Write([]byte(`{"timestamp": {"seconds": 1, "microseconds": 2}, "event": "STOP"}` + "\r\n"))
				_, _ = c.Write([]byte(`{"return": {}, "id": "` + m.ID + `"}` + "\r\n"))
			case "quit":
				_, _ = c.Write([]byte(`{"return": {}, "id": "` + m.ID + `"}` + "\r\n"))
				return
			default:
				_, _ = c.Write([]byte(`{"error": {"class": "CommandNotFound", "desc": "The command ` + m.Execute + ` has not been found"}, "id": "` + m.ID + `"}` + "\r\n"))
			}
		}
	}()
	return path
}

func TestClient(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	c, err := Dial(ctx, fakeQEMU(t))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	var st struct {
		Status string `json:"status"`
	}
	if err := c.Execute(ctx, "query-status", nil, &st); err != nil || st.Status != "paused" {
		t.Fatalf("query-status: %+v, %v", st, err)
	}
	var qe *Error
	if err := c.Execute(ctx, "nope", map[string]any{"x": 1}, nil); !errors.As(err, &qe) || qe.Class != "CommandNotFound" {
		t.Fatalf("an unknown command: %v", err)
	}
	if err := c.Execute(ctx, "stop", nil, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-c.Events():
		if ev.Name != "STOP" {
			t.Fatalf("event %+v", ev)
		}
	case <-ctx.Done():
		t.Fatal("no STOP event")
	}
	if err := c.Execute(ctx, "quit", nil, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case <-c.Done():
	case <-ctx.Done():
		t.Fatal("the connection did not end with QEMU")
	}
	if err := c.Execute(ctx, "query-status", nil, nil); err == nil || !strings.Contains(err.Error(), "ended") {
		t.Fatalf("a command after the end: %v", err)
	}
}

// lateConn returns from Write only once the connection has ended, so the reply and the end are both there to read.
type lateConn struct {
	net.Conn
	ended <-chan struct{}
}

func (c lateConn) Write(b []byte) (int, error) {
	n, err := c.Conn.Write(b)
	<-c.ended
	return n, err
}

// QEMU answers "quit" and exits at once: the answer is what the command returns, however late it is looked at.
func TestAReplyBeforeTheEndIsReturned(t *testing.T) {
	for range 50 {
		near, far := net.Pipe()
		done := make(chan struct{})
		c := &Client{conn: lateConn{near, done}, pending: map[string]chan reply{}, events: make(chan Event, 1), done: done}
		go c.read(bufio.NewReader(near))
		go func() {
			_, _ = bufio.NewReader(far).ReadBytes('\n')
			_, _ = far.Write([]byte(`{"return": {}, "id": "1"}` + "\r\n"))
			far.Close()
		}()
		if err := c.Execute(t.Context(), "quit", nil, nil); err != nil {
			t.Fatal(err)
		}
	}
}
