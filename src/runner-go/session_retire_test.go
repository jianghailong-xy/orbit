package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

const (
	retireA = "0a000000-0000-4000-8000-00000000000a"
	retireB = "0b000000-0000-4000-8000-00000000000b"
	retireC = "0c000000-0000-4000-8000-00000000000c"
)

// retireRig is a pool on a fake clock, its sessions registered cold as a reclaim registers them, each with a cancel
// that records that it was called.
type retireRig struct {
	clock     *fakePoolClock
	pool      *sessionPool
	cancelled map[string]int
}

func newRetireRig(t *testing.T, ids ...string) (*retireRig, map[string]*liveSession) {
	t.Helper()
	r := &retireRig{clock: newFakePoolClock(), cancelled: map[string]int{}}
	r.pool = newSessionPoolWithClock(4, r.clock)
	live := map[string]*liveSession{}
	for _, id := range ids {
		id := id
		s, added := r.pool.register(poolJob(id), func() { r.cancelled[id]++ }, false)
		if !added {
			t.Fatalf("session %s was not registered", id)
		}
		live[id] = s
	}
	return r, live
}

func (r *retireRig) retire(needed func(string) bool) []string {
	return r.pool.retireCold(supervisorRetireAfterDefault, needed).retired
}

func assertRetired(t *testing.T, got []string, want ...string) {
	t.Helper()
	if len(got) == 0 && len(want) == 0 {
		return
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("retired %v, want %v", got, want)
	}
}

// A supervisor cold for supervisorRetireAfter with nothing needing it retires: detached without finalizing, as a
// takeover detaches it, and once its run has ended it is out of the pool with its checkout's fence down, so its next
// claim starts a new supervisor and a merge is not refused.
func TestAColdSupervisorRetiresAfterSupervisorRetireAfter(t *testing.T) {
	r, live := newRetireRig(t, retireA)
	r.clock.Advance(supervisorRetireAfterDefault - time.Nanosecond)
	assertRetired(t, r.retire(nil))
	if r.pool.isDetaching(live[retireA]) || r.cancelled[retireA] != 0 {
		t.Fatal("a supervisor cold for less than supervisorRetireAfter was detached")
	}

	r.clock.Advance(time.Nanosecond)
	sweep := r.pool.retireCold(supervisorRetireAfterDefault, nil)
	assertRetired(t, sweep.retired, retireA)
	if sweep.supervised != 0 {
		t.Fatalf("%d supervisor(s) left besides the retired one, want 0", sweep.supervised)
	}
	if !r.pool.isDetaching(live[retireA]) || r.cancelled[retireA] != 1 {
		t.Fatalf("the retired supervisor is not detaching (cancel called %d time(s))", r.cancelled[retireA])
	}
	if done, ok := r.pool.detachingDone(retireA); !ok || done == nil {
		t.Fatal("a takeover would not find the retired supervisor detaching")
	}
	// What the supervisor's run does on a detach: it ends without finalizing, and the wrapper finishes it.
	r.pool.finish(live[retireA])
	if r.pool.count() != 0 {
		t.Fatalf("%d supervisor(s) in the pool after the retired one finished, want 0", r.pool.count())
	}
	r.pool.mu.Lock()
	fence := r.pool.worktreeOps[retireA]
	r.pool.mu.Unlock()
	if fence != nil {
		t.Fatalf("the retired session's checkout is still fenced (%+v): its merges would be refused as superseded", *fence)
	}
	// Its next claim registers a new supervisor (startSession's path for a session the pool does not hold).
	if _, added := r.pool.register(poolJob(retireA), func() {}, true); !added {
		t.Fatal("the retired session's next claim found a supervisor still registered")
	}
}

// Cold is measured from the engine's stop, not from the supervisor's start: a supervisor whose turn ended and whose
// warm engine was then recycled retires supervisorRetireAfter after the engine stopped. A warm one never does.
func TestColdIsMeasuredFromTheEnginesStop(t *testing.T) {
	r, _ := newRetireRig(t)
	s := registerPoolSession(t, r.pool, retireA, true)
	cancelled := 0
	gen := startPoolEngine(t, r.pool, s, &cancelled)
	parkPoolSession(r.pool, s)
	r.clock.Advance(supervisorRetireAfterDefault + time.Hour)
	assertRetired(t, r.retire(nil))

	r.pool.mu.Lock()
	cancel := r.pool.requestEvictLocked(s) // LRU pressure recycles the warm engine
	r.pool.mu.Unlock()
	if cancel == nil {
		t.Fatal("the warm engine was not recycled")
	}
	r.clock.Advance(10 * time.Minute)
	assertRetired(t, r.retire(nil)) // its engine is still stopping: not cold yet
	if !r.pool.engineStopped(s, gen) {
		t.Fatal("the recycled engine's stop was not a silent eviction")
	}
	r.clock.Advance(supervisorRetireAfterDefault - time.Nanosecond)
	assertRetired(t, r.retire(nil))
	r.clock.Advance(time.Nanosecond)
	assertRetired(t, r.retire(nil), retireA)
}

