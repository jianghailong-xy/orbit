package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"orbit/mountfs"
)

func TestMountStandingRestart(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	for _, standing := range []bool{false, true} {
		name := "per-call"
		if standing {
			name = "standing"
		}
		t.Run(name, func(t *testing.T) {
			f := newMountTestRelay(t)
			configureCLITestRunner(t, f.srv.URL)
			wt := sessionWorktree(t, "sRestart")
			scratch := t.TempDir()
			s, stop := f.service(t, wt, scratch)
			m, _ := s.mountSlot(testSandbox)
			opts := mountOptions{Mode: mountRO, Local: []string{"cache"}, Exclude: []string{"hidden/"}}
			if err := m.configure(mountOptions{Local: opts.Local, Exclude: opts.Exclude}); err != nil {
				t.Fatal(err)
			}
			_, _, err := m.acquire(opts, standing)
			if err != nil {
				t.Fatal(err)
			}
			first := f.next(t)
			_, mark := worktreeMountMark(wt.Session, wt.Path)
			if _, err := os.Stat(mark); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("read-only mount set the commit mark", err)
			}
			path := filepath.Join(scratch, "sandbox-mounts", testSandbox+".json")
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var record map[string]any
			if err := json.Unmarshal(raw, &record); err != nil || record["mountId"] != first.id || record["options"] == nil {
				t.Fatal("incomplete restart metadata", err)
			}
			for k := range record {
				if !slices.Contains([]string{"mountId", "options", "defaults", "standing", "calls", "pending", "attempts", "endReason"}, k) {
					t.Fatal("unexpected persistent state", k)
				}
			}
			for _, encoding := range []string{hex.EncodeToString(first.open.K[:]), base64.StdEncoding.EncodeToString(first.open.K[:])} {
				if strings.Contains(string(raw), encoding) {
					t.Fatal("persisted mount secret")
				}
			}
			stop()
			newSvc, stopAgain := f.service(t, wt, scratch)
			newSvc.restoreMounts()
			newSlot, _ := newSvc.mountSlot(testSandbox)
			if standing {
				second := f.next(t)
				if second.id == first.id || second.open.K == first.open.K || second.open.LocalKey != first.open.LocalKey || second.open.Mode != 2 || !slices.Equal(second.open.Excludes, opts.Exclude) || len(second.open.Locals) != 1 || !slices.Equal(second.open.Locals[0], mountfs.Path{"cache"}) {
					t.Fatal("remount identity or options")
				}
				newSvc.endSession()
				stopAgain()
				if q := f.call(3).query; q.Get("id") != second.id || q.Get("op") != "unmount" {
					t.Fatal("session end", q)
				}
			} else {
				linkWaitFor(t, 3*time.Second, "retire the per-call record", func() bool {
					newSlot.mu.Lock()
					defer newSlot.mu.Unlock()
					return newSlot.record.ID == "" && newSlot.record.Calls == 0
				})
				if f.count() != 2 {
					t.Fatal("recreated per-call mount", f.count())
				}
			}
			q := f.call(1).query
			if q.Get("op") != "unmount" || q.Get("id") != first.id {
				t.Fatal("restart did not unmount exact old id", q)
			}
		})
	}
}

