package main

import (
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// The Update Now of 2026-12-16 on an Orbit Cloud runner: the old runner's stop took 214 s, 39 s past the 175 s a Linux
// stop is held to (THE BUDGETS, shutdown_drain.go), while its data volume (Ceph RBD, xfs) was under heavy I/O
// pressure, several sessions held sandbox mounts and background jobs were running. Here the whole stop runnerStop
// makes runs in a synctest bubble, whose clock moves only when everything in it waits, with every piece as slow as
// that volume makes it. The sessions' own teardown is cut at the envelope, as it always was; what came after it, or
// before the envelope began, was not.

// slowStopSession is one session supervisor tearing down on a slow volume: its turn's drain, a background job that
// ignores its first stop, its sandbox mount's unmount, the volume sync before it reports its end, then the report.
// endReported is set only once all of that is done, so a supervisor the stop leaves behind has reported nothing: its
// turn is still the control plane's to resume on the next process.
type slowStopSession struct {
	mu          sync.Mutex
	endReported bool
}

func (s *slowStopSession) tearDown(phases *stopPhases, detach func()) {
	piece := func(phase string, took time.Duration) {
		end := phases.begin(phase)
		time.Sleep(took)
		end()
	}
	// A job that ignores its first stop, killed at the cap; its drain starts with the stop, beside the turn's.
	go piece("jobs", bgDrainWaitCap+bgKillTeardownGrace)
	time.Sleep(100 * time.Second)                                    // the turn's drain (shutdownDrainTimeout)
	piece("mounts", unmountDrainWait+10*time.Second)                 // the mount's journal drain, then the sandbox's own unmount
	piece("syncs", managedVolumeSyncTimeout)                         // the volume sync before the session's end is reported
	time.Sleep(2*finalLeaseReleaseTimeout + eventFlushShutdownGrace) // the releases and the last flush
	s.mu.Lock()
	s.endReported = true
	s.mu.Unlock()
	detach()
}

func (s *slowStopSession) reported() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.endReported
}

// slowStop is the stop's pieces, each as slow as the volume made it, with what the test reads back.
type slowStop struct {
	mu             sync.Mutex
	sessions       int
	supervisors    []*slowStopSession
	ops            countedOps
	handedOnKilled bool
}

func (f *slowStop) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.sessions
}

func (f *slowStop) stop(phases *stopPhases) runnerStop {
	hbStop, hbDone := make(chan struct{}), make(chan struct{})
	go func() {
		<-hbStop
		time.Sleep(2 * time.Second) // the last beat
		close(hbDone)
	}()
	f.sessions = 2
	for range f.sessions {
		s := &slowStopSession{}
		f.supervisors = append(f.supervisors, s)
		go s.tearDown(phases, func() {
			f.mu.Lock()
			f.sessions--
			f.mu.Unlock()
		})
	}
	// A landing checking when the stop began, stopped at its budget, hands its claim back in 3 s.
	f.ops.Add(1)
	return runnerStop{
		phases: phases,
		// A start still registering its supervisor: its checkout's volume sync (syncManagedVolume) is still running.
		waitStarts:          func() { time.Sleep(20 * time.Second) },
		stopRemoteSubagents: func() {},
		sessions:            f.count,
		operations:          f.ops.inFlight,
		stopResets:          func() {},
		interrupt:           func() { go func() { time.Sleep(3 * time.Second); f.ops.Done() }() },
		stopHeartbeat: func() bool {
			close(hbStop)
			select {
			case <-hbDone:
				return true
			case <-time.After(shutdownLastBeatWait):
				return false
			}
		},
		stopHandBacks: func() {},
		sweep:         func(time.Time) bool { return true },
		// Both scans read the volume, and a read stuck behind its writeback does not see its context end.
		joins: []stopJoin{
			{"session telemetry", func() { time.Sleep(20 * time.Second) }},
			{"agent directories", func() { time.Sleep(15 * time.Second) }},
			{"sign-ins", func() {}},
		},
		stopInstall: func() {},
		stopSignals: func() {},
		// The owner's Update Now: a re-exec, unless the drain ran out of time.
		restart: func(drainTimedOut bool) bool { return restartForUpdate(true, drainTimedOut, nil) },
		// A job the sessions handed on for the re-exec ignores its first stop: its exit waits on the drive's flush of
		// a file it had open, and its end is reported after that.
		endHandedOn: func() {
			f.mu.Lock()
			f.handedOnKilled = true
			f.mu.Unlock()
			time.Sleep(20 * time.Second)
		},
		// The link's close: its connection's end, then each session's unacknowledged events fsynced to the spool on
		// the volume (linkEvents.close).
		closeLink: func() {
			time.Sleep(linkCloseWait)
			time.Sleep(2 * 8 * time.Second)
		},
	}
}

