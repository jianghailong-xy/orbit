package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// The startup reclaim against a control plane that filters the snapshot by status. On 2026-11-29 a
// runner holding 65,535 idle sessions read its whole snapshot (328 pages, 3 min 57 s) before its claim
// loop opened, and read it all again in the late claim check, inside the claim loop. These tests hold
// the read of the rest of the snapshot and show what goes on meanwhile.

// restSnapshot is n idle sessions (AWAITING_INPUT and INTERRUPTED) with three RUNNING and two PENDING
// among them, owned by an old process, and the ids of the waited-on ones and the idle ones, ascending.
func restSnapshot(n int) (snapshot []ReclaimSession, waitedOn, idle []string) {
	for i := 0; i < n; i++ {
		id := idleTestID(i)
		status := stAwaitingInput
		if i%2 == 1 {
			status = stInterrupted
		}
		switch i {
		case 7, 120, 290:
			status = stRunning
		case 64, 201:
			status = stPending
		}
		if reclaimWaitedOn(status) {
			waitedOn = append(waitedOn, id)
		} else {
			idle = append(idle, id)
		}
		snapshot = append(snapshot, ReclaimSession{SessionID: id, Status: status, LeaseOwner: "old-process", Provider: providerClaude})
	}
	return snapshot, waitedOn, idle
}

// waitClosed fails the test unless ch is closed within a few seconds.
func waitClosed(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(10 * time.Second):
		t.Fatalf("%s never happened", what)
	}
}

// Criterion 1: the priority phase asks for the RUNNING and PENDING rows alone, and the first claim goes
// out with only those read and taken over, while the read of the idle rest is still held. Once it is
// let go, the idle phase takes every idle session over in ascending id order, each session ends with
// exactly one supervisor, and the startup reclaim reads as finished only then.
func TestTheClaimLoopOpensBeforeTheIdleRestOfTheSnapshotIsRead(t *testing.T) {
	snapshot, waitedOn, idleIDs := restSnapshot(305)
	fake := newIdleFakeServer(snapshot, time.Millisecond)
	fake.batch = true
	fake.honorStatus = true
	restGate, restEntered := make(chan struct{}), make(chan struct{})
	fake.restGate, fake.restEntered = restGate, restEntered
	srv := httptest.NewServer(fake)
	defer srv.Close()

	rig := startStartupReclaim(t, srv, 8)
	if len(rig.pending) != 5 || len(rig.idle) != 0 {
		t.Fatalf("priority phase handed %d starts and left %d idle, want 5 and none", len(rig.pending), len(rig.idle))
	}
	fake.mu.Lock()
	first := fake.statuses[0]
	fake.mu.Unlock()
	if first != "RUNNING,PENDING" {
		t.Fatalf("the priority phase asked for status %q, want RUNNING,PENDING", first)
	}
	waitClosed(t, restEntered, "the idle phase's read of the rest of the snapshot")

	// What runLoop does next: the claim loop's first claim, with the rest still unread.
	var claims linkRequestIDs
	if job, err := rig.tr.claimSession(rig.ctx, &claims); err != nil || job != nil {
		t.Fatalf("first claim = %v, %v", job, err)
	}
	waitClosed(t, fake.claimSeen, "the first claim")
	fake.mu.Lock()
	atClaim := append([]string(nil), fake.atClaim...)
	reads := append([]string(nil), fake.statuses...)
	fake.mu.Unlock()
	if !slices.Equal(atClaim, waitedOn) {
		t.Fatalf("takeovers answered at the first claim = %v, want the waited-on sessions alone, ascending: %v", atClaim, waitedOn)
	}
	if !slices.Equal(reads, []string{"RUNNING,PENDING"}) {
		t.Fatalf("reclaims answered at the first claim = %q, want the waited-on rows alone", reads)
	}
	if rig.starter.finished() {
		t.Fatal("the startup reclaim reads as finished with the rest of the snapshot unread")
	}

	close(restGate)
	rig.finish()
	answered := fake.takeoversAnswered()
	if !slices.Equal(answered[:5], waitedOn) || !slices.Equal(answered[5:], idleIDs) {
		t.Fatalf("takeovers answered %v: want the waited-on sessions, then every idle one, each in ascending id order", answered)
	}
	rig.ledger.mu.Lock()
	defer rig.ledger.mu.Unlock()
	if len(rig.ledger.overlapped) > 0 {
		t.Fatalf("two starts of one session overlapped: %v", rig.ledger.overlapped)
	}
	for _, r := range snapshot {
		if rig.ledger.registered[r.SessionID] != 1 {
			t.Fatalf("session %s got %d supervisors, want 1", r.SessionID, rig.ledger.registered[r.SessionID])
		}
		if !rig.restReclaimed[r.SessionID] {
			t.Fatalf("session %s is missing from what the credential prune is told the reclaim holds", r.SessionID)
		}
	}
	if handed, took, restTook := rig.starter.idlePhase(); handed != 300 || restTook <= 0 || took < restTook {
		t.Fatalf("idle phase reports %d sessions in %s, %s of it reading the rest; want 300, and some time for each", handed, took, restTook)
	}
	if len(rig.starter.setAside()) > 0 || len(rig.pool.reclaiming) != 0 {
		t.Fatalf("set aside %v, still reclaiming %v", rig.starter.setAside(), rig.pool.reclaiming)
	}
}

