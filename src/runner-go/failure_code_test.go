package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

// The codes the runner sends are ones @orbit/shared takes from a runner (RUNNER_FAILURE_CODES): the server ignores any
// other, so a code the runner sends that is not there would silently record the failure unclassified.
func TestRunnerFailureCodesAreSharedRunnerCodes(t *testing.T) {
	source, err := os.ReadFile(filepath.Join("..", "shared", "src", "sessionFailureReason.ts"))
	if err != nil {
		t.Fatal(err)
	}
	block := regexp.MustCompile(`(?s)export const RUNNER_FAILURE_CODES[^=]*= \[(.*?)\];`).FindSubmatch(source)
	if block == nil {
		t.Fatal("sessionFailureReason.ts has no RUNNER_FAILURE_CODES")
	}
	shared := map[string]bool{}
	for _, m := range regexp.MustCompile(`'([A-Z_]+)'`).FindAllSubmatch(block[1], -1) {
		shared[string(m[1])] = true
	}
	for _, code := range []string{
		failureCodeEngineStartTimeout, failureCodeEngineExited, failureCodeEngineNotInstalled,
		failureCodeRunnerTooOld, failureCodeWorkDirUnusable,
	} {
		if !shared[code] {
			t.Errorf("the runner's code %q is not in RUNNER_FAILURE_CODES", code)
		}
	}
}

// failureCode is sent on a FAILED turn and a FAILED finalize only, and left out when the runner decided none; an ERROR
// event carries it only when there is one.
func TestFailureCodeOnTheWire(t *testing.T) {
	encode := func(v interface{}) map[string]interface{} {
		t.Helper()
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		var out map[string]interface{}
		_ = json.Unmarshal(b, &out)
		return out
	}
	failed := encode(TurnCompleteRequest{TurnID: "t", Status: stFailed}.withFailureCode(failureCodeEngineExited))
	if failed["failureCode"] != failureCodeEngineExited {
		t.Fatalf("failed turn = %v", failed)
	}
	if ok := encode(TurnCompleteRequest{TurnID: "t", Status: stSucceeded}.withFailureCode(failureCodeEngineExited)); ok["failureCode"] != nil {
		t.Fatalf("a succeeded turn carried %v", ok)
	}
	if plain := encode(TurnCompleteRequest{TurnID: "t", Status: stFailed}.withFailureCode("")); plain["failureCode"] != nil {
		t.Fatalf("no code was sent as %v", plain)
	}
	if fin := encode(RunFinalizeRequest{Status: stFailed, FailureCode: failureCodeEngineStartTimeout}); fin["failureCode"] != failureCodeEngineStartTimeout {
		t.Fatalf("finalize = %v", fin)
	}
	if bare := encode(RunFinalizeRequest{Status: stFailed}); bare["failureCode"] != nil {
		t.Fatalf("finalize = %v", bare)
	}
	if ev := errorEvent("boom", ""); len(ev) != 1 || ev["message"] != "boom" {
		t.Fatalf("an uncoded ERROR = %v", ev)
	}
	if ev := errorEvent("boom", failureCodeWorkDirUnusable); ev[failureCodeKey] != failureCodeWorkDirUnusable {
		t.Fatalf("a coded ERROR = %v", ev)
	}
}

// A run that ends on a start timeout says whether the engine had produced anything since the last turn ended; any other
// end says nothing, and the control plane re-sends nothing without it.
func TestRunStartAdmission(t *testing.T) {
	if got := runStartAdmission(failureCodeEngineStartTimeout, false); got == nil || !*got {
		t.Errorf("a start timeout with nothing produced = %v, want true", got)
	}
	if got := runStartAdmission(failureCodeEngineStartTimeout, true); got == nil || *got {
		t.Errorf("a start timeout after the engine produced something = %v, want false", got)
	}
	for _, code := range []string{"", failureCodeEngineExited, failureCodeEngineNotInstalled} {
		if got := runStartAdmission(code, false); got != nil {
			t.Errorf("code %q sends admission %v, want none", code, *got)
		}
	}
	for eventType, want := range map[string]bool{
		evAssistant: true, evTextDelta: true, evThinking: true, evToolUse: true, evToolResult: true,
		evUser: false, evUserDelivery: false, evError: false, evTurnEnd: false,
	} {
		if got := engineProduced(eventType); got != want {
			t.Errorf("engineProduced(%q) = %v, want %v", eventType, got, want)
		}
	}
}
