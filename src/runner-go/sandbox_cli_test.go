package main

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"orbit/sandboxtar"
)

// `orbit sandbox` (docs/sandbox-design.md §7.2, §8) against a relay that speaks the exec WebSocket's protocol v=1 as
// src/apiserver/src/managed-runners/sandbox-exec.ts does: the same query, message kinds, control messages, close
// codes and refusal bodies (answerUpgrade).

type relayCall struct {
	query  url.Values
	header http.Header
}

// fakeRelay serves /api/sandboxes/:id/exec, handing the nth connection to handle, and /api/runner/sandboxes (the
// list a client reads a stop reason from).
type fakeRelay struct {
	t      *testing.T
	srv    *httptest.Server
	mu     sync.Mutex
	calls  []relayCall
	list   string
	handle func(n int, w http.ResponseWriter, r *http.Request)
}

func newFakeRelay(t *testing.T, handle func(n int, w http.ResponseWriter, r *http.Request)) *fakeRelay {
	t.Helper()
	f := &fakeRelay{t: t, handle: handle, list: "[]"}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/runner/sandboxes" && r.Method == http.MethodGet:
			f.mu.Lock()
			body := f.list
			f.mu.Unlock()
			_, _ = io.WriteString(w, body)
		case strings.HasPrefix(r.URL.Path, "/api/sandboxes/") && strings.HasSuffix(r.URL.Path, "/exec"):
			f.mu.Lock()
			n := len(f.calls)
			f.calls = append(f.calls, relayCall{query: r.URL.Query(), header: r.Header.Clone()})
			f.mu.Unlock()
			f.handle(n, w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeRelay) call(n int) relayCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	if n >= len(f.calls) {
		f.t.Fatalf("connection %d was never made (%d were)", n, len(f.calls))
	}
	return f.calls[n]
}

func (f *fakeRelay) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.calls)
}

func relayAccept(t *testing.T, w http.ResponseWriter, r *http.Request) *websocket.Conn {
	t.Helper()
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		t.Errorf("accept: %v", err)
		return nil
	}
	return c
}

func relaySend(c *websocket.Conn, kind byte, payload string) {
	_ = c.Write(context.Background(), websocket.MessageBinary, append([]byte{kind}, payload...))
}

func relayControl(c *websocket.Conn, v map[string]interface{}) {
	b, _ := json.Marshal(v)
	relaySend(c, sandboxKindControl, string(b))
}

// relayRefuse answers an upgrade as answerUpgrade does.
func relayRefuse(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	body := map[string]interface{}{"statusCode": status, "message": message}
	if code != "" {
		body["code"] = code
	}
	_ = json.NewEncoder(w).Encode(body)
}

// relayDrop ends the connection with no answer at all: the network between client and apiserver went.
func relayDrop(w http.ResponseWriter) {
	if hj, ok := w.(http.Hijacker); ok {
		if conn, _, err := hj.Hijack(); err == nil {
			_ = conn.Close()
		}
	}
}

// testClock is the client's clock: it moves only when the client sleeps.
type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) Sleep(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

func (c *testClock) Since(start time.Time) time.Duration { return c.Now().Sub(start) }

var testClockStart = time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)

// newTestExecClient is `orbit sandbox exec`'s client for sandbox sbx-1, on a runner configured for relay, with a
// clock that moves only when the client waits to reattach.
func newTestExecClient(t *testing.T, relay *fakeRelay, stdin io.Reader) (*sandboxExecClient, *bytes.Buffer, *bytes.Buffer, *testClock) {
	t.Helper()
	configureCLITestRunner(t, relay.srv.URL)
	tr, err := cliTransport()
	if err != nil {
		t.Fatal(err)
	}
	var out, errb bytes.Buffer
	c := newSandboxExecClient(tr, "sbx-1", stdin, &out, &errb)
	clock := &testClock{now: testClockStart}
	c.now, c.sleep = clock.Now, clock.Sleep
	return c, &out, &errb, clock
}

func runTestExec(t *testing.T, c *sandboxExecClient, argv ...string) int {
	t.Helper()
	done := make(chan int, 1)
	go func() { done <- runSandboxExec(c, sandboxExecOptions{id: "sbx-1", argv: argv}) }()
	select {
	case code := <-done:
		return code
	case <-time.After(30 * time.Second):
		t.Fatal("exec did not end")
		return -1
	}
}

// §12.2: `orbit sandbox exec <id> -- false` exits 1, the command's own status, over protocol v=1.
func TestSandboxExecExitsWithTheCommandsStatus(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-1", "offset": 0})
		relayControl(c, map[string]interface{}{"type": "exit", "code": 1})
		_ = c.Close(websocket.StatusNormalClosure, "the command ended")
	})
	c, out, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
	if code := runTestExec(t, c, "false"); code != 1 {
		t.Fatalf("exit = %d, want 1 (stderr %q)", code, errb.String())
	}
	q := relay.call(0).query
	if q.Get("v") != "1" || q.Get("op") != "run" || strings.Join(q["argv"], " ") != "false" || q.Get("tty") != "0" {
		t.Errorf("query = %v", q)
	}
	if out.Len() != 0 || errb.Len() != 0 {
		t.Errorf("printed %q / %q for a plain exit", out.String(), errb.String())
	}
	if relay.count() != 1 {
		t.Errorf("%d connections for one command", relay.count())
	}
}

// The same through the command line: `orbit sandbox exec sbx-1 -- false` returns exit status 1 for main to exit with.
func TestSandboxExecCLIReturnsTheStatusToExitWith(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-1", "offset": 0})
		relayControl(c, map[string]interface{}{"type": "exit", "code": 1})
		_ = c.Close(websocket.StatusNormalClosure, "")
	})
	configureCLITestRunner(t, relay.srv.URL)
	var out, errb bytes.Buffer
	err := runOrbitCLI([]string{"sandbox", "exec", "sbx-1", "--", "false"}, strings.NewReader(""), &out, &errb)
	var exit *cliExitError
	if !errors.As(err, &exit) || exit.code != 1 || exit.err != nil {
		t.Fatalf("err = %#v, want exit status 1 and nothing to print", err)
	}
	err = runOrbitCLI([]string{"sandbox", "exec", "sbx-1", "-w", "relative"}, strings.NewReader(""), &out, &errb)
	if !errors.As(err, &exit) || exit.code != 255 {
		t.Fatalf("a usage error: %#v, want exit 255", err)
	}
	if err := runOrbitCLI([]string{"sandbox", "exec", "sbx-1", "--", "true"}, strings.NewReader(""), &out, &errb); err == nil {
		t.Errorf("the relay answers every command with 1; got no error for true")
	}
}

// S17 and S9: the runner's own credential, with this process's session when it runs in one, and none otherwise.
func TestSandboxCallsCarryTheRunnerCredentialAndTheSessionOnlyInOne(t *testing.T) {
	for _, session := range []string{"sess-1", ""} {
		t.Run("session="+session, func(t *testing.T) {
			t.Setenv("ORBIT_SESSION_ID", session)
			var listHeader http.Header
			relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
				c := relayAccept(t, w, r)
				relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-1", "offset": 0})
				relayControl(c, map[string]interface{}{"type": "exit", "code": 0})
				_ = c.Close(websocket.StatusNormalClosure, "")
			})
			c, _, _, _ := newTestExecClient(t, relay, strings.NewReader(""))
			if code := runTestExec(t, c, "true"); code != 0 {
				t.Fatalf("exit %d", code)
			}
			h := relay.call(0).header
			if h.Get("Authorization") != "Bearer runner-secret" {
				t.Errorf("exec authorization = %q, want the runner's credential", h.Get("Authorization"))
			}
			if _, present := h["X-Orbit-Session-Id"]; present != (session != "") || h.Get("X-Orbit-Session-Id") != session {
				t.Errorf("exec session header = %q (present %v), want %q", h.Get("X-Orbit-Session-Id"), present, session)
			}
			if h.Get(runnerCallerHeader) != runnerCallerCLI {
				t.Errorf("exec caller header = %q", h.Get(runnerCallerHeader))
			}

			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				listHeader = r.Header.Clone()
				_, _ = io.WriteString(w, "[]")
			}))
			defer srv.Close()
			configureCLITestRunner(t, srv.URL)
			var out bytes.Buffer
			if err := runOrbitCLI([]string{"sandbox", "list", "--json"}, strings.NewReader(""), &out, io.Discard); err != nil {
				t.Fatalf("list: %v", err)
			}
			if listHeader.Get("Authorization") != "Bearer runner-secret" {
				t.Errorf("list authorization = %q", listHeader.Get("Authorization"))
			}
			if _, present := listHeader["X-Orbit-Session-Id"]; present != (session != "") || listHeader.Get("X-Orbit-Session-Id") != session {
				t.Errorf("list session header = %q (present %v), want %q", listHeader.Get("X-Orbit-Session-Id"), present, session)
			}
			if strings.TrimSpace(out.String()) != `{"sandboxes":[],"total":0}` {
				t.Errorf("list printed %q", out.String())
			}
		})
	}
}