// Criterion 3: a claim answered before the rest of the snapshot is read, for an idle session the starter
// does not hold yet. The claim takes it over and starts it; the rest, once read, lists it and leaves it to
// the claim: the session gets one supervisor, no reclaim start, and one takeover, the claim's.
func TestAClaimAnsweredBeforeTheRestIsReadIsLeftToTheClaim(t *testing.T) {
	snapshot, _, idleIDs := restSnapshot(40)
	claimed := idleIDs[3]
	fake := newIdleFakeServer(snapshot, time.Millisecond)
	fake.honorStatus = true
	restGate, restEntered := make(chan struct{}), make(chan struct{})
	fake.restGate, fake.restEntered = restGate, restEntered
	srv := httptest.NewServer(fake)
	defer srv.Close()

	rig := startStartupReclaim(t, srv, 8)
	waitClosed(t, restEntered, "the idle phase's read of the rest of the snapshot")

	// The claim moved the row to RUNNING, and names the old process as its lease owner.
	fake.mu.Lock()
	fake.status[claimed] = stRunning
	fake.mu.Unlock()
	var row ReclaimSession
	for _, r := range snapshot {
		if r.SessionID == claimed {
			row = r
		}
	}
	job := claimedSessionFromReclaim(row)
	job.Reclaimed = false
	if err := rig.claim(job); err != nil {
		t.Fatalf("the claim failed: %v", err)
	}
	if snap, _ := rig.pool.heartbeatSnapshot(); snap[claimed].supervisor == nil || !rig.pool.isActive(snap[claimed].supervisor) {
		t.Fatal("the claimed session has no active supervisor")
	}

	close(restGate)
	rig.finish()
	takeovers := 0
	for _, id := range fake.takeoversAnswered() {
		if id == claimed {
			takeovers++
		}
	}
	if takeovers != 1 {
		t.Fatalf("the claimed session was taken over %d times, want once, by its claim", takeovers)
	}
	rig.ledger.mu.Lock()
	defer rig.ledger.mu.Unlock()
	if rig.ledger.registered[claimed] != 1 || rig.ledger.reclaimStarts[claimed] != 0 {
		t.Fatalf("the claimed session got %d supervisors and %d reclaim starts, want 1 and none",
			rig.ledger.registered[claimed], rig.ledger.reclaimStarts[claimed])
	}
	for _, r := range snapshot {
		if rig.ledger.registered[r.SessionID] != 1 {
			t.Fatalf("session %s got %d supervisors, want 1", r.SessionID, rig.ledger.registered[r.SessionID])
		}
	}
	if !rig.restReclaimed[claimed] {
		t.Fatal("the credential prune is not told of the session the claim started")
	}
	if len(rig.pool.reclaiming) != 0 {
		t.Fatalf("still reclaiming %v", rig.pool.reclaiming)
	}
}

