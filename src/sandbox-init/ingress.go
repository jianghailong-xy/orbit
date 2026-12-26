package main

import (
	"bufio"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/subtle"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The preview ingress forwarder (docs/cloud-services-design.md ruling C4, §2.3, §8):
//
// PID 1 opens a TCP listener on port 7421 once the egress proof has succeeded and ctl expose has
// allow-listed a port. Every connection speaks TLS 1.3 with ALPN "orbit-ingress/1", a per-run
// Ed25519 keypair, tls.RequireAnyClientCert, and VerifyConnection pinning the edge proxy's
// Ed25519 public key (reusing pinnedEd25519TLS from mount_direct.go).
//
// Wire protocol after the TLS 1.3 handshake:
//   edge -> init:  "PORT <port> [owner|public]\n"  (also accepts "auth=owner" / "auth=public";
//                   omitted auth defaults to "public" so unlabelled traffic never extends idle TTL)
//   init -> edge:  "OK\n"                          on success, followed immediately by raw full-duplex
//                                                  TCP forwarding (HTTP, SSE, WebSocket upgrades, ...)
//                  "ERR port not allowed\n"        port is not allow-listed (or was unexposed)
//                  "ERR nothing listening\n"       127.0.0.1:<port> and Pod IP fallback refused/failed
//                  "ERR bad request\n"             malformed preamble line
//
// Because TLS 1.3 finishes the client's Handshake() before the server validates the client
// certificate, the edge must read "OK\n" before treating the tunnel as open (§8.3 item 3).
// Because deleting expose-<id> does not drop established conntrack flows, ctl unexpose actively
// closes every open :7421 connection for that port (§8.3 item 2).

const (
	ingressPort             = 7421
	ingressALPN             = "orbit-ingress/1"
	ingressAuthOwner        = "owner"
	ingressAuthPublic       = "public"
	ingressHandshakeTimeout = 5 * time.Second
	ingressDialTimeout      = 2 * time.Second
	maxIngressPreamble      = 512
	maxPendingIngress       = 32
	ingressTouchInterval    = time.Second
)

// ingressAddr is where the forwarder binds; tests override it to "127.0.0.1:0".
var ingressAddr = fmt.Sprintf(":%d", ingressPort)

var errIngressPeer = errors.New("the ingress peer did not present the pinned edge key")

type ingressActivity struct {
	Owner  string `json:"owner,omitempty"`
	Public string `json:"public,omitempty"`
}

type ingressStatus struct {
	ListenPort        int    `json:"listenPort,omitempty"`
	PubKey            string `json:"pubKey,omitempty"`
	Ports             []int  `json:"ports"`
	ActiveConnections int    `json:"activeConnections"`
}

type exposeResult struct {
	Port       int    `json:"port"`
	ListenPort int    `json:"listenPort"`
	PubKey     string `json:"pubKey"`
	Ports      []int  `json:"ports"`
}

type unexposeResult struct {
	Port              int   `json:"port"`
	ClosedConnections int   `json:"closedConnections"`
	Ports             []int `json:"ports"`
}

type activeIngressConn struct {
	client  net.Conn
	backend net.Conn
}

func (a *activeIngressConn) close() {
	_ = a.client.Close()
	_ = a.backend.Close()
}

type ingressForwarder struct {
	allowAccept func() error
	listenAddr  string
	podIPs      func() []net.IP
	dialTimeout time.Duration
	now         func() time.Time

	pending chan struct{}

	lastOwnerNano  atomic.Int64
	lastPublicNano atomic.Int64

	mu         sync.Mutex
	closed     bool
	podPriv    ed25519.PrivateKey
	podPub     ed25519.PublicKey
	edgePub    ed25519.PublicKey
	ln         net.Listener
	listenPort int
	allowed    map[int]bool
	active     map[int]map[*activeIngressConn]struct{}
}

func newIngressForwarder(allowAccept func() error) *ingressForwarder {
	return &ingressForwarder{
		allowAccept: allowAccept,
		podIPs:      localPodIPs,
		dialTimeout: ingressDialTimeout,
		now:         time.Now,
		pending:     make(chan struct{}, maxPendingIngress),
		allowed:     map[int]bool{},
		active:      map[int]map[*activeIngressConn]struct{}{},
	}
}

// parseEd25519PublicKey decodes a 32-byte Ed25519 public key from hex or base64 (std or URL, padded or raw).
func parseEd25519PublicKey(raw string) (ed25519.PublicKey, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, errors.New("edge public key is empty")
	}
	if len(s) == ed25519.PublicKeySize*2 {
		if b, err := hex.DecodeString(s); err == nil && len(b) == ed25519.PublicKeySize {
			return ed25519.PublicKey(b), nil
		}
	}
	for _, enc := range []*base64.Encoding{
		base64.StdEncoding,
		base64.RawStdEncoding,
		base64.URLEncoding,
		base64.RawURLEncoding,
	} {
		if b, err := enc.DecodeString(s); err == nil && len(b) == ed25519.PublicKeySize {
			return ed25519.PublicKey(b), nil
		}
	}
	return nil, errors.New("invalid Ed25519 public key: expected 32 bytes encoded as hex or base64")
}

