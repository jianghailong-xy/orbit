package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

var version = "dev"

const (
	defaultListen        = ":8081"
	defaultMetricsListen = ":9103"
	defaultPollInterval  = 10 * time.Second
	defaultFetchTimeout  = 5 * time.Second
	defaultCacheFile     = "/var/lib/entry-allowlist/hosts.json"
	defaultSecretFile    = "/run/secrets/allowlist-secret"
	defaultCertsDir      = "/data/caddy/certificates"
	defaultRateRPS       = 50.0
	defaultRateBurst     = 200.0
	defaultRateIdleTTL   = 5 * time.Minute
	defaultRateMaxIPs    = 100000
	maxAllowedBodyBytes  = 4 << 20 // 4 MiB
)

type config struct {
	listen        string
	metricsListen string
	allowedURL    string
	secret        string
	caFile        string
	cacheFile     string
	certsDir      string
	pollInterval  time.Duration
	fetchTimeout  time.Duration
	rateRPS       float64
	rateBurst     float64
	rateIdleTTL   time.Duration
	rateMaxIPs    int
}

type cachePayload struct {
	Hosts     []string  `json:"hosts"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type allowedResponse struct {
	Hosts []string `json:"hosts"`
}

type allowlistStore struct {
	mu          sync.RWMutex
	hosts       map[string]struct{}
	lastSync    time.Time
	syncUp      bool
	loadedCache bool

	syncErrors atomic.Uint64
	askAllow   atomic.Uint64
	askDeny    atomic.Uint64
}

func newAllowlistStore() *allowlistStore {
	return &allowlistStore{
		hosts: make(map[string]struct{}),
	}
}

func (s *allowlistStore) loadFromDisk(path string) (int, error) {
	if path == "" {
		return 0, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0, nil
		}
		return 0, err
	}
	var payload cachePayload
	if err := json.Unmarshal(data, &payload); err != nil {
		return 0, fmt.Errorf("parse cache %s: %w", path, err)
	}
	normalized := normalizeHosts(payload.Hosts)
	set := make(map[string]struct{}, len(normalized))
	for _, h := range normalized {
		set[h] = struct{}{}
	}
	s.mu.Lock()
	s.hosts = set
	if !payload.UpdatedAt.IsZero() {
		s.lastSync = payload.UpdatedAt
	}
	s.loadedCache = true
	s.mu.Unlock()
	return len(set), nil
}

func (s *allowlistStore) replace(hosts []string, now time.Time, cachePath string) error {
	normalized := normalizeHosts(hosts)
	set := make(map[string]struct{}, len(normalized))
	for _, h := range normalized {
		set[h] = struct{}{}
	}
	if cachePath != "" {
		if err := writeCacheAtomic(cachePath, cachePayload{Hosts: normalized, UpdatedAt: now.UTC()}); err != nil {
			return err
		}
	}
	s.mu.Lock()
	s.hosts = set
	s.lastSync = now.UTC()
	s.syncUp = true
	s.loadedCache = true
	s.mu.Unlock()
	return nil
}

func (s *allowlistStore) recordSyncFailure() {
	s.syncErrors.Add(1)
	s.mu.Lock()
	s.syncUp = false
	s.mu.Unlock()
}

func (s *allowlistStore) isAllowed(domain string) bool {
	norm, ok := normalizeHost(domain)
	if !ok {
		return false
	}
	s.mu.RLock()
	_, found := s.hosts[norm]
	s.mu.RUnlock()
	return found
}

func (s *allowlistStore) snapshot() (hosts map[string]struct{}, lastSync time.Time, syncUp bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	cp := make(map[string]struct{}, len(s.hosts))
	for h := range s.hosts {
		cp[h] = struct{}{}
	}
	return cp, s.lastSync, s.syncUp
}

func writeCacheAtomic(path string, payload cachePayload) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("mkdir %s: %w", dir, err)
	}
	encoded, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return err
	}
	encoded = append(encoded, '\n')
	tmp, err := os.CreateTemp(dir, ".hosts-*.tmp")
	if err != nil {
		return fmt.Errorf("create temp in %s: %w", dir, err)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(encoded); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func isOrbitDomain(host string) bool {
	for _, suffix := range []string{"orbitd.app", "orbitd.cn", "orbitd.io", "orbitd.work"} {
		if host == suffix || strings.HasSuffix(host, "."+suffix) {
			return true
		}
	}
	return false
}

func normalizeHost(raw string) (string, bool) {
	h := strings.ToLower(strings.TrimSpace(raw))
	if h == "" || len(h) > 253 {
		return "", false
	}
	if strings.ContainsAny(h, " \t\r\n/:@?#") {
		return "", false
	}
	if strings.HasPrefix(h, ".") || strings.HasSuffix(h, ".") {
		return "", false
	}
	if _, err := netip.ParseAddr(h); err == nil {
		return "", false
	}
	labels := strings.Split(h, ".")
	if len(labels) < 2 {
		return "", false
	}
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return "", false
		}
		if label[0] == '-' || label[len(label)-1] == '-' {
			return "", false
		}
		for i := 0; i < len(label); i++ {
			c := label[i]
			if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-') {
				return "", false
			}
		}
	}
	tld := labels[len(labels)-1]
	allDigits := true
	for i := 0; i < len(tld); i++ {
		if tld[i] < '0' || tld[i] > '9' {
			allDigits = false
			break
		}
	}
	if allDigits {
		return "", false
	}
	if isOrbitDomain(h) {
		return "", false
	}
	return h, true
}

func normalizeHosts(raw []string) []string {
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		norm, ok := normalizeHost(item)
		if !ok {
			continue
		}
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}
		out = append(out, norm)
	}
	slices.Sort(out)
	return out
}

// ipLimiter implements a bounded-memory per-IP token bucket.
type ipLimiter struct {
	mu         sync.Mutex
	rps        float64
	burst      float64
	idleTTL    time.Duration
	maxEntries int
	buckets    map[string]*ipBucket
	lastSweep  time.Time
	nowFunc    func() time.Time

	limitedTotal atomic.Uint64
}

type ipBucket struct {
	tokens   float64
	lastSeen time.Time
}

func newIPLimiter(rps, burst float64, idleTTL time.Duration, maxEntries int) *ipLimiter {
	if rps <= 0 {
		rps = defaultRateRPS
	}
	if burst < 1 {
		burst = defaultRateBurst
	}
	if idleTTL <= 0 {
		idleTTL = defaultRateIdleTTL
	}
	if maxEntries <= 0 {
		maxEntries = defaultRateMaxIPs
	}
	return &ipLimiter{
		rps:        rps,
		burst:      burst,
		idleTTL:    idleTTL,
		maxEntries: maxEntries,
		buckets:    make(map[string]*ipBucket),
		nowFunc:    time.Now,
	}
}

func canonicalIP(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if idx := strings.IndexByte(s, ','); idx >= 0 {
		s = strings.TrimSpace(s[:idx])
	}
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	s = strings.TrimPrefix(strings.TrimSuffix(s, "]"), "[")
	if addr, err := netip.ParseAddr(s); err == nil {
		return addr.Unmap().String()
	}
	return s
}

func (l *ipLimiter) allow(rawIP string) bool {
	ip := canonicalIP(rawIP)
	if ip == "" {
		ip = "unknown"
	}
	now := l.nowFunc()

	l.mu.Lock()
	defer l.mu.Unlock()

	if now.Sub(l.lastSweep) >= time.Minute {
		l.sweepLocked(now)
	}

	b, ok := l.buckets[ip]
	if !ok {
		if len(l.buckets) >= l.maxEntries {
			l.sweepLocked(now)
			if len(l.buckets) >= l.maxEntries {
				l.evictOldestLocked()
			}
		}
		b = &ipBucket{tokens: l.burst, lastSeen: now}
		l.buckets[ip] = b
	} else {
		elapsed := now.Sub(b.lastSeen).Seconds()
		if elapsed > 0 {
			b.tokens += elapsed * l.rps
			if b.tokens > l.burst {
				b.tokens = l.burst
			}
		}
		b.lastSeen = now
	}

	if b.tokens < 1.0 {
		l.limitedTotal.Add(1)
		return false
	}
	b.tokens -= 1.0
	return true
}

func (l *ipLimiter) sweepLocked(now time.Time) {
	cutoff := now.Add(-l.idleTTL)
	for k, b := range l.buckets {
		if b.lastSeen.Before(cutoff) {
			delete(l.buckets, k)
		}
	}
	l.lastSweep = now
}

func (l *ipLimiter) evictOldestLocked() {
	var oldestKey string
	var oldestTime time.Time
	first := true
	for k, b := range l.buckets {
		if first || b.lastSeen.Before(oldestTime) {
			oldestKey = k
			oldestTime = b.lastSeen
			first = false
		}
	}
	if !first {
		delete(l.buckets, oldestKey)
	}
}

func (l *ipLimiter) tracked() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.buckets)
}

type certExpiry struct {
	domain   string
	notAfter time.Time
}

func scanCaddyCerts(certsDir string) ([]certExpiry, int) {
	if certsDir == "" {
		return nil, 0
	}
	info, err := os.Stat(certsDir)
	if err != nil || !info.IsDir() {
		return nil, 0
	}
	byDomain := make(map[string]time.Time)
	scanErrors := 0
	_ = filepath.WalkDir(certsDir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			scanErrors++
			return nil
		}
		if d.IsDir() || !strings.HasSuffix(d.Name(), ".crt") {
			return nil
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			scanErrors++
			return nil
		}
		block, _ := pem.Decode(raw)
		if block == nil || block.Type != "CERTIFICATE" {
			scanErrors++
			return nil
		}
		cert, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			scanErrors++
			return nil
		}
		names := cert.DNSNames
		if len(names) == 0 && cert.Subject.CommonName != "" {
			names = []string{cert.Subject.CommonName}
		}
		for _, name := range names {
			norm := strings.ToLower(strings.TrimSpace(name))
			if norm == "" {
				continue
			}
			if prev, ok := byDomain[norm]; !ok || cert.NotAfter.After(prev) {
				byDomain[norm] = cert.NotAfter
			}
		}
		return nil
	})

	out := make([]certExpiry, 0, len(byDomain))
	for domain, notAfter := range byDomain {
		out = append(out, certExpiry{domain: domain, notAfter: notAfter})
	}
	slices.SortFunc(out, func(a, b certExpiry) int {
		return strings.Compare(a.domain, b.domain)
	})
	return out, scanErrors
}

func promEscape(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`)
	return r.Replace(s)
}

