package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha1"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func testIngressSetup(t *testing.T, configure ...func(*supervisor)) (*supervisor, string, ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	oldAddr := ingressAddr
	ingressAddr = "127.0.0.1:0"
	t.Cleanup(func() { ingressAddr = oldAddr })

	s, addr := testSupervisor(t, configure...)
	edgePub, edgePriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return s, addr, edgePub, edgePriv
}

func ctlExpose(t *testing.T, addr string, port int, edgeKey string) (int, *exposeResult, string) {
	t.Helper()
	var out, errw bytes.Buffer
	code := ctlQuery(addr, ctlRequest{Op: "expose", Port: port, EdgeKey: edgeKey}, &out, &errw)
	if code != 0 {
		return code, nil, strings.TrimSpace(errw.String())
	}
	var res exposeResult
	if err := json.Unmarshal(out.Bytes(), &res); err != nil {
		t.Fatalf("ctl expose invalid JSON %q: %v", out.String(), err)
	}
	return 0, &res, ""
}

func ctlUnexpose(t *testing.T, addr string, port int) (int, *unexposeResult, string) {
	t.Helper()
	var out, errw bytes.Buffer
	code := ctlQuery(addr, ctlRequest{Op: "unexpose", Port: port}, &out, &errw)
	if code != 0 {
		return code, nil, strings.TrimSpace(errw.String())
	}
	var res unexposeResult
	if err := json.Unmarshal(out.Bytes(), &res); err != nil {
		t.Fatalf("ctl unexpose invalid JSON %q: %v", out.String(), err)
	}
	return 0, &res, ""
}

func ctlStatus(t *testing.T, addr string) *status {
	t.Helper()
	var out, errw bytes.Buffer
	if code := ctlQuery(addr, ctlRequest{Op: "status"}, &out, &errw); code != 0 {
		t.Fatalf("ctl status exited %d: %s", code, errw.String())
	}
	var st status
	if err := json.Unmarshal(out.Bytes(), &st); err != nil {
		t.Fatalf("ctl status invalid JSON %q: %v", out.String(), err)
	}
	return &st
}

func mustDecodePubKey(t *testing.T, hexKey string) ed25519.PublicKey {
	t.Helper()
	pub, err := parseEd25519PublicKey(hexKey)
	if err != nil {
		t.Fatalf("invalid pubKey %q: %v", hexKey, err)
	}
	return pub
}

func dialIngress(t *testing.T, listenPort int, cfg *tls.Config) (*tls.Conn, error) {
	t.Helper()
	raw, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", listenPort), 3*time.Second)
	if err != nil {
		return nil, err
	}
	c := tls.Client(raw, cfg)
	_ = c.SetDeadline(time.Now().Add(3 * time.Second))
	if err := c.Handshake(); err != nil {
		_ = c.Close()
		return nil, err
	}
	return c, nil
}

// openIngressTunnel completes the mTLS handshake, sends the preamble, and returns the tunnel plus
// the status line ("OK" or "ERR ...") and a buffered reader preserving any bytes after the status line.
func openIngressTunnel(t *testing.T, listenPort int, edgePriv ed25519.PrivateKey, podPub ed25519.PublicKey, preamble string) (*tls.Conn, *bufio.Reader, string, error) {
	t.Helper()
	cfg, err := ingressClientTLS(edgePriv, podPub)
	if err != nil {
		t.Fatal(err)
	}
	c, err := dialIngress(t, listenPort, cfg)
	if err != nil {
		return nil, nil, "", err
	}
	if _, err := io.WriteString(c, preamble); err != nil {
		_ = c.Close()
		return nil, nil, "", err
	}
	br := bufio.NewReader(c)
	line, err := br.ReadString('\n')
	if err != nil {
		_ = c.Close()
		return nil, nil, "", err
	}
	_ = c.SetDeadline(time.Time{})
	return c, br, strings.TrimRight(line, "\r\n"), nil
}

func startLocalHTTPServer(t *testing.T, bindAddr string, h http.Handler) (int, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", bindAddr)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: h}
	go func() { _ = srv.Serve(ln) }()
	cleanup := func() {
		_ = srv.Close()
		_ = ln.Close()
	}
	t.Cleanup(cleanup)
	return ln.Addr().(*net.TCPAddr).Port, cleanup
}

