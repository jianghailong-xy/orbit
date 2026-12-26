package main

import (
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"
)

// asyncWorktreeDeleteQueueCap bounds the background deletion queue. Large enough for sweeps over
// 1,000+ entries without overflowing; anything beyond it stays on disk under _reclaiming-* for
// the next gcWorktrees sweep to remove.
const asyncWorktreeDeleteQueueCap = 4096

var (
	moveCheckoutAsideFn  = moveCheckoutAside
	removeAllAsideFn     = removeAllForce
	reclaimNonceSeq      atomic.Uint64
	worktreeAsyncDeleter = newWorktreeDeleter(asyncWorktreeDeleteQueueCap)
)

func nextReclaimNonce() string {
	var buf [4]byte
	seq := reclaimNonceSeq.Add(1)
	if _, err := rand.Read(buf[:]); err != nil {
		return fmt.Sprintf("%x-%d", time.Now().UTC().UnixNano(), seq)
	}
	return fmt.Sprintf("%x-%d", buf, seq)
}

// reclaimingAsidePath returns a unique sibling path using reclaimingCheckoutPrefix so os.Rename
// stays on the same filesystem (atomic) and never collides with a prior stubborn _reclaiming-* dir.
func reclaimingAsidePath(wtPath string) (string, error) {
	clean := filepath.Clean(wtPath)
	parent := filepath.Dir(clean)
	if clean == "" || clean == "." || clean == parent {
		return "", fmt.Errorf("invalid worktree path %q", wtPath)
	}
	return filepath.Join(parent, reclaimingCheckoutPrefix+filepath.Base(clean)+"-"+nextReclaimNonce()), nil
}

type asyncDeleteItem struct {
	path     string
	removal  checkoutRemoval
	removeFn func(string) error
}

type worktreeDeleter struct {
	once     sync.Once
	queue    chan asyncDeleteItem
	mu       sync.Mutex
	inFlight map[string]struct{}
	pending  int
	idleCond *sync.Cond
}

func newWorktreeDeleter(capacity int) *worktreeDeleter {
	d := &worktreeDeleter{
		queue:    make(chan asyncDeleteItem, capacity),
		inFlight: map[string]struct{}{},
	}
	d.idleCond = sync.NewCond(&d.mu)
	return d
}

func (d *worktreeDeleter) start() {
	d.once.Do(func() {
		go d.run()
	})
}

func (d *worktreeDeleter) run() {
	for item := range d.queue {
		if err := item.removeFn(item.path); err != nil {
			logln("worktree deleter: removing", item.path, "failed, next sweep will retry:", err)
			item.removal.abort()
		} else {
			item.removal.done()
		}
		d.mu.Lock()
		delete(d.inFlight, item.path)
		d.pending--
		if d.pending == 0 {
			d.idleCond.Broadcast()
		}
		d.mu.Unlock()
	}
}

func (d *worktreeDeleter) enqueue(path string, removal checkoutRemoval) bool {
	d.start()
	clean := filepath.Clean(path)
	fn := removeAllAsideFn
	pendingRemoval := removal.markPending()
	d.mu.Lock()
	if _, exists := d.inFlight[clean]; exists {
		d.mu.Unlock()
		pendingRemoval.abort()
		return true
	}
	select {
	case d.queue <- asyncDeleteItem{path: clean, removal: pendingRemoval, removeFn: fn}:
		d.inFlight[clean] = struct{}{}
		d.pending++
		d.mu.Unlock()
		return true
	default:
		d.mu.Unlock()
		pendingRemoval.abort()
		logln("worktree deleter queue full; leaving", clean, "for next gcWorktrees sweep")
		return false
	}
}

func (d *worktreeDeleter) tracks(path string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	_, ok := d.inFlight[filepath.Clean(path)]
	return ok
}

func (d *worktreeDeleter) waitIdle() {
	d.mu.Lock()
	defer d.mu.Unlock()
	for d.pending > 0 {
		d.idleCond.Wait()
	}
}

func waitForAsyncWorktreeDeletes() {
	worktreeAsyncDeleter.waitIdle()
}

type worktreeDeleteOptions struct {
	repoDir           string
	baseRef           string
	storage           *checkoutStorage
	teardownProcesses bool
}

// vacateWorktreeForDeletion atomically renames wtPath to a unique _reclaiming-<name>-<nonce>
// sibling, prunes git's worktree registration, deletes baseRef only for terminal removals and
// only after wtPath is vacated, and enqueues the renamed directory onto the bounded async deleter.
func vacateWorktreeForDeletion(wtPath string, opts worktreeDeleteOptions) (string, error) {
	aside, err := reclaimingAsidePath(wtPath)
	if err != nil {
		return "", err
	}
	clean := filepath.Clean(wtPath)
	// Terminate leftover processes before checking os.Lstat so a previously deleted checkout
	// whose processes still report "<wtPath> (deleted)" is still torn down.
	if opts.teardownProcesses {
		teardownWorktreeProcesses(clean)
	}
	pruneAndDropRef := func() {
		if opts.repoDir != "" {
			_, _ = git(opts.repoDir, "worktree", "prune")
			if opts.baseRef != "" {
				_, _ = git(opts.repoDir, "update-ref", "-d", opts.baseRef)
			}
		}
	}
	_, statErr := os.Lstat(clean)
	if errors.Is(statErr, os.ErrNotExist) {
		pruneAndDropRef()
		return "", nil
	}
	if statErr != nil {
		return "", statErr
	}
	removal := opts.storage.removing(clean)
	if err := moveCheckoutAsideFn(clean, aside); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			pruneAndDropRef()
			return "", nil
		}
		return "", err
	}
	pruneAndDropRef()
	worktreeAsyncDeleter.enqueue(aside, removal)
	return aside, nil
}
