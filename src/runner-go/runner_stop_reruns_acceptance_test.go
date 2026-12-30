package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A runner stop that outlasts its drain kills an acceptance command still running (an update's drain past its limit,
// a shutdown). The command's -1 is then the kill's, not the command's, and used to arrive as the task's verdict: the
// completion was sent, and kept on disk for the next process to send again when the control plane had not answered it
// (P3e, 2026-12-08). Now the turn is left in flight: no completion is sent or kept, the release at detach hands the
// turn to the runner's next process, and that process runs the command again and reports the code it ends with.
func TestARunnerStopThatKillsAnAcceptanceCommandLeavesItForTheNextProcess(t *testing.T) {
	previous := shutdownDrainTimeout
	shutdownDrainTimeout = 300 * time.Millisecond
	t.Cleanup(func() { shutdownDrainTimeout = previous })

	r, _ := newLinkEventsRig(t)
	trace := newCompletionTrace()
	pool := newSessionPool(2)
	loopCtx, stopLoop := context.WithCancel(context.Background())
	defer stopLoop()
	s := superviseOverLinkWithAnswers(t, r, pool, loopCtx, trace, nil, nil, oneTurnScript("implemented")...)
	s.awaitParked("turn-1")

	// The first run outlasts the drain; any later run of the same command ends at once with the code it has.
	ranOnce := filepath.Join(t.TempDir(), "ran-once")
	marker := shellQuote(filepath.ToSlash(ranOnce)) // bash drops a Windows path's unquoted backslashes
	command := "if [ -e " + marker + " ]; then echo the-real-run; exit 3; fi; touch " + marker + "; sleep 60; exit 0"
	acceptance := RunInboxResponse{TurnID: "accept-1", Kind: "shell", TaskAcceptance: true, Content: command}
	claim := *s.job
	if _, ok := pool.activate(&claim); !ok {
		t.Fatal("the acceptance turn's claim was not activated")
	}
	s.queue(acceptance)
	sendInboxHint(r.currentConn(t), s.job.SessionID) // what the control plane's notify of a queued turn is over the link
	waitUntil(t, func() bool { _, err := os.Stat(ranOnce); return err == nil }, "the acceptance command never started")

	stopLoop()
	waitUntil(t, func() bool { return pool.count() == 0 }, "the supervisor never detached for the stop")

	if sent := trace.completionsOf("accept-1"); len(sent) != 0 {
		t.Fatalf("the runner stop sent %d completion(s) of the acceptance command it killed, want none: %v", len(sent), sent)
	}
	kept := newTurnCompletions(r.t, s.job.SessionID).path("accept-1")
	if _, err := os.Stat(kept); err == nil {
		body, _ := keptCompletionBody(t, kept)
		t.Fatalf("the runner stop kept a completion of the acceptance command it killed, for its next process to send: %s", body)
	}
	if s.requested("/finalize") {
		t.Fatal("the stop ended the session instead of detaching it")
	}

	// The runner's next process: the control plane hands it the turn still in flight, and it runs the command again.
	next := superviseOverLinkWithAnswers(t, r, newSessionPool(2), context.Background(), trace, func(next *supervisedSession) {
		next.mu.Lock()
		next.inbox = []RunInboxResponse{acceptance}
		next.mu.Unlock()
	}, nil, oneTurnScript("unused")...)
	waitUntil(t, func() bool { return next.settledTurn("accept-1") != nil }, "the next process never settled the acceptance turn")
	settled := next.settledTurn("accept-1")
	if settled.Status != stSucceeded || settled.ShellExitCode == nil || *settled.ShellExitCode != 3 {
		t.Fatalf("the next process settled the acceptance turn %s (%q), want the command's own exit 3", settled.Status, settled.Result)
	}
	if sent := trace.completionsOf("accept-1"); len(sent) != 1 {
		t.Fatalf("the acceptance turn's completion went %d time(s) in all, want once, from the next process: %v", len(sent), sent)
	}
}
