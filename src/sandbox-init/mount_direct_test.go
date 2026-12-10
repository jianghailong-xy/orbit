package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// The direct path (plan §6.13) on the daemon's side, in the rig of mount_harness_test.go: the real
// ctl subcommand, daemon and listener, with the runner played by the test over real TLS.

// openDirectListener runs `ctl mount-direct` against the rig and returns the port it printed. The
// listener binds a free loopback port instead of 7420.
func (r *mountRig) openDirectListener(t *testing.T) int {
	t.Helper()
	old := mountDirectAddr
	mountDirectAddr = "127.0.0.1:0"
	t.Cleanup(func() { mountDirectAddr = old })
	api, ctl := net.Pipe()
	defer api.Close()
	done := make(chan int, 1)
	go func() {
		defer ctl.Close()
		done <- ctlMountCommand("mount-direct", []string{testMountID}, ctl, ctl, io.Discard, r.s)
	}()
	kind, payload, err := readFrame(api)
	if err != nil || kind != kindControl {
		t.Fatalf("ctl mount-direct printed kind %d (%v)", kind, err)
	}
	var c struct{ Direct struct{ Port int } }
	if err := json.Unmarshal(payload, &c); err != nil || c.Direct.Port == 0 {
		t.Fatalf("ctl mount-direct printed %s", payload)
	}
	if code := <-done; code != 0 {
		t.Fatalf("ctl mount-direct exited %d", code)
	}
	return c.Direct.Port
}

// runnerTLS is the runner's end of the direct path: the runner key of k, admitting the daemon key
// of daemonK.
func runnerTLS(t *testing.T, k, daemonK []byte) *tls.Config {
	t.Helper()
	id := mountID(testMountID)
	_, runner := directKeys(k, id[:])
	daemon, _ := directKeys(daemonK, id[:])
	cfg, err := directTLS(runner, daemon.Public().(ed25519.PublicKey))
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func dialDirect(t *testing.T, port int, cfg *tls.Config) (*tls.Conn, error) {
	t.Helper()
	raw, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { raw.Close() })
	c := tls.Client(raw, cfg)
	c.SetDeadline(time.Now().Add(testWait))
	if err := c.Handshake(); err != nil {
		return nil, err
	}
	return c, nil
}

// helloAccept runs the runner's half of §6.5's handshake on c, with a correct MACr unless bad.
func helloAccept(t *testing.T, c net.Conn, k []byte, epoch uint64, bad bool) (*mountMessage, error) {
	t.Helper()
	id := mountID(testMountID)
	var nr [32]byte
	rand.Read(nr[:])
	if err := writeMountMsg(c, &mountMessage{Type: msgTypeHello, ID: epoch, Body: &helloBody{MountID: id, Nr: nr}}); err != nil {
		return nil, err
	}
	m, err := readMountMsg(c)
	if err != nil {
		return nil, err
	}
	b, ok := m.Body.(*proveBody)
	want := macDaemonProof(k, id[:], epoch, nr[:], b.Nd[:])
	if m.Type != msgTypeProve || !ok || !hmac.Equal(b.Macd[:], want[:]) {
		t.Fatal("invalid daemon proof on the direct path")
	}
	macr := hmac.New(sha256.New, k)
	macr.Write([]byte(macLabelRunner))
	macr.Write(id[:])
	macr.Write(binary.BigEndian.AppendUint64(nil, epoch))
	macr.Write(b.Nd[:])
	macr.Write(nr[:])
	var accept acceptBody
	copy(accept.Macr[:], macr.Sum(nil))
	if bad {
		accept.Macr[0] ^= 1
	}
	return m, writeMountMsg(c, &mountMessage{Type: msgTypeAccept, ID: epoch, Body: &accept})
}

// directAttach makes the direct path the mount's stream, as a Cloud runner does after a grant.
func (r *mountRig) directAttach(t *testing.T, port int, epoch uint64) *mountMessage {
	t.Helper()
	c, err := dialDirect(t, port, runnerTLS(t, r.o.K[:], r.o.K[:]))
	if err != nil {
		t.Fatal("the mount's own runner was refused:", err)
	}
	c.SetDeadline(time.Time{})
	prove, err := helloAccept(t, c, r.o.K[:], epoch, false)
	if err != nil {
		t.Fatal(err)
	}
	p := &testPeer{Conn: c, events: make(chan *mountMessage, 256), controls: make(chan map[string]any, 16), stopped: make(chan struct{}), exit: make(chan int, 1), direct: true}
	p.autoPong.Store(true)
	go p.read()
	t.Cleanup(func() { p.Close() })
	r.testPeer = p
	r.until(t, func() bool { return r.d.epoch == epoch })
	return prove
}

// closedBy reports whether the daemon closed c (EOF or reset) within d, rather than leaving it open.
func closedBy(c net.Conn, d time.Duration) bool {
	c.SetReadDeadline(time.Now().Add(d))
	var b [1]byte
	_, err := c.Read(b[:])
	var ne net.Error
	return err != nil && !(errors.As(err, &ne) && ne.Timeout())
}

