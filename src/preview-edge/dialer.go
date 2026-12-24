package main

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	// IngressPort is the TCP port orbit-sandbox-init listens on for preview mTLS tunnels.
	IngressPort = 7421
	// IngressALPN is the mandatory TLS 1.3 ALPN protocol for preview ingress.
	IngressALPN = "orbit-ingress/1"

	maxPreambleReplyBytes = 512
)

// UpstreamTLSError indicates a TLS handshake, ALPN, or Ed25519 key-pinning failure.
type UpstreamTLSError struct {
	Err error
}

func (e *UpstreamTLSError) Error() string {
	return "upstream TLS verification failed: " + e.Err.Error()
}

func (e *UpstreamTLSError) Unwrap() error { return e.Err }

// PodRefusedError indicates the sandbox Pod refused the connection or answered ERR on :7421.
type PodRefusedError struct {
	Reason string
	Err    error
}

func (e *PodRefusedError) Error() string {
	if e.Err != nil {
		return fmt.Sprintf("pod refused preview connection (%s): %v", e.Reason, e.Err)
	}
	return fmt.Sprintf("pod refused preview connection: %s", e.Reason)
}

func (e *PodRefusedError) Unwrap() error { return e.Err }

var (
	errPeerALPN = errors.New("peer did not negotiate ALPN " + IngressALPN)
	errPeerKey  = errors.New("peer did not present the pinned Ed25519 public key")
)

// LoadHMACKey reads the shared HMAC secret from path (never from argv).
// A 64-character hex string (32 bytes, matching apiserver's sandbox.preview.hmacKey) is decoded
// to its 32 raw bytes so both sides sign and verify with identical key material. Raw secrets of
// at least 32 bytes are accepted as-is.
func LoadHMACKey(path string) ([]byte, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read HMAC key file: %w", err)
	}
	trimmed := strings.TrimSpace(string(raw))
	if len(trimmed) == minHMACKeyBytes*2 {
		if decoded, err := hex.DecodeString(trimmed); err == nil && len(decoded) == minHMACKeyBytes {
			return decoded, nil
		}
	}
	key := []byte(trimmed)
	if len(key) < minHMACKeyBytes {
		return nil, fmt.Errorf("HMAC key in %s must be at least %d bytes (got %d)", path, minHMACKeyBytes, len(key))
	}
	return key, nil
}

// LoadEd25519PrivateKey reads an Ed25519 private key from path. It accepts PKCS#8 PEM,
// raw 32-byte seed / 64-byte private key, or hex/base64-encoded 32/64-byte keys.
func LoadEd25519PrivateKey(path string) (ed25519.PrivateKey, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read Ed25519 key file: %w", err)
	}
	if block, _ := pem.Decode(raw); block != nil {
		parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("parse PKCS#8 Ed25519 key: %w", err)
		}
		priv, ok := parsed.(ed25519.PrivateKey)
		if !ok {
			return nil, errors.New("PEM key is not an Ed25519 private key")
		}
		return priv, nil
	}
	if len(raw) == ed25519.SeedSize {
		return ed25519.NewKeyFromSeed(raw), nil
	}
	if len(raw) == ed25519.PrivateKeySize {
		return ed25519.PrivateKey(raw), nil
	}
	trimmed := strings.TrimSpace(string(raw))
	if decoded, err := hex.DecodeString(trimmed); err == nil {
		if len(decoded) == ed25519.SeedSize {
			return ed25519.NewKeyFromSeed(decoded), nil
		}
		if len(decoded) == ed25519.PrivateKeySize {
			return ed25519.PrivateKey(decoded), nil
		}
	}
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.RawURLEncoding} {
		if decoded, err := enc.DecodeString(trimmed); err == nil {
			if len(decoded) == ed25519.SeedSize {
				return ed25519.NewKeyFromSeed(decoded), nil
			}
			if len(decoded) == ed25519.PrivateKeySize {
				return ed25519.PrivateKey(decoded), nil
			}
		}
	}
	return nil, fmt.Errorf("unsupported Ed25519 private key format in %s", path)
}

// SelfSignedEd25519Cert builds the minimal self-signed Ed25519 certificate used for
// key-pinned mTLS on TCP 7421 (matching src/sandbox-init/mount_direct.go).
func SelfSignedEd25519Cert(own ed25519.PrivateKey, commonName string) (tls.Certificate, error) {
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: commonName},
		NotBefore:    time.Unix(0, 0).UTC(),
		NotAfter:     time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, own.Public(), own)
	if err != nil {
		return tls.Certificate{}, err
	}
	return tls.Certificate{
		Certificate: [][]byte{der},
		PrivateKey:  own,
	}, nil
}

// PodDialer opens key-pinned Ed25519 TLS 1.3 tunnels to podIP:7421 and verifies
// the forwarder's post-handshake PORT/OK preamble before returning the stream.
type PodDialer struct {
	ClientCert          tls.Certificate
	UpstreamPort        int
	DialTimeout         time.Duration
	RetryBudget         time.Duration
	RetryInitialBackoff time.Duration
}

