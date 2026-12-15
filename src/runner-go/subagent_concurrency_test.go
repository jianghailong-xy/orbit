package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestSubagentSharedPoolStrictAndQueueing(t *testing.T) {
	pool := newSessionPool(2)
	var freed atomic.Int32
	pool.capacityFreed = func() { freed.Add(1) }

	// One active session takes slot 1.
	parentJob := &ClaimedSession{SessionID: "sess-1"}
	parent, _ := pool.register(parentJob, func() {}, true)
	if !parent.active {
		t.Fatal("parent session did not acquire slot 1")
	}

	// Background SubAgent 1 takes slot 2 (occupied = 2 == max).
	if err := pool.acquireSubagentSlot(context.Background(), "sa-bg-1", "sess-1", false); err != nil {
		t.Fatalf("sa-bg-1 acquire failed: %v", err)
	}
	if got := pool.subagentSlots(); got != 1 {
		t.Fatalf("subagentSlots = %d, want 1", got)
	}
	if idle, _ := pool.admissionOccupancy(); idle != 0 {
		t.Fatalf("idleCapacity = %d, want 0", idle)
	}
	if pool.canClaim() {
		t.Fatal("canClaim = true while active session + background SubAgent fill maxConcurrent")
	}

	// A second session cannot be admitted while the SubAgent holds slot 2.
	otherJob := &ClaimedSession{SessionID: "sess-2"}
	other, _ := pool.register(otherJob, func() {}, true)
	if other.active {
		t.Fatal("sess-2 acquired a slot past maxConcurrent while SubAgent held slot 2")
	}
	pool.remove(other)

	// Background SubAgent 2 must queue until a slot frees.
	bg2Done := make(chan error, 1)
	go func() {
		bg2Done <- pool.acquireSubagentSlot(context.Background(), "sa-bg-2", "sess-1", false)
	}()
	waitUntil(t, func() bool {
		pool.mu.Lock()
		defer pool.mu.Unlock()
		return len(pool.subagentQueue) == 1
	}, "sa-bg-2 did not enter subagentQueue")
	select {
	case err := <-bg2Done:
		t.Fatalf("sa-bg-2 admitted early while runner was full: %v", err)
	default:
	}

	// Parking the parent frees slot 1 -> sa-bg-2 immediately acquires it (occupied stays 2).
	pool.park(parent, pool.permitGeneration(parent))
	select {
	case err := <-bg2Done:
		if err != nil {
			t.Fatalf("sa-bg-2 acquire failed after parent parked: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("sa-bg-2 was not admitted after parent parked")
	}
	if got := pool.subagentSlots(); got != 2 {
		t.Fatalf("subagentSlots = %d, want 2", got)
	}
	if idle, _ := pool.admissionOccupancy(); idle != 0 {
		t.Fatalf("idleCapacity = %d, want 0 with 2 running SubAgents on max 2", idle)
	}

	// Releasing both SubAgents frees both slots and triggers capacityFreed.
	pool.claimRefusedForCapacity()
	pool.releaseSubagentSlot("sa-bg-1")
	if got := pool.subagentSlots(); got != 1 {
		t.Fatalf("subagentSlots after releasing sa-bg-1 = %d, want 1", got)
	}
	if idle, _ := pool.admissionOccupancy(); idle != 1 {
		t.Fatalf("idleCapacity = %d, want 1", idle)
	}
	if freed.Load() == 0 {
		t.Fatal("releasing a SubAgent slot did not signal capacityFreed")
	}
	pool.releaseSubagentSlot("sa-bg-2")
	if got := pool.subagentSlots(); got != 0 {
		t.Fatalf("subagentSlots after releasing both = %d, want 0", got)
	}
	if !pool.idleForTmpSweep() {
		t.Fatal("idleForTmpSweep = false after all SubAgents finished")
	}
}

func TestSubagentForegroundParentExemptionAvoidsDeadlock(t *testing.T) {
	pool := newSessionPool(1)
	parent, _ := pool.register(&ClaimedSession{SessionID: "sess-1"}, func() {}, true)
	if !parent.active {
		t.Fatal("parent did not acquire slot 1")
	}

	// First foreground local SubAgent reuses its active parent's slot -> no deadlock at maxConcurrent = 1.
	if err := pool.acquireSubagentSlot(context.Background(), "sa-fg-1", "sess-1", true); err != nil {
		t.Fatalf("first foreground SubAgent failed on maxConcurrent=1: %v", err)
	}
	if got := pool.subagentSlots(); got != 0 {
		t.Fatalf("subagentSlots = %d, want 0 (reusing parent turn slot)", got)
	}
	if idle, _ := pool.admissionOccupancy(); idle != 0 {
		t.Fatalf("idleCapacity = %d, want 0", idle)
	}

	// Second parallel foreground SubAgent queues because only one child reuses the parent's slot.
	fg2Done := make(chan error, 1)
	go func() {
		fg2Done <- pool.acquireSubagentSlot(context.Background(), "sa-fg-2", "sess-1", true)
	}()
	waitUntil(t, func() bool {
		pool.mu.Lock()
		defer pool.mu.Unlock()
		return len(pool.subagentQueue) == 1
	}, "sa-fg-2 did not queue")

	// Releasing sa-fg-1 hands the parent's lent slot to sa-fg-2.
	pool.releaseSubagentSlot("sa-fg-1")
	select {
	case err := <-fg2Done:
		if err != nil {
			t.Fatalf("sa-fg-2 failed after sa-fg-1 released: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("sa-fg-2 was not admitted after sa-fg-1 released")
	}

	// Detaching sa-fg-2 ends the parent exemption so it counts as its own slot.
	pool.detachSubagentSlot("sa-fg-2")
	if got := pool.subagentSlots(); got != 1 {
		t.Fatalf("subagentSlots after detach = %d, want 1", got)
	}
	pool.park(parent, pool.permitGeneration(parent))
	if idle, _ := pool.admissionOccupancy(); idle != 0 {
		t.Fatalf("idleCapacity after parent parked with detached SubAgent = %d, want 0", idle)
	}
	pool.releaseSubagentSlot("sa-fg-2")
	if idle, _ := pool.admissionOccupancy(); idle != 1 {
		t.Fatalf("idleCapacity after detached SubAgent ended = %d, want 1", idle)
	}
}

func TestSubagentQueueUnblocksOnCancelAndConcurrencyRaise(t *testing.T) {
	pool := newSessionPool(1)
	pool.register(&ClaimedSession{SessionID: "sess-1"}, func() {}, true)

	ctx, cancel := context.WithCancel(context.Background())
	cancelled := make(chan error, 1)
	go func() {
		cancelled <- pool.acquireSubagentSlot(ctx, "sa-cancel", "sess-1", false)
	}()
	waitUntil(t, func() bool {
		pool.mu.Lock()
		defer pool.mu.Unlock()
		return len(pool.subagentQueue) == 1
	}, "sa-cancel did not queue")

	cancel()
	select {
	case err := <-cancelled:
		if err == nil {
			t.Fatal("expected context error for cancelled queued SubAgent")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("cancelled queued SubAgent did not unblock")
	}
	pool.mu.Lock()
	left := len(pool.subagents) + len(pool.subagentQueue)
	pool.mu.Unlock()
	if left != 0 {
		t.Fatalf("leaked %d subagent entries after cancel", left)
	}

	// Raising maxConcurrent admits a queued background SubAgent.
	raised := make(chan error, 1)
	go func() {
		raised <- pool.acquireSubagentSlot(context.Background(), "sa-raise", "sess-1", false)
	}()
	waitUntil(t, func() bool {
		pool.mu.Lock()
		defer pool.mu.Unlock()
		return len(pool.subagentQueue) == 1
	}, "sa-raise did not queue")

	pool.applyConcurrency(2, nil)
	select {
	case err := <-raised:
		if err != nil {
			t.Fatalf("sa-raise failed after raising maxConcurrent: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("sa-raise was not admitted after raising maxConcurrent")
	}
	pool.releaseSubagentSlot("sa-raise")
}

func TestSubagentHeartbeatReportsSubagentSlots(t *testing.T) {
	pool := newSessionPool(4)
	if err := pool.acquireSubagentSlot(context.Background(), "sa-1", "", false); err != nil {
		t.Fatal(err)
	}
	if err := pool.acquireSubagentSlot(context.Background(), "sa-2", "", false); err != nil {
		t.Fatal(err)
	}
	var got HeartbeatRequest
	_, _, err := sendHeartbeatCycle(pool, newHeartbeatTelemetryProbe(time.Second, nil), HeartbeatRequest{}, func(req HeartbeatRequest) (*HeartbeatResponse, error) {
		got = req
		return &HeartbeatResponse{}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.SubagentSlots != 2 || got.IdleCapacity != 2 {
		t.Fatalf("heartbeat SubagentSlots=%d IdleCapacity=%d, want 2 and 2", got.SubagentSlots, got.IdleCapacity)
	}
	pool.releaseSubagentSlot("sa-1")
	pool.releaseSubagentSlot("sa-2")
}

func TestRemoteSubagentQueuesUntilTargetPoolSlotFrees(t *testing.T) {
	pool := newSessionPool(1)
	parent, _ := pool.register(&ClaimedSession{SessionID: "sess-busy"}, func() {}, true)

	var claimed atomic.Int32
	var stopped atomic.Int32
	var mu sync.Mutex
	var endedStatus string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/runner/subagent-runs/remote-q-1/claim":
			claimed.Add(1)
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"message":"ended"}`))
		case "/api/runner/subagent-runs/remote-q-2/claim":
			claimed.Add(1)
			w.WriteHeader(http.StatusConflict)
		case "/api/runner/subagent-runs/remote-q-2":
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			endedStatus, _ = body["status"].(string)
			mu.Unlock()
			stopped.Add(1)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"runId":"remote-q-2","status":"STOPPED","applied":true}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	waitRemoteSubagentsOnCleanup(t)
	tr := NewTransport(srv.URL, "tok")

	// Queue remote-q-1 and remote-q-2 while sess-busy holds the only slot.
	remoteSubagents.onHeartbeat(tr, []string{"remote-q-1", "remote-q-2"}, nil, false, pool)
	waitUntil(t, func() bool {
		pool.mu.Lock()
		defer pool.mu.Unlock()
		return len(pool.subagentQueue) == 2
	}, "remote SubAgents did not queue on full target pool")
	if claimed.Load() != 0 {
		t.Fatalf("remote SubAgent claimed %d times while runner was full, want 0", claimed.Load())
	}

	// Stopping queued remote-q-2 reports STOPPED immediately without claiming.
	remoteSubagents.onHeartbeat(tr, nil, []string{"remote-q-2"}, false, pool)
	waitUntil(t, func() bool { return stopped.Load() == 1 }, "queued remote-q-2 was not reported STOPPED")
	mu.Lock()
	gotStatus := endedStatus
	mu.Unlock()
	if gotStatus != subagentStatusStopped {
		t.Fatalf("stopped remote-q-2 status = %q, want %q", gotStatus, subagentStatusStopped)
	}
	if claimed.Load() != 0 {
		t.Fatalf("claimed = %d after stopping remote-q-2, want 0", claimed.Load())
	}

	// Parking sess-busy frees the slot -> remote-q-1 acquires it and calls /claim.
	pool.park(parent, pool.permitGeneration(parent))
	waitUntil(t, func() bool { return claimed.Load() == 1 }, "remote-q-1 did not claim after slot freed")
	waitUntil(t, func() bool { return pool.subagentSlots() == 0 }, "remote-q-1 did not release slot after 409 claim")
}

func TestSubagentQueueTelemetryAndImmediateHeartbeatPoke(t *testing.T) {
	pool := newSessionPool(1)
	var pokes atomic.Int32
	pool.onSubagentQueueChange = func() { pokes.Add(1) }

	if err := pool.acquireSubagentSlot(context.Background(), "sa-run-1", "", false); err != nil {
		t.Fatalf("sa-run-1 failed: %v", err)
	}
	if pokes.Load() != 0 {
		t.Fatalf("pokes = %d on immediate admission, want 0", pokes.Load())
	}

	// Queue sa-q-1 then sa-q-2 in FIFO order.
	q1Ctx, cancelQ1 := context.WithCancel(context.Background())
	defer cancelQ1()
	q1Done := make(chan bool, 1)
	go func() {
		waited, err := pool.acquireSubagentSlotTracked(q1Ctx, "sa-q-1", "", false)
		if err == nil {
			q1Done <- waited
		}
	}()
	waitUntil(t, func() bool {
		ids := pool.queuedSubagentRunIDs()
		return len(ids) == 1 && ids[0] == "sa-q-1"
	}, "sa-q-1 not visible in queuedSubagentRunIDs")

	q2Ctx, cancelQ2 := context.WithCancel(context.Background())
	q2Done := make(chan error, 1)
	go func() {
		_, err := pool.acquireSubagentSlotTracked(q2Ctx, "sa-q-2", "", false)
		q2Done <- err
	}()
	waitUntil(t, func() bool {
		ids := pool.queuedSubagentRunIDs()
		return len(ids) == 2 && ids[0] == "sa-q-1" && ids[1] == "sa-q-2"
	}, "FIFO order not preserved in queuedSubagentRunIDs")

	// Heartbeat cycle carries QueuedSubagentRunIDs in FIFO order.
	var got HeartbeatRequest
	_, _, err := sendHeartbeatCycle(pool, newHeartbeatTelemetryProbe(time.Second, nil), HeartbeatRequest{}, func(req HeartbeatRequest) (*HeartbeatResponse, error) {
		got = req
		return &HeartbeatResponse{}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.QueuedSubagentRunIDs) != 2 || got.QueuedSubagentRunIDs[0] != "sa-q-1" || got.QueuedSubagentRunIDs[1] != "sa-q-2" {
		t.Fatalf("heartbeat QueuedSubagentRunIDs = %v, want [sa-q-1 sa-q-2]", got.QueuedSubagentRunIDs)
	}

	// Cancelling sa-q-2 removes it from the queue and pokes heartbeat.
	beforeCancel := pokes.Load()
	cancelQ2()
	if err := <-q2Done; err == nil {
		t.Fatal("expected context cancel error for sa-q-2")
	}
	waitUntil(t, func() bool {
		ids := pool.queuedSubagentRunIDs()
		return len(ids) == 1 && ids[0] == "sa-q-1" && pokes.Load() > beforeCancel
	}, "cancelling sa-q-2 did not shrink queue and poke heartbeat")

	// Releasing sa-run-1 admits sa-q-1 with waited=true and empties queue.
	beforeDrain := pokes.Load()
	pool.releaseSubagentSlot("sa-run-1")
	select {
	case waited := <-q1Done:
		if !waited {
			t.Fatal("sa-q-1 waited = false, want true")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("sa-q-1 was not admitted after slot release")
	}
	if ids := pool.queuedSubagentRunIDs(); len(ids) != 0 {
		t.Fatalf("queuedSubagentRunIDs after drain = %v, want empty", ids)
	}
	if pokes.Load() <= beforeDrain {
		t.Fatalf("drain did not poke heartbeat: pokes=%d before=%d", pokes.Load(), beforeDrain)
	}
	pool.releaseSubagentSlot("sa-q-1")
}

// waitRemoteSubagentsOnCleanup cancels any remote SubAgent this process is hosting when the test ends and waits for
// its goroutine to finish, before the test's server and directories close.
func waitRemoteSubagentsOnCleanup(t *testing.T) {
	t.Helper()
	t.Cleanup(func() {
		remoteSubagents.mu.Lock()
		var tasks []*remoteSubagentTask
		for _, task := range remoteSubagents.runs {
			task.cancel()
			tasks = append(tasks, task)
		}
		remoteSubagents.mu.Unlock()
		deadline := time.After(30 * time.Second)
		for _, task := range tasks {
			select {
			case <-task.done:
			case <-deadline:
				t.Errorf("remote SubAgent %s kept running after its context was cancelled", task.runID)
				return
			}
		}
	})
}
