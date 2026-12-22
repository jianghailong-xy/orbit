//go:build !windows

package ctl

import (
	"bytes"
	"errors"
	"net"
	"strings"
	"testing"

	"orbit/vm-init/internal/wire"
)

func TestExitCodes(t *testing.T) {
	code := func(c int) *int { return &c }
	for _, c := range []struct {
		e    wire.Ended
		want int
	}{
		{wire.Ended{Code: code(0)}, 0},
		{wire.Ended{Code: code(3)}, 3},
		{wire.Ended{Code: code(-1073741819)}, 1},
		{wire.Ended{Code: code(259)}, 1},
		{wire.Ended{Code: code(137), Killed: wire.KilledByCtl}, 137},
		{wire.Ended{Killed: wire.KilledUnattached, Code: code(137)}, ExitLost},
		{wire.Ended{Killed: wire.KilledReset}, ExitLost},
		{wire.Ended{Killed: wire.KilledSandboxStop}, ExitLost},
	} {
		if got := exitCode(&c.e); got != c.want {
			t.Errorf("%+v: %d, want %d", c.e, got, c.want)
		}
	}
}

// Over a stream socket packets keep their bounds, and one past the limit is refused by its length alone.
func TestStreamPackets(t *testing.T) {
	x, y := net.Pipe()
	defer x.Close()
	defer y.Close()
	w, r := &Stream{x}, &Stream{y}
	big := bytes.Repeat([]byte("x"), MaxPacket-1)
	go func() {
		_ = WritePacket(w, wire.KindStdin, nil)
		_ = WritePacket(w, wire.KindStdout, big)
		_, _ = x.Write([]byte{0, 1, 0x40, 1}) // MaxPacket+1
	}()
	buf := make([]byte, MaxPacket+1)
	if p, err := ReadPacket(r, buf); err != nil || len(p) != 1 || p[0] != wire.KindStdin {
		t.Fatalf("an empty stdin record came as %v, %v", p, err)
	}
	if p, err := ReadPacket(r, buf); err != nil || !bytes.Equal(p[1:], big) {
		t.Fatalf("the largest packet came as %d bytes, %v", len(p), err)
	}
	if _, err := ReadPacket(r, buf); !errors.Is(err, ErrOversized) {
		t.Fatalf("a packet over the limit gave %v", err)
	}
	if err := WritePacket(w, wire.KindStdout, append(big, 'x')); !errors.Is(err, ErrOversized) {
		t.Fatalf("writing one gave %v", err)
	}
}

func TestVerbs(t *testing.T) {
	win, mac := Windows(""), Mac("")
	id := "0123456789abcdef"
	for _, c := range []struct {
		args     string
		win, mac bool
	}{
		{"status", true, true},
		{"run --frames", true, true},
		{"run", false, false},
		{"attach --frames " + id + " 12", true, true},
		{"attach --frames " + id + " -1", false, false},
		{"attach --frames nope 0", false, false},
		{"kill " + id, true, true},
		{`tar-in C:\work`, true, false},
		{"tar-out /Users/orbit/work", false, true},
		{"tar-in work", false, false},
		{"screenshot", true, false}, // orbit-mac-agent answers it before it gets here
		{"reset " + id + id, true, false},
		{"set-time 2026-12-22T08:00:00.5Z", false, true},
		{"set-time now", false, false},
		{"check-network", false, true},
		{"sh -c id", false, false},
	} {
		if _, ok := win.parse(strings.Fields(c.args)); ok != c.win {
			t.Errorf("orbit-win-init ctl %s: accepted %v", c.args, ok)
		}
		if _, ok := mac.parse(strings.Fields(c.args)); ok != c.mac {
			t.Errorf("orbit-mac-agent ctl %s: accepted %v", c.args, ok)
		}
	}
}
