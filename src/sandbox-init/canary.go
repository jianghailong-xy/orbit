package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net"
	"os"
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
	targets   []string
	resolvers []string // ip:port
	name      string
	port      string
	budget    time.Duration // for the probe targets' proof
	interval  time.Duration
	timeout   time.Duration
	query     time.Duration
}

type canaryReport struct {
	ProvenAfterMs int64             `json:"provenAfterMs"`
	Resolved      map[string]string `json:"resolved"`
	PublicReached string            `json:"publicReached"`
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
	return report, failures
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
