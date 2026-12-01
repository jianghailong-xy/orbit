package main

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"orbit/linkpb"
)

// A link that has never been had is retried within linkStartupBackoffMax, however many attempts failed, and every
// attempt is logged: a runner that starts while its gateway is being replaced waits seconds, not the backoff's minute,
// and its log says so (2026-12-01, 83 s without a link and nothing in the log between two reclaim lines).
func TestLinkStartupBackoffIsCappedAndEveryAttemptIsLogged(t *testing.T) {
	var lines []string
	w := newLinkWork(nil, nil, func(args ...interface{}) { lines = append(lines, fmt.Sprint(args...)) })
	now := time.Unix(0, 0)
	w.now = func() time.Time { return now }
	refused := errors.New("dial tcp 10.66.0.1:8443: connect: connection refused")
	for i := 0; i < 12; i++ {
		if wait := w.failed(refused); wait > linkStartupBackoffMax {
			t.Fatalf("attempt %d waited %s before the link had ever been had, want at most %s", i, wait, linkStartupBackoffMax)
		}
		now = now.Add(time.Second)
	}
	if len(lines) != 12 {
		t.Fatalf("%d lines logged for 12 attempts before any connection, want every attempt said: %q", len(lines), lines)
	}

	// Once it has been had, the ordinary backoff applies again, and a repeated failure goes quiet.
	w.mu.Lock()
	w.everConnected = true
	w.attempt = 12
	w.mu.Unlock()
	over := 0
	for i := 0; i < 50; i++ {
		if w.failed(refused) > linkStartupBackoffMax {
			over++
		}
	}
	if over == 0 {
		t.Fatal("the backoff stayed capped after a connection had been had")
	}
	before := len(lines)
	w.failed(refused)
	if len(lines) != before {
		t.Fatal("a repeated failure after a connection was had was logged again inside the quiet window")
	}

	// What asking again sooner cannot improve is left to the long wait, capped or not.
	fresh := newLinkWork(nil, nil, func(...interface{}) {})
	if wait := fresh.failed(&linkHTTPError{op: linkTokenRoute, status: 404}); wait < linkLongWait*3/4 {
		t.Fatalf("a server without a runner link was retried in %s, want %s", wait, linkLongWait)
	}
	if wait := linkRetryWait(&linkCloseError{code: linkpb.CloseCode_CLOSE_CODE_UPGRADE_REQUIRED}, 0); wait < linkLongWait*3/4 {
		t.Fatalf("a gateway asking for an upgrade was retried in %s, want %s", wait, linkLongWait)
	}
	if wait := linkRetryWait(&linkCloseError{code: linkpb.CloseCode_CLOSE_CODE_TOO_MANY_CONNECTIONS}, 0); wait > linkStartupBackoffMax {
		t.Fatalf("a closing gateway was retried in %s by a capped startup, want at most %s", wait, linkStartupBackoffMax)
	}
}
