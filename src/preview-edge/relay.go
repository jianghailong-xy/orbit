package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"strings"
	"sync"
	"time"
)

// RouteLimiter caps concurrent active HTTP, SSE, and WebSocket streams per routeId.
type RouteLimiter struct {
	max    int
	mu     sync.Mutex
	active map[string]int
}

func NewRouteLimiter(maxPerRoute int) *RouteLimiter {
	return &RouteLimiter{
		max:    maxPerRoute,
		active: make(map[string]int),
	}
}

func (l *RouteLimiter) Acquire(routeID string) bool {
	if l.max <= 0 {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.active[routeID] >= l.max {
		return false
	}
	l.active[routeID]++
	return true
}

func (l *RouteLimiter) Release(routeID string) {
	if l.max <= 0 {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	n := l.active[routeID] - 1
	if n <= 0 {
		delete(l.active, routeID)
		return
	}
	l.active[routeID] = n
}

func (l *RouteLimiter) Active(routeID string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.active[routeID]
}

// RelayConfig configures the stateless HTTP/SSE/WebSocket preview edge relay.
type RelayConfig struct {
	Verifier             *TargetVerifier
	Dialer               *PodDialer
	MaxStreamsPerRoute   int
	WSPingInterval       time.Duration
	SSEKeepaliveInterval time.Duration
	RetryAfterSeconds    int
	Logger               *log.Logger
}

// Relay verifies signed preview target headers and streams HTTP, SSE, and WebSocket
// traffic to sandbox Pods over key-pinned Ed25519 mTLS without buffering.
type Relay struct {
	verifier             *TargetVerifier
	dialer               *PodDialer
	limiter              *RouteLimiter
	wsPingInterval       time.Duration
	sseKeepaliveInterval time.Duration
	retryAfterSeconds    int
	logger               *log.Logger
	proxy                *httputil.ReverseProxy
}

type preDialedConnKey struct{}

type onceConn struct {
	mu   sync.Mutex
	conn net.Conn
	used bool
}

func (o *onceConn) take() (net.Conn, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.used || o.conn == nil {
		return nil, errors.New("pre-dialed upstream connection already consumed")
	}
	o.used = true
	c := o.conn
	o.conn = nil
	return c, nil
}

func (o *onceConn) closeIfUnused() {
	o.mu.Lock()
	c := o.conn
	o.conn = nil
	o.used = true
	o.mu.Unlock()
	if c != nil {
		_ = c.Close()
	}
}

func NewRelay(cfg RelayConfig) *Relay {
	retryAfter := cfg.RetryAfterSeconds
	if retryAfter <= 0 {
		retryAfter = 2
	}
	wsPing := cfg.WSPingInterval
	if wsPing == 0 {
		wsPing = 30 * time.Second
	}
	logger := cfg.Logger
	if logger == nil {
		logger = log.Default()
	}

	r := &Relay{
		verifier:             cfg.Verifier,
		dialer:               cfg.Dialer,
		limiter:              NewRouteLimiter(cfg.MaxStreamsPerRoute),
		wsPingInterval:       wsPing,
		sseKeepaliveInterval: cfg.SSEKeepaliveInterval,
		retryAfterSeconds:    retryAfter,
		logger:               logger,
	}

	// Single transport with DisableKeepAlives: true so upstream connections are never
	// pooled across routes, requests, or revoked policies (design §8.3 #2).
	transport := &http.Transport{
		DisableKeepAlives:  true,
		DisableCompression: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			slot, ok := ctx.Value(preDialedConnKey{}).(*onceConn)
			if !ok || slot == nil {
				return nil, errors.New("missing pre-dialed upstream connection")
			}
			return slot.take()
		},
	}

	r.proxy = &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -1, // flush every write immediately for SSE and chunked HTTP
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = "http"
			pr.Out.URL.Host = "127.0.0.1"
			pr.Out.Host = pr.In.Host
			pr.Out.Header.Del(TargetHeader)
			// Preserve gateway-supplied forwarding headers without injecting the edge's own pod IP.
			for _, h := range []string{"X-Forwarded-For", "X-Forwarded-Proto", "X-Forwarded-Host"} {
				if vals := pr.In.Header.Values(h); len(vals) > 0 {
					cp := make([]string, len(vals))
					copy(cp, vals)
					pr.Out.Header[h] = cp
				}
			}
		},
		ErrorHandler: func(w http.ResponseWriter, req *http.Request, err error) {
			if errors.Is(err, context.Canceled) {
				return
			}
			r.logger.Printf("relay upstream error method=%s path=%s err=%v", req.Method, req.URL.Path, err)
			writeServiceUnavailable(w, r.retryAfterSeconds, "preview upstream unavailable")
		},
	}

	return r
}

