package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"orbit/linkpb"
)

// A claim or an inbox fetch over the runner link that got no answer at all is followed by one under the same request_id,
// however long the link stays down, until one gets an answer (linkRequestIDs, task B2b): the control plane answers it
// with the session or the turn the lost answer carried. Any answer, a session or a turn, nothing, a refusal, moves the
// next one to a new id.

// linkOutageForTest is how long a test keeps the link down after an answer is lost: longer than the claim and inbox
// calls' deadline (fetchCallTimeout), so that the call whose answer was lost has given up before the link is back.
// 1.5 s against a deadline shortened to 1 s, which keeps the suite inside go test's 10 minutes; with
// ORBIT_TEST_LINK_OUTAGE set, say to 2m, that long against the real 35 s one.
func linkOutageForTest(t *testing.T) time.Duration {
	t.Helper()
	if v := os.Getenv("ORBIT_TEST_LINK_OUTAGE"); v != "" {
		outage, err := time.ParseDuration(v)
		if err != nil || outage <= fetchCallTimeout {
			t.Fatalf("ORBIT_TEST_LINK_OUTAGE=%s: want a duration longer than the calls' deadline, %s", v, fetchCallTimeout)
		}
		return outage
	}
	old := fetchCallTimeout
	fetchCallTimeout = time.Second
	t.Cleanup(func() { fetchCallTimeout = old })
	return 1500 * time.Millisecond
}

// linkDownUntil has g refuse the runner's connections until until.
func linkDownUntil(g *fakeWorkGateway, until time.Time) {
	g.mu.Lock()
	g.refuse = func(*http.Request) (int, string, string) {
		if time.Now().Before(until) {
			return http.StatusServiceUnavailable, "the link is down", ""
		}
		return 0, "", ""
	}
	g.mu.Unlock()
}

// The rule, call by call: an id is kept only by a call that went over the link and got no answer.
func TestLinkRequestIDsKeepAnIDOnlyForALinkCallThatGotNoAnswer(t *testing.T) {
	m := &linkMode{t: &Transport{leaseOwner: "11111111-2222-4333-8444-555555555555"}}
	var ids linkRequestIDs
	call := func(err error) string {
		ctx := ids.with(context.Background())
		id := m.requestIDFor(ctx)
		ids.settle(err)
		return id
	}

	// Over HTTPS (no link call made) nothing is kept, answered or not.
	ids.with(context.Background())
	ids.settle(errors.New("connection reset by peer"))
	if ids.kept() {
		t.Fatal("a fetch over HTTPS kept a request id")
	}

	first := call(context.DeadlineExceeded)
	if !ids.kept() {
		t.Fatal("a link call whose deadline passed with no answer kept no request id")
	}
	if again := call(errLinkNotConnected); again != first {
		t.Fatalf("the call after one that got no answer went under %s, want %s", again, first)
	}
	if again := call(&transportHTTPError{statusCode: http.StatusServiceUnavailable, body: `{"code":"DATABASE_UNAVAILABLE"}`}); again != first {
		t.Fatalf("the call after two that got no answer went under %s, want %s", again, first)
	}
	if ids.kept() {
		t.Fatal("a refusal was taken for no answer: the next call would repeat a question that was answered")
	}
	next := call(nil)
	if next == first {
		t.Fatalf("the call after an answered one went under the same id %s", next)
	}
	if ids.kept() {
		t.Fatal("an answered call kept its request id")
	}
	if fresh, other := m.requestIDFor(context.Background()), m.requestIDFor(context.Background()); fresh == other {
		t.Fatal("two calls with no linkRequestIDs went under one id")
	}
}

