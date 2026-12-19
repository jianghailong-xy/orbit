package main

// The runner speaks contract §10 over API kind-4 fragments. Every rig runs the real ctl subcommand,
// socket framing, daemon, FUSE dispatcher and kernel replies. Only the privileged mount/device
// setup is replaced: a SOCK_SEQPACKET descriptor has /dev/fuse's one-syscall-per-request boundary.
import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

const testMountID = "0123456789abcdef0123456789abcdef"
const testWait = 4 * time.Second

func testOpen() openBody {
	o := openBody{Mode: 1, Tk: 1000, L: 60, MaxWrite: 1 << 20}
	copy(o.LocalKey[:], "abc0123456789def")
	rand.Read(o.K[:])
	return o
}

type testMountSystem struct {
	dev  *os.File
	d    *mountDaemon
	ln   net.Listener
	boot chan struct{}
}

func (s *testMountSystem) start(id string, o *openBody, _ []byte) (*ctlMountStream, error) {
	ctl, daemon := net.Pipe()
	s.d = newMountDaemon(mountID(id), *o, 4<<30)
	s.d.start(daemon, time.Now())
	go s.d.serveFuse(s.dev)
	go s.d.listen(s.ln)
	bound := make(chan error, 1)
	bound <- nil
	close(s.boot)
	return &ctlMountStream{Conn: ctl, loaded: s.d.ready, bound: bound, finish: func(bool) {}}, nil
}
func (s *testMountSystem) attach(string) (net.Conn, error) {
	return net.Dial("unix", s.ln.Addr().String())
}
func (s *testMountSystem) unmount(string) ([]unappliedEntry, bool, error) {
	s.d.terminate()
	entries, known := s.d.Unapplied()
	return entries, known, nil
}
func (s *testMountSystem) lost(string) ([]unappliedEntry, bool) { return s.d.Unapplied() }
func (s *testMountSystem) direct(string) (int, error)           { return s.d.openDirect() }

type testPeer struct {
	net.Conn
	mu         sync.Mutex
	events     chan *mountMessage
	controls   chan map[string]any
	autoPong   atomic.Bool
	autoStatfs atomic.Bool
	pings      atomic.Uint64
	stopped    chan struct{}
	exit       chan int
	direct     bool // the direct path's framing: whole length-prefixed messages, no supervisor frames
}

func newTestPeer(s *testMountSystem, op string, ro bool) *testPeer {
	api, ctl := net.Pipe()
	p := &testPeer{Conn: api, events: make(chan *mountMessage, 256), controls: make(chan map[string]any, 16), stopped: make(chan struct{}), exit: make(chan int, 1)}
	p.autoPong.Store(true)
	args := []string{testMountID}
	if ro {
		args = append(args, "--read-only")
	}
	go func() { defer ctl.Close(); p.exit <- ctlMountCommand(op, args, ctl, ctl, io.Discard, s) }()
	go p.read()
	return p
}

func (p *testPeer) read() {
	defer close(p.stopped)
	var wire []byte
	for {
		if p.direct {
			b, err := readMountWire(p.Conn)
			if err != nil {
				return
			}
			m, err := decodeMountMessage(b)
			if err != nil || !p.deliver(m) {
				return
			}
			continue
		}
		kind, f, err := readFrame(p.Conn)
		if err != nil {
			return
		}
		if kind == kindControl {
			var c map[string]any
			if len(wire) != 0 || json.Unmarshal(f, &c) != nil {
				return
			}
			p.controls <- c
			continue
		}
		if kind != kindMount || len(f) < 2 {
			return
		}
		wire = append(wire, f[1:]...)
		if f[0] != 0 {
			continue
		}
		m, err := decodeMountMessage(wire)
		wire = nil
		if err != nil || !p.deliver(m) {
			return
		}
	}
}