func TestMountStandingDaemonLoss(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	for _, tc := range []struct {
		name     string
		failures int
		replaced bool
	}{
		{"disconnected local bind", 1, false},
		{"three setup refusals", 3, false},
		{"replaced during retry", 1, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newMountTestRelay(t)
			configureCLITestRunner(t, f.srv.URL)
			wt := sessionWorktree(t, "sKilled")
			s, _ := f.service(t, wt, t.TempDir())
			socketDir := shortSocketDir(t)
			sock := filepath.Join(socketDir, "jobs.sock")
			stop, err := startBgJobService(t.Context(), s, sock, filepath.Join(socketDir, "token"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(stop)
			t.Setenv(envBgSocket, sock)
			t.Setenv(envBgToken, s.token)
			m, _ := s.mountSlot(testSandbox)
			opts := mountOptions{Mode: mountRW, Exclude: []string{"dist/"}, Local: []string{"walk-local/"}}
			if err := m.configure(opts); err != nil {
				t.Fatal(err)
			}
			first := f.next(t)
			f.mu.Lock()
			f.deadID, f.setupFailures, f.replacedOnRefusal = first.id, tc.failures, tc.replaced
			f.mu.Unlock()
			// SIGKILL breaks the stream. ctl mount-attach then reports that the daemon is gone.
			_ = first.conn.Close(websocket.StatusInternalError, "ctl stream lost")
			if tc.failures == 1 && !tc.replaced {
				second := f.next(t)
				if second.id == first.id || second.open.K == first.open.K || second.open.Mode != 1 ||
					second.open.LocalKey != first.open.LocalKey || !slices.Equal(second.open.Excludes, opts.Exclude) ||
					len(second.open.Locals) != 1 || !slices.Equal(second.open.Locals[0], mountfs.Path{"walk-local"}) {
					t.Fatal("replacement did not preserve the options with a fresh mount id and key")
				}
				if _, err := runSandboxTool(s.t, wt.Session, "sandbox_unmount", map[string]any{"id": testSandbox}); err != nil {
					t.Fatal(err)
				}
				m.mu.Lock()
				defer m.mu.Unlock()
				if m.live != nil || m.record.ID != "" || m.record.Standing {
					t.Fatal("explicit unmount kept standing intent")
				}
				return
			}
			linkWaitFor(t, 8*time.Second, "standing recovery to end", func() bool {
				m.mu.Lock()
				defer m.mu.Unlock()
				return !m.record.Standing && m.live == nil
			})
			m.mu.Lock()
			attempts := slices.Clone(m.record.Attempts)
			m.mu.Unlock()
			if tc.replaced {
				if len(attempts) != 1 {
					t.Fatalf("retried over a replacement: %v", attempts)
				}
				return
			}
			if len(attempts) != 3 || attempts[2].Sub(attempts[0]) >= 10*time.Minute {
				t.Fatalf("remount attempts: %v", attempts)
			}
			list, err := runSandboxTool(s.t, wt.Session, "sandbox_list", nil)
			if err != nil {
				t.Fatal(err)
			}
			rows := list.(map[string]any)["sandboxes"].([]any)
			note := getString(rows[0].(map[string]any), "mountNote")
			if !strings.Contains(note, "three remount attempts") || !strings.Contains(note, "transport endpoint is not connected") {
				t.Fatalf("missing remount failure in sandbox_list: %q", note)
			}
		})
	}
	f := newMountTestRelay(t)
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sDaemon")
	s, _ := f.service(t, wt, t.TempDir())
	m, _ := s.mountSlot(testSandbox)
	if err := m.configure(mountOptions{Mode: mountRW, Local: []string{"cache"}}); err != nil {
		t.Fatal(err)
	}
	p := f.next(t)
	for i := 0; i < 4; i++ {
		f.row(p.id, "LOST")
		relayControl(p.conn, map[string]any{"type": "end", "reason": "lost", "message": "daemon exited"})
		if i == 3 {
			break
		}
		next := f.next(t)
		if next.id == p.id || next.open.K == p.open.K {
			t.Fatal("daemon loss reused old identity")
		}
		p = next
	}
	linkWaitFor(t, 4*time.Second, "remount cap", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.live == nil && !m.record.Standing && strings.Contains(m.record.EndReason, "three remount attempts")
	})
	notes, err := s.mountOperation(mountNotesOp, nil)
	if err != nil || !strings.Contains(notes.(map[string]string)[testSandbox], "ten minutes") {
		t.Fatal(notes, err)
	}
	m.mu.Lock()
	if len(m.record.Attempts) != 3 || !m.record.takeAttempt(m.record.Attempts[2].Add(10*time.Minute)) {
		t.Error("remount window did not expire")
	}
	m.mu.Unlock()
}

