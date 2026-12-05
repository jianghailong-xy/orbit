//go:build darwin

package mountfs

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// The watcher on macOS (plan §6.7.9): one FSEvents stream on the root, with file events, no
// defer and a latency of 50 ms (fsevents_darwin.go). One stream watches the whole tree, so, as on
// Windows, a "watch" of a directory is only the server's name for it: an event's path is matched
// to the directory it happened in, and only a directory the server has given a watch gets its
// events.
//
// MustScanSubDirs, UserDropped and KernelDropped say FSEvents lost events, and RootChanged that
// the worktree's own path changed; each makes the whole tree untrusted, and the server walks it
// again between TRUST {root, off} and TRUST {root, on} (§6.3.8). The watcher opens nothing, so a
// dataless file stays dataless (E24).
//
// FSEvents tells the watcher of a change some time after the call that made it returned (D,
// §6.3.8), where inotify is told before. So a drain that answers a PING or a barrier first sets a
// fence: it makes a file in a directory of its own, outside the worktree, which the same stream
// watches, and waits for that file's event. FSEvents numbers events in the order the system made
// them and delivers them in that order, so once the fence's event is in, so is every change that
// finished in the worktree before the fence was made. A fence that does not come within fenceWait
// makes the tree untrusted, so a slow FSEvents makes answers late, never stale.
//
// FSEvents' flags for a path accumulate over the events it coalesces, so a chmod of a file made a
// moment before may still carry "created": the contents mark may then be sent when only the
// attributes changed. That costs the daemon a cached copy, never a stale one.

const fenceWait = 2 * time.Second

type rawEvent struct {
	path  string // relative to the root, components joined by "/"; "" for the root itself
	flags uint32
}

type watcher struct {
	mu       sync.Mutex
	keys     map[string]int32 // a watched directory's path → its watch
	paths    map[int32]string
	next     int32
	queue    []rawEvent
	overflow bool
	closed   bool
	notify   chan struct{}

	prefixes []string // the root's path as FSEvents may report it, with a trailing "/"
	stream   *fseStream

	fenceDir      string   // the fence's own directory, outside the worktree
	fencePrefixes []string // fenceDir as FSEvents may report it, with a trailing "/"
	fenceSeq      uint64
	fenceWant     string // the name whose event the fence waits for
	fenceHit      bool
	fenced        chan struct{}
}

func newWatcher() (*watcher, error) {
	if err := loadFSEvents(); err != nil {
		return nil, err
	}
	return &watcher{keys: map[string]int32{}, paths: map[int32]string{}, notify: make(chan struct{}, 1),
		fenced: make(chan struct{}, 1)}, nil
}

func (w *watcher) close() {
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		return
	}
	w.closed = true
	stream, fenceDir := w.stream, w.fenceDir
	w.mu.Unlock()
	w.signal()
	if stream != nil {
		stream.close()
	}
	if fenceDir != "" {
		os.RemoveAll(fenceDir)
	}
}

func (w *watcher) signal() {
	select {
	case w.notify <- struct{}{}:
	default:
	}
}

// pathForms is a path with a trailing "/", and also without /private when it is under it: /var and
// /tmp are links into /private, and FSEvents may report either.
func pathForms(final string) []string {
	out := []string{final + "/"}
	if rest, ok := strings.CutPrefix(final, "/private/"); ok {
		out = append(out, "/"+rest+"/")
	}
	return out
}

// add gives a directory the walk reached its watch. The root's starts the stream: once add
// returns, every change is delivered, so none falls between it and the listing that follows.
func (w *watcher) add(d *dir) (int32, error) {
	key := keyOf(d.comps)
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		return -1, errors.New("the watcher is closed")
	}
	if w.stream == nil {
		if len(d.comps) != 0 {
			w.mu.Unlock()
			return -1, errors.New("the worktree's root is not watched")
		}
		w.mu.Unlock()
		fenceDir, err := os.MkdirTemp("", "orbit-mount-fence-")
		if err == nil {
			fenceDir, err = filepath.EvalSymlinks(fenceDir)
		}
		if err != nil {
			return -1, fmt.Errorf("the watcher's fence directory could not be made: %v", err)
		}
		w.mu.Lock()
		w.prefixes = pathForms(d.r.final)
		w.fenceDir, w.fencePrefixes = fenceDir, pathForms(fenceDir)
		w.mu.Unlock()
		stream, err := startFSEvents([]string{d.r.final, fenceDir}, w.deliver)
		w.mu.Lock()
		if err != nil {
			w.mu.Unlock()
			return -1, err
		}
		if w.closed {
			w.mu.Unlock()
			stream.close()
			return -1, errors.New("the watcher is closed")
		}
		w.stream = stream
	}
	defer w.mu.Unlock()
	if old, ok := w.keys[key]; ok {
		delete(w.paths, old)
	}
	w.next++
	w.keys[key] = w.next
	w.paths[w.next] = key
	return w.next, nil
}