// The race the claim and the rest's adoption run: whichever takes the starter's lock first, the session
// is the claim's or the reclaim's, never both. Settled first, the rest leaves it alone; adopted first, the
// claim settles it as any held idle session (the reclaim takes it over and starts it, and the claim meets
// that supervisor).
func TestTheRestAndAClaimNeverBothTakeASessionOn(t *testing.T) {
	for _, claimFirst := range []bool{true, false} {
		pool := newSessionPool(4)
		started := map[string]int{}
		r := newReclaimStarter(pool, nil, nil, func(p reclaimedStart) { started[p.job.SessionID]++ })
		r.expectRest()
		r.takeover = func(*ClaimedSession) (func(), string, error) { return func() {}, stAwaitingInput, nil }
		row := ReclaimSession{SessionID: "s1", Status: stAwaitingInput, LeaseOwner: "old"}
		if claimFirst {
			if _, took := r.settle("s1"); took {
				t.Fatal("a claim settled a session the starter does not hold as taken over")
			}
			r.adoptRest([]ReclaimSession{row})
			if _, held := r.byID["s1"]; held || pool.isReclaiming("s1") {
				t.Fatal("the rest adopted a session a claim had settled")
			}
		} else {
			r.adoptRest([]ReclaimSession{row})
			if !pool.isReclaiming("s1") {
				t.Fatal("an adopted session is not counted as being reclaimed")
			}
			if replaced, took := r.settle("s1"); !took || replaced != "old" || started["s1"] != 1 {
				t.Fatalf("settle after adoption = %q, %v with %d starts; want the reclaim's takeover of old and its start", replaced, took, started["s1"])
			}
		}
		if !r.finished() {
			// The idle phase's own return is still owed: takeOverIdle, which this test does not run, makes it.
			r.mu.Lock()
			r.endOneLocked()
			r.mu.Unlock()
		}
		if !r.finished() {
			t.Fatalf("claimFirst=%v: the starter does not finish", claimFirst)
		}
	}
}

// A read of the rest that fails gives every waiting session up, ends the starter, and is returned: the
// reclaim failed, as it fails when the priority phase's read does.
func TestAFailedReadOfTheRestEndsTheIdlePhase(t *testing.T) {
	pool := newSessionPool(4)
	r := newReclaimStarter(pool, nil, nil, func(reclaimedStart) { t.Error("nothing should start") })
	r.expectRest()
	r.run(reclaimStartWorkers, nil)
	refused := errors.New("refused")
	if err := r.takeOverIdle(context.Background(), func(context.Context) ([]ReclaimSession, error) { return nil, refused }); !errors.Is(err, refused) {
		t.Fatalf("takeOverIdle = %v, want the read's error", err)
	}
	done := make(chan struct{})
	go func() { r.wait(); close(done) }()
	waitClosed(t, done, "the starter's end")
}

