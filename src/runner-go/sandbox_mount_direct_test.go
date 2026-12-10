package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"orbit/mountfs"
)

// The direct path's runner side (plan §6.13.9): a daemon double listens on loopback behind the
// apiserver's grant, and the relay double of sandbox_mount_test.go carries the mount and its fallback.

func init() { directFirstWait = 100 * time.Millisecond } // the tests' backoff: 100 ms, doubling

type mountDirectDouble struct {
	t        *testing.T
	f        *mountTestRelay
	ln       net.Listener
	allow    chan struct{} // when set, each grant waits for a value from it before answering
	claimed  chan struct{}
	mu       sync.Mutex
	wrongKey bool   // present a key not derived from K: a daemon without the mount's key
	refuse   string // answer every grant with this refusal
	grants   int
	claims   int
	tlsFails int
	controls []*websocket.Conn
}

func newDirectRelay(t *testing.T) (*mountTestRelay, *mountDirectDouble) {
	f := newMountTestRelay(t)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	d := &mountDirectDouble{t: t, f: f, ln: ln, claimed: make(chan struct{}, 16)}
	f.direct = d
	go d.serve()
	return f, d
}

// grant is the apiserver's op=mount-direct: the daemon's address, then `direct-held` for each claim.
func (d *mountDirectDouble) grant(t *testing.T, conn *websocket.Conn) {
	d.mu.Lock()
	d.grants++
	refuse, allow := d.refuse, d.allow
	d.mu.Unlock()
	if allow != nil {
		select {
		case <-allow:
		case <-t.Context().Done():
			return
		}
	}
	if refuse == "-" {
		// The apiserver's own failure, which carries no code.
		relayControl(conn, map[string]any{"type": "error", "message": "The mount's daemon did not open its direct listener."})
		return
	}
	if refuse != "" {
		relayControl(conn, map[string]any{"type": "error", "code": refuse, "message": "The direct path is not available."})
		return
	}
	relayControl(conn, map[string]any{"type": "direct", "address": "127.0.0.1", "port": d.ln.Addr().(*net.TCPAddr).Port})
	d.mu.Lock()
	d.controls = append(d.controls, conn)
	d.mu.Unlock()
	for {
		typ, b, err := conn.Read(context.Background())
		if err != nil {
			return
		}
		if typ != websocket.MessageBinary || len(b) < 2 || b[0] != sandboxKindControl {
			t.Error("a control socket carried a mount frame")
			return
		}
		var c struct{ Type string }
		if err := json.Unmarshal(b[1:], &c); err != nil {
			t.Error(err)
			return
		}
		switch c.Type {
		case "direct-attached":
			d.mu.Lock()
			d.claims++
			d.mu.Unlock()
			relayControl(conn, map[string]any{"type": "direct-held"})
			d.claimed <- struct{}{}
		case "mount-report":
		default:
			t.Errorf("unexpected control %q", c.Type)
		}
	}
}

// serve is the daemon's direct listener: TLS keyed from K, then HELLO, PROVE and ACCEPT.
func (d *mountDirectDouble) serve() {
	for {
		raw, err := d.ln.Accept()
		if err != nil {
			return
		}
		go d.handshake(raw)
	}
}

func (d *mountDirectDouble) handshake(raw net.Conn) {
	t := d.t
	d.f.mu.Lock()
	prev := d.f.last
	d.f.mu.Unlock()
	id, err := hex.DecodeString(prev.id)
	if err != nil {
		t.Error(err)
		raw.Close()
		return
	}
	daemon, runner := mountfs.DirectKeys(prev.open.K[:], id)
	d.mu.Lock()
	if d.wrongKey {
		_, daemon, _ = ed25519.GenerateKey(rand.Reader)
	}
	d.mu.Unlock()
	cfg, err := mountfs.DirectTLS(daemon, runner.Public().(ed25519.PublicKey))
	if err != nil {
		t.Error(err)
		raw.Close()
		return
	}
	conn := tls.Server(raw, cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.HandshakeContext(ctx); err != nil {
		d.mu.Lock()
		d.tlsFails++
		d.mu.Unlock()
		raw.Close()
		return
	}
	p := &mountTestPeer{direct: conn, id: prev.id, open: prev.open, replies: make(chan *mountfs.Message, 8)}
	m, err := p.read()
	if err != nil {
		t.Error(err)
		return
	}
	hello, ok := m.Body.(*mountfs.HelloBody)
	if !ok || hex.EncodeToString(hello.MountID[:]) != prev.id || m.ID < 2 {
		t.Error("invalid direct HELLO")
		return
	}
	var nonce [32]byte
	rand.Read(nonce[:])
	proof := mountfs.MACDaemonProof(p.open.K[:], hello.MountID[:], m.ID, hello.Nr[:], nonce[:])
	if err := p.send(&mountfs.Message{Type: mountfs.MsgTypeProve, ID: m.ID, Floor: 2, Body: &mountfs.ProveBody{Nd: nonce, Macd: proof, NextID: 3}}); err != nil {
		t.Error(err)
		return
	}
	accept, err := p.read()
	if err != nil {
		t.Error(err)
		return
	}
	if b, ok := accept.Body.(*mountfs.AcceptBody); !ok || b.Macr != mountfs.MACRunnerProof(p.open.K[:], hello.MountID[:], m.ID, hello.Nr[:], nonce[:]) {
		t.Error("the runner did not prove itself on the direct path")
		return
	}
	d.f.mu.Lock()
	d.f.last = p
	d.f.mu.Unlock()
	d.f.accepted <- p
	p.serve()
}

func (d *mountDirectDouble) waitClaim(t *testing.T) {
	t.Helper()
	select {
	case <-d.claimed:
	case <-time.After(6 * time.Second):
		t.Fatal("the runner did not claim the mount for the direct path")
	}
}

func (d *mountDirectDouble) counts() (grants, claims, tlsFails int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.grants, d.claims, d.tlsFails
}

func directWrite(id uint64, text string) *mountfs.Message {
	return &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpWrite, ID: id, Floor: 2,
		Body: &mountfs.RequestBody{Path: mountfs.Path{"work.txt"}, Append: true, Data: []byte(text)}}
}

