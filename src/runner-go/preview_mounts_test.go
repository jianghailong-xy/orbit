package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"orbit/mountfs"
)

const (
	previewTestSandbox = "019b6e9c-2f0a-7c3e-9a51-6f1d2c3b4a59"
	previewTestSession = "019b6e9c-1111-7c3e-9a51-6f1d2c3b4a59"
	previewTestWait    = "2026-12-30T01:02:03.456Z"
)

var previewTestOptions = mountOptions{Mode: mountRO, Exclude: []string{".env", "*.pem"}, Local: []string{"app/node_modules"}}

func previewTestRunner(t *testing.T) (*previewMountManager, *mountTestRelay, *Worktree) {
	t.Helper()
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	f := newMountTestRelay(t)
	f.fakeRelay.mu.Lock()
	f.sandboxID = previewTestSandbox
	f.writeListLocked()
	f.fakeRelay.mu.Unlock()
	configureCLITestRunner(t, f.srv.URL)
	root := filepath.Join(worktreesDir(), previewTestSession)
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	wt := &Worktree{Session: previewTestSession, Path: root}
	return previewTestManager(t, f), f, wt
}

func previewTestManager(t *testing.T, f *mountTestRelay) *previewMountManager {
	t.Helper()
	pool := newSessionPool(1)
	p := newPreviewMountManager(NewTransport(f.srv.URL, "runner-secret"), pool)
	pool.previewMounts = p
	t.Cleanup(p.stop)
	return p
}

func previewTestService(t *testing.T, p *previewMountManager, f *mountTestRelay, wt *Worktree) (*bgJobService, func()) {
	t.Helper()
	s, stop := f.service(t, wt, runDir(wt.Session))
	s.pool = p.pool
	s.restoreMounts()
	return s, stop
}

func previewList(wait string) []previewMount {
	// Heartbeats and the agent use different spellings of the ids.
	return []previewMount{{SandboxID: previewTestSandbox, SessionID: publicID(previewTestSession), WaitSince: wait}}
}

func (p *previewMountManager) testSlot() *sessionMount {
	p.mu.Lock()
	h := p.hostLocked(previewTestSession)
	p.mu.Unlock()
	m, _ := h.mountSlot(publicID(previewTestSandbox))
	return m
}

func previewReport(t *testing.T, peer *mountTestPeer) mountReport {
	t.Helper()
	select {
	case report := <-peer.reports:
		return report
	case <-time.After(5 * time.Second):
		t.Fatal("no mount report")
	}
	return mountReport{}
}

func endTestMount(t *testing.T, m *sessionMount, requested bool) {
	t.Helper()
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, _, err := m.unmountLocked(requested); err != nil {
		t.Fatal(err)
	}
}

func checkRestore(t *testing.T, m *sessionMount, mode string) {
	t.Helper()
	raw, err := os.ReadFile(m.recordPath(m.sandbox))
	if err != nil {
		t.Fatal(err)
	}
	var rec mountRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		t.Fatal(err)
	}
	opts, ok := rec.Restore.options()
	if mode == "" {
		if rec.Restore != nil {
			t.Fatal("restore was not cleared")
		}
		return
	}
	if !ok || opts.Mode != mode || !slices.Equal(opts.Exclude, previewTestOptions.Exclude) ||
		!slices.Equal(opts.Local, previewTestOptions.Local) {
		t.Fatal("standing read-only options were not saved exactly")
	}
}