// §8: a socket closed 1012 (an apiserver stopping in a deploy) is reattached by command id from the client's offset,
// started.offset + 5 + the payload of every stdout and stderr message, and no output is written twice.
func TestSandboxExecReattachesFromItsOffsetAcrossADeploy(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		switch n {
		case 0:
			relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-7", "offset": 100})
			relaySend(c, sandboxKindStdout, "hello\n")
			relaySend(c, sandboxKindStderr, "warn\n")
			_ = c.Close(websocket.StatusServiceRestart, "The apiserver is stopping: reattach")
		default:
			relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-7", "offset": 121})
			relaySend(c, sandboxKindStdout, "world\n")
			relayControl(c, map[string]interface{}{"type": "exit", "code": 0})
			_ = c.Close(websocket.StatusNormalClosure, "")
		}
	})
	c, out, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
	if code := runTestExec(t, c, "make", "test"); code != 0 {
		t.Fatalf("exit %d, stderr %q", code, errb.String())
	}
	q := relay.call(1).query
	if q.Get("v") != "1" || q.Get("op") != "attach" || q.Get("id") != "cmd-7" || q.Get("offset") != "121" {
		t.Errorf("reattach query = %v, want op=attach id=cmd-7 offset=121", q)
	}
	if q.Has("argv") {
		t.Errorf("a reattach ran the command again: %v", q)
	}
	if out.String() != "hello\nworld\n" || errb.String() != "warn\n" {
		t.Errorf("stdout %q stderr %q", out.String(), errb.String())
	}
}

// T13: the client reattaches on any close, a socket cut with no close frame and a 1011 included.
func TestSandboxExecReattachesAfterACutAndA1011(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		switch n {
		case 0:
			relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-2", "offset": 0})
			// Take the client's end of stdin first: closing over unread bytes resets the connection, and on
			// Windows a reset discards the output the client has not read yet.
			_, _, _ = c.Read(r.Context())
			_ = c.CloseNow() // the TCP connection goes, no close frame
		case 1:
			relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-2", "offset": 0})
			relayControl(c, map[string]interface{}{"type": "error", "message": "connection to the sandbox lost; the command's state is unknown (pods/exec ended)"})
			_ = c.Close(websocket.StatusInternalError, "the connection to the sandbox was lost")
		default:
			relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-2", "offset": 0})
			relayControl(c, map[string]interface{}{"type": "exit", "code": 3})
			_ = c.Close(websocket.StatusNormalClosure, "")
		}
	})
	c, _, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
	if code := runTestExec(t, c, "sh", "-c", "exit 3"); code != 3 {
		t.Fatalf("exit %d, want 3; stderr %q", code, errb.String())
	}
	if relay.count() != 3 {
		t.Errorf("%d connections, want 3", relay.count())
	}
	if errb.Len() != 0 {
		t.Errorf("a reattach that worked printed %q", errb.String())
	}
}

// §8, forced: the client's connection is cut, the apiserver cannot be reached for over nine minutes, and when the
// client reattaches the command was killed for having no client for 10 minutes. exec exits 255 and says so.
func TestSandboxExecReportsACommandKilledAfterTenMinutesWithoutAClient(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	var clock *testClock
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		if n == 0 {
			c := relayAccept(t, w, r)
			relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-9", "offset": 0})
			relaySend(c, sandboxKindStdout, "running\n")
			// Take the client's end of stdin first: closing over unread bytes resets the connection, and on
			// Windows a reset discards the output the client has not read yet.
			_, _, _ = c.Read(r.Context())
			_ = c.CloseNow()
			return
		}
		if clock.Since(testClockStart) < 9*time.Minute+30*time.Second {
			relayRefuse(w, http.StatusServiceUnavailable, "", "The apiserver is stopping: try again")
			return
		}
		c := relayAccept(t, w, r)
		// What the relay sends for the supervisor's KILLED_UNATTACHED end (sandbox-exec-protocol.ts endMessage).
		relayControl(c, map[string]interface{}{"type": "killed", "reason": "KILLED_UNATTACHED", "code": 255, "message": "the command was killed after 10 minutes without a client"})
		_ = c.Close(websocket.StatusNormalClosure, "the command ended")
	})
	c, out, errb, clk := newTestExecClient(t, relay, strings.NewReader(""))
	clock = clk
	code := runTestExec(t, c, "sleep", "3600")
	if code != 255 {
		t.Fatalf("exit %d, want 255", code)
	}
	if !strings.Contains(errb.String(), "the command was killed after 10 minutes without a client") {
		t.Errorf("stderr = %q", errb.String())
	}
	if out.String() != "running\n" {
		t.Errorf("stdout = %q", out.String())
	}
	last := relay.call(relay.count() - 1).query
	if last.Get("op") != "attach" || last.Get("id") != "cmd-9" || last.Get("offset") != "13" {
		t.Errorf("the reattach that got through = %v", last)
	}
}

// §8, forced: the client cannot reach the sandbox at all for 10 minutes, by refusals and by a network that is gone.
// exec exits 255 and says the command's state is unknown, and tries no longer than the window.
func TestSandboxExecGivesUpAfterTenMinutesAsLost(t *testing.T) {
	for _, how := range []string{"refused", "unreachable"} {
		t.Run(how, func(t *testing.T) {
			t.Setenv("ORBIT_SESSION_ID", "")
			var clock *testClock
			var attempts []time.Duration
			var mu sync.Mutex
			relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
				if n == 0 {
					c := relayAccept(t, w, r)
					relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-3", "offset": 0})
					// Take the client's end of stdin first: closing over unread bytes resets the connection, and on
					// Windows a reset discards the output the client has not read yet.
					_, _, _ = c.Read(r.Context())
					_ = c.CloseNow()
					return
				}
				mu.Lock()
				attempts = append(attempts, clock.Since(testClockStart))
				mu.Unlock()
				if how == "refused" {
					relayRefuse(w, http.StatusTooManyRequests, "SANDBOX_EXEC_TOO_MANY", "This sandbox already has 8 attached clients.")
					return
				}
				relayDrop(w)
			})
			c, _, errb, clk := newTestExecClient(t, relay, strings.NewReader(""))
			clock = clk
			if code := runTestExec(t, c, "make"); code != 255 {
				t.Fatalf("exit %d, want 255", code)
			}
			if strings.TrimSpace(errb.String()) != "orbit sandbox exec: connection to the sandbox lost; the command's state is unknown" {
				t.Errorf("stderr = %q", errb.String())
			}
			mu.Lock()
			defer mu.Unlock()
			if len(attempts) < 30 {
				t.Fatalf("%d reattach attempts in 10 minutes", len(attempts))
			}
			if lastTry := attempts[len(attempts)-1]; lastTry > sandboxReattachWindow || lastTry < sandboxReattachWindow-15*time.Second {
				t.Errorf("the last attempt was at %s, want just under %s", lastTry, sandboxReattachWindow)
			}
		})
	}
}