// deliver answers enabled automatic requests or queues the message.
func (p *testPeer) deliver(m *mountMessage) bool {
	if m.Type == msgTypePing {
		p.pings.Add(1)
		if p.autoPong.Load() {
			return p.write(&mountMessage{Type: msgTypePong, Body: m.Body}) == nil
		}
		return true
	}
	if m.Type == msgTypeRequest && m.Op == opStatfs && p.autoStatfs.Load() {
		return p.write(&mountMessage{Type: msgTypeReply, Op: m.Op, ID: m.ID, Body: &replyBody{
			Statfs: &statfsBody{Blocks: 1 << 22, Bfree: 1 << 21, Files: 1 << 20, Ffree: 1 << 20, Namelen: 255},
		}}) == nil
	}
	p.events <- m
	return true
}
func (p *testPeer) write(m *mountMessage) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	b, e := encodeMountMessage(m)
	if e != nil {
		return e
	}
	if p.direct {
		return writeMountWire(p.Conn, b)
	}
	for _, f := range splitMessage(b) {
		if err := writeFrame(p.Conn, kindMount, f); err != nil {
			return err
		}
	}
	return nil
}
func (p *testPeer) send(t *testing.T, m *mountMessage) {
	t.Helper()
	if err := p.write(m); err != nil {
		t.Fatal(err)
	}
}
func (p *testPeer) next(t *testing.T, typ uint8, op uint16) *mountMessage {
	t.Helper()
	select {
	case m := <-p.events:
		if m.Type != typ || m.Op != op {
			t.Fatalf("got type %d op %d (id %d), want type %d op %d", m.Type, m.Op, m.ID, typ, op)
		}
		return m
	case <-time.After(testWait):
		t.Fatalf("timed out waiting for type %d op %d", typ, op)
	}
	return nil
}
func (p *testPeer) req(t *testing.T, op uint16) *mountMessage {
	t.Helper()
	return p.next(t, msgTypeRequest, op)
}
func (p *testPeer) reply(t *testing.T, m *mountMessage, b *replyBody) {
	t.Helper()
	p.send(t, &mountMessage{Type: msgTypeReply, Op: m.Op, ID: m.ID, Body: b})
}
func (p *testPeer) control(t *testing.T, key string) map[string]any {
	t.Helper()
	select {
	case c := <-p.controls:
		if c[key] == nil {
			t.Fatalf("expected %s, got %v", key, c)
		}
		return c
	case <-time.After(testWait):
		t.Fatalf("timed out waiting for %s", key)
	}
	return nil
}
func (p *testPeer) quiet(t *testing.T) {
	t.Helper()
	select {
	case m := <-p.events:
		t.Fatalf("unexpected runner message type %d op %d", m.Type, m.Op)
	default:
	}
}

type mountRig struct {
	readBuf []byte
	*testPeer
	s       *testMountSystem
	kernel  net.Conn
	d       *mountDaemon
	id, seq uint64
	o       openBody
}

func fixture(path string, ino uint64, mode uint32, size uint64) pathEntry {
	typ := objTypeFile
	switch mode & unix.S_IFMT {
	case unix.S_IFDIR:
		typ = objTypeDir
	case unix.S_IFLNK:
		typ = objTypeLink
	}
	var p mountPath
	if path != "" {
		p = strings.Split(path, "/")
	}
	return pathEntry{Path: p, Kind: entryServed, Type: typ, Attrs: mountAttrs{Mode: mode, Nlink: 1, Size: size, Mtime: 100, Ctime: 100},
		Gen: mountGeneration{ID: mountFileID{Dev: 1, Ino: ino, Btime: int64(ino)}, Size: size, Mtime: 100, Ctime: 100, Settled: true}}
}
func entryOf(pe pathEntry) mountProtoEntry {
	name := ""
	if len(pe.Path) > 0 {
		name = pe.Path[len(pe.Path)-1]
	}
	return mountProtoEntry{Name: name, Kind: pe.Kind, Type: pe.Type, Attrs: pe.Attrs, Gen: pe.Gen, Target: pe.Target, Errno: pe.Errno}
}
func changed(pe pathEntry, mark bool) changeItem {
	return changeItem{Path: pe.Path, Kind: pe.Kind, MayChanged: mark, Type: pe.Type, Attrs: pe.Attrs, Gen: pe.Gen, Target: pe.Target, Errno: pe.Errno}
}
func newRig(t *testing.T, o openBody, files ...pathEntry) *mountRig {
	t.Helper()
	r, q := newTreeRig(t, o)
	root := fixture("", 1, unix.S_IFDIR|0755, 0)
	r.reply(t, q, &replyBody{Tree: append([]pathEntry{root}, files...)})
	r.treeLoaded(t)
	return r
}