func TestPreviewMountRestoreRecordAndPromotion(t *testing.T) {
	p, f, wt := previewTestRunner(t)
	s, _ := previewTestService(t, p, f, wt)
	m, _ := s.mountSlot(publicID(previewTestSandbox))
	if err := m.configure(mountOptions{Exclude: previewTestOptions.Exclude, Local: previewTestOptions.Local}); err != nil {
		t.Fatal(err)
	}
	_, live, err := m.acquire(mountOptions{Mode: mountRO}, false)
	if err != nil {
		t.Fatal(err)
	}
	first := f.next(t)
	report := previewReport(t, first)
	if report.Standing == nil || *report.Standing || report.FilesForMs == nil {
		t.Fatalf("per-command report: %+v", report)
	}
	checkRestore(t, m, "")
	_, promoted, err := m.acquire(previewTestOptions, true)
	if err != nil || promoted != live {
		t.Fatal("promotion replaced the mount", err)
	}
	report = previewReport(t, first)
	if report.Standing == nil || !*report.Standing || report.WaitSince != "" {
		t.Fatalf("promotion report: %+v", report)
	}
	checkRestore(t, m, mountRO)

	relayControl(first.conn, map[string]any{"type": "end", "reason": "SANDBOX_STOPPED"})
	linkWaitFor(t, 4*time.Second, "stopped mount", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.live == nil && m.record.ID == ""
	})
	f.row("", "")
	checkRestore(t, m, mountRO)

	if err := m.configure(mountOptions{}); err != nil {
		t.Fatal(err)
	}
	_, call, err := m.acquire(mountOptions{Mode: mountRO}, false)
	if err != nil {
		t.Fatal(err)
	}
	second := f.next(t)
	if len(second.open.Excludes) != 0 {
		t.Fatal("the per-command mount should use this wake's defaults")
	}
	m.release(call)
	checkRestore(t, m, mountRO)
	if _, _, err := m.acquire(mountOptions{Mode: mountRW}, true); err != nil {
		t.Fatal(err)
	}
	f.next(t)
	checkRestore(t, m, "")

	endTestMount(t, m, false)
	if _, _, err := m.acquire(previewTestOptions, true); err != nil {
		t.Fatal(err)
	}
	f.next(t)
	endTestMount(t, m, true)
	checkRestore(t, m, "")

	if _, _, err := m.acquire(previewTestOptions, true); err != nil {
		t.Fatal(err)
	}
	f.next(t)
	endTestMount(t, m, false)
	if err := m.configure(mountOptions{Local: []string{"new-cache"}}); err != nil {
		t.Fatal(err)
	}
	checkRestore(t, m, "")
}

func TestPreviewMountSurvivesRunsAndReportsAgain(t *testing.T) {
	p, f, wt := previewTestRunner(t)
	s, stop := previewTestService(t, p, f, wt)
	m, _ := s.mountSlot(publicID(previewTestSandbox))
	_, live, err := m.acquire(previewTestOptions, true)
	if err != nil {
		t.Fatal(err)
	}
	peer := f.next(t)
	initial := previewReport(t, peer)
	p.reconcile(previewList(previewTestWait))
	p.wg.Wait()
	first := previewReport(t, peer)
	p.reconcile(nil)
	if err := m.configure(mountOptions{}); err != nil {
		t.Fatal("plain wake raced a listed mount", err)
	}
	p.reconcile(previewList(previewTestWait))
	p.wg.Wait()
	repeated := previewReport(t, peer)
	if first.WaitSince != previewTestWait || repeated.WaitSince != previewTestWait ||
		*repeated.FilesForMs < *initial.FilesForMs {
		t.Fatal("did not repeat the wait with the same mount age")
	}
	p.reconcile(previewList(""))
	p.wg.Wait()

	var reads sync.WaitGroup
	reads.Add(1)
	go func() {
		defer reads.Done()
		for id := uint64(2); id <= 101; id++ {
			if reply := peer.reply(t, &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpGetattr, ID: id, Floor: id,
				Body: &mountfs.RequestBody{}}); reply.Errno != 0 {
				t.Errorf("read %d was refused: errno %d", id, reply.Errno)
				return
			}
		}
	}()
	s.endSession()
	stop()
	for i := 0; i < 5; i++ {
		s, stop = previewTestService(t, p, f, wt)
		got, _ := s.mountSlot(previewTestSandbox)
		if got != m || got.serving.Load() != live {
			t.Fatal("a new service did not borrow the mount")
		}
		stop() // retirement, then another service
	}
	reads.Wait()
	if f.count() != 1 {
		t.Fatalf("the five service changes should not talk to the mount endpoint, got %d calls", f.count())
	}
	t.Log("100 requests continued across a failed run, five new services and their retirement, with one mount")

	taken, skip := reclaimWorktreeCandidateOnDemand(p.t, p.pool, worktreesDir(), nil, worktreeReclaimCandidate{
		name: wt.Session, ended: true, removable: true,
	})
	if taken || skip.reason != "active" {
		t.Fatal("reclaim did not protect the kept checkout", skip)
	}
	if free, ok := p.pool.holdCheckoutForSweep(wt.Session); !ok {
		t.Fatal("the mount is holding the checkout lock used by starts and moves")
	} else {
		free()
	}
	p.reconcile([]previewMount{})
	p.wg.Wait()
	if f.call(1).query.Get("id") != live.id || p.pool.checkoutDriven(wt.Session) {
		t.Fatal("an empty list did not drop the mount and its checkout protection")
	}
}

