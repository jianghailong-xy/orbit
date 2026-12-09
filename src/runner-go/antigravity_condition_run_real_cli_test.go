//go:build linux || darwin

package main

import (
	"strings"
	"testing"
)

// A condition run on the installed Antigravity CLI (condition_run_engines_real_cli_test.go): the runner's own session
// process (runAntigravitySessionProcess: its argv, settings and Orbit's approval hook) with the claim's mode, lists and
// flags, against the scripted Gemini endpoint (newAgyContract). The scripted model runs the listed command, the
// unlisted one and `ls`, then reports through Orbit's schedule_run_report.
func driveAgyConditionRun(t *testing.T, fixture conditionRunClaimFixture, engine conditionRunEngineFixture, claim conditionRunClaim) conditionRunEngineOutcome {
	t.Helper()
	c := newAgyContract(t)
	door := newConditionRunEngineDoor(engine.Door)
	c.front = door.serve
	job := c.job("condition-run-"+strings.ToLower(claim.PermissionMode), claim.PermissionMode)
	job.ScheduleRun = true
	job.Agent.AllowedTools, job.Agent.DisallowedTools = claim.AllowedTools, claim.DisallowedTools
	job.Agent.ScheduledCheckOnly, job.Agent.ConditionRun = claim.ScheduledCheckOnly, claim.ConditionRun
	session := c.start(job)
	run := func(command string) string {
		return agyToolCall("run_command", map[string]interface{}{"CommandLine": command, "Cwd": c.execDir, "WaitMsBeforeAsync": 10000}) + "\n"
	}
	c.send(RunInboxResponse{TurnID: "t1", Kind: "message", Content: "Make the scripted calls.\n" +
		run(fixture.Commands.Granted) + run(fixture.Commands.Unlisted) + run(fixture.Commands.ReadOnly) +
		agyToolCall("call_mcp_tool", map[string]interface{}{"ServerName": "orbit", "ToolName": scheduleRunReportTool, "Arguments": map[string]interface{}{
			"outcome": "CHANGED", "key": "disk-above-90@2026-12-04", "summary": "Disk used 93%. One command was refused and is named here."}}) +
		"\nmock:text Reported."})
	got := c.completion("t1")
	out := conditionRunEngineOutcome{outputs: map[string]string{},
		grantedRan: conditionRunMarkerExists(c.execDir, fixture.Commands.Granted), unlistedRan: conditionRunMarkerExists(c.execDir, fixture.Commands.Unlisted)}
	out.asked, out.reports = door.seen()
	results := map[string]map[string]interface{}{}
	for _, result := range c.eventsOf("t1", evToolResult) {
		results[asString(result["toolUseId"])] = result
	}
	for _, use := range c.eventsOf("t1", evToolUse) {
		key := asString(mapValue(use["input"])["command"])
		if key == "" {
			key = asString(use["name"])
		}
		out.outputs[key] = asString(results[asString(use["id"])]["content"])
		t.Logf("  %s -> %q", key, out.outputs[key])
	}
	for _, e := range c.eventsOf("t1", evError) {
		out.errors = append(out.errors, asString(e["message"]))
	}
	t.Logf("mode %s: turn %s/%s %q; the door was asked %+v; granted ran=%v, unlisted ran=%v, reports=%d, errors %q",
		claim.PermissionMode, got.Status, got.Subtype, got.Error, out.asked, out.grantedRan, out.unlistedRan, len(out.reports), out.errors)
	c.send(RunInboxResponse{TurnID: "end", Kind: "end"})
	session.wait(t)
	return out
}

// At every access level, with what the control plane's claim hands a condition run on Antigravity: every command
// reaches the door through Orbit's hook; the listed one runs with no card, the unlisted one and `ls` are refused and do
// not run, and the run reports.
func TestRealAgyConditionRunIsHeldToItsDiagnosticCommands(t *testing.T) {
	fixture := loadConditionRunClaimFixture(t)
	engine := conditionRunEngineFixtureFor(t, fixture, providerAntigravity)
	for _, level := range conditionRunLevels(providerAntigravity) {
		t.Run(level, func(t *testing.T) {
			out := driveAgyConditionRun(t, fixture, engine, engine.Claims[level])
			assertConditionRunEngineHeld(t, fixture, out)
			assertAskedEveryCommand(t, fixture, out, "Bash")
		})
	}
}

// The workspace the fixture's claims come from always allows every shell command (a whole-shell rule, `Bash`: the
// Antigravity world's workspaceAlwaysAllow in the fixture), which covers the unlisted command. Orbit's hook applies the
// claim's allow list itself, before the door is asked, so the rule would run it unasked: the claim leaves it out, and
// the unlisted command reaches the door and does not run.
func TestRealAgyConditionRunWorkspaceAlwaysAllowDoesNotLetAnUnlistedCommandRun(t *testing.T) {
	fixture := loadConditionRunClaimFixture(t)
	engine := conditionRunEngineFixtureFor(t, fixture, providerAntigravity)
	out := driveAgyConditionRun(t, fixture, engine, engine.Claims["LAND"])
	assertConditionRunEngineHeld(t, fixture, out)
	assertAskedEveryCommand(t, fixture, out, "Bash")
}
