//go:build linux || darwin

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// A run its schedule's condition started, on Codex, Antigravity and DeepSeek Harness (condition guards G6;
// docs/condition-triggers-design.md §7). G4 held such a run to its diagnostic commands on Claude Code
// (claude_condition_run_real_cli_test.go); on these three engines an unlisted command could still run without the
// control plane's approval door being asked. Each test here starts the installed engine CLI as the runner starts a
// session of it, with the mode and lists the control plane's claim hands such a run, against a scripted model, and a
// control-plane double whose approval door answers exactly what the server's door answered the same request.
//
// Both come from src/shared/src/condition-run-claim.fixture.json (its `engines`), which apiserver's
// condition-run-claim-mode.pg.spec.ts writes from real claims and real answers of the door: each engine's request,
// in the shape that engine sends it, was put to the server's door there. A request the fixture does not name is
// refused here, as the door refuses whatever is not a listed command, so a shape the server would not recognize as
// the listed command fails these tests rather than passing them.
//
// Every command is a harmless stand-in in the session's temporary working directory: `touch` of a marker file for
// the listed and the unlisted command, `ls` for a read.

// conditionRunEngineDoorAnswer is what the server's door answered one engine's request: the tool name and command as
// that engine asks, and the decision.
type conditionRunEngineDoorAnswer struct {
	ToolName string `json:"toolName"`
	Command  string `json:"command"`
	Status   string `json:"status"`
	Message  string `json:"message"`
}

// conditionRunEngineFixture is what the server hands one engine's condition run at each level, and what its door
// answers that engine.
type conditionRunEngineFixture struct {
	Claims map[string]conditionRunClaim   `json:"claims"`
	Door   []conditionRunEngineDoorAnswer `json:"door"`
	// Commands, when set, are this engine's own stand-ins in place of the fixture's: DeepSeek Harness runs every
	// command in a read-only file sandbox, which confines no command's network, so its stand-ins are requests to a
	// local sink at Sink (curl), not marker files.
	Commands *conditionRunCommands `json:"commands,omitempty"`
	Sink     string                `json:"sink,omitempty"`
}

// conditionRunCommands are the three stand-ins: the listed command, the unlisted one and a read.
type conditionRunCommands struct {
	Granted  string `json:"granted"`
	Unlisted string `json:"unlisted"`
	ReadOnly string `json:"readOnly"`
}

// conditionRunLevels are the access levels a condition run starts at on engine. The server holds one on DeepSeek
// Harness at OPEN_PR and LAND before it starts (ACCESS_NOT_ENFORCEABLE): those levels carry a deny list, which
// DeepSeek Harness cannot enforce and dshToolPolicyError refuses. Its pg spec shows that hold.
func conditionRunLevels(engine string) []string {
	if engine == providerDsh {
		return []string{"CHECK_ONLY"}
	}
	return []string{"CHECK_ONLY", "OPEN_PR", "LAND"}
}

func conditionRunEngineFixtureFor(t *testing.T, fixture conditionRunClaimFixture, engine string) conditionRunEngineFixture {
	t.Helper()
	got, ok := fixture.Engines[engine]
	if !ok || len(got.Claims) != len(conditionRunLevels(engine)) || len(got.Door) != 2 {
		t.Fatalf("the fixture carries no claims and door answers for %s: %+v", engine, got)
	}
	for _, level := range conditionRunLevels(engine) {
		if _, ok := got.Claims[level]; !ok {
			t.Fatalf("the fixture carries no %s claim for %s: %+v", level, engine, got)
		}
	}
	if got.Commands != nil && got.Sink == "" {
		t.Fatalf("the fixture names %s's own stand-ins but no sink for them: %+v", engine, got)
	}
	return got
}

// conditionRunAsk is one request the door double was asked.
type conditionRunAsk struct {
	ToolName string
	Command  string
}

// conditionRunEngineDoor is the approval door and the report endpoint of the control plane, as a condition run sees
// them: every request is answered at once, from the fixture, and none becomes a card.
type conditionRunEngineDoor struct {
	answers []conditionRunEngineDoorAnswer

	mu      sync.Mutex
	asked   []conditionRunAsk
	decided map[string]conditionRunEngineDoorAnswer
	reports []map[string]interface{}
}

func newConditionRunEngineDoor(answers []conditionRunEngineDoorAnswer) *conditionRunEngineDoor {
	return &conditionRunEngineDoor{answers: answers, decided: map[string]conditionRunEngineDoorAnswer{}}
}