func TestPreviewMountStaysWithLiveServiceAfterWithdrawal(t *testing.T) {
	p, f, wt := previewTestRunner(t)
	s, stop := previewTestService(t, p, f, wt)
	m, _ := s.mountSlot(previewTestSandbox)
	_, live, err := m.acquire(previewTestOptions, true)
	if err != nil {
		t.Fatal(err)
	}
	peer := f.next(t)
	previewReport(t, peer)
	p.reconcile(previewList(""))
	p.wg.Wait()
	p.reconcile([]previewMount{})
	p.wg.Wait()
	if f.count() != 1 || m.serving.Load() != live {
		t.Fatal("withdrawing the preview interrupted the live run's mount")
	}
	if reply := peer.reply(t, &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpGetattr, ID: 2, Floor: 2,
		Body: &mountfs.RequestBody{}}); reply.Errno != 0 {
		t.Fatal("the live run could not read its mount after withdrawal")
	}
	s.endSession()
	stop()
	if q := f.call(1).query; f.count() != 2 || q.Get("op") != "unmount" || q.Get("id") != live.id {
		t.Fatal("the mount did not end with its run")
	}
}

func TestPreviewMountWithdrawalDuringServiceShutdown(t *testing.T) {
	p, f, wt := previewTestRunner(t)
	s, _ := previewTestService(t, p, f, wt)
	m, _ := s.mountSlot(previewTestSandbox)
	_, live, err := m.acquire(previewTestOptions, true)
	if err != nil {
		t.Fatal(err)
	}
	peer := f.next(t)
	previewReport(t, peer)
	p.reconcile(previewList(""))
	p.wg.Wait()

	// Stop's scan has just skipped the kept slot. Before it releases its
	// host, the heartbeat withdraws the preview while it still sees a service.
	if !m.kept() {
		t.Fatal("the service's shutdown scan should leave this mount in the host")
	}
	p.reconcile([]previewMount{})
	p.wg.Wait()
	if f.count() != 1 {
		t.Fatal("withdrawal should defer to the service while it owns the host")
	}
	s.host().releaseService(s)
	p.wg.Wait()
	if q := f.call(1).query; f.count() != 2 || q.Get("op") != "unmount" || q.Get("id") != live.id {
		t.Fatal("releasing the service stranded the withdrawn mount")
	}
	if p.pool.checkoutDriven(wt.Session) {
		t.Fatal("the released preview still protects its checkout")
	}
}

func TestMountDiagnosticsUseSafeErrorDetails(t *testing.T) {
	const detail = "private/worktree/.env"
	for _, tc := range []struct {
		err  error
		want string
	}{
		{&sandboxDialError{status: 409, code: "SANDBOX_MOUNT_DIRECT_OFF", message: detail}, "HTTP 409 SANDBOX_MOUNT_DIRECT_OFF"},
		{&directRefused{code: "SANDBOX_MOUNT_DIRECT_UNSUPPORTED", message: detail}, "SANDBOX_MOUNT_DIRECT_UNSUPPORTED"},
		{websocket.CloseError{Code: websocket.StatusServiceRestart, Reason: detail}, "WebSocket close 1012"},
		{&mountfs.ProtocolError{Code: mountfs.ProtoMalformedPath, Text: detail}, "protocol MALFORMED_PATH"},
		{&mountEnd{reason: detail, message: detail}, "relay ended"},
		{errors.New(detail), "*errors.errorString"},
	} {
		out := captureLogs(t, func() { mountLogf("mount diagnostic: %v", tc.err) })
		if !strings.Contains(out, tc.want) || strings.Contains(out, detail) {
			t.Errorf("the mount diagnostic should contain only the safe detail %q, got %q", tc.want, out)
		}
	}
}

