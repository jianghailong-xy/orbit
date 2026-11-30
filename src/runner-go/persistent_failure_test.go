package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// captureFailureLog swaps the persistent-failure log and clock for a recording one on a fake clock.
func captureFailureLog(t *testing.T) (lines func() []string, advance func(time.Duration)) {
	t.Helper()
	var mu sync.Mutex
	var got []string
	now := time.Unix(1_700_000_000, 0)
	oldNow, oldSink := persistentFailureNow, persistentFailureSink
	persistentFailureNow = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	persistentFailureSink = func(l string) { mu.Lock(); got = append(got, l); mu.Unlock() }
	t.Cleanup(func() { persistentFailureNow, persistentFailureSink = oldNow, oldSink })
	return func() []string { mu.Lock(); defer mu.Unlock(); return append([]string(nil), got...) },
		func(d time.Duration) { mu.Lock(); now = now.Add(d); mu.Unlock() }
}

func TestPersistentFailureLogsFirstThenOncePerInterval(t *testing.T) {
	lines, advance := captureFailureLog(t)
	p := newPersistentFailure("reclaim", "POST /x")
	err := &transportHTTPError{method: "POST", path: "/x", statusCode: 500, body: "boom"}
	for i := 0; i < 50; i++ {
		p.note(err)
	}
	if got := lines(); len(got) != 1 || !strings.Contains(got[0], "POST /x") || !strings.Contains(got[0], "attempt 1 ") {
		t.Fatalf("first minute lines = %q, want one line for attempt 1", got)
	}
	advance(persistentFailureInterval)
	p.note(err)
	p.note(err)
	got := lines()
	if len(got) != 2 || !strings.Contains(got[1], "attempt 51 ") || !strings.Contains(got[1], "500") {
		t.Fatalf("lines after the interval = %q, want a second naming attempt 51 and the status", got)
	}
}

// A takeover that answers 500 on every call is logged with its route, status and attempt count while
// the runner keeps retrying.
func TestReclaimLogsPersistentTakeoverServerError(t *testing.T) {
	lines, advance := captureFailureLog(t)
	var mu sync.Mutex
	takeovers := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/runner/sessions/reclaim":
			_ = json.NewEncoder(w).Encode(ReclaimResponse{Sessions: []ReclaimSession{{SessionID: "a", Status: stRunning}}})
		case r.Method == http.MethodPost && r.URL.Path == "/api/runner/sessions/takeover-leases":
			mu.Lock()
			takeovers++
			mu.Unlock()
			http.Error(w, `{"statusCode":500}`, http.StatusInternalServerError)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	go func() {
		<-time.After(500 * time.Millisecond)
		advance(persistentFailureInterval)
	}()
	_, _, err := reclaimMissingSessions(ctx, NewTransport(srv.URL, "token"), func() map[string]bool { return map[string]bool{} }, nil)
	if err == nil {
		t.Fatal("reclaim finished against a takeover that always answers 500")
	}
	mu.Lock()
	n := takeovers
	mu.Unlock()
	got := lines()
	if n < 4 || len(got) != 2 {
		t.Fatalf("takeover tried %d times, lines %q; want retries and two lines (first, then after the interval)", n, got)
	}
	for _, want := range []string{"POST /runner/sessions/takeover-leases", "500", "attempt "} {
		if !strings.Contains(got[0], want) || !strings.Contains(got[1], want) {
			t.Fatalf("lines %q lack %q", got, want)
		}
	}
	if !strings.Contains(got[0], "attempt 1 ") {
		t.Fatalf("first line %q should be attempt 1", got[0])
	}
}

// A reclaim page that answers 500 on every call is logged the same way.
func TestReclaimLogsPersistentPageServerError(t *testing.T) {
	lines, advance := captureFailureLog(t)
	var mu sync.Mutex
	pages := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/runner/sessions/reclaim" {
			mu.Lock()
			pages++
			mu.Unlock()
		}
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	go func() {
		<-time.After(500 * time.Millisecond)
		advance(persistentFailureInterval)
	}()
	_, _, _ = reclaimMissingSessions(ctx, NewTransport(srv.URL, "token"), func() map[string]bool { return map[string]bool{} }, nil)
	mu.Lock()
	n := pages
	mu.Unlock()
	got := lines()
	if n < 3 || len(got) != 2 {
		t.Fatalf("pages tried %d, lines %q; want retries and two lines (first, then after the interval)", n, got)
	}
	for _, l := range got {
		if !strings.Contains(l, "GET /runner/sessions/reclaim") || !strings.Contains(l, "500") {
			t.Fatalf("line %q lacks route or status", l)
		}
	}
}
