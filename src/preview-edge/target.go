package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"strings"
	"time"
)

// TargetHeader carries the gateway's short-lived HMAC-signed routing instruction
// from apiserver's /api/preview/authorize response to orbit-preview-edge.
//
// Format: <base64url-no-pad(json)>.<base64url-no-pad(HMAC-SHA256(key, payloadB64))>
const TargetHeader = "X-Orbit-Preview-Target"

const (
	maxTargetHeaderLen = 4096
	maxRouteIDLen      = 128
	minHMACKeyBytes    = 32
)

// Target is the JSON payload signed inside X-Orbit-Preview-Target.
type Target struct {
	Namespace  string `json:"namespace"`
	PodIP      string `json:"podIP"`
	Port       int    `json:"port"`
	PeerPubKey string `json:"peerPubKey"`
	RouteID    string `json:"routeId"`
	Exp        int64  `json:"exp"`
	Auth       string `json:"auth,omitempty"`
}

// VerifiedTarget is a validated, parsed Target ready for dialing.
type VerifiedTarget struct {
	Namespace  string
	PodIP      netip.Addr
	Port       int
	PeerPubKey ed25519.PublicKey
	RouteID    string
	ExpiresAt  time.Time
	Auth       string
}

type targetRefusal string

const (
	refuseMissing   targetRefusal = "MISSING"
	refuseMalformed targetRefusal = "MALFORMED"
	refuseSignature targetRefusal = "SIGNATURE"
	refuseExpired   targetRefusal = "EXPIRED"
	refuseCIDR      targetRefusal = "CIDR"
	refuseNamespace targetRefusal = "NAMESPACE"
	refuseClaims    targetRefusal = "CLAIMS"
)

type targetError struct {
	reason targetRefusal
	detail string
}

func (e *targetError) Error() string {
	if e.detail == "" {
		return "preview target refused: " + string(e.reason)
	}
	return "preview target refused: " + string(e.reason) + ": " + e.detail
}

func refuseTarget(reason targetRefusal, detail string) error {
	return &targetError{reason: reason, detail: detail}
}

func targetRefusalOf(err error) targetRefusal {
	var te *targetError
	if errors.As(err, &te) {
		return te.reason
	}
	return refuseMalformed
}

// SignTarget encodes and signs a Target for X-Orbit-Preview-Target.
func SignTarget(hmacKey []byte, t Target) (string, error) {
	if len(hmacKey) < minHMACKeyBytes {
		return "", fmt.Errorf("HMAC key must be at least %d bytes", minHMACKeyBytes)
	}
	raw, err := json.Marshal(t)
	if err != nil {
		return "", err
	}
	payload := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, hmacKey)
	mac.Write([]byte(payload))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return payload + "." + sig, nil
}

// TargetVerifier validates X-Orbit-Preview-Target headers against the shared HMAC key,
// wall clock, allowed namespaces, and configured Pod CIDRs.
type TargetVerifier struct {
	HMACKey           []byte
	PodCIDRs          []netip.Prefix
	AllowedNamespaces map[string]struct{}
	Now               func() time.Time
}

// VerifyHeader checks the raw header values from an incoming HTTP request.
func (v *TargetVerifier) VerifyHeader(values []string) (*VerifiedTarget, error) {
	if len(values) == 0 {
		return nil, refuseTarget(refuseMissing, "header absent")
	}
	if len(values) > 1 {
		return nil, refuseTarget(refuseMalformed, "multiple target headers")
	}
	return v.Verify(strings.TrimSpace(values[0]))
}