// A relay that accepts every op=attach upgrade and drops it at once, with no frame or only the attach's `started`
// echo, gives the client nothing: such a connection does not restart the reattach window. exec exits 255 within the
// window from the first loss instead of reattaching for ever (CI job 146167658937 hung 20 minutes on this).
func TestSandboxExecAcceptThenDropDoesNotRestartTheReattachWindow(t *testing.T) {
	for _, echo := range []bool{false, true} {
		name := "bare"
		if echo {
			name = "started echo"
		}
		t.Run(name, func(t *testing.T) {
			t.Setenv("ORBIT_SESSION_ID", "")
			const cap = 200 // past this the old client was reattaching for ever: refuse, so the test fails, not hangs
			relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
				if n > cap {
					relayRefuse(w, http.StatusNotFound, "SANDBOX_EXEC_UNKNOWN_COMMAND", "No such command.")
					return
				}
				c := relayAccept(t, w, r)
				if n == 0 {
					relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-4", "offset": 0})
					relaySend(c, sandboxKindStdout, "running\n")
					// Take the client's end of stdin first: closing over unread bytes resets the connection, and on
					// Windows a reset discards the output the client has not read yet.
					_, _, _ = c.Read(r.Context())
				} else if echo {
					relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-4", "offset": 13})
				}
				_ = c.CloseNow()
			})
			c, out, errb, clock := newTestExecClient(t, relay, strings.NewReader(""))
			code := runTestExec(t, c, "make")
			if code != 255 {
				t.Fatalf("exit %d, want 255", code)
			}
			if strings.TrimSpace(errb.String()) != "orbit sandbox exec: "+sandboxExecLostMessage {
				t.Errorf("stderr = %q", errb.String())
			}
			if out.String() != "running\n" {
				t.Errorf("stdout = %q", out.String())
			}
			if n := relay.count() - 1; n > cap {
				t.Fatalf("%d reattaches, every one accepted and dropped: the window restarted on each upgrade", n)
			}
			if spent := clock.Since(testClockStart); spent > sandboxReattachWindow {
				t.Errorf("gave up after %s, past the %s window", spent, sandboxReattachWindow)
			}
		})
	}
}

// A reattach that does bring something, output or the apiserver's heartbeat ping, starts a new window at its loss:
// a command that keeps going across many short connections is not given up on.
func TestSandboxExecProgressRestartsTheReattachWindow(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	const rounds = 12
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		switch {
		case n == 0:
			relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-5", "offset": 0})
			_, _, _ = c.Read(r.Context())
		case n < rounds && n%3 == 1:
			relaySend(c, sandboxKindStdout, "x")
			_, _, _ = c.Read(r.Context())
		case n < rounds:
			// Two heartbeat-only connections in a row: without the ping counting, the second loss is past the window.
			go func() {
				for {
					if _, _, err := c.Read(r.Context()); err != nil {
						return
					}
				}
			}()
			ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			err := c.Ping(ctx)
			cancel()
			if err != nil {
				t.Errorf("ping: %v", err)
			}
		default:
			relayControl(c, map[string]interface{}{"type": "exit", "code": 0})
			_ = c.Close(websocket.StatusNormalClosure, "")
			return
		}
		_ = c.CloseNow()
	})
	c, out, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
	// The first reattach after progress waits 1 s, the next 2 s: only a window restarted by each connection's progress
	// lasts all of them.
	c.window = 1500 * time.Millisecond
	if code := runTestExec(t, c, "make"); code != 0 {
		t.Fatalf("exit %d, stderr %q", code, errb.String())
	}
	if relay.count() != rounds+1 || out.String() != strings.Repeat("x", (rounds+1)/3) {
		t.Errorf("%d connections, stdout %q", relay.count(), out.String())
	}
}

// A connection lost before the command was named has nothing to reattach to: exec says the state is unknown at once.
func TestSandboxExecLostBeforeTheCommandWasNamed(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		_ = c.CloseNow()
	})
	c, _, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
	if code := runTestExec(t, c, "true"); code != 255 {
		t.Fatalf("exit %d", code)
	}
	if !strings.Contains(errb.String(), sandboxExecLostMessage) || relay.count() != 1 {
		t.Errorf("stderr %q after %d connections", errb.String(), relay.count())
	}
}

// T1b: a sandbox stopped OUT_OF_MEMORY is said to have run out of memory, both when the relay says so and when a
// reattach finds the sandbox stopped; any other stop is said to have stopped the sandbox, with its reason and the
// failure its row records when they are known.
func TestSandboxExecSaysTheSandboxRanOutOfMemory(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	t.Run("told on the socket", func(t *testing.T) {
		relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
			c := relayAccept(t, w, r)
			relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-4", "offset": 0})
			relayControl(c, map[string]interface{}{"type": "killed", "reason": "SANDBOX_STOPPED", "code": 255, "message": "the sandbox stopped while the command ran", "stopReason": "OUT_OF_MEMORY"})
			_ = c.Close(websocket.StatusNormalClosure, "the sandbox stopped")
		})
		c, _, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
		if code := runTestExec(t, c, "tsc"); code != 255 {
			t.Fatalf("exit %d", code)
		}
		if !strings.Contains(errb.String(), "the sandbox ran out of memory and stopped; wake it with more cpu (memory follows cpu)") {
			t.Errorf("stderr = %q", errb.String())
		}
	})
	t.Run("told on the socket with the failure", func(t *testing.T) {
		relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
			c := relayAccept(t, w, r)
			relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-4", "offset": 0})
			relayControl(c, map[string]interface{}{"type": "killed", "reason": "SANDBOX_STOPPED", "code": 255, "message": "the sandbox stopped while the command ran", "stopReason": "LOST",
				"failure": "The Windows supervisor ended: DISK_FULL: The machine's disk reached 14.0 GiB of its 15 GiB scratch volume."})
			_ = c.Close(websocket.StatusNormalClosure, "the sandbox stopped")
		})
		c, _, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
		if code := runTestExec(t, c, "tsc"); code != 255 {
			t.Fatalf("exit %d", code)
		}
		want := "orbit sandbox exec: the sandbox stopped while the command ran (LOST: The Windows supervisor ended: DISK_FULL: The machine's disk reached 14.0 GiB of its 15 GiB scratch volume)"
		if strings.TrimSpace(errb.String()) != want {
			t.Errorf("stderr = %q, want %q", errb.String(), want)
		}
	})
	for reason, want := range map[string]string{
		"OUT_OF_MEMORY":      sandboxExecOutOfMemoryMessage,
		"IDLE":               sandboxExecStoppedMessage + " (IDLE)",
		"NETWORK_UNCONFINED": sandboxExecStoppedMessage + " (NETWORK_UNCONFINED: Its supervisor reached 10.0.0.1:6443 at a re-probe)",
	} {
		t.Run("found on reattach, "+reason, func(t *testing.T) {
			relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
				if n == 0 {
					c := relayAccept(t, w, r)
					relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-5", "offset": 0})
					// Take the client's end of stdin first: closing over unread bytes resets the connection, and on
					// Windows a reset discards the output the client has not read yet.
					_, _, _ = c.Read(r.Context())
					_ = c.CloseNow()
					return
				}
				relayRefuse(w, http.StatusConflict, "SANDBOX_NOT_RUNNING", "The sandbox is STOPPED: only a running sandbox takes commands.")
			})
			failure := ""
			if reason == "NETWORK_UNCONFINED" {
				failure = "Its supervisor reached 10.0.0.1:6443 at a re-probe."
			}
			relay.list = fmt.Sprintf(`[{"id":"other","state":"RUNNING","stopReason":null},{"id":"sbx-1","state":"STOPPED","stopReason":%q,"failure":%q}]`, reason, failure)
			c, _, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
			if code := runTestExec(t, c, "tsc"); code != 255 {
				t.Fatalf("exit %d", code)
			}
			if strings.TrimSpace(errb.String()) != "orbit sandbox exec: "+want {
				t.Errorf("stderr = %q, want %q", errb.String(), want)
			}
		})
	}
}

