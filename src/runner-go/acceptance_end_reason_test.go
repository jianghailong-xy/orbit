//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
)

func TestAcceptanceEndReason(t *testing.T) {
	const child = "sh -c 'kill -9 $$'; rc=$?; exit $rc"
	for _, tc := range []struct {
		name, command, reason string
		exit                  int
	}{
		{"success", "true", "exited", 0},
		{"mismatch", "exit 1", "exited", 1},
		{"suite", "echo 'fixture not found'; exit 127", "exited", 127},
		// Exits 0 while a child it started holds the output past WaitDelay: the command ran, so not start_failed.
		{"held output", "sleep 30 & exit 0", "exited", 0},
		{"shell", "orbit_missing_program_345", "tool_missing", 127},
		{"env", "env orbit_missing_program_345", "tool_missing", 127},
		{"group", "kill -KILL -- -$$", "killed_signal", -1},
		{"term", "kill -TERM $$", "killed_signal", -1},
		{"child", child, "killed_signal", 137},
		{"counter", child, "killed_memory", 137},
		{"kernel", "kill -9 $$", "killed_memory", -1},
		{"missing cwd", "true", "start_failed", -1},
		{"deadline", "sleep 60", "budget", -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			oldRead, oldFind := readIntegrationCgroupOOMKills, findIntegrationKernelLogOOMKill
			defer func() { readIntegrationCgroupOOMKills, findIntegrationKernelLogOOMKill = oldRead, oldFind }()
			var count uint64
			readIntegrationCgroupOOMKills = func() (uint64, bool) {
				if tc.name == "counter" || tc.name == "mismatch" {
					count++
				}
				return count, true
			}
			findIntegrationKernelLogOOMKill = func(_ time.Time, pids map[int]struct{}) (int, string, bool) {
				return 0, "", tc.name == "kernel" && len(pids) > 0
			}
			dir := t.TempDir()
			if tc.reason == "start_failed" {
				dir = filepath.Join(dir, "absent")
			}
			resp := &RunInboxResponse{TaskAcceptance: true, Content: tc.command, AcceptanceTimeoutSeconds: 30}
			if tc.reason == "budget" {
				resp.AcceptanceTimeoutSeconds = 1
			}
			req, err := runSynchronousShellTurn(context.Background(), nil, &ClaimedSession{}, dir, resp,
				func(string, map[string]interface{}) {}, &inboxPoller{})
			if err != nil {
				t.Fatal(err)
			}
			wire, err := json.Marshal(req)
			if err != nil {
				t.Fatal(err)
			}
			var fields map[string]any
			if err := json.Unmarshal(wire, &fields); err != nil {
				t.Fatal(err)
			}
			ms, ok := fields["acceptanceDurationMs"].(float64)
			if !ok || ms < 0 || fields["acceptanceEndReason"] != tc.reason || fields["shellExitCode"] != float64(tc.exit) || req.Status != stSucceeded {
				t.Fatalf("want %s, exit %d with duration, got %s", tc.reason, tc.exit, wire)
			}
		})
	}
}
