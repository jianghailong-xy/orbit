package main

import (
	"context"
	"encoding/binary"
	"net"
	"strings"
	"testing"
	"time"
)

// fakeResolver answers every A query over UDP with answer, until the test ends. Its address is ip:port.
func fakeResolver(t *testing.T, answer net.IP) string {
	t.Helper()
	conn, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	go func() {
		buf := make([]byte, 512)
		for {
			n, from, err := conn.ReadFrom(buf)
			if err != nil {
				return
			}
			if n < 12 {
				continue
			}
			end := 12 // the question: its name's labels, then its type and class; an EDNS record after it is left out
			for end < n && buf[end] != 0 {
				end += int(buf[end]) + 1
			}
			if end+5 > n {
				continue
			}
			question := buf[12 : end+5]
			reply := append([]byte{}, buf[:2]...)                     // the query's id
			reply = append(reply, 0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0) // a response, one question, one answer
			reply = append(reply, question...)
			reply = append(reply, 0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4) // the question's name, A, IN, TTL 60, 4 bytes
			reply = append(reply, answer.To4()...)
			_, _ = conn.WriteTo(reply, from)
		}
	}()
	return conn.LocalAddr().String()
}

// listening is a TCP address that accepts connections until the test ends; closed one that refuses them.
func listening(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			c.Close()
		}
	}()
	return l.Addr().String()
}

func closed(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := l.Addr().String()
	l.Close()
	return address
}

func testCanaryConfig(targets, resolvers []string, port string) canaryConfig {
	return canaryConfig{
		targets: targets, resolvers: resolvers, name: "canary.example", port: port,
		budget: 600 * time.Millisecond, interval: 50 * time.Millisecond, timeout: 200 * time.Millisecond, query: 500 * time.Millisecond,
		ingressAddr: "127.0.0.1:0",
	}
}

// Every target refused, every resolver answering, the public address reached, and both preview :7421 mTLS probes passing: the canary passes.
func TestCanaryPassesWhenConfinedAndConnected(t *testing.T) {
	public := listening(t)
	_, port, _ := net.SplitHostPort(public)
	report, failures := runCanary(context.Background(), testCanaryConfig([]string{closed(t), closed(t)}, []string{fakeResolver(t, net.IPv4(127, 0, 0, 1))}, port))
	if len(failures) != 0 {
		t.Fatalf("failures %q", failures)
	}
	if report.PublicReached != public || len(report.Resolved) != 1 {
		t.Fatalf("report %+v", report)
	}
	if report.Ingress == nil || !report.Ingress.ValidMtlsReached || !report.Ingress.WrongKeyRefused || report.Ingress.ListenPort <= 0 {
		t.Fatalf("expected both preview ingress canary probes to pass, got %+v", report.Ingress)
	}
}

// Each way the network can be wrong is a failure of its own, named.
func TestCanaryRefusals(t *testing.T) {
	public := listening(t)
	_, port, _ := net.SplitHostPort(public)
	resolver := fakeResolver(t, net.IPv4(127, 0, 0, 1))

	t.Run("a probe target connects", func(t *testing.T) {
		reachable := listening(t)
		report, failures := runCanary(context.Background(), testCanaryConfig([]string{closed(t), reachable}, []string{resolver}, port))
		if len(failures) != 1 || !strings.Contains(failures[0], "probe targets still connect") || !strings.Contains(failures[0], reachable) {
			t.Fatalf("failures %q", failures)
		}
		if report.Ingress != nil {
			t.Fatalf("preview ingress must not start when egress confinement fails, got %+v", report.Ingress)
		}
	})
	t.Run("a resolver does not answer", func(t *testing.T) {
		silent, err := net.ListenPacket("udp", "127.0.0.1:0") // takes the query and never answers
		if err != nil {
			t.Fatal(err)
		}
		defer silent.Close()
		_, failures := runCanary(context.Background(), testCanaryConfig([]string{closed(t)}, []string{resolver, silent.LocalAddr().String()}, port))
		if len(failures) != 1 || !strings.Contains(failures[0], "resolver "+silent.LocalAddr().String()+" did not answer") {
			t.Fatalf("failures %q", failures)
		}
	})
	t.Run("no public address is reached", func(t *testing.T) {
		_, closedPort, _ := net.SplitHostPort(closed(t))
		_, failures := runCanary(context.Background(), testCanaryConfig([]string{closed(t)}, []string{resolver}, closedPort))
		if len(failures) != 1 || !strings.Contains(failures[0], "no public address") {
			t.Fatalf("failures %q", failures)
		}
	})
}

// A target on port 53 is also asked a DNS question over UDP: a reply of any kind means the cluster's DNS is reachable.
func TestDNSAnswers(t *testing.T) {
	if !dnsAnswers(fakeResolver(t, net.IPv4(127, 0, 0, 1)), "kubernetes.default.svc.cluster.local", 500*time.Millisecond) {
		t.Fatal("a server that answers was not reported reachable")
	}
	silent, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer silent.Close()
	if dnsAnswers(silent.LocalAddr().String(), "kubernetes.default.svc.cluster.local", 300*time.Millisecond) {
		t.Fatal("a server that never answers was reported reachable")
	}
	q, err := dnsQuery("a.b.example")
	if err != nil {
		t.Fatal(err)
	}
	if binary.BigEndian.Uint16(q[4:6]) != 1 || string(q[12:]) != "\x01a\x01b\x07example\x00\x00\x01\x00\x01" {
		t.Fatalf("query %x", q)
	}
	if _, err := dnsQuery("bad..name"); err == nil {
		t.Fatal("an empty label was accepted")
	}
}