func TestTheRunnerStopEndsWithinItsBudgetHoweverSlowTheVolume(t *testing.T) {
	if hostStopBudget != stopBudgetFor("linux") {
		t.Skip("held to the Linux stop budget, 175 s")
	}
	synctest.Test(t, func(t *testing.T) {
		f := &slowStop{}
		var restart bool
		var took time.Duration
		var reported []bool
		var killed bool
		log := captureRunnerStdout(t, func() {
			began := time.Now() // the stop is asked for
			restart = f.stop(newStopPhases(began)).run()
			took = time.Since(began)
			for _, s := range f.supervisors {
				reported = append(reported, s.reported())
			}
			f.mu.Lock()
			killed = f.handedOnKilled
			f.mu.Unlock()
		})
		if latest := hostStopBudget.envelope + shutdownLastBeatWait; took > latest {
			t.Errorf("the stop took %s, past the %s a Linux stop is held to", took, latest)
		}
		for i, r := range reported {
			if r {
				t.Errorf("session %d had finished its teardown and reported its end before the stop returned: the stop waited past the deadline it left the session at", i)
			}
		}
		if restart {
			t.Error("a stop whose drain ran out of time re-executes")
		}
		if !killed {
			t.Error("the jobs handed on for a re-exec that is not coming were not ended")
		}
		if !strings.Contains(log, "2 session supervisor(s)") {
			t.Errorf("the stop does not say it left the two supervisors behind:\n%s", log)
		}
		// The next slow stop names its own cause: one line per phase, with what it took.
		for _, want := range []string{
			"stop: claim loop took 0s",
			"stop: starts took 20s",
			// The wait for them ended at the envelope's end; the supervisors are still attached as the stop ends.
			"stop: sessions took 2m35s and is still running (1 of 1)",
			"stop: jobs took 35s (the longest of 2)",
			"stop: mounts took 25s (the longest of 2)",
			"stop: syncs took 30s (the longest of 2)",
			"stop: operations took 0s",
			"stop: last beat took 2s",
			"stop: worktree sweep took 0s",
			"stop: session telemetry took ",
			"stop: agent directories took ",
			"stop: sign-ins took ",
			"stop: handed-on jobs took ",
			"stop: link close took ",
		} {
			if !strings.Contains(log, want) {
				t.Errorf("the stop's log has no %q:\n%s", want, log)
			}
		}
		t.Logf("the stop took %s:\n%s", took, log)
		// What the stop left behind runs to its end in the bubble's time, as it would have until the process exited.
		time.Sleep(5 * time.Minute)
	})
}

// A stop with time left waits for each piece as it always did: the bounds cut only what would run past the stop's
// latest moment. Here every piece ends in a few seconds, and each is waited for and said to have ended.
func TestTheRunnerStopStillWaitsForWhatEndsInTime(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var mu sync.Mutex
		var ended []string
		piece := func(name string, took time.Duration) func() {
			return func() {
				time.Sleep(took)
				mu.Lock()
				ended = append(ended, name)
				mu.Unlock()
			}
		}
		var took time.Duration
		log := captureRunnerStdout(t, func() {
			began := time.Now()
			runnerStop{
				phases:              newStopPhases(began),
				waitStarts:          piece("starts", time.Second),
				stopRemoteSubagents: func() {},
				sessions:            func() int { return 0 },
				operations:          func() int { return 0 },
				stopResets:          func() {},
				interrupt:           func() {},
				stopHeartbeat:       func() bool { time.Sleep(time.Second); return true },
				stopHandBacks:       func() {},
				sweep:               func(time.Time) bool { return true },
				joins:               []stopJoin{{"session telemetry", piece("session telemetry", 3*time.Second)}},
				stopInstall:         piece("engine install", time.Second),
				stopSignals:         func() {},
				restart:             func(bool) bool { return false },
				endHandedOn:         piece("handed-on jobs", 4*time.Second),
				closeLink:           piece("link close", linkCloseWait),
			}.run()
			took = time.Since(began)
		})
		mu.Lock()
		defer mu.Unlock()
		if want := []string{"starts", "session telemetry", "engine install", "handed-on jobs", "link close"}; !slices.Equal(ended, want) {
			t.Errorf("the stop saw %v end, want %v", ended, want)
		}
		if want := 15 * time.Second; took != want {
			t.Errorf("the stop took %s, want %s: each piece in turn", took, want)
		}
		if strings.Contains(log, "still running") {
			t.Errorf("a piece that ended in time is said to be still running:\n%s", log)
		}
		for _, want := range []string{"stop: session telemetry took 3s", "stop: handed-on jobs took 4s", "stop: link close took 5s"} {
			if !strings.Contains(log, want) {
				t.Errorf("the stop's log has no %q:\n%s", want, log)
			}
		}
	})
}

// The sessions' own teardown is timed where it runs while the runner stops: here a volume sync before a report, which
// nothing times while the runner is not stopping.
func TestAVolumeSyncDuringTheStopIsTimedAsItsSyncsPhase(t *testing.T) {
	withManagedInstance(t, "4", testManagedPodUID)
	recordVolumeSyncs(t)
	saved := runnerStopPhases.Swap(nil)
	t.Cleanup(func() { runnerStopPhases.Store(saved) })

	syncManagedVolume("a turn", t.TempDir())
	if p := runnerStopPhases.Load(); p != nil {
		t.Fatalf("a sync while the runner runs began a stop: %v", p.lines(time.Now()))
	}
	phases := beginRunnerStop()
	syncManagedVolume("the session's end", t.TempDir())
	syncManagedVolume("the session's end", t.TempDir())
	lines := strings.Join(phases.lines(time.Now()), "\n")
	if !strings.Contains(lines, "stop: syncs took ") || !strings.Contains(lines, "(the longest of 2)") {
		t.Fatalf("the stop's phases do not time its two syncs:\n%s", lines)
	}
}