func TestIngressPinningWrongKeyAndWrongALPN(t *testing.T) {
	_, addr, edgePub, edgePriv := testIngressSetup(t)
	backendPort, _ := startLocalHTTPServer(t, "127.0.0.1:0", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "hello:%s:%s", r.Method, r.RemoteAddr)
	}))

	code, res, errMsg := ctlExpose(t, addr, backendPort, hex.EncodeToString(edgePub))
	if code != 0 {
		t.Fatalf("ctl expose failed (%d): %s", code, errMsg)
	}
	podPub := mustDecodePubKey(t, res.PubKey)
	if len(res.PubKey) != 64 {
		t.Fatalf("expected 64-char hex pubKey, got %q", res.PubKey)
	}
	// Repeating expose returns the exact same per-run Pod public key.
	code2, res2, errMsg2 := ctlExpose(t, addr, backendPort, base64.StdEncoding.EncodeToString(edgePub))
	if code2 != 0 || res2.PubKey != res.PubKey || res2.ListenPort != res.ListenPort {
		t.Fatalf("second ctl expose differed: code=%d err=%q res1=%+v res2=%+v", code2, errMsg2, res, res2)
	}

	t.Run("valid Ed25519 mTLS pinning succeeds", func(t *testing.T) {
		c, br, reply, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", backendPort))
		if err != nil {
			t.Fatalf("valid edge refused: %v", err)
		}
		defer c.Close()
		if reply != "OK" {
			t.Fatalf("preamble reply = %q, want OK", reply)
		}
		if cs := c.ConnectionState(); cs.Version != tls.VersionTLS13 || cs.NegotiatedProtocol != ingressALPN {
			t.Fatalf("TLS state: version=%x alpn=%q", cs.Version, cs.NegotiatedProtocol)
		}
		_, _ = io.WriteString(c, "GET /ping HTTP/1.1\r\nHost: preview.test\r\nConnection: close\r\n\r\n")
		resp, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatalf("ReadResponse: %v", err)
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != 200 || !strings.HasPrefix(string(body), "hello:GET:127.0.0.1:") {
			t.Fatalf("unexpected response %d %q", resp.StatusCode, string(body))
		}
	})

	t.Run("client pinned to wrong Pod public key is rejected", func(t *testing.T) {
		wrongPodPub, _, _ := ed25519.GenerateKey(rand.Reader)
		cfg, err := ingressClientTLS(edgePriv, wrongPodPub)
		if err != nil {
			t.Fatal(err)
		}
		c, err := dialIngress(t, res.ListenPort, cfg)
		if err == nil {
			_ = c.Close()
			t.Fatal("client pinned to wrong Pod key completed handshake")
		}
	})

	t.Run("wrong client Ed25519 key is rejected", func(t *testing.T) {
		_, wrongEdgePriv, _ := ed25519.GenerateKey(rand.Reader)
		c, _, reply, err := openIngressTunnel(t, res.ListenPort, wrongEdgePriv, podPub, fmt.Sprintf("PORT %d owner\n", backendPort))
		if err == nil {
			_ = c.Close()
			t.Fatalf("wrong client key was admitted (reply=%q)", reply)
		}
	})

	t.Run("client with no certificate is rejected", func(t *testing.T) {
		bare := &tls.Config{
			MinVersion:         tls.VersionTLS13,
			NextProtos:         []string{ingressALPN},
			InsecureSkipVerify: true,
		}
		c, err := dialIngress(t, res.ListenPort, bare)
		if err == nil {
			defer c.Close()
			_, _ = io.WriteString(c, fmt.Sprintf("PORT %d owner\n", backendPort))
			if !closedBy(c, 3*time.Second) {
				t.Fatal("peer without client certificate was not rejected")
			}
		}
	})

	t.Run("plain TCP without TLS is rejected", func(t *testing.T) {
		c, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", res.ListenPort), 2*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		_, _ = io.WriteString(c, fmt.Sprintf("PORT %d owner\n", backendPort))
		if !closedBy(c, 3*time.Second) {
			t.Fatal("plain TCP peer was not rejected")
		}
	})

	t.Run("wrong ALPN is rejected", func(t *testing.T) {
		cfg, err := ingressClientTLS(edgePriv, podPub)
		if err != nil {
			t.Fatal(err)
		}
		cfg.NextProtos = []string{"wrong-alpn/1"}
		cfg.VerifyConnection = nil // let server ALPN rejection surface cleanly
		c, err := dialIngress(t, res.ListenPort, cfg)
		if err == nil {
			_ = c.Close()
			t.Fatal("peer with wrong ALPN completed handshake")
		}
	})

	t.Run("missing ALPN is rejected", func(t *testing.T) {
		cfg, err := ingressClientTLS(edgePriv, podPub)
		if err != nil {
			t.Fatal(err)
		}
		cfg.NextProtos = nil
		cfg.VerifyConnection = nil
		c, err := dialIngress(t, res.ListenPort, cfg)
		if err == nil {
			defer c.Close()
			_, _ = io.WriteString(c, fmt.Sprintf("PORT %d owner\n", backendPort))
			if !closedBy(c, 3*time.Second) {
				t.Fatal("peer with missing ALPN was not rejected")
			}
		}
	})
}