// stdin is forwarded, and its end is sent as an empty stdin message.
func TestSandboxExecForwardsStdinAndItsEnd(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	got := make(chan []string, 1)
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-6", "offset": 0})
		var seen []string
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		for {
			_, data, err := c.Read(ctx)
			if err != nil {
				break
			}
			if data[0] != sandboxKindStdin {
				continue
			}
			if len(data) == 1 {
				seen = append(seen, "<EOF>")
				break
			}
			seen = append(seen, string(data[1:]))
		}
		got <- seen
		relayControl(c, map[string]interface{}{"type": "exit", "code": 0})
		_ = c.Close(websocket.StatusNormalClosure, "")
	})
	c, _, _, _ := newTestExecClient(t, relay, strings.NewReader("abc"))
	if code := runTestExec(t, c, "cat"); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if seen := <-got; strings.Join(seen, "|") != "abc|<EOF>" {
		t.Errorf("stdin seen = %v", seen)
	}
}

// A refusal on the socket (error, then 1000) is the end: printed, exit 255, no reattach. A refused first dial says
// why, with the sandbox gone said plainly.
func TestSandboxExecRefusals(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		relayControl(c, map[string]interface{}{"type": "error", "message": "The sandbox's supervisor refused the command."})
		_ = c.Close(websocket.StatusNormalClosure, "")
	})
	c, _, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
	if code := runTestExec(t, c, "true"); code != 255 || !strings.Contains(errb.String(), "refused the command") || relay.count() != 1 {
		t.Errorf("exit %d, stderr %q, %d connections", code, errb.String(), relay.count())
	}
	for status, want := range map[int]string{
		http.StatusConflict: "The sandbox is STOPPED: only a running sandbox takes commands.",
		http.StatusNotFound: sandboxExecGoneMessage,
	} {
		relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
			code := map[int]string{http.StatusConflict: "SANDBOX_NOT_RUNNING"}[status]
			msg := map[int]string{http.StatusConflict: "The sandbox is STOPPED: only a running sandbox takes commands.", http.StatusNotFound: "sandbox not found"}[status]
			relayRefuse(w, status, code, msg)
		})
		c, _, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
		if code := runTestExec(t, c, "true"); code != 255 || strings.TrimSpace(errb.String()) != "orbit sandbox exec: "+want {
			t.Errorf("%d: exit %d, stderr %q", status, code, errb.String())
		}
	}
}

// exec waits for a sandbox that is queued or starting, its checkout's copy included, and only then connects, once. A
// sandbox that failed or was cancelled while it was waited for is left to the server's refusal.
func TestSandboxExecWaitsForAStartingSandbox(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	poll := sandboxSeedPollEvery
	sandboxSeedPollEvery = time.Millisecond
	t.Cleanup(func() { sandboxSeedPollEvery = poll })
	for _, tc := range []struct {
		name   string
		states []string // one per read; "" is a failed read, and the last one stays
		code   int
		says   int // how often it says that it waits
	}{
		{"a create", []string{"RESOLVING", "PROVISIONING", "UNPACKING", "", "STARTING", "SEEDING", "RUNNING"}, 0, 1},
		{"a wake", []string{"WAKING", "RUNNING"}, 0, 1},
		{"already running", []string{"RUNNING"}, 0, 0},
		{"unreadable", []string{""}, 0, 0},
		{"queued", []string{"QUEUED", "QUEUED", "PROVISIONING", "RUNNING"}, 0, 1},
		{"queued after it began to start", []string{"PROVISIONING", "QUEUED", "QUEUED", "UNPACKING", "RUNNING"}, 0, 2},
		{"cancelled while queued", []string{"QUEUED", "CANCELLED"}, 255, 1},
		{"failed while waiting", []string{"UNPACKING", "FAILED"}, 255, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var mu sync.Mutex
			reads, dials := 0, 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				defer mu.Unlock()
				last := tc.states[len(tc.states)-1]
				if r.URL.Path == "/api/runner/sandboxes" {
					state := tc.states[min(reads, len(tc.states)-1)]
					reads++
					if state == "" {
						relayRefuse(w, http.StatusBadRequest, "", "no list")
						return
					}
					fmt.Fprintf(w, `[{"id":"sbx-1","state":%q}]`, state)
					return
				}
				if !strings.HasSuffix(r.URL.Path, "/exec") {
					http.NotFound(w, r)
					return
				}
				dials++
				if reads < len(tc.states) {
					t.Errorf("connected after %d reads of %v", reads, tc.states)
				}
				if tc.code != 0 {
					relayRefuse(w, http.StatusConflict, "SANDBOX_NOT_RUNNING", "The sandbox is "+last+": only a running sandbox takes commands.")
					return
				}
				c := relayAccept(t, w, r)
				relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-1", "offset": 0})
				relayControl(c, map[string]interface{}{"type": "exit", "code": 0})
				_ = c.Close(websocket.StatusNormalClosure, "")
			}))
			t.Cleanup(srv.Close)
			configureCLITestRunner(t, srv.URL)
			var out, errb bytes.Buffer
			err := runOrbitCLI([]string{"sandbox", "exec", "sbx-1", "--", "true"}, strings.NewReader(""), &out, &errb)
			code := 0
			var exit *cliExitError
			if errors.As(err, &exit) {
				code = exit.code
			} else if err != nil {
				t.Fatal(err)
			}
			if code != tc.code || dials != 1 {
				t.Errorf("exit %d after %d connections, want %d after 1 (stderr %q)", code, dials, tc.code, errb.String())
			}
			said := strings.Count(errb.String(), "the command runs once it has started")
			if said != tc.says {
				t.Errorf("said %d times that it waits, want %d: %q", said, tc.says, errb.String())
			}
		})
	}
}

// fakeTerminal is a terminal of a fixed size.
type fakeTerminal struct {
	rows, cols int
	raw        *int
}

func (f fakeTerminal) makeRaw() (func(), error) {
	*f.raw++
	return func() { *f.raw-- }, nil
}

func (f fakeTerminal) size() (int, int, bool) { return f.rows, f.cols, true }

// With no command, exec asks for a login shell on a terminal of this terminal's size, raw while it runs.
func TestSandboxExecShellAsksForATerminal(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	t.Setenv("TERM", "xterm-256color")
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-8", "offset": 0})
		relayControl(c, map[string]interface{}{"type": "exit", "code": 0})
		_ = c.Close(websocket.StatusNormalClosure, "")
	})
	c, _, _, _ := newTestExecClient(t, relay, strings.NewReader(""))
	raw := 0
	c.terminal = fakeTerminal{rows: 40, cols: 120, raw: &raw}
	opts, err := parseSandboxExecArgs([]string{"sbx-1"})
	if err != nil {
		t.Fatal(err)
	}
	if code := runSandboxExec(c, opts); code != 0 {
		t.Fatalf("exit %d", code)
	}
	q := relay.call(0).query
	if q.Has("argv") || q.Get("tty") != "1" || q.Get("rows") != "40" || q.Get("cols") != "120" || q.Get("term") != "xterm-256color" {
		t.Errorf("query = %v", q)
	}
	if raw != 0 {
		t.Errorf("the terminal was left raw (%d)", raw)
	}
}

