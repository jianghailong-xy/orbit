//go:build linux || darwin

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A failed OpenCode turn, through the real session loop (runOpenCodeSessionProcess) and a fake `opencode`: whatever
// stopped the turn goes to /turn-complete as `error`, and the agent's reply stays in `result`. finishTurn used to
// send only the reply, which the control plane then stored as the reason the session failed (session 5NT9 kept
// "Shell escaping is painful through SSH. …" as its error).

const openCodeFailedReply = "Let me write a script."

// The events a turn that answered puts out before it fails.
const openCodeReplyEvents = `printf '%s\n' '{"type":"step_start","sessionID":"ses_fail","part":{"type":"step-start"}}'
printf '%s\n' '{"type":"text","sessionID":"ses_fail","part":{"type":"text","text":"` + openCodeFailedReply + `"}}'
`

const openCodeErrorEvent = `printf '%s\n' '{"type":"error","sessionID":"ses_fail","error":{"name":"APIError","data":{"message":"upstream 500"}}}'
`

// runOpenCodeSessionTurn runs one turn of a session whose `opencode` runs script, and returns the turn-complete the
// session loop sent and the messages of the ERROR events it put in the transcript.
func runOpenCodeSessionTurn(t *testing.T, script string) (TurnCompleteRequest, []string) {
	t.Helper()
	dir := t.TempDir()
	writeFakeBin(t, dir, providerOpenCode, `if [ "$1" = "--version" ]; then echo 1.19.6; exit 0; fi
`+script)
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))

	var inboxCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/runner/sessions/s1/inbox" {
			http.NotFound(w, r)
			return
		}
		if inboxCalls.Add(1) > 1 {
			<-r.Context().Done() // nothing more to run: an end here would cancel the turn
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(RunInboxResponse{TurnID: "t1", Kind: "message", Content: "fix the deploy"})
	}))
	defer srv.Close()

	var mu sync.Mutex
	var errorEvents []string
	emit := func(typ string, payload map[string]interface{}) {
		if typ == evError {
			mu.Lock()
			errorEvents = append(errorEvents, asString(payload["message"]))
			mu.Unlock()
		}
	}
	completed := make(chan TurnCompleteRequest, 4)
	ctx, cancel := context.WithCancel(context.Background())
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		runOpenCodeSessionProcess(ctx, context.Background(), NewTransport(srv.URL, "token"),
			&ClaimedSession{SessionID: "s1", Agent: AgentExecConfig{Env: map[string]string{}}},
			"", dir, dir, emit, func(string, string, map[string]interface{}) {}, func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error {
				completed <- req
				return nil
			},
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()
	defer func() {
		cancel()
		select {
		case <-ended:
		case <-time.After(30 * time.Second):
			t.Fatal("the session loop did not return once cancelled")
		}
	}()

	select {
	case req := <-completed:
		mu.Lock()
		defer mu.Unlock()
		return req, append([]string(nil), errorEvents...)
	case <-time.After(60 * time.Second):
		t.Fatal("the turn was never completed")
		return TurnCompleteRequest{}, nil
	}
}

func TestOpenCodeFailedTurnSendsItsOwnErrorBesideTheReply(t *testing.T) {
	for _, c := range []struct {
		name, script, subtype, error, result string
		admission                            bool
	}{
		{"an error event after a reply", openCodeReplyEvents + openCodeErrorEvent + "exit 1",
			"error", "upstream 500", openCodeFailedReply, false},
		// A line past the reader's 16 MiB limit breaks the stream; the fake still exits 0.
		{"a broken stream after a reply", openCodeReplyEvents + "head -c 16777280 /dev/zero | tr '\\0' x",
			"stream_error", "bufio.Scanner: token too long", openCodeFailedReply, false},
		{"a non-zero exit after a reply", openCodeReplyEvents + "exit 3",
			"process_error", "exit status 3", openCodeFailedReply, false},
		// With nothing said, the error was already the result: the one case that reached the server right.
		{"an error event and no reply", openCodeErrorEvent + "exit 1",
			"error", "upstream 500", "upstream 500", true},
	} {
		t.Run(c.name, func(t *testing.T) {
			req, errorEvents := runOpenCodeSessionTurn(t, c.script)
			if req.TurnID != "t1" || req.Status != stFailed || req.Subtype != c.subtype {
				t.Fatalf("turn-complete = %s %s %s, want t1 FAILED %s", req.TurnID, req.Status, req.Subtype, c.subtype)
			}
			if req.Error != c.error {
				t.Fatalf("turn-complete error = %q, want %q (result %q)", req.Error, c.error, req.Result)
			}
			if req.Result != c.result {
				t.Fatalf("turn-complete result = %q, want %q", req.Result, c.result)
			}
			// The reason sent is the one the transcript shows.
			if len(errorEvents) != 1 || errorEvents[0] != c.error {
				t.Fatalf("ERROR events = %q, want [%q]", errorEvents, c.error)
			}
			// OpenCode's table names none of these errors, and the admission says whether the agent had answered.
			if req.Failure != nil {
				t.Fatalf("failure = %+v, want none", req.Failure)
			}
			if req.Admission == nil || *req.Admission != c.admission {
				t.Fatalf("admission = %v, want %v", req.Admission, c.admission)
			}
		})
	}
}