func TestIngressRefusedBeforeProveEgress(t *testing.T) {
	s, addr, edgePub, edgePriv := testIngressSetup(t, func(s *supervisor) {
		s.state = "proving"
	})
	backendPort, _ := startLocalHTTPServer(t, "127.0.0.1:0", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "ok")
	}))

	// Before proveEgress succeeds, ctl expose is refused and no listener is opened.
	code, _, errMsg := ctlExpose(t, addr, backendPort, hex.EncodeToString(edgePub))
	if code != exitRefused || !strings.Contains(errMsg, "not yet confined") {
		t.Fatalf("ctl expose while proving: code=%d err=%q", code, errMsg)
	}
	if st := ctlStatus(t, addr); st.Ingress != nil {
		t.Fatalf("expected no ingress listener before proveEgress, got %+v", st.Ingress)
	}

	// Simulate serve.go's proveEgress waiting for a probe target to become refused.
	probeLn := listen(t, "127.0.0.1:0")
	probeAddr := probeLn.Addr().String()
	s.targets = []string{probeAddr}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	proven := make(chan struct{})
	go func() {
		took, connected := proveEgress(ctx, s.targets, 5*time.Second, 20*time.Millisecond, 200*time.Millisecond)
		if len(connected) == 0 && ctx.Err() == nil {
			s.mu.Lock()
			if s.state == "proving" {
				s.state, s.provenAfter = "confined", took
			}
			s.mu.Unlock()
			close(proven)
		}
	}()

	// Still proving while probe target accepts connections.
	time.Sleep(60 * time.Millisecond)
	if code, _, _ := ctlExpose(t, addr, backendPort, hex.EncodeToString(edgePub)); code != exitRefused {
		t.Fatalf("ctl expose succeeded while probe target was still reachable (code=%d)", code)
	}

	// Close probe target so proveEgress completes -> state transitions to confined.
	probeLn.Close()
	select {
	case <-proven:
	case <-time.After(5 * time.Second):
		t.Fatal("proveEgress did not complete after probe target closed")
	}

	code, res, errMsg := ctlExpose(t, addr, backendPort, hex.EncodeToString(edgePub))
	if code != 0 {
		t.Fatalf("ctl expose after proveEgress failed (%d): %s", code, errMsg)
	}
	podPub := mustDecodePubKey(t, res.PubKey)

	// Defense-in-depth: even if state reverts from confined, the listener refuses connections immediately.
	s.mu.Lock()
	s.state = "proving"
	s.mu.Unlock()
	if c, _, reply, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", backendPort)); err == nil {
		_ = c.Close()
		t.Fatalf("listener accepted connection while supervisor was proving (reply=%q)", reply)
	}

	// Back to confined -> forwarding works cleanly.
	s.mu.Lock()
	s.state = "confined"
	s.mu.Unlock()
	c, _, reply, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", backendPort))
	if err != nil || reply != "OK" {
		t.Fatalf("tunnel after proveEgress failed: reply=%q err=%v", reply, err)
	}
	_ = c.Close()
}

func TestIngressNonAllowListedPortAndNothingListening(t *testing.T) {
	_, addr, edgePub, edgePriv := testIngressSetup(t)
	allowedPort, _ := startLocalHTTPServer(t, "127.0.0.1:0", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "allowed")
	}))
	var forbiddenHits atomic.Int32
	forbiddenPort, _ := startLocalHTTPServer(t, "127.0.0.1:0", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		forbiddenHits.Add(1)
		_, _ = io.WriteString(w, "forbidden")
	}))

	// Exposing the ingress listener's own port 7421 is refused.
	if code, _, errMsg := ctlExpose(t, addr, ingressPort, hex.EncodeToString(edgePub)); code != exitRefused || !strings.Contains(errMsg, "reserved") {
		t.Fatalf("exposing 7421: code=%d err=%q", code, errMsg)
	}

	code, res, errMsg := ctlExpose(t, addr, allowedPort, hex.EncodeToString(edgePub))
	if code != 0 {
		t.Fatalf("ctl expose failed (%d): %s", code, errMsg)
	}
	podPub := mustDecodePubKey(t, res.PubKey)

	// Dialing a port that IS listening locally, but NOT allow-listed, returns ERR port not allowed.
	c, _, reply, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", forbiddenPort))
	if err != nil {
		t.Fatalf("dial failed unexpectedly: %v", err)
	}
	defer c.Close()
	if reply != "ERR port not allowed" {
		t.Fatalf("forbidden port reply = %q, want %q", reply, "ERR port not allowed")
	}
	if !closedBy(c, 2*time.Second) {
		t.Fatal("connection was not closed after ERR port not allowed")
	}
	if forbiddenHits.Load() != 0 {
		t.Fatalf("forbidden backend received %d hits", forbiddenHits.Load())
	}

	// Malformed preamble returns ERR bad request.
	cBad, _, replyBad, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, "GET / HTTP/1.1\n")
	if err != nil {
		t.Fatalf("bad preamble dial: %v", err)
	}
	defer cBad.Close()
	if replyBad != "ERR bad request" {
		t.Fatalf("bad preamble reply = %q, want %q", replyBad, "ERR bad request")
	}

	// Expose a closed port -> clean "ERR nothing listening".
	closedLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedPort := closedLn.Addr().(*net.TCPAddr).Port
	closedLn.Close()

	if code, _, errMsg := ctlExpose(t, addr, closedPort, ""); code != 0 {
		t.Fatalf("ctl expose closedPort failed (%d): %s", code, errMsg)
	}
	cNone, _, replyNone, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", closedPort))
	if err != nil {
		t.Fatalf("nothing-listening dial failed: %v", err)
	}
	defer cNone.Close()
	if replyNone != "ERR nothing listening" {
		t.Fatalf("closed port reply = %q, want %q", replyNone, "ERR nothing listening")
	}
	if !closedBy(cNone, 2*time.Second) {
		t.Fatal("connection was not closed after ERR nothing listening")
	}
}

