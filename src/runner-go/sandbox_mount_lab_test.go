//go:build linux

package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// The runner's half of the direct-path lab (scripts/mount-bench/direct-lab/lab.sh, plan §6.13.9): the
// runner's real mount client and file server, and in place of the apiserver a double that runs the
// sandbox's real `ctl` through `runsc exec`, as the apiserver runs it through pods/exec. Between the
// client and `ctl mount|mount-attach` the double holds each direction to a one-way delay and a byte
// rate, the relay's cost; the direct path is the real one, TLS over TCP to the sandbox's address.
// Skipped unless ORBIT_MOUNT_LAB_CONTAINER is set.
//
//	ORBIT_MOUNT_LAB_RUNSC       the runsc binary; ORBIT_MOUNT_LAB_RUNSC_ROOT its --root
//	ORBIT_MOUNT_LAB_CONTAINER   the lab sandbox's container id
//	ORBIT_MOUNT_LAB_ROOT        the worktree to serve
//	ORBIT_MOUNT_LAB_DIRECT      the sandbox's address: `mounted` offers the direct path and grants name it;
//	                            empty offers nothing, as for a runner outside the cluster
//	ORBIT_MOUNT_LAB_RTT_MS      the relay's round trip (default 12)
//	ORBIT_MOUNT_LAB_RATE        the relay's rate each way, in MB/s (default 25)
//	ORBIT_MOUNT_LAB_EVENTS      the double's log: one timestamped line per op, grant, claim and end
//	ORBIT_MOUNT_LAB_STATS       where the runner's mount stats go when the run ends
//
// It logs "mounted" once the mount is up and unmounts on SIGTERM.
func TestMountDirectLab(t *testing.T) {
	container := os.Getenv("ORBIT_MOUNT_LAB_CONTAINER")
	if container == "" {
		t.Skip("the direct-path lab runs only from scripts/mount-bench/direct-lab/lab.sh")
	}
	directFirstWait = directRetryWait // production's backoff, which this package's tests shorten
	rtt, rate := 12.0, 25.0
	if v := os.Getenv("ORBIT_MOUNT_LAB_RTT_MS"); v != "" {
		rtt, _ = strconv.ParseFloat(v, 64)
	}
	if v := os.Getenv("ORBIT_MOUNT_LAB_RATE"); v != "" {
		rate, _ = strconv.ParseFloat(v, 64)
	}
	events, err := os.OpenFile(os.Getenv("ORBIT_MOUNT_LAB_EVENTS"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	defer events.Close()
	l := &labRelay{
		runsc:  []string{os.Getenv("ORBIT_MOUNT_LAB_RUNSC"), "--root", os.Getenv("ORBIT_MOUNT_LAB_RUNSC_ROOT"), "exec", container, "/.orbit/init", "ctl"},
		direct: os.Getenv("ORBIT_MOUNT_LAB_DIRECT"),
		delay:  time.Duration(rtt / 2 * float64(time.Millisecond)),
		rate:   rate * 1e6,
		events: events,
	}
	l.f = newFakeRelay(t, l.handle)
	configureCLITestRunner(t, l.f.srv.URL)
	l.event("lab relay %.1f ms round trip, %.1f MB/s; direct path %q", rtt, rate, l.direct)

	wt := &Worktree{Path: os.Getenv("ORBIT_MOUNT_LAB_ROOT"), Session: "sDirectLab"}
	ctx, cancel := context.WithCancel(context.Background())
	mode := &sessionLiveMode{orbitMode: "auto", orbitKnown: true}
	s := &bgJobService{sessionID: wt.Session, job: &ClaimedSession{SessionID: wt.Session, WT: wt, SandboxEnabled: true, liveMode: mode},
		liveMode: mode, mode: mode.current, mountCtx: ctx, scratchDir: t.TempDir(), sessionEnded: make(chan struct{}),
		t: NewTransport(l.f.srv.URL, "runner-secret"), token: "lab-token"}
	defer func() { cancel(); s.stopSessionMounts() }()
	m, err := s.mountSlot(labSandbox)
	if err != nil {
		t.Fatal(err)
	}
	res, live, err := m.acquire(mountOptions{Mode: mountRW}, false)
	if err != nil {
		t.Fatal(err)
	}
	l.event("mounted %s", res.ID)
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
	select {
	case <-stop:
	case <-live.done:
		t.Errorf("the mount ended by itself: %v", live.err)
	}
	if p := os.Getenv("ORBIT_MOUNT_LAB_STATS"); p != "" {
		b, _ := json.Marshal(live.server.Stats())
		if err := os.WriteFile(p, b, 0o644); err != nil {
			t.Error(err)
		}
	}
	m.release(live)
	l.event("released")
}

// A stranger at the real listener (ORBIT_MOUNT_LAB_STRANGER, the sandbox's address and port, while a
// direct mount is up): without the runner's key from K, TLS refuses it before any mount message.
func TestMountDirectLabStranger(t *testing.T) {
	addr := os.Getenv("ORBIT_MOUNT_LAB_STRANGER")
	if addr == "" {
		t.Skip("the direct-path lab runs only from scripts/mount-bench/direct-lab/lab.sh")
	}
	_, other, _ := ed25519.GenerateKey(rand.Reader)
	template := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: time.Unix(0, 0), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, template, template, other.Public(), other)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name string
		cfg  *tls.Config // nil: no TLS at all
	}{
		{"no certificate", &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"orbit-mount/1"}, MinVersion: tls.VersionTLS13}},
		{"a key not from K", &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"orbit-mount/1"}, MinVersion: tls.VersionTLS13,
			Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: other}}}},
		{"no TLS", nil},
	} {
		raw, err := net.DialTimeout("tcp", addr, 5*time.Second)
		if err != nil {
			t.Fatalf("%s: the listener did not answer: %v", c.name, err)
		}
		_ = raw.SetDeadline(time.Now().Add(15 * time.Second))
		var conn net.Conn = raw
		if c.cfg != nil {
			conn = tls.Client(raw, c.cfg)
		} else if _, err := raw.Write(append(binary.BigEndian.AppendUint32(nil, 6), "HELLO?"...)); err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		// TLS 1.3 finishes the client's side before the server has checked its certificate: the refusal
		// is the first read's.
		n, err := conn.Read(make([]byte, 64))
		var ne net.Error
		switch {
		case err == nil:
			t.Errorf("%s: the listener sent %d bytes to a peer without the mount's key", c.name, n)
		case errors.As(err, &ne) && ne.Timeout():
			t.Errorf("%s: the listener held the connection open", c.name)
		default:
			t.Logf("%s: refused (%v)", c.name, err)
		}
		conn.Close()
	}
}

