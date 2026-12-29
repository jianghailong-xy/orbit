package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// Supervise by need (session_attach.go, docs/design/runner-sync-at-scale.md §5.2, §5.3): the startup reclaim reads the
// sessions a supervisor is needed for and the ones only this runner knows need one, and nothing else; an attach list
// takes on what is not a claim; a control plane that does not read by need gets the whole snapshot, as before.

// startStartupReclaimByNeed is the startup reclaim as runLoop wires it for a runner that supervises by need: the read by
// need first (reclaimNeededSessions), and from a control plane that does not read by need the whole snapshot instead
// (reclaimWaitedOnSessions, the rest read in the background). By need, the idle phase's refresh reads the sessions still
// waiting for their takeovers, by id.
func startStartupReclaimByNeed(t *testing.T, srv *httptest.Server, maxConcurrent int, named []string) *startupReclaimRig {
	t.Helper()
	rig := newStartupReclaimRig(t, srv, maxConcurrent)
	pending, idle, setAside, err := reclaimNeededSessions(rig.ctx, rig.tr, rig.pool.reclaimStates, rig.prepare, named)
	rig.byNeed = true
	if errors.Is(err, errReclaimUnfiltered) {
		rig.byNeed = false
		pending, idle, setAside, err = reclaimWaitedOnSessions(rig.ctx, rig.tr, rig.pool.reclaimStates, rig.prepare)
	}
	if err != nil || len(setAside) > 0 {
		t.Fatalf("startup reclaim: set aside %v, err %v", setAside, err)
	}
	refresh := func(ctx context.Context) ([]ReclaimSession, error) { return reclaimSnapshot(ctx, rig.tr) }
	if rig.byNeed {
		refresh = func(ctx context.Context) ([]ReclaimSession, error) {
			return reclaimRows(ctx, func(ctx context.Context) (*ReclaimResponse, error) {
				return readNamedOrWhole(ctx, rig.tr, rig.starter.awaitingIDs())
			})
		}
	}
	rig.startStarter(pending, idle, !rig.byNeed, refresh)
	return rig
}

// attach is the claim loop's attach of the sessions a heartbeat answer named (runloop.go): read by id, taken over by
// reclaimSessions' rules, and each one handed back started.
func (rig *startupReclaimRig) attach(ids ...string) []reclaimedStart {
	rig.t.Helper()
	recovered, setAside, err := reclaimNamedSessions(rig.ctx, rig.tr, rig.pool.reclaimStates, rig.prepare, ids, false)
	if err != nil || len(setAside) > 0 {
		rig.t.Fatalf("attach of %v: set aside %v, err %v", ids, setAside, err)
	}
	startAttached(rig.pool, recovered, func(p reclaimedStart) { rig.startSession(p.job, p.initiallyActive) }, nil, nil, nil).wait()
	return recovered
}

func (s *idleFakeServer) takeoversOf(id string) int {
	n := 0
	for _, answered := range s.takeoversAnswered() {
		if answered == id {
			n++
		}
	}
	return n
}

func (s *idleFakeServer) ownerOf(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.owner[id]
}

func (s *idleFakeServer) queriesAsked() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.queries...)
}

// rowOf is the snapshot row of id, as the fake answers it now.
func (s *idleFakeServer) rowOf(id string) ReclaimSession {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, row := range s.snapshot {
		if row.SessionID == id {
			row.Status, row.LeaseOwner = s.status[id], s.owner[id]
			return row
		}
	}
	return ReclaimSession{}
}