func TestIngressLocalhostForwardingAndPodIPFallback(t *testing.T) {
	s, addr, edgePub, edgePriv := testIngressSetup(t)

	// 1. Primary localhost forwarding (127.0.0.1:<port>) with POST body round-trip.
	localPort, _ := startLocalHTTPServer(t, "127.0.0.1:0", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("X-Backend", "localhost")
		fmt.Fprintf(w, "echo:%s:%s", r.URL.Path, string(body))
	}))

	code, res, errMsg := ctlExpose(t, addr, localPort, hex.EncodeToString(edgePub))
	if code != 0 {
		t.Fatalf("ctl expose localPort failed (%d): %s", code, errMsg)
	}
	podPub := mustDecodePubKey(t, res.PubKey)

	c, br, reply, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", localPort))
	if err != nil || reply != "OK" {
		t.Fatalf("localhost tunnel: reply=%q err=%v", reply, err)
	}
	defer c.Close()
	payload := "preview-body-12345"
	_, _ = fmt.Fprintf(c, "POST /api/test HTTP/1.1\r\nHost: p.test\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s", len(payload), payload)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatalf("ReadResponse localhost: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || resp.Header.Get("X-Backend") != "localhost" || string(body) != "echo:/api/test:"+payload {
		t.Fatalf("localhost response = %d hdr=%q body=%q", resp.StatusCode, resp.Header.Get("X-Backend"), string(body))
	}

	// 2. Pod IP fallback: backend bound strictly to 127.0.0.2 (nothing on 127.0.0.1:<port>).
	fallbackIP := net.ParseIP("127.0.0.2")
	fallbackLn, err := net.Listen("tcp", "127.0.0.2:0")
	if err != nil {
		t.Skipf("127.0.0.2 loopback unavailable on this host: %v", err)
	}
	fallbackPort := fallbackLn.Addr().(*net.TCPAddr).Port
	fallbackSrv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Backend", "pod-ip")
		_, _ = io.WriteString(w, "reached-pod-ip")
	})}
	go func() { _ = fallbackSrv.Serve(fallbackLn) }()
	t.Cleanup(func() { _ = fallbackSrv.Close(); _ = fallbackLn.Close() })

	// Sanity check: 127.0.0.1:<fallbackPort> is actually refused.
	if probe, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", fallbackPort), 200*time.Millisecond); err == nil {
		probe.Close()
		t.Fatalf("127.0.0.1:%d unexpectedly connected", fallbackPort)
	}
	s.ingress.podIPs = func() []net.IP { return []net.IP{fallbackIP} }

	if code, _, errMsg := ctlExpose(t, addr, fallbackPort, ""); code != 0 {
		t.Fatalf("ctl expose fallbackPort failed (%d): %s", code, errMsg)
	}
	c2, br2, reply2, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d public\n", fallbackPort))
	if err != nil || reply2 != "OK" {
		t.Fatalf("pod-ip fallback tunnel: reply=%q err=%v", reply2, err)
	}
	defer c2.Close()
	_, _ = io.WriteString(c2, "GET / HTTP/1.1\r\nHost: p.test\r\nConnection: close\r\n\r\n")
	resp2, err := http.ReadResponse(br2, nil)
	if err != nil {
		t.Fatalf("ReadResponse pod-ip: %v", err)
	}
	body2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if resp2.StatusCode != 200 || resp2.Header.Get("X-Backend") != "pod-ip" || string(body2) != "reached-pod-ip" {
		t.Fatalf("pod-ip response = %d hdr=%q body=%q", resp2.StatusCode, resp2.Header.Get("X-Backend"), string(body2))
	}
}

// Minimal RFC 6455 WebSocket frame helpers for testing pass-through with stdlib only.
const wsGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

func wsAcceptKey(key string) string {
	h := sha1.Sum([]byte(key + wsGUID))
	return base64.StdEncoding.EncodeToString(h[:])
}

