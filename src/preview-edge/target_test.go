package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testHMACKey(t *testing.T) []byte {
	t.Helper()
	k := make([]byte, 32)
	if _, err := rand.Read(k); err != nil {
		t.Fatal(err)
	}
	return k
}

func testKeypair(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return pub, priv
}

func newTestVerifier(t *testing.T, hmacKey []byte, cidrs string, now time.Time) *TargetVerifier {
	t.Helper()
	prefixes, err := ParseCIDRList(cidrs)
	if err != nil {
		t.Fatal(err)
	}
	return &TargetVerifier{
		HMACKey:           hmacKey,
		PodCIDRs:          prefixes,
		AllowedNamespaces: map[string]struct{}{"orbit-cloud-sandboxes": {}},
		Now:               func() time.Time { return now },
	}
}

func TestTargetVerifierValidAndKeyEncodings(t *testing.T) {
	now := time.Unix(1_800_000_000, 0).UTC()
	hmacKey := testHMACKey(t)
	pub, _ := testKeypair(t)
	v := newTestVerifier(t, hmacKey, "10.42.0.0/16,10.44.0.0/16", now)

	encodings := []struct {
		name string
		key  string
	}{
		{"raw-base64url", base64.RawURLEncoding.EncodeToString(pub)},
		{"std-base64", base64.StdEncoding.EncodeToString(pub)},
		{"raw-std-base64", base64.RawStdEncoding.EncodeToString(pub)},
		{"hex", hex.EncodeToString(pub)},
	}

	for _, tc := range encodings {
		t.Run(tc.name, func(t *testing.T) {
			tok, err := SignTarget(hmacKey, Target{
				Namespace:  "orbit-cloud-sandboxes",
				PodIP:      "10.42.1.53",
				Port:       3000,
				PeerPubKey: tc.key,
				RouteID:    "route-abc123",
				Exp:        now.Add(60 * time.Second).Unix(),
				Auth:       "owner",
			})
			if err != nil {
				t.Fatal(err)
			}
			got, err := v.VerifyHeader([]string{tok})
			if err != nil {
				t.Fatalf("expected valid target, got error: %v", err)
			}
			if got.Namespace != "orbit-cloud-sandboxes" || got.PodIP.String() != "10.42.1.53" || got.Port != 3000 || got.RouteID != "route-abc123" || got.Auth != "owner" {
				t.Fatalf("unexpected verified target: %+v", got)
			}
			if !got.PeerPubKey.Equal(pub) {
				t.Fatal("decoded Ed25519 public key mismatch")
			}
		})
	}
}

func TestTargetVerifierHMACRefusals(t *testing.T) {
	now := time.Unix(1_800_000_000, 0).UTC()
	hmacKey := testHMACKey(t)
	otherKey := testHMACKey(t)
	pub, _ := testKeypair(t)
	v := newTestVerifier(t, hmacKey, "10.42.0.0/16", now)

	validTarget := Target{
		Namespace:  "orbit-cloud-sandboxes",
		PodIP:      "10.42.0.10",
		Port:       8080,
		PeerPubKey: base64.RawURLEncoding.EncodeToString(pub),
		RouteID:    "route-1",
		Exp:        now.Add(30 * time.Second).Unix(),
	}
	validTok, err := SignTarget(hmacKey, validTarget)
	if err != nil {
		t.Fatal(err)
	}
	wrongKeyTok, err := SignTarget(otherKey, validTarget)
	if err != nil {
		t.Fatal(err)
	}

	parts := strings.Split(validTok, ".")
	tamperedPayload := parts[0][:len(parts[0])-1] + flipB64Char(parts[0][len(parts[0])-1]) + "." + parts[1]
	tamperedSig := parts[0] + "." + parts[1][:len(parts[1])-1] + flipB64Char(parts[1][len(parts[1])-1])

	cases := []struct {
		name   string
		values []string
		want   targetRefusal
	}{
		{"missing header", nil, refuseMissing},
		{"empty header", []string{""}, refuseMissing},
		{"duplicate headers", []string{validTok, validTok}, refuseMalformed},
		{"oversized header", []string{strings.Repeat("a", maxTargetHeaderLen+1)}, refuseMalformed},
		{"missing dot", []string{parts[0]}, refuseMalformed},
		{"extra dot", []string{validTok + ".extra"}, refuseMalformed},
		{"wrong HMAC key", []string{wrongKeyTok}, refuseSignature},
		{"tampered payload", []string{tamperedPayload}, refuseSignature},
		{"tampered signature", []string{tamperedSig}, refuseSignature},
		{"short signature", []string{parts[0] + ".AAAA"}, refuseSignature},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := v.VerifyHeader(tc.values)
			if err == nil {
				t.Fatalf("expected refusal %s, got nil", tc.want)
			}
			if got := targetRefusalOf(err); got != tc.want {
				t.Fatalf("got refusal %s (%v), want %s", got, err, tc.want)
			}
		})
	}
}

