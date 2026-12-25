package mountfs

import (
	"context"
	"encoding/binary"
	"hash/maphash"
	"sort"
	"strings"
	"time"
)

// The change stream (plan §6.3.8, §6.7.9): TREE and LISTDIR, what the runner remembers of what it
// sent, CHANGE, settling, rescans, the sweep and TRUST.
//
// Two rules keep the daemon's tree equal to what a request would be answered:
//
//   - Order. Whoever shows the daemon an object holds the view from the moment it looks until its
//     message is queued: request handlers share it, the change loop takes it alone. So a reply
//     that saw an older state can never follow the CHANGE that carries the newer one.
//   - Watch first, list second. A directory is watched (or declared untrusted) before any listing
//     of it is sent, so whatever was made before the watch is in the listing and whatever comes
//     after raises an event.
//
// The plan gives the sweep a 16-byte digest per entry, about 16 MiB at 500,000 entries. This
// keeps each entry's name beside an 8-byte digest instead, about 50 MiB at that cap: a rescan has
// to name what vanished, and a digest cannot.

const (
	changeGone = 3 // a CHANGE record for a path that shows nothing any more

	dirtyCap     = 100000 // paths waiting to be read again; past it the tree is walked instead
	settleCap    = 100000 // files waiting for their settled attributes
	refreshChunk = 256    // paths read again in one hold of the view
	groupTime    = 5 * time.Millisecond
	countCap     = 100000 // directories counted under one that cannot be watched

	evSeen = 1 << 8 // the path was named by an event, whatever else the event said
)

// What a watcher's event says happened to a name, as the change stream needs it.
const (
	evContents = 1 << iota // a write, a truncate, a close after writing, a create or a move onto the name
	evEntries              // an entry was made, removed or renamed in the directory
	evGone                 // the watch itself ended: the directory was removed or unmounted
	evOverflow             // the watcher dropped events
)

// An fsEvent is one hint from the watcher: a name in a watched directory, or the directory itself
// when the name is empty.
type fsEvent struct {
	wd    int32
	name  string
	flags int
}

// A dirState is what the runner remembers of one directory the mount shows.
type dirState struct {
	wd       int32             // its watch
	id       FileID            // the directory it is the state of
	children map[string]uint64 // name → digest of the entry last sent
	repo     bool              // a hidden repository, watched only to see it stop being one
	read     *walkRead         // a partial optional read, valid only while this state is tracked
}

func keyOf(p Path) string { return strings.Join(p, "/") }

func splitKey(key string) Path {
	if key == "" {
		return nil
	}
	return strings.Split(key, "/")
}

func childKey(key, name string) string {
	if key == "" {
		return name
	}
	return key + "/" + name
}

func childPath(p Path, name string) Path {
	return append(append(make(Path, 0, len(p)+1), p...), name)
}

// digestOf is the digest of an entry as sent: everything of it but the settled mark and the
// access time.
func (s *Server) digestOf(v view) uint64 {
	var buf [80]byte
	b := buf[:0]
	b = append(b, byte(v.kind), byte(v.st.typ))
	b = binary.BigEndian.AppendUint32(b, uint32(v.errno))
	b = binary.BigEndian.AppendUint32(b, v.st.mode)
	b = binary.BigEndian.AppendUint32(b, v.st.nlink)
	b = binary.BigEndian.AppendUint64(b, v.st.size)
	b = binary.BigEndian.AppendUint64(b, uint64(v.st.mtime))
	b = binary.BigEndian.AppendUint64(b, uint64(v.st.ctime))
	b = binary.BigEndian.AppendUint64(b, v.st.id.Dev)
	b = binary.BigEndian.AppendUint64(b, v.st.id.Ino)
	b = binary.BigEndian.AppendUint64(b, uint64(v.st.id.Btime))
	var h maphash.Hash
	h.SetSeed(s.seed)
	h.Write(b)
	h.WriteString(v.target)
	return h.Sum64()
}

func (s *Server) itemOf(p Path, v view, mark bool) ChangeItem {
	it := ChangeItem{Path: p, MayChanged: mark, Type: v.st.typ}
	if v.kind == viewRefused {
		it.Kind, it.Errno = EntryRefused, uint32(v.errno)
		return it
	}
	it.Kind, it.Attrs, it.Gen, it.Target = EntryServed, attrsOf(v.st), s.genOf(v.st), v.target
	return it
}

// ---- CHANGE and TRUST, numbered and logged ----

type logEntry struct {
	seq   uint64
	wire  []byte
	items int
}

// emitLocked numbers a CHANGE or TRUST, keeps it for a reattach (§6.3.8: the last 100,000 changes
// or 16 MiB) and queues it.
func (s *Server) emitLocked(m *Message, items int) {
	s.seq++
	m.Seq = s.seq
	wire, err := EncodeMessage(m)
	if err != nil {
		s.logf("mount: a change could not be encoded: %v", err)
		return
	}
	s.log = append(s.log, logEntry{seq: s.seq, wire: wire, items: items})
	s.logBytes += len(wire)
	s.logItems += items
	for len(s.log) > 1 && (s.logItems > changeLogItems || s.logBytes > changeLogBytes) {
		s.logBytes -= len(s.log[0].wire)
		s.logItems -= s.log[0].items
		s.log[0] = logEntry{}
		s.log = s.log[1:]
	}
	s.enqueueLocked(wire)
}