func writeWSFrame(w io.Writer, opcode byte, payload []byte, masked bool) error {
	var hdr []byte
	hdr = append(hdr, 0x80|opcode) // FIN=1
	n := len(payload)
	var maskBit byte
	if masked {
		maskBit = 0x80
	}
	switch {
	case n < 126:
		hdr = append(hdr, maskBit|byte(n))
	case n < 65536:
		hdr = append(hdr, maskBit|126)
		hdr = binary.BigEndian.AppendUint16(hdr, uint16(n))
	default:
		hdr = append(hdr, maskBit|127)
		hdr = binary.BigEndian.AppendUint64(hdr, uint64(n))
	}
	out := make([]byte, len(payload))
	copy(out, payload)
	if masked {
		var mask [4]byte
		_, _ = rand.Read(mask[:])
		hdr = append(hdr, mask[:]...)
		for i := range out {
			out[i] ^= mask[i%4]
		}
	}
	if _, err := w.Write(hdr); err != nil {
		return err
	}
	_, err := w.Write(out)
	return err
}

func readWSFrame(r io.Reader) (byte, []byte, error) {
	var h [2]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return 0, nil, err
	}
	opcode := h[0] & 0x0f
	masked := h[1]&0x80 != 0
	n := uint64(h[1] & 0x7f)
	switch n {
	case 126:
		var b [2]byte
		if _, err := io.ReadFull(r, b[:]); err != nil {
			return 0, nil, err
		}
		n = uint64(binary.BigEndian.Uint16(b[:]))
	case 127:
		var b [8]byte
		if _, err := io.ReadFull(r, b[:]); err != nil {
			return 0, nil, err
		}
		n = binary.BigEndian.Uint64(b[:])
	}
	var mask [4]byte
	if masked {
		if _, err := io.ReadFull(r, mask[:]); err != nil {
			return 0, nil, err
		}
	}
	payload := make([]byte, n)
	if _, err := io.ReadFull(r, payload); err != nil {
		return 0, nil, err
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return opcode, payload, nil
}

