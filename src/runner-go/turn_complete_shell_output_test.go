package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// A shell turn's completion whose output is more than the link carries is sent over the link once, cut to its end:
// the link's own bound is what refused it.
func TestAnOversizedShellOutputIsSettledOverTheLink(t *testing.T) {
	r := newLinkWorkRig(t)
	r.useLink(t)
	exit, out := 0, strings.Repeat("x", linkMaxRequestBytes+1)
	if _, err := r.t.turnComplete(context.Background(), "session-a",
		TurnCompleteRequest{TurnID: "t1", Status: stSucceeded, Subtype: "shell", ShellExitCode: &exit, ShellOutput: &out}); err != nil {
		t.Fatal(err)
	}
	if n := len(r.g.rpcsTo("/runner/sessions/session-a/turn-complete")); n != 1 {
		t.Errorf("%d completions reached the gateway, want 1", n)
	}
}

// A shell turn's completion refused as too large goes again without its output, and keeps its exit code; one refused
// again is returned as refused.
func TestAShellCompletionRefusedAsTooLargeGoesAgainWithoutItsOutput(t *testing.T) {
	for _, tc := range []struct {
		name        string
		takesSecond bool
	}{{"the second is taken", true}, {"the second is refused too", false}} {
		t.Run(tc.name, func(t *testing.T) {
			var requests atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body TurnCompleteRequest
				_ = json.NewDecoder(r.Body).Decode(&body)
				n := requests.Add(1)
				if first := n == 1; first != (body.ShellOutput != nil) {
					t.Errorf("request %d carries output: %v", n, body.ShellOutput != nil)
				}
				if body.ShellExitCode == nil || *body.ShellExitCode != 3 {
					t.Errorf("request %d carries exit code %v, want 3", n, body.ShellExitCode)
				}
				if n == 1 || !tc.takesSecond {
					http.Error(w, "request entity too large", http.StatusRequestEntityTooLarge)
					return
				}
				_, _ = w.Write([]byte(`{"ok":true,"status":"AWAITING_INPUT"}`))
			}))
			defer srv.Close()

			exit, out := 3, "output"
			_, err := NewTransport(srv.URL, "token").turnComplete(context.Background(), "s1",
				TurnCompleteRequest{TurnID: "t1", Status: stSucceeded, Subtype: "shell", ShellExitCode: &exit, ShellOutput: &out})
			if tc.takesSecond && err != nil {
				t.Fatal(err)
			}
			if !tc.takesSecond && !isTransportHTTPStatus(err, http.StatusRequestEntityTooLarge) {
				t.Fatalf("error = %v, want HTTP 413", err)
			}
			if n := requests.Load(); n != 2 {
				t.Errorf("%d requests, want 2", n)
			}
		})
	}
}
