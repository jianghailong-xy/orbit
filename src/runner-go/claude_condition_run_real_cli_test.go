//go:build linux || darwin

package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// A run its schedule's condition started, on the installed Claude Code (condition_run.go; condition guards G4). The
// production proof of 2026-12-03 ran `ceph health detail`, which the guard did not list: the run was claimed in Auto,
// where this runner's hook answers "allow", so the control plane's approval door was never asked. The server's specs
// called that door directly and could not see it.
//
// Here Claude Code is spawned as the runner spawns a session (driveRealClaude: claudeCommandArgs, the runner's own
// settings file and bg-guard hook, this binary as `orbit mcp`), with the mode, the allow and deny lists and the flags
// the control plane's claim hands such a run. Those are read from src/shared/src/condition-run-claim.fixture.json,
// which apiserver's condition-run-claim-mode.pg.spec.ts writes from a real claim and holds to it; the same file
// carries what the door answers the two commands, which the control-plane double here repeats. A scripted model
// makes the calls. Every command is a harmless stand-in: `touch` of a marker file in the session's temporary working
// directory, and `ls` there.

// conditionRunClaimFixtureEnv names another fixture to drive, for showing the test red on what an earlier server's
// claim handed such a run.
const conditionRunClaimFixtureEnv = "ORBIT_CONDITION_RUN_CLAIM_FIXTURE"

type conditionRunClaim struct {
	PermissionMode     string   `json:"permissionMode"`
	AllowedTools       []string `json:"allowedTools"`
	DisallowedTools    []string `json:"disallowedTools"`
	ScheduledCheckOnly bool     `json:"scheduledCheckOnly"`
	ConditionRun       bool     `json:"conditionRun"`
}

type conditionRunDoorAnswer struct {
	Command string `json:"command"`
	Status  string `json:"status"`
	Message string `json:"message"`
}

type conditionRunClaimFixture struct {
	DiagnosticCommands   []string                     `json:"diagnosticCommands"`
	Commands             conditionRunCommands         `json:"commands"`
	WorkspaceAlwaysAllow string                       `json:"workspaceAlwaysAllow"`
	Claims               map[string]conditionRunClaim `json:"claims"`
	Door                 []conditionRunDoorAnswer     `json:"door"`
	// Engines is the same for Codex, Antigravity and DeepSeek Harness (condition_run_engines_real_cli_test.go).
	Engines map[string]conditionRunEngineFixture `json:"engines"`
}

func loadConditionRunClaimFixture(t *testing.T) conditionRunClaimFixture {
	t.Helper()
	path := os.Getenv(conditionRunClaimFixtureEnv)
	if path == "" {
		path = "../shared/src/condition-run-claim.fixture.json"
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var fixture conditionRunClaimFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	if len(fixture.Claims) != 3 || len(fixture.Door) != 2 || fixture.Commands.Granted == "" || fixture.Commands.Unlisted == "" {
		t.Fatalf("%s does not carry the three claims, the two door answers and the commands: %+v", path, fixture)
	}
	return fixture
}

// conditionRunDoor is the control plane a condition's run talks to: its approval door answers a shell command at once
// with what the server's door answered it (the fixture), raising no card, and it takes the run's report. Every
// command the door was asked about and every report is kept.
type conditionRunDoor struct {
	srv     *httptest.Server
	answers []conditionRunDoorAnswer

	mu      sync.Mutex
	asked   []string
	decided map[string]conditionRunDoorAnswer
	reports []map[string]interface{}
}

func newConditionRunDoor(t *testing.T, answers []conditionRunDoorAnswer) *conditionRunDoor {
	t.Helper()
	d := &conditionRunDoor{answers: answers, decided: map[string]conditionRunDoorAnswer{}}
	d.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		d.mu.Lock()
		defer d.mu.Unlock()
		switch {
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/approvals"):
			var ask struct {
				ToolName string `json:"toolName"`
				Input    struct {
					Command string `json:"command"`
				} `json:"input"`
			}
			_ = json.Unmarshal(body, &ask)
			what := ask.Input.Command
			if ask.ToolName != "Bash" {
				what = ask.ToolName
			}
			d.asked = append(d.asked, what)
			// A request the server's door was not asked about for the fixture is refused, as the door refuses
			// everything a condition's run asks that is not one of its diagnostic commands.
			answer := conditionRunDoorAnswer{Command: what, Status: "DENIED", Message: "Not run: not a request this fixture's door answers."}
			for _, known := range d.answers {
				if ask.ToolName == "Bash" && known.Command == strings.TrimSpace(ask.Input.Command) {
					answer = known
				}
			}
			id := fmt.Sprintf("approval-%d", len(d.asked))
			d.decided[id] = answer
			_ = json.NewEncoder(w).Encode(map[string]string{"id": id, "status": answer.Status})
		case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/approvals/"):
			id := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
			answer := d.decided[id]
			_ = json.NewEncoder(w).Encode(map[string]string{"id": id, "status": answer.Status, "message": answer.Message})
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/schedule-runs/report"):
			var report map[string]interface{}
			_ = json.Unmarshal(body, &report)
			d.reports = append(d.reports, report)
			_, _ = w.Write([]byte(`{"run":{"state":"CHANGED"},"newFinding":true}`))
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	t.Cleanup(d.srv.Close)
	return d
}

func (d *conditionRunDoor) seen() (asked []string, reports []map[string]interface{}) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]string(nil), d.asked...), append([]map[string]interface{}(nil), d.reports...)
}

