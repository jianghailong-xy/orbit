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

// A runner slow on its disk, on a fast link: a reply is stamped as it goes to the link, after its
// files were read, so the daemon takes the disk's time for the runner's and not the link's, and the
// rate it measures, and the budget, do not collapse.
func TestSendClockSlowDiskFastLink(t *testing.T) {
	const disk = 80 * time.Millisecond
	d := daemon(t, Config{tune: tuning{bulkRead: func(string) { time.Sleep(disk) }}})
	d.s.PeerFeatures([]string{FeatureSendClock})
	var names []BulkName
	for _, name := range []string{"a", "b"} {
		put(t, d.s.cfg.Root, name, name+name)
		names = append(names, BulkName{name, d.ask(OpLookup, RequestBody{Name: name}, OK).Entry.Gen})
	}
	m := d.makeRequest(OpBulkread, RequestBody{Names: names})
	m.Flags = FlagPrefetch // one chunk, once both files are read
	asked := int64(time.Since(d.s.clockBase))
	d.send(m)
	r := d.until(MsgTypeReply)
	if r.Flags&FlagSent == 0 || len(r.Body.(*ReplyBody).Bulk) != 2 || r.Sent-asked < int64(disk) {
		t.Fatalf("a reply after %s on the disk: flags %#x, stamped %s after it was asked for", disk, r.Flags,
			time.Duration(r.Sent-asked))
	}
}

// A slow link: a message is stamped as its first bytes go, before the link has carried them, so the
// daemon counts the time the link takes to carry them as the link's, and never measures the link
// faster than it is.
func TestSendClockSlowLink(t *testing.T) {
	const perFragment = 40 * time.Millisecond
	root := t.TempDir()
	mustOK(t, os.WriteFile(filepath.Join(root, "big"), make([]byte, 1<<20), 0644))
	d := daemonOnLink(t, Config{Root: root}, perFragment)
	d.s.PeerFeatures([]string{FeatureSendClock})
	d.send(d.makeRequest(OpRead, RequestBody{Path: Path{"big"}, Size: 1 << 20})) // a reply of two fragments
	r := d.until(MsgTypeReply)
	arrived := int64(time.Since(d.s.clockBase))
	if r.Flags&FlagSent == 0 || arrived-r.Sent < int64(2*perFragment) {
		t.Fatalf("a message of two fragments on a link of %s each: flags %#x, arrived %s after its stamp", perFragment,
			r.Flags, time.Duration(arrived-r.Sent))
	}
}