const labSandbox = "sbx-direct-lab"

// labRelay is the apiserver of the lab: the exec route's mount ops, each run as the real `ctl`
// subcommand in the lab's sandbox, and the mount's row as the holder each attach and claim takes
// (sandbox-exec.ts, sandbox-mount-records.ts).
type labRelay struct {
	runsc  []string // runsc exec CONTAINER /.orbit/init ctl
	direct string
	delay  time.Duration
	rate   float64
	f      *fakeRelay
	emu    sync.Mutex
	events *os.File
	mu     sync.Mutex
	holder int       // the row's holder: each attach and each claim takes the next
	held   labHolder // the socket that holds the row now
}

type labHolder interface{ superseded() }

func (l *labRelay) event(format string, a ...any) {
	l.emu.Lock()
	defer l.emu.Unlock()
	fmt.Fprintf(l.events, "%s %s\n", time.Now().UTC().Format("2006-01-02T15:04:05.000000Z"), fmt.Sprintf(format, a...))
}

func (l *labRelay) ctl(args ...string) *exec.Cmd {
	return exec.Command(l.runsc[0], append(append([]string{}, l.runsc[1:]...), args...)...)
}

// take makes h the row's holder, as op=mount (the first), op=mount-attach and a claim do; the
// socket that held it is told it was superseded, as the apiserver tells its own relays.
func (l *labRelay) take(h labHolder, first bool) int {
	l.mu.Lock()
	if first {
		l.holder = 0
	}
	l.holder++
	prev, n := l.held, l.holder
	l.held = h
	l.mu.Unlock()
	if prev != nil && prev != h {
		prev.superseded()
	}
	return n
}

