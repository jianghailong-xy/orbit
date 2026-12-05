//go:build darwin

package mountfs

import (
	"errors"
	"strings"
	"sync"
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
// FSEvents' flags for a path accumulate over the events it coalesces, so a chmod of a file made a
// moment before may still carry "created": the contents mark may then be sent when only the
// attributes changed. That costs the daemon a cached copy, never a stale one.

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
	hold     *watchHold // tests: hold events back, as if FSEvents were slow
}

// A watchHold keeps what the stream delivers from the queue until released (for tests).
type watchHold struct {
	held []rawEvent
}

func newWatcher() (*watcher, error) {
	if err := loadFSEvents(); err != nil {
		return nil, err
	}
	return &watcher{keys: map[string]int32{}, paths: map[int32]string{}, notify: make(chan struct{}, 1)}, nil
}

func (w *watcher) close() {
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		return
	}
	w.closed = true
	stream := w.stream
	w.mu.Unlock()
	w.signal()
	if stream != nil {
		stream.close()
	}
}

func (w *watcher) signal() {
	select {
	case w.notify <- struct{}{}:
	default:
	}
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
		final := d.r.final
		w.prefixes = []string{final + "/"}
		if rest, ok := strings.CutPrefix(final, "/private/"); ok {
			w.prefixes = append(w.prefixes, "/"+rest+"/") // /var and /tmp are links into /private
		}
		w.mu.Unlock()
		stream, err := startFSEvents(final, w.deliver)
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
	ev := rawEvent{flags: flags}
	if flags&fseNeedsRescan != 0 {
		w.overflow = true
	} else {
		rel, ok := "", false
		for _, p := range w.prefixes {
			if path+"/" == p {
				rel, ok = "", true
				break
			}
			if r, found := strings.CutPrefix(path, p); found {
				rel, ok = r, true
				break
			}
		}
		if !ok {
			w.mu.Unlock()
			return // outside the worktree (FSEvents reports the root's parents for WatchRoot)
		}
		ev.path = rel
		if len(w.queue) >= dirtyCap {
			w.overflow, w.queue = true, nil
		} else {
			w.queue = append(w.queue, ev)
		}
	}
	w.mu.Unlock()
	w.signal()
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

// drain takes the events that had happened when it began, and no more (§6.3.8): FSEvents is
// flushed first (FSEventStreamFlushSync), so what its latency was still holding is delivered.
func (w *watcher) drain() []fsEvent {
	w.mu.Lock()
	stream := w.stream
	w.mu.Unlock()
	if stream != nil {
		stream.flush()
	}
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
