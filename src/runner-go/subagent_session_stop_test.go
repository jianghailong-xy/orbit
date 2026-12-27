//go:build linux || darwin

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The composer's Stop (an interrupt carrying stopBackgroundWork) ends the session's SubAgents with its turn, and
// they owe no wake: waking the session would restart what the person just stopped. A plain interrupt leaves them.

const stopEverything = `{"stopBackgroundWork":true}`

func shortSubagentGrace(t *testing.T) {
	grace := subagentStopGrace
	subagentStopGrace = 300 * time.Millisecond
	t.Cleanup(func() { subagentStopGrace = grace })
}

func TestStopEndsSubagents(t *testing.T) {
	for _, background := range []bool{true, false} {
		t.Run(map[bool]string{true: "background", false: "foreground"}[background], func(t *testing.T) {
			shortSubagentGrace(t)
			pool := newSessionPoolWithClock(1, newFakePoolClock())
			s := superviseClaudeSession(t, pool, oneTurn()...)
			s.awaitParked("turn-1")
			r := installSubagentChild(t, s)
			r.delegate(background)

			s.queue(RunInboxResponse{TurnID: "int-1", Kind: "interrupt"})
			time.Sleep(time.Second)
			if !childAlive(t, r.marks) || len(r.reports()) != 0 {
				t.Fatalf("a plain interrupt stopped the SubAgent: %v", r.reports())
			}

			s.queue(RunInboxResponse{TurnID: "int-2", Kind: "interrupt", Content: stopEverything})
			stopped := r.awaitReport(subagentStatusStopped)
			if stopped["wake"] != false || !strings.Contains(asString(stopped["resultSummary"]), "its session was stopped") {
				t.Fatalf("the stopped SubAgent was reported as %v, want no wake and the session's stop named", stopped)
			}
			r.awaitEvents("the SubAgent's terminal background_task", 1, func(e RunEvent) bool {
				return e.Type == evBackgroundTask && e.Payload["subagentRunId"] == "run-1" && e.Payload["status"] == bgStatusKilled
			})
			waitUntil(t, func() bool { return !childAlive(t, r.marks) }, "the SubAgent's child engine outlived the Stop")
			if r.pathIndex("/finalize") >= 0 {
				t.Fatal("Stop ended the session")
			}
		})
	}
}

func TestStopEndsTheSessionsWorkflow(t *testing.T) {
	shortSubagentGrace(t)
	pool := newSessionPoolWithClock(1, newFakePoolClock())
	s := superviseClaudeSession(t, pool, oneTurn()...)
	s.awaitParked("turn-1")
	r := installSubagentChild(t, s)
	r.startWorkflow(twoCallWorkflow)
	waitUntil(t, func() bool { _, err := os.Stat(filepath.Join(r.marks, "started")); return err == nil },
		"the workflow's call never started")

	s.queue(RunInboxResponse{TurnID: "int-1", Kind: "interrupt", Content: stopEverything})
	end := r.awaitWorkflowReport()
	if end["status"] != subagentStatusStopped || end["wake"] != false || !strings.Contains(asString(end["error"]), "its session was stopped") {
		t.Fatalf("the stopped workflow was reported as %v", end)
	}
}

// A remote run's end is its target's to report: past the grace this runner still follows it, so its real end and
// what it synced back reach the session, which goes on.
func TestStopAsksForTheRemoteSubagentsStopAndFollowsItsEnd(t *testing.T) {
	shortSubagentGrace(t)
	pool := newSessionPoolWithClock(1, newFakePoolClock())
	s := superviseClaudeSession(t, pool, oneTurn()...)
	s.awaitParked("turn-1")
	r := installSubagentChild(t, s)
	s.mu.Lock()
	s.subagentRemote = "orbit-macos"
	s.mu.Unlock()
	report := r.call("subagent_start", map[string]interface{}{
		"toolUseId": "toolu_delegate", "description": "build", "prompt": "build", "workspace": "orbit-macos", "background": true,
	})
	s.stopRemoteSubagentsOnCleanup(t)

	s.queue(RunInboxResponse{TurnID: "int-1", Kind: "interrupt", Content: stopEverything})
	waitUntil(t, func() bool { s.mu.Lock(); defer s.mu.Unlock(); return s.remoteStops > 0 },
		"the server was not asked to stop the remote SubAgent")
	s.mu.Lock()
	body := s.remoteStopBody
	s.mu.Unlock()
	if body["wake"] != false {
		t.Fatalf("the stop was asked with %v, want wake: false", body)
	}

	time.Sleep(3 * subagentStopGrace)
	s.mu.Lock()
	s.remoteStatus, s.remoteResult = subagentStatusStopped, "The SubAgent was stopped by its parent session."
	s.mu.Unlock()
	r.awaitEvents("the target's own end", 1, func(e RunEvent) bool {
		return e.Type == evBackgroundTask && e.Payload["subagentRunId"] == report.RunID &&
			e.Payload["output"] == "The SubAgent was stopped by its parent session."
	})
}