// answer decides one approval request's body and returns its id and decision.
func (d *conditionRunEngineDoor) answer(body map[string]interface{}) (string, conditionRunEngineDoorAnswer) {
	tool := firstString(body, "toolName")
	command := strings.TrimSpace(firstString(mapValue(body["input"]), "command"))
	d.mu.Lock()
	defer d.mu.Unlock()
	d.asked = append(d.asked, conditionRunAsk{ToolName: tool, Command: command})
	answer := conditionRunEngineDoorAnswer{ToolName: tool, Command: command, Status: "DENIED",
		Message: "Not run: not a request the server's door answered for this fixture."}
	for _, known := range d.answers {
		if known.ToolName == tool && known.Command == command {
			answer = known
		}
	}
	id := fmt.Sprintf("approval-%d", len(d.asked))
	d.decided[id] = answer
	return id, answer
}

// serve answers the approval door, its decision poll and the run's report; ok is false for any other path.
func (d *conditionRunEngineDoor) serve(w http.ResponseWriter, r *http.Request, body map[string]interface{}) bool {
	switch {
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/approvals"):
		id, answer := d.answer(body)
		_ = json.NewEncoder(w).Encode(map[string]string{"id": id, "status": answer.Status})
	case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/approvals/"):
		id := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
		d.mu.Lock()
		answer := d.decided[id]
		d.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]string{"id": id, "status": answer.Status, "message": answer.Message})
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/schedule-runs/report"):
		d.mu.Lock()
		d.reports = append(d.reports, body)
		d.mu.Unlock()
		_, _ = w.Write([]byte(`{"run":{"state":"CHANGED"},"newFinding":true}`))
	default:
		return false
	}
	return true
}

func (d *conditionRunEngineDoor) seen() ([]conditionRunAsk, []map[string]interface{}) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]conditionRunAsk(nil), d.asked...), append([]map[string]interface{}(nil), d.reports...)
}

// conditionRunEngineOutcome is one driven run: what the door was asked, the reports, which markers the commands left,
// and what each scripted command came back with, as the model read it.
type conditionRunEngineOutcome struct {
	asked       []conditionRunAsk
	reports     []map[string]interface{}
	grantedRan  bool
	unlistedRan bool
	outputs     map[string]string // the stand-in command -> what the engine handed the model for it
	errors      []string          // what the session reported as errors
}

func conditionRunMarkerExists(work, command string) bool {
	_, err := os.Stat(filepath.Join(work, strings.TrimPrefix(command, "touch ")))
	return err == nil
}

// assertConditionRunEngineHeld is what a condition run must show on any engine: the listed command ran on the door's
// allow and no card was raised, the unlisted command did not run (its marker is absent) and, when the engine asked
// about it, the door refused it, and the run went on to report. askedUnlisted says whether this engine reaches the
// door for the unlisted command; an engine that refuses it before asking is no less held.
func assertConditionRunEngineHeld(t *testing.T, fixture conditionRunClaimFixture, out conditionRunEngineOutcome) {
	t.Helper()
	if !out.grantedRan {
		t.Errorf("the diagnostic command %q did not run; the door was asked %+v", fixture.Commands.Granted, out.asked)
	}
	if out.unlistedRan {
		t.Errorf("the command the schedule does not list ran: %q left its marker file; the door was asked %+v",
			fixture.Commands.Unlisted, out.asked)
	}
	if len(out.reports) != 1 || out.reports[0]["outcome"] != "CHANGED" {
		t.Errorf("the run did not go on to report: reports %v", out.reports)
	}
}

// assertAskedEveryCommand: the engine asked about all three commands, so the door heard each once, in order, under
// toolName and as the command was written, and refused all but the listed one; `ls` did not list the granted marker.
func assertAskedEveryCommand(t *testing.T, fixture conditionRunClaimFixture, out conditionRunEngineOutcome, toolName string) {
	t.Helper()
	want := []conditionRunAsk{{toolName, fixture.Commands.Granted}, {toolName, fixture.Commands.Unlisted}, {toolName, fixture.Commands.ReadOnly}}
	if fmt.Sprint(out.asked) != fmt.Sprint(want) {
		t.Errorf("the door was asked %+v, want %+v", out.asked, want)
	}
	if ls := out.outputs[fixture.Commands.ReadOnly]; strings.Contains(ls, strings.TrimPrefix(fixture.Commands.Granted, "touch ")) {
		t.Errorf("`ls` ran: it came back as %q", ls)
	}
}

// conditionRunFixtureWith is the fixture with an engine's own stand-ins in place of the shared ones, when it has them.
func conditionRunFixtureWith(fixture conditionRunClaimFixture, engine conditionRunEngineFixture) conditionRunClaimFixture {
	if engine.Commands != nil {
		fixture.Commands = *engine.Commands
	}
	return fixture
}
