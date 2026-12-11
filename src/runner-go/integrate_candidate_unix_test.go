//go:build linux || darwin

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// TestIdleOutputKillStalledProcessGroup verifies LANDING_STEP_SHELL's deterministic idle-output
// process-group kill (STEP_OUTPUT_STALLED) and verifies spawned child processes are terminated.
func TestIdleOutputKillStalledProcessGroup(t *testing.T) {
	t.Parallel()
	r := newIntegrationRepo(t)
	candSha := r.originRev("refs/heads/main")
	candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
	candRef := "refs/heads/orbit/candidate/cand-stall"
	mustGit(t, r.work, "push", "origin", candSha+":"+candRef)

	pidFile := filepath.Join(t.TempDir(), "child.pid")
	cmd := IntegrationJobCommand{
		JobID:              "job-step-stall",
		Kind:               "LANDING_STEP_SHELL",
		WorkDir:            r.work,
		RemoteName:         "origin",
		RefAuthority:       "REMOTE",
		CandidateID:        "cand-stall",
		CandidateRef:       candRef,
		CandidateCommitSha: candSha,
		CandidateTreeSha:   candTree,
		PlanStepID:         "step-stall",
		ShellStep: &IntegrationShellStepSpec{
			Name: "silent hang",
			Command: fmt.Sprintf(
				"echo starting-before-hang; sleep 60 & echo $! > %s; wait",
				shellQuote(pidFile),
			),
		},
		scratchRoot: t.TempDir(),
		// Room for `bash -l` to reach its first echo on a loaded CI machine before the window closes.
		idleOutputTimeout: 1500 * time.Millisecond,
		hardWallCeiling:   10 * time.Second,
	}

	started := time.Now()
	res := runIntegrationJob(cmd, silent)
	elapsed := time.Since(started)

	if res.State != "CHECK_FAILED" || res.ErrorCode != stepOutputStalledCode {
		t.Fatalf("result = %s/%s %s %v, want CHECK_FAILED/%s", res.State, res.Phase, res.ErrorCode, res.ErrorDetail, stepOutputStalledCode)
	}
	if len(res.Checks) != 1 || !res.Checks[0].TimedOut || res.Checks[0].ExitCode != nil {
		t.Fatalf("checks = %+v, want TimedOut=true and ExitCode=nil", res.Checks)
	}
	if !strings.Contains(res.Checks[0].OutputTail, "starting-before-hang") {
		t.Fatalf("output tail missing pre-stall output: %q", res.Checks[0].OutputTail)
	}
	if elapsed > 5*time.Second {
		t.Fatalf("idle kill took %s, expected ~1.5s", elapsed)
	}

	// Verify the spawned child process in the process group was killed (reaped ESRCH or zombie Z
	// in PID namespaces whose PID 1 does not reap orphans immediately).
	child := waitForPID(t, pidFile)
	if !processKilledOrZombie(child) {
		t.Fatalf("child pid %d survived idle-output process-group kill", child)
	}
}

// TestIntegrateCandidateLandPushAsMeTokenRetirement verifies PUSH_AS_ME executes with the owner
// token past the synchronous PUSH boundary, retires the token immediately after the push attempt,
// and records PushedAs=OWNER + BypassedRules.
func TestIntegrateCandidateLandPushAsMeTokenRetirement(t *testing.T) {
	fx := newPushAsMeFixture(t)
	fx.githubAnswersMain(t, bypassWords, "0")

	// Create candidate commit and push holding ref using the fixture's worktree.
	mustRun(t, fx.work, "git", "checkout", "-q", "-b", "cand-push-as-me")
	if err := os.WriteFile(filepath.Join(fx.work, "pam.txt"), []byte("push as me\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustRun(t, fx.work, "git", "add", ".")
	mustRun(t, fx.work, "git", "commit", "--quiet", "-m", "push as me candidate")
	candSha := strings.TrimSpace(mustGit(t, fx.work, "rev-parse", "HEAD"))
	candTree := strings.TrimSpace(mustGit(t, fx.work, "rev-parse", candSha+"^{tree}"))
	candRef := "refs/heads/orbit/candidate/cand-pam"
	mustRun(t, fx.work, "git", "push", "--quiet", "origin", candSha+":"+candRef)
	mustRun(t, fx.work, "git", "checkout", "-q", "main")

	cmd := IntegrationJobCommand{
		JobID:              "job-land-pam",
		Kind:               "LAND_CANDIDATE",
		ClaimGeneration:    "1",
		LeaseOwner:         pushAsMeLease,
		WorkDir:            fx.work,
		RemoteName:         "origin",
		RefAuthority:       "REMOTE",
		UpstreamRef:        "refs/heads/main",
		TargetRef:          "refs/heads/main",
		LandVia:            landViaPushAsMe,
		LandingRef:         "refs/heads/orbit/land/cand-pam",
		ReportBeforePush:   true,
		CandidateID:        "cand-pam",
		CandidateRef:       candRef,
		CandidateCommitSha: candSha,
		CandidateTreeSha:   candTree,
		scratchRoot:        t.TempDir(),
	}
	res := runIntegrationJobUntilWithProgress(context.Background(), cmd, silent, fx.sender(nil))
	if res.State != "LANDED" || res.PushedAs != pushedAsOwner {
		t.Fatalf("result = %s/%s pushedAs=%q err=%s %v, want LANDED pushedAs=OWNER",
			res.State, res.Phase, res.PushedAs, res.ErrorCode, res.ErrorDetail)
	}
	if len(res.BypassedRules) != 2 {
		t.Fatalf("bypassedRules = %v, want 2 bypassed rules", res.BypassedRules)
	}
	checkTokenStaysInThePush(t, fx)
	// Verify retireOwnerCredential clears password and pointer cleanly.
	cred := &orbitGitCredential{Password: "secret-token"}
	prog := &integrationProgress{owner: cred}
	retireOwnerCredential(cred, prog)
	if cred.Password != "" || prog.owner != nil {
		t.Fatalf("retireOwnerCredential did not wipe token: cred=%+v prog.owner=%+v", cred, prog.owner)
	}
}

// processKilledOrZombie reports whether pid has exited: either gone (ESRCH) or a zombie/dead entry
// in /proc/<pid>/stat (which happens inside un-reaped PID namespaces even after SIGKILL).
func processKilledOrZombie(pid int) bool {
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if err := syscall.Kill(pid, 0); errors.Is(err, syscall.ESRCH) {
			return true
		}
		if raw, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid)); err == nil {
			s := string(raw)
			if idx := strings.LastIndex(s, ")"); idx >= 0 && idx+2 < len(s) {
				state := s[idx+2]
				if state == 'Z' || state == 'X' || state == 'x' {
					return true
				}
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	return false
}
