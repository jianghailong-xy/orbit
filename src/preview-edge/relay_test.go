package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha1"
	"crypto/subtle"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fakeSandboxForwarder mimics orbit-sandbox-init's TCP 7421 Ed25519 mTLS forwarder.
type fakeSandboxForwarder struct {
	t           *testing.T
	podPub      ed25519.PublicKey
	podPriv     ed25519.PrivateKey
	pinnedEdge  ed25519.PublicKey
	alpn        string
	ln          net.Listener
	port        int
	mu          sync.Mutex
	allowedPort map[int]string // sandbox port -> backend host:port
	dialCount   atomic.Int64
	lastAuth    atomic.Value
}

func newFakeSandboxForwarder(t *testing.T, edgePub ed25519.PublicKey) *fakeSandboxForwarder {
	t.Helper()
	podPub, podPriv := testKeypair(t)
	f := &fakeSandboxForwarder{
		t:           t,
		podPub:      podPub,
		podPriv:     podPriv,
		pinnedEdge:  edgePub,
		alpn:        IngressALPN,
		allowedPort: make(map[int]string),
	}
	f.start()
	return f
}

func (f *fakeSandboxForwarder) start() {
	f.t.Helper()
	cert, err := SelfSignedEd25519Cert(f.podPriv, "orbit-sandbox-init")
	if err != nil {
		f.t.Fatal(err)
	}
	tlsCfg := &tls.Config{
		Certificates: []tls.Certificate{cert},
		MinVersion:   tls.VersionTLS13,
		NextProtos:   []string{f.alpn},
		ClientAuth:   tls.RequireAnyClientCert,
		VerifyConnection: func(cs tls.ConnectionState) error {
			if cs.NegotiatedProtocol != f.alpn || len(cs.PeerCertificates) != 1 {
				return errPeerALPN
			}
			got, ok := cs.PeerCertificates[0].PublicKey.(ed25519.PublicKey)
			if !ok || subtle.ConstantTimeCompare(got, f.pinnedEdge) != 1 {
				return errPeerKey
			}
			return nil
		},
	}
	rawLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		f.t.Fatal(err)
	}
	f.port = rawLn.Addr().(*net.TCPAddr).Port
	f.ln = tls.NewListener(rawLn, tlsCfg)
	f.t.Cleanup(func() { _ = f.ln.Close() })

	go func() {
		for {
			c, err := f.ln.Accept()
			if err != nil {
				return
			}
			f.dialCount.Add(1)
			go f.handleConn(c)
		}
	}()
}

func (f *fakeSandboxForwarder) expose(sandboxPort int, backendAddr string) {
	f.mu.Lock()
	f.allowedPort[sandboxPort] = backendAddr
	f.mu.Unlock()
}

func (f *fakeSandboxForwarder) unexpose(sandboxPort int) {
	f.mu.Lock()
	delete(f.allowedPort, sandboxPort)
	f.mu.Unlock()
}

func (f *fakeSandboxForwarder) handleConn(c net.Conn) {
	defer c.Close()
	br := bufio.NewReader(c)
	line, err := readBoundedLine(br, maxPreambleReplyBytes)
	if err != nil {
		return
	}
	fields := strings.Fields(line)
	if len(fields) < 2 || len(fields) > 3 || fields[0] != "PORT" {
		_, _ = io.WriteString(c, "ERR bad preamble\n")
		return
	}
	port, err := strconv.Atoi(fields[1])
	if err != nil {
		_, _ = io.WriteString(c, "ERR bad port\n")
		return
	}
	if len(fields) == 3 {
		f.lastAuth.Store(fields[2])
	} else {
		f.lastAuth.Store("")
	}

	f.mu.Lock()
	backendAddr, ok := f.allowedPort[port]
	f.mu.Unlock()
	if !ok {
		_, _ = io.WriteString(c, "ERR port not allowed\n")
		return
	}
	backend, err := net.DialTimeout("tcp", backendAddr, 2*time.Second)
	if err != nil {
		_, _ = io.WriteString(c, "ERR nothing listening\n")
		return
	}
	defer backend.Close()
	if _, err := io.WriteString(c, "OK\n"); err != nil {
		return
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(backend, br)
		if tc, ok := backend.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(c, backend)
		_ = c.Close()
	}()
	wg.Wait()
}

type testEdgeEnv struct {
	hmacKey  []byte
	edgePub  ed25519.PublicKey
	edgePriv ed25519.PrivateKey
	edgeCert tls.Certificate
	fwd      *fakeSandboxForwarder
	relay    *Relay
	server   *httptest.Server
}