// ingressTLS builds the server TLS 1.3 config for TCP 7421 using mount_direct.go's key-pinning helper.
func (f *ingressForwarder) tlsConfig(own ed25519.PrivateKey) (*tls.Config, error) {
	return pinnedEd25519TLS(own, ingressALPN, "orbit-ingress", func(got ed25519.PublicKey) bool {
		f.mu.Lock()
		expected := f.edgePub
		f.mu.Unlock()
		return len(expected) == ed25519.PublicKeySize && subtle.ConstantTimeCompare(got, expected) == 1
	}, errIngressPeer)
}

// ingressClientTLS builds the edge client's TLS 1.3 config pinned to podPub.
func ingressClientTLS(edgePriv ed25519.PrivateKey, podPub ed25519.PublicKey) (*tls.Config, error) {
	return pinnedEd25519TLS(edgePriv, ingressALPN, "orbit-ingress-edge", func(got ed25519.PublicKey) bool {
		return len(podPub) == ed25519.PublicKeySize && subtle.ConstantTimeCompare(got, podPub) == 1
	}, errIngressPeer)
}

// hasEdgeKey reports whether an Ed25519 edge public key has already been pinned.
func (f *ingressForwarder) hasEdgeKey() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.edgePub) == ed25519.PublicKeySize
}

// allowPort allow-lists port for the TCP 7421 forwarder without requiring an edge key yet.
// The listener itself opens only once expose pins an Ed25519 edge public key.
func (f *ingressForwarder) allowPort(port int) error {
	if f.allowAccept != nil {
		if err := f.allowAccept(); err != nil {
			return err
		}
	}
	if port < 1 || port > 65535 {
		return fmt.Errorf("invalid port %d: must be 1..65535", port)
	}
	if port == ingressPort {
		return fmt.Errorf("port %d is reserved for the ingress forwarder", ingressPort)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return errors.New("the sandbox is stopping")
	}
	if f.ln != nil && port == f.listenPort {
		return fmt.Errorf("port %d is reserved for the ingress forwarder", f.listenPort)
	}
	f.allowed[port] = true
	return nil
}

// expose allow-lists port and ensures the per-run keypair and TCP 7421 mTLS listener are active.
// It refuses before proveEgress succeeds (via allowAccept).
func (f *ingressForwarder) expose(port int, edgeKeyRaw string) (*exposeResult, error) {
	if f.allowAccept != nil {
		if err := f.allowAccept(); err != nil {
			return nil, err
		}
	}
	if port < 1 || port > 65535 {
		return nil, fmt.Errorf("invalid port %d: must be 1..65535", port)
	}
	if port == ingressPort {
		return nil, fmt.Errorf("port %d is reserved for the ingress forwarder", ingressPort)
	}

	var parsedEdge ed25519.PublicKey
	if strings.TrimSpace(edgeKeyRaw) != "" {
		k, err := parseEd25519PublicKey(edgeKeyRaw)
		if err != nil {
			return nil, err
		}
		parsedEdge = k
	}

	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return nil, errors.New("the sandbox is stopping")
	}
	if parsedEdge != nil {
		f.edgePub = parsedEdge
	} else if len(f.edgePub) != ed25519.PublicKeySize {
		return nil, errors.New("expose requires --edge-key")
	}

	if f.podPriv == nil {
		pub, priv, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return nil, fmt.Errorf("generating ingress keypair: %w", err)
		}
		f.podPub = pub
		f.podPriv = priv
	}

	if f.ln == nil {
		cfg, err := f.tlsConfig(f.podPriv)
		if err != nil {
			return nil, fmt.Errorf("building ingress TLS config: %w", err)
		}
		addr := f.listenAddr
		if addr == "" {
			addr = ingressAddr
		}
		rawLn, err := net.Listen("tcp", addr)
		if err != nil {
			return nil, fmt.Errorf("the ingress port is not available: %w", err)
		}
		actualPort := rawLn.Addr().(*net.TCPAddr).Port
		if port == actualPort {
			rawLn.Close()
			return nil, fmt.Errorf("port %d is reserved for the ingress forwarder", actualPort)
		}
		f.ln = rawLn
		f.listenPort = actualPort
		go f.acceptLoop(rawLn, cfg)
	} else if port == f.listenPort {
		return nil, fmt.Errorf("port %d is reserved for the ingress forwarder", f.listenPort)
	}

	f.allowed[port] = true
	return &exposeResult{
		Port:       port,
		ListenPort: f.listenPort,
		PubKey:     hex.EncodeToString(f.podPub),
		Ports:      f.portsLocked(),
	}, nil
}