// Criterion 2: the late claim check (and every claim reconciliation) asks for the RUNNING rows alone, and
// from a control plane that answers every row it still takes over only a RUNNING one. A RUNNING session the
// pool does not know is found; the 1,000 idle ones are neither read from a filtering control plane nor
// taken over from an older one.
func TestTheLateClaimCheckReadsOnlyTheRunningRows(t *testing.T) {
	for _, honor := range []bool{true, false} {
		var snapshot []ReclaimSession
		for i := 0; i < 1000; i++ {
			snapshot = append(snapshot, ReclaimSession{SessionID: idleTestID(i), Status: stAwaitingInput, LeaseOwner: "old-process", Provider: providerClaude})
		}
		late := idleTestID(1000)
		snapshot = append(snapshot, ReclaimSession{SessionID: late, Status: stRunning, LeaseOwner: "old-process", Provider: providerClaude})
		fake := newIdleFakeServer(snapshot, 0)
		fake.batch = true
		fake.honorStatus = honor
		srv := httptest.NewServer(fake)
		tr := NewTransport(srv.URL, "token")
		pool := newSessionPool(4)
		starts, skipped, err := reclaimClaimedSessions(context.Background(), tr, pool.reclaimStates, nil)
		srv.Close()
		if err != nil || len(skipped) > 0 {
			t.Fatalf("honor=%v: reclaimClaimedSessions set aside %v, err %v", honor, skipped, err)
		}
		if len(starts) != 1 || starts[0].job.SessionID != late || !starts[0].initiallyActive {
			t.Fatalf("honor=%v: starts = %+v, want the one RUNNING session, active", honor, starts)
		}
		if answered := fake.takeoversAnswered(); !slices.Equal(answered, []string{late}) {
			t.Fatalf("honor=%v: takeovers answered for %d sessions, want the RUNNING one alone", honor, len(answered))
		}
		if !slices.Equal(fake.statuses, []string{"RUNNING"}) {
			t.Fatalf("honor=%v: reclaims asked for %q, want RUNNING alone", honor, fake.statuses)
		}
	}
}

// The transport names the status on every page of a filtered read.
func TestReclaimWhereNamesTheStatusOnEveryPage(t *testing.T) {
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.RawQuery)
		if r.URL.Query().Get("after") == "" {
			_, _ = w.Write([]byte(`{"sessions":[{"sessionId":"a","status":"RUNNING"}],"nextAfter":"a"}`))
			return
		}
		_, _ = w.Write([]byte(`{"sessions":[{"sessionId":"b","status":"PENDING"}]}`))
	}))
	defer srv.Close()
	rec, err := NewTransport(srv.URL, "token").reclaimWhere(context.Background(), waitedOnStatuses)
	if err != nil || len(rec.Sessions) != 2 {
		t.Fatalf("reclaimWhere = %+v, %v", rec, err)
	}
	if len(asked) != 2 {
		t.Fatalf("asked %q, want two pages", asked)
	}
	for _, q := range asked {
		if !strings.Contains(q, "status=RUNNING%2CPENDING") {
			t.Fatalf("a page was asked for without the status: %q", q)
		}
	}
	if _, err := NewTransport(srv.URL, "token").reclaim(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(asked[2], "status=") {
		t.Fatalf("the whole snapshot was asked for with a status: %q", asked[2])
	}
}

// A live store writes its temporary file before it renames it over the credential: the prune that runs once
// the rest of the snapshot is read, while sessions are starting, leaves such a file alone, and only the
// startup prune, before anything has been stored, removes one a crashed store left.
func TestThePruneLeavesAStoresTemporaryFileAlone(t *testing.T) {
	useTempOrbitHome(t)
	for _, id := range []string{"live", "stale"} {
		if err := storeOrchestrationCredential(id, "token-"+id); err != nil {
			t.Fatal(err)
		}
	}
	temp := filepath.Join(orchestrationCredentialsDir(), orchestrationCredentialTempPrefix+"123")
	if err := os.WriteFile(temp, []byte("token"), orchestrationCredentialFilePerm); err != nil {
		t.Fatal(err)
	}
	if err := pruneOrchestrationCredentials(map[string]bool{"live": true}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(temp); err != nil {
		t.Fatalf("the prune removed a store's temporary file: %v", err)
	}
	if _, err := loadOrchestrationCredential("stale"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale credential still exists: %v", err)
	}
	if err := pruneOrchestrationTemporaries(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(temp); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the startup prune left a crashed store's temporary file: %v", err)
	}
	if _, err := loadOrchestrationCredential("live"); err != nil {
		t.Fatalf("the startup prune removed a credential: %v", err)
	}
}