func newHTTPClient(caFile string, timeout time.Duration) (*http.Client, error) {
	tlsCfg := &tls.Config{MinVersion: tls.VersionTLS12}
	if caFile != "" {
		pemBytes, err := os.ReadFile(caFile)
		if err != nil {
			return nil, fmt.Errorf("read CA file %s: %w", caFile, err)
		}
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pemBytes) {
			return nil, fmt.Errorf("no valid PEM certificates in %s", caFile)
		}
		tlsCfg.RootCAs = pool
	}
	tr := &http.Transport{
		TLSClientConfig:     tlsCfg,
		MaxIdleConns:        4,
		IdleConnTimeout:     60 * time.Second,
		TLSHandshakeTimeout: timeout,
	}
	return &http.Client{
		Transport: tr,
		Timeout:   timeout,
	}, nil
}

func fetchAllowedHosts(ctx context.Context, client *http.Client, url, secret string) ([]string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "orbit-app-domains-entry-allowlist/"+version)

	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxAllowedBodyBytes+1))
	if err != nil {
		return nil, err
	}
	if len(body) > maxAllowedBodyBytes {
		return nil, fmt.Errorf("response exceeds %d bytes", maxAllowedBodyBytes)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("unexpected status %d", resp.StatusCode)
	}
	var decoded allowedResponse
	if err := json.Unmarshal(body, &decoded); err != nil {
		return nil, fmt.Errorf("invalid JSON: %w", err)
	}
	if decoded.Hosts == nil {
		return nil, errors.New("missing hosts array in response")
	}
	return decoded.Hosts, nil
}

