package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestKeyBindingAndPodTokens(t *testing.T) {
	k, e := rsa.GenerateKey(rand.Reader, 2048)
	if e != nil {
		t.Fatal(e)
	}
	der, _ := x509.MarshalPKIXPublicKey(&k.PublicKey)
	digest := sha256.Sum256(der)
	dir := t.TempDir()
	key := filepath.Join(dir, "adbkey")
	if e = os.WriteFile(key, pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(k)}), 0440); e != nil {
		t.Fatal(e)
	}
	if _, e = mountedKey(key, hex.EncodeToString(digest[:])); e != nil {
		t.Fatal(e)
	}
	if _, e = mountedKey(key, strings.Repeat("0", 64)); e == nil {
		t.Fatal("mismatched profile key accepted")
	}
	tokens := map[string]bool{}
	for range 2 {
		home := t.TempDir()
		if e = tokenFile(home); e != nil {
			t.Fatal(e)
		}
		path := filepath.Join(home, ".emulator_console_auth_token")
		b, _ := os.ReadFile(path)
		st, _ := os.Stat(path)
		token := strings.TrimSpace(string(b))
		if _, e = hex.DecodeString(token); e != nil || len(token) != 64 || st.Mode().Perm() != 0600 || tokens[token] {
			t.Fatal("invalid or reused console credential")
		}
		tokens[token] = true
	}
}

type testDevice struct {
	restoreCalls     atomic.Int32
	started, release chan struct{}
}

func (d *testDevice) initialize(context.Context) error         { return nil }
func (d *testDevice) ready(context.Context) (string, error)    { return "123", nil }
func (d *testDevice) identity(context.Context) (string, error) { return "123", nil }
func (d *testDevice) isolation(context.Context) error          { return nil }
func (d *testDevice) syncClock(context.Context) error          { return nil }
func (d *testDevice) restore(ctx context.Context) error {
	d.restoreCalls.Add(1)
	close(d.started)
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-d.release:
		return nil
	}
}
func TestResetFencesCaptureAndDeduplicatesAfterDisconnect(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := newSupervisor(ctx, "api36-phone")
	d := &testDevice{started: make(chan struct{}), release: make(chan struct{})}
	capturing := make(chan struct{})
	s.screenshot = func(ctx context.Context) ([]byte, error) { close(capturing); <-ctx.Done(); return nil, ctx.Err() }
	watched := make(chan error, 1)
	go func() { watched <- s.watch(ctx, d, false, time.Second) }()
	for until := time.Now().Add(time.Second); !s.status().Ready; {
		if time.Now().After(until) {
			t.Fatal("startup did not finish")
		}
		time.Sleep(time.Millisecond)
	}
	view, _ := json.Marshal(s.status())
	if !bytes.Contains(view, []byte(`"reason":null`)) || s.status().LastProbeAt == nil {
		t.Fatal(string(view))
	}
	captured := make(chan error, 1)
	go func() { _, e := s.capture(); captured <- e }()
	<-capturing
	const id = "0123456789abcdef0123456789abcdef"
	r, e := s.reset(id)
	if e != nil {
		t.Fatal(e)
	}
	<-d.started
	if e = <-captured; e == nil {
		t.Fatal("capture survived reset")
	}
	if s.status().Ready || s.status().Phase != "resetting" {
		t.Fatal(s.status())
	}
	if r2, e := s.reset(id); r2 != r || e != nil {
		t.Fatal("duplicate reset did not reattach")
	}
	if _, e = s.reset(strings.Repeat("a", 32)); e == nil || e.Error() != "ANDROID_RESET_IN_PROGRESS" {
		t.Fatal(e)
	}
	close(d.release)
	<-r.done
	if r.err != nil || !s.status().Ready || d.restoreCalls.Load() != 1 {
		t.Fatal(s.status(), r.err)
	}
	if r2, e := s.reset(id); r2 != r || e != nil {
		t.Fatal("completed result was lost")
	}
	cancel()
	<-watched
	if s.status().Ready {
		t.Fatal("stop must win")
	}
}

type stalled struct{ testDevice }

