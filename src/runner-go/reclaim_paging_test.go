package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"orbit/linkpb"
)

// reclaimPagingBackend answers GET /runner/sessions/reclaim as the control plane pages it: at most limit sessions after
// after, in id order, naming the next page's after when the page is full. A page of more than fits sessions is refused
// as the gateway refuses an answer larger than one frame (BACKEND_ANSWER_TOO_LARGE); fits 0 refuses every page.
func reclaimPagingBackend(t *testing.T, ids []string, fits int) func(*fakeWorkConn, *linkpb.Rpc) *linkpb.RpcResult {
	return func(c *fakeWorkConn, rpc *linkpb.Rpc) *linkpb.RpcResult {
		path, raw, _ := strings.Cut(rpc.GetTunnel().GetPath(), "?")
		if path != "/runner/sessions/reclaim" {
			return fakeWorkAnswer(rpc, 200, `{}`)
		}
		q, err := url.ParseQuery(raw)
		if err != nil {
			t.Errorf("reclaim query %q: %v", raw, err)
		}
		limit, err := strconv.Atoi(q.Get("limit"))
		if err != nil || limit < 1 {
			t.Errorf("reclaim asked with limit %q", q.Get("limit"))
			return fakeWorkAnswer(rpc, 400, `{"code":"BAD_LIMIT"}`)
		}
		if limit > fits {
			return fakeWorkFailure(rpc, "BACKEND_ANSWER_TOO_LARGE", false, 0)
		}
		after := q.Get("after")
		var page []ReclaimSession
		for _, id := range ids {
			if id > after && len(page) < limit {
				page = append(page, ReclaimSession{SessionID: id})
			}
		}
		res := ReclaimResponse{Sessions: page}
		if len(page) == limit {
			res.NextAfter = page[len(page)-1].SessionID
		}
		body, _ := json.Marshal(res)
		return fakeWorkAnswer(rpc, 200, string(body))
	}
}

func reclaimTestIDs(n int) []string {
	ids := make([]string, n)
	for i := range ids {
		ids[i] = fmt.Sprintf("00000000-0000-4000-8000-%012d", i+1)
	}
	return ids
}

// On 2026-11-29 a runner holding 1692 open sessions asked for a reclaim snapshot of 8.4 MB, which the gateway refuses
// to relay (one frame is at most 8 MiB). The snapshot is read in pages and joined, and a page still too large is asked
// for again in halves, the size it is then kept at.
func TestReclaimReadsTheSnapshotInPagesAndHalvesOneTooLargeForTheLink(t *testing.T) {
	r := newLinkWorkRig(t)
	ids := reclaimTestIDs(120)
	r.g.backend = reclaimPagingBackend(t, ids, 50)
	r.useLink(t)

	rec, err := r.t.reclaim(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(rec.Sessions) != len(ids) {
		t.Fatalf("joined %d sessions, want %d", len(rec.Sessions), len(ids))
	}
	for i, s := range rec.Sessions {
		if s.SessionID != ids[i] {
			t.Fatalf("session %d is %s, want %s", i, s.SessionID, ids[i])
		}
	}
	var asked []string
	for _, c := range r.g.rpcsTo("/runner/sessions/reclaim") {
		_, raw, _ := strings.Cut(c.path, "?")
		q, _ := url.ParseQuery(raw)
		asked = append(asked, q.Get("limit")+"@"+strings.TrimPrefix(q.Get("after"), "00000000-0000-4000-8000-"))
	}
	want := "200@,100@,50@,50@000000000050,50@000000000100"
	if got := strings.Join(asked, ","); got != want {
		t.Errorf("pages asked for: %s, want %s", got, want)
	}
}

// A control plane that pages nothing answers the whole snapshot with no nextAfter: that is the snapshot, in one call.
func TestReclaimFromAControlPlaneThatDoesNotPageIsOneCall(t *testing.T) {
	r := newLinkWorkRig(t)
	r.g.backend = func(c *fakeWorkConn, rpc *linkpb.Rpc) *linkpb.RpcResult {
		return fakeWorkAnswer(rpc, 200, `{"sessions":[{"sessionId":"a"},{"sessionId":"b"}]}`)
	}
	r.useLink(t)
	rec, err := r.t.reclaim(context.Background())
	if err != nil || len(rec.Sessions) != 2 {
		t.Fatalf("reclaim: %+v %v", rec, err)
	}
	if n := len(r.g.rpcsTo("/runner/sessions/reclaim")); n != 1 {
		t.Errorf("%d reclaim calls, want 1", n)
	}
}

// The link's refusal to relay an answer is final: it reaches the caller as a 502 that is not retried. Before, it read
// as any 502, and reclaimSessions asked for the same too-large snapshot every few seconds forever, without a word, in
// the claim loop that therefore never claimed again.
func TestAReclaimTheLinkCannotRelayFailsInsteadOfRetryingForever(t *testing.T) {
	r := newLinkWorkRig(t)
	r.g.backend = reclaimPagingBackend(t, reclaimTestIDs(3), 0)
	r.useLink(t)

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_, _, err := reclaimMissingSessions(ctx, r.t, func() map[string]bool { return nil }, nil)
	if err == nil || errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("reclaim ended with %v, want the link's refusal", err)
	}
	if !linkAnswerTooLarge(err) || isRetryableTransportError(err) {
		t.Errorf("reclaim error %v: too large %v, retryable %v", err, linkAnswerTooLarge(err), isRetryableTransportError(err))
	}
	// 200, 100, 50, 25, 12, 6, 3, 1: halved down to one session, then given up on.
	if n := len(r.g.rpcsTo("/runner/sessions/reclaim")); n != 8 {
		t.Errorf("%d reclaim calls, want 8", n)
	}
}