func newTestEdgeEnv(t *testing.T, opts ...func(*RelayConfig)) *testEdgeEnv {
	t.Helper()
	hmacKey := testHMACKey(t)
	edgePub, edgePriv := testKeypair(t)
	edgeCert, err := SelfSignedEd25519Cert(edgePriv, "orbit-preview-edge")
	if err != nil {
		t.Fatal(err)
	}
	fwd := newFakeSandboxForwarder(t, edgePub)

	cidrs, err := ParseCIDRList("127.0.0.0/8")
	if err != nil {
		t.Fatal(err)
	}
	cfg := RelayConfig{
		Verifier: &TargetVerifier{
			HMACKey:           hmacKey,
			PodCIDRs:          cidrs,
			AllowedNamespaces: map[string]struct{}{"orbit-cloud-sandboxes": {}},
		},
		Dialer: &PodDialer{
			ClientCert:          edgeCert,
			UpstreamPort:        fwd.port,
			DialTimeout:         2 * time.Second,
			RetryBudget:         250 * time.Millisecond,
			RetryInitialBackoff: 25 * time.Millisecond,
		},
		MaxStreamsPerRoute: 16,
		WSPingInterval:     30 * time.Second,
		RetryAfterSeconds:  2,
		Logger:             log.New(io.Discard, "", 0),
	}
	for _, opt := range opts {
		opt(&cfg)
	}
	relay := NewRelay(cfg)
	srv := httptest.NewServer(relay)
	t.Cleanup(srv.Close)

	return &testEdgeEnv{
		hmacKey:  hmacKey,
		edgePub:  edgePub,
		edgePriv: edgePriv,
		edgeCert: edgeCert,
		fwd:      fwd,
		relay:    relay,
		server:   srv,
	}
}

func (e *testEdgeEnv) sign(t *testing.T, target Target) string {
	t.Helper()
	if target.Namespace == "" {
		target.Namespace = "orbit-cloud-sandboxes"
	}
	if target.PodIP == "" {
		target.PodIP = "127.0.0.1"
	}
	if target.Port == 0 {
		target.Port = 8080
	}
	if target.PeerPubKey == "" {
		target.PeerPubKey = base64.RawURLEncoding.EncodeToString(e.fwd.podPub)
	}
	if target.RouteID == "" {
		target.RouteID = "route-test"
	}
	if target.Exp == 0 {
		target.Exp = time.Now().Add(time.Minute).Unix()
	}
	tok, err := SignTarget(e.hmacKey, target)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

func TestRelayHTTPAndHeaderHygiene(t *testing.T) {
	env := newTestEdgeEnv(t)

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get(TargetHeader); got != "" {
			http.Error(w, "leaked target header", http.StatusInternalServerError)
			return
		}
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("X-Backend-Host", r.Host)
		w.Header().Set("X-Backend-XFF", r.Header.Get("X-Forwarded-For"))
		w.Header().Set("X-Backend-Path", r.URL.RequestURI())
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte("echo:" + string(body)))
	}))
	defer backend.Close()
	env.fwd.expose(8080, backend.Listener.Addr().String())

	req, err := http.NewRequest(http.MethodPost, env.server.URL+"/api/hello?x=1", strings.NewReader("payload-123"))
	if err != nil {
		t.Fatal(err)
	}
	req.Host = "p-8080-sbx1.orbitd.app"
	req.Header.Set("X-Forwarded-For", "203.0.113.9")
	req.Header.Set(TargetHeader, env.sign(t, Target{Port: 8080, Auth: "owner"}))

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)

	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status=%d body=%q", resp.StatusCode, body)
	}
	if string(body) != "echo:payload-123" {
		t.Fatalf("unexpected body %q", body)
	}
	if resp.Header.Get("X-Backend-Host") != "p-8080-sbx1.orbitd.app" {
		t.Fatalf("Host not preserved: %q", resp.Header.Get("X-Backend-Host"))
	}
	if resp.Header.Get("X-Backend-XFF") != "203.0.113.9" {
		t.Fatalf("X-Forwarded-For not preserved: %q", resp.Header.Get("X-Backend-XFF"))
	}
	if resp.Header.Get("X-Backend-Path") != "/api/hello?x=1" {
		t.Fatalf("path/query not preserved: %q", resp.Header.Get("X-Backend-Path"))
	}
	if gotAuth, _ := env.fwd.lastAuth.Load().(string); gotAuth != "owner" {
		t.Fatalf("forwarder received auth=%q, want owner", gotAuth)
	}
}

