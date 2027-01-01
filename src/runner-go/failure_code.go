package main

import (
	"context"
	"errors"
)

// The codes a runner decides a failure with and sends as `failureCode` on /turn-complete and /finalize (the session
// failure reasons plan, T5). The server derives the failure's class from the code (sessionFailureReason in
// @orbit/shared, whose RUNNER_FAILURE_CODES lists these), so a code is written only by the code that decided the
// failure, never guessed from an engine's words. A failure no code names sends none, and the server records it
// unclassified.
const (
	// The engine did not come up in time: the Codex app-server handshake ran out of time.
	failureCodeEngineStartTimeout = "ENGINE_START_TIMEOUT"
	// The engine process exited under a turn: the Kimi server went away, or a Claude process ended without echoing a
	// message it had been handed.
	failureCodeEngineExited = "ENGINE_EXITED"
	// The engine broke the protocol the runner speaks with it: output that cannot be read, a stop reason or a protocol
	// version Orbit does not know, no answer to a message.
	failureCodeEngineProtocol = "ENGINE_PROTOCOL"
	// The engine's process could not be started.
	failureCodeEngineStartFailed = "ENGINE_START_FAILED"
	// Orbit could not prepare, read or write the private files, state or turn record it keeps for the engine.
	failureCodeEngineStateUnusable = "ENGINE_STATE_UNUSABLE"
	// Antigravity's approval hook was no longer in force, so Orbit stopped it (breakGate).
	failureCodeApprovalGateLost = "APPROVAL_GATE_LOST"
	// The runner gave up sending the session's events (markEventsGivenUp).
	failureCodeEventsGivenUp = "EVENTS_GIVEN_UP"
	// The control plane refused to activate or release the session's inbox generation.
	failureCodeRunnerLinkFailed = "RUNNER_LINK_FAILED"
	// The engine CLI is not installed and could not be installed.
	failureCodeEngineNotInstalled = "ENGINE_NOT_INSTALLED"
	// This runner has no session driver for the session's engine: it must be updated.
	failureCodeRunnerTooOld = "RUNNER_TOO_OLD"
	// The directory the engine has to start in cannot be used (a Drive chat's mount is gone), or its
	// .agents configuration is one Antigravity is not started on (agyRefusalCode).
	failureCodeWorkDirUnusable = "WORK_DIR_UNUSABLE"
	// What this machine holds keeps the session's permission mode from being enforced: a configuration file the engine
	// loads without asking, or a sandbox that does not start. Not a mode or a denylist the engine has no equivalent of:
	// that is the session's to change, and the card of this class sends the person to the machine.
	failureCodeSettingsNotEnforceable = "SETTINGS_NOT_ENFORCEABLE"
	// The conversation could not be carried to the account the session runs on now.
	failureCodeConversationNotResumable = "CONVERSATION_NOT_RESUMABLE"
)

// failureCodeKey is where an ERROR event carries the code it was decided with. The session loop keeps the last ERROR's
// code beside its message, and finalize sends both.
const failureCodeKey = "failureCode"

// failureKindKey is where an ERROR event carries the failure kind (engine_failure.go) of a run refused before any turn:
// no failed turn carries it, so finalize sends this one.
const failureKindKey = "failureKind"

// signedOutEvent is the ERROR event's payload of a run refused because its engine has no credential to run on.
func signedOutEvent(message string) map[string]interface{} {
	return map[string]interface{}{"message": message, failureKindKey: failureCredentialRefused}
}

// startFailureEvent is the ERROR event's payload of a run whose engine would not start or open its conversation. refused
// says the engine itself answered that it has no credential it accepts. The kind goes only with a message that already
// reads as a sign-in failure: the control plane treats those words as one without it, so what it re-sends, replaces or
// blocks stays as it was.
func startFailureEvent(message string, refused bool) map[string]interface{} {
	if refused && isAuthError(message) {
		return signedOutEvent(message)
	}
	return map[string]interface{}{"message": message}
}

