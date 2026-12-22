package main

import (
	"net/netip"
	"testing"
)

func TestCheck(t *testing.T) {
	host := []netip.Addr{netip.MustParseAddr("17.1.2.3")}
	for ip, public := range map[string]bool{
		"1.1.1.1": true, "172.15.255.255": true, "172.32.0.1": true, "100.63.255.255": true, "100.128.0.1": true,
		"192.167.255.255": true, "223.255.255.255": true, "17.1.2.4": true,
		"17.1.2.3": false, "0.0.0.0": false, "10.66.0.2": false, "10.255.255.255": false, "100.64.0.1": false,
		"100.127.255.255": false, "127.0.0.1": false, "169.254.169.254": false, "172.16.0.1": false,
		"172.31.255.255": false, "192.168.1.1": false, "198.18.0.1": false, "224.0.0.251": false,
		"239.255.255.250": false, "255.255.255.255": false, "::1": false, "fe80::1": false, "fd00::1": false,
		"::ffff:10.0.0.1": false, "2606:4700:4700::1111": false,
	} {
		if err := check(netip.MustParseAddr(ip), host); (err == nil) != public {
			t.Errorf("%s: public=%v, got %v", ip, public, err)
		}
	}
}
