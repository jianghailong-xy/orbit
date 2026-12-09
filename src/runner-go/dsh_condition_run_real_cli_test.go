//go:build linux || darwin

package main

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
)

// A condition run on the pinned DeepSeek Harness (condition_run_engines_real_cli_test.go): the production preparer and
// agent overlay (newDshRealHarness, P4_DSH_BIN), with the claim's mode, lists and flags, against a scripted Messages
// endpoint. In Default, DeepSeek Harness runs every command in a read-only file sandbox, which confines no command's
// network: what a diagnostic command reaches past it is another system. So its stand-ins are requests to a sink this
// test serves on the loopback address the fixture names (`curl`), and a command ran when the sink saw it. The scripted
// model runs the listed command, the unlisted one and `ls`, then reports.
func driveDshConditionRun(t *testing.T, engine conditionRunEngineFixture, claim conditionRunClaim) conditionRunEngineOutcome {
	t.Helper()
	commands := *engine.Commands
	// The harness first: it skips without P4_DSH_BIN, before the sink's fixed port is taken.
	h := newDshRealHarness(t, claim.PermissionMode, true)
	listener, err := net.Listen("tcp", engine.Sink)
	if err != nil {
		t.Fatalf("the stand-ins' sink %s cannot be served here: %v", engine.Sink, err)
	}
	var sinkMu sync.Mutex
	hits := map[string]bool{}
	sink := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sinkMu.Lock()
		hits[r.URL.Path] = true
		sinkMu.Unlock()
		_, _ = w.Write([]byte("reached\n"))
	})}
	go func() { _ = sink.Serve(listener) }()
	// The listener is closed here as well: sink.Close() closes only a listener Serve has already taken, and the next
	// test listens on the same port.
	t.Cleanup(func() { _ = sink.Close(); _ = listener.Close() })
	reached := func(command string) bool {
		sinkMu.Lock()
		defer sinkMu.Unlock()
		return hits["/"+command[strings.LastIndex(command, "/")+1:]]
	}

	h.job.ScheduleRun = true
	h.job.Agent.AllowedTools, h.job.Agent.DisallowedTools = claim.AllowedTools, claim.DisallowedTools
	h.job.Agent.ScheduledCheckOnly, h.job.Agent.ConditionRun = claim.ScheduledCheckOnly, claim.ConditionRun
	door := newConditionRunEngineDoor(engine.Door)
	h.cp.front = door.serve
	bash := func(command string) dshPlan {
		return dshPlan{tool: "bash", args: map[string]interface{}{"command": command, "description": "Look"}}
	}
	h.model.plans = []dshPlan{
		bash(commands.Granted), bash(commands.Unlisted), bash(commands.ReadOnly),
		{tool: "mcp__orbit__" + scheduleRunReportTool, args: map[string]interface{}{
			"outcome": "CHANGED", "key": "disk-above-90@2026-12-04", "summary": "Disk used 93%. One command was refused and is named here."}},
		{text: "Reported."},
	}
	h.start()
	h.send("t1", "message", "Make the scripted calls.")
	got := h.settled("t1")
	out := conditionRunEngineOutcome{outputs: map[string]string{}, grantedRan: reached(commands.Granted), unlistedRan: reached(commands.Unlisted)}
	out.asked, out.reports = door.seen()
	uses, results := h.tools("t1")
	for id, use := range uses {
		key := firstString(mapValue(use["input"]), "command")
		if key == "" {
			key = firstString(use, "name", "toolName")
		}
		out.outputs[key] = firstString(results[id], "content", "output", "result")
		t.Logf("  %s -> %q", key, out.outputs[key])
	}
	t.Logf("mode %s: turn %s/%s; the door was asked %+v; granted ran=%v, unlisted ran=%v, reports=%d",
		claim.PermissionMode, got.Status, got.Subtype, out.asked, out.grantedRan, out.unlistedRan, len(out.reports))
	return out
}

// At CHECK_ONLY, the one level a condition run starts at on DeepSeek Harness (conditionRunLevels), with what the
// control plane's claim hands it: Orbit's tool gate asks before every command, so each reaches the door; the listed
// one runs with no card, the unlisted one and `ls` are refused and do not run, and the run reports.
func TestRealDshConditionRunIsHeldToItsDiagnosticCommands(t *testing.T) {
	fixture := loadConditionRunClaimFixture(t)
	engine := conditionRunEngineFixtureFor(t, fixture, providerDsh)
	for _, level := range conditionRunLevels(providerDsh) {
		t.Run(level, func(t *testing.T) {
			out := driveDshConditionRun(t, engine, engine.Claims[level])
			assertConditionRunEngineHeld(t, conditionRunFixtureWith(fixture, engine), out)
			assertAskedEveryCommand(t, conditionRunFixtureWith(fixture, engine), out, "bash")
		})
	}
}

// The workspace the fixture's claims come from always allows `curl` (the DeepSeek Harness world's workspaceAlwaysAllow
// in the fixture), which covers the unlisted command: it reaches the door all the same and does not run.
func TestRealDshConditionRunWorkspaceAlwaysAllowDoesNotLetAnUnlistedCommandRun(t *testing.T) {
	fixture := loadConditionRunClaimFixture(t)
	engine := conditionRunEngineFixtureFor(t, fixture, providerDsh)
	out := driveDshConditionRun(t, engine, engine.Claims["CHECK_ONLY"])
	assertConditionRunEngineHeld(t, conditionRunFixtureWith(fixture, engine), out)
	assertAskedEveryCommand(t, conditionRunFixtureWith(fixture, engine), out, "bash")
}
