package main

import (
	"strings"
	"testing"
)

// The CLI's --auto-run-when-ready says what the MCP task tools' autoRunWhenReady says:
// on create, a standalone task with autoRunWhenReady: true starts automatically once created;
// on update, a task in no project that has no prerequisites is never started by toggling the flag.
func TestCLITaskHelpSaysAutoRunBehaviorMatchesMCP(t *testing.T) {
	const createSentence = "For a standalone task with no project, prerequisites, runAt or startWhen, true starts it automatically once created"
	const updateSentence = "A task in no project that has no prerequisites is never started by this flag, however ready it looks: start it with task_start, or give it a runAt."

	tools := toolDescriptors(false, false)
	batch := mcpToolProps(tools, "task_create_batch")
	tasks, _ := batch["tasks"].(map[string]interface{})
	items, _ := tasks["items"].(map[string]interface{})
	itemProps, _ := items["properties"].(map[string]interface{})
	for label, props := range map[string]map[string]interface{}{
		"task_create":            mcpToolProps(tools, "task_create"),
		"task_create_batch item": itemProps,
	} {
		autoRun, _ := props["autoRunWhenReady"].(map[string]interface{})
		if description, _ := autoRun["description"].(string); !strings.Contains(description, createSentence) {
			t.Errorf("%s autoRunWhenReady does not say the create sentence: %q", label, description)
		}
	}
	updateAutoRun, _ := mcpToolProps(tools, "task_update")["autoRunWhenReady"].(map[string]interface{})
	if description, _ := updateAutoRun["description"].(string); !strings.Contains(description, updateSentence) {
		t.Errorf("task_update autoRunWhenReady does not say the update sentence: %q", description)
	}

	if help := strings.Join(strings.Fields(taskActionHelp["create"]), " "); !strings.Contains(help, createSentence) {
		t.Errorf("`orbit task create --help` does not say: %s", createSentence)
	}
	if help := strings.Join(strings.Fields(taskActionHelp["update"]), " "); !strings.Contains(help, updateSentence) {
		t.Errorf("`orbit task update --help` does not say: %s", updateSentence)
	}

	for tool, want := range map[string]string{
		"task_create": createSentence,
		"task_update": updateSentence,
	} {
		var argument string
		for _, spec := range baseCLICapabilities {
			if spec.Tool != tool {
				continue
			}
			for _, candidate := range spec.Arguments {
				if strings.HasPrefix(candidate, "--auto-run-when-ready") {
					argument = candidate
				}
			}
		}
		if !strings.Contains(argument, want) {
			t.Errorf("`orbit capabilities` lists %s's --auto-run-when-ready as %q, without: %s", tool, argument, want)
		}
	}
}