func TestRelayRejectsBadHMACExpiryAndCIDRWithoutDialing(t *testing.T) {
	env := newTestEdgeEnv(t, func(cfg *RelayConfig) {
		cidrs, err := ParseCIDRList("10.42.0.0/16")
		if err != nil {
			t.Fatal(err)
		}
		cfg.Verifier.PodCIDRs = cidrs
	})

	cases := []struct {
		name   string
		header string
	}{
		{"missing", ""},
		{"bad HMAC", "e30.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"},
		{"expired", env.sign(t, Target{PodIP: "10.42.0.9", Exp: time.Now().Add(-5 * time.Second).Unix()})},
		{"outside CIDR", env.sign(t, Target{PodIP: "127.0.0.1"})},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req, _ := http.NewRequest(http.MethodGet, env.server.URL+"/", nil)
			if tc.header != "" {
				req.Header.Set(TargetHeader, tc.header)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_ = resp.Body.Close()
			if resp.StatusCode != http.StatusForbidden {
				t.Fatalf("got status %d, want 403", resp.StatusCode)
			}
		})
	}
	if env.fwd.dialCount.Load() != 0 {
		t.Fatalf("refused targets must not dial upstream (dialCount=%d)", env.fwd.dialCount.Load())
	}
}

func TestRelayEd25519KeyPinningAndALPN(t *testing.T) {
	t.Run("wrong pod public key rejected with 502", func(t *testing.T) {
		env := newTestEdgeEnv(t)
		backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte("should-never-reach"))
		}))
		defer backend.Close()
		env.fwd.expose(8080, backend.Listener.Addr().String())

		wrongPub, _ := testKeypair(t)
		req, _ := http.NewRequest(http.MethodGet, env.server.URL+"/", nil)
		req.Header.Set(TargetHeader, env.sign(t, Target{
			PeerPubKey: base64.RawURLEncoding.EncodeToString(wrongPub),
		}))

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusBadGateway {
			t.Fatalf("wrong peer key: got status %d, want 502", resp.StatusCode)
		}
	})

	t.Run("pod pins different edge client key rejected with 502", func(t *testing.T) {
		otherEdgePub, _ := testKeypair(t)
		hmacKey := testHMACKey(t)
		edgePub, edgePriv := testKeypair(t)
		_ = edgePub
		edgeCert, err := SelfSignedEd25519Cert(edgePriv, "orbit-preview-edge")
		if err != nil {
			t.Fatal(err)
		}
		// Forwarder pins otherEdgePub, not edgePub -> TLS 1.3 rejects client cert on first read!
		fwd := newFakeSandboxForwarder(t, otherEdgePub)
		cidrs, _ := ParseCIDRList("127.0.0.0/8")
		relay := NewRelay(RelayConfig{
			Verifier: &TargetVerifier{HMACKey: hmacKey, PodCIDRs: cidrs},
			Dialer:   &PodDialer{ClientCert: edgeCert, UpstreamPort: fwd.port, DialTimeout: 2 * time.Second},
			Logger:   log.New(io.Discard, "", 0),
		})
		srv := httptest.NewServer(relay)
		defer srv.Close()

		tok, _ := SignTarget(hmacKey, Target{
			Namespace:  "orbit-cloud-sandboxes",
			PodIP:      "127.0.0.1",
			Port:       8080,
			PeerPubKey: base64.RawURLEncoding.EncodeToString(fwd.podPub),
			RouteID:    "route-client-cert",
			Exp:        time.Now().Add(time.Minute).Unix(),
		})
		req, _ := http.NewRequest(http.MethodGet, srv.URL+"/", nil)
		req.Header.Set(TargetHeader, tok)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusBadGateway {
			t.Fatalf("rejected edge client cert: got status %d, want 502", resp.StatusCode)
		}
	})

	t.Run("wrong ALPN rejected with 502", func(t *testing.T) {
		hmacKey := testHMACKey(t)
		edgePub, edgePriv := testKeypair(t)
		edgeCert, _ := SelfSignedEd25519Cert(edgePriv, "orbit-preview-edge")
		podPub, podPriv := testKeypair(t)
		podCert, _ := SelfSignedEd25519Cert(podPriv, "wrong-alpn-pod")

		rawLn, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer rawLn.Close()
		tlsLn := tls.NewListener(rawLn, &tls.Config{
			Certificates: []tls.Certificate{podCert},
			MinVersion:   tls.VersionTLS13,
			NextProtos:   []string{"wrong-alpn/1"},
			ClientAuth:   tls.RequireAnyClientCert,
		})
		_ = edgePub
		go func() {
			for {
				c, err := tlsLn.Accept()
				if err != nil {
					return
				}
				go func(conn net.Conn) {
					defer conn.Close()
					_ = conn.(*tls.Conn).Handshake()
				}(c)
			}
		}()

		cidrs, _ := ParseCIDRList("127.0.0.0/8")
		relay := NewRelay(RelayConfig{
			Verifier: &TargetVerifier{HMACKey: hmacKey, PodCIDRs: cidrs},
			Dialer:   &PodDialer{ClientCert: edgeCert, UpstreamPort: rawLn.Addr().(*net.TCPAddr).Port, DialTimeout: 2 * time.Second},
			Logger:   log.New(io.Discard, "", 0),
		})
		srv := httptest.NewServer(relay)
		defer srv.Close()

		tok, _ := SignTarget(hmacKey, Target{
			Namespace:  "orbit-cloud-sandboxes",
			PodIP:      "127.0.0.1",
			Port:       8080,
			PeerPubKey: base64.RawURLEncoding.EncodeToString(podPub),
			RouteID:    "route-alpn",
			Exp:        time.Now().Add(time.Minute).Unix(),
		})
		req, _ := http.NewRequest(http.MethodGet, srv.URL+"/", nil)
		req.Header.Set(TargetHeader, tok)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusBadGateway {
			t.Fatalf("wrong ALPN: got status %d, want 502", resp.StatusCode)
		}
	})
}