// An inbox fetch that got an answer, whatever it was, is followed by one under a new request id: a turn, nothing, the
// control plane's refusal, the gateway's. One that got none, its call's deadline passing first, is followed by one
// under the same id, and so is that one when it gets none either. Over HTTPS the fetch carries no request id at all.
func TestAnInboxFetchKeepsItsRequestIDUntilItIsAnswered(t *testing.T) {
	t.Run("over the link", func(t *testing.T) {
		linkOutageForTest(t) // only for its shortened deadline
		r := newLinkWorkRig(t)
		answers := []string{"nothing", "turn", "refused", "no answer", "no answer", "nothing", "gateway refuses", "nothing"}
		var mu sync.Mutex
		var ids []string
		r.g.backend = func(c *fakeWorkConn, rpc *linkpb.Rpc) *linkpb.RpcResult {
			if !strings.Contains(rpc.GetTunnel().GetPath(), "/inbox") {
				return fakeWorkAnswer(rpc, 200, `{}`)
			}
			mu.Lock()
			n := len(ids)
			ids = append(ids, rpc.GetRequestId())
			mu.Unlock()
			answer := "nothing"
			if n < len(answers) {
				answer = answers[n]
			}
			switch answer {
			case "turn":
				return fakeWorkAnswer(rpc, 200, `{"turnId":"m-1","seq":1,"kind":"message","content":"hi"}`)
			case "refused":
				return fakeWorkAnswer(rpc, http.StatusServiceUnavailable, `{"code":"DATABASE_UNAVAILABLE","retryable":true}`)
			case "no answer":
				return nil
			case "gateway refuses":
				return fakeWorkFailure(rpc, "RPC_BAD_REQUEST", false, 0)
			}
			return fakeWorkAnswer(rpc, 200, `{"turnId":"","seq":0,"kind":"message"}`)
		}
		conn := r.useLink(t)
		p := newInboxPoller(r.t, "session-a", "gen-1")
		defer p.close()
		turns := pollInBackground(t, p)
		for i, answer := range answers {
			linkWaitFor(t, 30*time.Second, fmt.Sprintf("fetch %d", i+1), func() bool {
				mu.Lock()
				defer mu.Unlock()
				return len(ids) > i
			})
			switch answer {
			case "nothing":
				if i < len(answers)-1 {
					sendInboxHint(conn, "session-a") // nothing more is fetched until something says there is
				}
			case "turn":
				recvTurn(t, turns, 5*time.Second, "m-1")
			}
		}
		mu.Lock()
		defer mu.Unlock()
		for i := 1; i < len(answers); i++ {
			if same, want := ids[i] == ids[i-1], answers[i-1] == "no answer"; same != want {
				t.Errorf("fetch %d went under %s after fetch %d, answered %q, went under %s: same id %v, want %v",
					i+1, ids[i], i, answers[i-1], ids[i-1], same, want)
			}
		}
	})
}

