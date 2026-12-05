//go:build windows

package mountfs

import (
	"encoding/binary"
	"errors"
	"strings"
	"sync"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

// The watcher on Windows (plan §6.7.9): ReadDirectoryChangesW on the root's handle, with its
// subtree, into a 64 KiB buffer. One stream watches the whole tree, so a "watch" of a directory is
// only the server's name for it here: an event's path is matched to the directory it happened in,
// and only a directory the server has given a watch gets its events, as on Linux.
//
// An overflow (the system's buffer filled between two reads) makes the whole tree untrusted: the
// server rescans it between TRUST {root, off} and TRUST {root, on} (§6.3.8). ReadDirectoryChangesW
// may name a file by its 8.3 alias; an event whose path holds one cannot be matched to what the
// server shows, so it is taken as an overflow too.

const (
	watchBuffer = 64 << 10

	notifyMask = windows.FILE_NOTIFY_CHANGE_FILE_NAME | windows.FILE_NOTIFY_CHANGE_DIR_NAME |
		windows.FILE_NOTIFY_CHANGE_ATTRIBUTES | windows.FILE_NOTIFY_CHANGE_SIZE |
		windows.FILE_NOTIFY_CHANGE_LAST_WRITE | windows.FILE_NOTIFY_CHANGE_CREATION
)

type rawEvent struct {
	path   string // relative to the root, components joined by "/"
	action uint32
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
	closing  chan struct{}

	h, ev windows.Handle
	ov    *windows.Overlapped
	done  chan struct{}
	hold  *watchHold // tests: hold the reader between two reads
}

// A watchHold parks the reader after its next completed read, until released: what happens
// meanwhile can only gather in the system's buffer. For tests of the overflow.
type watchHold struct{ parked, release chan struct{} }

func newWatcher() (*watcher, error) {
	return &watcher{keys: map[string]int32{}, paths: map[int32]string{}, notify: make(chan struct{}, 1), closing: make(chan struct{})}, nil
}

func (w *watcher) close() {
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		return
	}
	w.closed = true
	close(w.closing)
	h, ov, done := w.h, w.ov, w.done
	w.mu.Unlock()
	w.signal()
	if done != nil {
		windows.CancelIoEx(h, ov)
		<-done
		windows.CloseHandle(h)
		windows.CloseHandle(w.ev)
	}
}

func (w *watcher) signal() {
	select {
	case w.notify <- struct{}{}:
	default:
	}
}

// add gives a directory the walk reached its watch. The root's starts the stream: its first read
// is issued before add returns, so no change falls between it and the listing that follows.
func (w *watcher) add(d *dir) (int32, error) {
	key := keyOf(d.comps)
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return -1, errors.New("the watcher is closed")
	}
	if w.done == nil {
		if len(d.comps) != 0 {
			return -1, errors.New("the worktree's root is not watched")
		}
		if err := w.start(d); err != nil {
			return -1, err
		}
	}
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

// start opens an overlapped handle on the root's directory, issues the first read and leaves the
// rest to a reader goroutine. The caller holds w.mu.
func (w *watcher) start(d *dir) error {
	h, err := ntOpen(d.h, "", windows.FILE_LIST_DIRECTORY|windows.SYNCHRONIZE, windows.FILE_OPEN, windows.FILE_DIRECTORY_FILE, 0)
	if err != nil {
		return err
	}
	ev, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		windows.CloseHandle(h)
		return err
	}
	buf := make([]byte, watchBuffer)
	ov := &windows.Overlapped{HEvent: ev}
	if err := windows.ReadDirectoryChanges(h, &buf[0], uint32(len(buf)), true, notifyMask, nil, ov, 0); err != nil {
		windows.CloseHandle(ev)
		windows.CloseHandle(h)
		return err
	}
	w.h, w.ev, w.ov, w.done = h, ev, ov, make(chan struct{})
	go w.read(buf)
	return nil
}

// read waits for each read to complete, queues what it says and issues the next. Between two
// reads the system keeps what happens in a buffer of the first read's size; past it, the next
// read returns nothing, which is the overflow.
func (w *watcher) read(buf []byte) {
	defer close(w.done)
	for {
		var n uint32
		err := windows.GetOverlappedResult(w.h, w.ov, &n, true)
		w.mu.Lock()
		if w.closed {
			w.mu.Unlock()
			return
		}
		switch {
		case err != nil || n == 0:
			w.overflow = true // ERROR_NOTIFY_ENUM_DIR, or a buffer the system could not fill
		default:
			w.queue = parseNotify(w.queue, buf[:n])
		}
		hold := w.hold
		w.hold = nil
		w.mu.Unlock()
		w.signal()
		if err != nil && !errors.Is(err, windows.ERROR_NOTIFY_ENUM_DIR) {
			return // the handle is gone: nothing more can be read, and the tree is untrusted
		}
		if hold != nil {
			close(hold.parked)
			select {
			case <-hold.release:
			case <-w.closing:
				return
			}
		}
		windows.ResetEvent(w.ev)
		if err := windows.ReadDirectoryChanges(w.h, &buf[0], uint32(len(buf)), true, notifyMask, nil, w.ov, 0); err != nil {
			w.mu.Lock()
			w.overflow = true
			w.mu.Unlock()
			w.signal()
			return
		}
	}
}

// parseNotify appends the FILE_NOTIFY_INFORMATION records of one read.
func parseNotify(out []rawEvent, buf []byte) []rawEvent {
	for off := 0; off+12 <= len(buf); {
		next := binary.LittleEndian.Uint32(buf[off:])
		action := binary.LittleEndian.Uint32(buf[off+4:])
		n := int(binary.LittleEndian.Uint32(buf[off+8:])) / 2
		if off+12+2*n > len(buf) {
			break
		}
		units := unsafe.Slice((*uint16)(unsafe.Pointer(&buf[off+12])), n)
		path := strings.ReplaceAll(string(utf16.Decode(units)), `\`, "/")
		out = append(out, rawEvent{path: path, action: action})
		if next == 0 {
			break
		}
		off += int(next)
	}
	return out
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

// drain takes the events that are queued now and no more (§6.3.8).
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
			continue
		}
		for _, c := range comps {
			if shortAlias.MatchString(c) {
				return []fsEvent{{flags: evOverflow}}
			}
		}
		wd, ok := w.keys[keyOf(comps[:len(comps)-1])]
		if !ok {
			continue // in a directory the server does not watch: hidden, untrusted, or not yet listed
		}
		e := fsEvent{wd: wd, name: comps[len(comps)-1]}
		switch ev.action {
		case windows.FILE_ACTION_ADDED, windows.FILE_ACTION_RENAMED_NEW_NAME:
			e.flags = evContents | evEntries
		case windows.FILE_ACTION_REMOVED, windows.FILE_ACTION_RENAMED_OLD_NAME:
			e.flags = evEntries
		default:
			e.flags = evContents // a write, a size, a time or an attribute: Windows does not say which
		}
		out = append(out, e)
	}
	return out
}

// pause parks the reader after its next completed read (for tests).
func (w *watcher) pause() *watchHold {
	h := &watchHold{parked: make(chan struct{}), release: make(chan struct{})}
	w.mu.Lock()
	w.hold = h
	w.mu.Unlock()
	return h
}

// systemWatchLimit: one stream watches the whole tree, so no system limit is shared (§4).
func systemWatchLimit() int { return 1 << 20 }

// fence is a no-op here: a drain takes what the completed reads delivered (pingUntil in the specs).
func (w *watcher) fence() {}