func TestPreviewMountRestoresOnAProcessRestart(t *testing.T) {
	for _, name := range []string{"runner stop", "self-update"} {
		t.Run(name, func(t *testing.T) {
			p, f, wt := previewTestRunner(t)
			s, stop := previewTestService(t, p, f, wt)
			m, _ := s.mountSlot(publicID(previewTestSandbox))
			_, live, err := m.acquire(previewTestOptions, true)
			if err != nil {
				t.Fatal(err)
			}
			first := f.next(t)
			p.reconcile(previewList(""))
			p.wg.Wait()
			// Both stop paths join the same mount manager before exiting.
			stop()
			p.stop()
			<-live.done
			checkRestore(t, m, mountRO)

			writeTestFile(t, filepath.Join(wt.Path, "edited-after-stop.txt"), "new content")
			next := previewTestManager(t, f)
			next.reconcile(previewList(""))
			next.wg.Wait()
			if q := f.call(1).query; q.Get("op") != "unmount" || q.Get("id") != first.id {
				t.Fatal("missing connected mount did not ask for a wait with its exact old id")
			}
			next.reconcile(previewList(previewTestWait))
			again := f.next(t)
			next.wg.Wait()
			if again.id == first.id || again.open.LocalKey != first.open.LocalKey || again.open.Mode != first.open.Mode ||
				!slices.Equal(again.open.Excludes, first.open.Excludes) || len(again.open.Locals) != 1 ||
				!slices.Equal(again.open.Locals[0], first.open.Locals[0]) {
				t.Fatal("restart did not restore the original read-only options on the same checkout")
			}
			if reply := again.reply(t, &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpGetattr, ID: 2, Floor: 2,
				Body: &mountfs.RequestBody{Path: mountfs.Path{"edited-after-stop.txt"}}}); reply.Errno != 0 {
				t.Fatal("restored mount did not read the current checkout")
			}
			if report := previewReport(t, again); report.WaitSince != previewTestWait || report.Standing == nil || !*report.Standing {
				t.Fatal("restored mount did not report the wait")
			}
			for i := 0; i < 9; i++ {
				next.reconcile(nil)
			}
			if f.count() != 3 {
				t.Fatal("the mount ended before the tenth missing list")
			}
			next.reconcile(nil)
			next.wg.Wait()
			if q := f.call(3).query; q.Get("op") != "unmount" || q.Get("id") != again.id {
				t.Fatal("the tenth missing list did not drop the hostless mount by its id")
			}
			t.Log("restored current files from the canonical session directory, with the same mount options and no service")
		})
	}
}

func TestPreviewMountWithNoRecordWaitsForServerToNoticeTheLoss(t *testing.T) {
	p, f, _ := previewTestRunner(t)
	id := strings.Repeat("a", 32)
	f.row(id, "RUNNING")
	for i := 0; i < 2; i++ {
		p.reconcile(previewList(""))
		p.wg.Wait()
		if f.count() != 0 || len(p.refusals()) != 0 {
			t.Fatal("the runner acted on a connected entry without a saved mount id")
		}
	}
	// The server's settle pass found that the supervisor no longer has the
	// mount, and published a wait for the lost preview.
	f.row(id, "LOST")
	p.reconcile(previewList(previewTestWait))
	p.wg.Wait()
	want := []previewMountRefusal{{previewTestSandbox, previewTestWait, previewNoSettings}}
	if f.count() != 0 || !slices.Equal(p.refusals(), want) {
		t.Fatalf("expected NO_SETTINGS for the server's wait without a mount or unmount, got %v", p.refusals())
	}
}