// errorEvent is an ERROR event's payload: the message, and the code the failure was decided with when there is one.
func errorEvent(message, code string) map[string]interface{} {
	payload := map[string]interface{}{"message": message}
	if code != "" {
		payload[failureCodeKey] = code
	}
	return payload
}

// codedError is an error whose cause is known where it is made, with the code that names it. Its text is the error's own.
type codedError struct {
	error
	code string
}

func (e *codedError) Unwrap() error { return e.error }

func withErrorCode(code string, err error) error { return &codedError{error: err, code: code} }

// errorCode is the code err was made with, "" when none names it.
func errorCode(err error) string {
	var coded *codedError
	if errors.As(err, &coded) {
		return coded.code
	}
	return ""
}

// handshakeErrorCode is the code of a handshake with an engine that failed: it ran out of time, or the engine broke the
// protocol. An engine that refused, or went away, says why in its own words, which name no code.
func handshakeErrorCode(err error) string {
	if errors.Is(err, context.DeadlineExceeded) {
		return failureCodeEngineStartTimeout
	}
	switch code := errorCode(err); code {
	case failureCodeEngineProtocol, failureCodeEngineStartTimeout:
		return code
	}
	return ""
}

// stopReasonCode is the code of a turn ended with a stop reason the driver does not handle. One the Agent Client
// Protocol defines is the engine keeping to it, so none names that.
func stopReasonCode(stop string) string {
	switch stop {
	case "max_tokens", "max_turn_requests", "refusal":
		return ""
	}
	return failureCodeEngineProtocol
}

// withFailureCode is req carrying the code its FAILED turn was decided with; any other end sends none.
func (req TurnCompleteRequest) withFailureCode(code string) TurnCompleteRequest {
	if req.Status == stFailed {
		req.FailureCode = code
	}
	return req
}

// promptTaken is req, failed under a code after the engine was handed its prompt: whether the engine acted on it is not
// known, whatever it reported, so the control plane must not send it again on its own. A report that counts no engine
// turn (NumTurns 0) is one the control plane re-sends whether or not a code is on it, and keeps its admission.
func (req TurnCompleteRequest) promptTaken() TurnCompleteRequest {
	if req.FailureCode != "" && req.NumTurns != 0 {
		nothingRan := false
		req.NothingRan = &nothingRan
	}
	return req
}

// engineProduced reports an event that is the engine having run: a reply, thinking, a tool call, its output or its
// result. The delivery of a message, the runner's own notes and an error are not.
func engineProduced(eventType string) bool {
	switch eventType {
	case evAssistant, evTextDelta, evThinking, evThinkingDelta, evToolUse, evToolOutput, evToolResult:
		return true
	}
	return false
}

// runStartAdmission is the admission a run reports when it ends FAILED on a failed engine start with no failed turn
// reported (finalize's `admission`): true when the engine had produced nothing since the last turn ended, so the
// message the start was for never ran and the control plane may send it once more (the session failure reasons plan,
// T6). Only for the start timeout, the one failed start this runner decides as Orbit's own; any other end sends none,
// and the control plane re-sends nothing without it.
//
// Codex's alone: account health reads an admission too, so another engine's failed start says it in nothingRan instead
// (runStartNothingRan).
func runStartAdmission(failureCode string, producedSinceTurnEnd bool) *bool {
	if failureCode != failureCodeEngineStartTimeout {
		return nil
	}
	admission := !producedSinceTurnEnd
	return &admission
}

// runStartNothingRan is what a run that ended on an engine that did not start says of its message (finalize's
// `nothingRan`): true when no message had been handed to an engine, and none had produced anything, since the last turn
// ended, so the control plane may send the message once more. Nil for any other end, which re-sends nothing.
func runStartNothingRan(failureCode string, handedOrProduced bool) *bool {
	switch failureCode {
	case failureCodeEngineStartTimeout, failureCodeEngineStartFailed, failureCodeEngineStateUnusable:
		nothingRan := !handedOrProduced
		return &nothingRan
	}
	return nil
}