// shortMountReattachLimit shortens the runner's L to 5 s for a case that runs a real outage to its end, and returns it:
// the case asserts the end comes at L and not before, whatever L is, and TestMountRetry holds the default to
// mountfs.ReattachLimit's 60 s on a fake clock. Restored once the case's harnesses have stopped.
func shortMountReattachLimit(t *testing.T) time.Duration {
	t.Helper()
	if mountReattachLimit != mountfs.ReattachLimit {
		t.Fatalf("the runner's L is %s before the case, want mountfs.ReattachLimit's %s", mountReattachLimit, mountfs.ReattachLimit)
	}
	t.Cleanup(func() { mountReattachLimit = mountfs.ReattachLimit })
	mountReattachLimit = 5 * time.Second
	return mountReattachLimit
}

func TestMountStandingReattachLimit(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	limit := shortMountReattachLimit(t)
	f := newMountTestRelay(t)
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sOutage")
	s, _ := f.service(t, wt, t.TempDir())
	m, _ := s.mountSlot(testSandbox)
	_, live, err := m.acquire(mountOptions{Mode: mountRW}, true)
	if err != nil {
		t.Fatal(err)
	}
	p := f.next(t)
	// Keep the sandbox visible, but refuse every upgrade throughout L.
	f.mu.Lock()
	f.attachRefusals = make([]int, 200)
	for i := range f.attachRefusals {
		f.attachRefusals[i] = http.StatusServiceUnavailable
	}
	f.mu.Unlock()
	start := time.Now()
	_ = p.conn.Close(websocket.StatusServiceRestart, "outage")
	select {
	case <-live.done:
	case <-time.After(limit + 10*time.Second):
		t.Fatal("runner kept the old mount beyond the reattach limit")
	}
	var end *mountEnd
	if !errors.As(live.err, &end) || end.reason != "timeout" || time.Since(start) < limit {
		t.Fatal("old mount did not end at L", live.err)
	}
	next := f.next(t)
	if next.id == p.id || next.open.K == p.open.K {
		t.Fatal("reused old mount after L")
	}
}