func TestPreviewMountRefusesAndRepeatsTheWait(t *testing.T) {
	for _, tc := range []struct {
		name, raw, reason string
		prepare           func(*testing.T, *previewMountManager, *mountTestRelay, *Worktree)
	}{
		{name: "missing file", reason: previewNoSettings},
		{name: "old record", raw: `{"options":{"mode":"read-only","exclude":[".env"]}}`, reason: previewNoSettings},
		{name: "corrupt record", raw: `{"restore":`, reason: previewNoSettings},
		{name: "missing excludes", raw: `{"restore":{"mode":"read-only","local":[]}}`, reason: previewNoSettings},
		{name: "write mode", raw: `{"restore":{"mode":"read-write","exclude":[],"local":[]}}`, reason: previewNoSettings},
		{name: "invalid local", raw: `{"restore":{"mode":"read-only","exclude":[],"local":["../outside"]}}`, reason: previewNoSettings},
		{name: "checkout gone", reason: previewCheckoutGone, prepare: func(t *testing.T, _ *previewMountManager, _ *mountTestRelay, wt *Worktree) {
			if err := os.Remove(wt.Path); err != nil {
				t.Fatal(err)
			}
		}},
		{name: "another mount", reason: previewOtherMount, prepare: func(_ *testing.T, _ *previewMountManager, f *mountTestRelay, _ *Worktree) {
			f.row("another-mount", "RUNNING")
		}},
		{name: "open refused", reason: previewMountFailed, prepare: func(_ *testing.T, _ *previewMountManager, f *mountTestRelay, _ *Worktree) {
			f.mu.Lock()
			f.setupFailures = 1
			f.mu.Unlock()
		}},
		{name: "three losses", reason: previewLostTooOften, prepare: func(t *testing.T, p *previewMountManager, _ *mountTestRelay, _ *Worktree) {
			m := p.testSlot()
			now := time.Now()
			m.record.Attempts = []time.Time{now, now, now}
			m.lostStanding = true
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, f, wt := previewTestRunner(t)
			raw := tc.raw
			if tc.prepare != nil {
				raw = `{"restore":{"mode":"read-only","exclude":[],"local":[]}}`
			}
			if raw != "" {
				path := filepath.Join(runDir(wt.Session), "sandbox-mounts", publicID(previewTestSandbox)+".json")
				if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
					t.Fatal(err)
				}
				writeTestFile(t, path, raw)
			}
			if tc.prepare != nil {
				tc.prepare(t, p, f, wt)
			}
			p.reconcile(previewList(previewTestWait))
			p.wg.Wait()
			want := []previewMountRefusal{{previewTestSandbox, previewTestWait, tc.reason}}
			calls := f.count()
			for i := 0; i < 2; i++ {
				if got := p.refusals(); !slices.Equal(got, want) {
					t.Fatalf("refusal %v, want %v", got, want)
				}
				p.reconcile(previewList(previewTestWait))
				p.wg.Wait()
			}
			if calls != f.count() || (tc.reason != previewMountFailed && calls != 0) {
				t.Fatal("a refusal attempted a mount again for the same wait")
			}
			p.reconcile([]previewMount{})
			p.wg.Wait()
			if len(p.refusals()) != 0 {
				t.Fatal("refusal outlived its wait")
			}
		})
	}
}

func TestPreviewMountRetriesAndNewWaitResetsLosses(t *testing.T) {
	p, f, _ := previewTestRunner(t)
	m := p.testSlot()
	m.record.Restore = &mountRestore{Mode: mountRO, Exclude: []string{".env"}, Local: []string{}}
	now := time.Now()
	m.record.Attempts = []time.Time{now, now, now}
	m.lastWait = previewTestWait
	m.lostStanding = true
	if err := m.save(); err != nil {
		t.Fatal(err)
	}
	p.reconcile(previewList(previewTestWait))
	p.wg.Wait()
	if got := p.refusals(); len(got) != 1 || got[0].Reason != previewLostTooOften {
		t.Fatal("the loss limit did not refuse the first wait", got)
	}
	f.mu.Lock()
	f.setupFailures = 1
	f.setupFailureMessage = "The sandbox could not be reached: lab rejection"
	f.mu.Unlock()
	newWait := "2026-12-30T01:02:04.456Z"
	p.reconcile(previewList(newWait))
	peer := f.next(t)
	p.wg.Wait()
	if r := previewReport(t, peer); r.WaitSince != newWait {
		t.Fatal("the one retry did not serve the newer wait")
	}
	if f.count() != 3 || len(p.refusals()) != 0 {
		t.Fatal("expected OPEN, exact-id cleanup and one more OPEN")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.record.Attempts) != 0 {
		t.Fatal("the newer wait carried over the count after a refusal")
	}
}

