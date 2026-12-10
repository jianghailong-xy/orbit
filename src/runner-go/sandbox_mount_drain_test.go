package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"orbit/mountfs"
)

func TestMountW3CommandDrainRefusalsAndLoss(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	f := newMountTestRelay(t)
	f.writeBehind = true
	var drainCount atomic.Int32
	f.onDrain = func(p *mountTestPeer, id uint64) {
		drainCount.Add(1)
		_ = p.send(&mountfs.Message{Type: mountfs.MsgTypeDrain, ID: id, Body: &struct{}{}})
	}
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sW3Cmd")
	s, stop := f.service(t, wt, t.TempDir())
	defer stop()
	socketDir := shortSocketDir(t)
	sock := filepath.Join(socketDir, "jobs.sock")
	stopSock, err := startBgJobService(t.Context(), s, sock, filepath.Join(socketDir, "token"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(stopSock)
	t.Setenv(envBgSocket, sock)
	t.Setenv(envBgToken, s.token)

	// Start a standing read-write mount.
	m, err := s.mountSlot(testSandbox)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.acquire(mountOptions{Mode: mountRW}, true); err != nil {
		t.Fatal(err)
	}
	p := f.next(t)

	// Run a command on the standing mount via holdCommandMount -> Drain.
	var notes bytes.Buffer
	hold, err := holdCommandMount(sandboxExecOptions{id: testSandbox}, &notes)
	if err != nil {
		t.Fatal(err)
	}

	// Simulate an allowed write + two runner-refused writes during the command.
	if r := p.reply(t, &mountfs.Message{
		Type: mountfs.MsgTypeRequest, Op: mountfs.OpCreate, ID: 2, Floor: 2,
		Body: &mountfs.RequestBody{Name: "ok.txt", Mode: 0o644},
	}); r.Errno != 0 {
		t.Fatalf("allowed create failed: %d", r.Errno)
	}
	if r := p.reply(t, &mountfs.Message{
		Type: mountfs.MsgTypeRequest, Op: mountfs.OpCreate, ID: 3, Floor: 2,
		Body: &mountfs.RequestBody{Name: ".claude", Mode: 0o644},
	}); r.Errno != uint32(mountfs.EACCES) {
		t.Fatalf("denied create got errno %d", r.Errno)
	}
	if r := p.reply(t, &mountfs.Message{
		Type: mountfs.MsgTypeRequest, Op: mountfs.OpCreate, ID: 4, Floor: 2,
		Body: &mountfs.RequestBody{Name: ".husky", Mode: 0o644},
	}); r.Errno != uint32(mountfs.EACCES) {
		t.Fatalf("denied create 2 got errno %d", r.Errno)
	}

	lost, err := hold.Drain(&notes)
	if err != nil {
		t.Fatal(err)
	}
	if lost {
		t.Fatalf("expected lost=false on drained mount, notes=%q", notes.String())
	}
	if drainCount.Load() != 1 {
		t.Fatalf("expected 1 DRAIN message, got %d", drainCount.Load())
	}
	if !strings.Contains(notes.String(), "2 changes to the worktree were refused: .claude (permission denied), .husky (permission denied)") {
		t.Fatalf("unexpected refusal note: %q", notes.String())
	}

	// Second command: mount dies mid-command with unapplied entries reported on unmount/end.
	// Entry ID=5 was applied on runner, ID=6 never reached runner, ID=0 was never sent.
	notes.Reset()
	hold2, err := holdCommandMount(sandboxExecOptions{id: testSandbox}, &notes)
	if err != nil {
		t.Fatal(err)
	}
	if r := p.reply(t, &mountfs.Message{
		Type: mountfs.MsgTypeRequest, Op: mountfs.OpCreate, ID: 5, Floor: 5,
		Body: &mountfs.RequestBody{Name: "applied-before-cut.txt", Mode: 0o644},
	}); r.Errno != 0 {
		t.Fatalf("create 5 failed: %d", r.Errno)
	}
	unapplied := []mountfs.UnappliedEntry{
		{ID: 5, Path: "applied-before-cut.txt"},
		{ID: 6, Path: "lost-in-flight.txt"},
		{ID: 0, Path: "lost-in-journal.txt"},
	}
	f.mu.Lock()
	f.unappliedOnEnd = unapplied
	f.mu.Unlock()
	relayControl(p.conn, map[string]any{"type": "end", "reason": "lost", "message": "mount lost", "unapplied": unapplied})
	_ = p.conn.Close(websocket.StatusNormalClosure, "lost")

	lost, err = hold2.Drain(&notes)
	if err != nil {
		t.Fatal(err)
	}
	if !lost {
		t.Fatalf("expected lost=true when mount died with unapplied journal, notes=%q", notes.String())
	}
	got := notes.String()
	if strings.Contains(got, "applied-before-cut.txt") {
		t.Fatalf("already-applied file should not be reported lost: %q", got)
	}
	if !strings.Contains(got, "lost-in-flight.txt") || !strings.Contains(got, "lost-in-journal.txt") {
		t.Fatalf("missing lost paths in command result: %q", got)
	}
}

func TestMountW3UnmountAndTurnEndCommitDrain(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	f := newMountTestRelay(t)
	f.writeBehind = true
	var drainedForCommit atomic.Bool
	f.onDrain = func(p *mountTestPeer, id uint64) {
		go func() {
			if !drainedForCommit.Swap(true) {
				// Flush a journalled file right when the turn-end commit triggers DRAIN.
				r := p.reply(t, &mountfs.Message{
					Type: mountfs.MsgTypeRequest, Op: mountfs.OpCreate, ID: 2, Floor: 2,
					Body: &mountfs.RequestBody{Name: "from-journal.txt", Mode: 0o644},
				})
				if r.Errno != 0 {
					t.Errorf("create during drain failed: %d", r.Errno)
				}
				r2 := p.reply(t, &mountfs.Message{
					Type: mountfs.MsgTypeRequest, Op: mountfs.OpWrite, ID: 3, Floor: 2,
					Body: &mountfs.RequestBody{Path: mountfs.Path{"from-journal.txt"}, Offset: 0, Data: []byte("flushed before commit\n")},
				})
				if r2.Errno != 0 {
					t.Errorf("write during drain failed: %d", r2.Errno)
				}
			}
			_ = p.send(&mountfs.Message{Type: mountfs.MsgTypeDrain, ID: id, Body: &struct{}{}})
		}()
	}
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sW3Commit")
	s, stop := f.service(t, wt, t.TempDir())
	defer stop()

	m, err := s.mountSlot(testSandbox)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.acquire(mountOptions{Mode: mountRW}, true); err != nil {
		t.Fatal(err)
	}
	_ = f.next(t)

	// Wait for PeerFeatures(write-behind) to be processed.
	linkWaitFor(t, 3*time.Second, "write-behind active", func() bool {
		live := m.serving.Load()
		return live != nil && live.server.WriteBehind()
	})

	// commitForFinalize must drain the active write-behind mount before staging and committing!
	if err := commitForFinalize(wt, true); err != nil {
		t.Fatal(err)
	}
	if !drainedForCommit.Load() {
		t.Fatal("commitForFinalize did not drain active write-behind mount")
	}
	committed, err := git(wt.Path, "show", "HEAD:from-journal.txt")
	if err != nil || committed != "flushed before commit" {
		t.Fatalf("committed file = %q, err = %v", committed, err)
	}

	// Unmount also drains before closing the mount.
	var unmountDrained atomic.Bool
	f.mu.Lock()
	last := f.last
	f.mu.Unlock()
	last.mu.Lock()
	last.onDrain = func(p *mountTestPeer, id uint64) {
		unmountDrained.Store(true)
		_ = p.send(&mountfs.Message{Type: mountfs.MsgTypeDrain, ID: id, Body: &struct{}{}})
	}
	last.mu.Unlock()
	m.mu.Lock()
	_, _, err = m.unmountLocked(false)
	m.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if !unmountDrained.Load() {
		t.Fatal("unmount did not drain write-behind mount")
	}
	_ = os.RemoveAll(filepath.Join(wt.Path, "from-journal.txt"))
}

// An unmount whose drain cannot finish names, in its result, the changes the daemon had not applied:
// its list, less what the runner did apply.
func TestMountW3UnmountNamesUnappliedChanges(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	wait := unmountDrainWait
	unmountDrainWait = 300 * time.Millisecond
	t.Cleanup(func() { unmountDrainWait = wait })
	f := newMountTestRelay(t)
	f.writeBehind = true
	f.onDrain = func(*mountTestPeer, uint64) {} // the daemon's journal does not reach the runner
	f.unappliedOnEnd = []mountfs.UnappliedEntry{{ID: 2, Path: "applied.txt"}, {ID: 3, Path: "in-flight.txt"}, {Path: "journal-only.txt"}}
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sW3Unmount")
	s, stop := f.service(t, wt, t.TempDir())
	defer stop()
	m, err := s.mountSlot(testSandbox)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.acquire(mountOptions{Mode: mountRW}, true); err != nil {
		t.Fatal(err)
	}
	p := f.next(t)
	linkWaitFor(t, 3*time.Second, "write-behind active", func() bool {
		live := m.serving.Load()
		return live != nil && live.server.WriteBehind()
	})
	if r := p.reply(t, &mountfs.Message{
		Type: mountfs.MsgTypeRequest, Op: mountfs.OpCreate, ID: 2, Floor: 2,
		Body: &mountfs.RequestBody{Name: "applied.txt", Mode: 0o644},
	}); r.Errno != 0 {
		t.Fatalf("create failed: %d", r.Errno)
	}
	res, err := s.mountOperation("sandbox_unmount", map[string]any{"id": testSandbox})
	if err != nil {
		t.Fatal(err)
	}
	notes, _ := res.(map[string]any)["notes"].([]string)
	want := "2 changes to the worktree were not applied: in-flight.txt, journal-only.txt"
	if len(notes) != 1 || notes[0] != want {
		t.Fatalf("unmount notes = %q, want %q", notes, want)
	}
}