func (s *Server) emitTrustLocked(p Path, on bool) {
	s.emitLocked(&Message{Type: MsgTypeTrust, Body: &TrustBody{Path: p, On: on}}, 1)
}

// A batch gathers CHANGE records into messages of at most 64 KiB.
type batch struct {
	s     *Server
	items []ChangeItem
	bytes int
}

func (b *batch) add(it ChangeItem) {
	size := 96 + len(it.Target)
	for _, c := range it.Path {
		size += 1 + len(c)
	}
	if len(b.items) > 0 && b.bytes+size > changeBatchMax {
		b.flush()
	}
	b.items = append(b.items, it)
	b.bytes += size
}

func (b *batch) flush() {
	if len(b.items) == 0 {
		return
	}
	b.s.mu.Lock()
	b.s.emitLocked(&Message{Type: MsgTypeChange, Body: &ChangeBody{Changes: b.items}}, len(b.items))
	b.s.mu.Unlock()
	b.items, b.bytes = nil, 0
}

func (b *batch) trust(p Path, on bool) {
	b.flush()
	b.s.mu.Lock()
	b.s.emitTrustLocked(p, on)
	b.s.mu.Unlock()
}

// ---- what the runner tracks ----

func (s *Server) underUntrustedLocked(key string) bool {
	if len(s.untrusted) == 0 {
		return false
	}
	for {
		if _, off := s.untrusted[key]; off {
			return true
		}
		if key == "" {
			return false
		}
		if i := strings.LastIndexByte(key, '/'); i >= 0 {
			key = key[:i]
		} else {
			key = ""
		}
	}
}

// dropLocked forgets a path and everything the runner tracks under it.
func (s *Server) dropLocked(key string) {
	if st := s.dirs[key]; st != nil {
		for name := range st.children {
			s.dropLocked(childKey(key, name))
		}
		s.tracked -= len(st.children)
		if s.wds[st.wd] == key {
			s.w.remove(st.wd)
			delete(s.wds, st.wd)
		}
		s.watches--
		s.cfg.Runner.releaseWatches(1)
		delete(s.dirs, key)
	}
	if n, ok := s.untrusted[key]; ok && key != "" {
		s.unwatched -= n
		delete(s.untrusted, key)
	}
	delete(s.pending, key)
}

// untrustLocked makes a directory untrusted for the mount's life (§6.3.8): the daemon sends every
// request under it to the runner, and the runner keeps nothing of it. dirs is how many directories
// it stands for in the count the mount's result gives.
func (s *Server) untrustLocked(key string, p Path, dirs int) {
	s.dropLocked(key)
	if s.underUntrustedLocked(key) {
		return
	}
	s.untrusted[key] = dirs
	s.unwatched += dirs
	s.emitTrustLocked(p, false)
}

// prepare is "watch first": it gives a directory its watch, or declares it untrusted, before a
// listing of it is sent. It returns false for a directory the runner does not track.
func (s *Server) prepare(key string, d *dir) bool {
	s.mu.Lock()
	if st := s.dirs[key]; st != nil {
		if !st.repo && st.wd >= 0 && st.id == d.st.id {
			s.mu.Unlock()
			return true
		}
		s.dropLocked(key) // another directory has taken the name, or its watch ended
	}
	if s.underUntrustedLocked(key) {
		s.mu.Unlock()
		return false
	}
	if s.tracked < s.tune.treeCap && s.watches < s.watchCap && s.cfg.Runner.takeWatch(s.watchLimit) {
		wd, err := s.w.add(d)
		if err == nil {
			s.watches++
			s.dirs[key] = &dirState{wd: wd, id: d.st.id, children: map[string]uint64{}}
			s.wds[wd] = key
			s.mu.Unlock()
			return true
		}
		s.cfg.Runner.releaseWatches(1)
	}
	s.mu.Unlock()
	dirs := 1 + s.countDirs(d)
	s.mu.Lock()
	s.untrustLocked(key, d.comps, dirs)
	s.mu.Unlock()
	return false
}

// countDirs counts the directories under one that cannot be watched, by their directory entries
// alone, for "N of M directories are not watched".
func (s *Server) countDirs(top *dir) int {
	count := 0
	queue := []*dir{top}
	for len(queue) > 0 && count < countCap {
		d := queue[0]
		queue = queue[1:]
		dcanon := canonicalPath(d.comps)
		for _, name := range d.subdirs(s.tune.listingCap) {
			v := s.look(d, dcanon, name)
			if v.kind != viewServed || v.st.typ != ObjTypeDir {
				continue
			}
			count++
			if sub, e := d.openDir(name, v.st); e == OK {
				queue = append(queue, sub)
			}
		}
		if d != top {
			d.close()
		}
	}
	for _, d := range queue {
		if d != top {
			d.close()
		}
	}
	return count
}

