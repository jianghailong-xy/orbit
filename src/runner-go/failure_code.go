package main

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
	// The engine CLI is not installed and could not be installed.
	failureCodeEngineNotInstalled = "ENGINE_NOT_INSTALLED"
	// This runner has no session driver for the session's engine: it must be updated.
	failureCodeRunnerTooOld = "RUNNER_TOO_OLD"
	// The directory the engine has to start in cannot be used (a Drive chat's mount is gone), or its
	// .agents configuration is one Antigravity is not started on (agyRefusalCode).
	failureCodeWorkDirUnusable = "WORK_DIR_UNUSABLE"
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

// withFailureCode is req carrying the code its FAILED turn was decided with; any other end sends none.
func (req TurnCompleteRequest) withFailureCode(code string) TurnCompleteRequest {
	if req.Status == stFailed {
		req.FailureCode = code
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
func runStartAdmission(failureCode string, producedSinceTurnEnd bool) *bool {
	if failureCode != failureCodeEngineStartTimeout {
		return nil
	}
	admission := !producedSinceTurnEnd
	return &admission
}