func TestRelay503WithRetryAfterAndTransientDialRetry(t *testing.T) {
	t.Run("pod refuses port -> 503 with Retry-After", func(t *testing.T) {
		env := newTestEdgeEnv(t)
		req, _ := http.NewRequest(http.MethodGet, env.server.URL+"/", nil)
		req.Header.Set(TargetHeader, env.sign(t, Target{Port: 9999}))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusServiceUnavailable {
			t.Fatalf("got status %d, want 503", resp.StatusCode)
		}
		if resp.Header.Get("Retry-After") != "2" {
			t.Fatalf("got Retry-After=%q, want 2", resp.Header.Get("Retry-After"))
		}
	})

	t.Run("nothing listening in sandbox -> 503 with Retry-After", func(t *testing.T) {
		env := newTestEdgeEnv(t)
		// Reserve and immediately close a port so connecting yields ECONNREFUSED.
		deadLn, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		deadAddr := deadLn.Addr().String()
		_ = deadLn.Close()
		env.fwd.expose(8080, deadAddr)

		req, _ := http.NewRequest(http.MethodGet, env.server.URL+"/", nil)
		req.Header.Set(TargetHeader, env.sign(t, Target{Port: 8080}))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusServiceUnavailable || resp.Header.Get("Retry-After") == "" {
			t.Fatalf("got status=%d Retry-After=%q, want 503 with Retry-After", resp.StatusCode, resp.Header.Get("Retry-After"))
		}
	})

	t.Run("pod TCP refused -> 503 with Retry-After", func(t *testing.T) {
		deadLn, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		deadPort := deadLn.Addr().(*net.TCPAddr).Port
		_ = deadLn.Close()

		env := newTestEdgeEnv(t, func(cfg *RelayConfig) {
			cfg.Dialer.UpstreamPort = deadPort
			cfg.Dialer.RetryBudget = 80 * time.Millisecond
			cfg.Dialer.RetryInitialBackoff = 20 * time.Millisecond
			cfg.RetryAfterSeconds = 5
		})
		req, _ := http.NewRequest(http.MethodGet, env.server.URL+"/", nil)
		req.Header.Set(TargetHeader, env.sign(t, Target{Port: 8080}))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusServiceUnavailable || resp.Header.Get("Retry-After") != "5" {
			t.Fatalf("got status=%d Retry-After=%q, want 503 with Retry-After=5", resp.StatusCode, resp.Header.Get("Retry-After"))
		}
	})

	t.Run("transient ECONNREFUSED rides out policy apply lag", func(t *testing.T) {
		// Pick a free loopback port, close it so initial dials get ECONNREFUSED, then bind
		// the fake forwarder on that exact port after 60 ms.
		probeLn, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		delayedPort := probeLn.Addr().(*net.TCPAddr).Port
		_ = probeLn.Close()

		hmacKey := testHMACKey(t)
		edgePub, edgePriv := testKeypair(t)
		edgeCert, _ := SelfSignedEd25519Cert(edgePriv, "orbit-preview-edge")
		podPub, podPriv := testKeypair(t)
		podCert, _ := SelfSignedEd25519Cert(podPriv, "orbit-sandbox-init")

		backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte("after-lag"))
		}))
		defer backend.Close()

		delayedReady := make(chan struct{})
		go func() {
			time.Sleep(60 * time.Millisecond)
			rawLn, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", delayedPort))
			if err != nil {
				close(delayedReady)
				return
			}
			tlsLn := tls.NewListener(rawLn, &tls.Config{
				Certificates: []tls.Certificate{podCert},
				MinVersion:   tls.VersionTLS13,
				NextProtos:   []string{IngressALPN},
				ClientAuth:   tls.RequireAnyClientCert,
				VerifyConnection: func(cs tls.ConnectionState) error {
					if cs.NegotiatedProtocol != IngressALPN || len(cs.PeerCertificates) != 1 {
						return errPeerALPN
					}
					got, ok := cs.PeerCertificates[0].PublicKey.(ed25519.PublicKey)
					if !ok || subtle.ConstantTimeCompare(got, edgePub) != 1 {
						return errPeerKey
					}
					return nil
				},
			})
			t.Cleanup(func() { _ = tlsLn.Close() })
			close(delayedReady)
			c, err := tlsLn.Accept()
			if err != nil {
				return
			}
			defer c.Close()
			br := bufio.NewReader(c)
			_, _ = readBoundedLine(br, maxPreambleReplyBytes)
			_, _ = io.WriteString(c, "OK\n")
			up, err := net.DialTimeout("tcp", backend.Listener.Addr().String(), time.Second)
			if err != nil {
				return
			}
			defer up.Close()
			go func() { _, _ = io.Copy(up, br) }()
			_, _ = io.Copy(c, up)
		}()

		cidrs, _ := ParseCIDRList("127.0.0.0/8")
		relay := NewRelay(RelayConfig{
			Verifier: &TargetVerifier{HMACKey: hmacKey, PodCIDRs: cidrs},
			Dialer: &PodDialer{
				ClientCert:          edgeCert,
				UpstreamPort:        delayedPort,
				DialTimeout:         time.Second,
				RetryBudget:         800 * time.Millisecond,
				RetryInitialBackoff: 20 * time.Millisecond,
			},
			Logger: log.New(io.Discard, "", 0),
		})
		srv := httptest.NewServer(relay)
		defer srv.Close()

		tok, _ := SignTarget(hmacKey, Target{
			Namespace:  "orbit-cloud-sandboxes",
			PodIP:      "127.0.0.1",
			Port:       8080,
			PeerPubKey: base64.RawURLEncoding.EncodeToString(podPub),
			RouteID:    "route-retry",
			Exp:        time.Now().Add(time.Minute).Unix(),
		})
		req, _ := http.NewRequest(http.MethodGet, srv.URL+"/", nil)
		req.Header.Set(TargetHeader, tok)
		resp, err := http.DefaultClient.Do(req)
		<-delayedReady
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK || string(body) != "after-lag" {
			t.Fatalf("transient retry failed: status=%d body=%q", resp.StatusCode, body)
		}
	})

	t.Run("no upstream pooling after unexpose", func(t *testing.T) {
		env := newTestEdgeEnv(t)
		backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte("ok"))
		}))
		defer backend.Close()
		env.fwd.expose(8080, backend.Listener.Addr().String())

		tok := env.sign(t, Target{Port: 8080})
		req1, _ := http.NewRequest(http.MethodGet, env.server.URL+"/", nil)
		req1.Header.Set(TargetHeader, tok)
		resp1, err := http.DefaultClient.Do(req1)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp1.Body.Close()
		if resp1.StatusCode != http.StatusOK {
			t.Fatalf("first request status=%d, want 200", resp1.StatusCode)
		}

		// Revoke the port; the very next request must NOT reuse a pooled connection.
		env.fwd.unexpose(8080)
		req2, _ := http.NewRequest(http.MethodGet, env.server.URL+"/", nil)
		req2.Header.Set(TargetHeader, tok)
		resp2, err := http.DefaultClient.Do(req2)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp2.Body.Close()
		if resp2.StatusCode != http.StatusServiceUnavailable {
			t.Fatalf("post-unexpose status=%d, want 503", resp2.StatusCode)
		}
	})
}