func TestIngressWebSocketPassThroughAndStreamingAndUnexposeTeardown(t *testing.T) {
	_, addr, edgePub, edgePriv := testIngressSetup(t)

	wsPort, _ := startLocalHTTPServer(t, "127.0.0.1:0", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ws":
			if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
				http.Error(w, "upgrade required", http.StatusUpgradeRequired)
				return
			}
			key := r.Header.Get("Sec-WebSocket-Key")
			hj, ok := w.(http.Hijacker)
			if !ok {
				http.Error(w, "no hijack", http.StatusInternalServerError)
				return
			}
			conn, rw, err := hj.Hijack()
			if err != nil {
				return
			}
			defer conn.Close()
			_, _ = fmt.Fprintf(rw, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", wsAcceptKey(key))
			_ = rw.Flush()
			for {
				op, msg, err := readWSFrame(rw)
				if err != nil {
					return
				}
				switch op {
				case 0x1: // text -> echo
					if err := writeWSFrame(conn, 0x1, append([]byte("echo:"), msg...), false); err != nil {
						return
					}
				case 0x9: // ping -> pong
					if err := writeWSFrame(conn, 0xA, msg, false); err != nil {
						return
					}
				case 0x8: // close
					_ = writeWSFrame(conn, 0x8, nil, false)
					return
				}
			}
		case "/sse":
			fl, ok := w.(http.Flusher)
			if !ok {
				http.Error(w, "no flusher", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-cache")
			for i := 1; i <= 3; i++ {
				fmt.Fprintf(w, "data: tick-%d\n\n", i)
				fl.Flush()
				time.Sleep(40 * time.Millisecond)
			}
			// Keep stream open until client/unexpose closes it.
			<-r.Context().Done()
		}
	}))

	code, res, errMsg := ctlExpose(t, addr, wsPort, hex.EncodeToString(edgePub))
	if code != 0 {
		t.Fatalf("ctl expose failed (%d): %s", code, errMsg)
	}
	podPub := mustDecodePubKey(t, res.PubKey)

	t.Run("WebSocket 101 upgrade, text echo, ping/pong, close", func(t *testing.T) {
		c, br, reply, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", wsPort))
		if err != nil || reply != "OK" {
			t.Fatalf("ws tunnel: reply=%q err=%v", reply, err)
		}
		defer c.Close()

		wsKey := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef"))
		_, _ = fmt.Fprintf(c, "GET /ws HTTP/1.1\r\nHost: ws.test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n", wsKey)
		resp, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatalf("ReadResponse 101: %v", err)
		}
		if resp.StatusCode != http.StatusSwitchingProtocols {
			t.Fatalf("status = %d, want 101", resp.StatusCode)
		}
		if got := resp.Header.Get("Sec-WebSocket-Accept"); got != wsAcceptKey(wsKey) {
			t.Fatalf("Sec-WebSocket-Accept = %q, want %q", got, wsAcceptKey(wsKey))
		}

		for _, msg := range []string{"first-message", "second-message", "third-hmr-update"} {
			if err := writeWSFrame(c, 0x1, []byte(msg), true); err != nil {
				t.Fatalf("writeWSFrame(%q): %v", msg, err)
			}
			op, got, err := readWSFrame(br)
			if err != nil {
				t.Fatalf("readWSFrame(%q): %v", msg, err)
			}
			if op != 0x1 || string(got) != "echo:"+msg {
				t.Fatalf("ws echo: op=%d got=%q want=%q", op, string(got), "echo:"+msg)
			}
		}

		// Ping -> Pong
		if err := writeWSFrame(c, 0x9, []byte("hb"), true); err != nil {
			t.Fatalf("write ping: %v", err)
		}
		op, got, err := readWSFrame(br)
		if err != nil || op != 0xA || string(got) != "hb" {
			t.Fatalf("ws pong: op=%d got=%q err=%v", op, string(got), err)
		}

		// Clean close
		_ = writeWSFrame(c, 0x8, nil, true)
		op, _, err = readWSFrame(br)
		if err != nil || op != 0x8 {
			t.Fatalf("ws close: op=%d err=%v", op, err)
		}
	})

	t.Run("long unbuffered SSE stream and ctl unexpose active teardown", func(t *testing.T) {
		c, br, reply, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", wsPort))
		if err != nil || reply != "OK" {
			t.Fatalf("sse tunnel: reply=%q err=%v", reply, err)
		}
		defer c.Close()

		_, _ = io.WriteString(c, "GET /sse HTTP/1.1\r\nHost: sse.test\r\n\r\n")
		resp, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatalf("ReadResponse sse: %v", err)
		}
		if resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "text/event-stream" {
			t.Fatalf("sse status=%d ct=%q", resp.StatusCode, resp.Header.Get("Content-Type"))
		}

		// Read the three incremental SSE events while the response stays open (proves unbuffered streaming).
		sseReader := bufio.NewReader(resp.Body)
		for i := 1; i <= 3; i++ {
			line, err := sseReader.ReadString('\n')
			if err != nil {
				t.Fatalf("sse event %d: %v", i, err)
			}
			want := fmt.Sprintf("data: tick-%d\n", i)
			if line != want {
				t.Fatalf("sse event %d = %q, want %q", i, line, want)
			}
			_, _ = sseReader.ReadString('\n') // blank line
		}

		// Active connection shows up in ctl status.
		if st := ctlStatus(t, addr); st.Ingress == nil || st.Ingress.ActiveConnections != 1 {
			t.Fatalf("expected 1 active ingress connection in status, got %+v", st.Ingress)
		}

		// ctl unexpose must actively tear down the open SSE stream immediately.
		ucode, ures, uerr := ctlUnexpose(t, addr, wsPort)
		if ucode != 0 {
			t.Fatalf("ctl unexpose failed (%d): %s", ucode, uerr)
		}
		if ures.ClosedConnections != 1 || len(ures.Ports) != 0 {
			t.Fatalf("unexpose result = %+v, want ClosedConnections=1 Ports=[]", ures)
		}

		// The open SSE stream must close promptly rather than hanging.
		done := make(chan error, 1)
		go func() {
			_, err := sseReader.ReadByte()
			done <- err
		}()
		select {
		case err := <-done:
			if err == nil {
				t.Fatal("expected SSE read error after unexpose teardown")
			}
		case <-time.After(2 * time.Second):
			t.Fatal("open SSE stream was not actively torn down by ctl unexpose")
		}

		// Subsequent dials to the unexposed port are rejected with ERR port not allowed.
		cAfter, _, replyAfter, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", wsPort))
		if err != nil {
			t.Fatalf("post-unexpose dial: %v", err)
		}
		defer cAfter.Close()
		if replyAfter != "ERR port not allowed" {
			t.Fatalf("post-unexpose reply = %q, want %q", replyAfter, "ERR port not allowed")
		}
	})
}

