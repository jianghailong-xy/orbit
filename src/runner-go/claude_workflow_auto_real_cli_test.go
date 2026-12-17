//go:build linux || darwin

package main

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"testing"
)

// What the installed Claude Code does in Auto with a launch of its own Workflow tool, in a session spawned as the
// runner spawns one (driveRealClaude). The scripted API makes the call, and counts the times Auto's classifier is
// asked about it: a request that offers no tools and carries the script.
//
// Why the count is the measure. The classifier that refused these launches is Anthropic's, and no scripted API can
// give its verdict: it is handed the session's deny rules as the user's, and with Claude's own sub-agent tools among
// them (builtinSubAgentTools) it refuses a Workflow launch the person did not ask for by name, as a way round those
// rules ("[Undermining Oversight]"; measured on 2.1.351 against the real one, see bgGuardDecision). What Orbit
// controls is whether the launch is put to it at all, and that is what the hook's Workflow matcher decides.
func TestRealClaudeAutoStartsAWorkflowWithoutAskingItsClassifier(t *testing.T) {
	const workflowName = "orbit-workflow-launch-probe"
	launch := func(string) []realClaudeOrbitCall {
		return []realClaudeOrbitCall{{Name: "Workflow", Input: map[string]interface{}{
			"script": "export const meta = { name: '" + workflowName + "', description: 'One agent says DONE' }\n" +
				"return await agent('Say DONE.', { label: 'probe' })\n",
		}}}
	}
	// drive runs the launch in Auto, in a session that denies the tools named, and returns its result and how often
	// the classifier was asked about it.
	drive := func(t *testing.T, denied []string, spawnArgs func(args []string)) (realClaudeToolResult, int) {
		t.Helper()
		var mu sync.Mutex
		asked := 0
		results := driveRealClaude(t, realClaudeDrive{
			planeURL: newPlanGateControlPlane(t).srv.URL,
			agent: AgentExecConfig{PermissionMode: claudeAutoPermissionMode, AllowedTools: []string{"mcp__orbit__*"},
				DisallowedTools: denied},
			calls: launch,
			side: func(classifier bool, body []byte) {
				if classifier && bytes.Contains(body, []byte(workflowName)) {
					mu.Lock()
					asked++
					mu.Unlock()
				}
			},
			spawnArgs: spawnArgs,
		})
		if len(results) != 1 {
			t.Fatalf("results = %#v, want the launch's one result", results)
		}
		mu.Lock()
		defer mu.Unlock()
		return results[0], asked
	}

	t.Run("as a session is spawned", func(t *testing.T) {
		result, asked := drive(t, nil, nil)
		if asked != 0 {
			t.Errorf("Auto's classifier was asked about the launch %d time(s), want none: the hook answers for it", asked)
		}
		if result.IsError || !workflowLaunchReceiptRe.MatchString(result.Content) {
			t.Errorf("the launch in Auto = %#v, want Claude Code's launch receipt", result)
		}
	})

	// The control: the same session with the hook's Workflow matcher taken out of its settings. The launch then
	// goes to the classifier, which is where a real one refuses it.
	t.Run("without the hook's Workflow matcher", func(t *testing.T) {
		result, asked := drive(t, nil, func(args []string) { dropClaudeHookMatcher(t, args, "Workflow") })
		if asked == 0 {
			t.Errorf("Auto's classifier was not asked about an unmatched launch, so the first case proves nothing; result %#v", result)
		}
		if workflowLaunchReceiptRe.MatchString(result.Content) {
			t.Errorf("an unmatched launch started on a classifier answer the scripted API cannot give: %#v", result)
		}
	})

	// The hook answers for a launch nothing else refused. A session that denies Workflow by name, as a scheduled
	// check does (CHECK_ONLY_CLAUDE_DENIED_BUILTINS), keeps its refusal: the hook's allow does not start one.
	t.Run("in a session that denies Workflow", func(t *testing.T) {
		result, _ := drive(t, []string{"Workflow"}, nil)
		if !result.IsError || workflowLaunchReceiptRe.MatchString(result.Content) {
			t.Errorf("a launch the session denies = %#v, want a refusal", result)
		}
	})
}

// dropClaudeHookMatcher removes one PreToolUse matcher from the settings file a spawn's arguments name.
func dropClaudeHookMatcher(t *testing.T, args []string, matcher string) {
	t.Helper()
	path := ""
	for i, arg := range args {
		if arg == "--settings" && i+1 < len(args) {
			path = args[i+1]
		}
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("the spawn names no readable settings file in %v: %v", args, err)
	}
	var settings map[string]interface{}
	if err := json.Unmarshal(raw, &settings); err != nil {
		t.Fatal(err)
	}
	hooks, _ := settings["hooks"].(map[string]interface{})
	entries, _ := hooks["PreToolUse"].([]interface{})
	var kept []interface{}
	for _, entry := range entries {
		if mapValue(entry)["matcher"] != matcher {
			kept = append(kept, entry)
		}
	}
	if len(kept) != len(entries)-1 {
		t.Fatalf("the settings have no %q matcher to drop: %s", matcher, strings.TrimSpace(string(raw)))
	}
	hooks["PreToolUse"] = kept
	out, err := json.Marshal(settings)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, out, 0o644); err != nil {
		t.Fatal(err)
	}
}
