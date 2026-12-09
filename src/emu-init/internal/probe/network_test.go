package probe

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"testing"
)

func TestNetworkRequiresNumericEndpoints(t *testing.T) {
	for _, tc := range [][3]string{{"", "10.43.0.10", "1.1.1.1"}, {"example.org:53", "10.43.0.10", "1.1.1.1"}, {"10.1.2.3:0", "10.43.0.10", "1.1.1.1"}, {"10.1.2.3:80", "", "1.1.1.1"}, {"10.1.2.3:80", "10.43.0.10", "10.1.1.1"}} {
		if _, e := Parse(tc[0], tc[1], tc[2]); e == nil {
			t.Fatalf("accepted %v", tc)
		}
	}
}
func TestLiveListenersAreBreaches(t *testing.T) {
	l, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	if e = blocked(context.Background(), "tcp", l.Addr().String()); !errors.Is(e, ErrBreach) {
		t.Fatal(e)
	}
	u, e := net.ListenUDP("udp4", net.UDPAddrFromAddrPort(netip.MustParseAddrPort("127.0.0.1:0")))
	if e != nil {
		t.Fatal(e)
	}
	defer u.Close()
	go func() {
		var b [128]byte
		n, addr, e := u.ReadFromUDP(b[:])
		if e == nil {
			u.WriteToUDP(b[:n], addr)
		}
	}()
	if e = blocked(context.Background(), "udp", u.LocalAddr().String()); !errors.Is(e, ErrBreach) {
		t.Fatal(e)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if e = blocked(ctx, "tcp", l.Addr().String()); !errors.Is(e, context.Canceled) {
		t.Fatalf("cancellation counted as isolation: %v", e)
	}
}
