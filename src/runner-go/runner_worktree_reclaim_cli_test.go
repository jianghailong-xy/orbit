package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRunnerWorktreeReclaimCLIWaitsAndPrintsSummary(t *testing.T) {
	const runnerID = "349tsNoHC7biW3WXF1ddp"
	const operationID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
	pending := `{"operationId":"` + operationID + `","status":"pending","includeIdle":true,"requestedAt":"2026-12-20T06:00:00.000Z"}`
	finished := `{"operationId":"` + operationID + `","status":"done","includeIdle":true,"requestedAt":"2026-12-20T06:00:00.000Z","result":{` +
		`"operationId":"` + operationID + `","status":"done","reclaimed":["sess-ended","sess-idle"],"reclaimedCount":2,` +
		`"skipped":[{"id":"sess-dirty","reason":"dirty","detail":"uncommitted work"}],"skippedCount":1,` +
		`"freeBytesBefore":1000,"freeBytesAfter":1000,"queuedBytes":640}}`
	var postBody map[string]bool
	requests := []string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, r.Method+" "+r.URL.RequestURI())
		if r.Header.Get("X-Orbit-Session-Id") != "caller-session" || r.Header.Get("X-Orbit-Session-Token") != "session-token" {
			t.Errorf("missing orchestration credential headers")
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/runner/runners/"+runnerID+"/worktree-reclaim":
			if err := json.NewDecoder(r.Body).Decode(&postBody); err != nil {
				t.Error(err)
			}
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(pending))
		case r.Method == http.MethodGet && r.URL.Path == "/api/runner/runners/"+runnerID+"/worktree-reclaim":
			if r.URL.Query().Get("operationId") != operationID {
				t.Errorf("operationId = %q", r.URL.Query().Get("operationId"))
			}
			_, _ = w.Write([]byte(finished))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	t.Setenv(envMCPOrchestration, "true")
	t.Setenv("ORBIT_SESSION_ID", "caller-session")
	t.Setenv(envOrchestrationToken, "session-token")
	oldInterval, oldLimit := worktreeReclaimWaitInterval, worktreeReclaimWaitLimit
	worktreeReclaimWaitInterval, worktreeReclaimWaitLimit = time.Millisecond, time.Second
	t.Cleanup(func() { worktreeReclaimWaitInterval, worktreeReclaimWaitLimit = oldInterval, oldLimit })

	var out bytes.Buffer
	if err := cmdRunnerCLI([]string{"worktree-reclaim", "--runner-id", runnerID, "--include-idle", "--wait"}, &out); err != nil {
		t.Fatalf("worktree-reclaim: %v", err)
	}
	if len(postBody) != 1 || !postBody["includeIdle"] {
		t.Fatalf("request body = %v", postBody)
	}
	if len(requests) != 2 || !strings.HasPrefix(requests[0], "POST ") || !strings.HasPrefix(requests[1], "GET ") {
		t.Fatalf("requests = %v", requests)
	}
	for _, want := range []string{
		"Reclaimed 2 checkout(s): sess-ended, sess-idle",
		"sess-dirty: dirty — uncommitted work",
		"Skipped 1 checkout(s).",
		"Free bytes: 1000 before, 1000 after. Queued for asynchronous deletion: 640 bytes.",
	} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("summary lacks %q:\n%s", want, out.String())
		}
	}
}

func TestRunnerWorktreeReclaimCLIPrintsPendingJSONWithoutWaiting(t *testing.T) {
	const runnerID = "349tsNoHC7biW3WXF1ddp"
	const answer = `{"operationId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","status":"pending","includeIdle":false,"requestedAt":"2026-12-20T06:00:00.000Z"}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(answer))
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	t.Setenv(envMCPOrchestration, "true")
	t.Setenv("ORBIT_SESSION_ID", "caller-session")
	t.Setenv(envOrchestrationToken, "session-token")

	var out bytes.Buffer
	if err := cmdRunnerCLI([]string{"worktree-reclaim", "--runner-id", runnerID, "--json"}, &out); err != nil {
		t.Fatalf("worktree-reclaim --json: %v", err)
	}
	if out.String() != answer+"\n" {
		t.Fatalf("JSON = %q, want %q", out.String(), answer+"\n")
	}
}