// The answer that handed out a control turn or a steer is lost, and the link stays down past the inbox call's deadline:
// that call gives up, and the poller's fetches while the link is down, and those once it is back, go under the lost
// fetch's request id until one gets an answer, which the control plane gives with that same turn (dequeueTurn). The
// session loop is handed it once, then what was queued behind it under a new id. How many fetches that takes is no
// promise: the first once the link is back can see its answer come after its call's deadline, which waiting for the
// link used up (TestAFetchUnderALostRequestIDCanGoUnansweredToo). A withdraw is answered again only within its delivery
// window, as dequeueTurn answers it: past it, the fetch under that id is served as a new one.
func TestALostControlTurnOrSteerAnswerComesBackAfterTheLinkWasDownLongerThanACall(t *testing.T) {
	for _, kind := range onceKinds {
		t.Run(kind, func(t *testing.T) {
			outage := linkOutageForTest(t)
			r := newLinkWorkRig(t)
			in := newFakeLinkInbox()
			var lostAt atomic.Int64
			in.lose = func(f fakeLinkFetch) bool {
				if f.handed != "c-1" || !lostAt.CompareAndSwap(0, time.Now().UnixNano()) {
					return false
				}
				linkDownUntil(r.g, time.Now().Add(outage))
				return true
			}
			r.g.backend = in.serve
			r.useLink(t)
			in.queue("session-a", RunInboxResponse{TurnID: "c-1", Kind: kind, Content: "{}"},
				RunInboxResponse{TurnID: "m-1", Kind: "message", Content: "queued behind it"})
			p := newInboxPoller(r.t, "session-a", "gen-1")
			defer p.close()
			turns := pollInBackground(t, p)

			// Back once the link is: within the reconnect's backoff (linkBackoffMax) and the poller's (inboxBackoffMax).
			var got *RunInboxResponse
			select {
			case got = <-turns:
			case <-time.After(outage + linkBackoffMax + inboxBackoffMax + 30*time.Second):
				t.Fatal("nothing was handed over after the link came back")
			}
			handedBack := time.Now()
			if got == nil {
				t.Fatal("the poller stopped")
			}
			if lostAt.Load() == 0 {
				t.Fatal("no answer was lost")
			}
			lost := time.Unix(0, lostAt.Load())
			back := r.g.waitWelcomed(t, 2).welcomed
			fetches := in.fetchedFor("session-a")
			if len(fetches) < 2 || fetches[0].handed != "c-1" {
				t.Fatalf("fetches %+v: want c-1 handed out, and its answer lost", fetches)
			}
			// The fetches under the lost id: the last of them is the one that got an answer.
			lostID, under := fetches[0].requestID, 1
			for under < len(fetches) && fetches[under].requestID == lostID {
				under++
			}
			if under < 2 {
				t.Fatalf("the first fetch after the outage went under %s, not the lost fetch's %s", fetches[1].requestID, lostID)
			}
			answered := fetches[under-1]
			// A withdraw sent again past its window is served as a new fetch, which hands out what is queued behind it.
			pastWindow := kind == "withdraw" && answered.at.Sub(fetches[0].at) >= fakeWithdrawWindow
			want := "c-1"
			if pastWindow {
				want = "m-1"
			}
			if got.TurnID != want {
				t.Fatalf("handed %s (%s) first after the link came back, want %s", got.TurnID, got.Kind, want)
			}
			if took := handedBack.Sub(lost); took <= fetchCallTimeout {
				t.Fatalf("%s was handed over %s after its answer was lost, within the call's own %s deadline", want, took, fetchCallTimeout)
			}
			t.Logf("%s (%s) handed over %s after its answer was lost and the link went down for %s, %s after the link was back",
				got.TurnID, got.Kind, handedBack.Sub(lost).Round(time.Millisecond), outage, handedBack.Sub(back).Round(time.Millisecond))
			if fetches[1].at.Before(back) {
				t.Errorf("a fetch reached the gateway at %s, before the link was back at %s", fetches[1].at, back)
			}
			if answered.handed != want {
				t.Errorf("the fetch under the lost id was handed %q, want %q", answered.handed, want)
			}
			if !pastWindow {
				recvTurn(t, turns, 10*time.Second, "m-1")
				fetches = in.fetchedFor("session-a")
				if len(fetches) <= under || fetches[under].handed != "m-1" {
					t.Errorf("fetches %+v: want m-1 handed out next, under a new id", fetches)
				}
			}
			for _, f := range fetches {
				if f.handed == "c-1" && f.requestID != lostID {
					t.Errorf("c-1 was handed out under %s, not the lost fetch's %s", f.requestID, lostID)
				}
			}
			select {
			case extra := <-turns:
				t.Fatalf("handed over %s (%s) again", extra.TurnID, extra.Kind)
			case <-time.After(300 * time.Millisecond):
			}
		})
	}
}

