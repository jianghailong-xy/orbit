package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// What the server answers a merge into a held branch (docs/design/parallel-landing-queue.md §3.12.6).
const queuedBehindHoldReply = `{"ok":true,"outcome":"QUEUED_BEHIND_HOLD","sessionId":"child","holdId":"hold-1","branch":"main",` +
	`"heldFor":"Implement team accounts","position":2,"sourceSha":"13364a0","newerCommits":0,"heldUntil":"2026-12-30T08:36:00.000Z",` +
	`"next":"End your turn. Orbit merges this commit when its turn comes and wakes you with the receipt."}`

type holdDoorCall struct {
	uri  string
	body map[string]interface{}
}

func holdDoor(t *testing.T, reply string) (*mcpServer, *[]holdDoorCall) {
	t.Helper()
	calls := &[]holdDoorCall{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		call := holdDoorCall{uri: r.Method + " " + r.URL.Path}
		_ = json.NewDecoder(r.Body).Decode(&call.body)
		*calls = append(*calls, call)
		_, _ = w.Write([]byte(reply))
	}))
	t.Cleanup(srv.Close)
	return &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "caller", allowOrchestration: true}, calls
}

// session_merge hands the agent the whole answer of a merge that has to wait, as a success, after one request: nothing
// in it asks the agent to look again, with waitSeconds or without.
func TestSessionMergeAnswersQueuedBehindHoldAsItCame(t *testing.T) {
	for _, args := range []map[string]interface{}{
		{"sessionId": "child"},
		{"sessionId": "child", "waitSeconds": float64(300)},
	} {
		s, calls := holdDoor(t, queuedBehindHoldReply)
		result := s.callTool("session_merge", args)
		if result["isError"] == true {
			t.Fatalf("%v: a merge that waits is not an error: %v", args, result)
		}
		var got, want map[string]interface{}
		if err := json.Unmarshal([]byte(watchToolText(t, result)), &got); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(queuedBehindHoldReply), &want); err != nil {
			t.Fatal(err)
		}
		for key, value := range want {
			if got[key] != value {
				t.Errorf("%v: %s = %v, want %v", args, key, got[key], value)
			}
		}
		if len(*calls) != 1 || (*calls)[0].uri != "POST /api/runner/sessions/child/merge" {
			t.Errorf("%v: requests = %v, want one merge", args, *calls)
		}
	}
}

func TestAQueuedMergeIsCancelledAndTakesInNewerCommits(t *testing.T) {
	for _, tc := range []struct {
		tool string
		args map[string]interface{}
		cli  []string
		want string
	}{
		{"session_merge_cancel", map[string]interface{}{"sessionId": "child"},
			[]string{"merge-cancel", "child"}, "POST /api/runner/sessions/child/queued-merge/cancel"},
		{"session_merge", map[string]interface{}{"sessionId": "child", "includeNewer": true},
			[]string{"merge", "child", "--include-newer"}, "POST /api/runner/sessions/child/queued-merge/include-newer"},
	} {
		s, calls := holdDoor(t, `{"ok":true}`)
		if result := s.callTool(tc.tool, tc.args); result["isError"] == true {
			t.Fatalf("%s: %v", tc.tool, result)
		}
		if len(*calls) != 1 || (*calls)[0].uri != tc.want {
			t.Errorf("%s sent %v, want %s", tc.tool, *calls, tc.want)
		}
		if !strings.Contains(sessionHelp, "orbit session "+tc.cli[0]+" SESSION_ID") {
			t.Errorf("orbit session --help does not list %s", tc.cli[0])
		}
	}
}