// The startup reclaim by need reads scope=needed and then, by id, the sessions only this runner knows need a host that
// the first read did not list, and nothing more: 300 open sessions, of which seven are taken on. The RUNNING and PENDING
// ones are taken over before the claim loop would open, the idle needed ones and the named ones in the background, each
// phase in ascending id order, and every one gets one supervisor. The 293 dormant sessions get no row, no takeover and
// no supervisor, and keep the lease of the process before.
func TestTheStartupReclaimReadsByNeedAndNothingElse(t *testing.T) {
	var snapshot []ReclaimSession
	for i := 0; i < 300; i++ {
		status := stAwaitingInput
		switch i {
		case 7, 120:
			status = stRunning
		case 64:
			status = stPending
		}
		snapshot = append(snapshot, ReclaimSession{SessionID: idleTestID(i), Status: status, LeaseOwner: "old-process", Provider: providerClaude})
	}
	// Needed as the control plane sees it: the three waited on, and two idle ones (a Merge pending, a bg_run job).
	needed := map[string]bool{}
	for _, i := range []int{7, 64, 120, 33, 250} {
		needed[idleTestID(i)] = true
	}
	// Named by this runner: one with adopted jobs, one whose spool holds events, one the first read lists already,
	// and one that is not this runner's open session any more.
	named := []string{idleTestID(90), idleTestID(180), idleTestID(33), idleTestID(999)}
	fake := newIdleFakeServer(snapshot, time.Millisecond)
	fake.batch = true
	fake.honorStatus = true
	fake.needed = needed
	srv := httptest.NewServer(fake)
	defer srv.Close()

	rig := startStartupReclaimByNeed(t, srv, 8, named)
	if !rig.byNeed {
		t.Fatal("a control plane that reads by need was read for the whole snapshot")
	}
	if got := len(rig.pending); got != 3 {
		t.Fatalf("%d sessions taken over before the claim loop would open, want the 3 RUNNING and PENDING ones", got)
	}
	rig.finish()

	if got := fake.queriesAsked(); !slices.Equal(got, []string{"scope=needed", "ids=3"}) {
		t.Fatalf("the reclaims asked for %q, want the needed rows, then by id the 3 named ones the first read did not list", got)
	}
	supervised := map[string]bool{}
	for _, i := range []int{7, 33, 64, 90, 120, 180, 250} {
		supervised[idleTestID(i)] = true
	}
	want := []string{idleTestID(7), idleTestID(64), idleTestID(120), idleTestID(33), idleTestID(90), idleTestID(180), idleTestID(250)}
	if got := fake.takeoversAnswered(); !slices.Equal(got, want) {
		t.Fatalf("takeovers answered %v, want the waited-on sessions, then the idle needed and named ones, each in ascending id order", got)
	}
	rig.ledger.mu.Lock()
	defer rig.ledger.mu.Unlock()
	for _, row := range snapshot {
		id := row.SessionID
		if wantN := map[bool]int{true: 1}[supervised[id]]; rig.ledger.registered[id] != wantN {
			t.Errorf("session %s got %d supervisors, want %d", id, rig.ledger.registered[id], wantN)
		}
		if !supervised[id] && fake.ownerOf(id) != "old-process" {
			t.Errorf("dormant session %s was taken over", id)
		}
	}
	if len(rig.ledger.overlapped) > 0 || len(rig.pool.reclaiming) != 0 || len(rig.starter.setAside()) > 0 {
		t.Fatalf("overlapped %v, still reclaiming %v, set aside %v", rig.ledger.overlapped, rig.pool.reclaiming, rig.starter.setAside())
	}
}

// byNeedRig is a runner that supervises by need, started against one needed session and one dormant one, which the
// tests below attach and claim.
func byNeedRig(t *testing.T) (*startupReclaimRig, *idleFakeServer, string) {
	t.Helper()
	snapshot := []ReclaimSession{
		{SessionID: idleTestID(1), Status: stRunning, LeaseOwner: "old-process", Provider: providerClaude},
		{SessionID: idleTestID(2), Status: stAwaitingInput, LeaseOwner: "old-process", Provider: providerClaude},
	}
	dormant := idleTestID(2)
	fake := newIdleFakeServer(snapshot, time.Millisecond)
	fake.batch = true
	fake.needed = map[string]bool{idleTestID(1): true}
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)
	rig := startStartupReclaimByNeed(t, srv, 4, nil)
	rig.finish()
	rig.ledger.mu.Lock()
	defer rig.ledger.mu.Unlock()
	if rig.ledger.registered[dormant] != 0 || fake.takeoversOf(dormant) != 0 {
		t.Fatal("the dormant session was taken on at startup")
	}
	return rig, fake, dormant
}

