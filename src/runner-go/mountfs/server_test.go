package mountfs

import (
	"crypto/rand"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// A pair of ordered fragment streams. Closing either side cuts the relay.
type testLink struct {
	in, out     chan []byte
	done        chan struct{}
	once        *sync.Once
	latency     time.Duration
	gate        *sync.Mutex // held by a test to stall the writer
	host        bool
	readTimeout time.Duration // scoped override for disk-bound replies
}

func relayPair() (*testLink, *testLink) {
	a, b := make(chan []byte, 64), make(chan []byte, 64)
	done, once := make(chan struct{}), new(sync.Once)
	return &testLink{in: a, out: b, done: done, once: once, host: true}, &testLink{in: b, out: a, done: done, once: once}
}

// Bound the test's waits for the server. In the other direction the server
// already enforces handshake and liveness, and closes the link on loss.
// The test may be busy on disk, neither sending nor draining changes.
func (l *testLink) timeout() <-chan time.Time {
	if l.host {
		return nil
	}
	return time.After(8 * time.Second)
}
func (l *testLink) ReadFragment() ([]byte, error) {
	var timeout <-chan time.Time
	if l.readTimeout > 0 {
		timeout = time.After(l.readTimeout)
	} else {
		timeout = l.timeout()
	}
	select {
	case p := <-l.in:
		return p, nil
	case <-l.done:
		return nil, io.EOF
	case <-timeout:
		return nil, errors.New("timed out reading test relay")
	}
}
func (l *testLink) WriteFragment(p []byte) error {
	if l.gate != nil {
		l.gate.Lock()
		l.gate.Unlock()
	}
	if l.latency > 0 {
		time.Sleep(l.latency)
	}
	select {
	case l.out <- p:
		return nil
	case <-l.done:
		return io.EOF
	case <-l.timeout():
		return errors.New("timed out writing test relay")
	}
}
func (l *testLink) Close() error { l.once.Do(func() { close(l.done) }); return nil }

type fakeDaemon struct {
	t                *testing.T
	s                *Server
	link             *testLink
	host             *testLink // the runner's end of the first stream
	lost             <-chan struct{}
	open             *OpenBody
	next, seq, epoch uint64
	events           []*Message
}

func mustOK(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func put(t *testing.T, root, name, data string) {
	t.Helper()
	p := filepath.Join(root, name)
	mustOK(t, os.MkdirAll(filepath.Dir(p), 0755))
	mustOK(t, os.WriteFile(p, []byte(data), 0644))
}
func daemon(t *testing.T, cfg Config) *fakeDaemon {
	t.Helper()
	return daemonOnLink(t, cfg, 0)
}
func daemonOnLink(t *testing.T, cfg Config, latency time.Duration) *fakeDaemon {
	t.Helper()
	if err := Supported(); err != nil {
		t.Skip(err)
	}
	if cfg.Root == "" {
		cfg.Root = t.TempDir()
	}
	if cfg.Space == nil {
		cfg.Space = func() (uint64, uint64, error) { return 100 << 30, 50 << 30, nil }
	}
	cfg.tune.liveness = time.Minute
	rand.Read(cfg.K[:])
	rand.Read(cfg.MountID[:])
	s, err := New(cfg)
	mustOK(t, err)
	d := &fakeDaemon{t: t, s: s, next: 1, epoch: 1}
	t.Cleanup(func() {
		// The daemon goes with the test. An ended mount leaves its stream for the daemon to close
		// (Server.writer), so closing it first spares every test the 2 s fallback.
		if d.link != nil {
			d.link.Close()
		}
		s.Close()
	})
	host, peer := relayPair()
	host.latency, peer.latency = latency, latency
	host.gate = new(sync.Mutex)
	d.link, d.host = peer, host
	done := make(chan error, 1)
	go func() { var err error; d.lost, err = s.Open(host); done <- err }()
	d.open = d.receive().Body.(*OpenBody)
	d.send(&Message{Type: MsgTypeReady, Body: &ReadyBody{T2: d.open.T1, T3: d.open.T1}})
	mustOK(t, <-done)
	d.until(MsgTypeMode)
	return d
}
func (d *fakeDaemon) checkLink(err error) {
	d.t.Helper()
	if err != nil {
		if why := d.s.LossReason(); why != "" {
			d.t.Fatalf("%v: %s", err, why)
		}
		d.t.Fatal(err)
	}
}
func (d *fakeDaemon) send(m *Message) { d.t.Helper(); d.checkLink(writeMessage(d.link, m)) }
func (d *fakeDaemon) receive() *Message {
	d.t.Helper()
	w, err := readWire(d.link)
	d.checkLink(err)
	m, err := DecodeMessage(w)
	mustOK(d.t, err)
	if m.Type == MsgTypeChange || m.Type == MsgTypeTrust {
		d.seq = m.Seq
	}
	return m
}
func (d *fakeDaemon) until(typ uint8) *Message {
	d.t.Helper()
	for {
		m := d.receive()
		if m.Type == typ {
			return m
		}
		if m.Type == MsgTypeEnd {
			d.t.Fatalf("unexpected END: %+v", m.Body)
		}
		d.events = append(d.events, m)
	}
}
func (d *fakeDaemon) makeRequest(op uint16, b RequestBody) *Message {
	id := d.next
	d.next++
	return &Message{Type: MsgTypeRequest, Op: op, ID: id, Floor: id, Seq: d.seq, Body: &b}
}
func (d *fakeDaemon) reply(m *Message) *ReplyBody {
	d.t.Helper()
	d.send(m)
	// A real flush may block on the test host's disk for much longer than
	// ordinary relay traffic. Keep the allowance local to fsync replies.
	if m.Op == OpFsync || m.Op == OpFsyncdir {
		d.link.readTimeout = 2 * time.Minute
		defer func() { d.link.readTimeout = 0 }()
	}
	var result ReplyBody
	for {
		r := d.until(MsgTypeReply)
		if r.ID != m.ID || r.Op != m.Op {
			d.t.Fatalf("wrong reply %d/%d to %d/%d", r.ID, r.Op, m.ID, m.Op)
		}
		b := r.Body.(*ReplyBody)
		if r.Flags&FlagMore == 0 && len(result.Tree)+len(result.Bulk)+len(result.Entries) == 0 {
			return b
		}
		result.Tree = append(result.Tree, b.Tree...)
		result.Bulk = append(result.Bulk, b.Bulk...)
		result.Entries = append(result.Entries, b.Entries...)
		result.Errno = b.Errno
		if r.Flags&FlagMore == 0 { // SENT may be set too (amendment 2026-12-18)
			return &result
		}
	}
}
func (d *fakeDaemon) ask(op uint16, b RequestBody, want Errno) *ReplyBody {
	d.t.Helper()
	r := d.reply(d.makeRequest(op, b))
	if r.Errno != uint32(want) {
		d.t.Fatalf("op %d %+v: errno %d, want %d", op, b, r.Errno, want)
	}
	return r
}
func (d *fakeDaemon) ping() {
	d.t.Helper()
	d.send(&Message{Type: MsgTypePing, Body: &PingBody{Clock: 42}})
	if d.until(MsgTypePong).Body.(*PingBody).Clock != 42 {
		d.t.Fatal("PONG did not echo PING")
	}
}

// pingUntil pings until done holds. A PONG carries every change the watcher was told of before
// its drain (§6.3.8); inotify is told at once, ReadDirectoryChangesW when its read completes, so a
// change made just before a PING may need the next one on Windows.
func (d *fakeDaemon) pingUntil(done func() bool) {
	d.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for d.ping(); !done(); d.ping() {
		if time.Now().After(deadline) {
			d.t.Fatal("the change never arrived")
		}
	}
}
func (d *fakeDaemon) cut() {
	d.t.Helper()
	d.link.Close()
	select {
	case <-d.lost:
	case <-time.After(time.Second):
		d.t.Fatal("runner did not detach")
	}
}
func (d *fakeDaemon) attach(seq uint64, valid bool) error {
	return d.attachWithKey(seq, valid, valid)
}
func (d *fakeDaemon) attachWithKey(seq uint64, valid, accepted bool) error {
	d.t.Helper()
	host, peer := relayPair()
	d.link = peer
	done := make(chan error, 1)
	go func() { var err error; d.lost, err = d.s.Attach(host); done <- err }()
	hello := d.until(MsgTypeHello)
	h := hello.Body.(*HelloBody)
	if hello.ID != d.epoch+1 || h.MountID != d.s.cfg.MountID {
		d.t.Fatalf("wrong HELLO epoch %d or mount id", hello.ID)
	}
	var nonce [32]byte
	rand.Read(nonce[:])
	proof := MACDaemonProof(d.open.K[:], h.MountID[:], hello.ID, h.Nr[:], nonce[:])
	if !valid {
		proof[0] ^= 1
	}
	d.send(&Message{Type: MsgTypeProve, ID: hello.ID, Seq: seq, Body: &ProveBody{Macd: proof, Nd: nonce, NextID: d.next}})
	if !accepted {
		return <-done
	}
	a := d.until(MsgTypeAccept)
	if a.ID != hello.ID || a.Body.(*AcceptBody).Macr != MACRunnerProof(d.open.K[:], h.MountID[:], hello.ID, h.Nr[:], nonce[:]) {
		d.t.Fatal("incorrect ACCEPT")
	}
	d.epoch = a.ID
	mustOK(d.t, <-done)
	d.until(MsgTypeMode)
	return nil
}

// A PONG neither waits for nor queues behind READ data (plan A1): with the stream stalled and
// more than the high-water mark of READ replies queued, a PING is still answered, and its PONG
// overtakes the queued data at a message boundary.
func TestPongOvertakesQueuedReadData(t *testing.T) {
	root := t.TempDir()
	big := make([]byte, 6<<20)
	rand.Read(big)
	mustOK(t, os.WriteFile(filepath.Join(root, "big"), big, 0644))
	d := daemon(t, Config{Root: root})
	d.host.gate.Lock()
	var reads []*Message
	for i := range 6 {
		m := d.makeRequest(OpRead, RequestBody{Path: Path{"big"}, Offset: uint64(i) << 20, Size: 1 << 20})
		d.send(m)
		reads = append(reads, m)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		d.s.mu.Lock()
		queued := d.s.dataBytes
		d.s.mu.Unlock()
		if queued >= outHighWater {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("only %d bytes of READ data queued", queued)
		}
		time.Sleep(5 * time.Millisecond)
	}
	d.send(&Message{Type: MsgTypePing, Body: &PingBody{Clock: 7}})
	deadline = time.Now().Add(5 * time.Second)
	for {
		d.s.mu.Lock()
		ponged := false
		for _, w := range d.s.out {
			if m, err := DecodeMessage(w); err == nil && m.Type == MsgTypePong {
				ponged = true
			}
		}
		d.s.mu.Unlock()
		if ponged {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no PONG was produced while READ data filled the stream")
		}
		time.Sleep(5 * time.Millisecond)
	}
	d.host.gate.Unlock()
	replies := 0
	for {
		m := d.receive()
		if m.Type == MsgTypePong {
			break
		}
		if m.Type == MsgTypeReply {
			replies++
		}
	}
	if replies > 1 { // at most the one the writer held when the stream stalled
		t.Fatalf("the PONG came after %d queued READ replies", replies)
	}
	for replies < len(reads) {
		if m := d.receive(); m.Type == MsgTypeReply {
			if b := m.Body.(*ReplyBody); b.Errno != 0 || len(b.Data) != 1<<20 {
				t.Fatalf("READ %d: errno %d, %d bytes", m.ID, b.Errno, len(b.Data))
			}
			replies++
		}
	}
}

// The runner's END reaches the daemon before the stream closes. Closing a link at once can lose what
// was just written to it: this relay drops what its far side has not read, as a cut relay does, and
// TCP resets a socket closed with input unread. So an ended mount reads on and leaves the stream for
// the daemon to close; it closes the stream itself only after endLinger.
func TestEndBeforeStreamCloses(t *testing.T) {
	for _, tc := range []struct {
		name string
		end  func(d *fakeDaemon)
	}{
		{"protocol-error", func(d *fakeDaemon) {
			m := d.makeRequest(OpCreate, RequestBody{Name: "f", Mode: 0600})
			m.Floor = m.ID + 1 // ID_BELOW_FLOOR
			d.send(m)
			d.send(d.makeRequest(OpGetattr, RequestBody{})) // pipelined behind it: read, never answered
		}},
		{"unmount", func(d *fakeDaemon) { go d.s.Close() }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := daemon(t, Config{tune: tuning{endLinger: time.Minute}})
			tc.end(d)
			<-d.s.Done()
			select {
			case <-d.host.done:
				t.Fatal("the runner closed the stream before the daemon read its END")
			case <-time.After(200 * time.Millisecond):
			}
			d.until(MsgTypeEnd)
			for _, m := range d.events {
				if m.Type == MsgTypeReply {
					t.Fatalf("a reply after the mount ended: %+v", m)
				}
			}
			d.link.Close()
			select {
			case <-d.lost:
			case <-time.After(5 * time.Second):
				t.Fatal("the daemon's close did not take the stream down")
			}
		})
	}
}

// A mount whose Config leaves Space unset, as every production mount does, reads the free-space
// floor from the worktree's own file system.
func TestMountWithoutSpaceReadsTheWorktreeFileSystem(t *testing.T) {
	if err := Supported(); err != nil {
		t.Skip(err)
	}
	s, err := New(Config{Root: t.TempDir(), Runner: NewRunnerLimits(nil)})
	mustOK(t, err)
	defer s.Close()
	got, _, err := s.lim.space()
	mustOK(t, err)
	want, _, err := s.root.fsSpace()
	mustOK(t, err)
	if got == 0 || got != want {
		t.Fatalf("a mount without Space reads a file system of %d bytes; the worktree's is %d", got, want)
	}
}
