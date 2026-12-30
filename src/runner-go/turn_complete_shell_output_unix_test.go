//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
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