// claimOf is the claim of id as the control plane answers it: the row moved to RUNNING, naming leaseOwner.
func claimOf(fake *idleFakeServer, id, leaseOwner string) *ClaimedSession {
	fake.mu.Lock()
	fake.status[id] = stRunning
	fake.mu.Unlock()
	job := claimedSessionFromReclaim(fake.rowOf(id))
	job.Reclaimed = false
	job.LeaseOwner = leaseOwner
	return job
}

// requireOneActiveSupervisor fails the test unless id has exactly one supervisor, active, and none overlapped.
func requireOneActiveSupervisor(t *testing.T, rig *startupReclaimRig, id string) {
	t.Helper()
	rig.ledger.mu.Lock()
	registered, overlapped := rig.ledger.registered[id], append([]string(nil), rig.ledger.overlapped...)
	rig.ledger.mu.Unlock()
	if registered != 1 || len(overlapped) > 0 {
		t.Fatalf("session %s got %d supervisors (overlapped %v), want one", id, registered, overlapped)
	}
	if snap, _ := rig.pool.heartbeatSnapshot(); snap[id].supervisor == nil || !rig.pool.isActive(snap[id].supervisor) {
		t.Fatalf("session %s has no active supervisor", id)
	}
}

// An attach, then a claim of the same session. A Merge on the dormant session has the control plane name it to attach:
// it is read by id, taken over from the process before, and started cold. The message that follows is claimed after
// that takeover, so the claim names this process; its takeover passes, and its start wakes the supervisor the attach
// made rather than make a second.
func TestAnAttachedSessionIsTheSupervisorItsLaterClaimWakes(t *testing.T) {
	rig, fake, dormant := byNeedRig(t)
	fake.mu.Lock()
	fake.needed[dormant] = true // a Merge pending on it
	fake.mu.Unlock()
	started := rig.attach(dormant)
	if len(started) != 1 || started[0].initiallyActive {
		t.Fatalf("attach started %+v, want the dormant session, cold", started)
	}
	if owner := fake.ownerOf(dormant); owner != rig.tr.leaseOwner {
		t.Fatalf("after the attach the lease is %q's, want this process's", owner)
	}
	if err := rig.claim(claimOf(fake, dormant, rig.tr.leaseOwner)); err != nil {
		t.Fatalf("the claim after the attach failed: %v", err)
	}
	requireOneActiveSupervisor(t, rig, dormant)
	if n := fake.takeoversOf(dormant); n != 2 {
		t.Fatalf("the session was taken over %d times, want twice: the attach's, then the claim's", n)
	}
}