func TestTargetVerifierExpiry(t *testing.T) {
	now := time.Unix(1_800_000_000, 0).UTC()
	hmacKey := testHMACKey(t)
	pub, _ := testKeypair(t)
	v := newTestVerifier(t, hmacKey, "10.42.0.0/16", now)

	makeTok := func(exp int64) string {
		tok, err := SignTarget(hmacKey, Target{
			Namespace:  "orbit-cloud-sandboxes",
			PodIP:      "10.42.0.20",
			Port:       8080,
			PeerPubKey: base64.RawURLEncoding.EncodeToString(pub),
			RouteID:    "route-exp",
			Exp:        exp,
		})
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}

	for _, exp := range []int64{0, -10, now.Add(-time.Second).Unix(), now.Unix()} {
		_, err := v.Verify(makeTok(exp))
		if err == nil || targetRefusalOf(err) != refuseExpired {
			t.Fatalf("exp=%d: expected EXPIRED refusal, got %v", exp, err)
		}
	}

	if _, err := v.Verify(makeTok(now.Add(time.Second).Unix())); err != nil {
		t.Fatalf("exp=now+1s should succeed, got %v", err)
	}
}

func TestTargetVerifierCIDRAndClaimsRefusals(t *testing.T) {
	now := time.Unix(1_800_000_000, 0).UTC()
	hmacKey := testHMACKey(t)
	pub, _ := testKeypair(t)
	v := newTestVerifier(t, hmacKey, "10.42.0.0/16", now)

	base := Target{
		Namespace:  "orbit-cloud-sandboxes",
		PodIP:      "10.42.1.5",
		Port:       8080,
		PeerPubKey: base64.RawURLEncoding.EncodeToString(pub),
		RouteID:    "route-cidr",
		Exp:        now.Add(time.Minute).Unix(),
	}

	cases := []struct {
		name   string
		mutate func(*Target)
		want   targetRefusal
	}{
		{"loopback IP", func(t *Target) { t.PodIP = "127.0.0.1" }, refuseCIDR},
		{"gateway WireGuard IP", func(t *Target) { t.PodIP = "10.66.0.4" }, refuseCIDR},
		{"LAN Ceph IP", func(t *Target) { t.PodIP = "192.168.1.11" }, refuseCIDR},
		{"metadata IP", func(t *Target) { t.PodIP = "169.254.169.254" }, refuseCIDR},
		{"k3s service CIDR", func(t *Target) { t.PodIP = "10.43.0.1" }, refuseCIDR},
		{"public internet IP", func(t *Target) { t.PodIP = "1.1.1.1" }, refuseCIDR},
		{"IPv4-mapped IPv6 bypass attempt", func(t *Target) { t.PodIP = "::ffff:10.42.1.5" }, refuseCIDR},
		{"IPv6 zone", func(t *Target) { t.PodIP = "fe80::1%eth0" }, refuseCIDR},
		{"hostname instead of IP", func(t *Target) { t.PodIP = "kubernetes.default.svc" }, refuseCIDR},
		{"disallowed namespace", func(t *Target) { t.Namespace = "kube-system" }, refuseNamespace},
		{"invalid namespace syntax", func(t *Target) { t.Namespace = "../orbit-cloud-sandboxes" }, refuseNamespace},
		{"port zero", func(t *Target) { t.Port = 0 }, refuseClaims},
		{"port too high", func(t *Target) { t.Port = 65536 }, refuseClaims},
		{"internal ingress port 7421", func(t *Target) { t.Port = 7421 }, refuseClaims},
		{"internal mount port 7420", func(t *Target) { t.Port = 7420 }, refuseClaims},
		{"empty routeId", func(t *Target) { t.RouteID = "" }, refuseClaims},
		{"whitespace in routeId", func(t *Target) { t.RouteID = "route bad" }, refuseClaims},
		{"invalid auth value", func(t *Target) { t.Auth = "admin" }, refuseClaims},
		{"invalid peerPubKey", func(t *Target) { t.PeerPubKey = "not-a-key" }, refuseClaims},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			target := base
			tc.mutate(&target)
			tok, err := SignTarget(hmacKey, target)
			if err != nil {
				t.Fatal(err)
			}
			_, err = v.Verify(tok)
			if err == nil {
				t.Fatalf("expected refusal %s, got nil", tc.want)
			}
			if got := targetRefusalOf(err); got != tc.want {
				t.Fatalf("got refusal %s (%v), want %s", got, err, tc.want)
			}
		})
	}
}

