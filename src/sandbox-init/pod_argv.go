package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// The argv and environment the manager's Pods give this binary. Those Pods are built by
// src/apiserver/src/managed-runners/managed-sandbox-pods.ts, and the admission webhook refuses any sandbox Pod that
// differs from what that file builds, so these are the only forms the apiserver can start:
//
//	/.orbit/init install /orbit-bin/init      the unpack Pod's init container (the same copy as copy-self --to)
//	/.orbit/init serve                        the run Pod's PID 1, its probe targets in ORBIT_SANDBOX_PROBE_TARGETS
//	/.orbit/init canary                       the readiness canary, its targets and resolvers in the environment

// probeTargetsEnv carries the profile's sandboxProbeTargets, comma-separated, to a serve that names no --probe.
const probeTargetsEnv = "ORBIT_SANDBOX_PROBE_TARGETS"

// probeTargetsFromEnv reads probeTargetsEnv: HOST:PORT entries separated by commas, blanks ignored.
func probeTargetsFromEnv() []string {
	var targets []string
	for _, entry := range strings.Split(os.Getenv(probeTargetsEnv), ",") {
		if entry = strings.TrimSpace(entry); entry != "" {
			targets = append(targets, entry)
		}
	}
	return targets
}

// installMain is copy-self under the unpack Pod's argv: `install PATH`.
func installMain(args []string) int {
	if len(args) != 1 || !filepath.IsAbs(args[0]) {
		fmt.Fprintln(os.Stderr, "usage: init install PATH (an absolute path)")
		return 2
	}
	return copySelfMain([]string{"--to", args[0]})
}