// Verify checks a single X-Orbit-Preview-Target header value.
func (v *TargetVerifier) Verify(header string) (*VerifiedTarget, error) {
	if header == "" {
		return nil, refuseTarget(refuseMissing, "empty header")
	}
	if len(header) > maxTargetHeaderLen {
		return nil, refuseTarget(refuseMalformed, "header exceeds size limit")
	}
	payloadB64, sigB64, ok := strings.Cut(header, ".")
	if !ok || payloadB64 == "" || sigB64 == "" || strings.ContainsRune(sigB64, '.') {
		return nil, refuseTarget(refuseMalformed, "expected payload.signature")
	}
	sig, err := base64.RawURLEncoding.Strict().DecodeString(sigB64)
	if err != nil || len(sig) != sha256.Size {
		return nil, refuseTarget(refuseSignature, "invalid signature encoding")
	}
	mac := hmac.New(sha256.New, v.HMACKey)
	mac.Write([]byte(payloadB64))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return nil, refuseTarget(refuseSignature, "HMAC mismatch")
	}

	raw, err := base64.RawURLEncoding.Strict().DecodeString(payloadB64)
	if err != nil {
		return nil, refuseTarget(refuseMalformed, "invalid payload encoding")
	}
	var t Target
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&t); err != nil {
		return nil, refuseTarget(refuseMalformed, "invalid payload JSON")
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return nil, refuseTarget(refuseMalformed, "trailing payload data")
	}

	now := time.Now
	if v.Now != nil {
		now = v.Now
	}
	if t.Exp <= 0 {
		return nil, refuseTarget(refuseExpired, "missing exp")
	}
	expiresAt := time.Unix(t.Exp, 0).UTC()
	if !now().Before(expiresAt) {
		return nil, refuseTarget(refuseExpired, "target expired")
	}

	if !isValidDNSLabel(t.Namespace) {
		return nil, refuseTarget(refuseNamespace, "invalid namespace")
	}
	if len(v.AllowedNamespaces) > 0 {
		if _, allowed := v.AllowedNamespaces[t.Namespace]; !allowed {
			return nil, refuseTarget(refuseNamespace, "namespace not allowed")
		}
	}

	if !isValidRouteID(t.RouteID) {
		return nil, refuseTarget(refuseClaims, "invalid routeId")
	}
	if t.Port < 1 || t.Port > 65535 || t.Port == IngressPort || t.Port == 7420 {
		return nil, refuseTarget(refuseClaims, "invalid port")
	}
	if t.Auth != "" && t.Auth != "owner" && t.Auth != "public" {
		return nil, refuseTarget(refuseClaims, "invalid auth class")
	}

	peerKey, err := parseEd25519PublicKey(t.PeerPubKey)
	if err != nil {
		return nil, refuseTarget(refuseClaims, "invalid peerPubKey")
	}

	addr, err := netip.ParseAddr(t.PodIP)
	if err != nil || addr.Zone() != "" || addr.Is4In6() {
		return nil, refuseTarget(refuseCIDR, "invalid podIP")
	}
	if !v.inPodCIDR(addr) {
		return nil, refuseTarget(refuseCIDR, "podIP outside configured Pod CIDR")
	}

	return &VerifiedTarget{
		Namespace:  t.Namespace,
		PodIP:      addr,
		Port:       t.Port,
		PeerPubKey: peerKey,
		RouteID:    t.RouteID,
		ExpiresAt:  expiresAt,
		Auth:       t.Auth,
	}, nil
}

func (v *TargetVerifier) inPodCIDR(addr netip.Addr) bool {
	for _, prefix := range v.PodCIDRs {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

// ParseCIDRList parses a comma-separated list of IPv4/IPv6 CIDR prefixes.
func ParseCIDRList(raw string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		p, err := netip.ParsePrefix(part)
		if err != nil {
			return nil, fmt.Errorf("invalid CIDR %q: %w", part, err)
		}
		if p.Addr().Is4In6() {
			return nil, fmt.Errorf("invalid CIDR %q: IPv4-mapped IPv6 prefix not allowed", part)
		}
		out = append(out, p.Masked())
	}
	if len(out) == 0 {
		return nil, errors.New("at least one Pod CIDR must be configured")
	}
	return out, nil
}

// parseEd25519PublicKey accepts a 32-byte Ed25519 public key encoded as raw base64url (43 chars),
// standard base64 (44 chars), raw standard base64 (43 chars), or lowercase/uppercase hex (64 chars).
func parseEd25519PublicKey(raw string) (ed25519.PublicKey, error) {
	raw = strings.TrimSpace(raw)
	var b []byte
	var err error
	switch len(raw) {
	case hex.EncodedLen(ed25519.PublicKeySize):
		b, err = hex.DecodeString(raw)
	case base64.StdEncoding.EncodedLen(ed25519.PublicKeySize):
		b, err = base64.StdEncoding.DecodeString(raw)
	case base64.RawURLEncoding.EncodedLen(ed25519.PublicKeySize):
		b, err = base64.RawURLEncoding.DecodeString(raw)
		if err != nil {
			b, err = base64.RawStdEncoding.DecodeString(raw)
		}
	default:
		return nil, errors.New("unsupported Ed25519 public key encoding length")
	}
	if err != nil || len(b) != ed25519.PublicKeySize {
		return nil, errors.New("invalid Ed25519 public key")
	}
	return ed25519.PublicKey(b), nil
}

func isValidDNSLabel(s string) bool {
	if len(s) == 0 || len(s) > 63 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
		if isAlphaNum {
			continue
		}
		if c == '-' && i > 0 && i < len(s)-1 {
			continue
		}
		return false
	}
	return true
}

func isValidRouteID(s string) bool {
	if len(s) == 0 || len(s) > maxRouteIDLen {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c <= 0x20 || c >= 0x7f {
			return false
		}
	}
	return true
}