func TestParseSandboxExecArgs(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want sandboxExecOptions
		err  string
	}{
		{args: []string{"sbx"}, want: sandboxExecOptions{id: "sbx", tty: true}},
		{args: []string{"sbx", "--", "false"}, want: sandboxExecOptions{id: "sbx", argv: []string{"false"}}},
		{args: []string{"sbx", "-t", "-w", "/work/app", "--", "bash", "-lc", "make test"}, want: sandboxExecOptions{id: "sbx", tty: true, cwd: "/work/app", argv: []string{"bash", "-lc", "make test"}}},
		{args: []string{"-t", "sbx", "--", "top"}, want: sandboxExecOptions{id: "sbx", tty: true, argv: []string{"top"}}},
		{args: []string{"sbx", "--", "grep", "--help"}, want: sandboxExecOptions{id: "sbx", argv: []string{"grep", "--help"}}},
		{args: []string{}, err: "needs the sandbox's id"},
		{args: []string{"sbx", "ls"}, err: "put the command after --"},
		{args: []string{"sbx", "--"}, err: "nothing follows --"},
		{args: []string{"sbx", "-w", "work"}, err: "absolute path"},
	} {
		got, err := parseSandboxExecArgs(tc.args)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Errorf("%v: err = %v, want %q", tc.args, err, tc.err)
			}
			continue
		}
		if err != nil || got.id != tc.want.id || got.tty != tc.want.tty || got.cwd != tc.want.cwd || strings.Join(got.argv, "\x00") != strings.Join(tc.want.argv, "\x00") {
			t.Errorf("%v: got %+v, %v; want %+v", tc.args, got, err, tc.want)
		}
	}
	// `--help` after `--` is the command's, not exec's.
	var out bytes.Buffer
	if err := cmdSandboxCLI([]string{"exec", "--help"}, nil, &out, io.Discard); err != nil || !strings.Contains(out.String(), "orbit sandbox exec <id>") {
		t.Errorf("exec --help: %v %q", err, out.String())
	}
}

// §12.11, the CLI's half: in Plan mode `orbit sandbox create` and `wake` are refused before anything is sent, in the
// words the MCP tool uses; reads, and exec (gated by the engine's shell rules, §7.1), are not Orbit's Plan gate's.
func TestPlanModeRefusesSandboxCreateAtTheCLI(t *testing.T) {
	plan := func() (string, bool, error) { return "plan", true, nil }
	auto := func() (string, bool, error) { return "auto", true, nil }
	for _, args := range [][]string{{"sandbox", "create"}, {"sandbox", "create", "--seed", "checkout"}, {"sandbox", "wake", "sbx-1"}} {
		err := cliPlanRefusal(args, plan)
		if err == nil || !strings.HasPrefix(err.Error(), planGateRefusalLead) || !strings.Contains(err.Error(), "orbit "+args[0]+" "+args[1]) {
			t.Errorf("%v in Plan: %v", args, err)
		}
		if err := cliPlanRefusal(args, auto); err != nil {
			t.Errorf("%v in auto: %v", args, err)
		}
	}
	for _, args := range [][]string{{"sandbox", "list"}, {"sandbox", "create", "--help"}, {"sandbox", "exec", "sbx-1", "--", "ls"}} {
		if err := cliPlanRefusal(args, plan); err != nil {
			t.Errorf("%v in Plan: %v", args, err)
		}
	}
	// Through the command line: nothing reaches the server.
	reached := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached = true }))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	if refusal := cliPlanRefusal([]string{"sandbox", "create"}, plan); refusal == nil {
		t.Fatal("no refusal")
	}
	if reached {
		t.Error("a refused create reached the server")
	}
}

// create, wake, extend, stop and delete send what the tools send, to the same routes; a server without sandboxes is
// said so.
func TestSandboxControlCommandsCallTheSandboxRoutes(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	type sent struct {
		method, path, body string
	}
	var got []sent
	off := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got = append(got, sent{r.Method, r.URL.Path, string(b)})
		if off {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, `{"id":"sbx-1","state":"RESOLVING"}`)
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	run := func(args ...string) error {
		return runOrbitCLI(append([]string{"sandbox"}, args...), strings.NewReader(""), io.Discard, io.Discard)
	}
	for _, tc := range []struct {
		args               []string
		method, path, body string
	}{
		{[]string{"create", "--purpose", "Load the fixture database", "--image", "postgres:17", "--cpu", "2", "--ttl-minutes", "60", "--seed", "checkout", "--json"},
			"POST", "/api/runner/sandboxes", `{"cpu":2,"image":"postgres:17","purpose":"Load the fixture database","seed":"checkout","ttlMinutes":60}`},
		{[]string{"wake", "sbx-1", "--ttl-minutes", "30", "--cpu", "4"}, "POST", "/api/runner/sandboxes/sbx-1/wake", `{"cpu":4,"ttlMinutes":30}`},
		{[]string{"extend", "sbx-1", "--minutes", "30"}, "POST", "/api/runner/sandboxes/sbx-1/extend", `{"minutes":30}`},
		{[]string{"stop", "sbx-1"}, "POST", "/api/runner/sandboxes/sbx-1/stop", `{}`},
		{[]string{"delete", "sbx-1"}, "DELETE", "/api/runner/sandboxes/sbx-1", ``},
	} {
		got = nil
		if err := run(tc.args...); err != nil {
			t.Errorf("%v: %v", tc.args, err)
			continue
		}
		want := []sent{{tc.method, tc.path, tc.body}}
		if tc.args[0] == "wake" {
			// A wake reads the sandbox's kind first, so a macOS or Windows sandbox is refused here.
			want = append([]sent{{"GET", "/api/runner/sandboxes/page", ""}}, want...)
		}
		if len(got) != len(want) {
			t.Errorf("%v sent %+v, want %+v", tc.args, got, want)
			continue
		}
		for i := range want {
			if got[i].method != want[i].method || got[i].path != want[i].path || got[i].body != want[i].body {
				t.Errorf("%v sent %+v, want %+v", tc.args, got, want)
				break
			}
		}
	}
	for _, args := range [][]string{{"wake"}, {"extend", "sbx-1", "--image", "x"}, {"create", "--purpose", "Try a seed", "--seed", "everything"}, {"list", "sbx-1"},
		{"wake", "sbx-1", "--purpose", "Another purpose"},
		// Memory and disk follow cpu: --memory and --disk are no flags of create or wake.
		{"create", "--purpose", "Run the pg specs", "--memory", "8"}, {"wake", "sbx-1", "--memory", "16"},
		{"create", "--purpose", "Run the pg specs", "--disk", "20"}, {"wake", "sbx-1", "--disk", "20"}} {
		got = nil
		if err := run(args...); err == nil || len(got) != 0 {
			t.Errorf("%v: err %v after %d requests, want a refusal before any", args, err, len(got))
		}
	}
	for _, text := range []string{sandboxHelp, sandboxActionHelp["create"], sandboxActionHelp["wake"], sandboxCLICapabilities[0].Usage,
		strings.Join(sandboxCLICapabilities[0].Arguments, " "), sandboxCLICapabilities[1].Usage, strings.Join(sandboxCLICapabilities[1].Arguments, " ")} {
		if strings.Contains(text, "--memory") || strings.Contains(text, "--disk") {
			t.Errorf("the CLI still offers --memory or --disk: %s", text)
		}
	}
	for _, action := range []string{"create", "wake"} {
		if help := sandboxActionHelp[action]; !strings.Contains(help, "--cpu N") || !strings.Contains(help, "4 GiB per core") {
			t.Errorf("orbit sandbox %s --help does not say memory follows --cpu: %s", action, help)
		}
	}
	if help := sandboxActionHelp["create"]; !strings.Contains(help, "disk at 8 GiB") || !strings.Contains(help, "A wake with more cpu grows the disk; none shrinks it") {
		t.Errorf("orbit sandbox create --help does not say disk follows --cpu, grown by a larger wake: %s", help)
	}
	if help := sandboxActionHelp["wake"]; !strings.Contains(help, "More cpu grows its disk") || !strings.Contains(help, "never shrinks it") {
		t.Errorf("orbit sandbox wake --help does not say more cpu grows the disk and less never shrinks it: %s", help)
	}
	off = true
	var errb bytes.Buffer
	err := runOrbitCLI([]string{"sandbox", "create", "--purpose", "Run the pg specs"}, strings.NewReader(""), io.Discard, &errb)
	if err == nil || !strings.Contains(err.Error()+errb.String(), "This Orbit server has no sandboxes.") {
		t.Errorf("create on a server without sandboxes: %v %q", err, errb.String())
	}
}