func (r *Relay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	target, err := r.verifier.VerifyHeader(req.Header.Values(TargetHeader))
	if err != nil {
		reason := targetRefusalOf(err)
		r.logger.Printf("target rejected reason=%s remote=%s", reason, req.RemoteAddr)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, "invalid preview target\n")
		return
	}

	if !r.limiter.Acquire(target.RouteID) {
		r.logger.Printf("route stream cap exceeded route=%s", target.RouteID)
		w.Header().Set("Retry-After", "1")
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = io.WriteString(w, "too many concurrent preview streams for this route\n")
		return
	}
	defer r.limiter.Release(target.RouteID)

	upConn, err := r.dialer.Dial(req.Context(), target)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return
		}
		var tlsErr *UpstreamTLSError
		if errors.As(err, &tlsErr) {
			r.logger.Printf("upstream TLS rejected route=%s err=%v", target.RouteID, tlsErr)
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = io.WriteString(w, "preview upstream TLS verification failed\n")
			return
		}
		r.logger.Printf("upstream refused route=%s err=%v", target.RouteID, err)
		writeServiceUnavailable(w, r.retryAfterSeconds, "preview target refused connection")
		return
	}

	if isWebSocketUpgrade(req) {
		handleWebSocket(w, req, upConn, r.wsPingInterval, r.retryAfterSeconds)
		return
	}

	slot := &onceConn{conn: upConn}
	defer slot.closeIfUnused()
	proxyReq := req.WithContext(context.WithValue(req.Context(), preDialedConnKey{}, slot))

	if r.sseKeepaliveInterval > 0 {
		kw := newSSEKeepaliveWriter(w, r.sseKeepaliveInterval)
		defer kw.Stop()
		r.proxy.ServeHTTP(kw, proxyReq)
		return
	}
	r.proxy.ServeHTTP(w, proxyReq)
}

// sseKeepaliveWriter optionally emits `: keepalive\n\n` comments on silent text/event-stream
// responses (design §8.3 #6), only when the previous byte written ended a line.
type sseKeepaliveWriter struct {
	w        http.ResponseWriter
	flusher  http.Flusher
	interval time.Duration

	mu          sync.Mutex
	isSSE       bool
	started     bool
	endedLine   bool
	lastWriteAt time.Time
	done        chan struct{}
	wg          sync.WaitGroup
}

func newSSEKeepaliveWriter(w http.ResponseWriter, interval time.Duration) *sseKeepaliveWriter {
	flusher, _ := w.(http.Flusher)
	return &sseKeepaliveWriter{
		w:           w,
		flusher:     flusher,
		interval:    interval,
		endedLine:   true,
		lastWriteAt: time.Now(),
		done:        make(chan struct{}),
	}
}

func (s *sseKeepaliveWriter) Header() http.Header {
	return s.w.Header()
}

func (s *sseKeepaliveWriter) WriteHeader(code int) {
	s.mu.Lock()
	ct := strings.ToLower(s.w.Header().Get("Content-Type"))
	if strings.HasPrefix(ct, "text/event-stream") && !s.started {
		s.isSSE = true
		s.started = true
		s.lastWriteAt = time.Now()
		s.wg.Add(1)
		go s.keepaliveLoop()
	}
	s.w.WriteHeader(code)
	s.mu.Unlock()
}

func (s *sseKeepaliveWriter) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.started {
		ct := strings.ToLower(s.w.Header().Get("Content-Type"))
		if strings.HasPrefix(ct, "text/event-stream") {
			s.isSSE = true
			s.started = true
			s.lastWriteAt = time.Now()
			s.wg.Add(1)
			go s.keepaliveLoop()
		}
	}
	n, err := s.w.Write(p)
	if n > 0 {
		s.lastWriteAt = time.Now()
		s.endedLine = p[n-1] == '\n'
	}
	return n, err
}

func (s *sseKeepaliveWriter) Flush() {
	s.mu.Lock()
	if s.flusher != nil {
		s.flusher.Flush()
	}
	s.mu.Unlock()
}

func (s *sseKeepaliveWriter) Unwrap() http.ResponseWriter {
	return s.w
}

func (s *sseKeepaliveWriter) keepaliveLoop() {
	defer s.wg.Done()
	checkEvery := s.interval / 4
	if checkEvery < 10*time.Millisecond {
		checkEvery = 10 * time.Millisecond
	}
	if checkEvery > time.Second {
		checkEvery = time.Second
	}
	ticker := time.NewTicker(checkEvery)
	defer ticker.Stop()
	for {
		select {
		case <-s.done:
			return
		case now := <-ticker.C:
			s.mu.Lock()
			if s.isSSE && s.endedLine && now.Sub(s.lastWriteAt) >= s.interval {
				if _, err := io.WriteString(s.w, ": keepalive\n\n"); err == nil {
					if s.flusher != nil {
						s.flusher.Flush()
					}
					s.lastWriteAt = time.Now()
					s.endedLine = true
				}
			}
			s.mu.Unlock()
		}
	}
}

func (s *sseKeepaliveWriter) Stop() {
	close(s.done)
	s.wg.Wait()
}

func healthHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/healthz" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprintln(w, "ok")
	})
}
