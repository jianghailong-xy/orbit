package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// recordedFreeModelFailures are the lines `opencode run --format json` (1.19.6) printed on 2026-12-02, keyless:
// -m opencode/beam-free, -m opencode/glm-5.3-flash-free and a model OpenCode does not know.
func recordedFreeModelFailures(t *testing.T) []string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "opencode", "free-model-failures.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 3 {
		t.Fatalf("recorded failures = %d lines, want 3", len(lines))
	}
	return lines
}

func openCodeErrorTurn(t *testing.T, model, line string) (openCodeTurnResult, map[string]interface{}) {
	t.Helper()
	dir := t.TempDir()
	recorded := filepath.Join(dir, "out.jsonl")
	if err := os.WriteFile(recorded, []byte(line+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	writeFakeBin(t, dir, providerOpenCode, `cat "$RECORDED_PATH"; exit 1`)
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	var failure map[string]interface{}
	job := &ClaimedSession{SessionID: "s1", Agent: AgentExecConfig{Model: model, Env: map[string]string{"RECORDED_PATH": recorded}}}
	result := runOpenCodeTurn(context.Background(), job, dir, dir, "hello", nil, func(typ string, payload map[string]interface{}) {
		if typ == evError {
			failure = payload
		}
	})
	if failure == nil {
		t.Fatalf("no error event; result = %#v", result)
	}
	return result, failure
}

func TestOpenCodeFreeModelFailureCarriesCodeAndModel(t *testing.T) {
	said := []string{
		"Model beam-free has been deprecated.",
		"Upstream request failed: Model is unavailable.",
		"Unexpected server error. Check server logs for details.",
	}
	for i, line := range recordedFreeModelFailures(t) {
		for _, model := range []string{"opencode/beam-free", "opencode/big-pickle"} {
			t.Run(said[i]+" "+model, func(t *testing.T) {
				result, failure := openCodeErrorTurn(t, model, line)
				if failure["code"] != "FREE_MODEL_UNAVAILABLE" || failure["model"] != model {
					t.Fatalf("error event = %#v, want FREE_MODEL_UNAVAILABLE for %s", failure, model)
				}
				if failure["message"] != said[i] || result.Status != stFailed || result.Error != said[i] || result.Result != said[i] {
					t.Fatalf("event = %#v result = %#v, want OpenCode's own words kept", failure, result)
				}
			})
		}
	}
}

func TestOpenCodeOtherModelFailureIsNotRemapped(t *testing.T) {
	for _, line := range recordedFreeModelFailures(t) {
		for _, model := range []string{"opencode/claude-sonnet-5-5", "openrouter/some-model-free", "anthropic/claude-sonnet-5-5", ""} {
			_, failure := openCodeErrorTurn(t, model, line)
			if _, ok := failure["code"]; ok {
				t.Fatalf("model %q: error event = %#v, want no code", model, failure)
			}
			if _, ok := failure["model"]; ok {
				t.Fatalf("model %q: error event = %#v, want no model", model, failure)
			}
		}
	}
}

func TestOpenCodeFreeModelOtherErrorIsNotRemapped(t *testing.T) {
	_, failure := openCodeErrorTurn(t, "opencode/big-pickle", `{"type":"error","sessionID":"ses_x","error":{"name":"APIError","data":{"message":"Rate limit exceeded","statusCode":429}}}`)
	if _, ok := failure["code"]; ok {
		t.Fatalf("error event = %#v, want no code", failure)
	}
}

func TestOpenCodeFreeModelUsageLimitIsRemapped(t *testing.T) {
	line := `{"type":"error","sessionID":"ses_x","error":{"name":"APIError","data":{"message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go","statusCode":429}}}`
	_, failure := openCodeErrorTurn(t, "opencode/deepseek-v4.1-flash-free", line)
	if failure["code"] != "FREE_MODEL_UNAVAILABLE" || failure["model"] != "opencode/deepseek-v4.1-flash-free" {
		t.Fatalf("error event = %#v, want FREE_MODEL_UNAVAILABLE", failure)
	}
}
