//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"os/exec"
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
		{"setpriv", "setpriv --pdeathsig KILL orbit_missing_program_345", "tool_missing", 127},
		{"missing data file", "cat orbit_missing_data_345; exit 127", "exited", 127},
		{"group", "kill -KILL -- -$$", "killed_signal", -1},
		{"term", "kill -TERM $$", "killed_signal", -1},
		{"child", child, "killed_signal", 137},
		{"counter", child, "killed_memory", 137},
		{"kernel", "kill -9 $$", "killed_memory", -1},
		{"missing cwd", "true", "start_failed", -1},
		{"deadline", "sleep 60", "budget", -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.name == "setpriv" {
				if _, err := exec.LookPath("setpriv"); err != nil {
					t.Skip("setpriv is not installed")
				}
			}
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

// The matching lines are what each launcher printed, with exit 127, for a program that does not exist: util-linux
// 2.41.5, coreutils 9.7, findutils 4.10.0, dash 0.5.12 and busybox 1.37.0/1.38.0. flock exits 69 (255 in busybox).
func TestMissingShellCommand(t *testing.T) {
	for _, tc := range []struct {
		line string
		want bool
	}{
		{"setpriv: failed to execute tsc: No such file or directory", true}, // production, 2026-12-29
		{"setpriv: failed to execute orbit_missing_program_345: No such file or directory", true},
		{"ionice: failed to execute orbit_missing_program_345: No such file or directory", true},
		{"setsid: failed to execute orbit_missing_program_345: No such file or directory", true},
		{"timeout: failed to run command ‘orbit_missing_program_345’: No such file or directory", true},
		{"timeout: failed to run command 'orbit_missing_program_345': No such file or directory", true},
		{"stdbuf: failed to run command ‘orbit_missing_program_345’: No such file or directory", true},
		{"nohup: failed to run command 'orbit_missing_program_345': No such file or directory", true},
		{"nice: ‘orbit_missing_program_345’: No such file or directory", true},
		{"nice: 'orbit_missing_program_345': No such file or directory", true},
		{"env: ‘orbit_missing_program_345’: No such file or directory", true},
		{"xargs: orbit_missing_program_345: No such file or directory", true},
		{"dash: 1: orbit_missing_program_345: not found", true},
		{"dash: 1: exec: orbit_missing_program_345: not found", true},
		{"sh: 1: exec: orbit_missing_program_345: not found", true},
		{"bash: line 1: exec: orbit_missing_program_345: not found", true},
		{"sh: orbit_missing_program_345: not found", true},
		{"ash: orbit_missing_program_345: not found", true},
		{"sh: exec: line 0: orbit_missing_program_345: not found", true},
		{"env: can't execute 'orbit_missing_program_345': No such file or directory", true},
		{"timeout: can't execute 'orbit_missing_program_345': No such file or directory", true},
		{"nice: can't execute 'P': No such file or directory", true},
		{"nohup: can't execute 'P': No such file or directory", true},
		{"ionice: can't execute 'orbit_missing_program_345': No such file or directory", true},
		{"setsid: can't execute 'P': No such file or directory", true},
		{"setpriv: can't execute 'orbit_missing_program_345': No such file or directory", true},

		{"fixture not found", false},
		{"cat: /no/data: No such file or directory", false},
		{"mytool: failed to execute step.json: No such file or directory", false},
		{"mytimeout: failed to run command 'x': No such file or directory", false},
		{"test log: setpriv: failed to execute tsc: No such file or directory", false},
		{"timeout: fixture.json: No such file or directory", false},
		{"xargs: Cannot open input file '/no/data': No such file or directory", false},
		{"nohup: failed to run command '/etc/passwd': Permission denied", false},
		{"setpriv: failed to execute /etc/passwd: Permission denied", false},
	} {
		if got := missingShellCommand.MatchString("compiling\n" + tc.line + "\n"); got != tc.want {
			t.Errorf("%q: matched %v, want %v", tc.line, got, tc.want)
		}
	}
}