// watchRepo keeps one watch on a hidden repository, so that the runner sees it lose its HEAD, its
// objects or its refs and can send it as a new directory (§6.3.8).
func (s *Server) watchRepo(key string, d *dir, name string, st objStat) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if cur := s.dirs[key]; cur != nil {
		if cur.repo && cur.id == st.id {
			return
		}
		s.dropLocked(key)
	}
	if s.underUntrustedLocked(key) || s.watches >= s.watchCap || !s.cfg.Runner.takeWatch(s.watchLimit) {
		return // found again by the sweep instead
	}
	sub, e := d.openDir(name, st)
	if e != OK {
		s.cfg.Runner.releaseWatches(1)
		return
	}
	defer sub.close()
	wd, err := s.w.add(sub)
	if err != nil {
		s.cfg.Runner.releaseWatches(1)
		return
	}
	s.watches++
	s.dirs[key] = &dirState{wd: wd, id: st.id, repo: true}
	s.wds[wd] = key
}

// A listed is one entry of a directory as the mount shows it.
type listed struct {
	name   string
	v      view
	digest uint64
}

// loadDir reads a tracked directory in full and makes it the runner's record of that directory:
// each entry by §6.7.2's steps, served or "listed, refused", and what is hidden left out. It
// returns the entries and the record it replaced. The caller holds the view.
func (s *Server) loadDir(key string, d *dir, interruptible bool) (now []listed, old map[string]uint64, visited int, e Errno) {
	if interruptible {
		return s.loadWalkDir(key, d)
	}
	names, e := d.names(s.tune.listingCap)
	if e != OK {
		return nil, nil, s.tune.listingCap + 1, e
	}
	dcanon := canonicalPath(d.comps)
	now = make([]listed, 0, len(names))
	for _, name := range names {
		v := s.look(d, dcanon, name)
		switch v.kind {
		case viewServed, viewRefused:
			now = append(now, listed{name, v, s.digestOf(v)})
		case viewHidden:
			if v.repo {
				s.watchRepo(childKey(key, name), d, name, v.st)
			}
		}
	}
	return s.commitLoadedDir(key, now, len(names)+1)
}

type walkRead struct {
	id      FileID
	gen     uint64
	names   []string
	next    int
	entries map[string]listed
}

// loadWalkDir resumes after the last entry read rather than restarting a directory after every
// refresh. Saved reads belong to their dirState and to the rescan generation that started them.
func (s *Server) loadWalkDir(key string, d *dir) (now []listed, old map[string]uint64, visited int, e Errno) {
	gen := s.rescanGen.Load()
	s.mu.Lock()
	st := s.dirs[key]
	s.mu.Unlock()
	if st == nil || st.repo || st.id != d.st.id {
		return nil, nil, 0, ESTALE
	}
	r := st.read
	if r != nil && r.gen != gen {
		st.read = nil
		r = nil
	}
	if r != nil && r.id != d.st.id {
		st.read = nil
		r = nil
	}
	if r == nil {
		names, err := d.names(s.tune.listingCap)
		if err != OK {
			return nil, nil, s.tune.listingCap + 1, err
		}
		r = &walkRead{id: d.st.id, gen: gen, names: names, entries: map[string]listed{}}
		st.read = r
		visited = 1
	}
	dcanon := canonicalPath(d.comps)
	for r.next < len(r.names) {
		if s.rescanGen.Load() != gen {
			st.read = nil
			return nil, nil, visited, ESTALE
		}
		name := r.names[r.next]
		if s.testWalkEntry != nil {
			s.testWalkEntry()
		}
		v := s.look(d, dcanon, name)
		visited++
		if s.rescanGen.Load() != gen {
			st.read = nil
			return nil, nil, visited, ESTALE
		}
		switch v.kind {
		case viewServed, viewRefused:
			r.entries[name] = listed{name, v, s.digestOf(v)}
		case viewHidden:
			delete(r.entries, name)
			if v.repo {
				s.watchRepo(childKey(key, name), d, name, v.st)
			}
		default:
			delete(r.entries, name)
		}
		r.next++
		if s.refreshWaiting.Load() > 0 {
			return nil, nil, visited, EINTR
		}
	}
	if s.rescanGen.Load() != gen {
		st.read = nil
		return nil, nil, visited, ESTALE
	}
	s.mu.Lock()
	current := s.dirs[key] == st
	s.mu.Unlock()
	if !current {
		st.read = nil
		return nil, nil, visited, ESTALE
	}
	names := make([]string, 0, len(r.entries))
	for name := range r.entries {
		names = append(names, name)
	}
	sort.Strings(names)
	now = make([]listed, 0, len(names))
	for _, name := range names {
		now = append(now, r.entries[name])
	}
	now, old, visited, e = s.commitLoadedDir(key, now, visited)
	st.read = nil
	return now, old, visited, e
}