func TestPreviewMountWaitFromPressOrWakeResetsLosses(t *testing.T) {
	p, f, _ := previewTestRunner(t)
	m := p.testSlot()
	m.record.Restore = &mountRestore{Mode: mountRO, Exclude: []string{".env"}, Local: []string{}}
	now := time.Now()
	m.record.Attempts = []time.Time{now.Add(-time.Minute), now}
	m.lastWait = previewTestWait
	if err := m.save(); err != nil {
		t.Fatal(err)
	}
	// A press and a wake both send a fresh wait. This process saw no loss
	// that the new wait could be answering.
	newWait := "2026-12-30T01:02:04.456Z"
	p.reconcile(previewList(newWait))
	peer := f.next(t)
	p.wg.Wait()
	if previewReport(t, peer).WaitSince != newWait || len(p.refusals()) != 0 {
		t.Fatal("the new wait did not get its mount")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.record.Attempts) != 0 {
		t.Fatal("the new wait inherited the earlier loss count")
	}
}

func TestPreviewMountForwardsAnUnmountWhilePending(t *testing.T) {
	p, f, wt := previewTestRunner(t)
	s, _ := previewTestService(t, p, f, wt)
	m, _ := s.mountSlot(previewTestSandbox)
	f.sandbox("WAKING")
	if err := m.configure(previewTestOptions); err != nil {
		t.Fatal(err)
	}
	if _, err := s.mountOperation("sandbox_unmount", map[string]any{"id": previewTestSandbox}); err != nil {
		t.Fatal(err)
	}
	if q := f.call(0).query; q.Get("op") != "unmount" || q.Has("id") {
		t.Fatal("a requested unmount must pass through without a mount id")
	}
	checkRestore(t, m, "")
}