// `orbit sandbox create` needs --purpose: without it, or with a blank one, it is refused in English before anything
// is sent; with it, the purpose goes to the route. The help and the catalogue say the flag is required, and
// `orbit sandbox list` prints each sandbox's purpose.
func TestSandboxCreateCLIRequiresPurpose(t *testing.T) {
	for _, session := range []string{"sess-1", ""} {
		t.Setenv("ORBIT_SESSION_ID", session)
		var bodies []string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(r.Body)
			bodies = append(bodies, string(b))
			if r.Method == http.MethodGet {
				_, _ = io.WriteString(w, `[{"id":"sbx-1","state":"RUNNING","purpose":"Run the pg specs for the canary fix"},{"id":"sbx-0","state":"STOPPED","purpose":null}]`)
				return
			}
			_, _ = io.WriteString(w, `{"id":"sbx-1","state":"RESOLVING","purpose":"Run the pg specs for the canary fix"}`)
		}))
		configureCLITestRunner(t, srv.URL)
		run := func(args ...string) (string, error) {
			var out bytes.Buffer
			err := runOrbitCLI(append([]string{"sandbox"}, args...), strings.NewReader(""), &out, io.Discard)
			return out.String(), err
		}
		want := `orbit sandbox: orbit sandbox create needs --purpose: say what you will do in the sandbox, in one short sentence, for example "Run the apiserver pg specs for the canary fix"`
		for _, args := range [][]string{{"create"}, {"create", "--cpu", "2", "--json"}, {"create", "--purpose", ""}, {"create", "--purpose", " \t "}} {
			if _, err := run(args...); err == nil || err.Error() != want {
				t.Errorf("session %q, %v: %v", session, args, err)
			}
		}
		if _, err := run("create", "--purpose", strings.Repeat("x", 201)); err == nil || !strings.Contains(err.Error(), "at most 200 characters; this one has 201") {
			t.Errorf("session %q, 201 characters: %v", session, err)
		}
		if len(bodies) != 0 {
			t.Fatalf("session %q: a refused create reached the server: %v", session, bodies)
		}
		out, err := run("create", "--purpose", " Run the pg specs for the canary fix ", "--cpu", "2", "--json")
		if err != nil {
			t.Fatalf("session %q, with --purpose: %v", session, err)
		}
		if len(bodies) != 1 || bodies[0] != `{"cpu":2,"purpose":"Run the pg specs for the canary fix"}` {
			t.Errorf("session %q sent %v", session, bodies)
		}
		if !strings.Contains(out, `"purpose":"Run the pg specs for the canary fix"`) {
			t.Errorf("session %q: the receipt does not print the purpose: %s", session, out)
		}
		for _, args := range [][]string{{"list"}, {"list", "--json"}} {
			out, err := run(args...)
			if err != nil || !strings.Contains(strings.ReplaceAll(out, `": "`, `":"`), `"purpose":"Run the pg specs for the canary fix"`) || !strings.Contains(strings.ReplaceAll(out, `": `, `":`), `"purpose":null`) {
				t.Errorf("session %q, %v: %v %s", session, args, err, out)
			}
		}
		srv.Close()
	}
	for where, text := range map[string]string{"orbit sandbox --help": sandboxHelp, "orbit sandbox create --help": sandboxActionHelp["create"], "the catalogue's usage": sandboxCLICapabilities[0].Usage} {
		if !strings.Contains(text, "orbit sandbox create --purpose TEXT [--image REF]") {
			t.Errorf("%s does not show --purpose as required: %s", where, text)
		}
	}
	if !strings.Contains(sandboxActionHelp["create"], "--purpose TEXT       Required.") || !strings.Contains(sandboxActionHelp["create"], "one short sentence") {
		t.Errorf("create's help does not describe --purpose: %s", sandboxActionHelp["create"])
	}
	if got := sandboxCLICapabilities[0].Arguments[0]; got != "--purpose <text> (required)" {
		t.Errorf("the catalogue's first create argument is %q", got)
	}
}

// §16.5 at the CLI: a create or a wake the server queued prints the queue's sentence, and --json the receipt; one
// that was not queued prints as before. `orbit sandbox list` shows a queued sandbox's state as QUEUED (position N)
// and "waiting since" when it joined where a running one shows its stop time (S35: no time it stops waiting); --json
// prints the server's fields. The help
// of create and wake says so.
func TestSandboxCLISaysASandboxIsQueued(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	const queued = `{"id":"sbx-2","state":"QUEUED","stopsAt":null,"queuePosition":2,"queuedAt":"2026-12-05T14:02:00.000Z","message":"Orbit Cloud has no room for this sandbox right now, so it is queued: position 2."}`
	const running = `{"id":"sbx-1","state":"RUNNING","stopsAt":"2026-12-05T16:00:00.000Z","queuePosition":null,"queuedAt":null}`
	receipt := queued
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_, _ = io.WriteString(w, "["+running+","+queued+"]")
			return
		}
		_, _ = io.WriteString(w, receipt)
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	run := func(args ...string) string {
		t.Helper()
		var out bytes.Buffer
		if err := runOrbitCLI(append([]string{"sandbox"}, args...), strings.NewReader(""), &out, io.Discard); err != nil {
			t.Fatalf("%v: %v", args, err)
		}
		return out.String()
	}
	want := "Sandbox sbx-2 is queued (position 2): Orbit Cloud has no room for it right now. It starts when room frees; " +
		"`orbit sandbox list` shows when it is RUNNING, and `orbit sandbox stop sbx-2` stops waiting.\n"
	for _, args := range [][]string{{"create", "--purpose", "Run the pg specs"}, {"wake", "sbx-2"}} {
		if got := run(args...); got != want {
			t.Errorf("%v printed %q, want %q", args, got, want)
		}
		if got := run(append(args, "--json")...); !sameJSONText(t, got, queued) {
			t.Errorf("%v --json printed %q, want the receipt", args, got)
		}
	}
	receipt = `{"id":"sbx-4","state":"QUEUED","queuePosition":1,"hold":"PLAN_NOT_STARTED","message":"Sandbox sbx-4 is held: the team's plan has not started."}`
	if got, want := run("wake", "sbx-4"), "Sandbox sbx-4 is held: the team's plan has not started. `orbit sandbox stop sbx-4` stops waiting.\n"; got != want {
		t.Errorf("a held sandbox printed %q, want %q", got, want)
	}
	receipt = `{"id":"sbx-3","state":"RESOLVING"}`
	if got := run("create", "--purpose", "Run the pg specs"); strings.Contains(got, "queued") || !strings.Contains(got, `"state": "RESOLVING"`) {
		t.Errorf("a create that was not queued printed %q", got)
	}
	receipt = `{"id":"sbx-3","state":"WAKING"}`
	if got := run("wake", "sbx-3"); strings.Contains(got, "queued") || !strings.Contains(got, `"state": "WAKING"`) {
		t.Errorf("a wake that was not queued printed %q", got)
	}

	list := run("list")
	for _, part := range []string{`"state": "QUEUED (position 2)"`, `"stopsAt": "waiting since 2026-12-05T14:02:00Z"`, `"state": "RUNNING"`, `"stopsAt": "2026-12-05T16:00:00.000Z"`} {
		if !strings.Contains(list, part) {
			t.Errorf("orbit sandbox list does not show %s: %s", part, list)
		}
	}
	if got := run("list", "--json"); !sameJSONText(t, got, `{"sandboxes":[`+running+","+queued+`],"total":2}`) {
		t.Errorf("orbit sandbox list --json printed %q, want the server's fields", got)
	}

	const answers = "Answers at once with the sandbox's id and state: RESOLVING (WAKING for a wake), or QUEUED with its position when Orbit Cloud has no room."
	for _, action := range []string{"create", "wake"} {
		if help := strings.Join(strings.Fields(sandboxActionHelp[action]), " "); !strings.Contains(help, answers) {
			t.Errorf("orbit sandbox %s --help does not say %q: %s", action, answers, sandboxActionHelp[action])
		}
	}
	if help := sandboxActionHelp["list"]; !strings.Contains(help, "QUEUED (position N)") {
		t.Errorf("orbit sandbox list --help does not say how a queued sandbox shows: %s", help)
	}
}