// unexpose removes port from the allow-list and actively closes every open connection to it.
func (f *ingressForwarder) unexpose(port int) (*unexposeResult, error) {
	if port < 1 || port > 65535 {
		return nil, fmt.Errorf("invalid port %d: must be 1..65535", port)
	}
	f.mu.Lock()
	delete(f.allowed, port)
	var toClose []*activeIngressConn
	if conns := f.active[port]; len(conns) > 0 {
		toClose = make([]*activeIngressConn, 0, len(conns))
		for c := range conns {
			toClose = append(toClose, c)
		}
		delete(f.active, port)
	}
	ports := f.portsLocked()
	f.mu.Unlock()

	for _, c := range toClose {
		c.close()
	}
	return &unexposeResult{
		Port:              port,
		ClosedConnections: len(toClose),
		Ports:             ports,
	}, nil
}

// close shuts down the TCP 7421 listener and actively closes all forwarded connections.
func (f *ingressForwarder) close() {
	f.mu.Lock()
	f.closed = true
	ln := f.ln
	f.ln = nil
	f.allowed = map[int]bool{}
	var toClose []*activeIngressConn
	for port, conns := range f.active {
		for c := range conns {
			toClose = append(toClose, c)
		}
		delete(f.active, port)
	}
	f.mu.Unlock()

	if ln != nil {
		_ = ln.Close()
	}
	for _, c := range toClose {
		c.close()
	}
}

func (f *ingressForwarder) portsLocked() []int {
	ports := make([]int, 0, len(f.allowed))
	for p := range f.allowed {
		ports = append(ports, p)
	}
	sort.Ints(ports)
	return ports
}

// snapshot returns the current status fields for ctl status.
func (f *ingressForwarder) snapshot() (*ingressStatus, *ingressActivity) {
	var act *ingressActivity
	ownerNano := f.lastOwnerNano.Load()
	publicNano := f.lastPublicNano.Load()
	if ownerNano > 0 || publicNano > 0 {
		act = &ingressActivity{}
		if ownerNano > 0 {
			act.Owner = time.Unix(0, ownerNano).UTC().Format(time.RFC3339Nano)
		}
		if publicNano > 0 {
			act.Public = time.Unix(0, publicNano).UTC().Format(time.RFC3339Nano)
		}
	}

	f.mu.Lock()
	defer f.mu.Unlock()
	if f.ln == nil && len(f.allowed) == 0 && len(f.podPub) == 0 {
		return nil, act
	}
	activeCount := 0
	for _, conns := range f.active {
		activeCount += len(conns)
	}
	st := &ingressStatus{
		ListenPort:        f.listenPort,
		Ports:             f.portsLocked(),
		ActiveConnections: activeCount,
	}
	if len(f.podPub) == ed25519.PublicKeySize {
		st.PubKey = hex.EncodeToString(f.podPub)
	}
	return st, act
}

func (f *ingressForwarder) acceptLoop(ln net.Listener, cfg *tls.Config) {
	for {
		raw, err := ln.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			time.Sleep(50 * time.Millisecond)
			continue
		}
		// Never accept before proveEgress succeeds (or while stopping).
		if f.allowAccept != nil && f.allowAccept() != nil {
			_ = raw.Close()
			continue
		}
		select {
		case f.pending <- struct{}{}:
		default:
			_ = raw.Close()
			continue
		}
		go f.handleConn(raw, cfg)
	}
}