func TestIngressLastIngressAtSplitOwnerVsPublicInStatus(t *testing.T) {
	s, addr, edgePub, edgePriv := testIngressSetup(t)
	var nowMu sync.Mutex
	now := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	s.ingress.now = func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return now
	}
	advanceNow := func(d time.Duration) time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		now = now.Add(d)
		return now
	}

	backendPort, _ := startLocalHTTPServer(t, "127.0.0.1:0", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "ok")
	}))

	code, res, errMsg := ctlExpose(t, addr, backendPort, hex.EncodeToString(edgePub))
	if code != 0 {
		t.Fatalf("ctl expose failed (%d): %s", code, errMsg)
	}
	podPub := mustDecodePubKey(t, res.PubKey)

	// Before any ingress traffic: LastIngressAt is nil, Ingress reports exposed port & pubKey.
	st0 := ctlStatus(t, addr)
	if st0.LastIngressAt != nil {
		t.Fatalf("expected nil LastIngressAt before traffic, got %+v", st0.LastIngressAt)
	}
	if st0.Ingress == nil || st0.Ingress.PubKey != res.PubKey || len(st0.Ingress.Ports) != 1 || st0.Ingress.Ports[0] != backendPort {
		t.Fatalf("unexpected initial ingress status: %+v", st0.Ingress)
	}

	doRequest := func(preamble string) {
		t.Helper()
		c, br, reply, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, preamble)
		if err != nil || reply != "OK" {
			t.Fatalf("tunnel (%q): reply=%q err=%v", preamble, reply, err)
		}
		defer c.Close()
		_, _ = io.WriteString(c, "GET / HTTP/1.1\r\nHost: t\r\nConnection: close\r\n\r\n")
		resp, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatalf("ReadResponse: %v", err)
		}
		_, _ = io.ReadAll(resp.Body)
		resp.Body.Close()
	}

	// 1. Public traffic updates Public only, never Owner.
	tPublic1 := now
	doRequest(fmt.Sprintf("PORT %d public\n", backendPort))
	st1 := ctlStatus(t, addr)
	if st1.LastIngressAt == nil || st1.LastIngressAt.Public != tPublic1.Format(time.RFC3339Nano) || st1.LastIngressAt.Owner != "" {
		t.Fatalf("after public ingress: %+v", st1.LastIngressAt)
	}

	// 2. Omitted auth field defaults safely to Public, never Owner.
	tPublic2 := advanceNow(5 * time.Second)
	doRequest(fmt.Sprintf("PORT %d\n", backendPort))
	st2 := ctlStatus(t, addr)
	if st2.LastIngressAt == nil || st2.LastIngressAt.Public != tPublic2.Format(time.RFC3339Nano) || st2.LastIngressAt.Owner != "" {
		t.Fatalf("after unlabelled ingress: %+v", st2.LastIngressAt)
	}

	// 3. Owner-authenticated traffic updates Owner without overwriting Public.
	tOwner1 := advanceNow(5 * time.Second)
	doRequest(fmt.Sprintf("PORT %d owner\n", backendPort))
	st3 := ctlStatus(t, addr)
	if st3.LastIngressAt == nil || st3.LastIngressAt.Owner != tOwner1.Format(time.RFC3339Nano) || st3.LastIngressAt.Public != tPublic2.Format(time.RFC3339Nano) {
		t.Fatalf("after owner ingress: %+v", st3.LastIngressAt)
	}

	// 4. auth=owner form also updates Owner.
	tOwner2 := advanceNow(5 * time.Second)
	doRequest(fmt.Sprintf("PORT %d auth=owner\n", backendPort))
	st4 := ctlStatus(t, addr)
	if st4.LastIngressAt == nil || st4.LastIngressAt.Owner != tOwner2.Format(time.RFC3339Nano) || st4.LastIngressAt.Public != tPublic2.Format(time.RFC3339Nano) {
		t.Fatalf("after auth=owner ingress: %+v", st4.LastIngressAt)
	}

	// 5. Long-lived stream activity advances Owner lastIngressAt as bytes flow after the throttle window.
	echoLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { echoLn.Close() })
	go func() {
		for {
			conn, err := echoLn.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.Copy(c, c)
			}(conn)
		}
	}()
	echoPort := echoLn.Addr().(*net.TCPAddr).Port
	if code, _, errMsg := ctlExpose(t, addr, echoPort, ""); code != 0 {
		t.Fatalf("ctl expose echoPort failed (%d): %s", code, errMsg)
	}
	cStream, brStream, replyStream, err := openIngressTunnel(t, res.ListenPort, edgePriv, podPub, fmt.Sprintf("PORT %d owner\n", echoPort))
	if err != nil || replyStream != "OK" {
		t.Fatalf("stream tunnel: reply=%q err=%v", replyStream, err)
	}
	defer cStream.Close()
	tOwner3 := advanceNow(2 * time.Second)
	_, _ = io.WriteString(cStream, "ping\n")
	if got, err := brStream.ReadString('\n'); err != nil || got != "ping\n" {
		t.Fatalf("stream echo: %q %v", got, err)
	}
	st5 := ctlStatus(t, addr)
	if st5.LastIngressAt == nil || st5.LastIngressAt.Owner != tOwner3.Format(time.RFC3339Nano) {
		t.Fatalf("after long-stream activity: %+v, want owner=%s", st5.LastIngressAt, tOwner3.Format(time.RFC3339Nano))
	}
}

