package main

import (
	"context"
	"testing"
)

// Every interrupt read before the command has returned stopped it, so a second press of Stop is the same Stop to the
// loop; one read once the command has returned is an interrupt like any other. An acceptance command is not registered
// at all.
func TestOnlyAnInterruptReadWhileAShellCommandRunsCountsAsItsStop(t *testing.T) {
	p := newInboxPoller(NewTransport("http://127.0.0.1:1", "runner-token"), "sess", "gen-1")
	interrupt := func(id string) *RunInboxResponse { return &RunInboxResponse{TurnID: id, Kind: "interrupt"} }

	p.stopShellTurn(interrupt("before"))
	shellCtx, end := p.beginShellTurn(context.Background(), &RunInboxResponse{TurnID: "sh-1", Kind: "shell"})
	if shellCtx.Err() != nil {
		t.Fatal("an interrupt read before the command started ended it")
	}
	p.stopShellTurn(interrupt("first"))
	p.stopShellTurn(interrupt("second"))
	if context.Cause(shellCtx) != errShellTurnStopped {
		t.Fatalf("the command's context ended with %v, want %v", context.Cause(shellCtx), errShellTurnStopped)
	}
	if !end() {
		t.Fatal("the command an interrupt ended is not reported stopped")
	}
	p.stopShellTurn(interrupt("after"))
	for id, want := range map[string]bool{"before": false, "first": true, "second": true, "after": false} {
		if got := p.stoppedShellTurn(interrupt(id)); got != want {
			t.Errorf("stoppedShellTurn(%s) = %v, want %v", id, got, want)
		}
	}

	parent, cancel := context.WithCancel(context.Background())
	shellCtx, end = p.beginShellTurn(parent, &RunInboxResponse{TurnID: "sh-2", Kind: "shell"})
	cancel()
	<-shellCtx.Done()
	if end() {
		t.Error("a command its session's own context ended is reported stopped by an interrupt")
	}

	acceptCtx, end := p.beginShellTurn(context.Background(), &RunInboxResponse{TurnID: "accept-1", Kind: "shell", TaskAcceptance: true})
	p.stopShellTurn(interrupt("during-acceptance"))
	if acceptCtx.Err() != nil || end() || p.stoppedShellTurn(interrupt("during-acceptance")) {
		t.Error("an interrupt ended an acceptance command")
	}
}