func (f *ingressForwarder) handleConn(raw net.Conn, cfg *tls.Config) {
	released := false
	releasePending := func() {
		if !released {
			released = true
			<-f.pending
		}
	}
	defer releasePending()

	tlsConn := tls.Server(raw, cfg)
	defer tlsConn.Close()

	_ = tlsConn.SetDeadline(time.Now().Add(ingressHandshakeTimeout))
	if err := tlsConn.Handshake(); err != nil {
		return
	}

	br := bufio.NewReaderSize(tlsConn, 4096)
	line, err := readPreambleLine(br, maxIngressPreamble)
	if err != nil {
		_, _ = io.WriteString(tlsConn, "ERR bad request\n")
		return
	}
	port, auth, err := parseIngressPreamble(line)
	if err != nil {
		_, _ = io.WriteString(tlsConn, "ERR bad request\n")
		return
	}

	if !f.isPortAllowed(port) {
		_, _ = io.WriteString(tlsConn, "ERR port not allowed\n")
		return
	}

	var localIP net.IP
	if ta, ok := raw.LocalAddr().(*net.TCPAddr); ok {
		localIP = ta.IP
	}
	backend, err := f.dialTarget(port, localIP)
	if err != nil {
		_, _ = io.WriteString(tlsConn, "ERR nothing listening\n")
		return
	}

	pair := &activeIngressConn{client: tlsConn, backend: backend}
	if !f.registerActive(port, pair) {
		_ = backend.Close()
		_, _ = io.WriteString(tlsConn, "ERR port not allowed\n")
		return
	}
	defer func() {
		f.unregisterActive(port, pair)
		pair.close()
	}()

	if _, err := io.WriteString(tlsConn, "OK\n"); err != nil {
		return
	}
	// Handshake and target dial succeeded: release the pending-handshake slot and clear deadlines
	// so long streams (SSE, WebSocket, HTTP keep-alive) stay open indefinitely.
	releasePending()
	_ = tlsConn.SetDeadline(time.Time{})

	f.recordIngress(auth, true)
	touch := func() { f.recordIngress(auth, false) }

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		if err := copyAndTouch(backend, br, touch); err != nil {
			_ = backend.Close()
			return
		}
		closeWrite(backend)
	}()
	go func() {
		defer wg.Done()
		if err := copyAndTouch(tlsConn, backend, touch); err != nil {
			_ = tlsConn.Close()
			return
		}
		_ = tlsConn.CloseWrite()
	}()
	wg.Wait()
}