func (l *labRelay) handle(_ int, w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	op, id := q.Get("op"), q.Get("id")
	l.event("op=%s", op)
	switch op {
	case "mount", "mount-attach":
		l.relay(w, r, op, id)
	case "mount-direct":
		l.grant(w, r, id)
	case "unmount":
		l.unmount(w, r, id)
	default:
		relayRefuse(w, 400, "LAB", "The lab serves mounts only.")
	}
}

// labStream is one op=mount or op=mount-attach: the client's socket and `ctl`'s stdio, kind 4 both
// ways through the relay's delay and rate, and the supervisor's words as the apiserver says them.
type labStream struct {
	l      *labRelay
	op     string
	conn   *websocket.Conn
	up     *labShaper // to the runner
	holder int
	once   sync.Once
}

func (s *labStream) superseded() {
	s.once.Do(func() {
		s.l.event("%s superseded (holder %d)", s.op, s.holder)
		s.say(map[string]any{"type": "end", "reason": "superseded", "message": "A newer attach took this mount over."}, websocket.StatusNormalClosure)
	})
}

// say sends a control message after everything already on its way, and closes with code when it is
// not zero; nothing is sent after a close.
func (s *labStream) say(v map[string]any, code websocket.StatusCode) {
	b, _ := json.Marshal(v)
	s.up.push(labItem{b: append([]byte{sandboxKindControl}, b...), close: code})
}

func (l *labRelay) relay(w http.ResponseWriter, r *http.Request, op, id string) {
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(4 << 20)
	cmd := l.ctl(op, id)
	stdin, _ := cmd.StdinPipe()
	stdout, _ := cmd.StdoutPipe()
	stderr := &labTail{}
	cmd.Stderr = stderr
	if err := cmd.Start(); err != nil {
		relayControl(conn, map[string]any{"type": "error", "message": "The sandbox could not be reached: " + err.Error()})
		conn.Close(websocket.StatusInternalError, "")
		return
	}
	s := &labStream{l: l, op: op, conn: conn, up: newLabShaper(l.rate, l.delay)}
	down := newLabShaper(l.rate, l.delay) // to the sandbox
	if op == "mount" {
		l.f.mu.Lock()
		l.f.list = fmt.Sprintf(`[{"id":%q,"state":"RUNNING","mount":{"mountId":%q,"state":"RUNNING"}}]`, labSandbox, id)
		l.f.mu.Unlock()
	}
	s.holder = l.take(s, op == "mount")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	sent := make(chan struct{})
	go func() { // to the runner, in order, closing when an item says so
		defer close(sent)
		s.up.run(func(it labItem) bool {
			if err := conn.Write(ctx, websocket.MessageBinary, it.b); err != nil {
				return false
			}
			if it.close != 0 {
				conn.Close(it.close, "")
				return false
			}
			return true
		})
	}()
	go down.run(func(it labItem) bool { _, err := stdin.Write(it.b); return err == nil })
	go func() { // the runner's kind-4 fragments, as ctl frames; its mount-report the apiserver only records
		defer func() {
			// The client is gone: the exec's stdin closes, and a ctl that does not end of it is killed.
			down.close()
			stdin.Close()
			time.AfterFunc(5*time.Second, func() { _ = cmd.Process.Kill() })
		}()
		for {
			typ, p, err := conn.Read(ctx)
			if err != nil {
				return
			}
			if typ == websocket.MessageBinary && len(p) > 1 && p[0] == sandboxKindMount {
				down.push(labItem{b: labFrame(sandboxKindMount, p[1:])})
			}
		}
	}()
	mounted, spoke := false, false
	first := true
	rd := bufio.NewReaderSize(stdout, 1<<20)
	for {
		kind, p, err := labReadFrame(rd)
		if err != nil {
			break
		}
		if kind == sandboxKindMount {
			if first && op == "mount-attach" {
				l.event("mount-attach answered (holder %d)", s.holder)
			}
			first = false
			s.up.push(labItem{b: append([]byte{sandboxKindMount}, p...)})
			continue
		}
		if kind != sandboxKindControl {
			continue
		}
		var c struct {
			Mounted  json.RawMessage `json:"mounted"`
			Attached json.RawMessage `json:"attached"`
			End      json.RawMessage `json:"end"`
			Error    *string         `json:"error"`
		}
		if json.Unmarshal(p, &c) != nil {
			continue
		}
		spoke = true
		switch {
		case c.Error != nil:
			l.event("%s error: %s", op, *c.Error)
			code := websocket.StatusInternalError
			if op == "mount" && !mounted {
				code = websocket.StatusNormalClosure
			}
			s.say(map[string]any{"type": "error", "message": *c.Error}, code)
		case c.Mounted != nil:
			mounted = true
			m := map[string]any{}
			_ = json.Unmarshal(c.Mounted, &m)
			m["type"] = "mounted"
			if l.direct != "" {
				m["direct"] = true
			}
			l.event("ctl mounted")
			s.say(m, 0)
		case c.Attached != nil: // a reattach's, which the apiserver passes on as it passes `mounted`
			m := map[string]any{}
			_ = json.Unmarshal(c.Attached, &m)
			m["type"] = "attached"
			if l.direct != "" {
				m["direct"] = true
			}
			l.event("ctl attached")
			s.say(m, 0)
		case c.End != nil:
			var e struct{ Reason, Message string }
			if json.Unmarshal(c.End, &e) != nil || e.Reason == "" {
				e.Reason = "ended"
			}
			l.event("%s end: %s %s", op, e.Reason, e.Message)
			s.say(map[string]any{"type": "end", "reason": e.Reason, "message": e.Message}, websocket.StatusNormalClosure)
		}
	}
	err = cmd.Wait()
	l.event("%s ctl exited (holder %d): %v %s", op, s.holder, err, stderr.String())
	if !spoke {
		l.mu.Lock()
		held := l.holder == s.holder
		l.mu.Unlock()
		if !held {
			s.superseded()
		} else {
			s.say(map[string]any{"type": "error", "message": "connection to the sandbox lost; reattach to the mount (" + strings.TrimSpace(stderr.String()) + ")"}, websocket.StatusInternalError)
		}
	}
	s.up.close()
	<-sent
}