// Attached sessions whose starts hang on their checkouts hold no claim up. On 2026-12-29 the claim loop started 200 of
// them itself, one after another, for 17 minutes. Every worker is stuck here: the attach has returned all the same, a
// claim for a session no worker has come to starts it at once and only once, and the reconciliations stay shut until
// the last start has ended.
func TestAnAttachWithSlowStartsHoldsNoClaimUp(t *testing.T) {
	pool := newSessionPool(4)
	const sessions = reclaimStartWorkers + 2
	release := make(chan struct{})
	entered := make(chan string, sessions)
	var mu sync.Mutex
	starts := map[string]int{}
	fences := map[string]bool{}
	var recovered []reclaimedStart
	for i := 0; i < sessions; i++ {
		id := idleTestID(i)
		recovered = append(recovered, reclaimedStart{job: poolJob(id), status: stAwaitingInput, endTakeover: func() {
			mu.Lock()
			defer mu.Unlock()
			fences[id] = true
		}})
	}
	claimed := idleTestID(sessions - 1)
	finished := make(chan struct{})
	returned := make(chan *reclaimStarter, 1)
	go func() {
		returned <- startAttached(pool, recovered, func(p reclaimedStart) {
			mu.Lock()
			starts[p.job.SessionID]++
			mu.Unlock()
			if p.job.SessionID != claimed {
				entered <- p.job.SessionID
				<-release
			}
			pool.register(p.job, func() {}, false)
		}, nil, nil, func() { close(finished) })
	}()
	var starter *reclaimStarter
	select {
	case starter = <-returned:
	case <-time.After(10 * time.Second):
		t.Fatal("the attach waits for its sessions' starts: the claim loop would be held behind them")
	}
	for i := 0; i < reclaimStartWorkers; i++ {
		select {
		case <-entered:
		case <-time.After(10 * time.Second):
			t.Fatal("the workers did not start the attached sessions")
		}
	}
	if !pool.canClaim() || starter.finished() {
		t.Fatalf("canClaim %v, finished %v with cold starts under way, want true and false", pool.canClaim(), starter.finished())
	}
	settled := make(chan struct{})
	go func() { starter.settle(claimed); close(settled) }()
	select {
	case <-settled:
	case <-time.After(10 * time.Second):
		t.Fatal("a claim for an attached session waited for the sessions ahead of it")
	}
	if !pool.ids()[claimed] {
		t.Fatal("the claimed session has no supervisor after settling")
	}
	close(release)
	select {
	case <-finished:
	case <-time.After(10 * time.Second):
		t.Fatal("the attach never finished")
	}
	mu.Lock()
	defer mu.Unlock()
	for _, p := range recovered {
		if id := p.job.SessionID; starts[id] != 1 || !fences[id] || pool.isReclaiming(id) {
			t.Errorf("session %s: %d starts, fence ended %v, still reclaiming %v", id, starts[id], fences[id], pool.isReclaiming(id))
		}
	}
}

// A claim, then an attach of the same session. The claim comes first, naming the process before, and starts the
// session active. The attach list of a beat sent before that supervisor existed names it as well: its row now names
// this process, and the pool holds it active, so reclaimSessions' rules pass it over, with no takeover and no start.
func TestAnAttachAfterAClaimLeavesTheClaimsSupervisorAlone(t *testing.T) {
	rig, fake, dormant := byNeedRig(t)
	if err := rig.claim(claimOf(fake, dormant, "old-process")); err != nil {
		t.Fatalf("the claim failed: %v", err)
	}
	fake.mu.Lock()
	fake.needed[dormant] = true // RUNNING: needed, and unsupervised as far as that beat said
	fake.mu.Unlock()
	if started := rig.attach(dormant); len(started) != 0 {
		t.Fatalf("the attach after the claim started %+v, want nothing", started)
	}
	requireOneActiveSupervisor(t, rig, dormant)
	if n := fake.takeoversOf(dormant); n != 1 {
		t.Fatalf("the session was taken over %d times, want once, by its claim", n)
	}
}

