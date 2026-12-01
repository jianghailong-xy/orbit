package main

import (
	"context"
	"fmt"
	"net"
	"strconv"
	"sync"
	"time"
)

// The egress proof (§4.3 step 2). The NetworkPolicy reaches a new Pod some time after its process starts (0.17 to
// 1.7 s in the spike), so before it accepts a command the supervisor proves that every probe target, a host:port
// inside the refused ranges known to listen, can no longer be connected to. After the proof it probes again every
// few minutes and reports any target that connects.

const (
	proofBudget      = 60 * time.Second
	proofInterval    = 200 * time.Millisecond
	probeTimeout     = time.Second
	defaultReprobe   = 5 * time.Minute
	proofCleanRounds = 2 // consecutive rounds in which no target connected
)

// parseProbeTargets accepts IP:port pairs only: a name would need DNS, which is itself behind the policy.
func parseProbeTargets(targets []string) error {
	if len(targets) == 0 {
		return fmt.Errorf("no probe targets: the egress proof needs at least one --probe HOST:PORT or %s (sandboxProbeTargets)", probeTargetsEnv)
	}
	for _, t := range targets {
		host, port, err := net.SplitHostPort(t)
		if err != nil {
			return fmt.Errorf("probe target %q: %v", t, err)
		}
		if net.ParseIP(host) == nil {
			return fmt.Errorf("probe target %q: the host must be an IP address", t)
		}
		if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
			return fmt.Errorf("probe target %q: bad port", t)
		}
	}
	return nil
}

// dialTarget reports whether a TCP connection to target succeeded. A refusal, a timeout and an unreachable network
// all count as blocked; only a completed connection counts as reachable.
func dialTarget(target string, timeout time.Duration) bool {
	c, err := net.DialTimeout("tcp", target, timeout)
	if err != nil {
		return false
	}
	c.Close()
	return true
}

// probeRound dials every target at once and returns those that connected, in the order given.
func probeRound(targets []string, timeout time.Duration) []string {
	ok := make([]bool, len(targets))
	var wg sync.WaitGroup
	for i, t := range targets {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ok[i] = dialTarget(t, timeout)
		}()
	}
	wg.Wait()
	var connected []string
	for i, t := range targets {
		if ok[i] {
			connected = append(connected, t)
		}
	}
	return connected
}

// proveEgress probes until proofCleanRounds consecutive rounds find no target reachable, and returns how long that
// took. If budget passes first it returns the targets that still connected in the last round.
func proveEgress(ctx context.Context, targets []string, budget, interval, timeout time.Duration) (time.Duration, []string) {
	start := time.Now()
	clean := 0
	var connected []string
	for {
		connected = probeRound(targets, timeout)
		if len(connected) == 0 {
			clean++
			if clean >= proofCleanRounds {
				return time.Since(start), nil
			}
		} else {
			clean = 0
		}
		if time.Since(start) >= budget {
			return time.Since(start), connected
		}
		select {
		case <-ctx.Done():
			return time.Since(start), connected
		case <-time.After(interval):
		}
	}
}