// The fetch under a lost request id gets no answer either, the link up: its answer comes after its call's deadline, as
// it does when waiting for the link used most of that up. The control plane hands the turn out each time, and the next
// fetch goes under the same id, until one gets an answer. However many times it was handed out, the session loop is
// handed it once.
func TestAFetchUnderALostRequestIDCanGoUnansweredToo(t *testing.T) {
	linkOutageForTest(t) // only for its shortened deadline
	r := newLinkWorkRig(t)
	in := newFakeLinkInbox()
	var unanswered atomic.Int32
	unanswered.Store(2)
	r.g.backend = func(c *fakeWorkConn, rpc *linkpb.Rpc) *linkpb.RpcResult {
		res := in.serve(c, rpc)
		if strings.Contains(string(res.GetTunnel().GetJsonBody()), `"c-1"`) && unanswered.Add(-1) >= 0 {
			return nil
		}
		return res
	}
	r.useLink(t)
	in.queue("session-a", RunInboxResponse{TurnID: "c-1", Kind: "steer", Content: "{}"},
		RunInboxResponse{TurnID: "m-1", Kind: "message", Content: "queued behind it"})
	p := newInboxPoller(r.t, "session-a", "gen-1")
	defer p.close()
	turns := pollInBackground(t, p)
	recvTurn(t, turns, time.Minute, "c-1")
	recvTurn(t, turns, 10*time.Second, "m-1")
	fetches := in.fetchedFor("session-a")
	if len(fetches) < 4 || fetches[3].handed != "m-1" {
		t.Fatalf("fetches %+v: want c-1 handed out three times, then m-1", fetches)
	}
	for _, f := range fetches[:3] {
		if f.handed != "c-1" || f.requestID != fetches[0].requestID {
			t.Errorf("fetch %+v: want c-1, under %s, until one got an answer", f, fetches[0].requestID)
		}
	}
	if fetches[3].requestID == fetches[0].requestID {
		t.Errorf("m-1 went under the id of the fetch that was answered, %s", fetches[3].requestID)
	}
	select {
	case extra := <-turns:
		t.Fatalf("handed over %s (%s) again", extra.TurnID, extra.Kind)
	case <-time.After(300 * time.Millisecond):
	}
}

// The answer to a claim is lost after the control plane claimed a session, and the link stays down past the claim
// call's deadline: the claims while it is down, and those once it is back, go under the lost claim's request id until
// one gets an answer, which the control plane gives with the session it claimed (QueueService.trySessionClaim). It
// comes back once. How many claims that takes is no promise: the first once the link is back can see its answer come
// after its call's deadline, which waiting for the link used up, as the "unanswered once the link is back" case forces.
// Every claim answered after it, with nothing, with the session or with a refusal, moves the next to a new id; one that
// got no answer keeps it, and is asked again with no hint saying anything waits.
func TestALostClaimAnswerComesBackAfterTheLinkWasDownLongerThanACall(t *testing.T) {
	for _, c := range []struct {
		name string
		late int32 // claims under the lost id, once the link is back, that get no answer either
	}{{"answered once the link is back", 0}, {"unanswered once the link is back", 1}} {
		t.Run(c.name, func(t *testing.T) { testALostClaimAnswerComesBack(t, c.late) })
	}
}