// observeWalkView folds a refresh or settlement that ran while a directory read was paused into
// its saved entries, so the resumed walk cannot publish the older view it had of that name.
func (s *Server) observeWalkView(pkey, name string, v view) {
	s.mu.Lock()
	st := s.dirs[pkey]
	s.mu.Unlock()
	if st == nil || st.read == nil {
		return
	}
	switch v.kind {
	case viewServed, viewRefused:
		st.read.entries[name] = listed{name, v, s.digestOf(v)}
	default:
		delete(st.read.entries, name)
	}
}

func (s *Server) commitLoadedDir(key string, now []listed, visited int) ([]listed, map[string]uint64, int, Errno) {
	fresh := make(map[string]uint64, len(now))
	for _, l := range now {
		fresh[l.name] = l.digest
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.dirs[key]
	if st == nil || st.repo {
		return now, nil, visited, OK
	}
	old := st.children
	if s.tracked+len(fresh)-len(old) > s.tune.treeCap {
		return nil, nil, visited, EFBIG
	}
	for name := range old {
		if _, still := fresh[name]; !still {
			s.dropLocked(childKey(key, name))
		}
	}
	for _, l := range now {
		ck := childKey(key, l.name)
		isDir := l.v.kind == viewServed && l.v.st.typ == ObjTypeDir
		if sub := s.dirs[ck]; sub != nil && (!isDir || sub.repo || sub.id != l.v.st.id) {
			s.dropLocked(ck)
		}
		if l.v.kind == viewServed && l.v.st.typ == ObjTypeFile && !s.settled(l.v.st.ctime) {
			s.noteUnsettledLocked(ck, l.v.st.ctime)
		}
	}
	s.tracked += len(fresh) - len(old)
	st.children = fresh
	return now, old, visited, OK
}

// ---- TREE and LISTDIR ----

// treeEntry is one record of TREE's reply.
func (s *Server) treeEntry(p Path, v view) PathEntry {
	e := s.entryOf("", v)
	return PathEntry{Path: p, Kind: e.Kind, Type: e.Type, Attrs: e.Attrs, Gen: e.Gen, Target: e.Target, Errno: e.Errno}
}

func pathEntrySize(pe PathEntry) int {
	size := 100 + len(pe.Target)
	for _, c := range pe.Path {
		size += 1 + len(c)
	}
	return size
}

// opTree walks the tree once (§4), breadth-first from the root so that the shallow directories get
// the watches (§6.7.9). The root's own record comes first; a directory's children come together,
// under one hold of the view, after its watch is in place. A directory that cannot be watched, or
// is past a cap, gets TRUST off and no children: the daemon asks the runner about it each time.
func (s *Server) opTree(ctx context.Context, epoch uint64, m *Message) {
	var recs []PathEntry
	size := 0
	flush := func(more bool) {
		s.reply(epoch, m, &ReplyBody{Tree: recs}, more)
		recs, size = nil, 0
	}
	queue := []Path{nil}
	first := true
	for len(queue) > 0 {
		if ctx.Err() != nil {
			return
		}
		s.listMu.Lock()
		if s.waitRoom(ctx, epoch) != nil {
			s.listMu.Unlock()
			return
		}
		walked := 0
		began := s.clk.now()
		s.viewRLock()
		for len(queue) > 0 && size < replyChunkBytes && s.clk.now().Sub(began) < groupTime {
			comps := queue[0]
			queue = queue[1:]
			d, e := s.root.walk(comps)
			if e != OK {
				continue // gone since its parent was listed: the change stream says so
			}
			if first {
				first = false
				recs = append(recs, s.treeEntry(nil, view{kind: viewServed, st: d.st}))
			}
			key := keyOf(comps)
			if s.prepare(key, d) {
				now, _, visited, e := s.loadDir(key, d, false)
				if e != OK {
					s.mu.Lock()
					s.untrustLocked(key, comps, 1) // over the listing cap (§4): LISTDIR answers EFBIG
					s.mu.Unlock()
				}
				walked += visited
				for _, l := range now {
					pe := s.treeEntry(childPath(comps, l.name), l.v)
					if len(recs) > 0 && size+pathEntrySize(pe) > replyChunkBytes {
						flush(true)
					}
					recs = append(recs, pe)
					size += pathEntrySize(pe)
					if l.v.kind == viewServed && l.v.st.typ == ObjTypeDir {
						if len(comps) == 0 && l.name == ".git" && s.gitView != nil {
							s.mu.Lock()
							s.emitTrustLocked(Path{".git"}, false)
							s.mu.Unlock()
						} else {
							queue = append(queue, pe.Path)
						}
					}
				}
			}
			d.close()
		}
		flush(len(queue) > 0)
		s.viewMu.RUnlock()
		s.listMu.Unlock()
		if s.lim.walked(ctx, walked) != nil {
			return
		}
	}
	s.mu.Lock()
	if !s.treeDone {
		s.treeDone = true
		close(s.treeCh)
	}
	s.mu.Unlock()
}

// LISTDIR is a read of the current directory. Only TREE and the change stream
// advance the baseline used to discover missed changes on the next sweep.
func (s *Server) opListdir(ctx context.Context, epoch uint64, m *Message) {
	b := m.Body.(*RequestBody)
	s.listMu.Lock()
	defer s.listMu.Unlock()
	if s.waitRoom(ctx, epoch) != nil {
		return
	}
	s.viewRLock()
	defer s.viewMu.RUnlock()
	if s.isGitPath(b.Path) {
		s.gitListdir(ctx, epoch, m, b)
		return
	}
	t, v, e := s.object(b.Path, forRead, b.ID, nil)
	if e != OK {
		s.reply(epoch, m, fail(e), false)
		return
	}
	defer t.close()
	if e := notDir(v); e != OK {
		s.reply(epoch, m, fail(e), false)
		return
	}
	d := t.d
	if t.name != "" {
		sub, e := t.d.openDir(t.name, v.st)
		if e != OK {
			s.reply(epoch, m, fail(e), false)
			return
		}
		defer sub.close()
		d = sub
	}
	names, e := d.names(s.tune.listingCap)
	visited := len(names) + 1
	if e == EFBIG {
		visited = s.tune.listingCap + 1
	}
	if s.lim.walked(ctx, visited) != nil {
		return
	}
	if e != OK {
		s.reply(epoch, m, fail(e), false)
		return
	}
	dcanon := canonicalPath(b.Path)
	var entries []Entry
	size := 0
	for _, name := range names {
		v := s.look(d, dcanon, name)
		if v.kind != viewServed && v.kind != viewRefused {
			continue
		}
		ent := s.entryOf(name, v)
		if entSize := 100 + len(ent.Name) + len(ent.Target); size+entSize > replyChunkBytes {
			s.reply(epoch, m, &ReplyBody{Entries: entries}, true)
			entries, size = nil, 0
		}
		entries = append(entries, ent)
		size += 100 + len(ent.Name) + len(ent.Target)
	}
	s.reply(epoch, m, &ReplyBody{Entries: entries}, false)
	return
}

// notDir is the errno for an object that should be a directory and is not.
func notDir(v view) Errno {
	switch {
	case v.kind == viewRefused:
		return v.errno
	case v.st.typ == ObjTypeLink:
		return ELOOP
	case v.st.typ != ObjTypeDir:
		return ENOTDIR
	}
	return OK
}

// ---- events ----

// applyEvents turns the watcher's events into paths to read again. Events are hints (§6.7.9):
// what the sandbox sees is decided when the path is read, by the walk and §3's rules.
func (s *Server) applyEvents(events []fsEvent) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, ev := range events {
		if ev.flags&evOverflow != 0 {
			s.wantRescan = true
			continue
		}
		key, ok := s.wds[ev.wd]
		if !ok {
			continue
		}
		st := s.dirs[key]
		switch {
		case st == nil:
		case ev.flags&evGone != 0:
			delete(s.wds, ev.wd)
			st.wd = -1
			s.dirty[key] |= evSeen
		case st.repo:
			s.dirty[key] |= evSeen // a repository is tested again at each change in it
		case ev.name == "":
			s.dirty[key] |= evSeen
		default:
			s.dirty[childKey(key, ev.name)] |= ev.flags | evSeen
			if ev.flags&evEntries != 0 {
				s.dirty[key] |= evSeen // the directory's own times moved, and it may have become a repository
			}
		}
	}
	if len(s.dirty) > dirtyCap {
		s.dirty = map[string]int{}
		s.wantRescan = true
	}
}