// labControl is a granted op=mount-direct socket: control messages only.
type labControl struct {
	l    *labRelay
	conn *websocket.Conn
}

func (c *labControl) superseded() {
	c.l.event("direct control superseded")
	relayControl(c.conn, map[string]any{"type": "end", "reason": "superseded", "message": "A newer attach took this mount over."})
	c.conn.Close(websocket.StatusNormalClosure, "")
}

func (l *labRelay) grant(w http.ResponseWriter, r *http.Request, id string) {
	if l.direct == "" {
		relayRefuse(w, 409, "SANDBOX_MOUNT_DIRECT_OFF", "The direct path is off in this deployment.")
		return
	}
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	l.mu.Lock()
	expect := l.holder
	l.mu.Unlock()
	cmd := l.ctl("mount-direct", id)
	stderr := &labTail{}
	cmd.Stderr = stderr
	out, err := cmd.Output()
	port, words := 0, ""
	for rd := bytes.NewReader(out); ; {
		kind, p, ferr := labReadFrame(rd)
		if ferr != nil {
			break
		}
		var a struct {
			Direct struct{ Port int } `json:"direct"`
			Error  string             `json:"error"`
		}
		if kind == sandboxKindControl && json.Unmarshal(p, &a) == nil {
			port, words = a.Direct.Port, a.Error
		}
	}
	if err != nil || port != 7420 {
		l.event("grant failed: %v %s %s", err, words, stderr.String())
		relayControl(conn, map[string]any{"type": "error", "message": "The mount's daemon did not open its direct listener: " + words})
		conn.Close(websocket.StatusInternalError, "")
		return
	}
	relayControl(conn, map[string]any{"type": "direct", "address": l.direct, "port": port})
	l.event("granted %s:%d (holder %d)", l.direct, port, expect)
	c := &labControl{l: l, conn: conn}
	for {
		typ, p, err := conn.Read(context.Background())
		if err != nil {
			l.event("direct control closed")
			return
		}
		var m struct{ Type string }
		if typ != websocket.MessageBinary || len(p) < 2 || p[0] != sandboxKindControl || json.Unmarshal(p[1:], &m) != nil || m.Type != "direct-attached" {
			continue
		}
		l.mu.Lock()
		stale := l.holder != expect
		l.mu.Unlock()
		if stale { // a later attach holds the row: the claim takes nothing (SANDBOX_MOUNT_SUPERSEDED)
			c.superseded()
			return
		}
		n := l.take(c, false)
		l.event("direct-held (holder %d)", n)
		relayControl(conn, map[string]any{"type": "direct-held"})
	}
}