// A control plane without the reclaim's filters (before step 2) ignores scope=needed and answers every row without the
// echo: the runner reads the whole snapshot as it did before, the RUNNING and PENDING rows before the claim loop opens
// and the idle rest in the background, and supervises every open session, since that control plane names nothing to
// attach. The named sessions are not read by id: the whole snapshot holds them.
func TestTheStartupReclaimReadsTheWholeSnapshotWithoutTheScopeEcho(t *testing.T) {
	snapshot, waitedOn, idleIDs := restSnapshot(40)
	fake := newIdleFakeServer(snapshot, time.Millisecond)
	fake.batch = true
	fake.honorStatus = true // the status filter predates scope=needed
	srv := httptest.NewServer(fake)
	defer srv.Close()

	rig := startStartupReclaimByNeed(t, srv, 8, []string{idleIDs[3]})
	if rig.byNeed {
		t.Fatal("an answer without the scope echo was read as a reclaim by need")
	}
	rig.finish()
	if got := fake.queriesAsked(); !slices.Equal(got, []string{"scope=needed", "status=RUNNING,PENDING", ""}) {
		t.Fatalf("the reclaims asked for %q, want the read by need, then the waited-on rows and the whole snapshot", got)
	}
	if got := fake.takeoversAnswered(); !slices.Equal(got, append(append([]string(nil), waitedOn...), idleIDs...)) {
		t.Fatalf("takeovers answered %v, want every session: the waited-on ones, then the idle ones", got)
	}
	rig.ledger.mu.Lock()
	defer rig.ledger.mu.Unlock()
	for _, row := range snapshot {
		if rig.ledger.registered[row.SessionID] != 1 || !rig.restReclaimed[row.SessionID] {
			t.Fatalf("session %s got %d supervisors (in the prune's held set: %v), want 1", row.SessionID,
				rig.ledger.registered[row.SessionID], rig.restReclaimed[row.SessionID])
		}
	}
}

// A rolling upgrade: the read by need is paged, its first two pages come from a replica that reads by need, and the
// third from one that does not, without the echo. Nothing more of it is read and nothing of it is taken over; the
// runner reads the whole snapshot instead, and supervises every open session.
func TestAScopeEchoMissingMidReadFallsBackToTheWholeSnapshot(t *testing.T) {
	var snapshot []ReclaimSession
	needed := map[string]bool{}
	for i := 0; i < 50; i++ {
		status := stAwaitingInput
		if i == 3 || i == 41 {
			status = stRunning
		}
		id := idleTestID(i)
		if i%5 != 0 {
			needed[id] = true
		}
		snapshot = append(snapshot, ReclaimSession{SessionID: id, Status: status, LeaseOwner: "old-process", Provider: providerClaude})
	}
	fake := newIdleFakeServer(snapshot, 0)
	fake.batch = true
	fake.honorStatus = true
	fake.needed = needed
	fake.pageSize, fake.echoPages = 10, 2
	srv := httptest.NewServer(fake)
	defer srv.Close()

	rig := startStartupReclaimByNeed(t, srv, 8, nil)
	if rig.byNeed {
		t.Fatal("a read by need with a page missing the echo was taken as one")
	}
	rig.finish()
	if got := fake.queriesAsked(); len(got) < 4 || !slices.Equal(got[:4], []string{"scope=needed", "scope=needed", "scope=needed", "status=RUNNING,PENDING"}) {
		t.Fatalf("the reclaims asked for %q, want three pages by need, the third without the echo, then the whole snapshot's read", got)
	}
	rig.ledger.mu.Lock()
	defer rig.ledger.mu.Unlock()
	for _, row := range snapshot {
		if rig.ledger.registered[row.SessionID] != 1 {
			t.Fatalf("session %s got %d supervisors, want 1: the whole snapshot is supervised", row.SessionID, rig.ledger.registered[row.SessionID])
		}
	}
	if n := len(fake.takeoversAnswered()); n != len(snapshot) {
		t.Fatalf("%d takeovers answered, want one per session: the read by need took nothing over", n)
	}
}