// takeDirty hands out the paths to read again, parents before their children.
func (s *Server) takeDirty() ([]string, map[string]int) {
	s.mu.Lock()
	dirty := s.dirty
	s.dirty = map[string]int{}
	s.mu.Unlock()
	keys := make([]string, 0, len(dirty))
	for k := range dirty {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys, dirty
}

// refreshPass publishes one chunk of watcher changes and returns the unprocessed suffix.
func (s *Server) refreshPass(keys []string, flags map[string]int, budget *int) []string {
	start := time.Now()
	defer func() { s.stats.sample(&s.stats.refreshPass, time.Since(start)) }()
	s.mu.Lock()
	room := s.cur != nil && s.controlRoomLocked()
	s.mu.Unlock()
	if !room {
		return keys
	}
	n := min(len(keys), refreshChunk)
	s.refreshWaiting.Add(1)
	s.lockChangeView()
	s.refreshWaiting.Add(-1)
	b := &batch{s: s}
	var held *dir
	heldKey := "\x00"
	for _, key := range keys[:n] {
		comps := splitKey(key)
		if len(comps) == 0 {
			s.refreshRoot(b)
			continue
		}
		pkey := keyOf(comps[:len(comps)-1])
		if pkey != heldKey {
			if held != nil {
				held.close()
			}
			held, heldKey = nil, pkey
			if d, e := s.root.walk(comps[:len(comps)-1]); e == OK {
				held = d
			}
		}
		if held != nil {
			s.refresh(held, pkey, comps, flags[key], b, budget)
		}
		s.yieldView(b)
	}
	if held != nil {
		held.close()
	}
	b.flush()
	s.viewMu.Unlock()
	return keys[n:]
}

// refreshRoot sends the root's own attributes, which move when an entry is made or removed in it.
func (s *Server) refreshRoot(b *batch) {
	d, e := s.root.walk(nil)
	if e != OK {
		return
	}
	defer d.close()
	b.add(s.itemOf(nil, view{kind: viewServed, st: d.st}, false))
}

// refresh reads one path again through its directory's handle and sends its entry, or "gone". A
// new directory brings its subtree; a path the mount hides is never named.
func (s *Server) refresh(d *dir, pkey string, comps Path, flags int, b *batch, budget *int) {
	name := comps[len(comps)-1]
	key := childKey(pkey, name)
	s.mu.Lock()
	pst := s.dirs[pkey]
	tracked := pst != nil && !pst.repo && pst.id == d.st.id
	s.mu.Unlock()
	if !tracked {
		return // its directory is not one the runner has shown
	}
	v := s.look(d, canonicalPath(d.comps), name)
	s.observeWalkView(pkey, name, v)
	if v.kind == viewAbsent || v.kind == viewHidden {
		s.mu.Lock()
		_, known := pst.children[name]
		if known {
			delete(pst.children, name)
			s.tracked--
		}
		if cur := s.dirs[key]; !(cur != nil && v.repo && cur.repo && cur.wd >= 0 && cur.id == v.st.id) {
			s.dropLocked(key) // with its subtree, its watches and any mark it had
		}
		s.mu.Unlock()
		if v.repo {
			s.watchRepo(key, d, name, v.st)
		}
		if !known && (v.kind == viewHidden || s.pol.hiddenAt(canonicalPath(comps), true) >= 0) {
			return
		}
		b.add(ChangeItem{Path: comps, Kind: changeGone})
		return
	}
	isDir := v.kind == viewServed && v.st.typ == ObjTypeDir
	isFile := v.kind == viewServed && v.st.typ == ObjTypeFile
	s.mu.Lock()
	if _, known := pst.children[name]; !known {
		s.tracked++
	}
	pst.children[name] = s.digestOf(v)
	cur := s.dirs[key]
	if !isDir || (cur != nil && (cur.repo || cur.wd < 0 || cur.id != v.st.id)) {
		s.dropLocked(key)
		cur = nil
	}
	waiting := s.pending[key] || s.underUntrustedLocked(key)
	if isFile && !s.settled(v.st.ctime) {
		s.noteUnsettledLocked(key, v.st.ctime)
	}
	s.mu.Unlock()
	b.add(s.itemOf(comps, v, isFile && flags&evContents != 0))
	if isDir && cur == nil && !waiting {
		s.expandFrom(comps, b, budget, false)
	}
}

// expandFrom sends a new directory's subtree (§6.3.8), breadth-first. What does not fit in this
// drain's budget, or remains when a refresh interrupts it, is declared untrusted and sent later.
func (s *Server) expandFrom(start Path, b *batch, budget *int, interruptible bool) Errno {
	queue := []Path{start}
	for len(queue) > 0 {
		comps := queue[0]
		queue = queue[1:]
		if *budget <= 0 {
			s.deferExpansion(comps, b)
			continue
		}
		subdirs, e := s.expandOne(comps, b, budget, interruptible)
		if e == ESTALE {
			return e
		}
		if e == EINTR {
			s.deferExpansion(comps, b)
			for _, rest := range queue {
				s.deferExpansion(rest, b)
			}
			return OK
		}
		queue = append(queue, subdirs...)
	}
	return OK
}

func (s *Server) deferExpansion(comps Path, b *batch) {
	key := keyOf(comps)
	b.flush()
	s.mu.Lock()
	if !s.pending[key] && !s.underUntrustedLocked(key) {
		s.pending[key] = true
		s.expandQ = append(s.expandQ, key)
		s.emitTrustLocked(comps, false)
	}
	s.mu.Unlock()
}

// expandOne watches one new directory, lists it and sends its entries; it returns the directories
// found inside.
func (s *Server) expandOne(comps Path, b *batch, budget *int, interruptible bool) ([]Path, Errno) {
	d, e := s.root.walk(comps)
	if e != OK {
		return nil, OK // gone again: its directory's event says so
	}
	defer d.close()
	key := keyOf(comps)
	gen := s.rescanGen.Load()
	b.flush()
	if !s.prepare(key, d) {
		return nil, OK
	}
	now, _, visited, e := s.loadDir(key, d, interruptible)
	if e == EINTR || e == ESTALE {
		s.walkDebt(visited, false)
		return nil, e
	}
	if e != OK {
		s.mu.Lock()
		s.untrustLocked(key, comps, 1)
		s.mu.Unlock()
		return nil, OK
	}
	*budget -= len(now) + 1
	s.walkDebt(visited, false)
	var subdirs []Path
	for _, l := range now {
		p := childPath(comps, l.name)
		isFile := l.v.kind == viewServed && l.v.st.typ == ObjTypeFile
		b.add(s.itemOf(p, l.v, isFile))
		if l.v.kind == viewServed && l.v.st.typ == ObjTypeDir {
			subdirs = append(subdirs, p)
		}
	}
	if interruptible && s.rescanGen.Load() != gen {
		return nil, ESTALE
	}
	return subdirs, OK
}

// expandWaiting sends one directory that waited for the walk budget, then trusts it again.
func (s *Server) expandWaiting() {
	s.mu.Lock()
	if len(s.expandQ) == 0 {
		s.mu.Unlock()
		return
	}
	key := s.expandQ[0]
	s.expandQ = s.expandQ[1:]
	waiting := s.pending[key]
	s.mu.Unlock()
	if !waiting {
		return // gone, with its mark, before its turn came
	}
	comps := splitKey(key)
	s.lockChangeView()
	defer s.viewMu.Unlock()
	b := &batch{s: s}
	budget := s.tune.inline
	subdirs, e := s.expandOne(comps, b, &budget, true)
	for _, sub := range subdirs {
		if e = s.expandFrom(sub, b, &budget, true); e != OK {
			break
		}
	}
	if e != OK {
		if e == ESTALE {
			b.items, b.bytes = nil, 0
		} else {
			b.flush()
		}
		s.mu.Lock()
		s.expandQ = append([]string{key}, s.expandQ...)
		s.mu.Unlock()
		return
	}
	b.flush()
	s.mu.Lock()
	if s.pending[key] {
		delete(s.pending, key)
		s.emitTrustLocked(comps, true)
	}
	s.mu.Unlock()
}

// ---- rescans and the sweep ----

// A scan walks the tracked tree again and sends what differs from what was last sent: a rescan
// after the watcher lost events, between TRUST {root, off} and TRUST {root, on}, or the sweep,
// which finds the changes no event tells of (§6.3.8).
type scan struct {
	queue  []string
	rescan bool
	full   bool
}

// startScan begins a rescan or a sweep; a rescan takes over a sweep that is under way.
func (s *Server) startScan(rescan bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if rescan {
		s.rescanGen.Add(1)
	}
	if s.scan != nil && (s.scan.rescan || !rescan) {
		if rescan {
			s.scan.queue = []string{""} // events were lost again: from the root once more
		}
		return
	}
	if rescan {
		s.emitTrustLocked(nil, false)
	}
	s.scan = &scan{queue: []string{""}, rescan: rescan}
}

// scanStep compares one tracked directory with what was sent of it.
func (s *Server) scanStep() {
	s.mu.Lock()
	job := s.scan
	if job == nil {
		s.mu.Unlock()
		return
	}
	if len(job.queue) == 0 {
		s.scan = nil
		if _, off := s.untrusted[""]; job.rescan && !off {
			s.emitTrustLocked(nil, true)
		}
		s.mu.Unlock()
		return
	}
	key := job.queue[0]
	job.queue = job.queue[1:]
	st := s.dirs[key]
	s.mu.Unlock()
	if st == nil || st.repo {
		return
	}
	comps := splitKey(key)
	s.lockChangeView()
	defer s.viewMu.Unlock()
	gen := s.rescanGen.Load()
	d, e := s.root.walk(comps)
	if e != OK {
		return // gone: its own directory's step, or its event, says so
	}
	defer d.close()
	if d.st.id != st.id {
		return
	}
	b := &batch{s: s}
	requeue := func() {
		s.mu.Lock()
		if s.scan == job {
			job.queue = append([]string{key}, job.queue...)
		}
		s.mu.Unlock()
	}
	now, old, visited, e := s.loadDir(key, d, true)
	if e == ESTALE {
		s.walkDebt(visited, !job.rescan)
		return
	}
	if e == EINTR {
		s.walkDebt(visited, !job.rescan)
		requeue()
		return
	}
	if e != OK {
		s.mu.Lock()
		s.untrustLocked(key, comps, 1)
		s.mu.Unlock()
		return
	}
	s.walkDebt(visited, !job.rescan)
	budget := s.tune.inline
	if job.full && key == "" {
		b.add(s.itemOf(nil, view{kind: viewServed, st: d.st}, false))
	}
	seen := make(map[string]bool, len(now))
	for _, l := range now {
		if s.rescanGen.Load() != gen {
			b.items, b.bytes = nil, 0
			return
		}
		seen[l.name] = true
		p := childPath(comps, l.name)
		isDir := l.v.kind == viewServed && l.v.st.typ == ObjTypeDir
		was, known := old[l.name]
		if job.full || !known || was != l.digest {
			b.add(s.itemOf(p, l.v, l.v.kind == viewServed && l.v.st.typ == ObjTypeFile))
		}
		if !isDir {
			continue
		}
		ck := childKey(key, l.name)
		s.mu.Lock()
		sub := s.dirs[ck]
		waiting := s.pending[ck] || s.underUntrustedLocked(ck)
		if sub != nil {
			job.queue = append(job.queue, ck)
		}
		s.mu.Unlock()
		if sub == nil && !waiting {
			if e := s.expandFrom(p, b, &budget, true); e == ESTALE {
				b.items, b.bytes = nil, 0
				return
			}
		}
	}
	if s.rescanGen.Load() != gen {
		b.items, b.bytes = nil, 0
		return
	}
	for name := range old {
		if !seen[name] {
			b.add(ChangeItem{Path: childPath(comps, name), Kind: changeGone})
		}
	}
	b.flush()
}

// walkDebt charges the change stream's own walks to the walk budget (§6.7.5) without holding the
// loop: the debt delays the next subtree, rescan step or sweep step instead.
func (s *Server) walkDebt(entries int, sweep bool) {
	n := float64(entries)
	wait := max(s.lim.walks.debt(n), s.cfg.Runner.walks.debt(n))
	if sweep {
		wait = max(wait, s.lim.sweep.debt(n))
	}
	if until := s.clk.now().Add(wait); until.After(s.walkAt) {
		s.walkAt = until
	}
}

// ---- settling ----

type settleItem struct {
	key string
	due int64
}

// noteUnsettledLocked remembers a file whose generation was sent unsettled (§6.3.3): its
// attributes are read again once W has passed, and sent settled.
func (s *Server) noteUnsettledLocked(key string, ctime int64) {
	if len(s.settleDue) >= settleCap {
		return // the sweep still finds it
	}
	w := settleW
	if ctime%1e9 == 0 {
		w = settleCoarse
	}
	due := s.clk.now().Add(w + 5*time.Millisecond).UnixNano()
	s.settleDue[key] = due
	// Two queues, one per wait, so that each stays in the order of its due times.
	if w == settleW {
		s.settleQ = append(s.settleQ, settleItem{key, due})
	} else {
		s.settleSlowQ = append(s.settleSlowQ, settleItem{key, due})
	}
}

// settleTake pops the items of one queue whose time has come.
func (s *Server) settleTake(q *[]settleItem, now int64, keys *[]string) {
	for len(*q) > 0 {
		head := (*q)[0]
		if s.settleDue[head.key] != head.due {
			*q = (*q)[1:] // an earlier note that a later event replaced
			continue
		}
		if head.due > now {
			return
		}
		*q = (*q)[1:]
		delete(s.settleDue, head.key)
		*keys = append(*keys, head.key)
	}
}

func (s *Server) nextSettleLocked() (next time.Time) {
	for _, q := range [][]settleItem{s.settleQ, s.settleSlowQ} {
		if len(q) > 0 {
			if at := time.Unix(0, q[0].due); next.IsZero() || at.Before(next) {
				next = at
			}
		}
	}
	return next
}

// settleDueNow reads again the files whose time has come.
func (s *Server) settleDueNow() {
	now := s.clk.now().UnixNano()
	var keys []string
	s.mu.Lock()
	s.settleTake(&s.settleQ, now, &keys)
	s.settleTake(&s.settleSlowQ, now, &keys)
	s.mu.Unlock()
	if len(keys) == 0 {
		return
	}
	sort.Strings(keys)
	s.lockChangeView()
	b := &batch{s: s}
	for _, key := range keys {
		comps := splitKey(key)
		if len(comps) == 0 {
			continue
		}
		pkey := keyOf(comps[:len(comps)-1])
		d, e := s.root.walk(comps[:len(comps)-1])
		if e != OK {
			continue
		}
		s.mu.Lock()
		pst := s.dirs[pkey]
		tracked := pst != nil && !pst.repo && pst.id == d.st.id
		s.mu.Unlock()
		v := s.look(d, canonicalPath(d.comps), comps[len(comps)-1])
		d.close()
		if !tracked || v.kind != viewServed || v.st.typ != ObjTypeFile {
			continue // gone or changed in kind: its event says so
		}
		s.observeWalkView(pkey, comps[len(comps)-1], v)
		s.mu.Lock()
		digest := s.digestOf(v)
		changed := pst.children[comps[len(comps)-1]] != digest
		pst.children[comps[len(comps)-1]] = digest
		if !s.settled(v.st.ctime) && v.st.ctime <= now {
			s.noteUnsettledLocked(key, v.st.ctime) // it changed again meanwhile
		}
		s.mu.Unlock()
		b.add(s.itemOf(comps, v, changed))
		s.yieldView(b)
	}
	b.flush()
	s.viewMu.Unlock()
}

func (s *Server) lockChangeView() {
	start := time.Now()
	s.viewMu.Lock()
	s.stats.sample(&s.stats.viewWait, time.Since(start))
}

// yieldView lets requests and dirty refreshes waiting for the view in between two paths of one of
// the change loop's exclusive holds. What was looked at so far is queued first, so each path's
// CHANGE still precedes anything answered after it.
func (s *Server) yieldView(b *batch) {
	if s.viewWaiting.Load() == 0 && s.refreshWaiting.Load() == 0 {
		return
	}
	b.flush()
	s.viewMu.Unlock()
	s.lockChangeView()
}
