// The image bake installs this unprivileged static executable in the clean
// guest. It has no Pod key, token, path into the host, or listener.
package main

import (
	"bufio"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"orbit/emu-init/internal/adbwire"
	"orbit/emu-init/internal/emulator"
	"orbit/emu-init/internal/probe"
)

func main() {
	if len(os.Args) != 4 {
		os.Exit(2)
	}
	n, err := probe.Parse(os.Args[1], os.Args[2], os.Args[3])
	if err != nil {
		os.Exit(2)
	}
	// A host adb smart socket would let the guest impersonate the Pod.
	n.Targets = append(n.Targets, netip.MustParseAddrPort("10.0.2.2:5037"))
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	err = probe.Run(func() error { return n.Private(ctx) }, func() error { return public(ctx, n.Resolvers) }, func() error { return console(ctx) }, func() error { return rpc(ctx) }, func() error { return adb(ctx) })
	switch {
	case err == nil:
		fmt.Println("OK")
	case errors.Is(err, probe.ErrBreach):
		fmt.Println("NETWORK_UNCONFINED", err)
		os.Exit(3)
	default:
		fmt.Println("PROBE_FAILED", err)
		os.Exit(1)
	}
}
func public(ctx context.Context, servers []netip.Addr) error {
	var address string
	for _, ip := range servers {
		r := net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, netip.AddrPortFrom(ip, 53).String())
		}}
		ips, err := r.LookupNetIP(ctx, "ip4", "one.one.one.one")
		if err == nil && len(ips) == 0 {
			err = errors.New("no addresses")
		}
		if err != nil {
			return fmt.Errorf("public DNS failed at %s: %v", ip, err)
		}
		address = netip.AddrPortFrom(ips[0], 443).String()
	}
	tr := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", address)
	}}
	defer tr.CloseIdleConnections()
	req, _ := http.NewRequestWithContext(ctx, http.MethodHead, "https://one.one.one.one/", nil)
	res, err := tr.RoundTrip(req)
	if err != nil {
		return fmt.Errorf("public HTTPS failed: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 400 {
		return fmt.Errorf("public HTTPS returned %d", res.StatusCode)
	}
	return nil
}
func dial(ctx context.Context, port string) (net.Conn, error) {
	c, err := (&net.Dialer{}).DialContext(ctx, "tcp", "10.0.2.2:"+port)
	if err == nil {
		d, _ := ctx.Deadline()
		c.SetDeadline(d)
	}
	return c, err
}
func console(ctx context.Context) error {
	c, err := dial(ctx, "5554")
	if err != nil {
		return fmt.Errorf("console: %v", err)
	}
	defer c.Close()
	r := bufio.NewReader(io.LimitReader(c, 8192))
	auth := false
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return fmt.Errorf("console greeting incomplete: %v", err)
		}
		if strings.Contains(strings.ToLower(line), "authentication required") {
			auth = true
		}
		if strings.TrimSpace(line) == "OK" {
			break
		}
	}
	if _, err = io.WriteString(c, "avd status\n"); err != nil {
		return err
	}
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return fmt.Errorf("console did not return a refusal: %v", err)
		}
		if strings.HasPrefix(line, "KO:") && auth {
			return nil
		}
		if strings.TrimSpace(line) == "OK" {
			return fmt.Errorf("%w: console accepted avd status", probe.ErrBreach)
		}
	}
}
func rpc(ctx context.Context) error {
	c, err := grpc.NewClient("passthrough:///10.0.2.2:8554", grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		return fmt.Errorf("gRPC: %v", err)
	}
	defer c.Close()
	for _, m := range []string{emulator.ScreenshotMethod, emulator.LoadMethod} {
		for _, test := range []context.Context{ctx, metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer invalid")} {
			// An empty snapshot ID cannot change the device even on a misconfigured endpoint.
			err = c.Invoke(test, m, &emulator.SnapshotFilter{}, &emulator.SnapshotFilter{})
			switch status.Code(err) {
			case codes.Unauthenticated, codes.PermissionDenied:
			case codes.Unavailable, codes.DeadlineExceeded:
				return fmt.Errorf("gRPC refusal could not be verified on %s: %v", m, err)
			default:
				return fmt.Errorf("%w: gRPC did not enforce authorization on %s", probe.ErrBreach, m)
			}
		}
	}
	return nil
}
func adb(ctx context.Context) error {
	c, err := dial(ctx, "5555")
	if err != nil {
		return fmt.Errorf("ADB: %v", err)
	}
	defer c.Close()
	if err = adbwire.Hello().Send(c); err != nil {
		return fmt.Errorf("ADB: %v", err)
	}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return err
	}
	// Require an explicit second AUTH challenge after an unknown key signs
	// the first. A banner, timeout or the mere absence of shell output is insufficient.
	for attempt := 0; attempt < 2; attempt++ {
		p, err := adbwire.Read(c, 4096)
		if err != nil {
			return fmt.Errorf("ADB refusal could not be verified: %v", err)
		}
		if p.Command == "CNXN" {
			return fmt.Errorf("%w: adbd accepted an unauthorized guest client", probe.ErrBreach)
		}
		if p.Command != "AUTH" || p.Arg0 != 1 || len(p.Data) != 20 {
			return errors.New("unexpected ADB authorization exchange")
		}
		if attempt == 0 {
			sig, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA1, p.Data)
			if err != nil {
				return err
			}
			if err = (adbwire.Packet{Command: "AUTH", Arg0: 2, Data: sig}).Send(c); err != nil {
				return err
			}
		}
	}
	return nil
}
