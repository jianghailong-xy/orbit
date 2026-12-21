package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"time"
)

type ceph struct {
	client, keyPath   string
	monitors, allowed []string
	run               func(context.Context, string, ...string) ([]byte, error)
}

func newCeph(client, monitors, osds string) (*ceph, error) {
	c := &ceph{client: client, keyPath: "/etc/orbit-blk/ceph-key", monitors: strings.Split(monitors, ","), run: command}
	if !component.MatchString(client) || client == "admin" || strings.HasPrefix(client, "client.") {
		return nil, errors.New("supply a dedicated non-admin Ceph client ID without the client. prefix")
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
	auth := []string{"-c", "/dev/null", "-m", strings.Join(c.monitors, ","), "--id", c.client, "--keyfile", c.keyPath}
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

// Only the recorded, dead client.
// An expiring blocklist entry is never accepted as a stop observation.
func (c *ceph) blocklist(ctx context.Context, w watcher) error {
	if parsed, err := parseWatcher(w.Address); err != nil || parsed != w {
		return errors.New("invalid recorded watcher")
	}
	_, err := c.cli(ctx, "ceph", "osd", "blocklist", "add", w.Address, "60")
	return err
}

var (
	autoID     = regexp.MustCompile(`^auto [0-9]+$`)
	lockClient = regexp.MustCompile(`^client\.[0-9]+$`)
)

// A watch can time out before we get the unpublish. In that case the
// exclusive lock may still be in the image header. Only a clean node
// observation and a recorded identity authorize clearing that exact lock.
func (c *ceph) checkLocks(ctx context.Context, s start) error {
	out, err := c.cli(ctx, "rbd", "lock", "ls", s.Image.String(), "--format", "json")
	if err != nil {
		return err
	}
	var locks []struct{ ID, Locker, Address string }
	if json.Unmarshal(out, &locks) != nil || locks == nil {
		return errors.New("unreadable RBD lock list")
	}
	if len(locks) == 0 {
		return nil
	}
	l := locks[0]
	if s.Daemon == nil || s.Daemon.Watcher == nil || len(locks) != 1 || l.Address != s.Daemon.Watcher.Address ||
		!autoID.MatchString(l.ID) || !lockClient.MatchString(l.Locker) {
		return fmt.Errorf("RBD lock held by %s at %s on %s", l.Locker, l.Address, s.Image)
	}
	if err := c.blocklist(ctx, *s.Daemon.Watcher); err != nil {
		return err
	}
	// librbd may also blocklist on break_lock. Bound that entry too.
	_, err = c.cli(ctx, "rbd", "--rbd-blocklist-expire-seconds=60", "lock", "rm", s.Image.String(), l.ID, l.Locker)
	if err != nil {
		return err
	}
	return errors.New("removed the dead client's RBD lock, awaiting a fresh observation")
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

func (c *ceph) blockdevOptions(i image, credentials string) map[string]any {
	options := map[string]any{
		"driver": "rbd", "node-name": "vol0", "pool": i.Pool, "image": i.Name,
		"user": c.client, "key-secret": "key0", "auth-client-required": []string{"cephx"},
		"discard": "unmap", "cache": map[string]any{"direct": false}, "conf": credentials + "/ceph-conf",
	}
	if i.Namespace != "" {
		options["namespace"] = i.Namespace
	}
	servers := make([]map[string]string, 0, len(c.monitors))
	for _, ip := range c.monitors {
		servers = append(servers, map[string]string{"host": ip, "port": "3300"})
	}
	options["server"] = servers
	return options
}