func TestRelaySSEUnbufferedStreaming(t *testing.T) {
	env := newTestEdgeEnv(t)

	// Gate event 2 until the client proves it already received event 1 (zero buffering).
	event1Received := make(chan struct{})
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		flusher := w.(http.Flusher)

		_, _ = fmt.Fprint(w, "data: event-1\n\n")
		flusher.Flush()

		select {
		case <-event1Received:
		case <-r.Context().Done():
			return
		case <-time.After(3 * time.Second):
			return
		}
		_, _ = fmt.Fprint(w, "data: event-2\n\n")
		flusher.Flush()
	}))
	defer backend.Close()
	env.fwd.expose(8080, backend.Listener.Addr().String())

	req, _ := http.NewRequest(http.MethodGet, env.server.URL+"/events", nil)
	req.Header.Set(TargetHeader, env.sign(t, Target{Port: 8080}))

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("SSE status=%d", resp.StatusCode)
	}

	br := bufio.NewReader(resp.Body)
	line1, err := br.ReadString('\n')
	if err != nil || line1 != "data: event-1\n" {
		t.Fatalf("event 1 not streamed unbuffered: line=%q err=%v", line1, err)
	}
	_, _ = br.ReadString('\n') // blank separator line
	close(event1Received)

	line2, err := br.ReadString('\n')
	if err != nil || line2 != "data: event-2\n" {
		t.Fatalf("event 2 mismatch: line=%q err=%v", line2, err)
	}
}

