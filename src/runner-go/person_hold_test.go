package main

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"
)

// fullPoolWithQueuedSubagent is a pool of max 2: an active session and a background SubAgent fill it, and a second
// background SubAgent waits in the queue. It answers the active session and the queued SubAgent's acquire result.
func fullPoolWithQueuedSubagent(t *testing.T) (*sessionPool, *liveSession, chan error, *atomic.Int32) {
	t.Helper()
	pool := newSessionPool(2)
	freed := &atomic.Int32{}
	pool.capacityFreed = func() { freed.Add(1) }
	parent, _ := pool.register(&ClaimedSession{SessionID: "sess-1"}, func() {}, true)
	if !parent.active {
		t.Fatal("sess-1 did not take a slot")
	}
	if err := pool.acquireSubagentSlot(context.Background(), "sa-1", "sess-1", false); err != nil {
		t.Fatalf("sa-1: %v", err)
	}
	queued := make(chan error, 1)
	go func() { queued <- pool.acquireSubagentSlot(context.Background(), "sa-2", "sess-1", false) }()
	waitUntil(t, func() bool {
		pool.mu.Lock()
		defer pool.mu.Unlock()
		return len(pool.subagentQueue) == 1
	}, "sa-2 did not queue")
	return pool, parent, queued, freed
}

func assertStillQueued(t *testing.T, queued chan error, why string) {
	t.Helper()
	select {
	case err := <-queued:
		t.Fatalf("%s: the queued SubAgent was admitted (%v)", why, err)
	case <-time.After(50 * time.Millisecond):
	}
}

func assertAdmitted(t *testing.T, queued chan error, why string) {
	t.Helper()
	select {
	case err := <-queued:
		if err != nil {
			t.Fatalf("%s: %v", why, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("%s: the queued SubAgent was not admitted", why)
	}
}

func TestPersonHoldKeepsFreedSlotForTheClaim(t *testing.T) {
	pool, parent, queued, freed := fullPoolWithQueuedSubagent(t)
	pool.setPersonWaiting(true)
	hold := pool.personHold()

	before := freed.Load()
	pool.park(parent, pool.permitGeneration(parent))
	assertStillQueued(t, queued, "a slot freed while a person waits")
	if freed.Load() == before {
		t.Fatal("the slot kept for the person did not ask for a claim")
	}
	if !pool.canClaim() {
		t.Fatal("canClaim = false with the kept slot free")
	}

	// The claim hands over the person's session, which takes the slot.
	person, _ := pool.register(&ClaimedSession{SessionID: "sess-person"}, func() {}, true)
	if !person.active {
		t.Fatal("the person's session did not take the kept slot")
	}
	pool.claimAnswered(hold)
	assertStillQueued(t, queued, "the person's session holds the slot")

	// Its turn ends: with the hold over, the slot goes to the SubAgent.
	pool.park(person, pool.permitGeneration(person))
	assertAdmitted(t, queued, "after the person's turn")
}

func TestPersonHoldEndsWithAnEmptyClaim(t *testing.T) {
	pool, parent, queued, _ := fullPoolWithQueuedSubagent(t)
	pool.setPersonWaiting(true)
	hold := pool.personHold()
	pool.park(parent, pool.permitGeneration(parent))
	assertStillQueued(t, queued, "a slot freed while a person waits")

	// The claim came back empty (the word was stale, or the session cannot be claimed here): the SubAgent goes.
	pool.claimAnswered(hold)
	assertAdmitted(t, queued, "after an empty claim")
}

func TestPersonHoldANewWordOutlivesAnEarlierClaim(t *testing.T) {
	pool, parent, queued, _ := fullPoolWithQueuedSubagent(t)
	pool.setPersonWaiting(true)
	asked := pool.personHold()
	pool.setPersonWaiting(true) // a heartbeat answered while that claim was in flight
	pool.park(parent, pool.permitGeneration(parent))

	pool.claimAnswered(asked)
	assertStillQueued(t, queued, "a claim asked before the latest word")

	pool.setPersonWaiting(false)
	assertAdmitted(t, queued, "once the control plane says nobody waits")
}

func TestPersonHoldLeavesAForegroundSubagentOnItsParentsSlot(t *testing.T) {
	pool := newSessionPool(1)
	parent, _ := pool.register(&ClaimedSession{SessionID: "sess-1"}, func() {}, true)
	if !parent.active {
		t.Fatal("sess-1 did not take a slot")
	}
	pool.setPersonWaiting(true)
	done := make(chan error, 1)
	go func() { done <- pool.acquireSubagentSlot(context.Background(), "sa-fg", "sess-1", true) }()
	assertAdmitted(t, done, "a foreground SubAgent takes no new slot")
}

func TestPersonHoldKeepsOneSlotAndLetsTheRestGo(t *testing.T) {
	pool := newSessionPool(3)
	pool.setPersonWaiting(true)
	if err := pool.acquireSubagentSlot(context.Background(), "sa-1", "", false); err != nil {
		t.Fatalf("sa-1: %v", err)
	}
	if err := pool.acquireSubagentSlot(context.Background(), "sa-2", "", false); err != nil {
		t.Fatalf("sa-2: %v", err)
	}
	third := make(chan error, 1)
	go func() { third <- pool.acquireSubagentSlot(context.Background(), "sa-3", "", false) }()
	assertStillQueued(t, third, "the last free slot is the person's")
	pool.setPersonWaiting(false)
	assertAdmitted(t, third, "once nobody waits")
}

func TestHeartbeatResponseReadsPersonWaiting(t *testing.T) {
	var resp HeartbeatResponse
	if err := json.Unmarshal([]byte(`{"personWaiting":true}`), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.PersonWaiting {
		t.Fatal("personWaiting was not read")
	}
	resp = HeartbeatResponse{}
	if err := json.Unmarshal([]byte(`{}`), &resp); err != nil || resp.PersonWaiting {
		t.Fatalf("absent personWaiting reads %v (%v), want false", resp.PersonWaiting, err)
	}
}