func (f *ingressForwarder) isPortAllowed(port int) bool {
	if f.allowAccept != nil && f.allowAccept() != nil {
		return false
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	return !f.closed && f.allowed[port] && port != f.listenPort
}

func (f *ingressForwarder) registerActive(port int, pair *activeIngressConn) bool {
	if f.allowAccept != nil && f.allowAccept() != nil {
		return false
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed || !f.allowed[port] || port == f.listenPort {
		return false
	}
	if f.active[port] == nil {
		f.active[port] = map[*activeIngressConn]struct{}{}
	}
	f.active[port][pair] = struct{}{}
	return true
}

func (f *ingressForwarder) unregisterActive(port int, pair *activeIngressConn) {
	f.mu.Lock()
	if conns := f.active[port]; conns != nil {
		delete(conns, pair)
		if len(conns) == 0 {
			delete(f.active, port)
		}
	}
	f.mu.Unlock()
}

// recordIngress updates the owner or public lastIngressAt timestamp. When force is false, updates
// are throttled to at most once per ingressTouchInterval so streaming copies stay lock-free.
func (f *ingressForwarder) recordIngress(auth string, force bool) {
	var target *atomic.Int64
	if auth == ingressAuthOwner {
		target = &f.lastOwnerNano
	} else {
		target = &f.lastPublicNano
	}
	nowNano := f.now().UTC().UnixNano()
	for {
		prev := target.Load()
		if !force && prev > 0 && nowNano-prev < int64(ingressTouchInterval) {
			return
		}
		if nowNano <= prev {
			return
		}
		if target.CompareAndSwap(prev, nowNano) {
			return
		}
	}
}

// dialTarget tries 127.0.0.1:<port> first, then [::1]:<port>, then Pod IP fallback(s).
func (f *ingressForwarder) dialTarget(port int, localIP net.IP) (net.Conn, error) {
	portStr := strconv.Itoa(port)
	candidates := make([]string, 0, 4)
	seen := map[string]bool{}
	addIP := func(ip net.IP) {
		if ip == nil || ip.IsUnspecified() {
			return
		}
		s := ip.String()
		if seen[s] {
			return
		}
		seen[s] = true
		candidates = append(candidates, net.JoinHostPort(s, portStr))
	}

	// Primary target: localhost.
	addIP(net.IPv4(127, 0, 0, 1))
	addIP(net.IPv6loopback)

	// Fallback: the Pod IP that accepted the :7421 connection (if non-loopback), plus any
	// non-loopback interface/configured Pod IPs.
	if localIP != nil && !localIP.IsLoopback() {
		addIP(localIP)
	}
	if f.podIPs != nil {
		for _, ip := range f.podIPs() {
			addIP(ip)
		}
	}

	var lastErr error
	timeout := f.dialTimeout
	if timeout <= 0 {
		timeout = ingressDialTimeout
	}
	for _, addr := range candidates {
		c, err := net.DialTimeout("tcp", addr, timeout)
		if err == nil {
			return c, nil
		}
		lastErr = err
	}
	if lastErr == nil {
		lastErr = errors.New("no target address")
	}
	return nil, lastErr
}

// localPodIPs returns the Pod's non-loopback, non-link-local unicast IPs (IPv4 first).
func localPodIPs() []net.IP {
	var v4, v6 []net.IP
	seen := map[string]bool{}
	add := func(ip net.IP) {
		if ip == nil || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() || !ip.IsGlobalUnicast() {
			return
		}
		s := ip.String()
		if seen[s] {
			return
		}
		seen[s] = true
		if ip4 := ip.To4(); ip4 != nil {
			v4 = append(v4, ip4)
		} else {
			v6 = append(v6, ip)
		}
	}
	if envIP := strings.TrimSpace(os.Getenv("POD_IP")); envIP != "" {
		add(net.ParseIP(envIP))
	}
	addrs, err := net.InterfaceAddrs()
	if err == nil {
		for _, a := range addrs {
			if ipNet, ok := a.(*net.IPNet); ok {
				add(ipNet.IP)
			}
		}
	}
	return append(v4, v6...)
}

func readPreambleLine(br *bufio.Reader, maxLen int) (string, error) {
	line, err := br.ReadSlice('\n')
	if err != nil {
		return "", err
	}
	if len(line) > maxLen {
		return "", errors.New("preamble line too long")
	}
	return string(line), nil
}

// parseIngressPreamble parses "PORT <port> [owner|public|auth=owner|auth=public]\n".
func parseIngressPreamble(line string) (int, string, error) {
	trimmed := strings.TrimRight(line, "\r\n")
	fields := strings.Fields(trimmed)
	if len(fields) < 2 || len(fields) > 3 || fields[0] != "PORT" {
		return 0, "", errors.New("expected PORT <port> [owner|public]")
	}
	port, err := strconv.Atoi(fields[1])
	if err != nil || port < 1 || port > 65535 {
		return 0, "", errors.New("invalid port")
	}
	auth := ingressAuthPublic
	if len(fields) == 3 {
		switch fields[2] {
		case ingressAuthOwner, "auth=" + ingressAuthOwner:
			auth = ingressAuthOwner
		case ingressAuthPublic, "auth=" + ingressAuthPublic:
			auth = ingressAuthPublic
		default:
			return 0, "", errors.New("invalid auth field")
		}
	}
	return port, auth, nil
}

func copyAndTouch(dst io.Writer, src io.Reader, touch func()) error {
	buf := make([]byte, 32<<10)
	for {
		n, rerr := src.Read(buf)
		if n > 0 {
			touch()
			if _, werr := dst.Write(buf[:n]); werr != nil {
				return werr
			}
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				return nil
			}
			return rerr
		}
	}
}

func closeWrite(c net.Conn) {
	type closeWriter interface {
		CloseWrite() error
	}
	if cw, ok := c.(closeWriter); ok {
		_ = cw.CloseWrite()
	}
}
