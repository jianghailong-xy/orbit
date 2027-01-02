package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestNormalizeHost(t *testing.T) {
	valid := []struct {
		in   string
		want string
	}{
		{"example.com", "example.com"},
		{"  Example.COM  ", "example.com"},
		{"myorbitd.app", "myorbitd.app"},
		{"xn--bcher-kva.example", "xn--bcher-kva.example"},
		{"sub.example.co.uk", "sub.example.co.uk"},
	}
	for _, tc := range valid {
		got, ok := normalizeHost(tc.in)
		if !ok || got != tc.want {
			t.Errorf("normalizeHost(%q) = (%q, %v), want (%q, true)", tc.in, got, ok, tc.want)
		}
	}

	invalid := []string{
		"",
		"localhost",
		"1.2.3.4",
		"2001:db8::1",
		"example.com:443",
		"example.com.",
		".example.com",
		"bad host.com",
		"orbitd.app",
		"p-3000-abc.orbitd.app",
		"ORBITD.CN",
		"foo.orbitd.cn",
		"orbitd.io",
		"c1.link.orbitd.io",
		"orbitd.work",
		"app.orbitd.work",
	}
	for _, in := range invalid {
		if got, ok := normalizeHost(in); ok {
			t.Errorf("normalizeHost(%q) = (%q, true), want rejected", in, got)
		}
	}
}

func TestSyncDiskPersistenceAndOutageResilience(t *testing.T) {
	var hits atomic.Int64
	var failOrbit atomic.Bool
	const secret = "test-entry-secret-0123456789abcdef"

	orbit := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if failOrbit.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+secret {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"hosts":["Example.com","second.org","evil.orbitd.app"]}`)
	}))
	defer orbit.Close()

	cachePath := filepath.Join(t.TempDir(), "hosts.json")
	store := newAllowlistStore()
	a := &app{
		cfg: config{
			allowedURL: orbit.URL,
			secret:     secret,
			cacheFile:  cachePath,
		},
		store:   store,
		limiter: newIPLimiter(50, 200, time.Minute, 100),
		client:  orbit.Client(),
		logger:  slog.New(slog.NewTextHandler(io.Discard, nil)),
	}

	if err := a.syncOnce(context.Background()); err != nil {
		t.Fatalf("initial syncOnce: %v", err)
	}
	if !store.isAllowed("example.com") || !store.isAllowed("second.org") {
		t.Fatalf("expected example.com and second.org allowed")
	}
	if store.isAllowed("evil.orbitd.app") {
		t.Fatalf("Orbit domain must never be allowed")
	}

	// Simulate Orbit outage: failed sync must preserve previous list.
	failOrbit.Store(true)
	if err := a.syncOnce(context.Background()); err == nil {
		t.Fatalf("expected error during outage")
	}
	if !store.isAllowed("example.com") {
		t.Fatalf("existing list must survive failed sync")
	}

	// Simulate full process restart while Orbit is unreachable: reload from disk.
	restarted := newAllowlistStore()
	count, err := restarted.loadFromDisk(cachePath)
	if err != nil {
		t.Fatalf("loadFromDisk: %v", err)
	}
	if count != 2 || !restarted.isAllowed("example.com") || !restarted.isAllowed("second.org") {
		t.Fatalf("restarted store missing cached hosts (count=%d)", count)
	}

	// 150 invented names queried via /ask must cause zero Orbit requests.
	hitsBefore := hits.Load()
	handler := a.internalHandler()
	for i := 0; i < 150; i++ {
		req := httptest.NewRequest(http.MethodGet, "/ask?domain=invented-"+string(rune('a'+i%26))+".example.net", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for invented host, got %d", rec.Code)
		}
	}
	if hits.Load() != hitsBefore {
		t.Fatalf("expected 0 Orbit requests during /ask flood, got %d", hits.Load()-hitsBefore)
	}

	// Allowed host answers 200.
	req := httptest.NewRequest(http.MethodGet, "/ask?domain=example.com", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for allowed host, got %d", rec.Code)
	}
}

func TestIPLimiter(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	lim := newIPLimiter(2, 3, time.Minute, 2)
	lim.nowFunc = func() time.Time { return now }

	// Burst of 3 succeeds, 4th rejected.
	for i := 0; i < 3; i++ {
		if !lim.allow("198.51.100.10") {
			t.Fatalf("request %d should pass", i)
		}
	}
	// IPv4-mapped IPv6 shares the same bucket.
	if lim.allow("::ffff:198.51.100.10") {
		t.Fatalf("4th request from same IPv4-mapped address should be rate limited")
	}
	// Distinct IP still allowed.
	if !lim.allow("203.0.113.5") {
		t.Fatalf("other IP should be allowed")
	}
	// Max entries cap evicts oldest without panicking or growing past cap.
	if !lim.allow("203.0.113.6") {
		t.Fatalf("third IP should be allowed")
	}
	if got := lim.tracked(); got > 2 {
		t.Fatalf("tracked IPs %d exceeds maxEntries 2", got)
	}
	// Refill after 1 second grants tokens again.
	now = now.Add(time.Second)
	if !lim.allow("203.0.113.6") {
		t.Fatalf("should pass after refill")
	}
}

func writeTestCert(t *testing.T, dir, domain string, notAfter time.Time) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: domain},
		DNSNames:     []string{domain},
		NotBefore:    notAfter.Add(-90 * 24 * time.Hour),
		NotAfter:     notAfter,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	certDir := filepath.Join(dir, "acme-v02.api.letsencrypt.org-directory", domain)
	if err := os.MkdirAll(certDir, 0o755); err != nil {
		t.Fatal(err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	if err := os.WriteFile(filepath.Join(certDir, domain+".crt"), pemBytes, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestMetricsCertExpiryAndAllowedLabel(t *testing.T) {
	certsDir := t.TempDir()
	expAllowed := time.Unix(1_800_000_000, 0).UTC()
	expRemoved := time.Unix(1_750_000_000, 0).UTC()
	writeTestCert(t, certsDir, "live.example.com", expAllowed)
	writeTestCert(t, certsDir, "removed.example.com", expRemoved)

	store := newAllowlistStore()
	if err := store.replace([]string{"live.example.com"}, time.Unix(1_790_000_000, 0), ""); err != nil {
		t.Fatal(err)
	}

	a := &app{
		cfg:     config{certsDir: certsDir},
		store:   store,
		limiter: newIPLimiter(50, 200, time.Minute, 100),
		logger:  slog.New(slog.NewTextHandler(io.Discard, nil)),
	}

	rec := httptest.NewRecorder()
	a.metricsHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("metrics status %d", rec.Code)
	}
	body := rec.Body.String()
	for _, want := range []string{
		`orbit_app_domains_entry_allowlist_hosts 1`,
		`orbit_app_domains_entry_allowlist_sync_up 1`,
		`orbit_app_domains_entry_certs_total 2`,
		`orbit_app_domains_entry_cert_not_after_seconds{domain="live.example.com",allowed="1"} 1800000000`,
		`orbit_app_domains_entry_cert_not_after_seconds{domain="removed.example.com",allowed="0"} 1750000000`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("metrics output missing %q\nfull output:\n%s", want, body)
		}
	}
}