// A relay that accepts every mount-attach upgrade and drops it before the handshake gives the runner nothing: an
// upgrade alone does not restart L (retryMount), so the mount ends with a timeout at L, and the write that was in
// flight when the stream went is applied at most once and never again.
func TestMountReattachAcceptThenDropEndsAtTheLimit(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	limit := shortMountReattachLimit(t)
	f := newMountTestRelay(t)
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sAcceptDrop")
	s, _ := f.service(t, wt, t.TempDir())
	m, _ := s.mountSlot(testSandbox)
	_, live, err := m.acquire(mountOptions{Mode: mountRW}, false)
	if err != nil {
		t.Fatal(err)
	}
	p := f.next(t)
	f.mu.Lock()
	f.dropAttaches = true
	f.mu.Unlock()
	req := &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpWrite, ID: 2, Floor: 2, Body: &mountfs.RequestBody{Path: mountfs.Path{"work.txt"}, Append: true, Data: []byte("one\n")}}
	if err := p.send(req); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_ = p.conn.Close(websocket.StatusServiceRestart, "deploy") // the write's reply is never read
	select {
	case <-live.done:
	case <-time.After(limit + 10*time.Second):
		t.Fatal("the runner kept reattaching past the reattach limit")
	}
	var end *mountEnd
	if !errors.As(live.err, &end) || end.reason != "timeout" {
		t.Fatal("the mount did not end with the reattach limit's error", live.err)
	}
	if spent := time.Since(start); spent < limit-time.Second {
		t.Fatalf("ended after %s, before L", spent)
	}
	f.mu.Lock()
	drops := f.attachDrops
	f.mu.Unlock()
	if drops < 2 {
		t.Fatalf("%d attaches accepted and dropped, want the runner to keep trying within L", drops)
	}
	select {
	case p := <-f.accepted:
		t.Fatalf("a reattach reached the handshake on %s", p.id)
	default:
	}
	b, err := os.ReadFile(filepath.Join(wt.Path, "work.txt"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	if n := strings.Count(string(b), "one\n"); n > 1 {
		t.Fatalf("the in-flight write was applied %d times", n)
	}
}

func TestMountToolLifecycle(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	f := newMountTestRelay(t)
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sSocket")
	s, _ := f.service(t, wt, t.TempDir())
	socketDir := shortSocketDir(t)
	sock := filepath.Join(socketDir, "jobs.sock")
	stop, err := startBgJobService(t.Context(), s, sock, filepath.Join(socketDir, "token"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(stop)
	t.Setenv(envBgSocket, sock)
	t.Setenv(envBgToken, s.token)
	t.Setenv(envSandbox, "on")
	t.Setenv("ORBIT_SESSION_ID", wt.Session)
	if _, err := bgSocketCall(sock, "other-token", "sandbox_mount", map[string]any{"id": testSandbox}); err == nil {
		t.Fatal("accepted another session token")
	}
	if r := s.handle(bgSocketRequest{Op: "run", Args: map[string]any{"mount": mountRW}}); r.Error == "" {
		t.Fatal("accepted a local background job with a mount")
	}
	manage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/runner/sandboxes/page" && r.Method == http.MethodGet {
			// A wake with mount options reads the sandbox's kind first: a Linux row.
			_ = json.NewEncoder(w).Encode(map[string]any{"items": []any{map[string]any{"id": testSandbox, "kind": "LINUX", "state": "STOPPED"}}, "total": 1})
			return
		}
		if r.URL.Path != "/api/runner/sandboxes" && r.URL.Path != "/api/runner/sandboxes/"+testSandbox+"/wake" {
			t.Errorf("unexpected route %s", r.URL.Path)
		}
		var body map[string]any
		if r.Body != nil {
			_ = json.NewDecoder(r.Body).Decode(&body)
		}
		if _, ok := body["mount"]; ok {
			t.Error("runner-owned mount options sent to API")
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"id": testSandbox, "state": "RUNNING"})
	}))
	defer manage.Close()
	control := NewTransport(manage.URL, "test")
	s.job.notePermissionMode("plan")
	_, err = runSandboxTool(control, wt.Session, "sandbox_create", map[string]any{"purpose": "Exercise the mount tools", "mount": mountRO, "mountLocal": []string{"cache"}, "mountExclude": []string{"dist/"}})
	if err != nil {
		t.Fatal(err)
	}
	p := f.next(t)
	if p.open.Mode != 2 || len(p.open.Locals) != 1 || !slices.Equal(p.open.Excludes, []string{"dist/"}) {
		t.Fatal("create options did not reach OPEN")
	}
	if _, err := runSandboxTool(s.t, wt.Session, "sandbox_mount", map[string]any{"id": testSandbox, "readOnly": true}); err != nil {
		t.Fatal("same-mode join must preserve the standing mount's lists", err)
	}
	if _, err := runSandboxTool(s.t, wt.Session, "sandbox_mount", map[string]any{"id": testSandbox, "readOnly": false}); err == nil {
		t.Fatal("changed a live mount's mode")
	}
	for range 2 {
		opts, err := parseSandboxExecArgs([]string{testSandbox, "--mount=read-only", "--", "pwd"})
		if err != nil || opts.mount != mountRO {
			t.Fatal(opts, err)
		}
		hold, err := holdCommandMount(opts, io.Discard)
		if err != nil {
			t.Fatal(err)
		}
		_ = hold.Close()
	}
	var out bytes.Buffer
	if err := cmdSandboxCLI([]string{"unmount", testSandbox, "--json"}, nil, &out, io.Discard); err != nil {
		t.Fatal(err)
	}
	if f.count() != 2 {
		t.Fatal("standing holder was lost or a second mount was opened", f.count())
	}
	t.Run("CLI wake options", func(t *testing.T) {
		configureCLITestRunner(t, manage.URL)
		if err := cmdSandboxCLI([]string{"wake", testSandbox, "--mount-local", "build", "--mount-exclude", "dist/"}, nil, io.Discard, io.Discard); err != nil {
			t.Fatal(err)
		}
	})
	opts, err := parseSandboxExecArgs([]string{testSandbox, "--mount", "--", "pwd"})
	if err != nil || opts.mount != mountRW {
		t.Fatal(opts, err)
	}
	hold, err := holdCommandMount(opts, &out)
	if err != nil {
		t.Fatal(err)
	}
	p = f.next(t)
	if !strings.Contains(out.String(), "EROFS") || !slices.Equal(p.open.Excludes, []string{"dist/"}) || len(p.open.Locals) != 1 || !slices.Equal(p.open.Locals[0], mountfs.Path{"build"}) {
		t.Fatal("missing Plan note or wake defaults", out.String())
	}
	hold2, err := holdCommandMount(opts, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	req := func(id uint64) *mountfs.Message {
		return &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpWrite, ID: id, Floor: id, Body: &mountfs.RequestBody{Path: mountfs.Path{"work.txt"}, Append: true, Data: []byte("x")}}
	}
	if got := p.reply(t, req(2)).Errno; got != uint32(mountfs.EROFS) {
		t.Fatal("Plan write", got)
	}
	s.job.notePermissionMode("auto")
	if got := p.reply(t, req(3)).Errno; got != 0 {
		t.Fatal("Auto write", got)
	}
	// A reclaimed mount can see the new mode before the service adopts the claim's Git environment.
	cold := &ClaimedSession{WT: wt, SessionID: wt.Session, SandboxEnabled: true, configOnClaim: true, liveMode: s.liveMode}
	s.adoptClaim(cold)
	if got := p.reply(t, req(4)).Errno; got != uint32(mountfs.EROFS) {
		t.Fatal("write before adoption of the full claim", got)
	}
	claim := &ClaimedSession{WT: wt, SessionID: wt.Session, SandboxEnabled: true, liveMode: s.liveMode}
	claim.Agent.Env = map[string]string{"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "core.hooksPath", "GIT_CONFIG_VALUE_0": "."}
	s.adoptClaim(claim)
	if got := p.reply(t, req(5)).Errno; got != uint32(mountfs.EACCES) {
		t.Fatal("first write after adoption missed the claim's configured hooks directory", got)
	}
	_ = hold.Close()
	_ = hold2.Close()
	linkWaitFor(t, 4*time.Second, "last call to unmount", func() bool { return f.count() == 4 })
	if f.call(3).query.Get("op") != "unmount" {
		t.Fatal("did not release command mount")
	}
	out.Reset()
	if err := cmdSandboxCLI([]string{"mount", testSandbox, "--read-only", "--local", "cache", "--exclude", "dist/", "--json"}, nil, &out, io.Discard); err != nil {
		t.Fatal(err)
	}
	p = f.next(t)
	if p.open.Mode != 2 || !strings.Contains(out.String(), p.id) {
		t.Fatal("CLI mount", out.String())
	}
	if err := cmdSandboxCLI([]string{"exec", testSandbox, "--", "true"}, nil, io.Discard, io.Discard); err != nil {
		t.Fatal(err)
	}
	data, err := runSandboxTool(s.t, wt.Session, "sandbox_list", nil)
	if err != nil {
		t.Fatal(err)
	}
	wire, _ := json.Marshal(data)
	if !bytes.Contains(wire, []byte(p.id)) {
		t.Fatal("mount missing from sandbox_list", string(wire))
	}
	s.endSession()
	stop()
}