// Only the link's own final refusals stop being retried: an apiserver's 502 is retried as before.
func TestOnlyTheLinksFinalRefusalIsNotRetried(t *testing.T) {
	rpc := &linkpb.Rpc{RequestId: "r", Body: &linkpb.Rpc_Tunnel{Tunnel: &linkpb.TunnelRequest{Method: "GET", Path: "/runner/sessions/reclaim"}}}
	refused := linkFailureAnswer(rpc, &linkpb.Failure{Code: "BACKEND_ANSWER_TOO_LARGE", Retryable: false})
	if !isTransportHTTPStatus(refused, http.StatusBadGateway) || isRetryableTransportError(refused) {
		t.Errorf("the link's refusal: %v, retryable %v", refused, isRetryableTransportError(refused))
	}
	answered := &transportHTTPError{method: "GET", path: "/runner/sessions/reclaim", statusCode: http.StatusBadGateway}
	if !isRetryableTransportError(answered) {
		t.Error("an apiserver's 502 is no longer retried")
	}
}

// A control plane whose pages never end — one naming itself as the next, or one naming a new next page without end — is
// refused, and the refusal is permanent: a bare error read as a network failure, which reclaimSessions retried forever.
func TestAReclaimWhosePagesNeverEndIsRefusedForGood(t *testing.T) {
	for _, tc := range []struct {
		name  string
		next  func(after string) string
		calls int
	}{
		{"names itself", func(after string) string { return "x" }, 2},
		{"names new pages without end", func(after string) string { return after + "x" }, reclaimMaxPages},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newLinkWorkRig(t)
			r.g.backend = func(c *fakeWorkConn, rpc *linkpb.Rpc) *linkpb.RpcResult {
				_, raw, _ := strings.Cut(rpc.GetTunnel().GetPath(), "?")
				q, _ := url.ParseQuery(raw)
				body, _ := json.Marshal(ReclaimResponse{Sessions: []ReclaimSession{}, NextAfter: tc.next(q.Get("after"))})
				return fakeWorkAnswer(rpc, 200, string(body))
			}
			r.useLink(t)

			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()
			_, _, err := reclaimMissingSessions(ctx, r.t, func() map[string]bool { return nil }, nil)
			if err == nil || errors.Is(err, context.DeadlineExceeded) || isRetryableTransportError(err) {
				t.Fatalf("reclaim ended with %v, want a permanent refusal", err)
			}
			if n := len(r.g.rpcsTo("/runner/sessions/reclaim")); n != tc.calls {
				t.Errorf("%d reclaim calls, want %d", n, tc.calls)
			}
		})
	}
}
