package main

import (
	"context"
	"crypto/rsa"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"orbit/emu-init/internal/adbwire"
	"orbit/emu-init/internal/emulator"
	"orbit/emu-init/internal/probe"
)

type virtualDevice interface {
	initialize(context.Context) error
	ready(context.Context) (string, error)
	identity(context.Context) (string, error)
	isolation(context.Context) error
	restore(context.Context) error
}
type device struct {
	key       *rsa.PrivateKey
	rpc       *emulator.Client
	network   probe.Network
	probeHash string
}

func (d *device) initialize(ctx context.Context) error { return d.rpc.InstallJWK(ctx, runDir) }
func (d *device) restore(ctx context.Context) error    { return d.rpc.Load(ctx) }
func (d *device) identity(ctx context.Context) (string, error) {
	out, err := adbwire.Shell(ctx, d.key, "/system/bin/pidof system_server || true")
	return strings.TrimSpace(out), err
}
func (d *device) ready(ctx context.Context) (string, error) {
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	const checks = "/system/bin/getprop sys.boot_completed; /system/bin/getprop ro.adb.secure; /system/bin/getprop ro.build.type; /system/bin/pidof system_server; /system/bin/pm path android"
	for {
		attempt, cancel := context.WithTimeout(ctx, 3*time.Second)
		out, err := adbwire.Shell(attempt, d.key, checks)
		cancel()
		if errors.Is(err, adbwire.ErrAuth) {
			return "", failed("ADB_AUTH_FAILED", "adbd rejected the bound profile key or skipped authentication.")
		}
		fields := strings.Split(strings.TrimSpace(out), "\n")
		if err == nil && len(fields) == 5 && fields[0] == "1" {
			if fields[1] != "1" || fields[2] != "user" {
				return "", failed("ADB_AUTH_FAILED", "Android is not a secure user build.")
			}
			pid, e := strconv.Atoi(fields[3])
			if e == nil && pid > 0 && strings.HasPrefix(fields[4], "package:") {
				loaded, e := d.rpc.Loaded(ctx)
				if e == nil {
					if !loaded {
						return "", failed("SNAPSHOT_LOAD_FAILED", "The running device did not restore clean.")
					}
					return fields[3], nil
				}
			}
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-ticker.C:
		}
	}
}
func (d *device) isolation(ctx context.Context) error {
	var targets, resolvers []string
	for _, a := range d.network.Targets {
		targets = append(targets, a.String())
	}
	for _, a := range d.network.Resolvers {
		resolvers = append(resolvers, a.String())
	}
	// All network arguments have already been parsed as numeric IP endpoints.
	// Pin the executable by its open file descriptor and hash before execution.
	const path = "/data/local/tmp/orbit-guest-probe"
	cmd := fmt.Sprintf("exec 7<%s && file=/proc/$$/fd/7 && sum=$(/system/bin/toybox sha256sum $file) && [ \"${sum%%%% *}\" = '%s' ] && SSL_CERT_DIR=/apex/com.android.conscrypt/cacerts:/system/etc/security/cacerts exec $file %s %s %s", path, d.probeHash, strings.Join(targets, ","), d.network.DNS, strings.Join(resolvers, ","))
	err := probe.Run(func() error { return d.network.Private(ctx) }, func() error {
		out, e := adbwire.Shell(ctx, d.key, cmd)
		if strings.HasPrefix(out, "NETWORK_UNCONFINED ") {
			return probe.ErrBreach
		}
		if e != nil || out != "OK\n" {
			return errors.New("guest public, private, or loopback proof did not pass")
		}
		return nil
	})
	if errors.Is(err, probe.ErrBreach) {
		return failed("NETWORK_UNCONFINED", "A private endpoint answered or a guest control port accepted unauthorized traffic.")
	}
	if err != nil {
		return failed("PROBE_FAILED", "The Android network and control-port proof could not be completed.")
	}
	return nil
}