func TestMountRefusalDoesNotMarkWorktree(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	f := newFakeRelay(t, func(_ int, w http.ResponseWriter, r *http.Request) { relayRefuse(w, 403, "REFUSED", "refused") })
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sRefused")
	s := &bgJobService{sessionID: wt.Session, job: &ClaimedSession{SessionID: wt.Session, WT: wt, SandboxEnabled: true},
		mountCtx: context.Background(), t: NewTransport(f.srv.URL, "test"), scratchDir: t.TempDir()}
	m, _ := s.mountSlot(testSandbox)
	if _, _, err := m.acquire(mountOptions{Mode: mountRW}, false); err == nil {
		t.Fatal("accepted refusal")
	}
	if live := m.serving.Load(); live != nil {
		t.Fatal("refused mount still serves")
	}
	_, mark := worktreeMountMark(wt.Session, wt.Path)
	if _, err := os.Stat(mark); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("refusal set the commit mark", err)
	}
	// Wait for the mount's exact-id cleanup before closing the fake relay.
	linkWaitFor(t, 2*time.Second, "refused mount cleanup", func() bool { m.mu.Lock(); defer m.mu.Unlock(); return m.live == nil })
}

// An explicit unmount ends a standing mount for good (§6.4.5), but it must not
// spend the sandbox: a later sandbox_mount, or a wake with a mount, mounts again.
func TestMountAgainAfterExplicitUnmount(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	for _, tc := range []struct {
		name      string
		killFirst bool
		viaWake   bool
	}{
		{"after a daemon kill and remake", true, false},
		{"without a daemon kill", false, false},
		{"through stop and wake", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newMountTestRelay(t)
			configureCLITestRunner(t, f.srv.URL)
			wt := sessionWorktree(t, "sAgain")
			s, _ := f.service(t, wt, t.TempDir())
			socketDir := shortSocketDir(t)
			sock := filepath.Join(socketDir, "jobs.sock")
			stop, err := startBgJobService(t.Context(), s, sock, filepath.Join(socketDir, "token"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(stop)
			t.Setenv(envBgSocket, sock)
			t.Setenv(envBgToken, s.token)
			m, _ := s.mountSlot(testSandbox)
			opts := mountOptions{Mode: mountRW, Local: []string{"remount-local"}}
			if err := m.configure(opts); err != nil {
				t.Fatal(err)
			}
			p := f.next(t)
			if tc.killFirst {
				f.mu.Lock()
				f.deadID = p.id
				f.mu.Unlock()
				_ = p.conn.Close(websocket.StatusInternalError, "ctl stream lost")
				p = f.next(t)
			}
			got, err := runSandboxTool(s.t, wt.Session, "sandbox_unmount", map[string]any{"id": testSandbox})
			var unmounted struct{ Unmounted string }
			if err == nil {
				err = remarshal(got, &unmounted)
			}
			if err != nil || unmounted.Unmounted != p.id {
				t.Fatal("explicit unmount", got, err)
			}
			if tc.viaWake {
				if err := m.configure(opts); err != nil {
					t.Fatal("wake with a mount", err)
				}
			} else {
				r, err := runSandboxTool(s.t, wt.Session, "sandbox_mount", map[string]any{"id": testSandbox, "local": []string{"remount-local"}})
				var result mountResult
				if err == nil {
					err = remarshal(r, &result)
				}
				if err != nil {
					t.Fatal("sandbox_mount after an explicit unmount", err)
				}
				if result.ID == "" || result.ID == p.id {
					t.Fatalf("mount again reused %q", result.ID)
				}
			}
			again := f.next(t)
			if again.id == p.id || again.open.K == p.open.K || len(again.open.Locals) != 1 ||
				!slices.Equal(again.open.Locals[0], mountfs.Path{"remount-local"}) {
				t.Fatal("mount again did not open a fresh mount with the local directory")
			}
			r := again.reply(t, &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpStatfs, ID: 3, Floor: 1, Body: &mountfs.RequestBody{}})
			if r.Errno != 0 {
				t.Fatalf("the new mount does not serve: errno %d", r.Errno)
			}
		})
	}
}