func TestMountDirectRefusesUnauthenticatedPeers(t *testing.T) {
	r := newRig(t, testOpen(), fixture("f", 2, unix.S_IFREG|0600, 0))
	port := r.openDirectListener(t)
	if again := r.openDirectListener(t); again != port {
		t.Fatalf("a second grant opened another listener: %d, then %d", port, again)
	}
	relay := r.d.stream
	unchanged := func(what string) {
		t.Helper()
		r.d.mu.Lock()
		defer r.d.mu.Unlock()
		if r.d.epoch != 1 || r.d.stream != relay {
			t.Fatalf("%s moved the mount's stream (epoch %d)", what, r.d.epoch)
		}
	}
	otherK := make([]byte, 32)
	rand.Read(otherK)

	t.Run("plain TCP, no TLS", func(t *testing.T) {
		c, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		var nr [32]byte
		_ = writeMountMsg(c, &mountMessage{Type: msgTypeHello, ID: 2, Body: &helloBody{MountID: r.d.id, Nr: nr}})
		if !closedBy(c, testWait) {
			t.Fatal("the daemon kept a connection that spoke the mount protocol without TLS")
		}
		unchanged("a plain connection")
	})

	t.Run("TLS without a certificate", func(t *testing.T) {
		bare := &tls.Config{MinVersion: tls.VersionTLS13, NextProtos: []string{mountDirectALPN}, InsecureSkipVerify: true}
		c, err := dialDirect(t, port, bare)
		if err == nil {
			// TLS 1.3 finishes the client's side before the server has read its certificate: the refusal
			// comes as the daemon closing the connection.
			if !closedBy(c, testWait) {
				t.Fatal("the daemon admitted a peer that presented no certificate")
			}
		}
		unchanged("a peer without a certificate")
	})

	t.Run("TLS with another mount's key", func(t *testing.T) {
		c, err := dialDirect(t, port, runnerTLS(t, otherK, r.o.K[:]))
		if err == nil && !closedBy(c, testWait) {
			t.Fatal("the daemon admitted a runner key derived from another K")
		}
		unchanged("a peer with another key")
	})

	t.Run("the daemon proves itself only to a peer that pins its key", func(t *testing.T) {
		if _, err := dialDirect(t, port, runnerTLS(t, r.o.K[:], otherK)); err == nil {
			t.Fatal("a runner expecting another daemon key finished TLS with this daemon")
		}
		unchanged("a runner pinned to another daemon")
	})

	t.Run("the mount's TLS key but a wrong proof", func(t *testing.T) {
		c, err := dialDirect(t, port, runnerTLS(t, r.o.K[:], r.o.K[:]))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := helloAccept(t, c, r.o.K[:], 2, true); err != nil {
			t.Fatal(err)
		}
		if !closedBy(c, testWait) {
			t.Fatal("the daemon kept a connection whose ACCEPT failed its MAC")
		}
		unchanged("a wrong MACr")
	})

	t.Run("one bound for the rendezvous and the direct listener", func(t *testing.T) {
		var held []net.Conn
		for range 4 {
			c, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port))
			if err != nil {
				t.Fatal(err)
			}
			held = append(held, c) // no TLS ClientHello: each holds a slot until its 5 s deadline
		}
		defer func() {
			for _, c := range held {
				c.Close()
			}
		}()
		r.until(t, func() bool { return len(r.d.proofs) == 4 })
		fifth, err := net.Dial("unix", r.s.ln.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		defer fifth.Close()
		if !closedBy(fifth, time.Second) {
			t.Fatal("the rendezvous admitted a fifth unproven connection beside four on the direct listener")
		}
		for _, c := range held {
			if !closedBy(c, 6*time.Second) {
				t.Fatal("an unproven direct connection outlived the HELLO deadline")
			}
		}
		r.until(t, func() bool { return len(r.d.proofs) == 0 })
		unchanged("the unproven connections")
	})

	// The mount's own runner still gets in, at the next epoch.
	r.directAttach(t, port, 2)
}

func TestMountDirectTakeoverThenRelayFallback(t *testing.T) {
	pe := fixture("log", 3, unix.S_IFREG|0644, 0)
	r := newRig(t, testOpen(), pe)
	ino := r.lookup(t, 1, "log")
	fh := r.openFile(t, ino, unix.O_APPEND)
	relay := r.testPeer
	port := r.openDirectListener(t)
	r.directAttach(t, port, 2)
	// The relay's ctl loses its daemon stream to the takeover and exits; the daemon serves on.
	select {
	case code := <-relay.exit:
		if code != exitLost {
			t.Fatalf("the relay's ctl exited %d", code)
		}
	case <-time.After(testWait):
		t.Fatal("the relay's ctl outlived the takeover")
	}

	// A write crosses the direct path, the runner applies it, and the connection is cut before the
	// acknowledgement leaves: the call waits, it does not fail.
	kid := r.issue(t, fWrite, ino, rwBody(fh, 0, 4, []byte("one\n")))
	q := r.req(t, opWrite)
	pe.Gen.Size = 4
	applied := &replyBody{Count: 4, GenAfter: pe.Gen}
	r.held(t)
	r.Close()
	r.until(t, func() bool { return r.d.stream == nil })
	r.held(t)

	// The fallback: a reattach through the relay, at the next epoch. The daemon asks again under the
	// same id, and the runner answers it from its table; the call then completes.
	prove := r.reattach(t, 3)
	if prove.Floor != q.ID || prove.Body.(*proveBody).NextID != q.ID+1 {
		t.Fatalf("wrong floor or next id after the fallback: %+v", prove)
	}
	again := r.req(t, opWrite)
	if again.ID != q.ID || !bytes.Equal(again.Body.(*requestBody).Data, []byte("one\n")) {
		t.Fatalf("the daemon did not ask again under the same id: %+v", again)
	}
	r.reply(t, again, applied)
	r.answer(t, kid, 0)
	r.until(t, func() bool { return r.d.floor() == q.ID+1 && r.d.epoch == 3 })
}
