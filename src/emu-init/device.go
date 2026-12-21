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

// adbShell is the authenticated device shell; tests replace it.
var adbShell = adbwire.Shell

type virtualDevice interface {
	initialize(context.Context) error
	ready(context.Context) (string, error)
	identity(context.Context) (string, error)
	syncClock(context.Context) error
	isolation(context.Context) error
	restore(context.Context) error
}
type device struct {
	key       *rsa.PrivateKey
	rpc       *emulator.Client
	network   probe.Network
	probeHash string
	refresh   chan error // the network time refresh in flight, if any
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

// clockWait is how long a proof attempt waits for the network time refresh.
var clockWait = 5 * time.Second

// syncClock asks Android to take network time now. The clean snapshot resumes
// with its bake-time clock until Android's own NTP poll, seconds later or after
// a backoff, and until then the guest's public HTTPS check fails certificate
// validity. The proof itself decides; this only removes the wait. A refresh
// with no NTP answer blocks for half a minute or more, and calls queue behind
// it in system_server, so only one runs at a time and an attempt waits for it
// at most clockWait.
func (d *device) syncClock(ctx context.Context) error {
	if d.refresh == nil {
		done := make(chan error, 1)
		d.refresh = done
		go func() {
			out, err := adbShell(ctx, d.key, "/system/bin/cmd network_time_update_service force_refresh")
			if err == nil && out != "true\n" {
				err = fmt.Errorf("network time refresh printed %q", printable(strings.TrimSpace(out), 40))
			}
			done <- err
		}()
	}
	select {
	case err := <-d.refresh:
		d.refresh = nil
		return err
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(clockWait):
		return errors.New("network time refresh still running")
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
	// Both checks always finish, so each one's own error can be reported.
	var pod, guest error
	err := probe.Run(func() error {
		pod = d.network.Private(ctx)
		return pod
	}, func() error {
		guest = guestProof(adbShell(ctx, d.key, cmd))
		return guest
	})
	detail := proofDetail(pod, guest)
	if errors.Is(err, probe.ErrBreach) {
		return failed("NETWORK_UNCONFINED", "A private endpoint answered or a guest control port accepted unauthorized traffic: "+detail)
	}
	if err != nil {
		return failed("PROBE_FAILED", "The Android network and control-port proof could not be completed: "+detail)
	}
	return nil
}

// guestProof reads the pinned guest probe's reply. The probe prints "OK", or
// "NETWORK_UNCONFINED <why>" or "PROBE_FAILED <why>" on one line.
func guestProof(out string, err error) error {
	line, _, _ := strings.Cut(out, "\n")
	if why, ok := strings.CutPrefix(out, "NETWORK_UNCONFINED "); ok {
		why, _, _ = strings.Cut(why, "\n")
		return fmt.Errorf("%w: %s", probe.ErrBreach, strings.TrimPrefix(why, probe.ErrBreach.Error()+": "))
	}
	if err == nil && out == "OK\n" {
		return nil
	}
	if why, ok := strings.CutPrefix(line, "PROBE_FAILED "); ok {
		return errors.New(why)
	}
	if err != nil && line == "" {
		// An exit status with no output is the hash pin or exec refusing the probe.
		return fmt.Errorf("adb shell: %w", err)
	}
	if err != nil {
		return fmt.Errorf("adb shell: %w (printed %q)", err, line)
	}
	return fmt.Errorf("unexpected reply %q", line)
}

// proofDetail names each failed side of the proof with its error, bounded and
// limited to printable ASCII: guest text is untrusted, and the termination
// message must stay well under its 2 KiB limit.
func proofDetail(pod, guest error) string {
	var parts []string
	if pod != nil {
		parts = append(parts, "Pod network check: "+pod.Error())
	}
	if guest != nil {
		parts = append(parts, "guest probe: "+guest.Error())
	}
	return printable(strings.Join(parts, "; "), 600) + "."
}

func printable(s string, limit int) string {
	b := make([]byte, 0, len(s))
	for i := 0; i < len(s) && len(b) < limit; i++ {
		if c := s[i]; c >= 0x20 && c < 0x7f {
			b = append(b, c)
		} else {
			b = append(b, '?')
		}
	}
	if len(b) < len(s) && len(b) == limit {
		b = append(b[:limit-3], "..."...)
	}
	return string(b)
}
