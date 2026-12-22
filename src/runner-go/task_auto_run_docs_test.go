package main

import (
	"strings"
	"testing"
)

// On task_create and task_create_batch, autoRunWhenReady: true starts a standalone task
// automatically once created. On task_update, updating an existing standalone task with no
// prerequisites still does not trigger a sweep, so task_update still warns to use task_start or runAt.
func TestMCPTaskToolsSayAutoRunBehaviorForCreateAndUpdate(t *testing.T) {
	tools := toolDescriptors(false, false)
	batch := mcpToolProps(tools, "task_create_batch")
	tasks, _ := batch["tasks"].(map[string]interface{})
	items, _ := tasks["items"].(map[string]interface{})
	itemProps, _ := items["properties"].(map[string]interface{})

	for label, props := range map[string]map[string]interface{}{
		"task_create":            mcpToolProps(tools, "task_create"),
		"task_create_batch item": itemProps,
	} {
		autoRun, ok := props["autoRunWhenReady"].(map[string]interface{})
		if !ok {
			t.Fatalf("%s declares no autoRunWhenReady: %#v", label, props["autoRunWhenReady"])
		}
		description, _ := autoRun["description"].(string)
		for _, phrase := range []string{
			"standalone task with no project, prerequisites, runAt or startWhen",
			"starts it automatically once created",
		} {
			if !strings.Contains(description, phrase) {
				t.Errorf("%s autoRunWhenReady description does not state %q: %q", label, phrase, description)
			}
		}
	}

	updateProps := mcpToolProps(tools, "task_update")
	autoRun, ok := updateProps["autoRunWhenReady"].(map[string]interface{})
	if !ok {
		t.Fatalf("task_update declares no autoRunWhenReady: %#v", updateProps["autoRunWhenReady"])
	}
	description, _ := autoRun["description"].(string)
	for _, phrase := range []string{
		"A task in no project that has no prerequisites is never started by this flag",
		"task_start", "runAt",
	} {
		if !strings.Contains(description, phrase) {
			t.Errorf("task_update autoRunWhenReady description does not state %q: %q", phrase, description)
		}
	}
}
