package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Out-of-band deduplication of a managed runner's own volume. A session checkout already shares its blocks with the
// workspace checkout it was cloned from (clone_checkout.go), but what a session writes itself does not: every
// `npm ci` in a checkout writes its own node_modules, byte for byte the same as the one next to it. duperemove finds
// those duplicates and has the kernel share them (FIDEDUPERANGE, which compares the bytes itself and shares nothing
// that differs), on a filesystem that can clone files: XFS with reflink=1 here.
//
// It runs in the runner's own process, on its own volume, so nothing outside the Pod ever holds the volume open: the
// single-writer rules of docs/managed-runner-design.md stay as they are, and a pass ends with the Pod's drain. Each
// user's volume is a filesystem of its own, so nothing is ever shared between two users.
//
// A pass starts once the runner has been idle for homeDedupeIdleDelay, after work of any kind (the volume may have
// changed) and at start (what an earlier generation wrote). The workload report counts it as maintenance, so the
// manager begins no idle sleep under it; it is stopped within homeDedupeWatchInterval of work coming back, when a sleep
// request is accepted, or when the process stops. Its hashfile lives on the volume and keeps the hash of every file a
// pass finished reading, so the next pass reads only what changed since. Every pass still walks the whole volume and
// opens each file first, and keeps nothing of that walk: a pass stopped during it has made no progress.

const (
	// One heartbeat of idle, and under the manager's shortest idle interval (lifecycle.idleSeconds, 60 at least): the
	// pass starts before the runner is asked to sleep, and holds that off until it ends.
	homeDedupeIdleDelay = 25 * time.Second
	// The longest one pass may hold off sleep. Files it finished hashing stay in the hashfile; the walk is done again.
	homeDedupeBudget = 20 * time.Minute
	// How long a pass that failed waits before the next is tried.
	homeDedupeRetryDelay = 6 * time.Hour
	// How long the next pass waits after one stopped at its budget, or one not started for want of space: long enough
	// that the runner can sleep in between, rather than every idle beat starting a pass that holds sleep off again.
	homeDedupeRecheckDelay = time.Hour
	// Free space a pass needs beyond the data volume's reserve (managed_disk_reserve.go): the hashfile grows on the
	// volume it reads, to hundreds of MB on a volume of millions of files, and sharing blocks needs metadata space.
	homeDedupeFreeHeadroom = 2 << 30
	// How often a running pass checks for work, rather than waiting for the next heartbeat (heartbeatInterval).
	homeDedupeWatchInterval = 2 * time.Second
)

// homeDedupe schedules the passes over one volume.
type homeDedupe struct {
	mu   sync.Mutex
	now  func() time.Time
	root string
	// hashfile is duperemove's record of what it has read; it lives under root and is left out of the scan.
	hashfile string
	// run runs one pass to the end, or until ctx ends, and returns what it shared, as duperemove says it.
	run func(ctx context.Context, root, hashfile string) (shared string, err error)
	// free reads the volume's free and total bytes; ok false when it cannot. nil: no check.
	free func() (free, total uint64, ok bool)
	// budget and watchEvery are homeDedupeBudget and homeDedupeWatchInterval, apart from in tests.
	budget, watchEvery time.Duration
	// busy says whether anything is at work, the same counts as the heartbeat's (managedBeatWorkload). A running pass
	// asks it every watchEvery. nil: only the heartbeat stops a pass.
	busy func() bool

	// dirty: the volume may hold what no pass has looked at yet.
	dirty      bool
	idleSince  time.Time
	retryAfter time.Time
	// lowSpace: the last check found too little free space; said once, until there is enough again.
	lowSpace bool
	cancel   context.CancelFunc
	// pass is the running pass's number; 0 when none runs.
	pass, passes int
}

// newHomeDedupe is the scheduler for the volume at root, or nil when it cannot deduplicate: no duperemove, or a
// filesystem that cannot share blocks, which would only make every pass read the whole volume for nothing.
func newHomeDedupe(root string) *homeDedupe {
	if root == "" {
		return nil
	}
	if _, err := exec.LookPath("duperemove"); err != nil {
		logln("dedupe: off: duperemove is not installed")
		return nil
	}
	if _, err := clonableFilesystem(root); err != nil {
		logln("dedupe: off: the filesystem of", root, "cannot share blocks ("+errnoName(err)+")")
		return nil
	}
	logln("dedupe: on: duplicate files under", root, "are shared once the runner is idle")
	return &homeDedupe{
		now:        time.Now,
		root:       root,
		hashfile:   filepath.Join(root, ".cache", "orbit", "duperemove.hash"),
		run:        runDuperemove,
		free:       func() (uint64, uint64, bool) { return diskUsage(root) },
		budget:     homeDedupeBudget,
		watchEvery: homeDedupeWatchInterval,
		dirty:      true,
	}
}

