package main

// Telling the owner of another session that a checkout's .agents configuration refused an Antigravity start
// (docs/antigravity-runtime-contract.md §3.7).
//
// The guard's refusal is a decision for the owner, and the session it fails in is often not the one they read: a
// SubAgent answers only its parent's agent, and a session another one created fails in its own transcript.
//
//   - A SubAgent's runner writes the line itself, into its parent's stream (rewriteSubagentEvent lets this one
//     system event through, and the server does the same for a remote run's).
//   - A session's refusal is marked on its error event (agyRefusalFields). The server reads the mark and writes the
//     line into the session that created it, which may be on another runner (apiserver sessions/agy-refusal-notice.ts).

import (
	"errors"
	"fmt"
	"strings"
)

// agySubagentRefusedNoticeKind names the notice. The server matches on it for a remote run (subagent-remote.ts).
const agySubagentRefusedNoticeKind = "antigravity-subagent-refused"

// agySubagentRefusedNotice is the line for a SubAgent the guard refused, or nil when err is not a refusal of a file.
func agySubagentRefusedNotice(c subagentChild, err error) map[string]interface{} {
	var refusal agyConfigRefusal
	if !errors.As(err, &refusal) {
		return nil
	}
	name := firstNonEmpty(strings.TrimSpace(c.description), strings.TrimSpace(c.def.Name), "SubAgent")
	// A read-only child runs behind Orbit's approval hook in every mode, so Bypass would not start it either.
	wayOut := "Remove it, or switch this session to Bypass, which turns off permission checks for the whole session"
	if c.def.Readonly {
		wayOut = "Remove it: a read-only SubAgent cannot run beside it in any mode"
	} else if c.parent != nil && c.parent.Agent.PermissionMode == "bypassPermissions" {
		// The type's own permissionMode is the stricter one, so there is nothing to switch here.
		wayOut = "Remove it: this session is in Bypass, but this SubAgent's type runs with permission checks on"
	}
	if refusal.defines == agyConfigNoun("hooks.json") {
		// The owner may have trusted this very file for the session they are reading.
		wayOut = "Trusting this file covers sessions, not SubAgents. " + wayOut
	}
	return map[string]interface{}{
		"noticeKind": agySubagentRefusedNoticeKind,
		"notice": fmt.Sprintf("The SubAgent “%s” didn't run: Antigravity refused to start because %s defines %s that run outside Orbit's permission checks. %s. Then ask for the SubAgent again.",
			name, refusal.path, refusal.defines, wayOut),
	}
}

// agyRefusalCode is the code (failure_code.go) a turn or session the guard refused fails with, "" for any other error:
// the owner fixes the checkout or the mode, so the failure is the set-up's and is not counted against a task. A
// checkout that could not be inspected carries none: that is transient, and is sent again.
func agyRefusalCode(err error) string {
	if errors.As(err, new(agyConfigRefusal)) {
		return failureCodeWorkDirUnusable
	}
	return ""
}

// agyRefusalFields is what marks an error event as the guard's refusal, for the server to read. Empty for any other.
func agyRefusalFields(err error) map[string]interface{} {
	var refusal agyConfigRefusal
	if !errors.As(err, &refusal) {
		return nil
	}
	return map[string]interface{}{"agyConfigRefused": map[string]interface{}{"path": refusal.path, "defines": refusal.defines}}
}