func (w *watcher) remove(wd int32) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if key, ok := w.paths[wd]; ok {
		delete(w.paths, wd)
		if w.keys[key] == wd {
			delete(w.keys, key)
		}
	}
}

// relative is path under one of prefixes, "" for the directory itself.
func relative(path string, prefixes []string) (string, bool) {
	for _, p := range prefixes {
		if path+"/" == p {
			return "", true
		}
		if r, found := strings.CutPrefix(path, p); found {
			return r, true
		}
	}
	return "", false
}

// deliver queues one event, on the stream's thread.
func (w *watcher) deliver(path string, flags uint32) {
	if flags&fseHistoryDone != 0 {
		return
	}
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		return
	}
	if name, ok := relative(path, w.fencePrefixes); ok && flags&fseNeedsRescan == 0 {
		if name != "" && name == w.fenceWant {
			w.fenceHit = true
			w.mu.Unlock()
			select {
			case w.fenced <- struct{}{}:
			default:
			}
			return
		}
		w.mu.Unlock()
		return
	}
	if flags&fseNeedsRescan != 0 {
		w.overflow = true
	} else {
		rel, ok := relative(path, w.prefixes)
		if !ok {
			w.mu.Unlock()
			return // outside the worktree (FSEvents reports the root's parents for WatchRoot)
		}
		if len(w.queue) >= dirtyCap {
			w.overflow, w.queue = true, nil
		} else {
			w.queue = append(w.queue, rawEvent{path: rel, flags: flags})
		}
	}
	w.mu.Unlock()
	w.signal()
}

// fence returns once every change that finished in the worktree before it was called has been
// delivered, or makes the tree untrusted after fenceWait.
func (w *watcher) fence() {
	w.mu.Lock()
	if w.stream == nil || w.closed {
		w.mu.Unlock()
		return
	}
	w.fenceSeq++
	prev, name := w.fenceWant, fmt.Sprintf("f%d", w.fenceSeq)
	w.fenceWant, w.fenceHit = name, false
	stream, dir := w.stream, w.fenceDir
	w.mu.Unlock()
	select {
	case <-w.fenced:
	default:
	}
	lost := func() {
		w.mu.Lock()
		w.overflow = true
		w.mu.Unlock()
		w.signal()
	}
	if err := os.WriteFile(filepath.Join(dir, name), nil, 0o600); err != nil {
		lost()
		return
	}
	if prev != "" {
		os.Remove(filepath.Join(dir, prev))
	}
	stream.flush()
	timeout := time.NewTimer(fenceWait)
	defer timeout.Stop()
	for {
		w.mu.Lock()
		hit := w.fenceHit
		w.mu.Unlock()
		if hit {
			return
		}
		select {
		case <-w.fenced:
		case <-timeout.C:
			lost()
			return
		}
	}
}

// wait blocks until the queue holds an event, or the watcher is closed.
func (w *watcher) wait() error {
	for {
		w.mu.Lock()
		ready, closed := len(w.queue) > 0 || w.overflow, w.closed
		w.mu.Unlock()
		if closed {
			return errors.New("the watcher is closed")
		}
		if ready {
			return nil
		}
		<-w.notify
	}
}

// drain takes the events that are queued now, and no more (§6.3.8).
func (w *watcher) drain() []fsEvent {
	w.mu.Lock()
	defer w.mu.Unlock()
	queue, overflow := w.queue, w.overflow
	w.queue, w.overflow = nil, false
	if overflow || len(queue) > dirtyCap {
		return []fsEvent{{flags: evOverflow}}
	}
	out := make([]fsEvent, 0, len(queue))
	for _, ev := range queue {
		comps := splitKey(ev.path)
		if len(comps) == 0 {
			if wd, ok := w.keys[""]; ok {
				out = append(out, fsEvent{wd: wd}) // the root's own attributes
			}
			continue
		}
		wd, ok := w.keys[keyOf(comps[:len(comps)-1])]
		if !ok {
			continue // in a directory the server does not watch: hidden, untrusted, or not yet listed
		}
		e := fsEvent{wd: wd, name: comps[len(comps)-1]}
		if ev.flags&fseContentsMayChange != 0 {
			e.flags |= evContents
		}
		if ev.flags&fseEntriesChanged != 0 {
			e.flags |= evEntries
		}
		out = append(out, e)
	}
	return out
}

// systemWatchLimit: one stream watches the whole tree, so no system limit is shared (§4).
func systemWatchLimit() int { return 1 << 20 }