// inFlight is 1 while a pass runs, for the workload report.
func (d *homeDedupe) inFlight() int {
	if d == nil {
		return 0
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.pass != 0 {
		return 1
	}
	return 0
}

// tick is called on every heartbeat with whether the runner is idle, not counting the pass itself, and free to start
// one: not stopping, and with no sleep request accepted. Work stops a running pass and marks the volume for the next.
func (d *homeDedupe) tick(idle bool) {
	if d == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	now := d.now()
	if !idle {
		d.dirty = true
		d.idleSince = time.Time{}
		if d.cancel != nil {
			d.cancel()
			d.cancel = nil
		}
		return
	}
	if d.idleSince.IsZero() {
		d.idleSince = now
	}
	if d.pass != 0 || !d.dirty || now.Before(d.retryAfter) || now.Sub(d.idleSince) < homeDedupeIdleDelay {
		return
	}
	if d.free != nil {
		if free, total, ok := d.free(); ok && free < dataVolumeReserve(total)+homeDedupeFreeHeadroom {
			d.retryAfter = now.Add(homeDedupeRecheckDelay)
			if !d.lowSpace {
				d.lowSpace = true
				logln(fmt.Sprintf("dedupe: no pass: %s free on the volume, under the %s a pass needs; checked again every %s",
					sizeText(free), sizeText(dataVolumeReserve(total)+homeDedupeFreeHeadroom), homeDedupeRecheckDelay))
			}
			return
		}
		d.lowSpace = false
	}
	d.passes++
	pass := d.passes
	ctx, cancel := context.WithTimeout(context.Background(), d.budget)
	d.pass, d.cancel, d.dirty = pass, cancel, false
	if d.busy != nil && d.watchEvery > 0 {
		go watchForWork(ctx, cancel, d.busy, d.watchEvery)
	}
	go d.finish(ctx, cancel, pass, now)
}

// watchForWork stops the pass of ctx as soon as busy says something is at work, checking every interval until ctx ends.
func watchForWork(ctx context.Context, cancel context.CancelFunc, busy func() bool, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if busy() {
				cancel()
				return
			}
		}
	}
}

// withDedupe is counts as the workload report says them: a dedupe pass is the runner's own upkeep (Maintenance), not
// one of its operations. The control plane begins no idle sleep under it, but a drain to sleep that is already under
// way is not called off for it: the drain can begin between two heartbeats, and the beat that starts a pass may be the
// first one after it. The pass is stopped instead, on the beat that carries the acceptance (managedBeatWorkload).
func withDedupe(counts ManagedWorkload, d *homeDedupe) ManagedWorkload {
	counts.Maintenance = d.inFlight()
	return counts
}

// managedBeatWorkload is a managed instance's workload report for one heartbeat. counts leave the pass out: whether
// anything else is at work, which starts or stops it. One is not started for a stop already under way (draining), nor
// once a sleep request has been accepted. busy reads those counts again, for a running pass to stop on between beats.
func managedBeatWorkload(sleeper *managedSleep, d *homeDedupe, counts ManagedWorkload, draining bool, busy func() bool) ManagedWorkload {
	if d != nil {
		d.mu.Lock()
		d.busy = busy
		d.mu.Unlock()
	}
	d.tick(counts.idle() && !draining && !sleeper.hasAccepted())
	return sleeper.report(withDedupe(counts, d))
}

// stop ends a running pass; the volume is looked at again by the next process.
func (d *homeDedupe) stop() {
	if d == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.cancel != nil {
		d.cancel()
		d.cancel = nil
	}
}

