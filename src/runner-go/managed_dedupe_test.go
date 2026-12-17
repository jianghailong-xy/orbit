package main

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

// fakeDedupe is a homeDedupe on a hand-moved clock whose passes run until the test ends them.
type fakeDedupe struct {
	*homeDedupe
	clockMu sync.Mutex
	at      time.Time
	started chan struct{}
	ended   chan error // what the running pass returns; a pass whose context ends returns ctx.Err()
	done    chan struct{}
}

func newFakeDedupe() *fakeDedupe {
	f := &fakeDedupe{at: time.Unix(1_800_000_000, 0), started: make(chan struct{}, 8),
		ended: make(chan error, 8), done: make(chan struct{}, 8)}
	f.homeDedupe = &homeDedupe{root: "/volume", hashfile: "/volume/.cache/orbit/duperemove.hash", dirty: true,
		now: func() time.Time { f.clockMu.Lock(); defer f.clockMu.Unlock(); return f.at }}
	f.run = func(ctx context.Context, _, _ string) error {
		f.started <- struct{}{}
		defer func() { f.done <- struct{}{} }()
		select {
		case err := <-f.ended:
			return err
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return f
}

func (f *fakeDedupe) advance(d time.Duration) {
	f.clockMu.Lock()
	f.at = f.at.Add(d)
	f.clockMu.Unlock()
}

func (f *fakeDedupe) wait(t *testing.T, ch chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatalf("no pass %s", what)
	}
}

// waitIdle waits for the pass that just returned to be recorded as over.
func (f *fakeDedupe) waitIdle(t *testing.T) {
	t.Helper()
	f.wait(t, f.done, "ended")
	for deadline := time.Now().Add(5 * time.Second); f.inFlight() != 0; {
		if time.Now().After(deadline) {
			t.Fatal("the pass is still counted after it ended")
		}
		time.Sleep(time.Millisecond)
	}
}

func (f *fakeDedupe) noPass(t *testing.T) {
	t.Helper()
	select {
	case <-f.started:
		t.Fatal("a pass started")
	case <-time.After(20 * time.Millisecond):
	}
}

func TestHomeDedupeStartsOnlyAfterIdleDelayAndOncePerChange(t *testing.T) {
	f := newFakeDedupe()
	f.tick(true)
	f.advance(homeDedupeIdleDelay - time.Second)
	f.tick(true)
	f.noPass(t)
	if f.inFlight() != 0 {
		t.Fatal("counted before any pass")
	}

	f.advance(time.Second)
	f.tick(true)
	f.wait(t, f.started, "started")
	if f.inFlight() != 1 {
		t.Fatal("a running pass must be counted, for the workload report")
	}
	f.tick(true) // a second beat while it runs starts nothing more
	f.ended <- nil
	f.waitIdle(t)

	// Nothing written since: idle beats start no other pass.
	f.advance(time.Hour)
	f.tick(true)
	f.noPass(t)

	// Work, then idle again: the next pass, once the delay has passed.
	f.tick(false)
	f.tick(true)
	f.noPass(t)
	f.advance(homeDedupeIdleDelay)
	f.tick(true)
	f.wait(t, f.started, "started after work")
	f.ended <- nil
	f.waitIdle(t)
}

func TestHomeDedupeWorkStopsARunningPass(t *testing.T) {
	f := newFakeDedupe()
	f.tick(true)
	f.advance(homeDedupeIdleDelay)
	f.tick(true)
	f.wait(t, f.started, "started")

	f.tick(false) // a turn starts
	f.waitIdle(t)

	// The volume is looked at again once idle comes back.
	f.tick(true)
	f.advance(homeDedupeIdleDelay)
	f.tick(true)
	f.wait(t, f.started, "restarted")
	f.stop()
	f.waitIdle(t)
}

func TestHomeDedupeFailedPassWaitsBeforeRetrying(t *testing.T) {
	f := newFakeDedupe()
	f.tick(true)
	f.advance(homeDedupeIdleDelay)
	f.tick(true)
	f.wait(t, f.started, "started")
	f.ended <- errors.New("exit status 1")
	f.waitIdle(t)

	f.advance(homeDedupeRetryDelay - time.Minute)
	f.tick(true)
	f.noPass(t)
	f.advance(time.Minute)
	f.tick(true)
	f.wait(t, f.started, "retried")
	f.ended <- nil
	f.waitIdle(t)
}

func TestHomeDedupeNilIsOff(t *testing.T) {
	var d *homeDedupe
	d.tick(true)
	d.stop()
	if d.inFlight() != 0 {
		t.Fatal("a nil scheduler counts nothing")
	}
}

// Production, 2026-12-17: an owner asked a runner that had just woken to sleep. The drain began on the control plane
// between two heartbeats; the next beat, idle past homeDedupeIdleDelay and with no request seen yet, started a dedupe
// pass and reported it, and the control plane called the drain off as busy (RUNNER_BUSY) before the runner ever saw
// the request. A pass is the runner's own upkeep: the beat that starts one inside the drain window still reports the
// runner idle, the request is accepted, and the beat that carries the acceptance stops the pass.
func TestDedupePassStartedInTheDrainWindowLeavesTheSleepToBeAccepted(t *testing.T) {
	f := newFakeDedupe()
	sleeper := &managedSleep{now: f.now}
	request := &ManagedSleepRequest{RequestedAt: "2026-12-17T01:54:15.283Z"}

	// Idle after the startup work: the report the drain begins on. No pass yet.
	if got := managedBeatWorkload(sleeper, f.homeDedupe, ManagedWorkload{}, false); !got.idle() {
		t.Fatalf("idle beat reported %+v", got)
	}
	f.noPass(t)

	// The drain begins; the runner's next beat, past the idle delay, starts a pass and reports.
	f.advance(homeDedupeIdleDelay + 5*time.Second)
	sent := managedBeatWorkload(sleeper, f.homeDedupe, ManagedWorkload{}, false)
	f.wait(t, f.started, "started")
	if !sent.idle() {
		t.Fatalf("the beat that started a pass inside the drain window reports %+v: the control plane calls the drain off as busy", sent)
	}
	if sent.Maintenance != 1 || sent.Operations != 0 {
		t.Fatalf("the pass is reported as %+v, want it as maintenance alone", sent)
	}

	// Its answer carries the request: accepted while idle, and sent back at once.
	if stop, beat := sleeper.answer(request, withDedupe(ManagedWorkload{}, f.homeDedupe).idle()); stop || !beat {
		t.Fatalf("the request met during a pass: stop %v beat %v, want it accepted and beaten back at once", stop, beat)
	}
	// That beat stops the pass, and carries the acceptance.
	if got := managedBeatWorkload(sleeper, f.homeDedupe, ManagedWorkload{}, false); got.SleepReady != request.RequestedAt {
		t.Fatalf("the accepting beat reported %+v", got)
	}
	f.waitIdle(t)
	if stop, _ := sleeper.answer(&ManagedSleepRequest{RequestedAt: request.RequestedAt, Confirmed: true}, true); !stop {
		t.Fatal("the confirmed acceptance does not stop the runner")
	}
}

// Work of the runner's users during a pass is still work: reported busy, and the pass stopped for it.
func TestDedupePassDoesNotHideUserWorkFromTheSleep(t *testing.T) {
	for _, work := range []ManagedWorkload{{ActiveTurns: 1}, {BackgroundJobs: 1}, {Operations: 1}, {UnflushedEvents: 2}, {DriveWrites: 1}} {
		f := newFakeDedupe()
		sleeper := &managedSleep{now: f.now}
		managedBeatWorkload(sleeper, f.homeDedupe, ManagedWorkload{}, false)
		f.advance(homeDedupeIdleDelay)
		managedBeatWorkload(sleeper, f.homeDedupe, ManagedWorkload{}, false)
		f.wait(t, f.started, "started")

		if got := managedBeatWorkload(sleeper, f.homeDedupe, work, false); got.idle() || got.IdleSeconds != 0 {
			t.Fatalf("%+v during a pass reported %+v, want busy", work, got)
		}
		f.waitIdle(t)
		if stop, beat := sleeper.answer(&ManagedSleepRequest{RequestedAt: "2026-12-17T01:54:15.283Z"}, withDedupe(work, f.homeDedupe).idle()); stop || beat {
			t.Fatalf("%+v: the request is accepted while busy (stop %v beat %v)", work, stop, beat)
		}
	}
}
