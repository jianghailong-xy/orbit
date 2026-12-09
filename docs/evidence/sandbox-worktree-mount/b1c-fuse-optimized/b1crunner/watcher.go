package main

import (
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unsafe"

	"b1cspike/wire"

	"golang.org/x/sys/unix"
)

// watcher is the runner's change stream on Linux (plan sections 6.3.8 and 6.7.9): inotify on every directory, events
// coalesced per path, each changed path read again and sent as CHANGE at most 10 ms after its event, and a drain on
// demand (before each PONG and each BARRIER). A queue overflow sends TRUST off, walks the tree again and sends the
// differences, then TRUST on.
type watcher struct {
	s  *server
	fd int

	mu      sync.Mutex // serializes reading the queue, the dirty set and flushing it
	wdPath  map[int32]string
	pathWd  map[string]int32
	dirty   []string
	isDirty map[string]bool
	timer   bool
	paused  time.Time
	buf     []byte
}

const watchMask = unix.IN_CREATE | unix.IN_DELETE | unix.IN_MODIFY | unix.IN_ATTRIB | unix.IN_MOVED_FROM |
	unix.IN_MOVED_TO | unix.IN_ONLYDIR | unix.IN_DONT_FOLLOW

func newWatcher(s *server) (*watcher, error) {
	fd, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
	if err != nil {
		return nil, err
	}
	return &watcher{s: s, fd: fd, wdPath: map[int32]string{}, pathWd: map[string]int32{}, isDirty: map[string]bool{},
		buf: make([]byte, 1<<20)}, nil
}

func (w *watcher) count() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.wdPath)
}

func (w *watcher) add1(rel string) {
	abs := w.s.root
	if rel != "" {
		abs = w.s.root + "/" + rel
	}
	wd, err := unix.InotifyAddWatch(w.fd, abs, watchMask)
	if err != nil {
		if err != unix.ENOENT && err != unix.ENOTDIR {
			log.Printf("watch %s: %v", rel, err)
		}
		return
	}
	w.wdPath[int32(wd)] = rel
	w.pathWd[rel] = int32(wd)
}

// addTree watches rel and every directory under it; with mark, everything under it is also marked changed.
// The caller holds w.mu.
func (w *watcher) addTree(rel string, mark bool) {
	w.add1(rel)
	abs := w.s.root
	if rel != "" {
		abs = w.s.root + "/" + rel
	}
	ents, err := os.ReadDir(abs)
	if err != nil {
		return
	}
	for _, en := range ents {
		if en.Name() == ".git" {
			continue
		}
		child := en.Name()
		if rel != "" {
			child = rel + "/" + en.Name()
		}
		if mark {
			w.mark(child)
		}
		if en.IsDir() {
			w.addTree(child, mark)
		}
	}
}

// addDir watches a directory the file server itself just made.
func (w *watcher) addDir(rel string) {
	w.mu.Lock()
	w.add1(rel)
	w.mu.Unlock()
}

func (w *watcher) mark(p string) {
	if w.isDirty[p] {
		return
	}
	w.isDirty[p] = true
	w.dirty = append(w.dirty, p)
	if !w.timer {
		w.timer = true
		time.AfterFunc(10*time.Millisecond, func() {
			w.mu.Lock()
			w.timer = false
			w.flush()
			w.mu.Unlock()
		})
	}
}

// read takes every event waiting in the queue. The caller holds w.mu.
func (w *watcher) read() {
	if time.Now().Before(w.paused) {
		return
	}
	for {
		n, err := unix.Read(w.fd, w.buf)
		if err == unix.EINTR {
			continue
		}
		if err != nil || n <= 0 {
			return
		}
		events := int64(0)
		for off := 0; off+unix.SizeofInotifyEvent <= n; {
			ev := (*unix.InotifyEvent)(unsafe.Pointer(&w.buf[off]))
			name := ""
			if ev.Len > 0 {
				nb := w.buf[off+unix.SizeofInotifyEvent : off+unix.SizeofInotifyEvent+int(ev.Len)]
				name = strings.TrimRight(string(nb), "\x00")
			}
			off += unix.SizeofInotifyEvent + int(ev.Len)
			events++
			if ev.Mask&unix.IN_Q_OVERFLOW != 0 {
				w.overflow()
				continue
			}
			dir, ok := w.wdPath[ev.Wd]
			if ev.Mask&unix.IN_IGNORED != 0 {
				if ok {
					delete(w.wdPath, ev.Wd)
					if w.pathWd[dir] == ev.Wd {
						delete(w.pathWd, dir)
					}
				}
				continue
			}
			if !ok || name == "" || name == ".git" {
				continue
			}
			p := name
			if dir != "" {
				p = dir + "/" + name
			}
			if ev.Mask&unix.IN_ISDIR != 0 {
				if ev.Mask&(unix.IN_CREATE|unix.IN_MOVED_TO) != 0 {
					w.addTree(p, true)
				}
				if ev.Mask&unix.IN_MOVED_FROM != 0 {
					// The moved directory's watches follow its inode; drop them, the new name is watched afresh.
					pre := p + "/"
					for path, wd := range w.pathWd {
						if path == p || strings.HasPrefix(path, pre) {
							_, _ = unix.InotifyRmWatch(w.fd, uint32(wd))
							delete(w.pathWd, path)
							delete(w.wdPath, wd)
						}
					}
				}
			}
			w.mark(p)
		}
		w.s.st.mu.Lock()
		w.s.st.Events += events
		w.s.st.mu.Unlock()
	}
}