// A claim that wakes a cold supervisor starts its cold time over: one cold for most of supervisorRetireAfter, then
// claimed, does not retire when the first stretch would have run out.
func TestAClaimStartsTheColdTimeOver(t *testing.T) {
	r, live := newRetireRig(t, retireA)
	r.clock.Advance(supervisorRetireAfterDefault - time.Minute)
	if _, ok := r.pool.activate(poolJob(retireA)); !ok {
		t.Fatal("the claim did not wake the cold supervisor")
	}
	r.clock.Advance(time.Hour)
	assertRetired(t, r.retire(nil)) // the claim's turn holds its permit
	cancelled := 0
	gen := startPoolEngine(t, r.pool, live[retireA], &cancelled)
	parkPoolSession(r.pool, live[retireA])
	r.pool.mu.Lock()
	r.pool.requestEvictLocked(live[retireA])
	r.pool.mu.Unlock()
	r.pool.engineStopped(live[retireA], gen)
	r.clock.Advance(supervisorRetireAfterDefault - time.Nanosecond)
	assertRetired(t, r.retire(nil))
	r.clock.Advance(time.Nanosecond)
	assertRetired(t, r.retire(nil), retireA)
}

// One with a job running, an adopted job waiting for a host, or a SubAgent (a workflow counts as one) does not retire,
// however long it has been cold; once that ends it does, with no second wait.
func TestAColdSupervisorThePoolKnowsIsNeededDoesNotRetire(t *testing.T) {
	cases := []struct {
		name string
		need func(r *retireRig, s *liveSession) (end func())
	}{
		{"a runner-hosted job", func(r *retireRig, s *liveSession) func() {
			r.pool.holdWorktreeForRunnerJob(s.id, "job-1", "npm test")
			return func() { r.pool.releaseWorktreeBackgroundJob(s.id, "job-1") }
		}},
		{"an adopted job no supervisor hosts yet", func(r *retireRig, s *liveSession) func() {
			r.pool.keepHostlessJob(s.id, &bgJob{})
			return func() { r.pool.takeHostlessJobs(s.id) }
		}},
		{"a SubAgent", func(r *retireRig, s *liveSession) func() {
			return r.pool.setSubagentProbe(s, func() bool { return true })
		}},
		{"a merge in its checkout", func(r *retireRig, s *liveSession) func() {
			r.pool.mu.Lock()
			r.pool.worktreeOps[s.id] = &worktreeOperationState{running: true, done: make(chan struct{})}
			r.pool.mu.Unlock()
			return func() {
				r.pool.mu.Lock()
				delete(r.pool.worktreeOps, s.id)
				r.pool.mu.Unlock()
			}
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r, live := newRetireRig(t, retireA, retireB)
			end := c.need(r, live[retireA])
			r.clock.Advance(supervisorRetireAfterDefault + time.Hour)
			assertRetired(t, r.retire(nil), retireB)
			if r.pool.isDetaching(live[retireA]) {
				t.Fatal("the needed supervisor was detached")
			}
			end()
			assertRetired(t, r.retire(nil), retireA)
		})
	}
}

// One whose approval card is being read in this process does not retire until the reader has its answer.
func TestAColdSupervisorWithAnApprovalReaderDoesNotRetire(t *testing.T) {
	decided := make(chan struct{})
	reading := make(chan struct{}, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !strings.HasSuffix(req.URL.Path, "/approvals/approval-1") {
			http.NotFound(w, req)
			return
		}
		select {
		case reading <- struct{}{}:
		default:
		}
		select {
		case <-decided:
			_, _ = w.Write([]byte(`{"status":"APPROVED"}`))
		case <-time.After(20 * time.Millisecond):
			_, _ = w.Write([]byte(`{"status":"PENDING"}`))
		}
	}))
	defer server.Close()
	tr := NewTransport(server.URL, "runner-token")
	needed := supervisorNeededOutsidePool(tr)

	r, _ := newRetireRig(t, retireA, retireB)
	answered := make(chan error, 1)
	go func() {
		_, err := awaitApprovalDecision(context.Background(), tr, retireA, "approval-1")
		answered <- err
	}()
	<-reading
	r.clock.Advance(supervisorRetireAfterDefault + time.Hour)
	assertRetired(t, r.retire(needed), retireB)

	close(decided)
	if err := <-answered; err != nil {
		t.Fatalf("the approval reader ended with %v", err)
	}
	assertRetired(t, r.retire(needed), retireA)
}