func (f *mountTestRelay) ops() []string {
	var ops []string
	for i := range f.count() {
		ops = append(ops, f.call(i).query.Get("op"))
	}
	return ops
}

// The direct connection cut under writes in flight: the client falls back through op=mount-attach, the
// daemon sends what waits again, each write lands once, and the client goes direct again later.
func TestMountDirectCutFallsBackToRelay(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	f, d := newDirectRelay(t)
	d.allow = make(chan struct{}, 4)
	d.allow <- struct{}{}
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sDirectCut")
	before, err := os.ReadFile(filepath.Join(wt.Path, "work.txt"))
	if err != nil {
		t.Fatal(err)
	}
	s, _ := f.service(t, wt, t.TempDir())
	m, _ := s.mountSlot(testSandbox)
	_, live, err := m.acquire(mountOptions{Mode: mountRW}, false)
	if err != nil {
		t.Fatal(err)
	}
	if p := f.next(t); p.direct != nil {
		t.Fatal("the first stream must be the relay's: OPEN carries K")
	}
	direct := f.next(t)
	if direct.direct == nil {
		t.Fatal("the runner did not go direct once the tree was in")
	}
	d.waitClaim(t)
	first := direct.reply(t, directWrite(2, "direct\n"))
	if first.Errno != 0 {
		t.Fatal(first.Errno)
	}
	// The middle of a workload: four writes in flight, and the connection cut under them.
	for i := uint64(3); i <= 6; i++ {
		if err := direct.send(directWrite(i, fmt.Sprintf("w%d\n", i))); err != nil {
			t.Fatal(err)
		}
	}
	direct.direct.(*tls.Conn).NetConn().Close()
	back := f.next(t)
	if back.direct != nil {
		t.Fatal("the fallback did not go through the relay")
	}
	// The daemon sends again what waits for an answer, in id order: the id table answers a write it
	// ran before the cut, and runs one it never saw.
	for i := uint64(3); i <= 6; i++ {
		if r := back.reply(t, directWrite(i, fmt.Sprintf("w%d\n", i))); r.Errno != 0 {
			t.Fatal(i, r.Errno)
		}
	}
	if again := back.reply(t, directWrite(2, "direct\n")); again.Errno != 0 || again.GenAfter != first.GenAfter {
		t.Fatal("a write answered before the cut ran again", again)
	}
	// And direct again after the backoff.
	d.allow <- struct{}{}
	direct = f.next(t)
	if direct.direct == nil {
		t.Fatal("the runner did not go direct again")
	}
	d.waitClaim(t)
	if r := direct.reply(t, directWrite(7, "again\n")); r.Errno != 0 {
		t.Fatal(r.Errno)
	}
	// Each write once. Writes in flight together run in no set order, as the kernel's do.
	b, err := os.ReadFile(filepath.Join(wt.Path, "work.txt"))
	added, ok := strings.CutPrefix(string(b), string(before))
	if err != nil || !ok || len(added) != len("direct\nw3\nw4\nw5\nw6\nagain\n") {
		t.Fatalf("%q %v", b, err)
	}
	for _, line := range []string{"direct\n", "w3\n", "w4\n", "w5\n", "w6\n", "again\n"} {
		if strings.Count(added, line) != 1 {
			t.Fatalf("%q holds %q %d times", added, line, strings.Count(added, line))
		}
	}
	if !live.server.Barrier(t.Context()) {
		t.Fatal("barrier not acknowledged")
	}
	want := []string{"mount", "mount-direct", "mount-attach", "mount-direct"}
	if ops := f.ops(); fmt.Sprint(ops) != fmt.Sprint(want) {
		t.Fatalf("calls %v, want %v", ops, want)
	}
	m.release(live)
	if f.call(f.count()-1).query.Get("op") != "unmount" {
		t.Fatal("last per-call holder did not unmount")
	}
}