// flush reads every changed path again and sends CHANGE, under the apply lock so that a batch describes one point in
// the order of the replies. The caller holds w.mu.
func (w *watcher) flush() {
	if len(w.dirty) == 0 {
		return
	}
	s := w.s
	s.applyMu.Lock()
	e := wire.Enc{B: make([]byte, 0, 64<<10)}
	recs := int64(0)
	send := func() {
		if len(e.B) == 0 {
			return
		}
		s.seq++
		_ = s.out.Send(&wire.Msg{Type: wire.TChange, Seq: s.seq, Body: e.B})
		s.st.mu.Lock()
		s.st.ChangeMsgs++
		s.st.mu.Unlock()
		e = wire.Enc{B: make([]byte, 0, 64<<10)}
	}
	for _, p := range w.dirty {
		comps := strings.Split(p, "/")
		a, target, err := s.statPath(comps)
		e.Path(comps)
		if err != nil {
			e.U8(0)
			delete(s.shadow, p)
			delete(s.shadowT, p)
		} else {
			e.U8(1)
			e.Attr(&a)
			if a.Mode&unix.S_IFMT == unix.S_IFLNK {
				e.Str(target)
			}
			s.shadow[p] = a
		}
		recs++
		if len(e.B) >= (64<<10)-4200 {
			send()
		}
	}
	send()
	s.applyMu.Unlock()
	s.st.mu.Lock()
	s.st.ChangeRecs += recs
	s.st.mu.Unlock()
	w.dirty = w.dirty[:0]
	w.isDirty = map[string]bool{}
}

// drain empties the queue and sends what it yields, before the caller's PONG or BARRIER.
func (w *watcher) drain() {
	w.mu.Lock()
	for time.Now().Before(w.paused) { // a paused watcher (the forced overflow) cannot vouch yet
		w.mu.Unlock()
		time.Sleep(5 * time.Millisecond)
		w.mu.Lock()
	}
	w.read()
	w.flush()
	w.mu.Unlock()
}

// overflow: the queue dropped events, so the runner cannot vouch for the tree. TRUST off, walk again, send the
// differences from what it last told the daemon, TRUST on. The caller holds w.mu.
func (w *watcher) overflow() {
	s := w.s
	t0 := time.Now()
	e := wire.Enc{}
	e.Path(nil)
	_ = s.out.Send(&wire.Msg{Type: wire.TTrust, Flags: wire.FOff, Body: e.B})
	seen := map[string]bool{}
	var walk func(rel string)
	walk = func(rel string) {
		w.add1(rel)
		abs := s.root
		if rel != "" {
			abs = filepath.Join(s.root, rel)
		}
		ents, err := os.ReadDir(abs)
		if err != nil {
			return
		}
		for _, en := range ents {
			if en.Name() == ".git" {
				continue
			}
			child := en.Name()
			if rel != "" {
				child = rel + "/" + en.Name()
			}
			seen[child] = true
			var st unix.Stat_t
			if unix.Lstat(abs+"/"+en.Name(), &st) == nil {
				if old, ok := s.shadow[child]; !ok || !old.SameGen(attrOf(&st)) {
					w.mark(child)
				}
			}
			if en.IsDir() {
				walk(child)
			}
		}
	}
	walk("")
	for p := range s.shadow {
		if !seen[p] {
			w.mark(p)
		}
	}
	w.flush()
	e = wire.Enc{}
	e.Path(nil)
	_ = s.out.Send(&wire.Msg{Type: wire.TTrust, Body: e.B})
	ms := float64(time.Since(t0)) / 1e6
	s.st.mu.Lock()
	s.st.Overflows++
	s.st.RescanMs = append(s.st.RescanMs, ms)
	s.st.mu.Unlock()
	log.Printf("inotify overflow: rescan took %.0f ms", ms)
}

// loop reads the queue as events arrive.
func (w *watcher) loop() {
	fds := []unix.PollFd{{Fd: int32(w.fd), Events: unix.POLLIN}}
	for {
		if _, err := unix.Poll(fds, 1000); err != nil && err != unix.EINTR {
			return
		}
		w.mu.Lock()
		if time.Now().Before(w.paused) {
			w.mu.Unlock()
			time.Sleep(5 * time.Millisecond)
			continue
		}
		w.read()
		w.mu.Unlock()
	}
}