func (l *labRelay) unmount(w http.ResponseWriter, r *http.Request, id string) {
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	out, err := l.ctl("unmount", id).CombinedOutput()
	if err != nil {
		l.event("unmount failed: %v %s", err, out)
		relayControl(conn, map[string]any{"type": "error", "message": strings.TrimSpace(string(out))})
		conn.Close(websocket.StatusNormalClosure, "")
		return
	}
	l.event("unmounted")
	relayControl(conn, map[string]any{"type": "unmounted", "id": id})
	relayControl(conn, map[string]any{"type": "exit", "code": 0})
	conn.Close(websocket.StatusNormalClosure, "")
}

// labFrame is one supervisor frame: kind, a u32 length, the bytes (sandbox-init/protocol.go).
func labFrame(kind byte, p []byte) []byte {
	b := make([]byte, 5+len(p))
	b[0] = kind
	binary.BigEndian.PutUint32(b[1:], uint32(len(p)))
	copy(b[5:], p)
	return b
}

func labReadFrame(r io.Reader) (byte, []byte, error) {
	var h [5]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return 0, nil, err
	}
	p := make([]byte, binary.BigEndian.Uint32(h[1:]))
	_, err := io.ReadFull(r, p)
	return h[0], p, err
}

// labTail keeps the end of a process's stderr.
type labTail struct {
	mu sync.Mutex
	b  []byte
}

func (t *labTail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.b = append(t.b, p...)
	if len(t.b) > 2000 {
		t.b = t.b[len(t.b)-2000:]
	}
	return len(p), nil
}

func (t *labTail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.TrimSpace(string(t.b))
}

// labShaper is one direction of the relay: items leave in order, each once the link has carried its
// bytes at the rate and the one-way delay has passed. At most 4 MiB wait in it; past that, the side
// that feeds it waits, as the relay pauses its sender.
type labShaper struct {
	mu     sync.Mutex
	cond   *sync.Cond
	rate   float64
	delay  time.Duration
	free   time.Time // when the link has carried everything queued so far
	queue  []labItem
	bytes  int
	closed bool
}

type labItem struct {
	b     []byte
	due   time.Time
	close websocket.StatusCode // after sending b, close the socket with this code
}

func newLabShaper(rate float64, delay time.Duration) *labShaper {
	s := &labShaper{rate: rate, delay: delay}
	s.cond = sync.NewCond(&s.mu)
	return s
}

func (s *labShaper) push(it labItem) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for s.bytes > 4<<20 && !s.closed {
		s.cond.Wait()
	}
	if s.closed {
		return
	}
	now := time.Now()
	if s.free.Before(now) {
		s.free = now
	}
	s.free = s.free.Add(time.Duration(float64(len(it.b)) / s.rate * float64(time.Second)))
	it.due = s.free.Add(s.delay)
	s.queue = append(s.queue, it)
	s.bytes += len(it.b)
	s.cond.Broadcast()
}

// close lets what is queued go out and then ends run.
func (s *labShaper) close() {
	s.mu.Lock()
	s.closed = true
	s.cond.Broadcast()
	s.mu.Unlock()
}

func (s *labShaper) run(deliver func(labItem) bool) {
	for {
		s.mu.Lock()
		for len(s.queue) == 0 && !s.closed {
			s.cond.Wait()
		}
		if len(s.queue) == 0 {
			s.mu.Unlock()
			return
		}
		it := s.queue[0]
		s.queue = s.queue[1:]
		s.mu.Unlock()
		if wait := time.Until(it.due); wait > 0 {
			time.Sleep(wait)
		}
		s.mu.Lock()
		s.bytes -= len(it.b)
		s.cond.Broadcast()
		s.mu.Unlock()
		if !deliver(it) {
			s.mu.Lock()
			s.closed, s.queue = true, nil
			s.cond.Broadcast()
			s.mu.Unlock()
			return
		}
	}
}
