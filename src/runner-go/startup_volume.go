package main

import (
	"context"
	"fmt"
	"os"
	"sync"
	"time"
)

// A managed runner's startup volume work: the volume check (managed_repo_recovery.go) and the emptying of its /tmp
// (managed_tmp.go). Both used to run before the runner linked, and on a volume holding 49–61 checkouts in 4–7
// repositories they held a wake's first heartbeat 8–23 s (production, 2026-12-13). They now run beside the link and
// the first heartbeat, and what depends on them waits for them here instead: the heartbeat's operations on a
// checkout, the worktree sweep, the clones and the scans that run Git on the volume. A session's checkout waits only
// for the volume check of its own repository and checkouts (awaitVolumeCheck): on a volume of 95 checkouts every
// reclaimed session waited 25 s for the whole check (production, 2026-12-16). Nothing else waits — not the link, the
// heartbeat, the engine probe or a claim that makes no checkout.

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
	logln(what + " waits for the startup volume work (job adoption, volume check, /tmp emptying)")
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

// managedStartRecord is what a managed runner's container bootstrap (container_bootstrap_linux.go) left its start to write
// on the volume, on a wake: the instance's new credential in the runner's config, and the instance marker that refuses an
// earlier generation this volume afterwards. The bootstrap has checked both may be written; the start runs on the token
// in memory and writes them first among its reads (startStartupReads). Zero for a self-managed runner, and for a managed
// runner's first start, whose bootstrap wrote both itself.
var managedStartRecord struct {
	token string
	write func() error
}

// startStartupReads does what a start reads and writes on the data volume before any session may run: it adopts the
// jobs the image before handed on (adoptRecordedJobs), removes the Antigravity sign-in copies a killed agy left in
// session directories (pruneAntigravityTokenCopies), and removes the owner secrets that expired while the runner was
// stopped (secretStore.startup). The first two walk every run directory, and on a well-used Cloud volume just attached
// those cold reads come before the link: a wake spent 45.6 s of its 60.5 s with nothing in its log there
// (production, 2026-12-14).
//
// A self-managed runner does them here, before the link, as it always has. A managed runner does them on the startup
// volume gate (startupVolume), beside the link and the first heartbeat, and what they protect waits for them: what uses
// a checkout for the gate, as it does for the volume check; and the startup reclaim, with every session start and claim
// after it, and the secret reconciler for the returned channel, which closes once these reads alone have ended. Before
// them a managed runner records its credential and instance on the volume (managedStartRecord), and makes the drive
// link its agents' ~/Drive is (ensureDriveLink): neither is anything the link or a heartbeat needs, and every session
// waits for both.
func startStartupReads(pool *sessionPool, secrets *secretStore) <-chan struct{} {
	done := make(chan struct{})
	type step struct {
		what string
		run  func()
	}
	steps := []step{
		{"adopting the background jobs the image before handed on", pool.adoptRecordedJobs},
		{"removing leftover Antigravity sign-in copies", pruneAntigravityTokenCopies},
		{"removing expired owner secrets", secrets.startup},
	}
	if currentManagedInstance() != nil {
		steps = append([]step{
			{"recording the instance's credential on the volume", recordManagedStart},
			{"making the drive link", ensureDriveLinkLogged},
		}, steps...)
	}
	reads := func() {
		defer close(done)
		for _, step := range steps {
			if startupReadsHook != nil {
				startupReadsHook(step.what)
			}
			began := time.Now()
			step.run()
			logStartupStep(step.what, began)
		}
	}
	if currentManagedInstance() == nil {
		reads()
		return done
	}
	startupVolume.start(reads)
	return done
}

// ensureDriveLinkLogged makes the drive link, saying on stderr what it moved or could not do.
func ensureDriveLinkLogged() {
	ensureDriveLink(func(format string, args ...interface{}) { fmt.Fprintf(os.Stderr, format+"\n", args...) })
}

// startupReadsHook, when set, runs before each of the start's reads (startStartupReads): a test slows them down with it.
var startupReadsHook func(what string)

// recordManagedStart writes what the container bootstrap left this start to write (managedStartRecord). A runner that
// cannot record its instance on its volume does not go on to use the volume, as a bootstrap that could not did not
// start the runner: it exits.
func recordManagedStart() {
	if managedStartRecord.write == nil {
		return
	}
	if err := managedStartRecord.write(); err != nil {
		fmt.Fprintf(os.Stderr, "orbit-container: recording this instance's credential on the volume: %v\n", err)
		os.Exit(1)
	}
}

// awaitStartupReads holds what until the start's reads (startStartupReads) have ended, or ctx has, false, and says so in
// the log when it has to wait.
func awaitStartupReads(ctx context.Context, done <-chan struct{}, what string) bool {
	select {
	case <-done:
		return true
	default:
	}
	began := time.Now()
	logln(what + " waits for the start's reads of the volume (credential record, drive link, job adoption, leftover sign-in copies, expired secrets)")
	select {
	case <-done:
		logln(fmt.Sprintf("%s waited %s for the start's reads of the volume", what, roundedDuration(time.Since(began))))
		return true
	case <-ctx.Done():
		return false
	}
}

// startManagedVolumeWork starts a managed runner's volume check and /tmp emptying, and returns at once: the link and
// the first heartbeat do not wait for them (startupVolume). Called as the daemon starts, before anything here runs Git on
// the volume or writes in /tmp. A managed runner's adoption of handed-on jobs may still be running then: the /tmp
// emptying keeps their files by asking whether this process has a child at all (sweepTmpAtStart).
func startManagedVolumeWork(pool *sessionPool) {
	if managedVolumeDurable() {
		// Begun here, before the scan runs, so that a session's checkout made meanwhile waits for its part.
		startupVolume.start(newVolumeCheck().run)
	}
	sweepManagedTmpAtStart(pool)
}
