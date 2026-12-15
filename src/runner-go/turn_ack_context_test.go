package main

import (
	"context"
	"testing"
	"time"
)

func turnAckDone(ctx context.Context, within time.Duration) bool {
	select {
	case <-ctx.Done():
		return true
	case <-time.After(within):
		return false
	}
}

// An end or cancel of the session no longer aborts the report of the turn it cut off: the report gets
// endTurnAckGrace, then stops.
func TestTurnAckContextOutlivesASessionEndByItsGrace(t *testing.T) {
	previous := endTurnAckGrace
	endTurnAckGrace = 300 * time.Millisecond
	t.Cleanup(func() { endTurnAckGrace = previous })
	ownership, cancelOwnership := context.WithCancel(context.Background())
	defer cancelOwnership()
	session, endSession := context.WithCancel(ownership)
	ack, cancel := turnAckContext(ownership, session, context.Background())
	defer cancel()

	endSession()
	if turnAckDone(ack, 100*time.Millisecond) {
		t.Fatal("the session's end cancelled the turn's report at once")
	}
	if !turnAckDone(ack, 2*time.Second) {
		t.Fatal("the turn's report outlived its grace after the session ended")
	}
}

// Lost ownership still stops the report at once: the session is another process's.
func TestTurnAckContextStopsAtOnceOnLostOwnership(t *testing.T) {
	ownership, loseOwnership := context.WithCancel(context.Background())
	session, endSession := context.WithCancel(ownership)
	defer endSession()
	ack, cancel := turnAckContext(ownership, session, context.Background())
	defer cancel()

	loseOwnership()
	if !turnAckDone(ack, 100*time.Millisecond) {
		t.Fatal("lost ownership did not stop the turn's report at once")
	}
}

// A runner stop keeps the drain budget it had, and a live session keeps its report open without a deadline.
func TestTurnAckContextKeepsTheShutdownDrain(t *testing.T) {
	previous := shutdownDrainTimeout
	shutdownDrainTimeout = 300 * time.Millisecond
	t.Cleanup(func() { shutdownDrainTimeout = previous })
	shutdown, stop := context.WithCancel(context.Background())
	ack, cancel := turnAckContext(context.Background(), context.Background(), shutdown)
	defer cancel()

	if turnAckDone(ack, 100*time.Millisecond) {
		t.Fatal("a live session's report ended by itself")
	}
	stop()
	if turnAckDone(ack, 100*time.Millisecond) {
		t.Fatal("the runner stop cancelled the turn's report before its drain")
	}
	if !turnAckDone(ack, 2*time.Second) {
		t.Fatal("the turn's report outlived the shutdown drain")
	}
}