// The first relay lost after the tree and before `mounted`, as live behind a 5.5 MB TREE on a slow relay:
// the reattach's `attached` still brings the daemon's features and the direct offer, so the mount goes
// direct with write-behind instead of staying on the relay for its life (live: 2.95 s per 1 MiB WRITE).
func TestMountDirectAfterRelayLostBeforeMounted(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	f, d := newDirectRelay(t)
	f.writeBehind = true
	f.dropBeforeMounted = 1
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sDirectAfterLoss")
	s, _ := f.service(t, wt, t.TempDir())
	m, _ := s.mountSlot(testSandbox)
	_, live, err := m.acquire(mountOptions{Mode: mountRW}, false)
	if err != nil {
		t.Fatal(err)
	}
	if p := f.next(t); p.direct != nil {
		t.Fatal("the reattach must go through the relay")
	}
	direct := f.next(t)
	if direct.direct == nil {
		t.Fatal("the runner did not go direct after a reattach that offered it")
	}
	d.waitClaim(t)
	if !live.server.WriteBehind() {
		t.Fatal("write-behind is off after the reattach")
	}
	if r := direct.reply(t, directWrite(2, "direct\n")); r.Errno != 0 {
		t.Fatal(r.Errno)
	}
	want := []string{"mount", "mount-attach", "mount-direct"}
	if ops := f.ops(); fmt.Sprint(ops) != fmt.Sprint(want) {
		t.Fatalf("calls %v, want %v", ops, want)
	}
	m.release(live)
}

// A daemon that cannot show the mount's key is refused in TLS, before any mount message: the mount stays
// on the relay, no bad proof is spent, and after 3 such attempts the client stops asking. A grant refused
// for good stops it at once.
func TestMountDirectRefusals(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	for _, c := range []struct {
		name     string
		wrongKey bool
		refuse   string
		grants   int
	}{
		{name: "daemon without the key", wrongKey: true, grants: directMaxTries},
		{name: "unsupported image", refuse: "SANDBOX_MOUNT_DIRECT_UNSUPPORTED", grants: 1},
		{name: "failure without a code", refuse: "-", grants: directMaxTries},
	} {
		t.Run(c.name, func(t *testing.T) {
			f, d := newDirectRelay(t)
			d.wrongKey, d.refuse = c.wrongKey, c.refuse
			configureCLITestRunner(t, f.srv.URL)
			wt := sessionWorktree(t, "sDirectRefused")
			s, _ := f.service(t, wt, t.TempDir())
			m, _ := s.mountSlot(testSandbox)
			_, live, err := m.acquire(mountOptions{Mode: mountRW}, false)
			if err != nil {
				t.Fatal(err)
			}
			relay := f.next(t)
			// Waits of 100, 200 and 400 ms: give the client time for each, and some to try a fourth.
			deadline := time.Now().Add(3 * time.Second)
			for time.Now().Before(deadline) {
				if grants, _, _ := d.counts(); grants >= c.grants {
					break
				}
				time.Sleep(20 * time.Millisecond)
			}
			time.Sleep(1500 * time.Millisecond)
			grants, claims, tlsFails := d.counts()
			if grants != c.grants || claims != 0 {
				t.Fatalf("%d grants and %d claims, want %d and none", grants, claims, c.grants)
			}
			if c.wrongKey && tlsFails != c.grants {
				t.Fatalf("%d TLS refusals for %d grants", tlsFails, grants)
			}
			select {
			case <-live.server.Done():
				t.Fatal("the mount ended")
			default:
			}
			// Three refused daemons would be three bad proofs had any reached the handshake: the
			// mount would have ended. It still serves on the relay.
			if r := relay.reply(t, directWrite(2, "relay\n")); r.Errno != 0 {
				t.Fatal(r.Errno)
			}
			m.release(live)
		})
	}
}

// The control socket lost under a direct stream, as an apiserver deploy closes it: the stream goes on,
// and a new grant's socket claims the row back.
func TestMountDirectControlLossKeepsTheStream(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	f, d := newDirectRelay(t)
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sDirectControl")
	s, _ := f.service(t, wt, t.TempDir())
	m, _ := s.mountSlot(testSandbox)
	_, live, err := m.acquire(mountOptions{Mode: mountRW}, false)
	if err != nil {
		t.Fatal(err)
	}
	f.next(t)
	direct := f.next(t)
	d.waitClaim(t)
	d.mu.Lock()
	ctl := d.controls[len(d.controls)-1]
	d.mu.Unlock()
	_ = ctl.Close(websocket.StatusServiceRestart, "deploy")
	if r := direct.reply(t, directWrite(2, "during\n")); r.Errno != 0 {
		t.Fatal(r.Errno)
	}
	d.waitClaim(t)
	if r := direct.reply(t, directWrite(3, "after\n")); r.Errno != 0 {
		t.Fatal(r.Errno)
	}
	if grants, claims, _ := d.counts(); grants != 2 || claims != 2 {
		t.Fatalf("%d grants and %d claims, want 2 and 2", grants, claims)
	}
	want := []string{"mount", "mount-direct", "mount-direct"}
	if ops := f.ops(); fmt.Sprint(ops) != fmt.Sprint(want) {
		t.Fatalf("calls %v, want %v", ops, want)
	}
	m.release(live)
}
