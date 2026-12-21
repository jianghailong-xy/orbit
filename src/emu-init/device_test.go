package main

import (
	"context"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"strings"
	"testing"
	"time"

	"orbit/emu-init/internal/probe"
)

// closedPort returns a loopback TCP and UDP port with no listener, so a dial
// is refused: what a confined Pod sees for a REJECT policy.
func closedPort(t *testing.T) netip.AddrPort {
	t.Helper()
	l, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	a := netip.MustParseAddrPort(l.Addr().String())
	l.Close()
	return a
}

func liveListener(t *testing.T) netip.AddrPort {
	t.Helper()
	l, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { l.Close() })
	return netip.MustParseAddrPort(l.Addr().String())
}

// guestShell replaces the authenticated ADB shell for one test.
func guestShell(t *testing.T, fn func(context.Context) (string, error)) {
	t.Helper()
	old := adbShell
	adbShell = func(ctx context.Context, _ *rsa.PrivateKey, _ string) (string, error) { return fn(ctx) }
	t.Cleanup(func() { adbShell = old })
}

func reply(out string, err error) func(context.Context) (string, error) {
	return func(context.Context) (string, error) { return out, err }
}

func confined(t *testing.T, extra ...netip.AddrPort) probe.Network {
	return probe.Network{Targets: append([]netip.AddrPort{closedPort(t)}, extra...), DNS: closedPort(t), Resolvers: []netip.Addr{netip.MustParseAddr("1.1.1.1")}}
}

func TestIsolationNamesTheFailedCheck(t *testing.T) {
	exited := errors.New("Android shell exited with status 1")
	for _, tc := range []struct {
		name    string
		network func(*testing.T) probe.Network
		guest   func(context.Context) (string, error)
		reason  string
		want    []string
	}{
		{"confined", func(t *testing.T) probe.Network { return confined(t) }, reply("OK\n", nil), "", nil},
		{"slow guest, confined", func(t *testing.T) probe.Network { return confined(t) }, func(ctx context.Context) (string, error) {
			time.Sleep(1500 * time.Millisecond)
			return "OK\n", nil
		}, "", nil},
		{"Pod leak", func(t *testing.T) probe.Network { return confined(t, liveListener(t)) }, reply("OK\n", nil),
			"NETWORK_UNCONFINED", []string{"Pod network check: network isolation breach: tcp listener 127.0.0.1:", "answered"}},
		{"Pod leak while the guest is late", func(t *testing.T) probe.Network { return confined(t, liveListener(t)) }, reply("", errors.New("connection refused")),
			"NETWORK_UNCONFINED", []string{"Pod network check: network isolation breach", "guest probe: adb shell: connection refused"}},
		{"guest leak", func(t *testing.T) probe.Network { return confined(t) }, reply("NETWORK_UNCONFINED network isolation breach: adbd accepted an unauthorized guest client\n", errors.New("Android shell exited with status 3")),
			"NETWORK_UNCONFINED", []string{"guest probe: network isolation breach: adbd accepted an unauthorized guest client."}},
		{"guest proof failed", func(t *testing.T) probe.Network { return confined(t) }, reply("PROBE_FAILED public DNS failed at 1.1.1.1: i/o timeout\n", exited),
			"PROBE_FAILED", []string{"completed: guest probe: public DNS failed at 1.1.1.1: i/o timeout."}},
		{"hash pin refused", func(t *testing.T) probe.Network { return confined(t) }, reply("", exited),
			"PROBE_FAILED", []string{"guest probe: adb shell: Android shell exited with status 1."}},
		{"unexpected output", func(t *testing.T) probe.Network { return confined(t) }, reply("hello\n", nil),
			"PROBE_FAILED", []string{`guest probe: unexpected reply "hello".`}},
		{"Pod check could not run", func(t *testing.T) probe.Network { return confined(t) },
			reply("PROBE_FAILED console: dial tcp 10.0.2.2:5554: connect: connection refused\n", exited),
			"PROBE_FAILED", []string{"completed: Pod network check: context canceled; guest probe: console: dial tcp 10.0.2.2:5554"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			guestShell(t, tc.guest)
			d := &device{network: tc.network(t), probeHash: strings.Repeat("0", 64)}
			ctx, cancel := context.WithCancel(context.Background())
			if tc.name == "Pod check could not run" {
				cancel()
			}
			defer cancel()
			e := d.isolation(ctx)
			if tc.reason == "" {
				if e != nil {
					t.Fatal(e)
				}
				return
			}
			f := failureOf(e)
			if e == nil || f.Reason != tc.reason {
				t.Fatalf("got %v, want %s", e, tc.reason)
			}
			for _, w := range tc.want {
				if !strings.Contains(f.Message, w) {
					t.Fatalf("%q lacks %q", f.Message, w)
				}
			}
		})
	}
}

func TestIsolationBoundsUntrustedGuestText(t *testing.T) {
	guestShell(t, reply("PROBE_FAILED \x1b[31mred\x00"+strings.Repeat("A", 5000)+"\n", errors.New("Android shell exited with status 1")))
	d := &device{network: confined(t), probeHash: strings.Repeat("0", 64)}
	f := failureOf(d.isolation(context.Background()))
	b, _ := json.Marshal(f)
	if f.Reason != "PROBE_FAILED" || len(b) > 1024 || !strings.Contains(f.Message, "guest probe: ?[31mred?AAA") || !strings.HasSuffix(f.Message, "....") {
		t.Fatalf("%d %s", len(b), b)
	}
	for _, c := range f.Message {
		if c < 0x20 || c >= 0x7f {
			t.Fatalf("control or non-ASCII byte in %q", f.Message)
		}
	}
}
