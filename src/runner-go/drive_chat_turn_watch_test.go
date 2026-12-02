//go:build linux

package main

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// S7b, a turn in flight: a Drive chat's running turn is watched (watchDriveUnderTurn), and a drive that goes away, is
// mounted again or answers ENOTCONN under it stops the turn with the S7a sentence; the next message resumes the
// conversation in a fresh engine. Driven through the real supervisor against the fake CLI, on a fake drive.

// watchDriveEvery makes a running turn look at its drive every interval for this test, and counts the looks.
func watchDriveEvery(t *testing.T, interval time.Duration) *atomic.Int64 {
	t.Helper()
	looks := &atomic.Int64{}
	prevInterval, prevLook := driveWatchInterval, driveGoneUnderEngine
	driveWatchInterval = interval
	driveGoneUnderEngine = func(pid int, execDir string) bool {
		looks.Add(1)
		return prevLook(pid, execDir)
	}
	t.Cleanup(func() { driveWatchInterval, driveGoneUnderEngine = prevInterval, prevLook })
	return looks
}

// writeDriveChatTranscript leaves the conversation file the real CLI writes after a turn, which a --resume reads.
func writeDriveChatTranscript(t *testing.T, job *ClaimedSession, d *fakeDrive) {
	t.Helper()
	base, err := claudeSessionAccountDir(job.Agent.Env, d.home)
	if err != nil {
		t.Fatal(err)
	}
	transcript, err := claudeTranscriptPathIn(base, d.home, job.SessionUUID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(transcript), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(transcript, []byte(`{"type":"user","message":{"role":"user","content":"rename the widget"}}`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

// resumeIn runs the session's next claim, as the control plane hands it after the failed turn ended the run: a new
// supervisor on the same stub and fake CLI, the conversation resumed, with turnID queued.
func (r *regionRig) resumeIn(job *ClaimedSession, execDir, turnID, content string) *regionRig {
	r.t.Helper()
	t := r.t
	next := &regionRig{regionStub: r.regionStub, fake: r.fake, clock: r.clock, check: r.check, done: make(chan struct{})}
	claim := *job
	claim.Resume = true
	next.job = &claim
	next.queue(RunInboxResponse{TurnID: turnID, Kind: "message", Content: content})
	next.pool = newSessionPool(2)
	ctx, cancel := context.WithCancel(context.Background())
	live, added := next.pool.register(&claim, cancel, true)
	if !added {
		t.Fatal("the next claim was not registered")
	}
	next.live = live
	go func() {
		defer close(next.done)
		runInteractiveSession(NewTransport(r.server.URL, "runner-token"), &claim, ctx, context.Background(), execDir, nil, next.pool, live)
		next.pool.finish(live)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-next.done:
		case <-time.After(30 * time.Second):
			t.Error("the resumed supervisor did not return after its session was cancelled")
		}
	})
	return next
}

func TestDriveChatTurnFailsWhenTheDriveGoesAwayMidTurnAndTheNextResumes(t *testing.T) {
	cases := []struct {
		name    string
		breakIt func(t *testing.T, d *fakeDrive, enotconn *atomic.Bool)
		mendIt  func(t *testing.T, d *fakeDrive, enotconn *atomic.Bool)
	}{
		{"remounted", func(t *testing.T, d *fakeDrive, _ *atomic.Bool) { d.remount(t) },
			func(t *testing.T, d *fakeDrive, _ *atomic.Bool) {}},
		{"unmounted", func(t *testing.T, d *fakeDrive, _ *atomic.Bool) { d.setMounted(t, false) },
			func(t *testing.T, d *fakeDrive, _ *atomic.Bool) { d.setMounted(t, true) }},
		{"ENOTCONN", func(t *testing.T, d *fakeDrive, enotconn *atomic.Bool) { enotconn.Store(true) },
			func(t *testing.T, d *fakeDrive, enotconn *atomic.Bool) { enotconn.Store(false) }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			isolateClaudeRegionEnv(t)
			engineOutwaitsTheTest(t)
			d := newFakeDrive(t)
			// A dead FUSE connection answers ENOTCONN from the engine's cwd while it is still in mountinfo.
			enotconn := &atomic.Bool{}
			driveMountStat = func(path string) (os.FileInfo, error) {
				if enotconn.Load() && strings.HasSuffix(path, "/cwd") {
					return nil, &fs.PathError{Op: "stat", Path: path, Err: syscall.ENOTCONN}
				}
				return os.Stat(path)
			}
			watchDriveEvery(t, 20*time.Millisecond)
			rig := prepareRegionRig(t, regionAnswerAllowed, nil)
			job := driveChatJob(t, d.home)
			job.Agent.Env = anthropicKey()
			rig.startIn(job, d.home, worksUntilReleased...)
			waitUntil(t, func() bool { return rig.hasEvent(evAssistant, "working on it") }, "turn-1 never started")
			first := rig.fake.Spawns()[0]

			c.breakIt(t, d, enotconn)
			rig.awaitEnd()

			stopped := rig.settledTurn("turn-1")
			if stopped == nil || stopped.Status != stFailed || stopped.Result != driveNotMountedMessage || stopped.Error != driveNotMountedMessage {
				t.Fatalf("turn-1 settled as %+v, want FAILED with %q", stopped, driveNotMountedMessage)
			}
			if n := rig.settlements("turn-1"); n != 1 {
				t.Fatalf("turn-1 was settled %d times, want once", n)
			}
			if errs := rig.errors(); !slices.Equal(errs, []string{driveNotMountedMessage}) {
				t.Fatalf("the transcript's errors are %q, want the S7a sentence once", errs)
			}
			if !processGoneWithin(first.PID, fakeClaudeTimeout) {
				t.Fatalf("the engine (pid %d) is still running after its turn was stopped", first.PID)
			}
			if rig.hasEvent(evAssistant, "renamed it") {
				t.Fatal("the stopped turn went on to answer")
			}

			// The drive is back; the next message resumes the conversation in a fresh engine standing in it.
			c.mendIt(t, d, enotconn)
			writeDriveChatTranscript(t, job, d)
			rig.fake.Release("finish")
			next := rig.resumeIn(job, d.home, "turn-2", secondMessage)
			if done := next.awaitSettled("turn-2"); done.Status != stSucceeded {
				t.Fatalf("turn-2 settled %s / %q / %q, want it run in a fresh engine", done.Status, done.Subtype, done.Error)
			}
			spawns := rig.fake.Spawns()
			if len(spawns) != 2 {
				t.Fatalf("claude was spawned %d times, want twice", len(spawns))
			}
			if !argvHas(spawns[1].Argv, "--resume", job.SessionUUID) {
				t.Fatalf("the fresh engine does not resume the conversation: %q", spawns[1].Argv)
			}
			if !sameDir(t, spawns[1].Cwd, d.mount) {
				t.Fatalf("the fresh engine stands in %q, not the drive mounted now", spawns[1].Cwd)
			}
		})
	}
}

// A turn whose drive stands is looked at while it runs, and runs to its answer untouched.
func TestDriveChatTurnOnAStableDriveIsUntouched(t *testing.T) {
	isolateClaudeRegionEnv(t)
	engineOutwaitsTheTest(t)
	d := newFakeDrive(t)
	looks := watchDriveEvery(t, 20*time.Millisecond)
	rig := prepareRegionRig(t, regionAnswerAllowed, nil)
	job := driveChatJob(t, d.home)
	job.Agent.Env = anthropicKey()
	rig.startIn(job, d.home, worksUntilReleased...)
	waitUntil(t, func() bool { return rig.hasEvent(evAssistant, "working on it") }, "turn-1 never started")
	waitUntil(t, func() bool { return looks.Load() >= 5 }, "the running turn's drive was never looked at")
	rig.fake.Release("finish")
	if done := rig.awaitSettled("turn-1"); done.Status != stSucceeded {
		t.Fatalf("turn-1 settled %s / %q / %q, want it answered", done.Status, done.Subtype, done.Error)
	}
	if errs := rig.errors(); len(errs) != 0 {
		t.Fatalf("errors on a stable drive: %q", errs)
	}
	if n := len(rig.fake.Spawns()); n != 1 {
		t.Fatalf("claude was spawned %d times, want once", n)
	}
	// Parked, the engine is not looked at: the next claim checks it.
	waitUntil(t, func() bool { return !rig.pool.isActive(rig.live) }, "turn-1 never parked")
	time.Sleep(100 * time.Millisecond)
	idle := looks.Load()
	time.Sleep(200 * time.Millisecond)
	if more := looks.Load() - idle; more != 0 {
		t.Fatalf("an idle engine's drive was looked at %d times", more)
	}
}

// A session that is not a Drive chat starts no watcher: its turn runs through a drive going away and answers.
func TestNonDriveChatSessionStartsNoDriveWatcher(t *testing.T) {
	isolateClaudeRegionEnv(t)
	engineOutwaitsTheTest(t)
	d := newFakeDrive(t)
	looks := watchDriveEvery(t, 20*time.Millisecond)
	rig := newRegionRig(t, regionAnswerAllowed, anthropicKey(), nil, worksUntilReleased...)
	if isDriveChat(rig.job) {
		t.Fatal("the plain session reads as a Drive chat")
	}
	waitUntil(t, func() bool { return rig.hasEvent(evAssistant, "working on it") }, "turn-1 never started")
	d.setMounted(t, false)
	time.Sleep(300 * time.Millisecond) // fifteen watch intervals
	rig.fake.Release("finish")
	if done := rig.awaitSettled("turn-1"); done.Status != stSucceeded {
		t.Fatalf("turn-1 settled %s / %q / %q, want it answered", done.Status, done.Subtype, done.Error)
	}
	if n := looks.Load(); n != 0 {
		t.Fatalf("a session that is not a Drive chat looked at the drive %d times", n)
	}
	if errs := rig.errors(); slices.Contains(errs, driveNotMountedMessage) {
		t.Fatalf("errors = %q", errs)
	}
}