type app struct {
	cfg     config
	store   *allowlistStore
	limiter *ipLimiter
	client  *http.Client
	logger  *slog.Logger
}

func (a *app) syncOnce(ctx context.Context) error {
	hosts, err := fetchAllowedHosts(ctx, a.client, a.cfg.allowedURL, a.cfg.secret)
	if err != nil {
		a.store.recordSyncFailure()
		a.logger.Warn("allowlist sync failed; keeping previous list", "err", err)
		return err
	}
	if err := a.store.replace(hosts, time.Now(), a.cfg.cacheFile); err != nil {
		a.store.recordSyncFailure()
		a.logger.Error("allowlist cache write failed; keeping previous list", "err", err)
		return err
	}
	return nil
}

func (a *app) internalHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "ok\n")
	})
	mux.HandleFunc("GET /ask", func(w http.ResponseWriter, r *http.Request) {
		domain := r.URL.Query().Get("domain")
		w.Header().Set("Cache-Control", "no-store")
		if a.store.isAllowed(domain) {
			a.store.askAllow.Add(1)
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, "ok\n")
			return
		}
		a.store.askDeny.Add(1)
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, "forbidden\n")
	})
	mux.HandleFunc("/limit", func(w http.ResponseWriter, r *http.Request) {
		ip := r.Header.Get("X-Orbit-Limit-IP")
		if ip == "" {
			ip = r.Header.Get("X-Forwarded-For")
		}
		if ip == "" {
			ip = r.RemoteAddr
		}
		w.Header().Set("Cache-Control", "no-store")
		if !a.limiter.allow(ip) {
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, "rate limit exceeded\n")
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	return mux
}

func (a *app) metricsHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "ok\n")
	})
	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, r *http.Request) {
		hosts, lastSync, syncUp := a.store.snapshot()
		certs, scanErrors := scanCaddyCerts(a.cfg.certsDir)

		var b strings.Builder
		b.WriteString("# HELP orbit_app_domains_entry_allowlist_hosts Number of bare-domain hosts currently allowed by the entry.\n")
		b.WriteString("# TYPE orbit_app_domains_entry_allowlist_hosts gauge\n")
		fmt.Fprintf(&b, "orbit_app_domains_entry_allowlist_hosts %d\n", len(hosts))

		b.WriteString("# HELP orbit_app_domains_entry_allowlist_sync_up Whether the latest allowlist fetch from Orbit succeeded (1) or failed (0).\n")
		b.WriteString("# TYPE orbit_app_domains_entry_allowlist_sync_up gauge\n")
		if syncUp {
			b.WriteString("orbit_app_domains_entry_allowlist_sync_up 1\n")
		} else {
			b.WriteString("orbit_app_domains_entry_allowlist_sync_up 0\n")
		}

		b.WriteString("# HELP orbit_app_domains_entry_allowlist_last_sync_timestamp_seconds Unix timestamp of the latest successful allowlist sync (or cached list timestamp).\n")
		b.WriteString("# TYPE orbit_app_domains_entry_allowlist_last_sync_timestamp_seconds gauge\n")
		if !lastSync.IsZero() {
			fmt.Fprintf(&b, "orbit_app_domains_entry_allowlist_last_sync_timestamp_seconds %d\n", lastSync.Unix())
		} else {
			b.WriteString("orbit_app_domains_entry_allowlist_last_sync_timestamp_seconds 0\n")
		}

		b.WriteString("# HELP orbit_app_domains_entry_allowlist_sync_errors_total Total failed allowlist sync attempts.\n")
		b.WriteString("# TYPE orbit_app_domains_entry_allowlist_sync_errors_total counter\n")
		fmt.Fprintf(&b, "orbit_app_domains_entry_allowlist_sync_errors_total %d\n", a.store.syncErrors.Load())

		b.WriteString("# HELP orbit_app_domains_entry_allowlist_ask_total Total Caddy on-demand TLS ask queries answered from memory.\n")
		b.WriteString("# TYPE orbit_app_domains_entry_allowlist_ask_total counter\n")
		fmt.Fprintf(&b, "orbit_app_domains_entry_allowlist_ask_total{result=\"allow\"} %d\n", a.store.askAllow.Load())
		fmt.Fprintf(&b, "orbit_app_domains_entry_allowlist_ask_total{result=\"deny\"} %d\n", a.store.askDeny.Load())

		b.WriteString("# HELP orbit_app_domains_entry_rate_limited_total Total requests rejected by the per-address rate limiter.\n")
		b.WriteString("# TYPE orbit_app_domains_entry_rate_limited_total counter\n")
		fmt.Fprintf(&b, "orbit_app_domains_entry_rate_limited_total %d\n", a.limiter.limitedTotal.Load())

		b.WriteString("# HELP orbit_app_domains_entry_rate_limit_tracked_ips Current number of visitor IP buckets tracked in memory.\n")
		b.WriteString("# TYPE orbit_app_domains_entry_rate_limit_tracked_ips gauge\n")
		fmt.Fprintf(&b, "orbit_app_domains_entry_rate_limit_tracked_ips %d\n", a.limiter.tracked())

		b.WriteString("# HELP orbit_app_domains_entry_certs_total Number of leaf certificates currently present on disk in Caddy storage.\n")
		b.WriteString("# TYPE orbit_app_domains_entry_certs_total gauge\n")
		fmt.Fprintf(&b, "orbit_app_domains_entry_certs_total %d\n", len(certs))

		b.WriteString("# HELP orbit_app_domains_entry_cert_scan_errors_total Certificate files that could not be read or parsed during the latest scrape.\n")
		b.WriteString("# TYPE orbit_app_domains_entry_cert_scan_errors_total gauge\n")
		fmt.Fprintf(&b, "orbit_app_domains_entry_cert_scan_errors_total %d\n", scanErrors)

		b.WriteString("# HELP orbit_app_domains_entry_cert_not_after_seconds Expiration Unix timestamp of each managed leaf certificate on disk.\n")
		b.WriteString("# TYPE orbit_app_domains_entry_cert_not_after_seconds gauge\n")
		for _, c := range certs {
			allowed := "0"
			if _, ok := hosts[c.domain]; ok {
				allowed = "1"
			}
			fmt.Fprintf(&b, "orbit_app_domains_entry_cert_not_after_seconds{domain=\"%s\",allowed=\"%s\"} %d\n",
				promEscape(c.domain), allowed, c.notAfter.Unix())
		}

		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, b.String())
	})
	return mux
}

