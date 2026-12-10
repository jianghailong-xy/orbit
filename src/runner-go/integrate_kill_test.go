package main

import (
	"testing"
	"time"
)

func TestIntegrationCheckKilledByDirectSIGKILL(t *testing.T) {
	r := newIntegrationRepo(t)
	r.checkoutNew("project/demo", "main")
	r.push("project/demo")
	r.checkoutNew("task/sigkill", "project/demo")
	r.write("work.txt", "hello\n")
	r.commit("task work")

	cmd := r.command("task/sigkill", "project/demo", IntegrationCheckSpec{
		Name:             "LANDING_CHECK",
		Command:          "kill -9 $$",
		ExpectedExitCode: 0,
		TimeoutSeconds:   30,
	})
	res := runIntegrationJob(cmd, func(string, *IntegrationUpstreamMoved) {})
	if res.State != "ERROR" || res.Phase != "CHECK" || res.ErrorCode != integrationCheckKilledCode {
		t.Fatalf("got state=%q phase=%q errorCode=%q detail=%v; want ERROR/CHECK/CHECK_KILLED",
			res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
	}
	if res.BaselineRed {
		t.Fatalf("killed check must never set BaselineRed")
	}
	if len(res.Checks) != 1 {
		t.Fatalf("expected 1 check result (no baseline run after combined kill), got %d", len(res.Checks))
	}
	if !res.Checks[0].Killed {
		t.Fatalf("expected check result Killed=true")
	}
	if res.Checks[0].ExitCode != nil {
		t.Fatalf("expected direct SIGKILL ExitCode=nil, got %d", *res.Checks[0].ExitCode)
	}
	if res.ErrorDetail["scope"] != "COMBINED" {
		t.Fatalf("expected scope=COMBINED, got %v", res.ErrorDetail["scope"])
	}
}

func TestIntegrationCheckKilledChildExit137(t *testing.T) {
	r := newIntegrationRepo(t)
	r.checkoutNew("project/demo", "main")
	r.push("project/demo")
	r.checkoutNew("task/exit137", "project/demo")
	r.write("work.txt", "hello\n")
	r.commit("task work")

	cmd := r.command("task/exit137", "project/demo", IntegrationCheckSpec{
		Name:             "LANDING_CHECK",
		Command:          "sh -c 'kill -9 $$'; rc=$?; exit $rc",
		ExpectedExitCode: 0,
		TimeoutSeconds:   30,
	})
	res := runIntegrationJob(cmd, func(string, *IntegrationUpstreamMoved) {})
	if res.State != "ERROR" || res.Phase != "CHECK" || res.ErrorCode != integrationCheckKilledCode {
		t.Fatalf("got state=%q phase=%q errorCode=%q detail=%v; want ERROR/CHECK/CHECK_KILLED",
			res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
	}
	if res.BaselineRed {
		t.Fatalf("exit 137 check must never set BaselineRed")
	}
	if len(res.Checks) != 1 || !res.Checks[0].Killed {
		t.Fatalf("expected 1 killed check result, got %+v", res.Checks)
	}
	if res.Checks[0].ExitCode == nil || *res.Checks[0].ExitCode != 137 {
		t.Fatalf("expected ExitCode=137, got %v", res.Checks[0].ExitCode)
	}
}

func TestIntegrationCheckOrdinaryExit1RemainsCheckFailed(t *testing.T) {
	r := newIntegrationRepo(t)
	r.checkoutNew("project/demo", "main")
	r.push("project/demo")
	r.checkoutNew("task/exit1", "project/demo")
	r.write("fail.flag", "1\n")
	r.commit("task introduces failure")

	// Fails only when fail.flag exists (so combined fails exit 1, baseline passes exit 0).
	cmd := r.command("task/exit1", "project/demo", IntegrationCheckSpec{
		Name:             "LANDING_CHECK",
		Command:          "test ! -f fail.flag",
		ExpectedExitCode: 0,
		TimeoutSeconds:   30,
	})
	res := runIntegrationJob(cmd, func(string, *IntegrationUpstreamMoved) {})
	if res.State != "CHECK_FAILED" || res.ErrorCode != "" {
		t.Fatalf("got state=%q errorCode=%q; want CHECK_FAILED with empty errorCode", res.State, res.ErrorCode)
	}
	if res.BaselineRed {
		t.Fatalf("expected BaselineRed=false when baseline passes")
	}
	if len(res.Checks) != 2 || res.Checks[0].Killed || res.Checks[1].Killed {
		t.Fatalf("expected 2 non-killed checks, got %+v", res.Checks)
	}
}

func TestIntegrationBaselineCheckKilledNeverSetsBaselineRed(t *testing.T) {
	r := newIntegrationRepo(t)
	r.checkoutNew("project/demo", "main")
	r.push("project/demo")
	r.checkoutNew("task/baseline-killed", "project/demo")
	r.write("task.flag", "1\n")
	r.commit("task work")

	// Combined tree has task.flag -> exits 1 on its own; baseline tree lacks task.flag -> killed by SIGKILL (exit 137).
	cmd := r.command("task/baseline-killed", "project/demo", IntegrationCheckSpec{
		Name:             "LANDING_CHECK",
		Command:          "if [ -f task.flag ]; then exit 1; else sh -c 'kill -9 $$'; fi",
		ExpectedExitCode: 0,
		TimeoutSeconds:   30,
	})
	res := runIntegrationJob(cmd, func(string, *IntegrationUpstreamMoved) {})
	if res.State != "ERROR" || res.Phase != "CHECK" || res.ErrorCode != integrationCheckKilledCode {
		t.Fatalf("got state=%q phase=%q errorCode=%q detail=%v; want ERROR/CHECK/CHECK_KILLED",
			res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
	}
	if res.BaselineRed {
		t.Fatalf("a killed baseline check must never set BaselineRed=true")
	}
	if len(res.Checks) != 2 {
		t.Fatalf("expected 2 check records (combined + baseline), got %d", len(res.Checks))
	}
	if res.Checks[0].Killed {
		t.Fatalf("combined check exited 1, should not be marked killed")
	}
	if res.Checks[1].Scope != "BASELINE" || !res.Checks[1].Killed {
		t.Fatalf("expected baseline check Scope=BASELINE Killed=true, got %+v", res.Checks[1])
	}
	if res.ErrorDetail["scope"] != "BASELINE" {
		t.Fatalf("expected ErrorDetail.scope=BASELINE, got %v", res.ErrorDetail["scope"])
	}
}

func TestIntegrationCheckCgroupOOMDetectedOnNonZeroExit(t *testing.T) {
	// Not parallel: swaps package-level OOM reader hooks.
	origCgroup := readIntegrationCgroupOOMKills
	origKernel := findIntegrationKernelLogOOMKill
	t.Cleanup(func() {
		readIntegrationCgroupOOMKills = origCgroup
		findIntegrationKernelLogOOMKill = origKernel
	})
	var calls int
	readIntegrationCgroupOOMKills = func() (uint64, bool) {
		calls++
		if calls == 1 {
			return 3, true
		}
		return 4, true
	}
	findIntegrationKernelLogOOMKill = func(time.Time, map[int]struct{}) (int, string, bool) {
		return 0, "", false
	}

	r := newIntegrationRepo(t)
	r.checkoutNew("project/demo", "main")
	r.push("project/demo")
	r.checkoutNew("task/cgroup-oom", "project/demo")
	r.write("work.txt", "hello\n")
	r.commit("task work")

	// Wrapper caught child SIGKILL and exited 1, while cgroup memory.events oom_kill rose from 3 to 4.
	cmd := r.command("task/cgroup-oom", "project/demo", IntegrationCheckSpec{
		Name:             "LANDING_CHECK",
		Command:          "exit 1",
		ExpectedExitCode: 0,
		TimeoutSeconds:   30,
	})
	res := runIntegrationJob(cmd, func(string, *IntegrationUpstreamMoved) {})
	if res.State != "ERROR" || res.ErrorCode != integrationCheckKilledCode {
		t.Fatalf("got state=%q errorCode=%q; want ERROR/CHECK_KILLED", res.State, res.ErrorCode)
	}
	if res.BaselineRed {
		t.Fatalf("OOM-killed check must not set BaselineRed")
	}
	if res.ErrorDetail["oom"] != true {
		t.Fatalf("expected ErrorDetail.oom=true, got %v", res.ErrorDetail)
	}
}

func TestIntegrationCheckKernelLogOOMDetectedOnNonZeroExit(t *testing.T) {
	origCgroup := readIntegrationCgroupOOMKills
	origKernel := findIntegrationKernelLogOOMKill
	t.Cleanup(func() {
		readIntegrationCgroupOOMKills = origCgroup
		findIntegrationKernelLogOOMKill = origKernel
	})
	readIntegrationCgroupOOMKills = func() (uint64, bool) { return 0, false }
	findIntegrationKernelLogOOMKill = func(_ time.Time, pids map[int]struct{}) (int, string, bool) {
		if len(pids) == 0 {
			t.Errorf("expected tracked process tree PIDs to be non-empty")
		}
		for pid := range pids {
			return pid, "tsc", true
		}
		return 0, "", false
	}

	r := newIntegrationRepo(t)
	r.checkoutNew("project/demo", "main")
	r.push("project/demo")
	r.checkoutNew("task/kernel-oom", "project/demo")
	r.write("work.txt", "hello\n")
	r.commit("task work")

	cmd := r.command("task/kernel-oom", "project/demo", IntegrationCheckSpec{
		Name:             "LANDING_CHECK",
		Command:          "exit 1",
		ExpectedExitCode: 0,
		TimeoutSeconds:   30,
	})
	res := runIntegrationJob(cmd, func(string, *IntegrationUpstreamMoved) {})
	if res.State != "ERROR" || res.ErrorCode != integrationCheckKilledCode {
		t.Fatalf("got state=%q errorCode=%q; want ERROR/CHECK_KILLED", res.State, res.ErrorCode)
	}
	if res.ErrorDetail["oom"] != true || res.ErrorDetail["victimName"] != "tsc" {
		t.Fatalf("expected kernel OOM detail with victimName=tsc, got %v", res.ErrorDetail)
	}
}

func TestIntegrationCheckTimeoutStaysCheckFailedNotKilled(t *testing.T) {
	r := newIntegrationRepo(t)
	r.checkoutNew("project/demo", "main")
	r.push("project/demo")
	r.checkoutNew("task/timeout", "project/demo")
	r.write("work.txt", "hello\n")
	r.commit("task work")

	cmd := r.command("task/timeout", "project/demo", IntegrationCheckSpec{
		Name:             "LANDING_CHECK",
		Command:          "sleep 10",
		ExpectedExitCode: 0,
		TimeoutSeconds:   1,
	})
	res := runIntegrationJob(cmd, func(string, *IntegrationUpstreamMoved) {})
	if res.State != "CHECK_FAILED" || res.ErrorCode != "" {
		t.Fatalf("got state=%q errorCode=%q; want CHECK_FAILED with empty errorCode", res.State, res.ErrorCode)
	}
	if len(res.Checks) != 1 || !res.Checks[0].TimedOut || res.Checks[0].Killed {
		t.Fatalf("expected TimedOut=true Killed=false, got %+v", res.Checks)
	}
}

func TestPromotionCheckKilledReportsCheckKilled(t *testing.T) {
	r := newIntegrationRepo(t)
	r.checkoutNew("project/demo", "main")
	r.write("work.txt", "hello\n")
	sourceSha := r.commit("project work")
	r.push("project/demo")

	cmd := IntegrationJobCommand{
		JobID:               "promo-kill",
		Kind:                "CHECK_PROMOTION",
		WorkDir:             r.work,
		RemoteName:          "origin",
		RefAuthority:        "REMOTE",
		TargetRef:           "refs/heads/main",
		UpstreamRef:         "refs/heads/main",
		SourceRef:           "refs/heads/project/demo",
		SourceSha:           sourceSha,
		PromotionSourceKind: "PROJECT_BRANCH",
		Checks: []IntegrationCheckSpec{{
			Name:             "MERGE_CHECK",
			Command:          "sh -c 'kill -9 $$'",
			ExpectedExitCode: 0,
			TimeoutSeconds:   30,
		}},
		scratchRoot: r.scratch,
	}
	res := runIntegrationJob(cmd, func(string, *IntegrationUpstreamMoved) {})
	if res.State != "ERROR" || res.Phase != "CHECK" || res.ErrorCode != integrationCheckKilledCode {
		t.Fatalf("got state=%q phase=%q errorCode=%q; want ERROR/CHECK/CHECK_KILLED",
			res.State, res.Phase, res.ErrorCode)
	}
	if res.BaselineRed {
		t.Fatalf("expected BaselineRed=false")
	}
}