func testALostClaimAnswerComesBack(t *testing.T, late int32) {
	outage := linkOutageForTest(t)
	shortenLinkWaits(t, 200*time.Millisecond, linkApprovalRecheck, linkAfterSeqWait)
	r := newLinkWorkRig(t)
	var mu sync.Mutex
	claimedBy, silentFor := "", ""
	others, seen := 0, map[string]bool{}
	var lostAt time.Time
	var unanswered atomic.Int32
	unanswered.Store(late)
	r.g.backend = func(c *fakeWorkConn, rpc *linkpb.Rpc) *linkpb.RpcResult {
		if rpc.GetTunnel().GetPath() != "/runner/sessions/claim" {
			return fakeWorkAnswer(rpc, 200, `{}`)
		}
		mu.Lock()
		defer mu.Unlock()
		switch id := rpc.GetRequestId(); {
		case claimedBy == "":
			// session-c claimed under this id, its answer lost with the connection, and the link down.
			claimedBy, lostAt = id, time.Now()
			linkDownUntil(r.g, lostAt.Add(outage))
			c.drop()
			return nil
		case id == claimedBy:
			if unanswered.Add(-1) >= 0 {
				return nil // its answer comes after its call's deadline: no answer, the connection up
			}
			return fakeWorkAnswer(rpc, 200, `{"sessionId":"session-c","title":"claimed before the link went down"}`)
		case id == silentFor:
			return fakeWorkAnswer(rpc, http.StatusServiceUnavailable, `{"code":"DATABASE_UNAVAILABLE","retryable":true}`)
		default:
			if seen[id] {
				return fakeWorkAnswer(rpc, 200, `null`) // asked again under its id: its first answer came too late
			}
			seen[id] = true
			if others++; others == 2 {
				silentFor = id
				return nil // no answer, the connection up: the call's deadline passes
			}
			return fakeWorkAnswer(rpc, 200, `null`)
		}
	}
	r.useLink(t)

	// As the claim loop asks: again after each claim that failed, a moment later (claimRetryWait).
	var claims linkRequestIDs
	ctx := context.Background()
	var job *ClaimedSession
	deadline := time.Now().Add(outage + linkBackoffMax + 30*time.Second)
	for job == nil {
		if time.Now().After(deadline) {
			t.Fatal("the claimed session did not come back")
		}
		var err error
		job, err = r.t.claimSession(ctx, &claims)
		if err != nil {
			if !claims.kept() {
				t.Fatalf("a claim that got no answer kept no request id: %v", err)
			}
			time.Sleep(claimRetryDelayAfter(1))
		}
	}
	back := r.g.waitWelcomed(t, 2).welcomed
	handedBack := time.Now()
	if job.SessionID != "session-c" {
		t.Fatalf("the claim was answered with %q, want session-c", job.SessionID)
	}
	mu.Lock()
	lost := lostAt
	mu.Unlock()
	if took := handedBack.Sub(lost); took <= fetchCallTimeout {
		t.Fatalf("session-c came back %s after its answer was lost, within the call's own %s deadline", took, fetchCallTimeout)
	}
	t.Logf("session-c came back %s after its claim's answer was lost and the link went down for %s, %s after the link was back",
		handedBack.Sub(lost).Round(time.Millisecond), outage, handedBack.Sub(back).Round(time.Millisecond))
	// The claims under the lost id: the lost one, then those once the link was back, the last of them answered.
	calls := r.g.rpcsTo("/runner/sessions/claim")
	under := 1
	for under < len(calls) && calls[under].requestID == calls[0].requestID {
		under++
	}
	if under < 2 || calls[1].at.Before(back) {
		t.Fatalf("claims %+v: want the lost one, then those once the link was back under its id until one was answered", calls)
	}
	if under != len(calls) {
		t.Fatalf("claims %+v: one went under a new id before the session came back", calls)
	}
	if want := 2 + int(late); under < want {
		t.Fatalf("claims %+v: %d under the lost id, want at least %d with %d left unanswered once the link was back", calls, under, want, late)
	}
	if claims.kept() {
		t.Fatal("the answered claim kept its request id")
	}

	// After it: answered with nothing (new id), no answer (kept, asked again with no hint), a refusal (new id), nothing.
	// Each answer can come after its claim's shortened deadline on a loaded host: that claim keeps its id and is asked
	// again under it until one is answered (answered), as the claim after the silent one is.
	ask := func(want string) (string, error) {
		t.Helper()
		before := len(r.g.rpcsTo("/runner/sessions/claim"))
		var err error
		linkWaitFor(t, 10*time.Second, "a claim to be asked "+want, func() bool {
			job, err = r.t.claimSession(ctx, &claims)
			return len(r.g.rpcsTo("/runner/sessions/claim")) > before
		})
		if job != nil {
			t.Fatalf("a claim %s was answered with %s", want, job.SessionID)
		}
		calls := r.g.rpcsTo("/runner/sessions/claim")
		return calls[len(calls)-1].requestID, err
	}
	answered := func(want, id string, err error) (string, error) {
		t.Helper()
		for claims.kept() {
			again, e := ask(want + ", again under its id")
			if again != id {
				t.Fatalf("the claim %s that got no answer was asked again under %s, not %s", want, again, id)
			}
			err = e
		}
		return id, err
	}
	r.m.gates.markClaim() // a ClaimHint
	afterIt, err := ask("after the session came back")
	afterIt, err = answered("after the session came back", afterIt, err)
	if err != nil || afterIt == calls[0].requestID {
		t.Fatalf("the claim after the answered one went under %s (%v), want a new id", afterIt, err)
	}
	r.m.gates.markClaim()
	silent, err := ask("answered by nobody")
	if err == nil || silent == afterIt || !claims.kept() {
		t.Fatalf("the claim no backend answered went under %s (%v; kept %v), want a new id, kept", silent, err, claims.kept())
	}
	again, err := ask("again, with no hint") // nothing marked it: the claim that got no answer did
	again, err = answered("again, with no hint", again, err)
	if again != silent || err == nil || claims.kept() {
		t.Fatalf("the claim after the unanswered one went under %s (%v; kept %v), want %s, refused, not kept", again, err, claims.kept(), silent)
	}
	r.m.gates.markClaim()
	last, err := ask("after the refusal")
	last, err = answered("after the refusal", last, err)
	if err != nil || last == silent {
		t.Fatalf("the claim after the refused one went under %s (%v), want a new id", last, err)
	}
}