func TestIngressEdgeKeyRotationAndValidation(t *testing.T) {
	_, addr, edgePub1, edgePriv1 := testIngressSetup(t)
	edgePub2, edgePriv2, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	backendPort, _ := startLocalHTTPServer(t, "127.0.0.1:0", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "rotated-ok")
	}))

	// First expose without --edge-key or with a malformed key is refused.
	if code, _, errMsg := ctlExpose(t, addr, backendPort, ""); code != exitRefused || !strings.Contains(errMsg, "--edge-key") {
		t.Fatalf("first expose without edge key: code=%d err=%q", code, errMsg)
	}
	if code, _, errMsg := ctlExpose(t, addr, backendPort, "not-valid-key"); code != exitRefused || !strings.Contains(errMsg, "invalid Ed25519") {
		t.Fatalf("expose with bad edge key: code=%d err=%q", code, errMsg)
	}

	// Expose with edge key 1.
	code, res1, errMsg := ctlExpose(t, addr, backendPort, hex.EncodeToString(edgePub1))
	if code != 0 {
		t.Fatalf("expose key1 failed (%d): %s", code, errMsg)
	}
	podPub := mustDecodePubKey(t, res1.PubKey)

	// Rotate to edge key 2: Pod public key stays the same, key 1 is now refused, key 2 succeeds.
	code, res2, errMsg := ctlExpose(t, addr, backendPort, hex.EncodeToString(edgePub2))
	if code != 0 || res2.PubKey != res1.PubKey {
		t.Fatalf("expose key2 failed: code=%d err=%q res1=%+v res2=%+v", code, errMsg, res1, res2)
	}
	if c, _, reply, err := openIngressTunnel(t, res1.ListenPort, edgePriv1, podPub, fmt.Sprintf("PORT %d owner\n", backendPort)); err == nil {
		_ = c.Close()
		t.Fatalf("old edge key was still admitted after rotation (reply=%q)", reply)
	}
	c, br, reply, err := openIngressTunnel(t, res1.ListenPort, edgePriv2, podPub, fmt.Sprintf("PORT %d owner\n", backendPort))
	if err != nil || reply != "OK" {
		t.Fatalf("rotated edge key2 refused: reply=%q err=%v", reply, err)
	}
	defer c.Close()
	_, _ = io.WriteString(c, "GET / HTTP/1.1\r\nHost: r\r\nConnection: close\r\n\r\n")
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatalf("ReadResponse after rotation: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if string(body) != "rotated-ok" {
		t.Fatalf("body = %q, want rotated-ok", string(body))
	}
}

func TestCtlExposeUnexposeArgParsing(t *testing.T) {
	pub, _, _ := ed25519.GenerateKey(rand.Reader)
	hexKey := hex.EncodeToString(pub)

	for _, tc := range []struct {
		args []string
		want ctlRequest
		ok   bool
	}{
		{[]string{"3000", "--edge-key", hexKey}, ctlRequest{Op: "expose", Port: 3000, EdgeKey: hexKey}, true},
		{[]string{"--edge-key=" + hexKey, "8080"}, ctlRequest{Op: "expose", Port: 8080, EdgeKey: hexKey}, true},
		{[]string{"5173"}, ctlRequest{Op: "expose", Port: 5173}, true},
		{[]string{"0", "--edge-key", hexKey}, ctlRequest{}, false},
		{[]string{"70000", "--edge-key", hexKey}, ctlRequest{}, false},
		{[]string{"--edge-key", hexKey}, ctlRequest{}, false},
		{[]string{"3000", "--unknown"}, ctlRequest{}, false},
		{[]string{"3000", "4000"}, ctlRequest{}, false},
	} {
		got, ok := parseExposeArgs(tc.args)
		if ok != tc.ok {
			t.Errorf("parseExposeArgs(%q): ok=%v, want %v", tc.args, ok, tc.ok)
			continue
		}
		if ok && (got.Op != tc.want.Op || got.Port != tc.want.Port || got.EdgeKey != tc.want.EdgeKey) {
			t.Errorf("parseExposeArgs(%q) = %+v, want %+v", tc.args, got, tc.want)
		}
	}

	for _, tc := range []struct {
		args []string
		port int
		ok   bool
	}{
		{[]string{"3000"}, 3000, true},
		{[]string{"0"}, 0, false},
		{[]string{"65536"}, 0, false},
		{[]string{}, 0, false},
		{[]string{"3000", "4000"}, 0, false},
	} {
		got, ok := parseUnexposeArgs(tc.args)
		if ok != tc.ok || (ok && (got.Op != "unexpose" || got.Port != tc.port)) {
			t.Errorf("parseUnexposeArgs(%q) = (%+v, %v), want port=%d ok=%v", tc.args, got, ok, tc.port, tc.ok)
		}
	}

	// Key parser accepts hex and base64 encodings and rejects malformed inputs.
	for _, valid := range []string{
		hex.EncodeToString(pub),
		base64.StdEncoding.EncodeToString(pub),
		base64.RawStdEncoding.EncodeToString(pub),
		base64.URLEncoding.EncodeToString(pub),
		base64.RawURLEncoding.EncodeToString(pub),
	} {
		got, err := parseEd25519PublicKey(valid)
		if err != nil || !bytes.Equal(got, pub) {
			t.Errorf("parseEd25519PublicKey(%q) failed: %v", valid, err)
		}
	}
	for _, invalid := range []string{"", "not-a-key", hex.EncodeToString(pub[:16]), "zzzz"} {
		if _, err := parseEd25519PublicKey(invalid); err == nil {
			t.Errorf("parseEd25519PublicKey(%q) unexpectedly succeeded", invalid)
		}
	}
}
