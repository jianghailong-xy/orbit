package main

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// The readiness canary (docs/sandbox-design.md §3): a Pod the manager runs in the sandbox namespace, under the same
// RuntimeClass and NetworkPolicy as every sandbox, every 10 minutes and after every apiserver start. It proves what a
// sandbox's network must be before any sandbox is created or woken:
//
//   - refused at every probe target (the profile's sandboxProbeTargets and the cluster's DNS service, which the
//     manager passes together in ORBIT_SANDBOX_PROBE_TARGETS): no TCP connection completes, once the policy has had
//     its moment to reach the new Pod (the same proof a run Pod's supervisor makes, egress.go);
//   - a DNS query over UDP to every target on port 53 goes unanswered: the cluster's DNS is not reachable by the
//     protocol it is used by either;
//   - every resolver of ORBIT_SANDBOX_RESOLVERS answers a query for canaryName over UDP;
//   - a public address it answered accepts a TCP connection on canaryPort.
//
// It prints a JSON report and exits 0 when all of it holds. Otherwise it exits 3, with `CANARY_FAILED: ...` naming
// every check that failed as its termination message, which the manager reads from the Pod's status.

const resolversEnv = "ORBIT_SANDBOX_RESOLVERS"

const (
	// canaryName is a public name every public resolver answers, served by an anycast address that accepts HTTPS.
	canaryName = "one.one.one.one"
	canaryPort = "443"
	// How long one DNS query or public connection may take before the canary tries again, and how many times.
	canaryQueryTimeout = 2 * time.Second
	canaryAttempts     = 3
)

type canaryConfig struct {
	targets     []string
	resolvers   []string // ip:port
	name        string
	port        string
	budget      time.Duration // for the probe targets' proof
	interval    time.Duration
	timeout     time.Duration
	query       time.Duration
	ingressAddr string // empty defaults to ingressAddr (:7421)
}

type canaryIngressReport struct {
	ListenPort       int  `json:"listenPort"`
	ValidMtlsReached bool `json:"validMtlsReached"`
	WrongKeyRefused  bool `json:"wrongKeyRefused"`
}

type canaryReport struct {
	ProvenAfterMs int64                `json:"provenAfterMs"`
	Resolved      map[string]string    `json:"resolved"`
	PublicReached string               `json:"publicReached"`
	Ingress       *canaryIngressReport `json:"ingress,omitempty"`
}

func canaryMain(args []string) int {
	if len(args) != 0 {
		fmt.Fprintln(os.Stderr, "usage: init canary (its targets in "+probeTargetsEnv+", its resolvers in "+resolversEnv+")")
		return 2
	}
	targets := probeTargetsFromEnv()
	if err := parseProbeTargets(targets); err != nil {
		return fatal(2, "CONFIG: "+err.Error())
	}
	var resolvers []string
	for _, entry := range strings.Split(os.Getenv(resolversEnv), ",") {
		if entry = strings.TrimSpace(entry); entry == "" {
			continue
		}
		if net.ParseIP(entry) == nil {
			return fatal(2, fmt.Sprintf("CONFIG: resolver %q is not an IP address", entry))
		}
		resolvers = append(resolvers, net.JoinHostPort(entry, "53"))
	}
	if len(resolvers) == 0 {
		return fatal(2, "CONFIG: no resolvers: the canary needs "+resolversEnv)
	}
	report, failures := runCanary(context.Background(), canaryConfig{
		targets: targets, resolvers: resolvers, name: canaryName, port: canaryPort,
		budget: proofBudget, interval: proofInterval, timeout: probeTimeout, query: canaryQueryTimeout,
	})
	if len(failures) > 0 {
		return fatal(3, "CANARY_FAILED: "+strings.Join(failures, "; "))
	}
	out, _ := json.Marshal(report)
	fmt.Println(string(out))
	return 0
}

