package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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
		failureCodeRunnerTooOld, failureCodeWorkDirUnusable, failureCodeEngineProtocol, failureCodeEngineStartFailed,
		failureCodeEngineStateUnusable, failureCodeApprovalGateLost, failureCodeEventsGivenUp, failureCodeRunnerLinkFailed,
		failureCodeSettingsNotEnforceable, failureCodeConversationNotResumable,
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

// What a run that ended on an engine that did not start says of its message: nothing ran only when none had been handed
// over, and any other end says nothing.
func TestRunStartNothingRan(t *testing.T) {
	for _, code := range []string{failureCodeEngineStartTimeout, failureCodeEngineStartFailed, failureCodeEngineStateUnusable} {
		for _, handed := range []bool{false, true} {
			if got := runStartNothingRan(code, handed); got == nil || *got == handed {
				t.Errorf("%s, handed over %v = %v, want %v", code, handed, got, !handed)
			}
		}
	}
	for _, code := range []string{"", failureCodeEngineExited, failureCodeEngineProtocol, failureCodeEventsGivenUp, failureCodeRunnerLinkFailed,
		failureCodeEngineNotInstalled, failureCodeSettingsNotEnforceable} {
		if got := runStartNothingRan(code, false); got != nil {
			t.Errorf("code %q says %v, want nothing", code, *got)
		}
	}
}

// A turn failed under a code after its prompt was handed over says that something may have run, whatever its admission;
// one with no code, and one that counts no engine turn, are left as they were.
func TestPromptTaken(t *testing.T) {
	admission := true
	req := TurnCompleteRequest{Status: stFailed, NumTurns: 1, Admission: &admission}
	coded := req.withFailureCode(failureCodeEngineExited)
	if got := coded.promptTaken(); got.NothingRan == nil || *got.NothingRan || got.Admission != &admission {
		t.Errorf("a coded failure = %+v, want nothingRan false and its admission kept", got)
	}
	if got := req.promptTaken(); got.NothingRan != nil {
		t.Errorf("a failure with no code says nothingRan %v", *got.NothingRan)
	}
	coded.NumTurns = 0
	if got := coded.promptTaken(); got.NothingRan != nil {
		t.Errorf("a failure that counts no engine turn says nothingRan %v", *got.NothingRan)
	}
}

// A failed handshake is a start that ran out of time, or a broken protocol; what the engine said itself names no code.
func TestHandshakeErrorCode(t *testing.T) {
	refused := errors.New("initialize: authentication required")
	for _, c := range []struct {
		err  error
		want string
	}{
		{fmt.Errorf("initialize: %w", context.DeadlineExceeded), failureCodeEngineStartTimeout},
		{fmt.Errorf("initialize: %w", withErrorCode(failureCodeEngineProtocol, errors.New("bad line"))), failureCodeEngineProtocol},
		{withErrorCode(failureCodeEngineExited, errors.New("exited")), ""},
		{context.Canceled, ""},
		{refused, ""},
	} {
		if got := handshakeErrorCode(c.err); got != c.want {
			t.Errorf("handshakeErrorCode(%v) = %q, want %q", c.err, got, c.want)
		}
	}
	if coded := withErrorCode(failureCodeEngineProtocol, refused); coded.Error() != refused.Error() || !errors.Is(coded, refused) {
		t.Errorf("a coded error reads %q, want the error's own words", coded)
	}
}
