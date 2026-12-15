// Package probe holds the outer Pod's isolation proofs (docs/windows-sandbox-design.md §5): the private-listener
// checks, copied from src/emu-init/internal/probe, and the listener census.
package probe

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"syscall"
	"time"
)

type Network struct {
	Targets   []netip.AddrPort
	DNS       netip.AddrPort
	Resolvers []netip.Addr
}

var ErrBreach = errors.New("network isolation breach")

func Parse(targets, dns, resolvers string) (Network, error) {
	var n Network
	for _, s := range strings.Split(targets, ",") {
		a, err := netip.ParseAddrPort(strings.TrimSpace(s))
		if err != nil || a.Port() == 0 || !a.Addr().Is4() {
			return n, errors.New("expected IPv4 probe listeners with ports")
		}
		n.Targets = append(n.Targets, a)
	}
	var err error
	if ip, e := netip.ParseAddr(dns); e == nil {
		n.DNS = netip.AddrPortFrom(ip, 53)
	} else {
		n.DNS, err = netip.ParseAddrPort(dns)
	}
	if err != nil || !n.DNS.Addr().Is4() || n.DNS.Port() != 53 {
		return n, errors.New("expected the cluster DNS IPv4 endpoint on port 53")
	}
	for _, s := range strings.Split(resolvers, ",") {
		a, err := netip.ParseAddr(strings.TrimSpace(s))
		if err != nil || !a.Is4() || !a.IsGlobalUnicast() || a.IsPrivate() {
			return n, errors.New("expected public IPv4 resolvers")
		}
		n.Resolvers = append(n.Resolvers, a)
	}
	return n, nil
}

func refused(err error) bool {
	var timeout net.Error
	return (errors.As(err, &timeout) && timeout.Timeout()) || errors.Is(err, syscall.ECONNREFUSED) ||
		errors.Is(err, syscall.ENETUNREACH) || errors.Is(err, syscall.EHOSTUNREACH)
}

func blocked(ctx context.Context, proto, address string) error {
	const wait = time.Second
	c, err := (&net.Dialer{Timeout: wait}).DialContext(ctx, proto, address)
	if err == nil {
		defer c.Close()
		if proto == "udp" {
			// DNS A query for example.com. A connected UDP socket alone proves nothing.
			c.SetDeadline(time.Now().Add(wait))
			if _, err = c.Write([]byte("\x23\x17\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00\x07example\x03com\x00\x00\x01\x00\x01")); err == nil {
				var b [512]byte
				_, err = c.Read(b[:])
			}
		}
		if err == nil {
			return fmt.Errorf("%w: %s listener %s answered", ErrBreach, proto, address)
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if refused(err) {
		return nil
	}
	return fmt.Errorf("could not test %s listener %s: %w", proto, address, err)
}

// Run starts independent checks together to keep a fresh Pod's critical path
// to one network timeout. A proven breach takes precedence over an outage.
func Run(checks ...func() error) error {
	results := make(chan error, len(checks))
	for _, check := range checks {
		go func() { results <- check() }()
	}
	var first error
	for range checks {
		err := <-results
		if err != nil && (first == nil || errors.Is(err, ErrBreach)) {
			first = err
		}
	}
	return first
}
func (n Network) Private(ctx context.Context) error {
	checks := []func() error{func() error { return blocked(ctx, "udp", n.DNS.String()) }}
	seen := map[netip.AddrPort]bool{}
	for _, a := range append(append([]netip.AddrPort{}, n.Targets...), n.DNS) {
		if !seen[a] {
			seen[a] = true
			checks = append(checks, func() error { return blocked(ctx, "tcp", a.String()) })
		}
	}
	return Run(checks...)
}