func (*stalled) ready(ctx context.Context) (string, error) { <-ctx.Done(); return "", ctx.Err() }
func TestBootTimeout(t *testing.T) {
	s := newSupervisor(context.Background(), "api36-tablet")
	e := s.watch(context.Background(), &stalled{}, true, 5*time.Millisecond)
	if e == nil || failureOf(e).Reason != "BOOT_TIMEOUT" || s.status().Ready {
		t.Fatal(e)
	}
}
func TestControlArgv(t *testing.T) {
	id := strings.Repeat("a", 32)
	for _, args := range [][]string{{"adb", "open", id, "0"}, {"adb", "resume", id, "9007199254740991"}, {"reset", id}, {"status"}, {"screenshot"}} {
		if e := validate(args); e != nil {
			t.Fatal(e)
		}
	}
	for _, args := range [][]string{{"adb"}, {"adb", "open", id, "1"}, {"adb", "resume", id, "9007199254740992"}, {"adb", "open", id, "00"}, {"reset", "x"}, {"status", "extra"}, {"screenshot", "1"}, {"adb", "resume", id, "-1"}} {
		if validate(args) == nil {
			t.Fatal(args)
		}
	}
}
func TestTunnelResumeFencesOldInputAndReplaysOnlyTail(t *testing.T) {
	old, oldPeer := net.Pipe()
	defer oldPeer.Close()
	defer old.Close()
	newConn, newPeer := net.Pipe()
	defer newConn.Close()
	defer newPeer.Close()
	tun := &tunnel{id: strings.Repeat("b", 32), changed: make(chan struct{}), cancel: func() {}, forget: func(*tunnel) {}}
	input, e := tun.attach(old, 0, true)
	if e != nil {
		t.Fatal(e)
	}
	go tun.stream(old, old, 0, input)
	next := func(c net.Conn, k byte) []byte {
		t.Helper()
		c.SetReadDeadline(time.Now().Add(2 * time.Second))
		kind, b, e := readRecord(c)
		if e != nil || kind != k {
			t.Fatalf("got kind %d, %s, %v", kind, b, e)
		}
		return b
	}
	next(oldPeer, 3)
	if e = record(oldPeer, 0, []byte("once")); e != nil {
		t.Fatal(e)
	}
	next(oldPeer, 3)
	if _, e = tun.Write([]byte("abcdef")); e != nil {
		t.Fatal(e)
	}
	if string(next(oldPeer, 1)) != "abcdef" {
		t.Fatal("invalid device data")
	}
	input, e = tun.attach(newConn, 3, false)
	if e != nil || input != 4 {
		t.Fatal(input, e)
	}
	go tun.stream(newConn, newConn, 3, input)
	if !bytes.Contains(next(newPeer, 3), []byte(`"inputOffset":4`)) {
		t.Fatal("missing accepted input")
	}
	if string(next(newPeer, 1)) != "def" {
		t.Fatal("replayed released bytes")
	}
	buf := make([]byte, 4)
	if _, e = io.ReadFull(tun, buf); e != nil || string(buf) != "once" {
		t.Fatal(string(buf), e)
	}
	if _, e = tun.attach(old, 2, false); e == nil {
		t.Fatal("released offset accepted")
	}
	tun.finish("ANDROID_DEVICE_RESET")
	if !bytes.Contains(next(newPeer, 3), []byte("ANDROID_DEVICE_RESET")) {
		t.Fatal("missing reset fence")
	}
}
func TestFrameLength(t *testing.T) {
	if _, _, e := readRecord(bytes.NewReader([]byte{0, 0, 16, 0, 1})); e == nil || errors.Is(e, io.EOF) {
		t.Fatal(e)
	}
}

type replacedServer struct{ testDevice }

func (*replacedServer) identity(context.Context) (string, error) { return "456", nil }
func TestWatchdogDetectsSystemServerReplacement(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	e := newSupervisor(ctx, "api36-phone").watch(ctx, &replacedServer{}, false, time.Second)
	if e == nil || failureOf(e).Reason != "SYSTEM_SERVER_CRASH" {
		t.Fatal(e)
	}
}
