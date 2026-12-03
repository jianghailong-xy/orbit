package main

import (
	"testing"
	"time"
)

// A stop reads since when the shell calls it cuts have been open: from the earliest Bash or PowerShell call
// with no result yet. A call already answered, and a call of another tool, do not count.
func TestOpenShellCallsOpenSince(t *testing.T) {
	calls := &openShellCalls{tools: claudeShellTools}
	if since := calls.openSince(); !since.IsZero() {
		t.Fatalf("no call open, since = %v", since)
	}
	use := func(id, name string) {
		calls.observe(evToolUse, map[string]interface{}{"id": id, "name": name, "input": map[string]interface{}{}})
	}
	result := func(id string) {
		calls.observe(evToolResult, map[string]interface{}{"toolUseId": id, "content": "done"})
	}

	use("toolu_edit", "Edit")
	use("toolu_mcp", "mcp__orbit__bg_run")
	if since := calls.openSince(); !since.IsZero() {
		t.Fatalf("only an Edit and an MCP call are open, since = %v", since)
	}

	before := time.Now()
	use("toolu_ps", "PowerShell")
	first := calls.openSince()
	if first.Before(before) || first.After(time.Now()) {
		t.Fatalf("since = %v, want when the PowerShell call was made (after %v)", first, before)
	}
	time.Sleep(5 * time.Millisecond)
	use("toolu_bash", "Bash")
	if since := calls.openSince(); !since.Equal(first) {
		t.Fatalf("since = %v, want the earliest open call's %v", since, first)
	}

	result("toolu_ps")
	second := calls.openSince()
	if !second.After(first) {
		t.Fatalf("since = %v after the PowerShell call was answered, want the Bash call's, later than %v", second, first)
	}
	result("toolu_bash")
	result("toolu_never_opened")
	if since := calls.openSince(); !since.IsZero() {
		t.Fatalf("every shell call was answered, since = %v", since)
	}
}
