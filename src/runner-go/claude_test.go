package main

import (
	"context"
	"testing"
)

// The context gauge reads the latest top-level assistant message's usage. Claude's
// input_tokens EXCLUDES cached tokens (cache_read/creation are counted separately), so
// all four components sum into the current context-window occupancy.
func TestContextTokensFromAssistant(t *testing.T) {
	usage := map[string]interface{}{
		"input_tokens":                float64(1000),
		"cache_read_input_tokens":     float64(90000),
		"cache_creation_input_tokens": float64(3000),
		"output_tokens":               float64(500),
	}
	mk := func(parent string) map[string]interface{} {
		m := map[string]interface{}{
			"type":    "assistant",
			"message": map[string]interface{}{"usage": usage},
		}
		if parent != "" {
			m["parent_tool_use_id"] = parent
		}
		return m
	}

	if got := contextTokensFromAssistant(mk("")); got != 94500 {
		t.Fatalf("top-level sum = %d, want 94500", got)
	}
	// A sub-agent message (parent_tool_use_id set) runs in its own context — ignore it.
	if got := contextTokensFromAssistant(mk("toolu_abc")); got != 0 {
		t.Fatalf("sub-agent = %d, want 0", got)
	}
	// No message.usage → 0 (e.g. a `result` message carries usage at the top level, not
	// under message, so it must not be mistaken for a context reading).
	noUsage := map[string]interface{}{"type": "assistant", "message": map[string]interface{}{}}
	if got := contextTokensFromAssistant(noUsage); got != 0 {
		t.Fatalf("no usage = %d, want 0", got)
	}
}

// Every shape below was captured off the wire from `claude -p --input-format stream-json`.
// Only the carrier — claude's own "Continue from where you left off." turn, emitted on a
// --resume that has a background-shell task-notification to hand over — may be dropped;
// dropping any of the others strands the fed message unacked.
func TestIsResumeCarrierResult(t *testing.T) {
	live, cancelled := context.Background(), func() context.Context {
		c, cancel := context.WithCancel(context.Background())
		cancel()
		return c
	}()
	msg := func(subtype string, numTurns int, result string, isErr bool) map[string]interface{} {
		return map[string]interface{}{
			"type": "result", "subtype": subtype, "is_error": isErr,
			"num_turns": float64(numTurns), "result": result,
		}
	}
	cases := []struct {
		name      string
		msg       map[string]interface{}
		ctx       context.Context
		text      string
		compacted bool
		carrier   bool
	}{
		{"resume carrier", msg("success", 0, "", false), live, "", false, true},
		// `/compact` (Claude Code 2.1.325): the same empty result, after a compact_boundary.
		{"compact", msg("success", 0, "", false), live, "", true, false},
		{"real turn", msg("success", 1, "OK", false), live, "OK", false, false},
		// A client-side slash answer costs no API turn, but it IS the answer to a fed message.
		{"local slash answer", msg("success", 0, "/help isn't available in this environment.", false),
			live, "/help isn't available in this environment.", false, false},
		// A silent local command (`/clear`) carries `local_command` with an empty result and no
		// streamed assistant text; dropping it as a carrier would leave the turn hung RUNNING.
		{"silent local command", map[string]interface{}{
			"type": "result", "subtype": "success", "is_error": false,
			"num_turns": float64(0), "result": "", "local_command": "clear",
		}, live, "", false, false},
		// A turn interrupted before its first token reports no work either — still a real turn.
		{"interrupted", msg("error_during_execution", 0, "", false), live, "", false, false},
		{"failed", msg("success", 0, "", true), live, "", false, false},
		{"cancelled", msg("success", 0, "", false), cancelled, "", false, false},
	}
	for _, c := range cases {
		if got := isResumeCarrierResult(resultFrom(c.msg, c.ctx), c.text, c.compacted); got != c.carrier {
			t.Errorf("%s: isResumeCarrierResult = %v, want %v", c.name, got, c.carrier)
		}
	}
}

// Both rescues key on a text prefix and must stay disjoint: an API error is retryable and
// renders as a bare error, an auth error needs a human to sign in and renders as guidance.
// A failure of the connection carries the auth prefix but is neither: it is excluded from the
// auth error and named on its own (isConnectionFailure).
func TestIsAPIErrorAndIsAuthError(t *testing.T) {
	cases := []struct {
		text                  string
		api, auth, connection bool
	}{
		{"API Error: 500", true, false, false},
		{"  API Error: overloaded", true, false, false},
		{"Failed to authenticate: OAuth session expired and could not be refreshed", false, true, false},
		{"  Failed to authenticate: invalid API key", false, true, false},
		// Verbatim from FAILED sessions on 2026-11-13; every account was signed in.
		{"Failed to authenticate. API Error: 403 Attention Required! | Cloudflare", false, false, true},
		{"Failed to authenticate. API Error: 403 ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()", false, false, true},
		// DashScope's gateway timing out on its upstream, 2026-11-13: a raw API error line and a connection failure.
		{"API Error: 406 Post \"https://dashscope-intl.aliyuncs.com/apps/anthropic/v1/messages\": read tcp [fdbd:dc53:2a:630::37]:38248->[64:ff9b::2fec:75bf]:443: read: connection timed out", true, false, true},
		// Anchored at the start: a reply quoting one is an ordinary reply.
		{"The run died on \"Failed to authenticate. API Error: 403 Attention Required! | Cloudflare\" — retrying.", false, false, false},
		{"all good", false, false, false},
		{"", false, false, false},
	}
	for _, c := range cases {
		if got := isAPIError(c.text); got != c.api {
			t.Errorf("isAPIError(%q) = %v, want %v", c.text, got, c.api)
		}
		if got := isAuthError(c.text); got != c.auth {
			t.Errorf("isAuthError(%q) = %v, want %v", c.text, got, c.auth)
		}
		if got := isConnectionFailure(c.text); got != c.connection {
			t.Errorf("isConnectionFailure(%q) = %v, want %v", c.text, got, c.connection)
		}
	}
}
