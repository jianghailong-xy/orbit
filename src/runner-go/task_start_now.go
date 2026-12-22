package main

import (
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// One approval for "create it and run it now": the agent passes autoRunWhenReady: true on a standalone
// task (no project, no prerequisites, no runAt/startWhen) — or explicitly passes startNow: true on
// task_create, a task_create_batch item, or `orbit task create --start-now`.
//
// Both are a due schedule plus an immediate start, and nothing new on the server:
//
//   - runAt = now is written into the body BEFORE the card is raised, so the card's forecast (the
//     server's previewCreateMany, which counts a due runAt as startingNow) reads "1 starts running
//     within the minute" — the truth about what the yes will do;
//   - after the create, the task is started the way task_start starts one, so it does not wait for
//     the once-a-minute schedule scan;
//   - a refused start never undoes the create: the due runAt stays, and the scan (SCHEDULED_DUE_SQL,
//     which takes tasks in no project) starts the task once whatever refused it clears. The run that
//     starts clears runAt itself, so the schedule fires once either way.
//
// It lives in the tool handler rather than around it because a create whose card outlives the
// engine's call deadline is re-run, whole, by a runner-hosted job (handOffOwnerWait): the job takes
// the same path the call would have.

// errStartNowWithRunAt refuses the two answers to "when" given at once. Said before any card is raised.
var errStartNowWithRunAt = errors.New("startNow cannot be combined with runAt: startNow starts the task " +
	"as soon as it is created, runAt schedules its start for a set time. Pass one of them")

// hasExplicitRunAt says whether a create body already names a schedule. A null or blank runAt names
// none — on a create both mean "unscheduled" — so neither stands in startNow's way.
func hasExplicitRunAt(body map[string]interface{}) bool {
	value, present := body["runAt"]
	if !present || value == nil {
		return false
	}
	if text, ok := value.(string); ok && strings.TrimSpace(text) == "" {
		return false
	}
	return true
}

func hasNonEmptyString(body map[string]interface{}, key string) bool {
	text, _ := body[key].(string)
	return strings.TrimSpace(text) != ""
}

func hasNonEmptySlice(body map[string]interface{}, key string) bool {
	switch v := body[key].(type) {
	case []interface{}:
		return len(v) > 0
	case []string:
		return len(v) > 0
	default:
		return false
	}
}

func hasStartWhen(body map[string]interface{}) bool {
	value, present := body["startWhen"]
	return present && value != nil
}

// shouldAutoStartStandalone reports whether a newly created task with autoRunWhenReady: true should
// start automatically on creation. Tasks inside a project are released by PROJECT_INDEPENDENT_READY_SQL
// once the project is started; tasks with prerequisites wait for AUTO_RUN_READY_SQL; tasks with an
// explicit runAt or startWhen keep their own trigger; pure verification gates are not dispatchable.
func shouldAutoStartStandalone(body map[string]interface{}) bool {
	autoRun, ok := body["autoRunWhenReady"].(bool)
	if !ok || !autoRun {
		return false
	}
	if hasNonEmptyString(body, "projectId") {
		return false
	}
	if hasNonEmptySlice(body, "dependsOnTaskIds") || hasNonEmptySlice(body, "dependsOnRefs") {
		return false
	}
	if hasExplicitRunAt(body) || hasStartWhen(body) {
		return false
	}
	if policy, _ := body["completionPolicy"].(string); policy == "VERIFICATION_PASSED" {
		return false
	}
	return true
}

// applyStandaloneAutoStart schedules a standalone autoRunWhenReady: true task to start immediately
// by writing runAt = now before the confirmation card is raised. Returns true if it applied.
func applyStandaloneAutoStart(body map[string]interface{}, now time.Time) bool {
	if !shouldAutoStartStandalone(body) {
		return false
	}
	body["runAt"] = dueNow(now)
	return true
}

// applyStartNow makes a create body's start due now (dueNow). Refused beside an explicit runAt.
func applyStartNow(body map[string]interface{}, now time.Time) error {
	if hasExplicitRunAt(body) {
		return errStartNowWithRunAt
	}
	body["runAt"] = dueNow(now)
	return nil
}

// dueNow is the runAt of a start asked for now: the current UTC time to the second (RFC 3339), which
// the server already counts as due.
func dueNow(now time.Time) string {
	return now.UTC().Format(time.RFC3339)
}

// taskStarter is the start half of both task transports (the runner's and the person's).
type taskStarter interface {
	startTask(id, triggerID string) (json.RawMessage, error)
}

// startCreatedTask starts the task a create just answered with, and returns that answer followed by
// what became of the start. One run request, named once here exactly as task_start names its own, so
// a resend of the POST is the same request rather than a second run.
func startCreatedTask(t taskStarter, created json.RawMessage) (started json.RawMessage, deferred string) {
	var task struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(created, &task); err != nil || strings.TrimSpace(task.ID) == "" {
		return nil, startDeferredNote("the create's answer names no task id to start")
	}
	token, err := newRunRequestToken()
	if err != nil {
		return nil, startDeferredNote(err.Error())
	}
	started, err = t.startTask(task.ID, token)
	if err != nil {
		return nil, startDeferredNote(err.Error())
	}
	return started, ""
}

// startDeferredNote is the one line a create hands back when its immediate start was refused. The
// refusal is quoted on that one line: it says what stands in the way, and the scan waits for exactly
// that.
func startDeferredNote(reason string) string {
	return "Created, but its start was deferred: " + strings.Join(strings.Fields(reason), " ") +
		". Its runAt is already due, so the server's once-a-minute scan starts it as soon as that no longer " +
		"stands in the way; do not ask the person to start it again."
}

// startedTaskResult is what task_create returns when it also started the task: the created task as it
// always was, then the run that started it, the line saying the start was deferred, or what the server answered
// when it started nothing, and last who started it (createStartNote).
func startedTaskResult(created, started json.RawMessage, deferred, by string) string {
	text := prettyJSON(created)
	switch refusal := answerRefusal(started); {
	case deferred != "":
		text += "\n\n" + deferred
	case refusal != nil:
		text += "\n\nCreated, but not started: " + refusal.Message
	default:
		text += "\n\n" + prettyJSON(started)
	}
	if note := createStartNote(by, started, deferred); note != "" {
		text += "\n\n" + note
	}
	return text
}
