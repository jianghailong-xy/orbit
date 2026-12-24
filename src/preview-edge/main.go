package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// version is stamped at build time via -ldflags "-X main.version=<sha>".
var version = "dev"

type cliConfig struct {
	ListenAddr           string
	HealthListenAddr     string
	PodCIDRsRaw          string
	AllowedNamespacesRaw string
	HMACKeyFile          string
	Ed25519KeyFile       string
	UpstreamPort         int
	MaxStreamsPerRoute   int
	WSPingInterval       time.Duration
	SSEKeepaliveInterval time.Duration
	DialTimeout          time.Duration
	DialRetryBudget      time.Duration
	RetryAfterSeconds    int
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envIntOrDefault(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return fallback
	}
	return n
}

func envDurationOrDefault(key string, fallback time.Duration) time.Duration {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return fallback
	}
	return d
}

func parseFlags(args []string) (cliConfig, error) {
	fs := flag.NewFlagSet("orbit-preview-edge", flag.ContinueOnError)
	cfg := cliConfig{}
	fs.StringVar(&cfg.ListenAddr, "listen", envOrDefault("ORBIT_PREVIEW_LISTEN", ":8080"), "Relay HTTP listen address")
	fs.StringVar(&cfg.HealthListenAddr, "health-listen", envOrDefault("ORBIT_PREVIEW_HEALTH_LISTEN", ":8081"), "Health probe listen address (empty disables)")
	fs.StringVar(&cfg.PodCIDRsRaw, "pod-cidr", envOrDefault("ORBIT_PREVIEW_POD_CIDR", ""), "Comma-separated allowed Pod CIDRs (required)")
	fs.StringVar(&cfg.AllowedNamespacesRaw, "allowed-namespaces", envOrDefault("ORBIT_PREVIEW_ALLOWED_NAMESPACES", "orbit-cloud-sandboxes"), "Comma-separated allowed target namespaces")
	fs.StringVar(&cfg.HMACKeyFile, "hmac-key-file", envOrDefault("ORBIT_PREVIEW_HMAC_KEY_FILE", ""), "Path to HMAC-SHA256 shared secret file (required)")
	fs.StringVar(&cfg.Ed25519KeyFile, "ed25519-key-file", envOrDefault("ORBIT_PREVIEW_ED25519_KEY_FILE", ""), "Path to edge Ed25519 private key file (required)")
	fs.IntVar(&cfg.UpstreamPort, "upstream-port", envIntOrDefault("ORBIT_PREVIEW_UPSTREAM_PORT", IngressPort), "Sandbox ingress mTLS TCP port")
	fs.IntVar(&cfg.MaxStreamsPerRoute, "max-streams-per-route", envIntOrDefault("ORBIT_PREVIEW_MAX_STREAMS_PER_ROUTE", 64), "Maximum concurrent active streams per routeId")
	fs.DurationVar(&cfg.WSPingInterval, "ws-ping-interval", envDurationOrDefault("ORBIT_PREVIEW_WS_PING_INTERVAL", 30*time.Second), "Idle WebSocket ping interval")
	fs.DurationVar(&cfg.SSEKeepaliveInterval, "sse-keepalive-interval", envDurationOrDefault("ORBIT_PREVIEW_SSE_KEEPALIVE_INTERVAL", 0), "Optional SSE keepalive comment interval (0 disables)")
	fs.DurationVar(&cfg.DialTimeout, "dial-timeout", envDurationOrDefault("ORBIT_PREVIEW_DIAL_TIMEOUT", 5*time.Second), "Per-attempt TCP/TLS/preamble timeout to Pod")
	fs.DurationVar(&cfg.DialRetryBudget, "dial-retry-budget", envDurationOrDefault("ORBIT_PREVIEW_DIAL_RETRY_BUDGET", time.Second), "Total retry window for transient Pod ECONNREFUSED")
	fs.IntVar(&cfg.RetryAfterSeconds, "retry-after-seconds", envIntOrDefault("ORBIT_PREVIEW_RETRY_AFTER_SECONDS", 2), "Retry-After value in seconds on 503 responses")

	if err := fs.Parse(args); err != nil {
		return cfg, err
	}
	if cfg.HMACKeyFile == "" {
		return cfg, errors.New("--hmac-key-file (or ORBIT_PREVIEW_HMAC_KEY_FILE) is required")
	}
	if cfg.Ed25519KeyFile == "" {
		return cfg, errors.New("--ed25519-key-file (or ORBIT_PREVIEW_ED25519_KEY_FILE) is required")
	}
	if strings.TrimSpace(cfg.PodCIDRsRaw) == "" {
		return cfg, errors.New("--pod-cidr (or ORBIT_PREVIEW_POD_CIDR) is required")
	}
	if cfg.UpstreamPort < 1 || cfg.UpstreamPort > 65535 {
		return cfg, fmt.Errorf("invalid --upstream-port: %d", cfg.UpstreamPort)
	}
	if cfg.MaxStreamsPerRoute < 1 {
		return cfg, fmt.Errorf("invalid --max-streams-per-route: %d", cfg.MaxStreamsPerRoute)
	}
	return cfg, nil
}