// ids= names sessions in public ids, at most reclaimIDsMax a request; an answer with a row that was not named is a
// control plane that ignored the filter, and nothing more is read.
func TestAReadByIDNamesPublicIDsAndRefusesAnAnswerItDidNotAskFor(t *testing.T) {
	var ids []string
	for i := 0; i < 450; i++ {
		ids = append(ids, idleTestID(i))
	}
	var asked []string
	honour := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("ids")
		asked = append(asked, q)
		named := strings.Split(q, ",")
		var rows []string
		if honour {
			// A control plane that reads by id answers the named rows, in its own spelling.
			for _, id := range named[:2] {
				rows = append(rows, fmt.Sprintf(`{"sessionId":%q}`, decodeSessionID(id)))
			}
		} else {
			rows = append(rows, fmt.Sprintf(`{"sessionId":%q}`, decodeSessionID(named[0])), `{"sessionId":"0190ffff-0000-7000-8000-00000000ffff"}`)
		}
		_, _ = fmt.Fprintf(w, `{"sessions":[%s]}`, strings.Join(rows, ","))
	}))
	defer srv.Close()
	tr := NewTransport(srv.URL, "token")

	rec, err := tr.reclaimNamed(context.Background(), ids)
	if err != nil || len(rec.Sessions) != 6 {
		t.Fatalf("reclaimNamed = %+v, %v; want two rows from each of three requests", rec, err)
	}
	if len(asked) != 3 || len(strings.Split(asked[0], ",")) != reclaimIDsMax || len(strings.Split(asked[2], ",")) != 50 {
		t.Fatalf("asked %d requests, naming %d, ..., %d; want 200, 200 and 50", len(asked), len(strings.Split(asked[0], ",")), len(strings.Split(asked[len(asked)-1], ",")))
	}
	if first := strings.Split(asked[0], ",")[0]; first != publicID(ids[0]) {
		t.Fatalf("the first id went as %q, want its public id %q", first, publicID(ids[0]))
	}
	if rec, err := tr.reclaimNamed(context.Background(), nil); err != nil || len(rec.Sessions) != 0 || len(asked) != 3 {
		t.Fatalf("no ids read %+v, %v, asking %d times in all; want nothing read", rec, err, len(asked))
	}

	honour, asked = false, nil
	if _, err := tr.reclaimNamed(context.Background(), ids); !errors.Is(err, errReclaimUnfiltered) {
		t.Fatalf("an answer with a row not named = %v, want errReclaimUnfiltered", err)
	}
	if len(asked) != 1 {
		t.Fatalf("asked %d times, want once: nothing more is read after an unfiltered answer", len(asked))
	}
}

// The deferred retry reads the sessions set aside, by id, and nothing else; from a control plane that does not read by
// id, it takes those rows from the whole snapshot and takes over nothing else.
func TestTheDeferredRetryReadsOnlyTheSessionsSetAside(t *testing.T) {
	for _, byID := range []bool{true, false} {
		var snapshot []ReclaimSession
		for i := 0; i < 100; i++ {
			snapshot = append(snapshot, ReclaimSession{SessionID: idleTestID(i), Status: stAwaitingInput, LeaseOwner: "old-process", Provider: providerClaude})
		}
		aside := []string{idleTestID(17), idleTestID(68)}
		fake := newIdleFakeServer(snapshot, 0)
		fake.batch = true
		if byID {
			fake.needed = map[string]bool{}
		}
		srv := httptest.NewServer(fake)
		pool := newSessionPool(4)
		starts, setAside, err := reclaimNamedSessions(context.Background(), NewTransport(srv.URL, "token"), pool.reclaimStates, nil, aside, true)
		srv.Close()
		if err != nil || len(setAside) > 0 {
			t.Fatalf("byID=%v: set aside %v, err %v", byID, setAside, err)
		}
		if len(starts) != 2 || starts[0].job.SessionID == starts[1].job.SessionID {
			t.Fatalf("byID=%v: starts %+v, want the two sessions set aside", byID, starts)
		}
		if got := fake.takeoversAnswered(); !slices.Equal(got, aside) {
			t.Fatalf("byID=%v: takeovers answered %v, want the sessions set aside alone", byID, got)
		}
		want := []string{"ids=2"}
		if !byID {
			want = append(want, "")
		}
		if got := fake.queriesAsked(); !slices.Equal(got, want) {
			t.Fatalf("byID=%v: the reclaims asked for %q, want %q", byID, got, want)
		}
	}
}