// The claim loop does not reconcile while a claim waits for its answer over the link: a reclaim would start the session
// that claim claimed, and the claim's answer would start it again. The reconciliation a claim that got no answer owes
// is the late check's, once the claim has been answered. Read from runLoop's source, as the claim loop's other rules are
// (late_claim_check_test.go, claim_retry_backoff_test.go).
func TestTheClaimLoopHoldsItsReconciliationsWhileAClaimWaitsForItsAnswer(t *testing.T) {
	src, err := readGoSource("runloop.go")
	if err != nil {
		t.Fatal(err)
	}
	// A Windows checkout has CRLF line endings.
	body := strings.ReplaceAll(string(src), "\r\n", "\n")
	body = body[strings.Index(body, "func runLoop("):]
	body = body[:strings.Index(body, "\n}\n")]
	loop := strings.Index(body, "\tfor loopCtx.Err() == nil {")
	if loop < 0 {
		t.Fatal("runLoop's claim loop was not found")
	}
	if !strings.Contains(body[:loop], "var claims linkRequestIDs") {
		t.Error("the claim loop keeps no request id for its claims")
	}
	inLoop := body[loop:]
	for _, want := range []string{
		"if !reclaimRetryAt.IsZero() && time.Now().After(reclaimRetryAt) && !claims.kept() && startupStarts.finished() {",
		"if !lateClaimCheckAt.IsZero() && time.Now().After(lateClaimCheckAt) && !claims.kept() && startupStarts.finished() {",
		"job, err := t.claimSession(loopCtx, &claims, scope...)",
	} {
		if !strings.Contains(inLoop, want) {
			t.Errorf("the claim loop no longer reads: %s", want)
		}
	}
	failure := strings.Index(inLoop, `logln("claim failed:", err)`)
	if failure < 0 {
		t.Fatal("runLoop no longer logs a failed claim")
	}
	path := inLoop[failure:]
	path = path[:strings.Index(path, "\n\t\tif job == nil {")]
	held := strings.Index(path, "if claims.kept() {")
	reconcile := strings.Index(path, "reclaimClaimedSessions(")
	if held < 0 || reconcile < held || !strings.Contains(path[held:reconcile], "lateClaimCheckAt = time.Now()\n") ||
		!strings.Contains(path[held:reconcile], "} else {") {
		t.Errorf("a claim that got no answer over the link is reconciled at once, not by the late check once it is answered:\n%s", path)
	}
}