func parseNamespaceSet(raw string) (map[string]struct{}, error) {
	out := make(map[string]struct{})
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if !isValidDNSLabel(part) {
			return nil, fmt.Errorf("invalid allowed namespace %q", part)
		}
		out[part] = struct{}{}
	}
	return out, nil
}

func main() {
	logger := log.New(os.Stderr, "orbit-preview-edge ", log.LstdFlags|log.LUTC)
	cfg, err := parseFlags(os.Args[1:])
	if err != nil {
		logger.Fatalf("config error: %v", err)
	}

	podCIDRs, err := ParseCIDRList(cfg.PodCIDRsRaw)
	if err != nil {
		logger.Fatalf("pod CIDR error: %v", err)
	}
	allowedNS, err := parseNamespaceSet(cfg.AllowedNamespacesRaw)
	if err != nil {
		logger.Fatalf("allowed namespaces error: %v", err)
	}
	hmacKey, err := LoadHMACKey(cfg.HMACKeyFile)
	if err != nil {
		logger.Fatalf("load HMAC key: %v", err)
	}
	privKey, err := LoadEd25519PrivateKey(cfg.Ed25519KeyFile)
	if err != nil {
		logger.Fatalf("load Ed25519 key: %v", err)
	}
	clientCert, err := SelfSignedEd25519Cert(privKey, "orbit-preview-edge")
	if err != nil {
		logger.Fatalf("build self-signed Ed25519 certificate: %v", err)
	}

	pubKey := privKey.Public().(ed25519.PublicKey)
	pubKeyB64 := base64.RawURLEncoding.EncodeToString(pubKey)
	pubKeyHex := hex.EncodeToString(pubKey)

	relay := NewRelay(RelayConfig{
		Verifier: &TargetVerifier{
			HMACKey:           hmacKey,
			PodCIDRs:          podCIDRs,
			AllowedNamespaces: allowedNS,
		},
		Dialer: &PodDialer{
			ClientCert:   clientCert,
			UpstreamPort: cfg.UpstreamPort,
			DialTimeout:  cfg.DialTimeout,
			RetryBudget:  cfg.DialRetryBudget,
		},
		MaxStreamsPerRoute:   cfg.MaxStreamsPerRoute,
		WSPingInterval:       cfg.WSPingInterval,
		SSEKeepaliveInterval: cfg.SSEKeepaliveInterval,
		RetryAfterSeconds:    cfg.RetryAfterSeconds,
		Logger:               logger,
	})

	relayLn, err := net.Listen("tcp", cfg.ListenAddr)
	if err != nil {
		logger.Fatalf("listen %s: %v", cfg.ListenAddr, err)
	}

	relayServer := &http.Server{
		Handler:           relay,
		ReadHeaderTimeout: 10 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}

	var healthServer *http.Server
	var healthLn net.Listener
	if cfg.HealthListenAddr != "" {
		healthLn, err = net.Listen("tcp", cfg.HealthListenAddr)
		if err != nil {
			_ = relayLn.Close()
			logger.Fatalf("listen health %s: %v", cfg.HealthListenAddr, err)
		}
		healthServer = &http.Server{
			Handler:           healthHandler(),
			ReadHeaderTimeout: 5 * time.Second,
			ReadTimeout:       5 * time.Second,
			WriteTimeout:      5 * time.Second,
			MaxHeaderBytes:    8 << 10,
		}
	}

	logger.Printf("starting version=%s listen=%s health=%s podCIDRs=%s maxStreamsPerRoute=%d wsPing=%s edgePubKey=%s edgePubKeyHex=%s",
		version, relayLn.Addr(), cfg.HealthListenAddr, cfg.PodCIDRsRaw, cfg.MaxStreamsPerRoute, cfg.WSPingInterval, pubKeyB64, pubKeyHex)

	errCh := make(chan error, 2)
	go func() {
		if err := relayServer.Serve(relayLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- fmt.Errorf("relay server: %w", err)
		}
	}()
	if healthServer != nil {
		go func() {
			if err := healthServer.Serve(healthLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
				errCh <- fmt.Errorf("health server: %w", err)
			}
		}()
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		logger.Printf("received signal %s, shutting down", sig)
	case err := <-errCh:
		logger.Fatalf("fatal server error: %v", err)
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = relayServer.Shutdown(shutdownCtx)
	if healthServer != nil {
		_ = healthServer.Shutdown(shutdownCtx)
	}
}