func TestRelaySSEOptionalKeepalive(t *testing.T) {
	env := newTestEdgeEnv(t, func(cfg *RelayConfig) {
		cfg.SSEKeepaliveInterval = 60 * time.Millisecond
	})

	release := make(chan struct{})
	defer close(release)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		flusher := w.(http.Flusher)
		_, _ = fmt.Fprint(w, "data: start\n\n")
		flusher.Flush()
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer backend.Close()
	env.fwd.expose(8080, backend.Listener.Addr().String())

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, env.server.URL+"/events", nil)
	req.Header.Set(TargetHeader, env.sign(t, Target{Port: 8080}))

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	br := bufio.NewReader(resp.Body)
	for {
		line, err := br.ReadString('\n')
		if err != nil {
			t.Fatalf("expected keepalive comment before error: %v", err)
		}
		if line == ": keepalive\n" {
			return
		}
	}
}

func TestRelayWebSocketStreamingAndIdlePing(t *testing.T) {
	env := newTestEdgeEnv(t, func(cfg *RelayConfig) {
		cfg.WSPingInterval = 80 * time.Millisecond
	})

	// Minimal RFC 6455 echo server (no external dependencies).
	wsBackend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(TargetHeader) != "" {
			http.Error(w, "leaked target header", http.StatusInternalServerError)
			return
		}
		if r.URL.Path == "/reject" {
			http.Error(w, "ws forbidden", http.StatusForbidden)
			return
		}
		key := r.Header.Get("Sec-WebSocket-Key")
		h := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
		accept := base64.StdEncoding.EncodeToString(h[:])

		rc := http.NewResponseController(w)
		conn, rw, err := rc.Hijack()
		if err != nil {
			return
		}
		defer conn.Close()

		proto := r.Header.Get("Sec-WebSocket-Protocol")
		resp := "HTTP/1.1 101 Switching Protocols\r\n" +
			"Upgrade: websocket\r\n" +
			"Connection: Upgrade\r\n" +
			"Sec-WebSocket-Accept: " + accept + "\r\n"
		if proto != "" {
			resp += "Sec-WebSocket-Protocol: " + proto + "\r\n"
		}
		resp += "\r\n"
		if _, err := io.WriteString(conn, resp); err != nil {
			return
		}

		for {
			op, payload, err := readWSFrame(rw.Reader)
			if err != nil {
				return
			}
			switch op {
			case 0x1, 0x2: // text / binary echo
				if err := writeServerWSFrame(conn, op, payload); err != nil {
					return
				}
			case 0x8: // close
				_ = writeServerWSFrame(conn, 0x8, nil)
				return
			case 0xA: // unsolicited pong from client
				continue
			}
		}
	}))
	defer wsBackend.Close()
	env.fwd.expose(8080, wsBackend.Listener.Addr().String())

	t.Run("non-101 upstream rejection forwarded cleanly", func(t *testing.T) {
		conn, err := net.DialTimeout("tcp", env.server.Listener.Addr().String(), 2*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(2 * time.Second))

		tok := env.sign(t, Target{Port: 8080})
		reqRaw := "GET /reject HTTP/1.1\r\n" +
			"Host: preview.orbitd.app\r\n" +
			"Upgrade: websocket\r\n" +
			"Connection: Upgrade\r\n" +
			"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
			"Sec-WebSocket-Version: 13\r\n" +
			TargetHeader + ": " + tok + "\r\n\r\n"
		if _, err := io.WriteString(conn, reqRaw); err != nil {
			t.Fatal(err)
		}
		resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("got status %d, want 403", resp.StatusCode)
		}
	})

	t.Run("bidirectional echo and idle 30s-style ping on frame boundaries", func(t *testing.T) {
		conn, err := net.DialTimeout("tcp", env.server.Listener.Addr().String(), 2*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))

		tok := env.sign(t, Target{Port: 8080})
		reqRaw := "GET /ws HTTP/1.1\r\n" +
			"Host: preview.orbitd.app\r\n" +
			"Upgrade: websocket\r\n" +
			"Connection: Upgrade\r\n" +
			"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
			"Sec-WebSocket-Version: 13\r\n" +
			"Sec-WebSocket-Protocol: vite-hmr\r\n" +
			TargetHeader + ": " + tok + "\r\n\r\n"
		if _, err := io.WriteString(conn, reqRaw); err != nil {
			t.Fatal(err)
		}

		br := bufio.NewReader(conn)
		resp, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != http.StatusSwitchingProtocols {
			t.Fatalf("got status %d, want 101", resp.StatusCode)
		}
		if resp.Header.Get("Sec-WebSocket-Protocol") != "vite-hmr" {
			t.Fatalf("Sec-WebSocket-Protocol lost: %q", resp.Header.Get("Sec-WebSocket-Protocol"))
		}

		// 1. Short text message echo.
		if err := writeClientWSFrame(conn, 0x1, []byte("hello-ws")); err != nil {
			t.Fatal(err)
		}
		op, payload, err := readWSFrame(br)
		if err != nil || op != 0x1 || string(payload) != "hello-ws" {
			t.Fatalf("echo 1 failed: op=%#x payload=%q err=%v", op, payload, err)
		}

		// 2. Extended 16-bit length binary message (> 125 bytes).
		big := bytes.Repeat([]byte("A"), 512)
		if err := writeClientWSFrame(conn, 0x2, big); err != nil {
			t.Fatal(err)
		}
		op, payload, err = readWSFrame(br)
		if err != nil || op != 0x2 || !bytes.Equal(payload, big) {
			t.Fatalf("echo 2 failed: op=%#x len=%d err=%v", op, len(payload), err)
		}

		// 3. Sit idle and verify edge injects an RFC 6455 Ping (opcode 0x9).
		op, payload, err = readWSFrame(br)
		if err != nil {
			t.Fatalf("expected idle Ping frame, got err: %v", err)
		}
		if op != 0x9 || len(payload) != 0 {
			t.Fatalf("expected empty Ping (0x9), got op=%#x len=%d", op, len(payload))
		}
		// Reply with Pong (0xA) and verify normal data frames still stream cleanly.
		if err := writeClientWSFrame(conn, 0xA, payload); err != nil {
			t.Fatal(err)
		}
		if err := writeClientWSFrame(conn, 0x1, []byte("after-ping")); err != nil {
			t.Fatal(err)
		}
		for {
			op, payload, err = readWSFrame(br)
			if err != nil {
				t.Fatalf("post-ping echo failed: %v", err)
			}
			if op == 0x9 {
				continue // another idle ping
			}
			if op != 0x1 || string(payload) != "after-ping" {
				t.Fatalf("post-ping echo mismatch: op=%#x payload=%q", op, payload)
			}
			break
		}
	})
}

