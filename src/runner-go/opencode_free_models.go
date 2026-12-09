package main

import "strings"

// freeModelUnavailableCode marks the error event of a turn an OpenCode free model failed: the clients show their
// own line and offer the next free model, and the event keeps OpenCode's words beside the code. Keep it identical
// to FREE_MODEL_UNAVAILABLE in src/shared/src/openCodeFreeModels.ts.
const freeModelUnavailableCode = "FREE_MODEL_UNAVAILABLE"

// openCodeFreeModelFailures are what OpenCode answers for a free model that cannot run
// (testdata/opencode/free-model-failures.jsonl plus OpenCode Zen's free quota limit).
var openCodeFreeModelFailures = []string{"has been deprecated", "Model is unavailable", "Unexpected server error", "Free usage limit reached"}

// isOpenCodeFreeModel reports a model OpenCode serves free: `opencode/*-free`, and big-pickle, which carries no
// suffix. Read from the id rather than from Orbit's offered list, so a model that has since left the list still
// counts. A blank model is not one: which model OpenCode then picks depends on what it is signed in to.
func isOpenCodeFreeModel(model string) bool {
	return model == "opencode/big-pickle" || (strings.HasPrefix(model, "opencode/") && strings.HasSuffix(model, "-free"))
}

// isOpenCodeFreeModelFailure reports a turn error that means the free model it ran on is unavailable.
func isOpenCodeFreeModelFailure(model, message string) bool {
	if !isOpenCodeFreeModel(model) {
		return false
	}
	for _, said := range openCodeFreeModelFailures {
		if strings.Contains(message, said) {
			return true
		}
	}
	return false
}