// The idle phase of a reclaim by need refreshes after a takeover conflict by reading, by id, the sessions still waiting
// for their takeovers, never the whole snapshot; the one that keeps conflicting is set aside by id for the deferred
// retry, and the dormant sessions are never read.
func TestTheIdleRefreshOfAReclaimByNeedReadsTheWaitingSessionsByID(t *testing.T) {
	var snapshot []ReclaimSession
	needed := map[string]bool{}
	for i := 0; i < 60; i++ {
		id := idleTestID(i)
		if i < 6 {
			needed[id] = true
		}
		snapshot = append(snapshot, ReclaimSession{SessionID: id, Status: stAwaitingInput, LeaseOwner: "old-process", Provider: providerClaude})
	}
	conflicted := idleTestID(4)
	fake := newIdleFakeServer(snapshot, time.Millisecond)
	fake.batch = true
	fake.needed = needed
	fake.conflict[conflicted] = true
	srv := httptest.NewServer(fake)
	defer srv.Close()

	rig := startStartupReclaimByNeed(t, srv, 4, nil)
	rig.finish()
	want := []string{"scope=needed"}
	for i := 1; i < takeoverConflictLimit; i++ {
		want = append(want, "ids=1")
	}
	if got := fake.queriesAsked(); !slices.Equal(got, want) {
		t.Fatalf("the reclaims asked for %q, want the read by need, then %d refreshes of the one session still waiting, by id", got, takeoverConflictLimit-1)
	}
	if got := rig.starter.setAside(); !slices.Equal(got, []string{conflicted}) {
		t.Fatalf("the idle phase set aside %v, want the conflicted session alone", got)
	}
	if handed, _, _ := rig.starter.idlePhase(); handed != 5 {
		t.Fatalf("the idle phase handed %d sessions over, want 5", handed)
	}
}

// What only this runner knows needs a host: adopted jobs waiting for their supervisor, and spools that hold something.
// A job handed on within this image waits for the next one, not for a supervisor, and a name that is no session id is
// left out, as is a spool directory that holds nothing or was left too long ago to matter.
func TestTheSessionsOnlyThisRunnerKnowsNeedAHost(t *testing.T) {
	pool := newSessionPool(2)
	adopted, handedOn := idleTestID(5), idleTestID(6)
	pool.keepHostlessJob(adopted, &bgJob{})
	pool.keepHostlessJob(handedOn, &bgJob{formerHost: &bgTailer{}})
	pool.keepHostlessJob("not-a-session", &bgJob{})
	if got := sessionsNeedingAHost(pool, NewTransport("http://127.0.0.1:1", "token")); !slices.Equal(got, []string{adopted}) {
		t.Fatalf("sessions needing a host = %v, want the one with an adopted job", got)
	}

	dir := t.TempDir()
	withEvents, withCompletion, empty, stale := idleTestID(1), idleTestID(2), idleTestID(3), idleTestID(4)
	spoolLeftBehind(t, dir, withEvents, 1, 3, "turn-1")
	if err := os.MkdirAll(filepath.Join(dir, withCompletion), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, withCompletion, turnCompletionPrefix+"turn-9"+turnCompletionSuffix), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, empty), 0o700); err != nil {
		t.Fatal(err)
	}
	spoolLeftBehind(t, dir, stale, 1, 2, "turn-2")
	long := time.Now().Add(-linkSpoolStaleAfter - time.Hour)
	files, _ := filepath.Glob(filepath.Join(dir, stale, "*"))
	for _, f := range files {
		if err := os.Chtimes(f, long, long); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Join(dir, "scratch"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "scratch", "1.jsonl"), []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	e := &linkEvents{spool: newLinkSpool(dir, func(...any) {})}
	got := e.spooledSessions()
	slices.Sort(got)
	if !slices.Equal(got, []string{withEvents, withCompletion}) {
		t.Fatalf("spooled sessions = %v, want the one with events and the one with a kept completion", got)
	}
}

