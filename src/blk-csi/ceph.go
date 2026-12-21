package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os/exec"
	"slices"
	"strings"
	"time"
)

const keyPath = "/etc/orbit-blk/ceph-key"

type ceph struct {
	client            string
	monitors, allowed []string
	run               func(context.Context, string, ...string) ([]byte, error)
}

func newCeph(client, monitors, osds string) (*ceph, error) {
	c := &ceph{client: client, monitors: strings.Split(monitors, ","), run: command}
	if !component.MatchString(client) {
		return nil, errors.New("a Ceph client ID is required")
	}
	for _, host := range append(slices.Clone(c.monitors), strings.Split(osds, ",")...) {
		ip, err := netip.ParseAddr(host)
		if err != nil || ip.Zone() != "" || ip.IsUnspecified() || ip.IsMulticast() || ip.IsLoopback() || ip.Is4In6() {
			return nil, fmt.Errorf("expected individual Ceph endpoint IPs, got %q", host)
		}
		if !slices.Contains(c.allowed, host) {
			c.allowed = append(c.allowed, host)
		}
	}
	return c, nil
}

func command(ctx context.Context, bin string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, args...).Output()
	if err != nil {
		return nil, fmt.Errorf("%s: %w", bin, err)
	}
	return out, nil
}

func (c *ceph) cli(ctx context.Context, bin string, args ...string) ([]byte, error) {
	auth := []string{"-c", "/dev/null", "-m", strings.Join(c.monitors, ","), "--id", c.client, "--keyfile", keyPath}
	return c.run(ctx, bin, append(auth, args...)...)
}

func (c *ceph) watchers(ctx context.Context, i image) ([]watcher, error) {
	out, err := c.cli(ctx, "rbd", "status", i.String(), "--format", "json")
	if err != nil {
		return nil, err
	}
	var status struct{ Watchers []struct{ Address string } }
	if json.Unmarshal(out, &status) != nil || status.Watchers == nil {
		return nil, errors.New("missing or unreadable RBD watcher list")
	}
	var watchers []watcher
	for _, entry := range status.Watchers {
		w, err := parseWatcher(entry.Address)
		if err != nil {
			return nil, err
		}
		watchers = append(watchers, w)
	}
	return watchers, nil
}

// Only the recorded, dead client. Leave exclusive lock takeover to librbd.
// An expiring blocklist entry is never accepted as a stop observation.
func (c *ceph) blocklist(ctx context.Context, w watcher) error {
	if parsed, err := parseWatcher(w.Address); err != nil || parsed != w {
		return errors.New("invalid recorded watcher")
	}
	_, err := c.cli(ctx, "ceph", "osd", "blocklist", "add", w.Address, "60")
	return err
}

func (c *ceph) blockdev(i image, credentials string) string {
	opts := "driver=rbd,node-name=vol0,pool=" + i.Pool
	if i.Namespace != "" {
		opts += ",namespace=" + i.Namespace
	}
	opts += ",image=" + i.Name + ",user=" + c.client + ",key-secret=key0,auth-client-required.0=cephx"
	for j, ip := range c.monitors {
		opts += fmt.Sprintf(",server.%d.host=%s,server.%d.port=3300", j, ip, j)
	}
	return opts + ",discard=unmap,cache.direct=off,conf=" + credentials + "/ceph-conf"
}