// Dial connects to target.PodIP:UpstreamPort over Ed25519 mTLS pinned to target.PeerPubKey
// with ALPN orbit-ingress/1, sends `PORT <port> [auth]\n`, and waits for `OK\n`.
func (d *PodDialer) Dial(ctx context.Context, target *VerifiedTarget) (net.Conn, error) {
	upstreamPort := d.UpstreamPort
	if upstreamPort == 0 {
		upstreamPort = IngressPort
	}
	dialTimeout := d.DialTimeout
	if dialTimeout <= 0 {
		dialTimeout = 5 * time.Second
	}
	retryBudget := d.RetryBudget
	if retryBudget < 0 {
		retryBudget = 0
	}
	backoff := d.RetryInitialBackoff
	if backoff <= 0 {
		backoff = 50 * time.Millisecond
	}

	addr := net.JoinHostPort(target.PodIP.String(), strconv.Itoa(upstreamPort))
	rawConn, err := d.dialTCPWithRetry(ctx, addr, dialTimeout, retryBudget, backoff)
	if err != nil {
		return nil, &PodRefusedError{Reason: "tcp dial failed", Err: err}
	}

	tlsCfg := &tls.Config{
		Certificates:       []tls.Certificate{d.ClientCert},
		MinVersion:         tls.VersionTLS13,
		NextProtos:         []string{IngressALPN},
		InsecureSkipVerify: true, // no CA chain: VerifyConnection pins the peer's exact Ed25519 key
		VerifyConnection: func(cs tls.ConnectionState) error {
			if cs.NegotiatedProtocol != IngressALPN {
				return errPeerALPN
			}
			if len(cs.PeerCertificates) != 1 {
				return errPeerKey
			}
			got, ok := cs.PeerCertificates[0].PublicKey.(ed25519.PublicKey)
			if !ok || subtle.ConstantTimeCompare(got, target.PeerPubKey) != 1 {
				return errPeerKey
			}
			return nil
		},
	}

	handshakeCtx, cancel := context.WithTimeout(ctx, dialTimeout)
	defer cancel()

	tlsConn := tls.Client(rawConn, tlsCfg)
	if err := tlsConn.HandshakeContext(handshakeCtx); err != nil {
		_ = tlsConn.Close()
		return nil, &UpstreamTLSError{Err: err}
	}

	deadline := time.Now().Add(dialTimeout)
	if ctxDeadline, ok := handshakeCtx.Deadline(); ok && ctxDeadline.Before(deadline) {
		deadline = ctxDeadline
	}
	if err := tlsConn.SetDeadline(deadline); err != nil {
		_ = tlsConn.Close()
		return nil, &PodRefusedError{Reason: "set deadline", Err: err}
	}

	var preamble string
	if target.Auth != "" {
		preamble = fmt.Sprintf("PORT %d %s\n", target.Port, target.Auth)
	} else {
		preamble = fmt.Sprintf("PORT %d\n", target.Port)
	}
	if _, err := io.WriteString(tlsConn, preamble); err != nil {
		_ = tlsConn.Close()
		if isTLSAlertError(err) {
			return nil, &UpstreamTLSError{Err: err}
		}
		return nil, &PodRefusedError{Reason: "write preamble", Err: err}
	}

	// Read the post-handshake OK\n line. Because TLS 1.3 delivers client-cert alerts
	// on the first read after Handshake(), classify TLS errors separately from ERR lines.
	br := bufio.NewReaderSize(tlsConn, maxPreambleReplyBytes)
	line, err := readBoundedLine(br, maxPreambleReplyBytes)
	if err != nil {
		_ = tlsConn.Close()
		if isTLSAlertError(err) {
			return nil, &UpstreamTLSError{Err: err}
		}
		return nil, &PodRefusedError{Reason: "read preamble response", Err: err}
	}
	if line != "OK" {
		_ = tlsConn.Close()
		reason := strings.TrimSpace(strings.TrimPrefix(line, "ERR"))
		if reason == "" {
			reason = line
		}
		return nil, &PodRefusedError{Reason: reason}
	}

	if err := tlsConn.SetDeadline(time.Time{}); err != nil {
		_ = tlsConn.Close()
		return nil, &PodRefusedError{Reason: "clear deadline", Err: err}
	}
	if br.Buffered() > 0 {
		return &bufferedConn{Conn: tlsConn, br: br}, nil
	}
	return tlsConn, nil
}

// dialTCPWithRetry retries transient ECONNREFUSED errors within retryBudget so the first
// request immediately after sandbox_expose rides out kube-router's ~110-502 ms policy lag.
func (d *PodDialer) dialTCPWithRetry(ctx context.Context, addr string, dialTimeout, retryBudget, initialBackoff time.Duration) (net.Conn, error) {
	dialer := &net.Dialer{Timeout: dialTimeout}
	retryEnd := time.Now().Add(retryBudget)
	wait := initialBackoff
	for {
		conn, err := dialer.DialContext(ctx, "tcp", addr)
		if err == nil {
			return conn, nil
		}
		if retryBudget <= 0 || !isConnRefused(err) {
			return nil, err
		}
		remaining := time.Until(retryEnd)
		if remaining <= 0 {
			return nil, err
		}
		sleep := wait
		if sleep > remaining {
			sleep = remaining
		}
		timer := time.NewTimer(sleep)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		case <-timer.C:
		}
		if wait < 250*time.Millisecond {
			wait += initialBackoff
		}
	}
}

func isConnRefused(err error) bool {
	return errors.Is(err, syscall.ECONNREFUSED)
}

func isTLSAlertError(err error) bool {
	var alert tls.AlertError
	if errors.As(err, &alert) {
		return true
	}
	var recErr tls.RecordHeaderError
	if errors.As(err, &recErr) {
		return true
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) && opErr.Op == "remote error" && opErr.Err != nil && strings.HasPrefix(opErr.Err.Error(), "tls:") {
		return true
	}
	return false
}

func readBoundedLine(br *bufio.Reader, limit int) (string, error) {
	var buf []byte
	for {
		chunk, isPrefix, err := br.ReadLine()
		if err != nil {
			return "", err
		}
		if len(buf)+len(chunk) > limit {
			return "", errors.New("preamble response exceeded limit")
		}
		buf = append(buf, chunk...)
		if !isPrefix {
			return string(buf), nil
		}
	}
}

type bufferedConn struct {
	net.Conn
	br *bufio.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) {
	return c.br.Read(p)
}