func (d *homeDedupe) finish(ctx context.Context, cancel context.CancelFunc, pass int, started time.Time) {
	defer cancel()
	shared, err := d.run(ctx, d.root, d.hashfile)
	d.mu.Lock()
	defer d.mu.Unlock()
	took := d.now().Sub(started).Round(time.Second)
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		// Not finished: the volume still holds what this pass did not reach. Only the files it finished hashing are
		// kept; the next pass walks the whole volume again.
		d.dirty = true
		d.retryAfter = d.now().Add(homeDedupeRecheckDelay)
		logln(fmt.Sprintf("dedupe: pass %d stopped at its %s budget, unfinished; the files it finished hashing are kept, "+
			"and the next pass, after %s, walks the volume again", pass, d.budget, d.retryAfter.UTC().Format(time.RFC3339)))
	case ctx.Err() != nil:
		d.dirty = true
		logln(fmt.Sprintf("dedupe: pass %d stopped after %s: work came in, or the runner is stopping", pass, took))
	case err != nil:
		d.dirty = true
		d.retryAfter = d.now().Add(homeDedupeRetryDelay)
		// duperemove writes the hashfile without syncing it, so a lost node or volume can leave it broken, and every
		// later pass would fail on it in turn. Removed, the next pass hashes the volume afresh.
		dropped := ""
		if hashfileBroken(err) {
			if rmErr := os.Remove(d.hashfile); rmErr == nil || errors.Is(rmErr, os.ErrNotExist) {
				dropped = "; the hashfile looked broken and was removed"
			}
		}
		logln(fmt.Sprintf("dedupe: pass %d failed after %s: %v%s; next try after %s", pass, took, err, dropped,
			d.retryAfter.UTC().Format(time.RFC3339)))
	default:
		if shared == "" {
			shared = "an amount duperemove did not say"
		}
		logln(fmt.Sprintf("dedupe: pass %d done in %s; shared extents changed by %s", pass, took, shared))
	}
	d.pass, d.cancel = 0, nil
}

// hashfileBroken says whether a failed pass's error points at its hashfile, an SQLite database, rather than the volume.
func hashfileBroken(err error) bool {
	text := strings.ToLower(err.Error())
	for _, sign := range []string{"database", "sqlite", "malformed"} {
		if strings.Contains(text, sign) {
			return true
		}
	}
	return false
}

// duperemoveSharedPrefix starts the line duperemove prints at the end of a pass, -q or not, with what it shared.
const duperemoveSharedPrefix = "Comparison of extent info shows a net change in shared extents of:"

// runDuperemove runs one duperemove pass over root at the lowest CPU and I/O priority, keeping its hashes in
// hashfile, and returns what it shared. Killed with its context; a range the kernel is sharing at that moment is
// shared whole or not at all.
func runDuperemove(ctx context.Context, root, hashfile string) (string, error) {
	if err := os.MkdirAll(filepath.Dir(hashfile), 0o700); err != nil {
		return "", err
	}
	// 4k blocks reach the small files node_modules is mostly made of (the default, 128k, skips every file under it),
	// and partial shares the parts two files have in common, not only whole extents that match. -A opens files
	// read-only to share them: opened for writing, a program being shared could not be started meanwhile (ETXTBSY).
	// The hashfile's directory is excluded whole: a pattern under it (dir/*) leaves one descriptor open per file it
	// matches in duperemove 0.11.
	argv := []string{"duperemove", "-r", "-d", "-A", "-h", "-q", "-b", "4k", "--dedupe-options=partial",
		"--hashfile=" + hashfile, "--exclude=" + filepath.Dir(hashfile), root}
	argv = append([]string{"nice", "-n", "19"}, argv...)
	if _, err := exec.LookPath("ionice"); err == nil {
		argv = append([]string{"ionice", "-c", "3"}, argv...)
	}
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	configureSessionProcessTree(cmd)
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Start(); err != nil {
		return "", err
	}
	// The kernel's first choice when the container runs out of memory, as the watchdog makes every session tool
	// (raiseToolOOMScore): upkeep goes before a session's work. ionice and nice exec in place, so this is duperemove.
	// Its own child, not yet waited for, so the pid cannot have been reused. No /proc (macOS): nothing to do.
	_ = os.WriteFile(fmt.Sprintf("/proc/%d/oom_score_adj", cmd.Process.Pid), []byte("1000"), 0)
	err := cmd.Wait()
	if err != nil && ctx.Err() == nil {
		tail := strings.TrimSpace(out.String())
		if len(tail) > 400 {
			tail = tail[len(tail)-400:]
		}
		return "", fmt.Errorf("%v: %s", err, tail)
	}
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(out.String(), "\n") {
		if rest, ok := strings.CutPrefix(strings.TrimSpace(line), duperemoveSharedPrefix); ok {
			return strings.TrimSpace(rest), nil
		}
	}
	return "", nil
}
