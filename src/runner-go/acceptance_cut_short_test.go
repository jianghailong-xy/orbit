package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Which shell turns runSynchronousShellTurn marks as cut short by the runner: an acceptance command whose context the
// runner ended before the command did, and nothing else. Its own budget expiring is distinct from a runner stop.
// a person's `!` command is never one, and a person's Stop still ends it INTERRUPTED.
func TestOnlyAnAcceptanceCommandTheRunnerEndedIsCutShort(t *testing.T) {
	cases := []struct {
		name       string
		resp       RunInboxResponse
		cancel     bool // the runner ends the turn's context once the command has started
		userStop   bool // a person's Stop arrives once the command has started
		wantStatus string
		wantExit   int
		wantCut    bool
		wantReason string
	}{
		{name: "acceptance ended by the runner", resp: RunInboxResponse{TaskAcceptance: true, Content: "sleep 60"},
			cancel: true, wantStatus: stSucceeded, wantExit: -1, wantCut: true, wantReason: "runner_stopped"},
		{name: "acceptance at its budget", resp: RunInboxResponse{TaskAcceptance: true, Content: "sleep 60", AcceptanceTimeoutSeconds: 1},
			wantStatus: stSucceeded, wantExit: -1, wantReason: "budget"},
		{name: "acceptance run to its end", resp: RunInboxResponse{TaskAcceptance: true, Content: "exit 3"},
			wantStatus: stSucceeded, wantExit: 3, wantReason: "exited"},
		{name: "a person's command ended by the runner", resp: RunInboxResponse{Content: "sleep 60"},
			cancel: true, wantStatus: stSucceeded, wantExit: -1},
		{name: "a person's command ended by their Stop", resp: RunInboxResponse{Content: "sleep 60"},
			userStop: true, wantStatus: stInterrupted},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			started := filepath.Join(t.TempDir(), "started")
			resp := c.resp
			resp.TurnID, resp.Kind = "turn-1", "shell"
			resp.Content = "touch " + shellQuote(filepath.ToSlash(started)) + "; " + resp.Content
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			poller := &inboxPoller{}
			go func() {
				deadline := time.Now().Add(20 * time.Second)
				for time.Now().Before(deadline) {
					if _, err := os.Stat(started); err == nil {
						break
					}
					time.Sleep(10 * time.Millisecond)
				}
				if c.cancel {
					cancel()
				}
				if c.userStop {
					poller.stopShellTurn(&RunInboxResponse{TurnID: "stop-1", Kind: "interrupt"})
				}
			}()
			req, err := runSynchronousShellTurn(ctx, nil, &ClaimedSession{}, t.TempDir(), &resp,
				func(string, map[string]interface{}) {}, poller)
			if err != nil {
				t.Fatal(err)
			}
			if req.Status != c.wantStatus {
				t.Fatalf("the turn settled %s (%q), want %s", req.Status, req.Result, c.wantStatus)
			}
			if c.wantStatus == stSucceeded {
				if req.ShellExitCode == nil {
					t.Errorf("the turn reported no exit code, want %d", c.wantExit)
				} else if *req.ShellExitCode != c.wantExit {
					t.Errorf("the turn reported exit %d, want %d", *req.ShellExitCode, c.wantExit)
				}
			}
			if req.AcceptanceEndReason != c.wantReason || (req.AcceptanceDurationMs != nil) != resp.TaskAcceptance {
				t.Errorf("reason = %q, duration = %v, want %q on acceptance turns only", req.AcceptanceEndReason, req.AcceptanceDurationMs, c.wantReason)
			}
			if req.AcceptanceCutShort != c.wantCut {
				t.Errorf("the turn is cut short by the runner: %v, want %v", req.AcceptanceCutShort, c.wantCut)
			}
		})
	}
}