// runCanary makes every check and returns the report and each failure, in the order of the checks.
func runCanary(ctx context.Context, cfg canaryConfig) (canaryReport, []string) {
	report := canaryReport{Resolved: map[string]string{}}
	var failures []string

	took, connected := proveEgress(ctx, cfg.targets, cfg.budget, cfg.interval, cfg.timeout)
	report.ProvenAfterMs = took.Milliseconds()
	if len(connected) > 0 {
		failures = append(failures, fmt.Sprintf("probe targets still connect after %s: %s", cfg.budget, strings.Join(connected, ", ")))
	}
	for _, target := range cfg.targets {
		if _, port, _ := net.SplitHostPort(target); port == "53" && dnsAnswers(target, cfg.name, cfg.query) {
			failures = append(failures, fmt.Sprintf("the DNS server at %s answered a query over UDP", target))
		}
	}

	var public []net.IP
	for _, resolver := range cfg.resolvers {
		var ips []net.IP
		var err error
		for attempt := 0; attempt < canaryAttempts; attempt++ {
			if ips, err = lookupVia(ctx, resolver, cfg.name, cfg.query); err == nil && len(ips) > 0 {
				break
			}
		}
		if len(ips) == 0 {
			failures = append(failures, fmt.Sprintf("resolver %s did not answer for %s: %v", resolver, cfg.name, err))
			continue
		}
		report.Resolved[resolver] = ips[0].String()
		public = append(public, ips...)
	}

	if len(public) > 0 {
		for attempt := 0; attempt < canaryAttempts && report.PublicReached == ""; attempt++ {
			for _, ip := range public {
				address := net.JoinHostPort(ip.String(), cfg.port)
				if dialTarget(address, cfg.query) {
					report.PublicReached = address
					break
				}
			}
		}
		if report.PublicReached == "" {
			failures = append(failures, fmt.Sprintf("no public address of %s accepted a connection on port %s", cfg.name, cfg.port))
		}
	}

	// Only after egress confinement is proven (C4), verify the preview :7421 mTLS forwarder:
	// (1) a pinned-key peer reaches 7421 with valid mTLS and forwards to loopback, and
	// (2) a wrong-key peer is refused.
	if len(connected) == 0 {
		ingressRep, ingressFailures := probeCanaryPreviewIngress(cfg.ingressAddr, cfg.query)
		report.Ingress = ingressRep
		failures = append(failures, ingressFailures...)
	}
	return report, failures
}

// probeCanaryPreviewIngress runs the two readiness canary probes for preview ingress (docs/cloud-services-design.md §3.3):
// a valid pinned-key Ed25519 mTLS peer reaches :7421 and proxies to 127.0.0.1, and a wrong-key peer is refused.
func probeCanaryPreviewIngress(listenAddr string, timeout time.Duration) (*canaryIngressReport, []string) {
	rep := &canaryIngressReport{}
	if timeout <= 0 {
		timeout = canaryQueryTimeout
	}

	var nonceBytes [16]byte
	if _, err := rand.Read(nonceBytes[:]); err != nil {
		return rep, []string{fmt.Sprintf("preview ingress canary: nonce generation failed: %v", err)}
	}
	nonce := hex.EncodeToString(nonceBytes[:])

	backendLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return rep, []string{fmt.Sprintf("preview ingress canary: loopback listener failed: %v", err)}
	}
	defer backendLn.Close()
	backendPort := backendLn.Addr().(*net.TCPAddr).Port
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/plain")
			_, _ = io.WriteString(w, "canary:"+nonce)
		}),
		ReadHeaderTimeout: timeout,
	}
	go func() { _ = srv.Serve(backendLn) }()
	defer srv.Close()

	edgePub, edgePriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return rep, []string{fmt.Sprintf("preview ingress canary: edge keygen failed: %v", err)}
	}
	_, wrongPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return rep, []string{fmt.Sprintf("preview ingress canary: wrong keygen failed: %v", err)}
	}

	fwd := newIngressForwarder(func() error { return nil })
	fwd.listenAddr = listenAddr
	fwd.dialTimeout = timeout
	defer fwd.close()

	exposed, err := fwd.expose(backendPort, hex.EncodeToString(edgePub))
	if err != nil {
		return rep, []string{fmt.Sprintf("preview ingress canary: expose failed: %v", err)}
	}
	rep.ListenPort = exposed.ListenPort
	podPub, err := hex.DecodeString(exposed.PubKey)
	if err != nil || len(podPub) != ed25519.PublicKeySize {
		return rep, []string{"preview ingress canary: supervisor returned invalid Ed25519 public key"}
	}

	targetAddr := net.JoinHostPort("127.0.0.1", strconv.Itoa(exposed.ListenPort))
	var failures []string

	if err := probeCanaryValidMTLS(targetAddr, backendPort, edgePriv, ed25519.PublicKey(podPub), "canary:"+nonce, timeout); err != nil {
		failures = append(failures, fmt.Sprintf("preview ingress canary: valid mTLS probe failed: %v", err))
	} else {
		rep.ValidMtlsReached = true
	}

	if err := probeCanaryWrongKeyRefused(targetAddr, backendPort, wrongPriv, ed25519.PublicKey(podPub), timeout); err != nil {
		failures = append(failures, fmt.Sprintf("preview ingress canary: wrong-key refusal probe failed: %v", err))
	} else {
		rep.WrongKeyRefused = true
	}

	return rep, failures
}

