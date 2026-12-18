package main

// The codes a runner decides a failure with and sends as `failureCode` on /turn-complete and /finalize (the session
// failure reasons plan, T5). The server derives the failure's class from the code (sessionFailureReason in
// @orbit/shared, whose RUNNER_FAILURE_CODES lists these), so a code is written only by the code that decided the
// failure, never guessed from an engine's words. A failure no code names sends none, and the server records it
// unclassified.
const (
	// The engine did not come up in time: the Codex app-server handshake ran out of time.
	failureCodeEngineStartTimeout = "ENGINE_START_TIMEOUT"
	// The engine process exited under a turn: the Kimi server went away.
	failureCodeEngineExited = "ENGINE_EXITED"
	// The engine CLI is not installed and could not be installed.
	failureCodeEngineNotInstalled = "ENGINE_NOT_INSTALLED"
	// This runner has no session driver for the session's engine: it must be updated.
	failureCodeRunnerTooOld = "RUNNER_TOO_OLD"
	// The directory the engine has to start in cannot be used (a Drive chat's mount is gone).
	failureCodeWorkDirUnusable = "WORK_DIR_UNUSABLE"
)

// failureCodeKey is where an ERROR event carries the code it was decided with. The session loop keeps the last ERROR's
// code beside its message, and finalize sends both.
const failureCodeKey = "failureCode"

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