func newTreeRig(t *testing.T, o openBody) (*mountRig, *mountMessage) {
	t.Helper()
	fds, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_SEQPACKET|unix.SOCK_CLOEXEC|unix.SOCK_NONBLOCK, 0)
	if err != nil {
		t.Fatal(err)
	}
	dev := os.NewFile(uintptr(fds[0]), "fake FUSE")
	kf := os.NewFile(uintptr(fds[1]), "fake kernel")
	k, err := net.FileConn(kf)
	kf.Close()
	if err != nil {
		t.Fatal(err)
	}
	var nonce [12]byte
	rand.Read(nonce[:])
	ln, err := net.Listen("unix", fmt.Sprintf("@orbit-mount-test-%x", nonce))
	if err != nil {
		t.Fatal(err)
	}
	s := &testMountSystem{dev: dev, ln: ln, boot: make(chan struct{})}
	r := &mountRig{s: s, kernel: k, o: o}
	r.testPeer = newTestPeer(s, "mount", o.Mode == 2)
	t.Cleanup(func() {
		r.Close()
		k.Close()
		ln.Close()
		dev.Close()
		if r.d != nil {
			r.d.mu.Lock()
			r.d.endLocked(1, "Test complete.")
			r.d.mu.Unlock()
		}
	})
	r.send(t, &mountMessage{Type: msgTypeOpen, Body: &o})
	select {
	case <-s.boot:
	case <-time.After(testWait):
		t.Fatal("mount did not start")
	}
	r.d = s.d
	r.next(t, msgTypeReady, 0)
	q := r.req(t, opTree)
	if q.ID != 1 {
		t.Fatal("TREE was not the first request")
	}
	return r, q
}