func TestPreviewMountUnmountInterruptsOpen(t *testing.T) {
	p, f, wt := previewTestRunner(t)
	s, _ := previewTestService(t, p, f, wt)
	enter, release := make(chan struct{}), make(chan struct{})
	defer close(release)
	handle := f.fakeRelay.handle
	f.fakeRelay.handle = func(n int, w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("op") != "mount" {
			handle(n, w, r)
			return
		}
		conn := relayAccept(t, w, r)
		if conn == nil {
			return
		}
		defer conn.CloseNow()
		close(enter)
		<-release
	}
	m, _ := s.mountSlot(previewTestSandbox)
	opened := make(chan error, 1)
	go func() {
		_, _, err := m.acquire(previewTestOptions, true)
		opened <- err
	}()
	select {
	case <-enter:
	case <-time.After(5 * time.Second):
		t.Fatal("no pending OPEN to interrupt")
	}
	done := make(chan error, 1)
	go func() {
		_, err := s.mountOperation("sandbox_unmount", map[string]any{"id": previewTestSandbox})
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil || (<-opened) == nil {
			t.Fatalf("unmount did not interrupt the pending OPEN: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the pending OPEN held up the unmount")
	}
	if q := f.call(1).query; q.Get("op") != "unmount" || q.Has("id") {
		t.Fatal("the unmount request was not forwarded")
	}
}

func TestPreviewMountCapabilityOnlyOnCloud(t *testing.T) {
	assert := func(want bool) {
		t.Helper()
		got := slices.Contains(strings.Split(declaredRunnerCapabilities(), ","), previewMountCapability)
		if got != want || slices.Contains(linkHello("probe").GetCapabilities(), "preview-mount/v1") != want {
			t.Fatalf("preview-mount/v1 advertised = %v, want %v on both transports", got, want)
		}
	}
	t.Setenv(envManagedRunnerGeneration, "")
	t.Setenv(envManagedRunnerPodUID, "")
	resetManagedInstanceCache(t)
	assert(false)
	t.Setenv(envManagedRunnerGeneration, "1")
	t.Setenv(envManagedRunnerPodUID, testManagedPodUID)
	resetManagedInstanceCache(t)
	assert(runtime.GOOS == "linux")
}

func TestPreviewMountHeartbeatDistinguishesEmptyAndMissingList(t *testing.T) {
	for _, raw := range []string{`{}`, `{"previewMounts":[]}`, `{"previewMounts":null}`} {
		var response HeartbeatResponse
		if err := json.Unmarshal([]byte(raw), &response); err != nil {
			t.Fatal(err)
		}
		if (response.PreviewMounts != nil) != strings.Contains(raw, "[]") {
			t.Fatal("wrong list presence for", raw)
		}
	}
}

func TestPreviewMountDoesNotFenceAMove(t *testing.T) {
	p, f, wt := previewTestRunner(t)
	s, stop := previewTestService(t, p, f, wt)
	m, _ := s.mountSlot(previewTestSandbox)
	if _, _, err := m.acquire(previewTestOptions, true); err != nil {
		t.Fatal(err)
	}
	f.next(t)
	p.reconcile(previewList(""))
	p.wg.Wait()
	stop()
	// An unknown action still drives the actual move's checkout hold and
	// operation fence, with no Git publication required by this test.
	repo := initRepo(t)
	done := make(chan SessionMoveResult, 1)
	go func() {
		done <- runSessionMove(context.Background(), p.pool, SessionMoveCommand{
			SessionID: wt.Session, WorkDir: repo, Action: "test-fence",
		})
	}()
	select {
	case result := <-done:
		if result.MoveSyncError != "Unknown machine switch action." {
			t.Fatal("the move did not reach its action", result.MoveSyncError)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the preview mount blocked a machine move")
	}
}

func TestPreviewMountLossesWithNoService(t *testing.T) {
	p, f, wt := previewTestRunner(t)
	s, stop := previewTestService(t, p, f, wt)
	m, _ := s.mountSlot(previewTestSandbox)
	if _, _, err := m.acquire(previewTestOptions, true); err != nil {
		t.Fatal(err)
	}
	peer := f.next(t)
	previewReport(t, peer)
	p.reconcile(previewList(""))
	p.wg.Wait()
	stop()

	for i := 1; i <= 3; i++ {
		old := peer.id
		f.row(old, "LOST")
		relayControl(peer.conn, map[string]any{"type": "end", "reason": "lost"})
		linkWaitFor(t, 4*time.Second, "preview loss recorded", func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			return m.live == nil && len(m.record.Attempts) == i
		})
		wait := time.Date(2026, time.December, 30, 1, 2, i, 0, time.UTC).Format(time.RFC3339)
		p.reconcile(previewList(wait))
		p.wg.Wait()
		if i == 3 {
			if got := p.refusals(); len(got) != 1 || got[0].Reason != previewLostTooOften || got[0].WaitSince != wait {
				t.Fatalf("the third loss did not refuse the current wait: %v", got)
			}
			break
		}
		peer = f.next(t)
		if peer.id == old || previewReport(t, peer).WaitSince != wait {
			t.Fatal("the replacement mount did not answer its wait")
		}
		p.reconcile(previewList(""))
		p.wg.Wait()
	}
}

func TestPreviewListDoesNotKeepPerCommandMount(t *testing.T) {
	p, f, wt := previewTestRunner(t)
	s, stop := previewTestService(t, p, f, wt)
	m, _ := s.mountSlot(previewTestSandbox)
	_, live, err := m.acquire(mountOptions{Mode: mountRO}, false)
	if err != nil {
		t.Fatal(err)
	}
	peer := f.next(t)
	previewReport(t, peer)
	p.reconcile(previewList(""))
	p.wg.Wait()
	s.endSession()
	stop()
	if q := f.call(1).query; q.Get("op") != "unmount" || q.Get("id") != live.id {
		t.Fatal("the session left a per-command mount behind")
	}
}

func TestPreviewMountDoesNotReuseAnUnacknowledgedOlderWait(t *testing.T) {
	p, f, _ := previewTestRunner(t)
	m := p.testSlot()
	m.record.Restore = &mountRestore{Mode: mountRO, Local: []string{}, Exclude: []string{".env"}}
	if err := m.save(); err != nil {
		t.Fatal(err)
	}
	p.reconcile(previewList(previewTestWait))
	old := f.next(t)
	p.wg.Wait()
	if previewReport(t, old).WaitSince != previewTestWait {
		t.Fatal("the first mount did not answer its own wait")
	}
	newWait := "2026-12-30T01:02:04.456Z"
	p.reconcile(previewList(newWait))
	next := f.next(t)
	p.wg.Wait()
	if q := f.call(1).query; q.Get("op") != "unmount" || q.Get("id") != old.id {
		t.Fatal("the runner did not end the mount for the superseded wait")
	}
	if old.id == next.id || previewReport(t, next).WaitSince != newWait {
		t.Fatal("the newer wait did not get its own mount")
	}
}