func envOrDefault(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func envDuration(key string, def time.Duration) (time.Duration, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return def, nil
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d <= 0 {
		return 0, fmt.Errorf("%s must be a positive duration, got %q", key, raw)
	}
	return d, nil
}

func envFloat(key string, def float64) (float64, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return def, nil
	}
	v, err := strconv.ParseFloat(raw, 64)
	if err != nil || v <= 0 {
		return 0, fmt.Errorf("%s must be a positive number, got %q", key, raw)
	}
	return v, nil
}

func envInt(key string, def int) (int, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return def, nil
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v <= 0 {
		return 0, fmt.Errorf("%s must be a positive integer, got %q", key, raw)
	}
	return v, nil
}

func loadConfig() (config, error) {
	pollInterval, err := envDuration("ALLOWLIST_POLL_INTERVAL", defaultPollInterval)
	if err != nil {
		return config{}, err
	}
	fetchTimeout, err := envDuration("ALLOWLIST_FETCH_TIMEOUT", defaultFetchTimeout)
	if err != nil {
		return config{}, err
	}
	rateRPS, err := envFloat("RATE_LIMIT_RPS", defaultRateRPS)
	if err != nil {
		return config{}, err
	}
	rateBurst, err := envFloat("RATE_LIMIT_BURST", defaultRateBurst)
	if err != nil {
		return config{}, err
	}
	rateIdleTTL, err := envDuration("RATE_LIMIT_IDLE_TTL", defaultRateIdleTTL)
	if err != nil {
		return config{}, err
	}
	rateMaxIPs, err := envInt("RATE_LIMIT_MAX_ENTRIES", defaultRateMaxIPs)
	if err != nil {
		return config{}, err
	}

	allowedURL := strings.TrimSpace(os.Getenv("ORBIT_ALLOWED_URL"))
	if allowedURL == "" {
		return config{}, errors.New("ORBIT_ALLOWED_URL is required")
	}

	secret := strings.TrimSpace(os.Getenv("ORBIT_ENTRY_SECRET"))
	if secret == "" {
		secretFile := envOrDefault("ORBIT_ENTRY_SECRET_FILE", defaultSecretFile)
		raw, err := os.ReadFile(secretFile)
		if err != nil {
			return config{}, fmt.Errorf("read ORBIT_ENTRY_SECRET_FILE (%s): %w", secretFile, err)
		}
		secret = strings.TrimSpace(string(raw))
	}
	if secret == "" {
		return config{}, errors.New("entry allowlist secret is empty")
	}

	return config{
		listen:        envOrDefault("ALLOWLIST_LISTEN", defaultListen),
		metricsListen: envOrDefault("ALLOWLIST_METRICS_LISTEN", defaultMetricsListen),
		allowedURL:    allowedURL,
		secret:        secret,
		caFile:        strings.TrimSpace(os.Getenv("ORBIT_ALLOWED_CA_FILE")),
		cacheFile:     envOrDefault("ALLOWLIST_CACHE_FILE", defaultCacheFile),
		certsDir:      envOrDefault("CADDY_CERTS_DIR", defaultCertsDir),
		pollInterval:  pollInterval,
		fetchTimeout:  fetchTimeout,
		rateRPS:       rateRPS,
		rateBurst:     rateBurst,
		rateIdleTTL:   rateIdleTTL,
		rateMaxIPs:    rateMaxIPs,
	}, nil
}

