package main

import (
	"container/list"
	"slices"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

// A path is represented by its parent and one name. Only kernel-referenced nodes need a second
// index by number. Directories, hard-link groups and cached extents allocate their indexes lazily.
type mountNode struct {
	dataHeld  int
	revision  uint64
	evictions uint64
	loading   int
	mountProtoEntry
	parent                                                             *mountNode
	ino, refs                                                          uint64
	open                                                               int
	children                                                           map[string]*mountNode
	dirLRU                                                             *list.Element
	extents                                                            map[uint64]*list.Element
	kernelUntil                                                        time.Time
	listed, partial, gone, local, localParent, createTrunc, createEcho bool
	// own: the extents are bytes the sandbox wrote and the runner acknowledged (plan A7), or
	// journalled writes not yet acknowledged under W3. They stand for the file under its
	// unsettled generation; the settled CHANGE of that same generation makes them ordinary cached contents.
	own            bool
	journalPending int           // unacknowledged W3 journal entries touching this node
	pinIno         bool          // keep n.ino as st_ino even after runner assigns Gen.ID.Ino
	pendingErr     unix.Errno    // runner refusal errno to surface at next fsync/close
	put            *journalEntry // W4: this new file's open put in the journal (mount_batch.go)
	bulk           *mountRPC     // the BULKREAD bringing this file, until its result arrives (bulkAsk)
	// seenAt is when the runner's last reply describing this node arrived (LOOKUP, GETATTR, OPEN or
	// its parent's LISTDIR); listedAt is when a whole LISTDIR of this directory last arrived, and is
	// cleared when anything else removes a child. In the `.git` view they answer lookups and
	// attributes within the freshness bound (see gitSeen).
	seenAt, listedAt time.Time
}

// sameContents reports whether two generations describe the same contents: everything but the
// settled mark.
func sameContents(a, b mountGeneration) bool {
	return a.ID == b.ID && a.Size == b.Size && a.Mtime == b.Mtime && a.Ctime == b.Ctime
}

// keeps reports whether n's cached bytes still describe the file under generation g. Contents
// are kept only under a settled generation (review finding 2: a change in the same clock tick
// leaves an unsettled generation unchanged), except the sandbox's own written bytes, which the
// owner accepted keeping across their own echo (mark) and the settle.
func (n *mountNode) keeps(g mountGeneration, mark bool) bool {
	if !sameContents(n.Gen, g) {
		return false
	}
	return n.own || g.Settled && !mark
}

func (n *mountNode) path() mountPath {
	var p mountPath
	for ; n.parent != nil; n = n.parent {
		p = append(p, n.Name)
	}
	slices.Reverse(p)
	return p
}

type extent struct {
	n      *mountNode
	offset uint64
	data   []byte
	at     time.Time // when the bytes were asked for: they hold every runner change before it
}

type mountCache struct {
	rebuilding                                   bool
	trustOverflow                                bool
	unseen                                       map[*mountNode]bool
	root                                         *mountNode
	nextIno                                      uint64
	nodes                                        map[uint64]*mountNode
	links                                        map[mountFileID]map[*mountNode]bool
	untrusted                                    map[string]bool
	dirs, contents                               list.List
	treeBudget, dataBudget, treeBytes, dataBytes int64
	complete                                     bool
	invalidated                                  map[*mountNode]time.Time
}

func newMountCache(limit int64) *mountCache {
	c := &mountCache{
		invalidated: make(map[*mountNode]time.Time), nextIno: 1, nodes: make(map[uint64]*mountNode), links: make(map[mountFileID]map[*mountNode]bool),
		untrusted: make(map[string]bool), treeBudget: min(limit/16, 256<<20), dataBudget: min(limit/16, 512<<20),
	}
	c.root = &mountNode{mountProtoEntry: dirEntry(""), ino: 1}
	c.nodes[1] = c.root
	c.treeBytes = nodeBytes(c.root.mountProtoEntry)
	return c
}

func dirEntry(name string) mountProtoEntry {
	return mountProtoEntry{Kind: entryServed, Type: objTypeDir, Name: name, Attrs: mountAttrs{Mode: unix.S_IFDIR | 0755, Nlink: 2}}
}

// Account in bytes, including the node, name/target storage and the share of the parent's map.
// A directory reserves a map group and LRU link. Multi-link files reserve a reverse-index entry.
func nodeBytes(e mountProtoEntry) int64 {
	size := 336 + ((len(e.Name) + 15) &^ 15) + ((len(e.Target) + 15) &^ 15)
	if e.Type == objTypeDir {
		size += 240
	}
	if e.Type == objTypeFile && e.Attrs.Nlink > 1 {
		size += 224
	}
	return int64(size)
}

func (c *mountCache) find(p mountPath) *mountNode {
	n := c.root
	for _, name := range p {
		n = n.children[name]
		if n == nil {
			break
		}
	}
	return n
}

func (c *mountCache) touch(n *mountNode) {
	if n.dirLRU != nil {
		c.dirs.MoveToFront(n.dirLRU)
	}
}

func (c *mountCache) trusted(p mountPath) bool {
	if c.trustOverflow {
		return false
	}
	if len(c.untrusted) == 0 {
		return true
	}
	for {
		if c.untrusted[strings.Join(p, "/")] {
			return false
		}
		if len(p) == 0 {
			return true
		}
		p = p[:len(p)-1]
	}
}

func (c *mountCache) setTrust(path string, on bool) {
	if c.trustOverflow {
		return
	}
	charge := int64(64 + len(path))
	if on {
		if c.untrusted[path] {
			delete(c.untrusted, path)
			c.treeBytes -= charge
		}
		return
	}
	if c.untrusted[path] {
		return
	}
	if c.room(charge, c.root) {
		c.untrusted[path] = true
		c.treeBytes += charge
	} else {
		// An unrecorded off must never become a cache hit. A new full tree can
		// re-establish trust even if its predecessor exhausted the metadata budget.
		c.forgetTrust(nil)
		c.trustOverflow = true
	}
}

func (c *mountCache) forgetTrust(p mountPath) {
	s := strings.Join(p, "/")
	for k := range c.untrusted {
		if s == "" || k == s || strings.HasPrefix(k, s+"/") {
			delete(c.untrusted, k)
			c.treeBytes -= int64(64 + len(k))
		}
	}
}

func (c *mountCache) changed(n *mountNode) {
	if !n.kernelUntil.IsZero() && n.kernelUntil.After(c.invalidated[n]) {
		c.invalidated[n] = n.kernelUntil
	}
}

func (c *mountCache) barrierDelay(now time.Time) time.Duration {
	var wait time.Duration
	for n, until := range c.invalidated {
		if !until.After(now) {
			delete(c.invalidated, n)
		} else {
			wait = max(wait, until.Sub(now))
		}
	}
	return wait
}

func (c *mountCache) unlinkAlias(n *mountNode) {
	id := n.Gen.ID
	if a := c.links[id]; a != nil {
		delete(a, n)
		if len(a) == 0 {
			delete(c.links, id)
		}
	}
}

func (c *mountCache) indexAlias(n *mountNode) {
	if n.Type != objTypeFile || n.Attrs.Nlink < 2 {
		return
	}
	id := n.Gen.ID
	if c.links[id] == nil {
		c.links[id] = make(map[*mountNode]bool)
	}
	c.links[id][n] = true
}

func (c *mountCache) dropExtent(el *list.Element) {
	e := el.Value.(*extent)
	delete(e.n.extents, e.offset)
	e.n.dataHeld -= len(e.data)
	if len(e.n.extents) == 0 {
		e.n.extents = nil
	}
	c.contents.Remove(el)
	c.dataBytes -= int64(len(e.data)) + 160
}

func (c *mountCache) discard(n *mountNode) {
	for _, e := range n.extents {
		c.dropExtent(e)
	}
	n.own = false
}

// fileWindow is how much of one file the cache holds: half the contents budget (plan A9), so a
// file just written or read whole can be read again without the link, and other files keep the
// other half.
func (c *mountCache) fileWindow() int {
	return int(max(prefetchBytes, c.dataBudget/2))
}

// keep caches bytes of n read or written under its current generation, and reports whether it
// did. at is when they were asked for.
func (c *mountCache) keep(n *mountNode, offset uint64, data []byte, at time.Time) bool {
	if !n.Gen.Settled && !n.own || n.gone || len(data) == 0 {
		return false
	}
	end := offset + uint64(len(data))
	for base, el := range n.extents {
		old := el.Value.(*extent)
		if base <= offset && end <= base+uint64(len(old.data)) { // inside one extent: write it in place
			copy(old.data[offset-base:], data)
			c.contents.MoveToFront(el)
			return true
		}
	}
	for base, el := range n.extents {
		old := el.Value.(*extent)
		if base <= offset && offset-base < uint64(len(old.data)) || offset < base && base-offset < uint64(len(data)) {
			c.dropExtent(el)
		}
	}
	// Small writes in a row become one extent, up to a kernel READ's size.
	for base, el := range n.extents {
		old := el.Value.(*extent)
		if base+uint64(len(old.data)) == offset && len(old.data)+len(data) <= maxReadSize {
			data = append(slices.Clip(old.data), data...)
			offset, at = base, earlier(at, old.at)
			c.dropExtent(el)
			break
		}
	}
	for n.dataHeld+len(data) > c.fileWindow() && len(n.extents) > 0 {
		var far *list.Element
		var distance uint64
		for base, el := range n.extents {
			d := max(offset, base) - min(offset, base)
			if far == nil || d > distance {
				far, distance = el, d
			}
		}
		c.dropExtent(far)
	}
	charge := int64(len(data)) + 160
	if charge > c.dataBudget {
		return false
	}
	for c.dataBytes+charge > c.dataBudget {
		c.dropExtent(c.contents.Back())
	}
	if n.extents == nil {
		n.extents = make(map[uint64]*list.Element)
	}
	n.extents[offset] = c.contents.PushFront(&extent{n, offset, slices.Clone(data), at})
	c.dataBytes += charge
	n.dataHeld += len(data)
	return true
}

func earlier(a, b time.Time) time.Time {
	if b.Before(a) {
		return b
	}
	return a
}

// cached answers a read from the extents: the bytes, and when the oldest of them was asked for
// (zero for an end-of-file answer, which rests on the cached size alone). Never turn a cache
// boundary into a short kernel read: a short read can be interpreted as EOF.
func (c *mountCache) cached(n *mountNode, off uint64, count uint32) ([]byte, bool, time.Time) {
	if off >= n.Attrs.Size {
		return nil, true, time.Time{}
	}
	need := min(uint64(count), n.Attrs.Size-off)
	find := func(pos uint64) *list.Element {
		if el := n.extents[pos]; el != nil {
			return el
		}
		for base, el := range n.extents {
			if pos >= base && pos-base < uint64(len(el.Value.(*extent).data)) {
				return el
			}
		}
		return nil
	}
	el := find(off)
	if el == nil {
		return nil, false, time.Time{}
	}
	e := el.Value.(*extent)
	if need <= uint64(len(e.data))-(off-e.offset) {
		c.contents.MoveToFront(el)
		return e.data[off-e.offset : off-e.offset+need], true, e.at
	}
	// Across extents that follow one another.
	out := make([]byte, 0, need)
	at := e.at
	for pos := off; uint64(len(out)) < need; pos = off + uint64(len(out)) {
		if el = find(pos); el == nil {
			return nil, false, time.Time{}
		}
		e = el.Value.(*extent)
		at = earlier(at, e.at)
		chunk := e.data[pos-e.offset:]
		out = append(out, chunk[:min(uint64(len(chunk)), need-uint64(len(out)))]...)
		c.contents.MoveToFront(el)
	}
	return out, true, at
}

func (c *mountCache) collect(n *mountNode) {
	if n.refs != 0 || n.open != 0 || n.journalPending != 0 || n == c.root {
		return
	}
	delete(c.nodes, n.ino)
	if n.gone {
		c.discard(n)
		c.treeBytes -= nodeBytes(n.mountProtoEntry)
	}
}

// Remove a name from the tree. A referenced old node keeps its identity (and any cached bytes)
// until FORGET/RELEASE, so a handle can never silently follow a replacement.
func (c *mountCache) remove(n *mountNode) {
	if n == nil || n == c.root || n.gone {
		return
	}
	for _, child := range n.children {
		c.remove(child)
	}
	n.children = nil
	if n.dirLRU != nil {
		c.dirs.Remove(n.dirLRU)
		n.dirLRU = nil
	}
	delete(n.parent.children, n.Name)
	n.parent.listedAt = time.Time{}
	if len(n.parent.children) == 0 {
		n.parent.children = nil
		if el := n.parent.dirLRU; el != nil {
			c.dirs.Remove(el)
			n.parent.dirLRU = nil
		}
	}
	n.parent = nil
	delete(c.unseen, n)
	c.changed(n)
	c.unlinkAlias(n)
	n.gone = true
	n.createTrunc = false
	c.collect(n)
}

// Keep kernel references, local mountpoints and the ancestry needed by the request that caused
// eviction. Mark a partially evicted directory for LISTDIR, including negative lookups in it.
func (c *mountCache) evict(n, protect *mountNode) {
	if n == protect || n.local || n.localParent {
		return
	}
	for _, child := range n.children {
		c.evict(child, protect)
	}
	if len(n.children) != 0 || n.refs != 0 || n.open != 0 || n.journalPending != 0 {
		return
	}
	n.parent.partial = true
	n.parent.evictions++
	c.remove(n)
}

func (c *mountCache) room(bytes int64, protect *mountNode) bool {
	if c.treeBytes+bytes <= c.treeBudget {
		return true
	}
	// Eviction may also unlink descendant directories. Rotate a pinned candidate to the
	// front so finding the next oldest never needs a second index or a copy of the tree.
	for remaining := c.dirs.Len(); remaining > 0 && c.dirs.Len() > 0; remaining-- {
		dir := c.dirs.Back().Value.(*mountNode)
		for _, child := range dir.children {
			c.evict(child, protect)
		}
		if c.treeBytes+bytes <= c.treeBudget {
			return true
		}
		c.touch(dir)
	}
	return false
}

func (c *mountCache) update(n *mountNode, e mountProtoEntry, mark, echo bool) {
	e.Name = n.Name
	changed := n.Gen != e.Gen
	n.revision++
	delete(c.unseen, n)
	if !n.keeps(e.Gen, mark) {
		c.discard(n)
	} else if e.Gen.Settled {
		n.own = false
	}
	if !echo || !mark || n.createEcho || changed || n.Attrs != e.Attrs || n.Kind != e.Kind {
		n.createTrunc = false
	}
	if n.createTrunc && echo {
		n.createEcho = true
	}
	if changed || mark || n.Attrs != e.Attrs || n.Target != e.Target || n.Errno != e.Errno {
		c.changed(n)
	}
	c.unlinkAlias(n)
	c.treeBytes += nodeBytes(e) - nodeBytes(n.mountProtoEntry)
	n.mountProtoEntry = e
	c.indexAlias(n)
}

func (c *mountCache) put(p mountPath, e mountProtoEntry, mark, echo bool) *mountNode {
	if len(p) == 0 {
		c.update(c.root, e, mark, echo)
		return c.root
	}
	parent := c.find(p[:len(p)-1])
	if parent == nil || parent.Type != objTypeDir || parent.Kind != entryServed || parent.local {
		return nil
	}
	e.Name = p[len(p)-1]
	n := parent.children[e.Name]
	if n != nil && n.local {
		return n
	}
	if n != nil && n.localParent {
		// The kernel keeps this name for the whole mount (localEntryValid), so it changes in place. The place of a
		// local directory stays a directory, as addLocals makes it, whatever the runner holds there.
		if e.Type != objTypeDir || e.Kind != entryServed {
			return n
		}
		if n.Gen.ID != e.Gen.ID && n.Gen.ID != (mountFileID{}) {
			c.vacate(n)
		}
	}
	if n != nil && !n.localParent && (n.Type != e.Type || n.Kind != e.Kind || (n.Gen.ID != e.Gen.ID && n.Gen.ID != (mountFileID{}))) {
		c.remove(n)
		n = nil
	}
	if n == nil {
		if !c.room(nodeBytes(e), parent) {
			parent.partial = true
			parent.evictions++
			return nil
		}
		c.nextIno++
		n = &mountNode{parent: parent, ino: c.nextIno, mountProtoEntry: e}
		if parent.children == nil {
			parent.children = make(map[string]*mountNode)
		}
		parent.children[e.Name] = n
		if parent.dirLRU == nil {
			parent.dirLRU = c.dirs.PushFront(parent)
		}
		c.treeBytes += nodeBytes(e)
		c.indexAlias(n)
	} else {
		if extra := nodeBytes(e) - nodeBytes(n.mountProtoEntry); extra > 0 && !c.room(extra, n) {
			if n.localParent {
				return n
			}
			c.remove(n)
			parent.partial = true
			parent.evictions++
			return nil
		}
		c.update(n, e, mark, echo)
	}
	c.touch(parent)
	return n
}

func (c *mountCache) applyChange(ch changeItem) {
	if ch.Kind == 3 {
		c.forgetTrust(ch.Path)
		if n := c.find(ch.Path); n != nil && n.localParent {
			c.vacate(n)
			c.update(n, dirEntry(n.Name), false, false)
		} else if n != nil && !n.local {
			c.remove(n)
		}
		return
	}
	e := mountProtoEntry{Kind: ch.Kind, Type: ch.Type, Attrs: ch.Attrs, Gen: ch.Gen, Target: ch.Target, Errno: ch.Errno}
	// Take a snapshot: update reindexes each name, including when the link count fell to one.
	var aliases []*mountNode
	for n := range c.links[e.Gen.ID] {
		aliases = append(aliases, n)
	}
	n := c.put(ch.Path, e, ch.MayChanged, true)
	for _, alias := range aliases {
		if alias != n && !alias.gone {
			c.update(alias, e, ch.MayChanged, true)
		}
	}
}

// vacate empties an ancestor of a local directory whose directory on the runner is gone or another one: what was in
// it goes, except the places of local directories, and the ancestors among those become placeholders as addLocals
// makes them. The node itself keeps its identity, which the kernel holds for the whole mount (localEntryValid).
func (c *mountCache) vacate(n *mountNode) {
	for _, ch := range n.children {
		switch {
		case ch.local:
		case ch.localParent:
			c.vacate(ch)
			c.update(ch, dirEntry(ch.Name), false, false)
		default:
			c.remove(ch)
		}
	}
	n.listed, n.partial = false, false
}

func (c *mountCache) addLocals(locals []mountPath) {
	for _, p := range locals {
		for i, name := range p {
			n := c.find(p[:i+1])
			if n == nil {
				n = c.put(p[:i+1], dirEntry(name), false, false)
			}
			if n == nil {
				break
			}
			if i == len(p)-1 {
				n.local = true
				n.listed = true
			} else {
				n.localParent = true
			}
		}
	}
}

// Across a missing log or a restarted TREE, keep the identities the kernel holds, but none
// of their cached answers. A matching report revives the identity; an unseen one ends stale.
func (c *mountCache) resetTree() {
	c.rebuilding = true
	c.complete = false
	c.unseen = make(map[*mountNode]bool)
	for el := c.contents.Back(); el != nil; el = c.contents.Back() {
		c.dropExtent(el)
	}
	var reset func(*mountNode)
	reset = func(n *mountNode) {
		c.changed(n)
		n.revision++
		n.createTrunc, n.listed, n.partial, n.own = false, false, false, false
		for _, ch := range n.children {
			reset(ch)
			if ch.local || ch.localParent {
				continue
			}
			if ch.refs == 0 && ch.open == 0 && ch.journalPending == 0 && len(ch.children) == 0 {
				c.remove(ch)
			} else {
				c.unseen[ch] = true
			}
		}
	}
	reset(c.root)
}

func (c *mountCache) finishTree() {
	for n := range c.unseen {
		c.remove(n)
	}
	c.unseen = nil
	c.complete = true
	c.rebuilding = false
}
