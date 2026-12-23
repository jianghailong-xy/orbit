//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// An acceptance command that passes and prints more than the link carries in one call is settled with its exit code and
// the end of what it printed. Its completion was refused before it was sent, so the control plane handed the turn out
// again and the command ran again, for as long as it printed that much.
func TestAnAcceptanceCommandPrintingMoreThanTheLinkCarriesIsSettled(t *testing.T) {
	bodies := make(chan string, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var raw json.RawMessage
		_ = json.NewDecoder(r.Body).Decode(&raw)
		bodies <- string(raw)
		_, _ = w.Write([]byte(`{"ok":true,"status":"SUCCEEDED"}`))
	}))
	defer srv.Close()

	out, exit, _ := runShellTurn(context.Background(), t.TempDir(),
		"head -c 9000000 /dev/zero | tr '\\0' x; echo; echo all-passed",
		func(string, map[string]interface{}) {}, "t1", nil, time.Minute, "s1", true)
	if exit != 0 || len(out) <= linkMaxRequestBytes {
		t.Fatalf("the command exited %d with %d bytes; the test needs a pass and more than %d", exit, len(out), linkMaxRequestBytes)
	}
	status, err := NewTransport(srv.URL, "token").turnComplete(context.Background(), "s1",
		TurnCompleteRequest{TurnID: "t1", Status: stSucceeded, Subtype: "shell", ShellExitCode: &exit, ShellOutput: &out})
	if err != nil || status != stSucceeded {
		t.Fatalf("turnComplete = %q, %v", status, err)
	}
	body := <-bodies
	if len(body) > linkMaxRequestBytes {
		t.Errorf("the completion is %d bytes, more than the link carries (%d)", len(body), linkMaxRequestBytes)
	}
	var sent TurnCompleteRequest
	if err := json.Unmarshal([]byte(body), &sent); err != nil {
		t.Fatal(err)
	}
	if sent.ShellExitCode == nil || *sent.ShellExitCode != 0 {
		t.Errorf("exit code sent: %v, want 0", sent.ShellExitCode)
	}
	if sent.ShellOutput == nil || len(*sent.ShellOutput) != turnCompleteShellOutputCap || !strings.HasSuffix(*sent.ShellOutput, "all-passed\n") {
		t.Error("the completion does not carry the last of the output")
	}
}

// The same over the runner link, whose own bound is what refused the completion.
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