func TestSandboxListCLIFlagsReachPageRoute(t *testing.T) {
	var gotPath, gotQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		_, _ = io.WriteString(w, `{"items":[{"id":"sbx-1","state":"STOPPED","purpose":"Run pg specs"}],"nextCursor":"cur-next","total":3}`)
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	var out bytes.Buffer
	err := runOrbitCLI([]string{"sandbox", "list", "--query", "pg specs", "--state", "wakeable", "--mine", "--limit", "10", "--cursor", "cur-prev", "--json"}, strings.NewReader(""), &out, io.Discard)
	if err != nil {
		t.Fatalf("list with flags: %v", err)
	}
	if gotPath != "/api/runner/sandboxes/page" {
		t.Fatalf("path = %q", gotPath)
	}
	for _, want := range []string{"query=pg+specs", "state=wakeable", "mine=true", "limit=10", "cursor=cur-prev"} {
		if !strings.Contains(gotQuery, want) {
			t.Errorf("query %q missing %q", gotQuery, want)
		}
	}
	if !sameJSONText(t, out.String(), `{"sandboxes":[{"id":"sbx-1","state":"STOPPED","purpose":"Run pg specs"}],"total":3,"nextCursor":"cur-next"}`) {
		t.Errorf("unexpected output: %s", out.String())
	}
}

// TestSandboxListCLISummaryPrintsTheToolsPage: --summary prints the compact page sandbox_list
// answers with by default, not the server's full rows.
func TestSandboxListCLISummaryPrintsTheToolsPage(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"items":[{"id":"sbx-1","state":"STOPPED","purpose":"Run pg specs","imageDigest":"sha256:abc"}],"total":1}`)
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	var out bytes.Buffer
	if err := runOrbitCLI([]string{"sandbox", "list", "--summary"}, strings.NewReader(""), &out, io.Discard); err != nil {
		t.Fatalf("list --summary: %v", err)
	}
	if got := out.String(); !strings.Contains(got, "sbx-1") || strings.Contains(got, "sha256:abc") {
		t.Errorf("list --summary printed %q, want the compact row without imageDigest", got)
	}
}

func TestSandboxCLIShowsCancelledReceiptAndAcceptsCancelledStateFilter(t *testing.T) {
	var gotQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "POST" && r.URL.Path == "/api/runner/sandboxes/sbx-q/stop":
			_, _ = io.WriteString(w, `{"id":"sbx-q","state":"CANCELLED","stopReason":"OWNER","message":"This sandbox was cancelled before its first run: nothing is kept and it cannot be woken."}`)
		case r.Method == "GET" && r.URL.Path == "/api/runner/sandboxes/page":
			gotQuery = r.URL.RawQuery
			_, _ = io.WriteString(w, `{"items":[{"id":"sbx-q","state":"CANCELLED","stopReason":"OWNER","purpose":"Run pg specs"}],"total":1}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)

	var stopOut bytes.Buffer
	if err := runOrbitCLI([]string{"sandbox", "stop", "sbx-q", "--json"}, strings.NewReader(""), &stopOut, io.Discard); err != nil {
		t.Fatalf("sandbox stop: %v", err)
	}
	if !strings.Contains(stopOut.String(), `"state":"CANCELLED"`) || !strings.Contains(stopOut.String(), "nothing is kept") {
		t.Errorf("sandbox stop receipt = %s, want CANCELLED and cancellation message", stopOut.String())
	}

	var listOut bytes.Buffer
	if err := runOrbitCLI([]string{"sandbox", "list", "--state", "CANCELLED", "--json"}, strings.NewReader(""), &listOut, io.Discard); err != nil {
		t.Fatalf("sandbox list --state CANCELLED: %v", err)
	}
	if !strings.Contains(gotQuery, "state=CANCELLED") || !strings.Contains(listOut.String(), `"state":"CANCELLED"`) {
		t.Errorf("list query=%q out=%s, want state=CANCELLED", gotQuery, listOut.String())
	}
}

// sameJSONText says whether two JSON texts hold the same value, whatever the order of their keys.
func sameJSONText(t *testing.T, got, want string) bool {
	t.Helper()
	var a, b interface{}
	if err := json.Unmarshal([]byte(got), &a); err != nil {
		t.Errorf("not JSON: %q", got)
		return false
	}
	if err := json.Unmarshal([]byte(want), &b); err != nil {
		t.Fatalf("the test's own JSON: %v", err)
	}
	return reflect.DeepEqual(a, b)
}

// relayTarOut serves one tar-out: the archive as stdout messages, then the copy's exit.
func relayTarOut(t *testing.T, data []byte, exit int) *fakeRelay {
	return newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		for len(data) > 0 {
			k := min(len(data), 700)
			relaySend(c, sandboxKindStdout, string(data[:k]))
			data = data[k:]
		}
		relayControl(c, map[string]interface{}{"type": "exit", "code": exit})
		_ = c.Close(websocket.StatusNormalClosure, "")
	})
}

func testTar(t *testing.T, entries ...tar.Header) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, h := range entries {
		body := ""
		if h.Typeflag == tar.TypeReg {
			body = "content of " + h.Name
			h.Size = int64(len(body))
		}
		h.Mode = 0o644
		if err := tw.WriteHeader(&h); err != nil {
			t.Fatal(err)
		}
		_, _ = io.WriteString(tw, body)
	}
	_ = tw.Close()
	return buf.Bytes()
}

// §12.10 through the client: a hostile tar-out is refused and writes nothing; a sound one lands in the directory;
// one whose copy failed in the sandbox lands nowhere.
func TestSandboxCopyOutThroughTheRelay(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	rules := sandboxtar.RulesFor(runtime.GOOS)
	for name, entries := range map[string][]tar.Header{
		"dot-dot":       {{Name: "../evil.txt", Typeflag: tar.TypeReg}},
		"absolute path": {{Name: "/tmp/orbit-evil.txt", Typeflag: tar.TypeReg}},
		"link out":      {{Name: "work/", Typeflag: tar.TypeDir}, {Name: "work/l", Typeflag: tar.TypeSymlink, Linkname: "../../.."}},
		"device":        {{Name: "work/", Typeflag: tar.TypeDir}, {Name: "work/null", Typeflag: tar.TypeChar, Devmajor: 1, Devminor: 3}},
	} {
		t.Run(name, func(t *testing.T) {
			relay := relayTarOut(t, testTar(t, entries...), 0)
			c, _, _, _ := newTestExecClient(t, relay, nil)
			dest := filepath.Join(t.TempDir(), "out")
			err := copyOutOfSandbox(context.Background(), c, "/work", dest, rules, sandboxtar.DefaultLimits)
			if err == nil || !strings.Contains(err.Error(), "nothing was copied") {
				t.Fatalf("err = %v", err)
			}
			if left, _ := os.ReadDir(dest); len(left) != 0 {
				t.Errorf("dest holds %d entries", len(left))
			}
			if q := relay.call(0).query; q.Get("op") != "tar-out" || q.Get("path") != "/work" || q.Get("v") != "1" {
				t.Errorf("query = %v", q)
			}
		})
	}
	t.Run("sound", func(t *testing.T) {
		relay := relayTarOut(t, testTar(t, tar.Header{Name: "work/", Typeflag: tar.TypeDir}, tar.Header{Name: "work/a.txt", Typeflag: tar.TypeReg}), 0)
		c, _, _, _ := newTestExecClient(t, relay, nil)
		dest := filepath.Join(t.TempDir(), "out")
		if err := copyOutOfSandbox(context.Background(), c, "/work", dest, rules, sandboxtar.DefaultLimits); err != nil {
			t.Fatal(err)
		}
		if got, _ := os.ReadFile(filepath.Join(dest, "work", "a.txt")); string(got) != "content of work/a.txt" {
			t.Errorf("a.txt = %q", got)
		}
	})
	t.Run("failed in the sandbox", func(t *testing.T) {
		relay := relayTarOut(t, testTar(t, tar.Header{Name: "work/", Typeflag: tar.TypeDir}, tar.Header{Name: "work/a.txt", Typeflag: tar.TypeReg}), 2)
		c, _, _, _ := newTestExecClient(t, relay, nil)
		dest := filepath.Join(t.TempDir(), "out")
		if err := copyOutOfSandbox(context.Background(), c, "/work", dest, rules, sandboxtar.DefaultLimits); err == nil || !strings.Contains(err.Error(), "exit 2") {
			t.Fatalf("err = %v", err)
		}
		if left, _ := os.ReadDir(dest); len(left) != 0 {
			t.Errorf("dest holds %d entries", len(left))
		}
	})
}

