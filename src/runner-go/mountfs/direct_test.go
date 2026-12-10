package mountfs

import (
	"bytes"
	"crypto/ed25519"
	"crypto/tls"
	"errors"
	"net"
	"testing"
	"time"
)

// directPair runs one TLS handshake over a local TCP connection: server as the daemon, client as the
// runner. It returns both ends' handshake errors.
func directPair(t *testing.T, server, client *tls.Config) (*tls.Conn, *tls.Conn, error, error) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	type result struct {
		c   *tls.Conn
		err error
	}
	done := make(chan result, 1)
	go func() {
		c, err := ln.Accept()
		if err != nil {
			done <- result{nil, err}
			return
		}
		s := tls.Server(c, server)
		_ = s.SetDeadline(time.Now().Add(5 * time.Second))
		done <- result{s, s.Handshake()}
	}()
	raw, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	c := tls.Client(raw, client)
	_ = c.SetDeadline(time.Now().Add(5 * time.Second))
	cerr := c.Handshake()
	if cerr != nil {
		c.Close() // the server side sees the alert or the close, not a wait for the deadline
	}
	r := <-done
	t.Cleanup(func() {
		c.Close()
		if r.c != nil {
			r.c.Close()
		}
	})
	return r.c, c, r.err, cerr
}

func directConfigs(t *testing.T, k []byte, id []byte) (daemon, runner *tls.Config) {
	t.Helper()
	dk, rk := DirectKeys(k, id)
	var err error
	if daemon, err = DirectTLS(dk, rk.Public().(ed25519.PublicKey)); err != nil {
		t.Fatal(err)
	}
	if runner, err = DirectTLS(rk, dk.Public().(ed25519.PublicKey)); err != nil {
		t.Fatal(err)
	}
	return daemon, runner
}

func TestDirectTLSAdmitsOnlyTheMountsKeys(t *testing.T) {
	k, id := bytes.Repeat([]byte{7}, 32), bytes.Repeat([]byte{9}, 16)
	daemon, runner := directConfigs(t, k, id)

	t.Run("the mount's two ends", func(t *testing.T) {
		s, c, serr, cerr := directPair(t, daemon, runner)
		if serr != nil || cerr != nil {
			t.Fatalf("handshake: server %v, client %v", serr, cerr)
		}
		if c.ConnectionState().NegotiatedProtocol != DirectALPN || s.ConnectionState().Version != tls.VersionTLS13 {
			t.Fatalf("protocol %q, version %#x", c.ConnectionState().NegotiatedProtocol, s.ConnectionState().Version)
		}
	})

	t.Run("a runner without K", func(t *testing.T) {
		// It knows the daemon's public key, so the daemon's own check is what refuses it.
		dk, _ := DirectKeys(k, id)
		_, otherRunner := DirectKeys(bytes.Repeat([]byte{8}, 32), id)
		stranger, err := DirectTLS(otherRunner, dk.Public().(ed25519.PublicKey))
		if err != nil {
			t.Fatal(err)
		}
		if _, _, serr, _ := directPair(t, daemon, stranger); !errors.Is(serr, errDirectPeer) {
			t.Fatalf("the daemon admitted a runner key of another K: %v", serr)
		}
	})

	t.Run("a runner with no certificate", func(t *testing.T) {
		bare := &tls.Config{MinVersion: tls.VersionTLS13, NextProtos: []string{DirectALPN}, InsecureSkipVerify: true}
		if _, _, serr, _ := directPair(t, daemon, bare); serr == nil {
			t.Fatal("the daemon admitted a runner that presented no certificate")
		}
	})

	t.Run("a daemon without K", func(t *testing.T) {
		impostor, _ := directConfigs(t, bytes.Repeat([]byte{8}, 32), id)
		if _, _, _, cerr := directPair(t, impostor, runner); !errors.Is(cerr, errDirectPeer) {
			t.Fatalf("the runner admitted a daemon key of another K: %v", cerr)
		}
	})

	t.Run("another mount's daemon", func(t *testing.T) {
		other, _ := directConfigs(t, k, bytes.Repeat([]byte{10}, 16))
		if _, _, _, cerr := directPair(t, other, runner); !errors.Is(cerr, errDirectPeer) {
			t.Fatalf("the runner admitted the daemon key of another mount id: %v", cerr)
		}
	})

	t.Run("no ALPN", func(t *testing.T) {
		plain := runner.Clone()
		plain.NextProtos = nil
		if _, _, serr, _ := directPair(t, daemon, plain); serr == nil {
			t.Fatal("the daemon admitted a connection without the mount's ALPN")
		}
	})
}

func TestDirectLinkCarriesWholeMessages(t *testing.T) {
	a, b := net.Pipe()
	la, lb := NewDirectLink(a), NewDirectLink(b)
	defer la.Close()
	defer lb.Close()
	big := &Message{Type: MsgTypeRequest, Op: OpWrite, ID: 9, Floor: 9, Body: &RequestBody{Path: Path{"f"}, Data: bytes.Repeat([]byte("x"), 1<<20)}}
	small := &Message{Type: MsgTypePing, Floor: 9, Seq: 3, Body: &PingBody{Clock: 42}}
	errs := make(chan error, 1)
	go func() {
		err := writeMessage(la, big)
		if err == nil {
			err = writeMessage(la, small)
		}
		errs <- err
	}()
	for _, want := range []*Message{big, small} {
		wire, err := readWire(lb)
		if err != nil {
			t.Fatal(err)
		}
		exp, _ := EncodeMessage(want)
		if !bytes.Equal(wire, exp) {
			t.Fatalf("message of type %d changed in transit (%d bytes, want %d)", want.Type, len(wire), len(exp))
		}
	}
	if err := <-errs; err != nil {
		t.Fatal(err)
	}
}