// openCodeFailureSamples is one recorded error per row of openCodeFailureRules.
var openCodeFailureSamples = []failureSample{
	{
		// Verbatim from a FAILED session on 2026-12-30 whose provider account had run out of money.
		where: "session.error 2026-12-30 (out of balance)",
		said:  "Insufficient Balance (request_id: bcc470f5-7ea2-4d10-8005-ee80cff05115)",
		kind:  failureAccountAction, text: "Insufficient Balance (request_id: bcc470f5-7ea2-4d10-8005-ee80cff05115)",
	},
	{
		// Verbatim from 28 FAILED sessions of 2026-12-29 and 30 (OpenCode 2.6.7, two free models).
		where: "session.error 2026-12-30 (free limit, OpenCode 2)",
		said:  openCodeLimitMessage,
		kind:  failureUsageLimit, text: openCodeLimitMessage,
	},
	{
		// OpenCode 1.x passes OpenCode Zen's own sentence on.
		where: "opencode.log 2026-12-08 (free limit, OpenCode 1)",
		said:  "Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go",
		kind:  failureUsageLimit,
	},
}

func TestOpenCodeFailureRulesFromRecordedErrors(t *testing.T) {
	assertEveryRuleSampled(t, openCodeFailureRules, openCodeFailureSamples, func(s failureSample) engineFailure {
		return openCodeTurnFailureOf(openCodeTurnResult{Status: stFailed, Error: s.said})
	})
}

// Through the session loop: the account's refusal reaches /turn-complete classified, its words unedited.
func TestOpenCodeOutOfBalanceTurnReportsAccountAction(t *testing.T) {
	said := openCodeFailureSamples[0].said
	done, _ := runOpenCodeSessionTurn(t, `printf '%s\n' '{"type":"error","sessionID":"ses_fail","error":{"name":"APIError","data":{"message":"`+said+`","statusCode":402}}}'
`)
	if done.Status != stFailed || done.Error != said {
		t.Fatalf("turn-complete = %+v", done)
	}
	if done.Failure == nil || done.Failure.Kind != failureAccountAction || done.Failure.Said != said {
		t.Fatalf("failure = %+v, want %s", done.Failure, failureAccountAction)
	}
}

// Through the session loop: a spent free allowance is a usage limit, until the time OpenCode named and only if it did.
func TestOpenCodeFreeLimitTurnReportsUsageLimit(t *testing.T) {
	for _, c := range []struct {
		name, event string
		wait        time.Duration
	}{
		{"a retry time named", openCodeFreeLimitEvent, 63 * time.Minute},
		{"no retry time", strings.Replace(openCodeFreeLimitEvent, `,"retryAfterMs":3780000`, "", 1), 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			before := time.Now().Truncate(time.Second)
			done, _ := runOpenCodeSessionTurn(t, "cat <<'EOF'\n"+c.event+"\nEOF\nexit 1\n")
			if done.Status != stFailed || done.Error != openCodeLimitMessage {
				t.Fatalf("turn-complete = %s %q, want FAILED with OpenCode's words", done.Status, done.Error)
			}
			if done.Failure == nil || done.Failure.Kind != failureUsageLimit || done.Failure.Said != openCodeLimitMessage {
				t.Fatalf("failure = %+v, want %s", done.Failure, failureUsageLimit)
			}
			if c.wait == 0 {
				if done.Failure.Until != "" {
					t.Fatalf("until = %q, want none: OpenCode named no time", done.Failure.Until)
				}
				return
			}
			until, err := time.Parse(time.RFC3339, done.Failure.Until)
			if err != nil || until.Before(before.Add(c.wait)) || until.After(time.Now().Add(c.wait)) {
				t.Fatalf("until = %q (%v), want %s after the failure", done.Failure.Until, err, c.wait)
			}
		})
	}
}
