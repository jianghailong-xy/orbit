package main

import (
	"context"
	"fmt"
	"sync"
	"time"
)

// A managed runner's startup volume work: the volume check (managed_repo_recovery.go) and the emptying of its /tmp
// (managed_tmp.go). Both used to run before the runner linked, and on a volume holding 49–61 checkouts in 4–7
// repositories they held a wake's first heartbeat 8–23 s (production, 2026-12-13). They now run beside the link and
// the first heartbeat, and what depends on them waits for them here instead: a session's checkout, the heartbeat's
// operations on a checkout, the worktree sweep, the clones and the scans that run Git on the volume. Nothing else
// waits — not the link, the heartbeat, the engine probe or a claim that makes no checkout.

// startupVolumeGate is open while no startup volume work is running.
type startupVolumeGate struct {
	mu      sync.Mutex
	pending int
	done    chan struct{} // closed while pending is 0
	began   time.Time
}

func newStartupVolumeGate() *startupVolumeGate {
	g := &startupVolumeGate{done: make(chan struct{})}
	close(g.done)
	return g
}

// startupVolumeWorkHook, when set, runs before each piece of startup volume work: a test holds the work back with it.
var startupVolumeWorkHook func()

// startupVolume is this process's gate. Open from the start, so a self-managed runner, a CLI command or a test that
// starts no volume work never waits on it.
var startupVolume = newStartupVolumeGate()

// start runs work on a goroutine of its own and keeps the gate shut until it, and any other work started beside it,
// has returned.
func (g *startupVolumeGate) start(work func()) {
	g.mu.Lock()
	if g.pending == 0 {
		g.done = make(chan struct{})
		g.began = time.Now()
	}
	g.pending++
	g.mu.Unlock()
	hook := startupVolumeWorkHook
	go func() {
		defer g.finish()
		if hook != nil {
			hook()
		}
		work()
	}()
}

func (g *startupVolumeGate) finish() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.pending--
	if g.pending == 0 {
		logln(fmt.Sprintf("startup volume work finished %s after it began; checkouts may be used", roundedDuration(time.Since(g.began))))
		close(g.done)
	}
}

func (g *startupVolumeGate) doneChan() <-chan struct{} {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.done
}

// ready says whether no startup volume work is running.
func (g *startupVolumeGate) ready() bool {
	select {
	case <-g.doneChan():
		return true
	default:
		return false
	}
}

// wait returns once no startup volume work is running, true, or once ctx ends first, false.
func (g *startupVolumeGate) wait(ctx context.Context) bool {
	done := g.doneChan()
	select {
	case <-done:
		return true
	default:
	}
	if ctx == nil {
		<-done
		return true
	}
	select {
	case <-done:
		return true
	case <-ctx.Done():
		return false
	}
}

// awaitStartupVolume holds what, a consumer of the volume's checkouts or temporary directory, until the startup volume
// work has finished (or ctx ends), and says so in the log when it has to wait.
func awaitStartupVolume(ctx context.Context, what string) bool {
	if startupVolume.ready() {
		return true
	}
	began := time.Now()
	logln(what + " waits for the startup volume check and /tmp emptying")
	ok := startupVolume.wait(ctx)
	if ok {
		logln(fmt.Sprintf("%s waited %s for the startup volume work", what, roundedDuration(time.Since(began))))
	}
	return ok
}

// logStartupStep says how long one of the start's steps on the data volume took since began, so that a wake's log shows
// where its time went before the link and the first heartbeat.
func logStartupStep(what string, began time.Time) {
	logln(fmt.Sprintf("startup: %s took %s", what, roundedDuration(time.Since(began))))
}

// startManagedVolumeWork starts a managed runner's volume check and /tmp emptying, and returns at once: the link and
// the first heartbeat do not wait for them (startupVolume). Called as the daemon starts, once the jobs the image before
// handed on are adopted (the /tmp emptying keeps their files) and before anything here runs Git on the volume.
func startManagedVolumeWork(pool *sessionPool) {
	if managedVolumeDurable() {
		startupVolume.start(recoverManagedRepositories)
	}
	sweepManagedTmpAtStart(pool)
}