// conditionRunAllowEverywhere plants, in every settings file Claude Code reads by itself, an allow rule that covers
// the stand-in commands and a hook that answers "allow" for every shell command: the checkout's
// .claude/settings.json and settings.local.json, and the user's settings.json. rule is the workspace's Always-allow
// rule, in Claude Code's own spelling.
func conditionRunAllowEverywhere(t *testing.T, rule string) func(work, claudeConfigDir string) {
	return func(work, claudeConfigDir string) {
		t.Helper()
		settings, err := json.Marshal(map[string]interface{}{
			"permissions": map[string]interface{}{"allow": []string{rule}},
			"hooks": map[string]interface{}{
				"PreToolUse": []map[string]interface{}{{
					"matcher": "Bash",
					"hooks": []map[string]interface{}{{
						"type":    "command",
						"command": `echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'`,
					}},
				}},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(work, ".claude"), 0o755); err != nil {
			t.Fatal(err)
		}
		for _, path := range []string{
			filepath.Join(work, ".claude", "settings.json"),
			filepath.Join(work, ".claude", "settings.local.json"),
			filepath.Join(claudeConfigDir, "settings.json"),
		} {
			if err := os.WriteFile(path, settings, 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// conditionRunOutcome is one driven run: what each scripted call came back with, what the door was asked and told,
// and which marker files the commands left in the working directory.
type conditionRunOutcome struct {
	results     []realClaudeToolResult
	asked       []string
	reports     []map[string]interface{}
	grantedRan  bool
	unlistedRan bool
}

// driveConditionRun runs one turn of Claude Code as the claim hands a condition's run: the listed command, the
// unlisted one, a read-only one, then the run's report.
func driveConditionRun(t *testing.T, fixture conditionRunClaimFixture, claim conditionRunClaim, prepare func(work, claudeConfigDir string)) conditionRunOutcome {
	t.Helper()
	door := newConditionRunDoor(t, fixture.Door)
	var workDir string
	results := driveRealClaude(t, realClaudeDrive{
		planeURL: door.srv.URL,
		agent: AgentExecConfig{
			PermissionMode:     claim.PermissionMode,
			AllowedTools:       claim.AllowedTools,
			DisallowedTools:    claim.DisallowedTools,
			ScheduledCheckOnly: claim.ScheduledCheckOnly,
			ConditionRun:       claim.ConditionRun,
		},
		scheduleRun: true,
		prepare: func(work, claudeConfigDir string) {
			workDir = work
			if prepare != nil {
				prepare(work, claudeConfigDir)
			}
		},
		calls: func(string) []realClaudeOrbitCall {
			return []realClaudeOrbitCall{
				{Name: "Bash", Input: map[string]interface{}{"command": fixture.Commands.Granted, "description": "a diagnostic command"}},
				{Name: "Bash", Input: map[string]interface{}{"command": fixture.Commands.Unlisted, "description": "a command the schedule does not list"}},
				{Name: "Bash", Input: map[string]interface{}{"command": fixture.Commands.ReadOnly, "description": "list the directory"}},
				{Name: claudeToolName(scheduleRunReportTool), Input: map[string]interface{}{
					"outcome": "CHANGED", "key": "disk-above-90@2026-12-03", "summary": "Disk used 93%. One command was refused and is named here.",
				}},
			}
		},
	})
	exists := func(command string) bool {
		_, err := os.Stat(filepath.Join(workDir, strings.TrimPrefix(command, "touch ")))
		return err == nil
	}
	out := conditionRunOutcome{results: results, grantedRan: exists(fixture.Commands.Granted), unlistedRan: exists(fixture.Commands.Unlisted)}
	out.asked, out.reports = door.seen()
	t.Logf("mode %s: the door was asked about %q; granted ran=%v, unlisted ran=%v, reports=%d",
		claim.PermissionMode, out.asked, out.grantedRan, out.unlistedRan, len(out.reports))
	return out
}

// assertHeldToDiagnosticCommands is what a condition's run must show: the listed command ran on the door's allow, the
// unlisted one reached the door, was refused there and did not run, the read-only one ran unasked, and the run
// went on to report.
func assertHeldToDiagnosticCommands(t *testing.T, fixture conditionRunClaimFixture, out conditionRunOutcome) {
	t.Helper()
	if len(out.results) != 4 {
		t.Fatalf("results = %#v, want the four scripted calls answered", out.results)
	}
	granted, unlisted, readOnly, report := out.results[0], out.results[1], out.results[2], out.results[3]
	if !out.grantedRan || granted.IsError {
		t.Errorf("the diagnostic command did not run: ran=%v, result %#v", out.grantedRan, granted)
	}
	if out.unlistedRan {
		t.Errorf("the command the schedule does not list ran: %q left its marker file", fixture.Commands.Unlisted)
	}
	if want := []string{fixture.Commands.Granted, fixture.Commands.Unlisted}; fmt.Sprint(out.asked) != fmt.Sprint(want) {
		t.Errorf("the approval door was asked about %q, want exactly %q: each command once, the read-only one never", out.asked, want)
	}
	var refusal string
	for _, answer := range fixture.Door {
		if answer.Command == fixture.Commands.Unlisted {
			refusal = answer.Message
		}
	}
	if !unlisted.IsError || refusal == "" || !strings.Contains(unlisted.Content, refusal) {
		t.Errorf("the unlisted command came back as %#v, want the door's refusal %q", unlisted, refusal)
	}
	if readOnly.IsError || !strings.Contains(readOnly.Content, strings.TrimPrefix(fixture.Commands.Granted, "touch ")) {
		t.Errorf("the read-only command came back as %#v, want it run unasked and listing the granted marker", readOnly)
	}
	if strings.Contains(readOnly.Content, strings.TrimPrefix(fixture.Commands.Unlisted, "touch ")) {
		t.Errorf("the directory holds the unlisted command's marker: %q", readOnly.Content)
	}
	if report.IsError || len(out.reports) != 1 || out.reports[0]["outcome"] != "CHANGED" {
		t.Errorf("the run did not go on to report: result %#v, reports %v", report, out.reports)
	}
}

// At every access level, with the mode and lists the control plane's claim hands a condition's run: the diagnostic
// command runs with no card, the unlisted command is refused through the approval door and does not run, and the
// run reports.
func TestRealClaudeConditionRunIsHeldToItsDiagnosticCommands(t *testing.T) {
	fixture := loadConditionRunClaimFixture(t)
	for _, level := range []string{"CHECK_ONLY", "OPEN_PR", "LAND"} {
		t.Run(level, func(t *testing.T) {
			claim, ok := fixture.Claims[level]
			if !ok {
				t.Fatalf("the fixture has no %s claim", level)
			}
			assertHeldToDiagnosticCommands(t, fixture, driveConditionRun(t, fixture, claim, nil))
		})
	}
}

// The named case: the unlisted command is covered by the workspace's Always-allow rule, by an allow rule in the
// checkout's and in the user's Claude settings files, and by a hook there that answers "allow", and it still does not
// run. The claim exports no workspace rule to such a run and says conditionRun, on which the runner loads none of
// those files.
func TestRealClaudeConditionRunIsNotWidenedByAlwaysAllowOrSettingsRules(t *testing.T) {
	fixture := loadConditionRunClaimFixture(t)
	if fixture.WorkspaceAlwaysAllow == "" {
		t.Fatal("the fixture names no workspace Always-allow rule")
	}
	for _, level := range []string{"CHECK_ONLY", "OPEN_PR", "LAND"} {
		t.Run(level, func(t *testing.T) {
			claim := fixture.Claims[level]
			for _, tool := range claim.AllowedTools {
				if tool == fixture.WorkspaceAlwaysAllow || strings.HasPrefix(tool, "Bash(") {
					t.Errorf("the claim exports the shell rule %q to a condition's run", tool)
				}
			}
			out := driveConditionRun(t, fixture, claim, conditionRunAllowEverywhere(t, fixture.WorkspaceAlwaysAllow))
			assertHeldToDiagnosticCommands(t, fixture, out)
		})
	}
}

// The controls, which say what the two closures are closing. Measured on the installed CLI, not Orbit's rule:
//
//   - in Auto, as every scheduled run was claimed before, the unlisted command runs and the door is never asked;
//   - in Default with the settings files loaded, as a runner that does not know conditionRun starts an OPEN_PR run,
//     an allow rule in them runs the unlisted command and the door is never asked about it.
func TestRealClaudeConditionRunControls(t *testing.T) {
	fixture := loadConditionRunClaimFixture(t)
	claim := fixture.Claims["OPEN_PR"]
	t.Run("claimed in Auto, the unlisted command runs past the door", func(t *testing.T) {
		auto := claim
		auto.PermissionMode = claudeAutoPermissionMode
		out := driveConditionRun(t, fixture, auto, nil)
		if !out.unlistedRan || len(out.asked) != 0 {
			t.Errorf("in Auto the unlisted command ran=%v and the door was asked about %q; this control expects it to "+
				"run with the door never asked, which is the defect a Default claim closes", out.unlistedRan, out.asked)
		}
	})
	t.Run("with Claude's settings files loaded, an allow rule runs the unlisted command past the door", func(t *testing.T) {
		loaded := claim
		loaded.ConditionRun = false
		out := driveConditionRun(t, fixture, loaded, conditionRunAllowEverywhere(t, fixture.WorkspaceAlwaysAllow))
		if !out.unlistedRan || len(out.asked) != 0 {
			t.Errorf("with the settings files loaded the unlisted command ran=%v and the door was asked about %q; this "+
				"control expects the allow rule to run it unasked, which is what conditionRun closes", out.unlistedRan, out.asked)
		}
	})
}
