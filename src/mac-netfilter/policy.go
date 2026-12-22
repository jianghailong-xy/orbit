package main

import (
	"fmt"
	"net"
	"net/netip"
	"syscall"
)

// refused is every IPv4 range that is not the public internet. IPv6 is refused whole: the guest's network has none.
var refused = prefixes(
	"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
	"192.0.0.0/24", "192.0.2.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
	"224.0.0.0/4", "240.0.0.0/4",
)

func prefixes(list ...string) (out []netip.Prefix) {
	for _, s := range list {
		out = append(out, netip.MustParsePrefix(s))
	}
	return out
}

// hostAddrs are this Mac's own addresses, read per dial because they change (DHCP, VPN).
func hostAddrs() ([]netip.Addr, error) {
	list, err := net.InterfaceAddrs()
	if err != nil {
		return nil, err
	}
	var out []netip.Addr
	for _, a := range list {
		if p, err := netip.ParsePrefix(a.String()); err == nil {
			out = append(out, p.Addr().Unmap())
		}
	}
	return out, nil
}

// check returns why the guest may not reach ip, or nil when it is a public address.
func check(ip netip.Addr, host []netip.Addr) error {
	ip = ip.Unmap()
	if !ip.Is4() {
		return fmt.Errorf("not IPv4")
	}
	for _, p := range refused {
		if p.Contains(ip) {
			return fmt.Errorf("in %s", p)
		}
	}
	for _, h := range host {
		if h == ip {
			return fmt.Errorf("this host's own address")
		}
	}
	return nil
}

// control runs on every outbound socket just before connect(2), with the address the kernel will be given.
func control(_, address string, _ syscall.RawConn) error {
	ap, err := netip.ParseAddrPort(address)
	if err != nil {
		return fmt.Errorf("refused %s: %w", address, err)
	}
	host, err := hostAddrs()
	if err != nil {
		return fmt.Errorf("refused %s: %w", address, err)
	}
	if err := check(ap.Addr(), host); err != nil {
		return fmt.Errorf("refused %s: %w", address, err)
	}
	return nil
}