// One whose event stream holds what an earlier process could not send, or whose spool keeps a turn completion still to
// be sent, does not retire.
func TestAColdSupervisorWithHeldEventsDoesNotRetire(t *testing.T) {
	events := linkEventsWithoutSender(t)
	spoolLeftBehind(t, linkSpoolDir(), retireA, 1, 3, "turn-0")
	stream := events.open(retireA)
	defer stream.release()
	if held, _ := stream.holding(); held == 0 {
		t.Fatal("the stream holds none of the events left in its spool")
	}
	completions := filepath.Join(linkSpoolDir(), spoolNamePart(decodeSessionID(retireB)))
	if err := os.MkdirAll(completions, 0o700); err != nil {
		t.Fatal(err)
	}
	kept := filepath.Join(completions, turnCompletionPrefix+"turn-1"+turnCompletionSuffix)
	if err := os.WriteFile(kept, []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	tr := NewTransport("http://127.0.0.1:1", "runner-token")
	tr.link = &linkMode{t: tr, events: events}
	needed := supervisorNeededOutsidePool(tr)

	r, _ := newRetireRig(t, retireA, retireB, retireC)
	r.clock.Advance(supervisorRetireAfterDefault + time.Hour)
	assertRetired(t, r.retire(needed), retireC)

	if err := os.Remove(kept); err != nil {
		t.Fatal(err)
	}
	assertRetired(t, r.retire(needed), retireB)
}

// No supervisor retires while a claim is in flight: its answer may name any of them.
func TestAClaimInFlightPreventsRetirement(t *testing.T) {
	r, live := newRetireRig(t, retireA)
	r.clock.Advance(supervisorRetireAfterDefault + time.Hour)
	r.pool.setClaimInFlight(true)
	assertRetired(t, r.retire(nil))
	if r.pool.isDetaching(live[retireA]) {
		t.Fatal("a supervisor was detached while a claim was in flight")
	}
	r.pool.setClaimInFlight(false)
	assertRetired(t, r.retire(nil), retireA)
}

// A claim that begins while retireCold asks the rest of the process about its candidates stops their retirement too.
func TestAClaimBeginningMidSweepPreventsRetirement(t *testing.T) {
	r, live := newRetireRig(t, retireA)
	r.clock.Advance(supervisorRetireAfterDefault + time.Hour)
	sweep := r.pool.retireCold(supervisorRetireAfterDefault, func(string) bool {
		r.pool.setClaimInFlight(true)
		return false
	})
	assertRetired(t, sweep.retired)
	if !sweep.claimInFlight {
		t.Fatal("the sweep does not say a claim stopped it")
	}
	if r.pool.isDetaching(live[retireA]) {
		t.Fatal("a supervisor was detached after a claim began")
	}
}

// supervisorRetireAfter is a setting of the runner's config, 30 minutes when it is absent or not a positive duration.
func TestSupervisorRetireAfterSetting(t *testing.T) {
	for raw, want := range map[string]time.Duration{
		"": 30 * time.Minute, "2m": 2 * time.Minute, "1h30m": 90 * time.Minute, "0": 30 * time.Minute,
		"-5m": 30 * time.Minute, "soon": 30 * time.Minute,
	} {
		if got := (&RunnerConfig{SupervisorRetireAfter: raw}).supervisorRetireAfter(); got != want {
			t.Errorf("supervisorRetireAfter %q reads as %s, want %s", raw, got, want)
		}
	}
}

// The sweep says where every supervisor it leaves stands: warm or at work, cold briefly, or cold for longer and needed,
// by the pool or by the rest of the process.
func TestARetireSweepCountsWhatItLeaves(t *testing.T) {
	r, _ := newRetireRig(t, retireA, retireB, retireC)
	registerPoolSession(t, r.pool, "0d000000-0000-4000-8000-00000000000d", true) // holds a turn permit
	r.pool.holdWorktreeForRunnerJob(retireA, "job-1", "npm test")
	r.clock.Advance(supervisorRetireAfterDefault)
	registerPoolSession(t, r.pool, "0e000000-0000-4000-8000-00000000000e", false) // cold, but only just
	sweep := r.pool.retireCold(supervisorRetireAfterDefault, func(id string) bool { return id == retireB })
	assertRetired(t, sweep.retired, retireC)
	want := retireSweep{retired: sweep.retired, supervised: 4, atWork: 1, coldBriefly: 1, neededInPool: 1, neededOutside: 1}
	if !reflect.DeepEqual(sweep, want) {
		t.Fatalf("sweep = %+v, want %+v", sweep, want)
	}
	if got := sweep.String(); !strings.Contains(got, "4 supervised: 1 warm or at work, 1 cold for less than supervisorRetireAfter, 2 cold for longer and needed (1 by a job") {
		t.Fatalf("the sweep reads %q", got)
	}
}