// A copy in sends the path as a tar named from its last component, then the end of stdin, and waits for the exit.
func TestSandboxCopyInThroughTheRelay(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	names := make(chan []string, 1)
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		c.SetReadLimit(4 << 20)
		pr, pw := io.Pipe()
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			for {
				_, data, err := c.Read(ctx)
				if err != nil || (data[0] == sandboxKindStdin && len(data) == 1) {
					pw.Close()
					return
				}
				_, _ = pw.Write(data[1:])
			}
		}()
		tr := tar.NewReader(pr)
		var seen []string
		for {
			hdr, err := tr.Next()
			if err != nil {
				break
			}
			seen = append(seen, hdr.Name)
		}
		_, _ = io.Copy(io.Discard, pr)
		names <- seen
		relayControl(c, map[string]interface{}{"type": "exit", "code": 0})
		_ = c.Close(websocket.StatusNormalClosure, "")
	})
	src := filepath.Join(t.TempDir(), "proj")
	if err := os.MkdirAll(filepath.Join(src, "pkg"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "pkg", "x.go"), bytes.Repeat([]byte("y"), 600<<10), 0o644); err != nil {
		t.Fatal(err)
	}
	c, _, _, _ := newTestExecClient(t, relay, nil)
	if err := copyIntoSandbox(context.Background(), c, src, "/work"); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(<-names, ","); got != "proj/,proj/pkg/,proj/pkg/x.go" {
		t.Errorf("the sandbox got %s", got)
	}
	if q := relay.call(0).query; q.Get("op") != "tar-in" || q.Get("path") != "/work" {
		t.Errorf("query = %v", q)
	}
}

func TestSandboxCopyArgs(t *testing.T) {
	for arg, want := range map[string][3]string{
		"sbx-1:/work":       {"sbx-1", "/work", "remote"},
		"3571oIN:/work/x y": {"3571oIN", "/work/x y", "remote"},
		`C:\Users\me`:       {"", `C:\Users\me`, ""},
		"C:/Users/me":       {"", "C:/Users/me", ""},
		"./out":             {"", "./out", ""},
	} {
		id, p, remote := sandboxCopyArg(arg)
		if id != want[0] || p != want[1] || remote != (want[2] == "remote") {
			t.Errorf("%q = %q %q %v", arg, id, p, remote)
		}
	}
	for _, args := range [][]string{{"a", "b"}, {"sbx-1:/a", "sbx-2:/b"}, {"only"}, {"sbx-1:work", "./x"}} {
		if err := cmdSandboxCopyCLI(args, io.Discard); err == nil {
			t.Errorf("%v: no refusal", args)
		}
	}
}

func TestSandboxExposeAndUnexposeCLI(t *testing.T) {
	// Plan mode refuses expose and unexpose before anything is sent.
	var reached bool
	var exposed map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = true
		switch r.URL.Path {
		case "/api/runner/sandboxes/sbx-1/expose":
			exposed = nil
			_ = json.NewDecoder(r.Body).Decode(&exposed)
			_, _ = w.Write([]byte(`{"preview":{"id":"p1","sandboxId":"sbx-1","url":"https://p1.preview.invalid","port":3000,"visibility":"owner","state":"LIVE","publicUntil":null,"pendingPublicApproval":true}}`))
		case "/api/runner/sandboxes/sbx-1/unexpose":
			_, _ = w.Write([]byte(`{"sandboxId":"sbx-1","port":3000,"unexposed":true}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	f := newGateFixture(t, "plan")
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv(envRunnerChild, "1")
	t.Setenv(envSandbox, "on")
	t.Setenv(envPreview, "on")
	t.Setenv(envBgSocket, f.socket)
	t.Setenv(envBgToken, "tok")

	for _, args := range [][]string{{"sandbox", "expose", "sbx-1", "3000"}, {"sandbox", "unexpose", "sbx-1", "3000"}} {
		err := runOrbitCLI(args, strings.NewReader(""), io.Discard, io.Discard)
		if err == nil || !strings.Contains(err.Error(), planGateRefusalLead) {
			t.Errorf("%v in Plan: got %v", args, err)
		}
	}
	if reached {
		t.Fatal("Plan mode sent a request to the server")
	}

	// Switch out of Plan mode and test flag parsing, pendingPublicApproval receipt, and unexpose.
	f.setMode("default")
	var out bytes.Buffer
	if err := runOrbitCLI([]string{"sandbox", "expose", "sbx-1", "3000", "--name", "web", "--public", "--minutes", "60"}, strings.NewReader(""), &out, io.Discard); err != nil {
		t.Fatalf("expose failed: %v", err)
	}
	if !strings.Contains(out.String(), "pendingPublicApproval") || !strings.Contains(out.String(), "confirm a card") {
		t.Errorf("expose human output = %q", out.String())
	}

	out.Reset()
	if err := runOrbitCLI([]string{"sandbox", "expose", "--public", "sbx-1", "3000", "--json"}, strings.NewReader(""), &out, io.Discard); err != nil {
		t.Fatalf("expose --json failed: %v", err)
	}
	if !strings.Contains(out.String(), `"pendingPublicApproval":true`) {
		t.Errorf("expose --json output = %q", out.String())
	}
	if _, sent := exposed["command"]; sent {
		t.Errorf("expose without --command sent one: %v", exposed)
	}

	if err := runOrbitCLI([]string{"sandbox", "expose", "sbx-1", "3000", "--command", "npm start -- --port 3000", "--cwd", "/work/app"}, strings.NewReader(""), io.Discard, io.Discard); err != nil {
		t.Fatalf("expose --command failed: %v", err)
	}
	if exposed["command"] != "npm start -- --port 3000" || exposed["cwd"] != "/work/app" {
		t.Errorf("expose --command sent %v", exposed)
	}

	out.Reset()
	if err := runOrbitCLI([]string{"sandbox", "unexpose", "sbx-1", "3000", "--json"}, strings.NewReader(""), &out, io.Discard); err != nil {
		t.Fatalf("unexpose --json failed: %v", err)
	}
	if !strings.Contains(out.String(), `"unexposed":true`) {
		t.Errorf("unexpose --json output = %q", out.String())
	}

	// Invalid port or missing port fails locally.
	for _, bad := range [][]string{
		{"sandbox", "expose", "sbx-1"},
		{"sandbox", "expose", "sbx-1", "80"},
		{"sandbox", "unexpose", "sbx-1", "70000"},
	} {
		if err := runOrbitCLI(bad, strings.NewReader(""), io.Discard, io.Discard); err == nil {
			t.Errorf("%v: expected error", bad)
		}
	}

	// When ORBIT_PREVIEW is off in a session, CLI refuses before sending.
	t.Setenv(envPreview, "off")
	reached = false
	if err := runOrbitCLI([]string{"sandbox", "expose", "sbx-1", "3000"}, strings.NewReader(""), io.Discard, io.Discard); err == nil || !strings.Contains(err.Error(), previewsOffMessage) || reached {
		t.Errorf("off preview CLI: err=%v reached=%v", err, reached)
	}
}