func TestMountReattachDuringSetup(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	// The relay of ctl mount is lost after its binds and before `mounted` reaches the runner. The
	// reattach succeeds, and ctl mount-attach sends no `mounted`: setup must still end, or it holds
	// the slot's lock with the mount call or the standing mount's recovery waiting on it.
	for _, viaTool := range []bool{true, false} {
		name := "sandbox_mount"
		if !viaTool {
			name = "standing mount from create or wake"
		}
		t.Run(name, func(t *testing.T) {
			f := newMountTestRelay(t)
			configureCLITestRunner(t, f.srv.URL)
			wt := sessionWorktree(t, "sSetupLost")
			s, _ := f.service(t, wt, t.TempDir())
			socketDir := shortSocketDir(t)
			sock := filepath.Join(socketDir, "jobs.sock")
			stop, err := startBgJobService(t.Context(), s, sock, filepath.Join(socketDir, "token"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(stop)
			t.Setenv(envBgSocket, sock)
			t.Setenv(envBgToken, s.token)
			f.mu.Lock()
			f.dropBeforeMounted = 1
			f.mu.Unlock()
			tool := func(name string, out any) <-chan error {
				done := make(chan error, 1)
				go func() {
					got, err := runSandboxTool(s.t, wt.Session, name, map[string]any{"id": testSandbox})
					if err == nil {
						err = remarshal(got, out)
					}
					done <- err
				}()
				return done
			}
			within := func(what string, done <-chan error) {
				t.Helper()
				select {
				case err := <-done:
					if err != nil {
						t.Fatal(what, err)
					}
				case <-time.After(10 * time.Second):
					t.Fatalf("%s still waits after the mount reattached during setup", what)
				}
			}
			var mounted mountResult
			var mountDone <-chan error
			if viaTool {
				mountDone = tool("sandbox_mount", &mounted)
			} else {
				m, _ := s.mountSlot(testSandbox)
				if err := m.configure(mountOptions{Mode: mountRW}); err != nil {
					t.Fatal(err)
				}
			}
			p := f.next(t) // the reattach; the dropped relay never reached `mounted`
			if viaTool {
				within("sandbox_mount", mountDone)
				if mounted.ID != p.id {
					t.Fatalf("mounted %q, reattached %q", mounted.ID, p.id)
				}
			}
			r := p.reply(t, &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpStatfs, ID: 3, Floor: 1, Body: &mountfs.RequestBody{}})
			if r.Errno != 0 {
				t.Fatalf("the reattached mount does not serve: errno %d", r.Errno)
			}
			var unmounted struct{ Unmounted string }
			within("sandbox_unmount", tool("sandbox_unmount", &unmounted))
			if unmounted.Unmounted != p.id {
				t.Fatalf("unmounted %q, not %q", unmounted.Unmounted, p.id)
			}
		})
	}
}

func remarshal(v, out any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, out)
}