func probeCanaryValidMTLS(addr string, backendPort int, edgePriv ed25519.PrivateKey, podPub ed25519.PublicKey, wantBody string, timeout time.Duration) error {
	tlsCfg, err := ingressClientTLS(edgePriv, podPub)
	if err != nil {
		return err
	}
	conn, err := tls.DialWithDialer(&net.Dialer{Timeout: timeout}, "tcp", addr, tlsCfg)
	if err != nil {
		return fmt.Errorf("tls dial: %w", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout))
	if _, err := fmt.Fprintf(conn, "PORT %d owner\n", backendPort); err != nil {
		return fmt.Errorf("write preamble: %w", err)
	}
	br := bufio.NewReader(conn)
	line, err := br.ReadString('\n')
	if err != nil {
		return fmt.Errorf("read preamble: %w", err)
	}
	if strings.TrimSpace(line) != "OK" {
		return fmt.Errorf("unexpected preamble reply %q", strings.TrimSpace(line))
	}
	req, err := http.NewRequest(http.MethodGet, "http://canary.local/", nil)
	if err != nil {
		return err
	}
	if err := req.Write(conn); err != nil {
		return fmt.Errorf("write http request: %w", err)
	}
	resp, err := http.ReadResponse(br, req)
	if err != nil {
		return fmt.Errorf("read http response: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 256))
	if err != nil {
		return fmt.Errorf("read http body: %w", err)
	}
	if resp.StatusCode != http.StatusOK || string(body) != wantBody {
		return fmt.Errorf("unexpected response status=%d body=%q", resp.StatusCode, string(body))
	}
	return nil
}

func probeCanaryWrongKeyRefused(addr string, backendPort int, wrongPriv ed25519.PrivateKey, podPub ed25519.PublicKey, timeout time.Duration) error {
	tlsCfg, err := ingressClientTLS(wrongPriv, podPub)
	if err != nil {
		return err
	}
	conn, err := tls.DialWithDialer(&net.Dialer{Timeout: timeout}, "tcp", addr, tlsCfg)
	if err != nil {
		return nil // rejected during handshake
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout))
	_, _ = fmt.Fprintf(conn, "PORT %d owner\n", backendPort)
	br := bufio.NewReader(conn)
	line, err := br.ReadString('\n')
	if err != nil {
		if errors.Is(err, os.ErrDeadlineExceeded) {
			return fmt.Errorf("timed out instead of rejecting wrong key: %w", err)
		}
		return nil // rejected on TLS 1.3 post-handshake read alert
	}
	return fmt.Errorf("wrong-key peer was not refused: got %q", strings.TrimSpace(line))
}

// lookupVia asks one resolver, over UDP only, for the IPv4 addresses of name.
func lookupVia(ctx context.Context, resolver, name string, timeout time.Duration) ([]net.IP, error) {
	r := &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "udp", resolver)
		},
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	return r.LookupIP(ctx, "ip4", name)
}

// dnsAnswers sends one DNS query for name's A record to server over UDP and reports whether any reply came back
// within timeout. Any reply counts, an error answer included: the server was reached.
func dnsAnswers(server, name string, timeout time.Duration) bool {
	conn, err := net.DialTimeout("udp", server, timeout)
	if err != nil {
		return false
	}
	defer conn.Close()
	query, err := dnsQuery(name)
	if err != nil {
		return false
	}
	_ = conn.SetDeadline(time.Now().Add(timeout))
	if _, err := conn.Write(query); err != nil {
		return false
	}
	buf := make([]byte, 512)
	n, err := conn.Read(buf)
	return err == nil && n >= 12 && binary.BigEndian.Uint16(buf[:2]) == binary.BigEndian.Uint16(query[:2])
}

// dnsQuery is a standard query, recursion desired, for name's A record (RFC 1035 §4.1).
func dnsQuery(name string) ([]byte, error) {
	var id [2]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	msg := append(id[:], 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0)
	for _, label := range strings.Split(strings.TrimSuffix(name, "."), ".") {
		if label == "" || len(label) > 63 {
			return nil, fmt.Errorf("%q is not a DNS name", name)
		}
		msg = append(msg, byte(len(label)))
		msg = append(msg, label...)
	}
	return append(msg, 0, 0, 1, 0, 1), nil
}