// An attach list's names are kept once each until the claim loop takes them, in ascending order.
func TestSessionAttachmentsKeepEachNameOnceUntilTaken(t *testing.T) {
	var a sessionAttachments
	if a.waiting() || len(a.take()) != 0 {
		t.Fatal("an empty set waits")
	}
	if !a.add([]string{"b", "a"}) || a.add([]string{"a"}) || a.add(nil) || !a.add([]string{"c", ""}) {
		t.Fatal("add does not say whether a name was new")
	}
	if !a.waiting() {
		t.Fatal("a set with names does not wait")
	}
	if got := a.take(); !slices.Equal(got, []string{"a", "b", "c"}) {
		t.Fatalf("take = %v, want each name once, ascending", got)
	}
	if a.waiting() || len(a.take()) != 0 {
		t.Fatal("names are kept after they were taken")
	}
}

// The run-loop wiring of supervise by need, read from the source: the capability is declared; the heartbeat keeps what
// an answer names to attach and makes the claim gate due; the claim loop attaches under the reconciliations' gates, by
// id, starting what the reclaim rules hand back and asking for a beat; and the deferred retry reads the sessions set
// aside, by id, where it read the whole snapshot.
func TestRunLoopAttachesWhatTheHeartbeatNames(t *testing.T) {
	if !slices.Contains(strings.Split(runnerCapabilitiesV1, ","), sessionAttachV1) || sessionAttachV1 != "session-attach/v1" {
		t.Fatal("the runner does not declare session-attach/v1")
	}
	src, err := readGoSource("runloop.go")
	if err != nil {
		t.Fatal(err)
	}
	body := string(src)
	body = body[strings.Index(body, "func runLoop("):]
	body = body[:strings.Index(body, "\n}\n")]
	if !strings.Contains(body, "if attachments.add(resp.AttachSessionIDs) && t.link != nil {\n\t\t\t\tt.link.gates.markClaim()") {
		t.Error("the heartbeat does not keep the sessions its answer names to attach, or does not make the claim gate due")
	}
	loop := strings.Index(body, "\tfor loopCtx.Err() == nil {")
	if loop < 0 {
		t.Fatal("runLoop's claim loop was not found")
	}
	inLoop := body[loop:]
	at := strings.Index(inLoop, "if attachments.waiting() && !claims.kept() && startsEnded() {")
	if at < 0 {
		t.Fatal("the claim loop does not attach under the reconciliations' gates")
	}
	block := inLoop[at : at+strings.Index(inLoop[at:], "\n\t\t}\n")]
	for _, want := range []string{
		"reclaimNamedSessions(loopCtx, t, pool.reclaimStates, prepareTakeover, attachIDs, false)",
		"retrySetAside(skipped)",
		"attachStarts = startAttached(pool, recovered, startAttachedSession,",
		"pool.waitReclaimPermit(loopCtx, turnMemory)",
		"reclaimDeferred.started(id, beatNow)",
		"beatNow()",
	} {
		if !strings.Contains(block, want) {
			t.Errorf("the claim loop's attach does not run %q", want)
		}
	}
	if strings.Contains(block, "startSession(") {
		t.Error("the attach starts its sessions on the claim loop again, holding every claim behind their checkouts")
	}
	if settle := strings.Index(inLoop, "attachStarts.settle(job.SessionID)"); settle < 0 || settle > strings.Index(inLoop, "endTakeover, prepareErr := prepareTakeover(job)") {
		t.Error("a claimed session is taken over before its attach's start has settled")
	}
	if !strings.Contains(inLoop, "reclaimNamedSessions(loopCtx, t, pool.reclaimStates, prepareTakeover, retryIDs, true)") ||
		strings.Contains(inLoop, "reclaimMissingSessions(") {
		t.Error("the deferred retry does not read the sessions set aside by id, or the claim loop still reads the whole snapshot")
	}
}