// A create that waits for capacity (QUEUED) keeps its create-time mount: the mount attaches once the sandbox runs, as
// for one that starts at once. Found in production 2026-12-10: a create queued ~18 min for CPU reached RUNNING with
// no /mnt/worktree, because the pending mount took QUEUED for a sandbox that would never run and dropped the request.
func TestMountCreateTimeMountSurvivesTheQueue(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	f := newMountTestRelay(t)
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sQueued")
	s, _ := f.service(t, wt, t.TempDir())
	f.sandbox("QUEUED") // capacity is full: the create answered 202 with the sandbox QUEUED
	// What sandbox_create sends the job service once the server accepted the create (sandbox_tools.go).
	if _, err := s.mountOperation(mountConfigOp, map[string]any{"id": testSandbox, "mount": mountRW}); err != nil {
		t.Fatal(err)
	}
	m, _ := s.mountSlot(testSandbox)
	// Several of the pending mount's 1 s reads see QUEUED. It must still be waiting, with no mount made.
	time.Sleep(2500 * time.Millisecond)
	m.mu.Lock()
	standing, pending, live := m.record.Standing, m.record.Pending, m.live
	m.mu.Unlock()
	if !standing || !pending || live != nil {
		t.Fatalf("while QUEUED: standing=%v pending=%v live=%v; the create-time mount must wait for the sandbox to run", standing, pending, live != nil)
	}
	select {
	case p := <-f.accepted:
		t.Fatalf("mounted %s while the sandbox was still QUEUED", p.id)
	default:
	}

	f.sandbox("RUNNING") // room freed: the queue admits it
	p := f.next(t)
	r := p.reply(t, &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpStatfs, ID: 3, Floor: 1, Body: &mountfs.RequestBody{}})
	if r.Errno != 0 {
		t.Fatalf("the mount made after the queue does not serve: errno %d", r.Errno)
	}
	linkWaitFor(t, 4*time.Second, "standing mount after the queue", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.live != nil && m.record.Standing && !m.record.Pending && m.record.ID == p.id && m.record.Options.Mode == mountRW
	})
}