func TestRelayPerRouteConcurrentStreamCap(t *testing.T) {
	env := newTestEdgeEnv(t, func(cfg *RelayConfig) {
		cfg.MaxStreamsPerRoute = 2
	})

	started := make(chan struct{}, 4)
	release := make(chan struct{})
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/hold" {
			w.Header().Set("Content-Type", "text/event-stream")
			flusher := w.(http.Flusher)
			_, _ = fmt.Fprint(w, "data: held\n\n")
			flusher.Flush()
			started <- struct{}{}
			select {
			case <-release:
			case <-r.Context().Done():
			}
			return
		}
		_, _ = w.Write([]byte("fast-ok"))
	}))
	defer backend.Close()
	env.fwd.expose(8080, backend.Listener.Addr().String())

	// Hold 2 concurrent streams on route-A.
	tokA := env.sign(t, Target{Port: 8080, RouteID: "route-A"})
	var openResps []*http.Response
	for range 2 {
		req, _ := http.NewRequest(http.MethodGet, env.server.URL+"/hold", nil)
		req.Header.Set(TargetHeader, tokA)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("held stream status=%d", resp.StatusCode)
		}
		openResps = append(openResps, resp)
		<-started
	}

	// 3rd concurrent request on route-A must receive 429 Too Many Requests.
	req3, _ := http.NewRequest(http.MethodGet, env.server.URL+"/fast", nil)
	req3.Header.Set(TargetHeader, tokA)
	resp3, err := http.DefaultClient.Do(req3)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp3.Body.Close()
	if resp3.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("3rd stream on route-A: got status %d, want 429", resp3.StatusCode)
	}
	if resp3.Header.Get("Retry-After") == "" {
		t.Fatal("429 response missing Retry-After header")
	}

	// Independent route-B is unaffected by route-A's cap.
	tokB := env.sign(t, Target{Port: 8080, RouteID: "route-B"})
	reqB, _ := http.NewRequest(http.MethodGet, env.server.URL+"/fast", nil)
	reqB.Header.Set(TargetHeader, tokB)
	respB, err := http.DefaultClient.Do(reqB)
	if err != nil {
		t.Fatal(err)
	}
	_ = respB.Body.Close()
	if respB.StatusCode != http.StatusOK {
		t.Fatalf("route-B request status=%d, want 200", respB.StatusCode)
	}

	// Release held streams on route-A and verify slots are reclaimed.
	close(release)
	for _, r := range openResps {
		_, _ = io.Copy(io.Discard, r.Body)
		_ = r.Body.Close()
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && env.relay.limiter.Active("route-A") != 0 {
		time.Sleep(10 * time.Millisecond)
	}
	if active := env.relay.limiter.Active("route-A"); active != 0 {
		t.Fatalf("route-A active streams=%d after close, want 0", active)
	}

	reqAfter, _ := http.NewRequest(http.MethodGet, env.server.URL+"/fast", nil)
	reqAfter.Header.Set(TargetHeader, tokA)
	respAfter, err := http.DefaultClient.Do(reqAfter)
	if err != nil {
		t.Fatal(err)
	}
	_ = respAfter.Body.Close()
	if respAfter.StatusCode != http.StatusOK {
		t.Fatalf("post-release route-A status=%d, want 200", respAfter.StatusCode)
	}
}