func (r *mountRig) treeLoaded(t *testing.T) {
	t.Helper()
	select {
	case <-r.d.ready:
	case <-time.After(testWait):
		t.Fatal("the daemon did not finish installing TREE")
	}
	r.control(t, "mounted")
	r.d.mu.Lock()
	r.d.tick()
	r.d.mu.Unlock()
	r.until(t, func() bool { return !r.d.confirmed.IsZero() })
}
func (r *mountRig) until(t *testing.T, pred func() bool) {
	t.Helper()
	deadline := time.Now().Add(testWait)
	for time.Now().Before(deadline) {
		r.d.mu.Lock()
		ok := pred()
		r.d.mu.Unlock()
		if ok {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("daemon state did not converge")
}
func (r *mountRig) sendChange(t *testing.T, items ...changeItem) {
	t.Helper()
	r.seq++
	r.send(t, &mountMessage{Type: msgTypeChange, Seq: r.seq, Body: &changeBody{Changes: items}})
	r.until(t, func() bool { return r.d.seq == r.seq })
}
func (r *mountRig) trust(t *testing.T, p mountPath, on bool) {
	t.Helper()
	r.seq++
	r.send(t, &mountMessage{Type: msgTypeTrust, Seq: r.seq, Body: &trustBody{Path: p, On: on}})
	r.until(t, func() bool { return r.d.seq == r.seq })
}
func (r *mountRig) issue(t *testing.T, op uint32, ino uint64, p []byte) uint64 {
	t.Helper()
	r.id++
	b := make([]byte, 40+len(p))
	native.PutUint32(b, uint32(len(b)))
	native.PutUint32(b[4:], op)
	native.PutUint64(b[8:], r.id)
	native.PutUint64(b[16:], ino)
	copy(b[40:], p)
	if _, err := r.kernel.Write(b); err != nil {
		t.Fatal(err)
	}
	return r.id
}
func (r *mountRig) answer(t *testing.T, id uint64, errno unix.Errno) []byte {
	t.Helper()
	r.kernel.SetReadDeadline(time.Now().Add(testWait))
	if r.readBuf == nil {
		r.readBuf = make([]byte, 1<<20+128)
	}
	buf := r.readBuf
	n, err := r.kernel.Read(buf)
	if err != nil {
		t.Fatalf("FUSE reply %d: %v", id, err)
	}
	if n < 16 || native.Uint64(buf[8:]) != id || int32(native.Uint32(buf[4:])) != -int32(errno) {
		t.Fatalf("FUSE reply %x, want id %d errno %s", buf[:min(n, 40)], id, errno)
	}
	return slices.Clone(buf[16:n])
}
func (r *mountRig) held(t *testing.T) {
	t.Helper()
	r.kernel.SetReadDeadline(time.Now().Add(15 * time.Millisecond))
	b := make([]byte, 256)
	n, e := r.kernel.Read(b)
	if err, ok := e.(net.Error); !ok || !err.Timeout() {
		t.Fatalf("premature kernel reply: %x (%v)", b[:n], e)
	}
}
func (r *mountRig) call(t *testing.T, op uint32, ino uint64, p []byte, e unix.Errno) []byte {
	t.Helper()
	return r.answer(t, r.issue(t, op, ino, p), e)
}
func (r *mountRig) lookup(t *testing.T, parent uint64, name string) uint64 {
	t.Helper()
	return native.Uint64(r.call(t, fLookup, parent, append([]byte(name), 0), 0))
}
func words32(v ...uint32) []byte {
	var b []byte
	for _, n := range v {
		b = native.AppendUint32(b, n)
	}
	return b
}
func words64(v ...uint64) []byte {
	var b []byte
	for _, n := range v {
		b = native.AppendUint64(b, n)
	}
	return b
}
func (r *mountRig) openFile(t *testing.T, ino uint64, flags uint32) uint64 {
	t.Helper()
	return native.Uint64(r.call(t, fOpen, ino, words32(flags, 0), 0))
}
func rwBody(fh, off uint64, size uint32, data []byte) []byte {
	b := make([]byte, 40, 40+len(data))
	native.PutUint64(b, fh)
	native.PutUint64(b[8:], off)
	native.PutUint32(b[16:], size)
	return append(b, data...)
}
func setBody(mask uint32, size, fh uint64) []byte {
	b := make([]byte, 88)
	native.PutUint32(b, mask)
	native.PutUint64(b[8:], fh)
	native.PutUint64(b[16:], size)
	return b
}
func (r *mountRig) reattach(t *testing.T, epoch uint64) *mountMessage {
	t.Helper()
	p := newTestPeer(r.s, "mount-attach", false)
	p.autoStatfs.Store(r.autoStatfs.Load())
	t.Cleanup(func() { p.Close() })
	// What ctl mount says in `mounted`, a reattach says in `attached`: a mount whose first relay was lost
	// before `mounted` learns the daemon's features from it.
	if said, _ := p.control(t, "attached")["attached"].(map[string]any); said["id"] != testMountID ||
		fmt.Sprint(said["features"]) != fmt.Sprint(mountFeatures) {
		t.Fatalf("attached %v", said)
	}
	var nr [32]byte
	rand.Read(nr[:])
	id := mountID(testMountID)
	p.send(t, &mountMessage{Type: msgTypeHello, ID: epoch, Body: &helloBody{MountID: id, Nr: nr}})
	m := p.next(t, msgTypeProve, 0)
	b := m.Body.(*proveBody)
	want := macDaemonProof(r.o.K[:], id[:], epoch, nr[:], b.Nd[:])
	if !hmac.Equal(b.Macd[:], want[:]) || bytes.Contains(b.Macd[:], r.o.K[:]) {
		t.Fatal("invalid daemon proof")
	}
	// MACr as contract §7 writes it, HMAC(K, label ‖ id ‖ e ‖ Nd ‖ Nr), not through macRunnerProof: a peer that
	// shared the daemon's helper would accept the same argument swap (SUP-LAB found one against RUN's runner).
	macr := hmac.New(sha256.New, r.o.K[:])
	macr.Write([]byte(macLabelRunner))
	macr.Write(id[:])
	macr.Write(binary.BigEndian.AppendUint64(nil, epoch))
	macr.Write(b.Nd[:])
	macr.Write(nr[:])
	var accept acceptBody
	copy(accept.Macr[:], macr.Sum(nil))
	p.send(t, &mountMessage{Type: msgTypeAccept, ID: epoch, Body: &accept})
	r.testPeer = p
	r.until(t, func() bool { return r.d.epoch == epoch })
	return m
}
