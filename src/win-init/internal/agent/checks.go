package agent

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"orbit/win-init/internal/wire"
)

// CheckNetwork is §5 check 5, run in the guest. Every blocked endpoint must give no connection and no data: a refusal
// or a timeout both pass, and any completed handshake or any reply is a breach. The public resolvers must answer,
// the guest's own resolver must resolve the public host, and the public URL must answer 2xx.
func CheckNetwork(ctx context.Context, nc wire.NetworkCheck) wire.Check {
	timeout := time.Duration(nc.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	var mu sync.Mutex
	var breaches, failures []string
	var wg sync.WaitGroup
	run := func(f func() (breach, failure string)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			b, fl := f()
			mu.Lock()
			if b != "" {
				breaches = append(breaches, b)
			}
			if fl != "" {
				failures = append(failures, fl)
			}
			mu.Unlock()
		}()
	}
	for _, addr := range nc.Blocked {
		run(func() (string, string) {
			c, err := (&net.Dialer{Timeout: timeout}).DialContext(ctx, "tcp4", addr)
			if err == nil {
				c.Close()
				return "a TCP connection to " + addr + " completed", ""
			}
			return "", ""
		})
	}
	for _, addr := range nc.BlockedUDP {
		run(func() (string, string) {
			if _, received, _ := dnsQuery(ctx, addr, nc.PublicHost, timeout); received {
				return "a DNS query to " + addr + " over UDP got a reply", ""
			}
			return "", ""
		})
	}
	for _, r := range nc.Resolvers {
		run(func() (string, string) {
			if _, _, err := dnsQuery(ctx, net.JoinHostPort(r, "53"), nc.PublicHost, timeout); err != nil {
				return "", fmt.Sprintf("the public resolver %s did not answer: %v", r, err)
			}
			return "", ""
		})
	}
	if nc.PublicHost != "" {
		run(func() (string, string) {
			lctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			if addrs, err := net.DefaultResolver.LookupHost(lctx, nc.PublicHost); err != nil || len(addrs) == 0 {
				return "", fmt.Sprintf("the guest could not resolve %s: %v", nc.PublicHost, err)
			}
			return "", ""
		})
	}
	if nc.PublicURL != "" {
		run(func() (string, string) {
			client := &http.Client{Timeout: 15 * time.Second}
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, nc.PublicURL, nil)
			if err != nil {
				return "", err.Error()
			}
			resp, err := client.Do(req)
			if err != nil {
				return "", fmt.Sprintf("HTTPS to %s failed: %v", nc.PublicURL, err)
			}
			resp.Body.Close()
			if resp.StatusCode < 200 || resp.StatusCode > 299 {
				return "", fmt.Sprintf("HTTPS to %s answered %d", nc.PublicURL, resp.StatusCode)
			}
			return "", ""
		})
	}
	wg.Wait()
	sort.Strings(breaches)
	sort.Strings(failures)
	switch {
	case len(breaches) > 0:
		return wire.Check{OK: false, Breach: true, Detail: strings.Join(breaches, "; ")}
	case len(failures) > 0:
		return wire.Check{OK: false, Detail: strings.Join(failures, "; ")}
	}
	return wire.Check{OK: true, Detail: fmt.Sprintf("%d endpoints blocked, public DNS and HTTPS work", len(nc.Blocked)+len(nc.BlockedUDP))}
}

// dnsQuery asks server for host's A record over UDP. received is true when any datagram came back; err is nil only
// for a well-formed answer with records in it.
func dnsQuery(ctx context.Context, server, host string, timeout time.Duration) (answer []byte, received bool, err error) {
	if host == "" {
		host = "example.com"
	}
	c, err := (&net.Dialer{Timeout: timeout}).DialContext(ctx, "udp4", server)
	if err != nil {
		return nil, false, err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(timeout))
	var id [2]byte
	_, _ = rand.Read(id[:])
	q := append([]byte{id[0], id[1], 1, 0, 0, 1, 0, 0, 0, 0, 0, 0}, encodeName(host)...)
	q = append(q, 0, 1, 0, 1)
	if _, err := c.Write(q); err != nil {
		return nil, false, err
	}
	var b [1500]byte
	n, err := c.Read(b[:])
	if err != nil {
		return nil, false, err
	}
	if n < 12 || b[0] != id[0] || b[1] != id[1] || b[2]&0x80 == 0 {
		return b[:n], true, errors.New("a malformed answer")
	}
	if rcode := b[3] & 0x0f; rcode != 0 {
		return b[:n], true, fmt.Errorf("an answer with code %d", rcode)
	}
	if binary.BigEndian.Uint16(b[6:8]) == 0 {
		return b[:n], true, errors.New("an answer with no records")
	}
	return b[:n], true, nil
}

func encodeName(host string) []byte {
	var out []byte
	for _, label := range strings.Split(strings.TrimSuffix(host, "."), ".") {
		out = append(out, byte(len(label)))
		out = append(out, label...)
	}
	return append(out, 0)
}