func TestHealthHandler(t *testing.T) {
	srv := httptest.NewServer(healthHandler())
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || strings.TrimSpace(string(body)) != "ok" {
		t.Fatalf("healthz: status=%d body=%q", resp.StatusCode, body)
	}

	resp404, err := http.Get(srv.URL + "/other")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp404.Body.Close()
	if resp404.StatusCode != http.StatusNotFound {
		t.Fatalf("healthz /other: status=%d, want 404", resp404.StatusCode)
	}
}

// Minimal RFC 6455 frame helpers for tests.
func readWSFrame(r *bufio.Reader) (byte, []byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	op := hdr[0] & 0x0f
	masked := (hdr[1] & 0x80) != 0
	length := uint64(hdr[1] & 0x7f)
	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	var mask [4]byte
	if masked {
		if _, err := io.ReadFull(r, mask[:]); err != nil {
			return 0, nil, err
		}
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(r, payload); err != nil {
		return 0, nil, err
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return op, payload, nil
}

func writeServerWSFrame(w io.Writer, op byte, payload []byte) error {
	var hdr []byte
	hdr = append(hdr, 0x80|op)
	switch {
	case len(payload) < 126:
		hdr = append(hdr, byte(len(payload)))
	case len(payload) <= 65535:
		hdr = append(hdr, 126, byte(len(payload)>>8), byte(len(payload)))
	default:
		var ext [8]byte
		binary.BigEndian.PutUint64(ext[:], uint64(len(payload)))
		hdr = append(hdr, 127)
		hdr = append(hdr, ext[:]...)
	}
	if _, err := w.Write(hdr); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

func writeClientWSFrame(w io.Writer, op byte, payload []byte) error {
	mask := [4]byte{0x12, 0x34, 0x56, 0x78}
	var hdr []byte
	hdr = append(hdr, 0x80|op)
	switch {
	case len(payload) < 126:
		hdr = append(hdr, 0x80|byte(len(payload)))
	case len(payload) <= 65535:
		hdr = append(hdr, 0x80|126, byte(len(payload)>>8), byte(len(payload)))
	default:
		var ext [8]byte
		binary.BigEndian.PutUint64(ext[:], uint64(len(payload)))
		hdr = append(hdr, 0x80|127)
		hdr = append(hdr, ext[:]...)
	}
	hdr = append(hdr, mask[:]...)
	masked := make([]byte, len(payload))
	for i := range payload {
		masked[i] = payload[i] ^ mask[i%4]
	}
	if _, err := w.Write(hdr); err != nil {
		return err
	}
	_, err := w.Write(masked)
	return err
}
