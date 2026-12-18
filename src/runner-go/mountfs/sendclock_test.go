package mountfs

import (
	"bytes"
	"crypto/rand"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The send clock (contract v1, amendment 2026-12-18): a daemon that has not named FeatureSendClock
// gets the header as before; once it has, every message the runner's stream sends carries SENT and
// the moment its bytes began to go, on one monotonic clock, for the mount's life, reattaches too.
func TestSendClockOnlyToADaemonThatNamedIt(t *testing.T) {
	root := t.TempDir()
	big := make([]byte, 1<<20) // a READ of 1 MiB is a message of two fragments
	rand.Read(big)
	mustOK(t, os.WriteFile(filepath.Join(root, "big"), big, 0644))
	d := daemon(t, Config{Root: root})

	pong := func() *Message {
		t.Helper()
		d.send(&Message{Type: MsgTypePing, Body: &PingBody{Clock: 42}})
		return d.until(MsgTypePong)
	}
	if m := pong(); m.Flags != 0 || m.Sent != 0 {
		t.Fatalf("PONG to a daemon that named nothing: flags %#x, clock %d", m.Flags, m.Sent)
	}
	read := func() *Message {
		t.Helper()
		d.send(d.makeRequest(OpRead, RequestBody{Path: Path{"big"}, Size: 1 << 20}))
		m := d.until(MsgTypeReply)
		if r := m.Body.(*ReplyBody); r.Errno != 0 || !bytes.Equal(r.Data, big) {
			t.Fatalf("READ: errno %d, %d bytes", r.Errno, len(r.Data))
		}
		return m
	}
	if m := read(); m.Flags != 0 {
		t.Fatalf("READ reply to a daemon that named nothing: flags %#x", m.Flags)
	}

	d.s.PeerFeatures([]string{"something-else", FeatureSendClock})
	start := time.Now() // before a's PING, so the stamps from a to b fall within took
	a := pong()
	if a.Flags != FlagSent || a.Sent <= 0 {
		t.Fatalf("PONG after send-clock: flags %#x, clock %d", a.Flags, a.Sent)
	}
	time.Sleep(50 * time.Millisecond)
	r := read() // the data is whole, so only the first fragment's header was stamped
	b := pong()
	took := time.Since(start)
	if r.Flags != FlagSent || b.Flags != FlagSent {
		t.Fatalf("flags %#x and %#x, want SENT", r.Flags, b.Flags)
	}
	if !(a.Sent+int64(50*time.Millisecond) <= r.Sent && r.Sent <= b.Sent && b.Sent-a.Sent <= int64(took)) {
		t.Fatalf("send clocks %d, %d, %d over %s of the test's clock", a.Sent, r.Sent, b.Sent, took)
	}

	// The feature holds for the mount's life: a reattach's stream is stamped on the same clock.
	d.cut()
	mustOK(t, d.attach(d.seq, true))
	if c := pong(); c.Flags != FlagSent || c.Sent <= b.Sent {
		t.Fatalf("PONG after a reattach: flags %#x, clock %d after %d", c.Flags, c.Sent, b.Sent)
	}
}