func TestKeyLoaders(t *testing.T) {
	dir := t.TempDir()

	// HMAC key loader
	hmacPath := filepath.Join(dir, "hmac.key")
	if err := os.WriteFile(hmacPath, []byte("short"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadHMACKey(hmacPath); err == nil {
		t.Fatal("expected short HMAC key to be rejected")
	}
	goodSecret := strings.Repeat("s", 32)
	if err := os.WriteFile(hmacPath, []byte(goodSecret+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	gotHMAC, err := LoadHMACKey(hmacPath)
	if err != nil || string(gotHMAC) != goodSecret {
		t.Fatalf("LoadHMACKey: got %q, %v", gotHMAC, err)
	}
	// A 64-char hex HMAC key (matching apiserver's Buffer.from(preview.hmacKey, 'hex')) decodes to 32 raw bytes.
	rawKey := make([]byte, 32)
	for i := range rawKey {
		rawKey[i] = byte(i + 1)
	}
	hexHMACPath := filepath.Join(dir, "hmac-hex.key")
	if err := os.WriteFile(hexHMACPath, []byte(hex.EncodeToString(rawKey)+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	gotHexHMAC, err := LoadHMACKey(hexHMACPath)
	if err != nil || len(gotHexHMAC) != 32 || string(gotHexHMAC) != string(rawKey) {
		t.Fatalf("LoadHMACKey(hex): got len=%d %x, err=%v (want %x)", len(gotHexHMAC), gotHexHMAC, err, rawKey)
	}

	// Ed25519 key loader formats
	pub, priv := testKeypair(t)
	pkcs8, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pkcs8})

	formats := []struct {
		name string
		data []byte
	}{
		{"pkcs8-pem", pemBytes},
		{"raw-seed", priv.Seed()},
		{"raw-priv", priv},
		{"hex-seed", []byte(hex.EncodeToString(priv.Seed()) + "\n")},
		{"base64-seed", []byte(base64.StdEncoding.EncodeToString(priv.Seed()) + "\n")},
		{"base64url-priv", []byte(base64.RawURLEncoding.EncodeToString(priv))},
	}

	for _, tc := range formats {
		t.Run(tc.name, func(t *testing.T) {
			p := filepath.Join(dir, tc.name+".key")
			if err := os.WriteFile(p, tc.data, 0600); err != nil {
				t.Fatal(err)
			}
			loaded, err := LoadEd25519PrivateKey(p)
			if err != nil {
				t.Fatalf("LoadEd25519PrivateKey(%s): %v", tc.name, err)
			}
			if !loaded.Public().(ed25519.PublicKey).Equal(pub) {
				t.Fatalf("loaded public key mismatch for %s", tc.name)
			}
		})
	}
}

func flipB64Char(b byte) string {
	if b == 'A' {
		return "B"
	}
	return "A"
}

func TestParseFlagsValidation(t *testing.T) {
	// Missing required arguments must fail cleanly.
	if _, err := parseFlags([]string{"--pod-cidr=10.42.0.0/16"}); err == nil {
		t.Fatal("expected error when key files are missing")
	}
	if _, err := parseFlags([]string{"--hmac-key-file=/tmp/h", "--ed25519-key-file=/tmp/e"}); err == nil {
		t.Fatal("expected error when --pod-cidr is missing")
	}

	cfg, err := parseFlags([]string{
		"--listen=:18080",
		"--health-listen=:18081",
		"--pod-cidr=10.42.0.0/16",
		"--allowed-namespaces=orbit-cloud-sandboxes,orbit-cloud-services",
		"--hmac-key-file=/run/orbit/preview-edge/hmac.key",
		"--ed25519-key-file=/run/orbit/preview-edge/ed25519.key",
		"--max-streams-per-route=32",
		"--ws-ping-interval=30s",
	})
	if err != nil {
		t.Fatalf("unexpected parseFlags error: %v", err)
	}
	if cfg.ListenAddr != ":18080" || cfg.MaxStreamsPerRoute != 32 || cfg.WSPingInterval != 30*time.Second {
		t.Fatalf("unexpected parsed config: %+v", cfg)
	}
	ns, err := parseNamespaceSet(cfg.AllowedNamespacesRaw)
	if err != nil || len(ns) != 2 {
		t.Fatalf("unexpected namespace set: %v, %v", ns, err)
	}
}
