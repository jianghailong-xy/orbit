package main

import (
	"context"
	"crypto/rsa"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A restored guest whose network or adbd comes up only after several seconds
// passes once it answers, with the real Pod-side check run on every attempt.
func TestLateGuestPassesWithinTheProofWindow(t *testing.T) {
	ready := time.Now().Add(2 * time.Second)
	var calls atomic.Int32
	guestShell(t, func(context.Context) (string, error) {
		calls.Add(1)
		if time.Now().Before(ready) {
			return "PROBE_FAILED public DNS failed at 1.1.1.1: dial udp 1.1.1.1:53: connect: network is unreachable\n", errors.New("Android shell exited with status 1")
		}
		return "OK\n", nil
	})
	d := &device{network: confined(t), probeHash: strings.Repeat("0", 64)}
	if e := proveIsolation(context.Background(), d); e != nil {
		t.Fatal(e)
	}
	// The old fixed three attempts 300 ms apart gave up after about a second.
	if calls.Load() <= 3 {
		t.Fatalf("passed after %d attempts; the guest was late for 2 s", calls.Load())
	}
}

type scriptedProof struct {
	testDevice
	results []error
	calls   atomic.Int32
}

func (d *scriptedProof) isolation(context.Context) error {
	i := int(d.calls.Add(1)) - 1
	return d.results[min(i, len(d.results)-1)]
}

func probeFailed() error {
	return failed("PROBE_FAILED", "The proof could not be completed: guest probe: x.")
}
func breach() error { return failed("NETWORK_UNCONFINED", "A private endpoint answered: y.") }

func TestProofRetryIsBoundedAndABreachIsTerminal(t *testing.T) {
	old := proofWindow
	proofWindow = 1500 * time.Millisecond
	defer func() { proofWindow = old }()

	d := &scriptedProof{results: []error{breach(), nil}}
	if e := proveIsolation(context.Background(), d); failureOf(e).Reason != "NETWORK_UNCONFINED" || d.calls.Load() != 1 {
		t.Fatalf("breach on first observation: %v after %d calls", e, d.calls.Load())
	}

	d = &scriptedProof{results: []error{probeFailed(), probeFailed(), breach(), nil}}
	if e := proveIsolation(context.Background(), d); failureOf(e).Reason != "NETWORK_UNCONFINED" || d.calls.Load() != 3 {
		t.Fatalf("breach after retries: %v after %d calls", e, d.calls.Load())
	}

	d = &scriptedProof{results: []error{probeFailed()}}
	start := time.Now()
	e := proveIsolation(context.Background(), d)
	took := time.Since(start)
	if f := failureOf(e); f.Reason != "PROBE_FAILED" || !strings.Contains(f.Message, "guest probe: x. Attempts: ") {
		t.Fatal(e)
	}
	if took > proofWindow+500*time.Millisecond || d.calls.Load() < 3 {
		t.Fatalf("persistent failure took %s over %d calls", took, d.calls.Load())
	}

	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	proofWindow = time.Hour
	d = &scriptedProof{results: []error{probeFailed()}}
	if e = proveIsolation(ctx, d); failureOf(e).Reason != "PROBE_FAILED" {
		t.Fatal(e)
	}
}

func TestCanaryReportsLateGuestAsReady(t *testing.T) {
	ready := time.Now().Add(1500 * time.Millisecond)
	late := &lateProof{until: ready}
	s := newSupervisor(context.Background(), "api36-phone")
	if e := s.watch(context.Background(), late, true, 20*time.Second); e != nil || !s.status().Ready {
		t.Fatal(e)
	}
	if late.calls.Load() <= 3 {
		t.Fatalf("ready after %d proofs", late.calls.Load())
	}
}

type lateProof struct {
	testDevice
	until time.Time
	calls atomic.Int32
}

func (d *lateProof) isolation(context.Context) error {
	d.calls.Add(1)
	if time.Now().Before(d.until) {
		return probeFailed()
	}
	return nil
}

// The restored guest's clock is right only once a network time refresh has
// answered; the first refresh is lost, as an NTP reply can be under load.
type staleClock struct {
	testDevice
	refreshes, proofs atomic.Int32
	synced            atomic.Bool
}

func (d *staleClock) syncClock(context.Context) error {
	if d.refreshes.Add(1) == 1 {
		return errors.New("network time refresh printed \"false\"")
	}
	d.synced.Store(true)
	return nil
}
func (d *staleClock) isolation(context.Context) error {
	d.proofs.Add(1)
	if !d.synced.Load() {
		return failed("PROBE_FAILED", "guest probe: public HTTPS failed: x509: certificate has expired or is not yet valid.")
	}
	return nil
}

func TestClockRefreshPrecedesEveryProofAttempt(t *testing.T) {
	d := &staleClock{}
	if e := proveIsolation(context.Background(), d); e != nil {
		t.Fatal(e)
	}
	if d.refreshes.Load() != 2 || d.proofs.Load() != 2 {
		t.Fatalf("%d refreshes, %d proofs", d.refreshes.Load(), d.proofs.Load())
	}
}

func TestDeviceClockRefresh(t *testing.T) {
	var cmd string
	old := adbShell
	defer func() { adbShell = old }()
	out := "true\n"
	adbShell = func(_ context.Context, _ *rsa.PrivateKey, c string) (string, error) { cmd = c; return out, nil }
	d := &device{}
	if e := d.syncClock(context.Background()); e != nil || cmd != "/system/bin/cmd network_time_update_service force_refresh" {
		t.Fatal(cmd, e)
	}
	out = "false\n"
	if e := d.syncClock(context.Background()); e == nil || !strings.Contains(e.Error(), `"false"`) {
		t.Fatal(e)
	}
}

// A refresh with no NTP answer blocks for a long time and later calls queue
// behind it in system_server, so a second one is never started meanwhile.
func TestClockRefreshIsSingleFlight(t *testing.T) {
	oldShell, oldWait := adbShell, clockWait
	defer func() { adbShell, clockWait = oldShell, oldWait }()
	clockWait = 50 * time.Millisecond
	release := make(chan struct{})
	var started atomic.Int32
	adbShell = func(ctx context.Context, _ *rsa.PrivateKey, _ string) (string, error) {
		started.Add(1)
		select {
		case <-release:
			return "true\n", nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	d := &device{}
	for range 3 {
		if e := d.syncClock(context.Background()); e == nil || !strings.Contains(e.Error(), "still running") {
			t.Fatal(e)
		}
	}
	close(release)
	if e := d.syncClock(context.Background()); e != nil {
		t.Fatal(e)
	}
	if e := d.syncClock(context.Background()); e != nil || started.Load() != 2 {
		t.Fatalf("%v after %d refreshes", e, started.Load())
	}
}