func runHealthcheck() int {
	listen := envOrDefault("ALLOWLIST_LISTEN", defaultListen)
	host, port, err := net.SplitHostPort(listen)
	if err != nil {
		fmt.Fprintf(os.Stderr, "invalid ALLOWLIST_LISTEN %q: %v\n", listen, err)
		return 1
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Get("http://" + net.JoinHostPort(host, port) + "/healthz")
	if err != nil {
		fmt.Fprintf(os.Stderr, "healthcheck failed: %v\n", err)
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fmt.Fprintf(os.Stderr, "healthcheck status %d\n", resp.StatusCode)
		return 1
	}
	return 0
}

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe local /healthz and exit 0 if healthy")
	flag.Parse()
	if *healthcheck {
		os.Exit(runHealthcheck())
	}

	logger := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	cfg, err := loadConfig()
	if err != nil {
		logger.Error("configuration error", "err", err)
		os.Exit(2)
	}
	client, err := newHTTPClient(cfg.caFile, cfg.fetchTimeout)
	if err != nil {
		logger.Error("http client setup failed", "err", err)
		os.Exit(2)
	}

	store := newAllowlistStore()
	cachedCount, err := store.loadFromDisk(cfg.cacheFile)
	if err != nil {
		logger.Warn("could not load cached allowlist; starting empty", "path", cfg.cacheFile, "err", err)
	} else if store.loadedCache {
		logger.Info("loaded cached allowlist from disk", "path", cfg.cacheFile, "hosts", cachedCount)
	}

	a := &app{
		cfg:     cfg,
		store:   store,
		limiter: newIPLimiter(cfg.rateRPS, cfg.rateBurst, cfg.rateIdleTTL, cfg.rateMaxIPs),
		client:  client,
		logger:  logger,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	// On a cold start with no disk cache yet, attempt one quick sync before listening so the first visitor
	// sees the live list immediately. When a disk cache already exists, listen at once so restarts while
	// Orbit is away never block.
	if !store.loadedCache {
		initCtx, cancel := context.WithTimeout(ctx, min(cfg.fetchTimeout, 3*time.Second))
		_ = a.syncOnce(initCtx)
		cancel()
	} else {
		go func() {
			initCtx, cancel := context.WithTimeout(ctx, cfg.fetchTimeout)
			_ = a.syncOnce(initCtx)
			cancel()
		}()
	}

	go func() {
		ticker := time.NewTicker(cfg.pollInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				pollCtx, cancel := context.WithTimeout(ctx, cfg.fetchTimeout)
				_ = a.syncOnce(pollCtx)
				cancel()
			}
		}
	}()

	internalSrv := &http.Server{
		Addr:              cfg.listen,
		Handler:           a.internalHandler(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	metricsSrv := &http.Server{
		Addr:              cfg.metricsListen,
		Handler:           a.metricsHandler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	errCh := make(chan error, 2)
	go func() {
		logger.Info("allowlist internal server listening", "addr", cfg.listen, "version", version)
		if err := internalSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- fmt.Errorf("internal server: %w", err)
		}
	}()
	go func() {
		logger.Info("allowlist metrics server listening", "addr", cfg.metricsListen)
		if err := metricsSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- fmt.Errorf("metrics server: %w", err)
		}
	}()

	select {
	case <-ctx.Done():
		logger.Info("shutting down")
	case err := <-errCh:
		logger.Error("server exited unexpectedly", "err", err)
		stop()
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = internalSrv.Shutdown(shutdownCtx)
	_ = metricsSrv.Shutdown(shutdownCtx)
}
